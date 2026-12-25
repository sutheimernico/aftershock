//! The day as it really happened, explained: which constraint held each event, and what is left unexplained.

use crate::graph::{Day, Kind, MINUTE, NEVER, NO_NODE, NO_SECTION, Net};

/// Compressed adjacency from nodes to link numbers.
pub struct Adjacency {
    first: Vec<u32>,
    items: Vec<u32>,
}

impl Adjacency {
    pub fn new(nodes: usize, ends: impl Iterator<Item = u32> + Clone) -> Self {
        let mut first = vec![0u32; nodes + 1];
        for node in ends.clone() {
            first[node as usize + 1] += 1;
        }
        for i in 0..nodes {
            first[i + 1] += first[i];
        }
        let mut fill = first.clone();
        let mut items = vec![0; first[nodes] as usize];
        for (i, node) in ends.enumerate() {
            items[fill[node as usize] as usize] = i as u32;
            fill[node as usize] += 1;
        }
        Self { first, items }
    }

    pub fn of(&self, node: usize) -> &[u32] {
        &self.items[self.first[node] as usize..self.first[node + 1] as usize]
    }
}

/// Which constraint decided the time of an event.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Cause {
    /// The timetable: nothing earlier held the train.
    Timetable = 0,
    /// The same train was late at the event before.
    Run = 1,
    /// Rolling stock arrived late from an earlier run.
    Turnaround = 2,
    /// Waited for a connecting train.
    Connection = 3,
    /// Another train was ahead on the same section.
    Headway = 4,
    /// The simulated closure.
    Closure = 5,
}

pub struct Base {
    pub alive: Vec<bool>,
    pub time: Vec<i32>,
    /// Previous event of the same run that took place, skipping cancelled ones.
    pub prev: Vec<u32>,
    pub next: Vec<u32>,
    pub min: Vec<i32>,
    /// Scheduled duration of the activity, the upper end for `min` when a train does not use its slack.
    pub span: Vec<i32>,
    /// Headway kept to the train ahead, capped at the section's minimum. Replay uses it, so it reproduces the day.
    pub gap: Vec<u8>,
    /// The event happened right behind another train; the wait is explained by it.
    pub behind: Vec<bool>,
    /// When the event was ready to happen; earlier than `time` only for a train that queued behind another.
    pub ready_at: Vec<i32>,
    /// Link is consistent with what happened, with this minimum duration.
    pub link_min: Vec<Option<i32>>,
    pub links_in: Adjacency,
    pub links_out: Adjacency,
    /// Nodes that claim a section, sorted by section and time.
    pub claims: Vec<u32>,
    pub claim_first: Vec<u32>,
    /// Events of every place in order of time.
    pub at_place: Adjacency,
    /// Position of a claiming node in `claims`.
    pub claim_at: Vec<u32>,
}

/// A wait counts as caused by the train ahead if the gap is at most this much above the minimum headway.
const HEADWAY_TOLERANCE: i32 = MINUTE;

impl Base {
    pub fn new(day: &Day, net: &Net) -> Self {
        let n = day.len();
        let alive: Vec<bool> = (0..n).map(|i| !day.cancelled[i] && day.actual[i] != NEVER).collect();
        let mut base = Self {
            time: day.actual.clone(),
            ready_at: Vec::new(),
            prev: vec![NO_NODE; n],
            next: vec![NO_NODE; n],
            min: day.min.clone(),
            span: vec![0; n],
            gap: vec![0; n],
            behind: vec![false; n],
            link_min: Vec::with_capacity(day.links.len()),
            links_in: Adjacency::new(n, day.links.iter().map(|l| l.to)),
            links_out: Adjacency::new(n, day.links.iter().map(|l| l.from)),
            claims: Vec::new(),
            claim_first: Vec::new(),
            claim_at: vec![NO_NODE; n],
            at_place: Adjacency::new(0, std::iter::empty()),
            alive,
        };
        base.chain_runs(day);
        for link in &day.links {
            let (a, b) = (link.from as usize, link.to as usize);
            let usable = base.alive[a] && base.alive[b] && base.time[b] > base.time[a];
            base.link_min.push(usable.then(|| link.min.min(base.time[b] - base.time[a])));
        }
        base.sort_claims(day, net);
        base.ready_at = base.time.clone();
        let mut by_time: Vec<u32> = (0..n as u32).filter(|&i| base.alive[i as usize]).collect();
        by_time.sort_unstable_by_key(|&i| (base.time[i as usize], i));
        base.at_place = Adjacency::new(net.places, by_time.iter().map(|&i| day.place[i as usize] as u32));
        for item in &mut base.at_place.items {
            *item = by_time[*item as usize];
        }
        for section in 0..net.headway.len() {
            let headway = net.headway[section] as i32;
            let range = base.claim_first[section] as usize..base.claim_first[section + 1] as usize;
            for i in range.start..range.end {
                let node = base.claims[i] as usize;
                if i == range.start {
                    base.gap[node] = headway as u8;
                    continue;
                }
                let ahead = base.claims[i - 1] as usize;
                let gap = base.time[node] - base.time[ahead];
                if gap == 0 {
                    // Same minute: coupled or on another track. Towards everyone else it keeps its partner's distance.
                    base.gap[node] = base.gap[ahead];
                    continue;
                }
                let unforced = base.ready(day, node, &base.time, 0);
                // First ready, first served: it only queued if it was ready after the train ahead.
                let soft = base.links_in.of(node).iter().any(|&l| day.links[l as usize].patience != i32::MAX);
                let queued = !soft && base.time[node] > unforced && unforced > base.ready_at[ahead];
                base.behind[node] = headway > 0 && gap <= headway + HEADWAY_TOLERANCE && queued;
                if base.behind[node] {
                    base.ready_at[node] = unforced;
                }
                base.gap[node] = if base.behind[node] { gap } else { gap.min(headway) } as u8;
            }
        }
        base
    }

    /// Counts the real minutes between trains that enter the same directed section one after the other, into
    /// `[section][minute]`. Coupled trains, planned and seen in the same minute, are one train here.
    pub fn count_gaps(&self, day: &Day, window: usize, counts: &mut [i32]) {
        for (section, bounds) in self.claim_first.windows(2).enumerate() {
            for pair in self.claims[bounds[0] as usize..bounds[1] as usize].windows(2) {
                let (a, b) = (pair[0] as usize, pair[1] as usize);
                let gap = self.time[b] - self.time[a];
                let coupled = gap == 0 && day.planned[a] == day.planned[b];
                let minute = ((gap + MINUTE / 2) / MINUTE) as usize;
                if !coupled && minute < window {
                    counts[section * window + minute] += 1;
                }
            }
        }
    }

    fn chain_runs(&mut self, day: &Day) {
        for run in 0..day.runs() {
            let (first, end) = (day.run_first[run] as usize, day.run_first[run + 1] as usize);
            let mut last = NO_NODE;
            let mut skipped = 0;
            for node in nodes_of(day, first, end) {
                if !self.alive[node] {
                    skipped += self.min[node];
                    continue;
                }
                if last != NO_NODE {
                    let before = last as usize;
                    self.prev[node] = last;
                    self.next[before] = node as u32;
                    self.min[node] += skipped;
                    self.span[node] = (day.planned[node] - day.planned[before]).max(self.min[node]);
                    self.min[node] = self.min[node].min(self.span[node]);
                    // Reported minutes occasionally run backwards by one; time does not.
                    self.time[node] = self.time[node].max(self.time[before]);
                }
                skipped = 0;
                last = node as u32;
            }
        }
    }

    fn sort_claims(&mut self, day: &Day, net: &Net) {
        let sections = net.headway.len();
        let claims_section = |i: &usize| self.alive[*i] && day.section[*i] != NO_SECTION;
        self.claims = (0..day.len()).filter(claims_section).map(|i| i as u32).collect();
        let time = &self.time;
        self.claims.sort_unstable_by_key(|&i| (day.section[i as usize], time[i as usize], i));
        self.claim_first = vec![0; sections + 1];
        for (at, &node) in self.claims.iter().enumerate() {
            self.claim_first[day.section[node as usize] as usize + 1] += 1;
            self.claim_at[node as usize] = at as u32;
        }
        for s in 0..sections {
            self.claim_first[s + 1] += self.claim_first[s];
        }
    }

    /// Earliest time allowed by timetable, own run and hard links, before headways.
    /// `unused` is the share (in 1/256) of the timetable slack this run leaves unused.
    #[inline]
    pub fn ready(&self, day: &Day, node: usize, time: &[i32], unused: i32) -> i32 {
        let mut ready = day.planned[node];
        let prev = self.prev[node];
        if prev != NO_NODE {
            ready = ready.max(time[prev as usize] + self.duration(node, unused));
        }
        for &l in self.links_in.of(node) {
            let link = &day.links[l as usize];
            if let (true, Some(min), i32::MAX) = (link.believed(), self.link_min[l as usize], link.patience) {
                ready = ready.max(time[link.from as usize] + min);
            }
        }
        ready
    }

    #[inline]
    pub fn duration(&self, node: usize, unused: i32) -> i32 {
        self.min[node] + (((self.span[node] - self.min[node]) * unused) >> 8)
    }

    /// The binding constraint of an event and the event it points to.
    pub fn cause(&self, day: &Day, node: usize) -> (Cause, u32) {
        if self.behind[node] {
            return (Cause::Headway, self.claims[self.claim_at[node] as usize - 1]);
        }
        let mut best = (day.planned[node], Cause::Timetable, NO_NODE);
        let prev = self.prev[node];
        if prev != NO_NODE && self.time[prev as usize] + self.min[node] > best.0 {
            best = (self.time[prev as usize] + self.min[node], Cause::Run, prev);
        }
        for &l in self.links_in.of(node) {
            let link = &day.links[l as usize];
            if let (true, Some(min)) = (link.believed(), self.link_min[l as usize]) {
                let at = self.time[link.from as usize] + min;
                if at > best.0 {
                    let kind = if link.patience == i32::MAX { Cause::Turnaround } else { Cause::Connection };
                    best = (at, kind, link.from);
                }
            }
        }
        (best.1, best.2)
    }
}

/// All nodes of the stops `first..end`; nodes of a run are contiguous.
pub fn nodes_of(day: &Day, first: usize, end: usize) -> std::ops::Range<usize> {
    let start = (first..end).flat_map(|s| [day.stop_arr[s], day.stop_dep[s]]).find(|&n| n != NO_NODE);
    let Some(start) = start.map(|n| n as usize) else { return 0..0 };
    let run = day.run[start];
    let mut stop = start;
    while stop < day.len() && day.run[stop] == run {
        stop += 1;
    }
    start..stop
}

/// Residuals of one day for fitting: what the constraints do not explain, per stop event.
pub struct Residuals {
    pub stop: Vec<i32>,
    pub arrival: Vec<u8>,
    pub before: Vec<i16>,
    pub residual: Vec<i16>,
    pub behind: Vec<u8>,
}

pub fn residuals(day: &Day, base: &Base) -> Residuals {
    let mut out = Residuals { stop: vec![], arrival: vec![], before: vec![], residual: vec![], behind: vec![] };
    for node in 0..day.len() {
        if !base.alive[node] || day.kind[node] == Kind::Pass {
            continue;
        }
        // Passes are interpolated from the arrival, so an arrival is judged against the whole leg.
        let mut start = base.prev[node];
        let mut min = base.min[node];
        while start != NO_NODE && day.kind[start as usize] == Kind::Pass {
            min += base.min[start as usize];
            start = base.prev[start as usize];
        }
        let mut ready = day.planned[node];
        let mut before = 0;
        if start != NO_NODE {
            let s = start as usize;
            ready = ready.max(base.time[s] + min);
            before = base.time[s] - day.planned[s];
        }
        for &l in base.links_in.of(node) {
            let link = &day.links[l as usize];
            if let (true, Some(min), i32::MAX) = (link.believed(), base.link_min[l as usize], link.patience) {
                ready = ready.max(base.time[link.from as usize] + min);
            }
        }
        out.stop.push(day.stop[node] as i32);
        out.arrival.push((day.kind[node] == Kind::Arrival) as u8);
        out.before.push(before.clamp(-3000, 30000) as i16);
        out.residual.push((base.time[node] - ready).clamp(-3000, 30000) as i16);
        out.behind.push(base.behind[node] as u8);
    }
    out
}
