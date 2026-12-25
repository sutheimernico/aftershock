//! Counterfactual rerun of a real day with closures added.
//!
//! Every event keeps the part of its real delay that no constraint explains. Without a closure the rerun reproduces the
//! day exactly; with one, only the consequences of the closure change.
//!
//! The rerun is incremental. An event is touched only if one of its constraints moved: its train or feeder is late, the
//! train ahead on its section changed, or it is due inside the closure. Everything else keeps its real time and is only
//! looked up. A closure reaches a few thousand of about a million events, which makes the answer interactive.
//! `reference` holds the plain full version; both must agree event by event.

use crate::base::{Base, Cause};
use crate::graph::{Day, Kind, Link, MINUTE, NEVER, NO_NODE, NO_SECTION, Net};
use std::cmp::Reverse;
use std::collections::BinaryHeap;

#[derive(Clone, Copy, Debug)]
pub enum Target {
    Place(u32),
    /// Undirected section number.
    Section(u32),
}

#[derive(Clone, Copy, Debug)]
pub struct Closure {
    pub target: Target,
    pub from: i32,
    pub until: i32,
}

/// One draw of everything the data cannot settle.
#[derive(Clone, Copy, Debug)]
pub struct Draw {
    /// 0 is the central scenario: likely links only, median slack use.
    pub seed: u64,
}

/// When event `n`, due at `at`, may happen at the earliest if a closure is in its way.
pub fn reopens(closures: &[Closure], day: &Day, n: usize, at: i32) -> Option<i32> {
    let place = day.place[n] as u32;
    let section = day.section[n];
    closures
        .iter()
        .filter(|c| at >= c.from && at < c.until)
        .filter(|c| match c.target {
            Target::Place(p) => p == place,
            Target::Section(s) => section != NO_SECTION && section / 2 == s,
        })
        .map(|c| c.until)
        .max()
}

/// Spacing of trains released one by one after a closure where the data show no headway for the section.
pub const RELEASE_GAP: i32 = 2 * MINUTE;
const UNPLANNED: i32 = i32::MIN;

pub fn mix(mut x: u64) -> u64 {
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    x ^ (x >> 31)
}

pub fn hash(seed: u64, stream: u64, index: u64) -> u64 {
    mix(seed.wrapping_mul(0x9e37_79b9_7f4a_7c15) ^ mix(stream << 56 | index))
}

/// The section a train arrives from.
pub fn entry_section(day: &Day, base: &Base, n: usize) -> Option<usize> {
    let prev = base.prev[n];
    let section = if prev == NO_NODE { NO_SECTION } else { day.section[prev as usize] };
    (section != NO_SECTION).then_some(section as usize)
}

/// Share of the timetable slack (in 1/256) this run leaves unused in this draw; the median in the central scenario.
pub fn unused_slack(net: &Net, draw: Draw, run: u32) -> i32 {
    let levels = net.unused_slack.len();
    let pick = if draw.seed == 0 { levels / 2 } else { hash(draw.seed, 1, run as u64) as usize % levels };
    net.unused_slack[pick] as i32
}

/// Published links always hold; inferred ones with their probability, or by majority in the central scenario.
pub fn link_exists(link: &Link, number: usize, draw: Draw) -> bool {
    if draw.seed == 0 {
        return link.believed();
    }
    link.kind == 0 || link.belief as u64 > hash(draw.seed, 2, number as u64) % 100
}

/// Everything one rerun reads but never changes.
struct World<'a> {
    day: &'a Day,
    net: &'a Net,
    base: &'a Base,
    closures: &'a [Closure],
    draw: Draw,
}

impl World<'_> {
    fn link_on(&self, l: usize) -> bool {
        self.base.link_min[l].is_some() && link_exists(&self.day.links[l], l, self.draw)
    }

    /// Hard links into `n` that exist in this draw: (feeding node, minimum time).
    fn feeders(&self, n: usize) -> impl Iterator<Item = (u32, i32)> + '_ {
        self.base.links_in.of(n).iter().filter_map(move |&l| {
            let l = l as usize;
            let link = &self.day.links[l];
            let hard = link.patience == i32::MAX && self.link_on(l);
            hard.then(|| (link.from, self.base.link_min[l].unwrap_or(link.min)))
        })
    }

    /// Events that cannot happen before `n`.
    fn successors(&self, n: usize) -> impl Iterator<Item = u32> + '_ {
        let next = self.base.next[n];
        let hard = self.base.links_out.of(n).iter().filter_map(move |&l| {
            let link = &self.day.links[l as usize];
            (link.patience == i32::MAX && self.link_on(l as usize)).then_some(link.to)
        });
        (next != NO_NODE).then_some(next).into_iter().chain(hard)
    }

    fn closed(&self, n: usize, at: i32) -> Option<i32> {
        reopens(self.closures, self.day, n, at)
    }

    fn claims(&self, section: u32) -> &[u32] {
        let s = section as usize;
        &self.base.claims[self.base.claim_first[s] as usize..self.base.claim_first[s + 1] as usize]
    }

    /// Distance `n` keeps to `ahead`.
    fn gap(&self, n: usize, ahead: usize, held: bool) -> i32 {
        let gap = self.base.gap[n] as i32;
        // Two trains that really left in the same minute are coupled or have a track each.
        match self.base.time[ahead] == self.base.time[n] {
            true => 0,
            false if held => gap.max(RELEASE_GAP),
            false => gap,
        }
    }
}

pub struct WhatIf {
    /// Times of touched events; read through `time_of`.
    time: Vec<i32>,
    cause: Vec<Cause>,
    by: Vec<u32>,
    /// Ready time of the valid queue entry of a touched event; older entries are ignored.
    wanted: Vec<i32>,
    touched_in: Vec<u32>,
    fired_in: Vec<u32>,
    /// Latest touched claim per section: (round, ready time, node).
    last: Vec<(u32, i32, u32)>,
    last_in: Vec<(u32, i32)>,
    round: u32,
    queue: BinaryHeap<Reverse<(i32, u32)>>,
    /// Every event the closure may have moved, in the order they were reached.
    pub touched: Vec<u32>,
}

impl WhatIf {
    pub fn new(day: &Day, net: &Net) -> Self {
        let n = day.len();
        Self {
            time: vec![0; n],
            cause: vec![Cause::Timetable; n],
            by: vec![NO_NODE; n],
            wanted: vec![0; n],
            touched_in: vec![0; n],
            fired_in: vec![0; n],
            last: vec![(0, 0, 0); net.headway.len()],
            last_in: vec![(0, 0); net.headway.len()],
            round: 0,
            queue: BinaryHeap::new(),
            touched: Vec::new(),
        }
    }

    fn is_touched(&self, n: usize) -> bool {
        self.touched_in[n] == self.round
    }

    fn is_fired(&self, n: usize) -> bool {
        self.fired_in[n] == self.round
    }

    /// Time of any event after the rerun.
    pub fn time_of(&self, base: &Base, n: usize) -> i32 {
        if self.is_fired(n) { self.time[n] } else { base.time[n] }
    }

    pub fn cause_of(&self, day: &Day, base: &Base, n: usize) -> (Cause, u32) {
        if self.is_fired(n) && self.time[n] != base.time[n] { (self.cause[n], self.by[n]) } else { base.cause(day, n) }
    }

    pub fn run(&mut self, day: &Day, net: &Net, base: &Base, closures: &[Closure], draw: Draw) {
        let w = World { day, net, base, closures, draw };
        self.round += 1;
        self.touched.clear();
        self.queue.clear();
        for c in closures {
            let due = |list: &[u32]| -> Vec<u32> {
                let first = list.partition_point(|&n| base.time[n as usize] < c.from);
                list[first..].iter().copied().take_while(|&n| base.time[n as usize] < c.until).collect()
            };
            let nodes = match c.target {
                Target::Place(p) if (p as usize) < net.places => due(base.at_place.of(p as usize)),
                Target::Section(s) if (s as usize) < net.headway.len() / 2 => {
                    [due(w.claims(2 * s)), due(w.claims(2 * s + 1))].concat()
                }
                _ => continue,
            };
            for n in nodes {
                self.schedule(&w, n as usize);
            }
        }
        while let Some(Reverse((now, node))) = self.queue.pop() {
            let n = node as usize;
            if self.is_fired(n) || self.wanted[n] != now {
                continue;
            }
            if day.kind[n] == Kind::Departure
                && let Some(retry) = self.waits_for_connection(&w, n, now)
            {
                self.enqueue(n, retry);
                continue;
            }
            self.time[n] = self.slot(&w, n, now);
            self.fired_in[n] = self.round;
            if day.section[n] != NO_SECTION {
                self.last[day.section[n] as usize] = (self.round, now, node);
                self.check_follower(&w, n, now);
            }
            for s in w.successors(n) {
                self.settle(&w, s as usize);
            }
        }
    }

    fn enqueue(&mut self, n: usize, ready: i32) {
        self.wanted[n] = ready;
        self.queue.push(Reverse((ready, n as u32)));
    }

    /// Take `n` out of its real slot and tell everyone who relied on it being there.
    fn touch(&mut self, w: &World, n: usize) {
        if self.is_touched(n) {
            return;
        }
        self.touched_in[n] = self.round;
        self.wanted[n] = UNPLANNED;
        self.touched.push(n as u32);
        if w.day.section[n] != NO_SECTION {
            let claims = w.claims(w.day.section[n]);
            let at = w.base.claim_at[n] as usize - w.base.claim_first[w.day.section[n] as usize] as usize;
            if let Some(&m) = claims[at + 1..].iter().find(|&&m| !self.is_touched(m as usize)) {
                let m = m as usize;
                // Without `n` in between, a moved train further ahead may now be the one to keep a distance from.
                let (round, ready, moved) = self.last[w.day.section[n] as usize];
                let close = round == self.round
                    && (ready, moved) < (w.base.ready_at[m], m as u32)
                    && w.base.time[m] < self.time[moved as usize] + w.gap(m, moved as usize, false);
                if w.base.behind[m] || close {
                    self.schedule(w, m);
                }
            }
        }
        for &l in w.base.links_out.of(n) {
            let link = &w.day.links[l as usize];
            if link.patience != i32::MAX && w.link_on(l as usize) {
                self.schedule(w, link.to as usize);
            }
        }
    }

    /// `n` has to be looked at again although its own train and feeders may be unchanged.
    fn schedule(&mut self, w: &World, n: usize) {
        if self.is_touched(n) {
            return;
        }
        self.touch(w, n);
        if !self.waits_for_touched(w, n) && self.wanted[n] == UNPLANNED {
            let ready = self.ready(w, n, None);
            self.enqueue(n, ready);
        }
    }

    fn waits_for_touched(&self, w: &World, n: usize) -> bool {
        let open = |p: u32| p != NO_NODE && self.is_touched(p as usize) && !self.is_fired(p as usize);
        open(w.base.prev[n]) || w.feeders(n).any(|(p, _)| open(p))
    }

    /// Something `n` depends on now has its final time.
    fn settle(&mut self, w: &World, n: usize) {
        if self.is_fired(n) || self.waits_for_touched(w, n) {
            return;
        }
        let ready = self.ready(w, n, None);
        if !self.is_touched(n) {
            if ready == w.base.ready_at[n] {
                return;
            }
            self.touch(w, n);
        }
        if self.wanted[n] != ready {
            self.enqueue(n, ready);
        }
        self.clear_ahead(w, n, ready);
    }

    /// `n` happens at `earliest` or later. Events further along that this must delay leave their real slots at once,
    /// long before their new time, because trains behind them may move up.
    fn clear_ahead(&mut self, w: &World, n: usize, earliest: i32) {
        let mut stack = vec![(n, earliest)];
        while let Some((n, at)) = stack.pop() {
            if at <= w.base.time[n] {
                continue;
            }
            for s in w.successors(n) {
                let s = s as usize;
                let ready = self.ready(w, s, Some((n as u32, at)));
                if ready > w.base.ready_at[s] && !self.is_fired(s) {
                    self.touch(w, s);
                    self.wanted[s] = UNPLANNED;
                    stack.push((s, ready));
                }
            }
        }
    }

    /// Earliest time of `n` given its train and feeders. `assumed` overrides the time of one predecessor.
    fn ready(&mut self, w: &World, n: usize, assumed: Option<(u32, i32)>) -> i32 {
        let base = w.base;
        let time = |p: u32| match assumed {
            Some((node, at)) if node == p => at,
            _ => self.time_of(base, p as usize),
        };
        let planned = w.day.planned[n];
        let (mut then, mut now) = (planned, planned);
        let (mut cause, mut by) = (Cause::Timetable, NO_NODE);
        let mut floor = 0;
        let prev = base.prev[n];
        if prev != NO_NODE {
            let duration = base.duration(n, unused_slack(w.net, w.draw, w.day.run[n]));
            then = then.max(base.time[prev as usize] + duration);
            floor = time(prev);
            if floor + duration > now {
                (now, cause, by) = (floor + duration, Cause::Run, prev);
            }
        }
        for (from, min) in w.feeders(n) {
            then = then.max(base.time[from as usize] + min);
            if time(from) + min > now {
                (now, cause, by) = (time(from) + min, Cause::Turnaround, from);
            }
        }
        self.cause[n] = cause;
        self.by[n] = by;
        (now + base.ready_at[n] - then).max(floor)
    }

    /// First ready, first served: the event takes the next free slot of its section, outside of any closure.
    fn slot(&mut self, w: &World, n: usize, ready: i32) -> i32 {
        let section = w.day.section[n];
        let ahead = if section == NO_SECTION { NO_NODE } else { self.ahead(w, section, (ready, n as u32)) };
        let entry = if section == NO_SECTION { entry_section(w.day, w.base, n) } else { None };
        let (mut at, mut held) = (ready, false);
        loop {
            while let Some(until) = w.closed(n, at) {
                (at, held) = (until, true);
                (self.cause[n], self.by[n]) = (Cause::Closure, NO_NODE);
            }
            let free = if ahead != NO_NODE {
                self.time_of(w.base, ahead as usize) + w.gap(n, ahead as usize, held)
            } else {
                match entry.map(|e| self.last_in[e]) {
                    Some((round, last)) if held && round == self.round => last + RELEASE_GAP,
                    _ => NEVER,
                }
            };
            if free <= at {
                break;
            }
            at = free;
            // Whoever stood at the closure anyway is held by it, not by the train in front.
            if ahead != NO_NODE && !held {
                (self.cause[n], self.by[n]) = (Cause::Headway, ahead);
            }
        }
        if let (true, Some(entry)) = (held, entry) {
            self.last_in[entry] = (self.round, at);
        }
        at
    }

    /// Latest claim of the section before `key`, among moved and unmoved trains.
    fn ahead(&self, w: &World, section: u32, key: (i32, u32)) -> u32 {
        let claims = w.claims(section);
        let before = claims.partition_point(|&c| (w.base.ready_at[c as usize], c) < key);
        let unmoved = claims[..before].iter().rev().find(|&&c| !self.is_touched(c as usize)).copied();
        let (round, ready, moved) = self.last[section as usize];
        match unmoved {
            Some(c) if round != self.round || (w.base.ready_at[c as usize], c) > (ready, moved) => c,
            _ if round == self.round => moved,
            _ => NO_NODE,
        }
    }

    /// The next unmoved train on the section may have to wait for `n` now.
    fn check_follower(&mut self, w: &World, n: usize, ready: i32) {
        let claims = w.claims(w.day.section[n]);
        let from = claims.partition_point(|&c| (w.base.ready_at[c as usize], c) <= (ready, n as u32));
        if let Some(&m) = claims[from..].iter().find(|&&c| !self.is_touched(c as usize)) {
            let m = m as usize;
            if w.base.behind[m] || w.base.time[m] < self.time[n] + w.gap(m, n, false) {
                self.schedule(w, m);
            }
        }
    }

    /// Links a run waits for only for a while are polled, because the feeder may never make it in time.
    fn waits_for_connection(&mut self, w: &World, n: usize, now: i32) -> Option<i32> {
        for &l in w.base.links_in.of(n) {
            let link = &w.day.links[l as usize];
            if link.patience == i32::MAX || !w.link_on(l as usize) {
                continue;
            }
            let from = link.from as usize;
            let min = w.base.link_min[l as usize].unwrap_or(link.min);
            let limit = w.day.planned[n] + link.patience;
            let known = match self.is_touched(from) {
                true => self.is_fired(from),
                false => (w.base.ready_at[from], link.from) < (now, n as u32),
            };
            let boarded = self.time_of(w.base, from) + min;
            if known && now >= boarded || now >= limit {
                continue;
            }
            self.cause[n] = Cause::Connection;
            self.by[n] = link.from;
            return Some(if known { boarded.min(limit) } else { (now + MINUTE).min(limit) });
        }
        None
    }
}
