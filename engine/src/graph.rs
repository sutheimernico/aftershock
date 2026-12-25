//! Expands the compact stop tables of one operating day into the nodes of the event-activity network.

use crate::pack::{NONE16, Pack};

/// All engine times are tenths of a minute since midnight of the operating day.
pub const MINUTE: i32 = 10;
pub const NEVER: i32 = i32::MIN;
pub const NO_SECTION: u32 = u32::MAX;
pub const NO_NODE: u32 = u32::MAX;
/// Probability edges of the residual bins, denser in the upper tail where the large delays are.
pub const EDGES: [f32; LEVELS + 1] = [
    0.0, 0.005, 0.02, 0.05, 0.1, 0.17, 0.25, 0.33, 0.41, 0.5, 0.58, 0.66, 0.74, 0.81, 0.87, 0.91, 0.94, 0.96, 0.975,
    0.985, 0.992, 0.996, 0.998, 0.9992, 1.0,
];
/// Bins per residual table. A table holds the mean of every bin, so sampling keeps the mean of the data exactly.
pub const LEVELS: usize = 24;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Kind {
    Departure = 0,
    Arrival = 1,
    /// A train runs through a place without stopping. Never observed, always interpolated.
    Pass = 2,
}

/// Static network and learned tables, shared by all days.
pub struct Net {
    pub leg_first: Vec<i32>,
    pub leg_place: Vec<u16>,
    /// Position along the leg, 0 to 1, for every place of the chain.
    pub leg_mark: Vec<f32>,
    /// Directed section leaving each place of the chain (`2k` forward, `2k+1` backward); last entry unused.
    pub leg_section: Vec<i32>,
    /// Minimum headway per directed section; 0 means the data show no shared track.
    pub headway: Vec<u8>,
    pub run_min: Vec<u16>,
    pub run_noise: Vec<u16>,
    pub dwell_min: Vec<u16>,
    pub dwell_noise: Vec<u16>,
    /// Residual bin means: `[table][on time | late][bin]`.
    pub noise: Vec<i16>,
    pub places: usize,
    /// Learned spread of timetable slack that late trains leave unused, in 1/256.
    pub unused_slack: Vec<u16>,
}

impl Net {
    pub fn parse(bytes: &[u8]) -> Result<Self, String> {
        let p = Pack::parse(bytes)?;
        let net = Self {
            leg_first: p.i32s("leg_first")?,
            leg_place: p.u16s("leg_place")?,
            leg_mark: p.f32s("leg_mark")?,
            leg_section: p.i32s("leg_section")?,
            headway: p.u8s("headway")?,
            run_min: p.u16s("run_min")?,
            run_noise: p.u16s("run_noise")?,
            dwell_min: p.u16s("dwell_min")?,
            dwell_noise: p.u16s("dwell_noise")?,
            noise: p.i16s("noise")?,
            places: p.f32s("place_lon")?.len(),
            unused_slack: p.u16s("unused_slack")?,
        };
        let chain = net.leg_place.len();
        let tables = net.noise.len() / (2 * LEVELS);
        let sane = net.leg_mark.len() == chain
            && net.leg_section.len() == chain
            && net.leg_first.windows(2).all(|w| w[0] >= 0 && w[1] - w[0] >= 2)
            && net.leg_first.last().is_none_or(|&n| n as usize == chain)
            && net.leg_place.iter().all(|&q| (q as usize) < net.places)
            && net.leg_section.iter().all(|&s| s < net.headway.len() as i32)
            && !net.unused_slack.is_empty()
            && net.unused_slack.iter().all(|&u| u <= 256)
            && net.run_noise.len() == net.run_min.len()
            && net.dwell_noise.len() == net.dwell_min.len()
            && net.run_noise.iter().chain(&net.dwell_noise).all(|&t| (t as usize) < tables);
        if sane { Ok(net) } else { Err("network tables do not fit together".into()) }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Link {
    pub from: u32,
    pub to: u32,
    pub min: i32,
    /// Longest wait past the timetable, or `i32::MAX` if the departure physically needs the arrival.
    pub patience: i32,
    /// Posterior probability in percent that the link exists.
    pub belief: u8,
    /// 0 published, 1 inferred turnaround, 2 inferred connection.
    pub kind: u8,
}

impl Link {
    /// Published, or more likely than not. Only such links explain the delays of the real day.
    pub fn believed(&self) -> bool {
        self.kind == 0 || self.belief >= 50
    }
}

pub struct Day {
    pub run_first: Vec<i32>,
    pub run_cat: Vec<u8>,
    pub stop_place: Vec<u16>,
    pub stop_leg: Vec<u16>,
    /// First node of each stop; a stop has an arrival, a departure, or both, then the passes of its leg.
    pub stop_arr: Vec<u32>,
    pub stop_dep: Vec<u32>,
    pub links: Vec<Link>,
    // One entry per node, ordered by run and then along the run.
    pub kind: Vec<Kind>,
    pub place: Vec<u16>,
    pub section: Vec<u32>,
    pub run: Vec<u32>,
    pub stop: Vec<u32>,
    pub planned: Vec<i32>,
    /// Minimum duration of the activity that ends in this node.
    pub min: Vec<i32>,
    pub table: Vec<u16>,
    /// What really happened, or `NEVER` if unknown or cancelled.
    pub actual: Vec<i32>,
    pub cancelled: Vec<bool>,
}

struct Stops {
    pa: Vec<i16>,
    pd: Vec<i16>,
    da: Vec<i16>,
    dd: Vec<i16>,
    flags: Vec<u8>,
    class: Vec<u16>,
    dwell: Vec<u16>,
}

const NO_LEG: u16 = u16::MAX;

impl Day {
    pub fn parse(bytes: &[u8], net: &Net) -> Result<Self, String> {
        let p = Pack::parse(bytes)?;
        let run_first = p.i32s("run_first")?;
        let stops = Stops {
            pa: p.i16s("stop_pa")?,
            pd: p.i16s("stop_pd")?,
            da: p.i16s("stop_da")?,
            dd: p.i16s("stop_dd")?,
            flags: p.u8s("stop_flags")?,
            class: p.u16s("stop_class")?,
            dwell: p.u16s("stop_dwell")?,
        };
        let stop_place = p.u16s("stop_place")?;
        let stop_leg = p.u16s("stop_leg")?;
        let n = stop_place.len();
        let legs = net.leg_first.len().saturating_sub(1);
        let sane = [stops.pa.len(), stops.pd.len(), stops.da.len(), stops.dd.len(), stops.flags.len()] == [n; 5]
            && [stops.class.len(), stops.dwell.len(), stop_leg.len()] == [n; 3]
            && run_first.first() == Some(&0)
            && run_first.last() == Some(&(n as i32))
            && run_first.windows(2).all(|w| w[0] <= w[1])
            && stop_place.iter().all(|&q| (q as usize) < net.places)
            && stop_leg.iter().all(|&l| l == NO_LEG || (l as usize) < legs)
            && stops.class.iter().all(|&c| (c as usize) < net.run_min.len())
            && stops.dwell.iter().all(|&c| (c as usize) < net.dwell_min.len());
        if !sane {
            return Err("day tables do not fit together".into());
        }
        let run_cat = p.u8s("run_cat")?;
        let mut day = Self {
            run_cat,
            stop_arr: vec![NO_NODE; n],
            stop_dep: vec![NO_NODE; n],
            links: Vec::new(),
            kind: Vec::with_capacity(n * 3),
            place: Vec::with_capacity(n * 3),
            section: Vec::with_capacity(n * 3),
            run: Vec::with_capacity(n * 3),
            stop: Vec::with_capacity(n * 3),
            planned: Vec::with_capacity(n * 3),
            min: Vec::with_capacity(n * 3),
            table: Vec::with_capacity(n * 3),
            actual: Vec::with_capacity(n * 3),
            cancelled: Vec::with_capacity(n * 3),
            run_first,
            stop_place,
            stop_leg,
        };
        for run in 0..day.run_first.len() - 1 {
            day.expand_run(run, &stops, net);
        }
        day.read_links(&p)?;
        Ok(day)
    }

    pub fn len(&self) -> usize {
        self.kind.len()
    }

    pub fn is_empty(&self) -> bool {
        self.kind.is_empty()
    }

    pub fn runs(&self) -> usize {
        self.run_first.len() - 1
    }

    #[allow(clippy::too_many_arguments)]
    fn push(&mut self, kind: Kind, place: u16, section: u32, run: usize, stop: usize, planned: i32, min: i32) -> usize {
        self.kind.push(kind);
        self.place.push(place);
        self.section.push(section);
        self.run.push(run as u32);
        self.stop.push(stop as u32);
        self.planned.push(planned);
        self.min.push(min);
        self.table.push(0);
        self.actual.push(NEVER);
        self.cancelled.push(false);
        self.kind.len() - 1
    }

    fn expand_run(&mut self, run: usize, s: &Stops, net: &Net) {
        let (first, end) = (self.run_first[run] as usize, self.run_first[run + 1] as usize);
        let first_node = self.len();
        let mut run_time = 0; // minimum time still to run when the next arrival is created
        for i in first..end {
            let place = self.stop_place[i];
            let observed = |planned: i16, delay: i16| {
                if delay == NONE16 { NEVER } else { (planned as i32 + delay as i32) * MINUTE }
            };
            if s.pa[i] != NONE16 && i > first {
                let node = self.push(Kind::Arrival, place, NO_SECTION, run, i, s.pa[i] as i32 * MINUTE, run_time);
                self.table[node] = net.run_noise[s.class[i - 1] as usize];
                self.cancelled[node] = s.flags[i] & 1 != 0;
                self.actual[node] = if self.cancelled[node] { NEVER } else { observed(s.pa[i], s.da[i]) };
                self.stop_arr[i] = node as u32;
            }
            if s.pd[i] == NONE16 || i + 1 == end {
                continue;
            }
            let leg = self.stop_leg[i];
            let chain = if leg == NO_LEG {
                0..0
            } else {
                net.leg_first[leg as usize] as usize..net.leg_first[leg as usize + 1] as usize
            };
            let section = if chain.is_empty() { -1 } else { net.leg_section[chain.start] };
            let planned = s.pd[i] as i32 * MINUTE;
            let node = self.push(
                Kind::Departure,
                place,
                if section < 0 { NO_SECTION } else { section as u32 },
                run,
                i,
                planned,
                net.dwell_min[s.dwell[i] as usize] as i32,
            );
            self.table[node] = net.dwell_noise[s.dwell[i] as usize];
            self.cancelled[node] = s.flags[i] & 2 != 0;
            self.actual[node] = if self.cancelled[node] { NEVER } else { observed(s.pd[i], s.dd[i]) };
            self.stop_dep[i] = node as u32;

            let next = s.pa[i + 1];
            let planned_run = if next == NONE16 { 0 } else { (next as i32 * MINUTE - planned).max(0) };
            // The timetable is an upper bound for the technical minimum.
            let minimum = (net.run_min[s.class[i] as usize] as i32).min(planned_run);
            let mut spent = 0;
            if chain.len() > 2 {
                for k in chain.start + 1..chain.end - 1 {
                    let mark = net.leg_mark[k];
                    let until = (minimum as f32 * mark) as i32;
                    let at = planned + (planned_run as f32 * mark) as i32;
                    let section = net.leg_section[k];
                    let section = if section < 0 { NO_SECTION } else { section as u32 };
                    let pass = self.push(Kind::Pass, net.leg_place[k], section, run, i, at, until - spent);
                    self.cancelled[pass] = self.cancelled[node];
                    spent = until;
                }
            }
            run_time = minimum - spent;
        }
        self.interpolate_passes(first_node);
    }

    /// Passes lie between two observed events; their share of the way gives the best guess of the time.
    fn interpolate_passes(&mut self, first_node: usize) {
        let mut i = first_node;
        while i < self.len() {
            if self.kind[i] != Kind::Pass {
                i += 1;
                continue;
            }
            let start = i - 1;
            let mut end = i;
            while end < self.len() && self.kind[end] == Kind::Pass {
                end += 1;
            }
            let arrival = end < self.len() && self.kind[end] == Kind::Arrival;
            if arrival && self.actual[start] != NEVER && self.actual[end] != NEVER {
                let (p0, p1) = (self.planned[start], self.planned[end]);
                let (a0, a1) = (self.actual[start], self.actual[end].max(self.actual[start]));
                for k in i..end {
                    let share = (self.planned[k] - p0) as f32 / (p1 - p0).max(1) as f32;
                    self.actual[k] = a0 + ((a1 - a0) as f32 * share) as i32;
                }
            }
            i = end;
        }
    }

    fn read_links(&mut self, p: &Pack) -> Result<(), String> {
        let from = p.i32s("link_from")?;
        let to = p.i32s("link_to")?;
        let min = p.u16s("link_min")?;
        let patience = p.u16s("link_patience")?;
        let belief = p.u8s("link_belief")?;
        let kind = p.u8s("link_kind")?;
        if [to.len(), min.len(), patience.len(), belief.len(), kind.len()] != [from.len(); 5] {
            return Err("link tables do not fit together".into());
        }
        for i in 0..from.len() {
            let (Some(&a), Some(&b)) = (self.stop_arr.get(from[i] as usize), self.stop_dep.get(to[i] as usize)) else {
                return Err("link points outside the day".into());
            };
            if a == NO_NODE || b == NO_NODE {
                continue;
            }
            self.links.push(Link {
                from: a,
                to: b,
                min: min[i] as i32,
                patience: if patience[i] == u16::MAX { i32::MAX } else { patience[i] as i32 },
                belief: belief[i],
                kind: kind[i],
            });
        }
        Ok(())
    }
}
