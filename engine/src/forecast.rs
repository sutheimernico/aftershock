//! Monte Carlo forecast from a moment of the day, using only what had happened by then.

use crate::base::{Adjacency, nodes_of};
use crate::graph::{Day, Kind, LEVELS, MINUTE, NEVER, NO_NODE, NO_SECTION, Net};
use crate::queue::BucketQueue;
use crate::whatif::{hash, mix};

/// What the model may use. Switching parts off gives the ablation.
#[derive(Clone, Copy, Debug)]
pub struct Features {
    pub turnarounds: bool,
    pub connections: bool,
    pub headways: bool,
}

pub const ALL: Features = Features { turnarounds: true, connections: true, headways: true };

pub struct Forecast {
    /// Stop events planned within the horizon that had not happened yet.
    pub nodes: Vec<u32>,
    /// `samples` simulated delays per node, sorted, in tenths of a minute.
    pub delays: Vec<i16>,
    pub samples: usize,
}

/// Delay from which on an activity uses the residuals of late trains.
const LATE: i32 = 3 * MINUTE;

pub struct Forecaster<'a> {
    day: &'a Day,
    net: &'a Net,
    links_in: Adjacency,
    links_out: Adjacency,
    known: Vec<bool>,
    active: Vec<bool>,
    prev: Vec<u32>,
    next: Vec<u32>,
    min: Vec<i32>,
    time: Vec<i32>,
    pending: Vec<u16>,
    queue: BucketQueue,
}

fn uniform(x: u64) -> f32 {
    (x >> 40) as f32 / (1u64 << 24) as f32
}

/// Inverse of the piecewise linear quantile function.
fn level_of(table: &[i16], value: i32) -> f32 {
    if value < table[0] as i32 {
        return 0.0;
    }
    for i in 1..LEVELS {
        let (a, b) = (table[i - 1] as i32, table[i] as i32);
        if value < b {
            return (i as f32 - 1.0 + (value - a) as f32 / (b - a) as f32) / (LEVELS - 1) as f32;
        }
    }
    1.0
}

fn quantile(table: &[i16], level: f32) -> i32 {
    let at = level * (LEVELS - 1) as f32;
    let i = (at as usize).min(LEVELS - 2);
    let (a, b) = (table[i] as f32, table[i + 1] as f32);
    (a + (b - a) * (at - i as f32)).round() as i32
}

impl<'a> Forecaster<'a> {
    pub fn new(day: &'a Day, net: &'a Net) -> Self {
        let n = day.len();
        Self {
            links_in: Adjacency::new(n, day.links.iter().map(|l| l.to)),
            links_out: Adjacency::new(n, day.links.iter().map(|l| l.from)),
            known: vec![false; n],
            active: vec![false; n],
            prev: vec![NO_NODE; n],
            next: vec![NO_NODE; n],
            min: vec![0; n],
            time: vec![0; n],
            pending: vec![0; n],
            queue: BucketQueue::new(n),
            day,
            net,
        }
    }

    /// Split the day into known, unknown and out of reach. Uses `actual` only where it is at most `now`.
    fn observe(&mut self, now: i32, until: i32) {
        let day = self.day;
        self.known.fill(false);
        self.active.fill(false);
        self.prev.fill(NO_NODE);
        self.next.fill(NO_NODE);
        for run in 0..day.runs() {
            let nodes = nodes_of(day, day.run_first[run] as usize, day.run_first[run + 1] as usize);
            // Reported minutes may run backwards by one, so the last event seen decides what is past.
            let seen = nodes.clone().rev().find(|&n| {
                day.kind[n] != Kind::Pass && day.actual[n] != NEVER && !day.cancelled[n] && day.actual[n] <= now
            });
            let mut last = NO_NODE;
            let mut skipped = 0;
            let mut clock = NEVER;
            for n in nodes {
                let past = seen.is_some_and(|s| n <= s);
                let observed = !day.cancelled[n] && day.actual[n] != NEVER;
                // A cancellation is only known once its time has come.
                let dead = if past { !observed } else { day.cancelled[n] && day.planned[n] <= now };
                if dead {
                    skipped += day.min[n];
                    continue;
                }
                if !past && day.planned[n] > until {
                    break;
                }
                self.active[n] = true;
                self.known[n] = past;
                if past {
                    clock = clock.max(day.actual[n].min(now));
                    self.time[n] = clock;
                }
                self.prev[n] = last;
                self.min[n] = day.min[n] + skipped;
                if last != NO_NODE {
                    self.next[last as usize] = n as u32;
                    let span = (day.planned[n] - day.planned[last as usize]).max(0);
                    self.min[n] = self.min[n].min(span);
                }
                skipped = 0;
                last = n as u32;
            }
        }
    }

    pub fn run(&mut self, now: i32, horizon: i32, samples: usize, use_: Features, seed: u64) -> Forecast {
        let until = now + horizon + 10 * MINUTE;
        self.observe(now, until);
        let day = self.day;
        let sections = self.net.headway.len();
        let mut last_known = vec![NO_NODE; sections];
        let mut unknown = Vec::new();
        for n in 0..day.len() {
            if !self.active[n] {
                continue;
            }
            if !self.known[n] {
                unknown.push(n as u32);
            } else if day.section[n] != NO_SECTION {
                let slot = &mut last_known[day.section[n] as usize];
                if *slot == NO_NODE || self.time[*slot as usize] <= self.time[n] {
                    *slot = n as u32;
                }
            }
        }
        let nodes: Vec<u32> = unknown
            .iter()
            .copied()
            .filter(|&n| day.kind[n as usize] != Kind::Pass && day.planned[n as usize] <= now + horizon)
            .collect();
        let mut delays = vec![0i16; nodes.len() * samples];
        let mut link_on = vec![false; day.links.len()];
        let mut last = last_known.clone();
        for sample in 0..samples {
            let draw = mix(seed ^ mix(sample as u64 + 1));
            for (i, link) in day.links.iter().enumerate() {
                let wanted = if link.patience == i32::MAX { use_.turnarounds } else { use_.connections };
                link_on[i] = wanted
                    && self.active[link.from as usize]
                    && (link.kind == 0 || link.belief as u64 > hash(draw, 2, i as u64) % 100);
            }
            last.copy_from_slice(&last_known);
            self.sample(now, &unknown, &link_on, &mut last, use_, draw);
            for (i, &n) in nodes.iter().enumerate() {
                let late = self.time[n as usize] - day.planned[n as usize];
                delays[i * samples + sample] = late.clamp(-3000, 30000) as i16;
            }
        }
        for row in delays.chunks_exact_mut(samples) {
            row.sort_unstable();
        }
        Forecast { nodes, delays, samples }
    }

    fn sample(&mut self, now: i32, unknown: &[u32], link_on: &[bool], last: &mut [u32], use_: Features, draw: u64) {
        self.queue.reset((now - 180 * MINUTE).max(0));
        for &node in unknown {
            let n = node as usize;
            let prev = self.prev[n];
            let mut open = (prev != NO_NODE && !self.known[prev as usize]) as u16;
            for &l in self.links_in.of(n) {
                let link = &self.day.links[l as usize];
                open += (link_on[l as usize] && link.patience == i32::MAX && !self.known[link.from as usize]) as u16;
            }
            self.pending[n] = open;
            self.time[n] = NEVER;
            if open == 0 {
                let at = self.ready(n, now, link_on, draw);
                self.queue.push(node, at);
            }
        }
        while let Some((node, at)) = self.queue.pop() {
            let n = node as usize;
            let mut at = at;
            if self.day.kind[n] == Kind::Departure
                && let Some(retry) = self.waits(n, at, link_on)
            {
                self.queue.push(node, retry);
                continue;
            }
            if use_.headways && self.day.section[n] != NO_SECTION {
                let section = self.day.section[n] as usize;
                let ahead = last[section];
                if ahead != NO_NODE && self.day.planned[ahead as usize] != self.day.planned[n] {
                    at = at.max(self.time[ahead as usize] + self.net.headway[section] as i32);
                }
                last[section] = node;
            }
            self.time[n] = at;
            let next = self.next[n];
            if next != NO_NODE {
                self.settle(next as usize, now, link_on, draw);
            }
            for i in 0..self.links_out.of(n).len() {
                let l = self.links_out.of(n)[i] as usize;
                if link_on[l] && self.day.links[l].patience == i32::MAX {
                    self.settle(self.day.links[l].to as usize, now, link_on, draw);
                }
            }
        }
    }

    fn settle(&mut self, n: usize, now: i32, link_on: &[bool], draw: u64) {
        if self.known[n] || !self.active[n] || self.pending[n] == 0 {
            return;
        }
        self.pending[n] -= 1;
        if self.pending[n] == 0 {
            let at = self.ready(n, now, link_on, draw);
            self.queue.push(n as u32, at);
        }
    }

    fn waits(&self, n: usize, at: i32, link_on: &[bool]) -> Option<i32> {
        for &l in self.links_in.of(n) {
            let link = &self.day.links[l as usize];
            if !link_on[l as usize] || link.patience == i32::MAX {
                continue;
            }
            let limit = self.day.planned[n] + link.patience;
            let feeder = self.time[link.from as usize];
            let boarded = feeder.saturating_add(link.min);
            if at >= limit || feeder != NEVER && at >= boarded {
                continue;
            }
            return Some(if feeder != NEVER { boarded.min(limit) } else { (at + MINUTE).min(limit) });
        }
        None
    }

    fn ready(&self, n: usize, now: i32, link_on: &[bool], draw: u64) -> i32 {
        let day = self.day;
        let mut ready = day.planned[n];
        let prev = self.prev[n];
        let mut late = false;
        let mut floor = NEVER;
        if prev != NO_NODE {
            let p = prev as usize;
            floor = self.time[p];
            ready = ready.max(floor + self.min[n]);
            late = floor - day.planned[p] >= LATE;
        }
        for &l in self.links_in.of(n) {
            let link = &day.links[l as usize];
            if link_on[l as usize] && link.patience == i32::MAX {
                ready = ready.max(self.time[link.from as usize] + link.min);
            }
        }
        if day.kind[n] == Kind::Pass {
            return ready;
        }
        let start = (day.table[n] as usize * 2 + late as usize) * LEVELS;
        let table = &self.net.noise[start..start + LEVELS];
        let u = uniform(hash(draw, 3, n as u64));
        let at = (ready + quantile(table, u)).max(floor);
        if at > now {
            return at;
        }
        // It has not happened yet, so only the part of the distribution after `now` is left.
        let passed = level_of(table, now - ready);
        if passed < 0.995 {
            let at = ready + quantile(table, passed + (1.0 - passed) * u);
            return at.max(now + 1);
        }
        // Overdue beyond anything seen in training: the longer it is overdue, the longer it may take.
        let overdue = (now - ready).max(0) as f32;
        now + 1 + (-(1.0 - u).max(1e-6).ln() * (overdue * 0.3).max(MINUTE as f32)) as i32
    }
}

impl Forecast {
    /// Empirical quantile of the sorted samples of node `i`.
    pub fn quantile(&self, i: usize, level: f32) -> i16 {
        let row = &self.delays[i * self.samples..(i + 1) * self.samples];
        let at = level * (self.samples - 1) as f32;
        let low = at as usize;
        let high = (low + 1).min(self.samples - 1);
        (row[low] as f32 + (row[high] - row[low]) as f32 * (at - low as f32)).round() as i16
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quantile_and_level_are_inverse() {
        let table: Vec<i16> = (0..LEVELS as i16).map(|i| i * i - 20).collect();
        for value in [-20, -10, 0, 55, 200, 379] {
            assert!((quantile(&table, level_of(&table, value)) - value).abs() <= 1, "{value}");
        }
        assert_eq!(level_of(&table, -500), 0.0);
        assert_eq!(level_of(&table, 5000), 1.0);
        assert!(uniform(u64::MAX) < 1.0);
    }
}
