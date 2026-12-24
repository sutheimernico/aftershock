//! Plain full rerun of the day: every event after the closure is processed in order of (ready time, node).
//!
//! Slow and simple on purpose. The interactive engine in `whatif` touches only what changes; the tests hold it to the
//! result of this one.

use crate::base::{Base, Cause};
use crate::graph::{Day, Kind, MINUTE, NEVER, NO_NODE, NO_SECTION, Net};
use crate::whatif::{Closure, Draw, RELEASE_GAP, Target, entry_section, link_exists, unused_slack};
use std::cmp::Reverse;
use std::collections::BinaryHeap;

const NO_CLOSURE: i32 = i32::MIN;

pub struct Reference {
    pub time: Vec<i32>,
    pub cause: Vec<Cause>,
    pub by: Vec<u32>,
    pending: Vec<u16>,
    done: Vec<bool>,
    link_on: Vec<bool>,
    last: Vec<u32>,
    last_in: Vec<i32>,
    closed_place: Vec<(i32, i32)>,
    closed_section: Vec<(i32, i32)>,
    queue: BinaryHeap<Reverse<(i32, u32)>>,
}

impl Reference {
    pub fn new(day: &Day, net: &Net) -> Self {
        let n = day.len();
        Self {
            time: vec![0; n],
            cause: vec![Cause::Timetable; n],
            by: vec![NO_NODE; n],
            pending: vec![0; n],
            done: vec![false; n],
            link_on: vec![true; day.links.len()],
            last: vec![NO_NODE; net.headway.len()],
            last_in: vec![NEVER; net.headway.len()],
            closed_place: vec![(NO_CLOSURE, NO_CLOSURE); net.places],
            closed_section: vec![(NO_CLOSURE, NO_CLOSURE); net.headway.len() / 2 + 1],
            queue: BinaryHeap::new(),
        }
    }

    pub fn run(&mut self, day: &Day, net: &Net, base: &Base, closures: &[Closure], draw: Draw) {
        let start = closures.iter().map(|c| c.from).min().unwrap_or(i32::MAX);
        self.prepare(day, base, closures, draw, start);
        while let Some(Reverse((now, node))) = self.queue.pop() {
            let n = node as usize;
            if day.kind[n] == Kind::Departure
                && let Some(retry) = self.waits_for_connection(day, base, n, now)
            {
                self.queue.push(Reverse((retry, node)));
                continue;
            }
            self.time[n] = self.slot(day, base, n, now);
            self.done[n] = true;
            self.release(day, net, base, n, draw);
        }
    }

    /// First ready, first served: the event takes the next free slot of its section, outside of any closure.
    fn slot(&mut self, day: &Day, base: &Base, n: usize, ready: i32) -> i32 {
        let mut at = ready;
        let mut held = false;
        loop {
            if let Some(until) = self.closed(day, n, at) {
                held = true;
                at = until;
                self.cause[n] = Cause::Closure;
                self.by[n] = NO_NODE;
            }
            let free = self.free_from(day, base, n, held);
            if free <= at {
                break;
            }
            at = free;
            if day.section[n] != NO_SECTION {
                self.cause[n] = Cause::Headway;
                self.by[n] = self.last[day.section[n] as usize];
            }
        }
        if day.section[n] != NO_SECTION {
            self.last[day.section[n] as usize] = n as u32;
        } else if let (true, Some(entry)) = (held, entry_section(day, base, n)) {
            self.last_in[entry] = at;
        }
        at
    }

    fn free_from(&self, day: &Day, base: &Base, n: usize, held: bool) -> i32 {
        if day.section[n] == NO_SECTION {
            let entry = if held { entry_section(day, base, n) } else { None };
            return entry.map_or(NEVER, |s| self.last_in[s].saturating_add(RELEASE_GAP));
        }
        let ahead = self.last[day.section[n] as usize];
        if ahead == NO_NODE {
            return NEVER;
        }
        // Two trains that really left in the same minute are coupled or have a track each.
        let gap = match base.time[ahead as usize] == base.time[n] {
            true => 0,
            false if held => (base.gap[n] as i32).max(RELEASE_GAP),
            false => base.gap[n] as i32,
        };
        self.time[ahead as usize] + gap
    }

    fn prepare(&mut self, day: &Day, base: &Base, closures: &[Closure], draw: Draw, start: i32) {
        self.time.copy_from_slice(&base.time);
        self.cause.fill(Cause::Timetable);
        self.by.fill(NO_NODE);
        self.last_in.fill(NEVER);
        self.closed_place.fill((NO_CLOSURE, NO_CLOSURE));
        self.closed_section.fill((NO_CLOSURE, NO_CLOSURE));
        for c in closures {
            let slot = match c.target {
                Target::Place(p) => self.closed_place.get_mut(p as usize),
                Target::Section(s) => self.closed_section.get_mut(s as usize),
            };
            if let Some(slot) = slot {
                *slot = (c.from, c.until);
            }
        }
        for (i, link) in day.links.iter().enumerate() {
            self.link_on[i] = base.link_min[i].is_some() && link_exists(link, i, draw);
        }
        for section in 0..self.last.len() {
            let claims = &base.claims[base.claim_first[section] as usize..base.claim_first[section + 1] as usize];
            let before = claims.partition_point(|&c| base.time[c as usize] < start);
            self.last[section] = if before == 0 { NO_NODE } else { claims[before - 1] };
        }
        self.queue.clear();
        for n in 0..day.len() {
            self.done[n] = base.alive[n] && base.time[n] < start;
            if !base.alive[n] || base.time[n] < start {
                continue;
            }
            let prev = base.prev[n];
            let mut open = (prev != NO_NODE && base.time[prev as usize] >= start) as u16;
            for &l in base.links_in.of(n) {
                let link = &day.links[l as usize];
                let hard = self.link_on[l as usize] && link.patience == i32::MAX;
                open += (hard && base.time[link.from as usize] >= start) as u16;
            }
            self.pending[n] = open;
            if open == 0 {
                // Everything that could hold it happened before the closure, so it is ready as on the real day.
                self.queue.push(Reverse((base.ready_at[n], n as u32)));
            }
        }
    }

    fn closed(&self, day: &Day, n: usize, now: i32) -> Option<i32> {
        let inside = |(from, until): (i32, i32)| (now >= from && now < until).then_some(until);
        let place = inside(self.closed_place[day.place[n] as usize]);
        if place.is_some() || day.section[n] == NO_SECTION {
            return place;
        }
        inside(self.closed_section[day.section[n] as usize / 2])
    }

    /// Links a run waits for only for a while are polled, because the feeder may never make it in time.
    fn waits_for_connection(&mut self, day: &Day, base: &Base, n: usize, now: i32) -> Option<i32> {
        for &l in base.links_in.of(n) {
            let link = &day.links[l as usize];
            if !self.link_on[l as usize] || link.patience == i32::MAX {
                continue;
            }
            let from = link.from as usize;
            let min = base.link_min[l as usize].unwrap_or(link.min);
            let limit = day.planned[n] + link.patience;
            let known = self.done[from];
            let boarded = self.time[from] + min;
            if known && now >= boarded || now >= limit {
                continue;
            }
            self.cause[n] = Cause::Connection;
            self.by[n] = link.from;
            return Some(if known { boarded.min(limit) } else { (now + MINUTE).min(limit) });
        }
        None
    }

    fn release(&mut self, day: &Day, net: &Net, base: &Base, n: usize, draw: Draw) {
        let next = base.next[n];
        if next != NO_NODE {
            self.settle(day, net, base, next as usize, draw);
        }
        for i in 0..base.links_out.of(n).len() {
            let l = base.links_out.of(n)[i] as usize;
            if self.link_on[l] && day.links[l].patience == i32::MAX {
                self.settle(day, net, base, day.links[l].to as usize, draw);
            }
        }
    }

    /// One predecessor of `n` is done. When it was the last one, the event becomes ready.
    fn settle(&mut self, day: &Day, net: &Net, base: &Base, n: usize, draw: Draw) {
        if self.pending[n] == 0 {
            return;
        }
        self.pending[n] -= 1;
        if self.pending[n] > 0 {
            return;
        }
        let unused = unused_slack(net, draw, day.run[n]);
        let planned = day.planned[n];
        let (mut then, mut now) = (planned, planned);
        let (mut cause, mut by) = (Cause::Timetable, NO_NODE);
        let prev = base.prev[n];
        if prev != NO_NODE {
            let duration = base.duration(n, unused);
            then = then.max(base.time[prev as usize] + duration);
            let at = self.time[prev as usize] + duration;
            if at > now {
                (now, cause, by) = (at, Cause::Run, prev);
            }
        }
        for &l in base.links_in.of(n) {
            let link = &day.links[l as usize];
            if !self.link_on[l as usize] || link.patience != i32::MAX {
                continue;
            }
            let min = base.link_min[l as usize].unwrap_or(link.min);
            then = then.max(base.time[link.from as usize] + min);
            let at = self.time[link.from as usize] + min;
            if at > now {
                (now, cause, by) = (at, Cause::Turnaround, link.from);
            }
        }
        let residual = base.ready_at[n] - then;
        self.cause[n] = cause;
        self.by[n] = by;
        let floor = if prev == NO_NODE { 0 } else { self.time[prev as usize] };
        self.queue.push(Reverse(((now + residual).max(floor), n as u32)));
    }
}
