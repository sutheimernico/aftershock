//! Condenses one rerun into what people ask: which trains, how bad, until when, and through which links it spread.

use crate::base::{Base, Cause};
use crate::graph::{Day, Kind, MINUTE, NO_NODE};
use crate::whatif::WhatIf;

pub const BIN: i32 = 5 * MINUTE;
pub const BINS: usize = 432; // 36 hours
/// Extra delay from which on a train counts as hit.
pub const HIT: i32 = 3 * MINUTE;
/// The wave is over once the extra delay of all moving trains stays below this share of its peak.
const CALM_SHARE: f32 = 0.05;

#[derive(Clone, Debug)]
pub struct RunHit {
    pub run: u32,
    /// First event with at least a minute of extra delay.
    pub first: u32,
    pub peak: i32,
    pub at_end: i32,
    /// Extra minutes summed over the arrivals of the run, in tenths.
    pub own: i64,
    pub cause: Cause,
    /// Index into `runs` of the run that passed the delay on.
    pub parent: Option<usize>,
    /// `own` of this run and of everything it infected.
    pub downstream: i64,
}

pub struct Report {
    /// Extra delay (minutes) carried by all moving trains, per five-minute bin.
    pub curve: Vec<f32>,
    pub runs: Vec<RunHit>,
    pub hit: u32,
    /// Extra delay minutes summed over all arrivals.
    pub minutes: f32,
    /// End of the wave in tenths, `None` if nothing happened.
    pub calm: Option<i32>,
}

pub fn report(day: &Day, base: &Base, sim: &WhatIf) -> Report {
    let mut touched_runs: Vec<u32> = sim.touched.iter().map(|&n| day.run[n as usize]).collect();
    touched_runs.sort_unstable();
    touched_runs.dedup();

    let mut change = vec![0f32; BINS + 1];
    let mut runs = Vec::new();
    for &run in &touched_runs {
        let Some(hit) = follow_run(day, base, sim, run, &mut change) else { continue };
        runs.push(hit);
    }
    // A parent is always hit before its children, so summing up from the latest to the earliest is complete.
    runs.sort_by_key(|h| (sim.time_of(base, h.first as usize), h.first));
    let position: std::collections::HashMap<u32, usize> = runs.iter().enumerate().map(|(i, h)| (h.run, i)).collect();
    for (i, hit) in runs.iter_mut().enumerate() {
        let (cause, by) = sim.cause_of(day, base, hit.first as usize);
        let source = if by == NO_NODE { None } else { position.get(&day.run[by as usize]).copied() };
        hit.cause = cause;
        hit.parent = source.filter(|&p| p < i);
    }
    for i in (0..runs.len()).rev() {
        if let Some(p) = runs[i].parent {
            runs[p].downstream += runs[i].downstream;
        }
    }

    let mut level = 0.0;
    let curve: Vec<f32> = change[..BINS]
        .iter()
        .map(|c| {
            level += c;
            (level / MINUTE as f32).max(0.0)
        })
        .collect();
    let peak = curve.iter().copied().fold(0.0, f32::max);
    let calm = curve.iter().rposition(|&v| v > peak * CALM_SHARE).map(|b| (b as i32 + 1) * BIN);
    Report {
        hit: runs.iter().filter(|r| r.peak >= HIT).count() as u32,
        minutes: runs.iter().map(|r| r.own).sum::<i64>() as f32 / MINUTE as f32,
        calm: calm.filter(|_| peak > 0.0),
        curve,
        runs,
    }
}

fn bin(time: i32) -> usize {
    (time.max(0) / BIN).min(BINS as i32) as usize
}

fn follow_run(day: &Day, base: &Base, sim: &WhatIf, run: u32, change: &mut [f32]) -> Option<RunHit> {
    let nodes =
        crate::base::nodes_of(day, day.run_first[run as usize] as usize, day.run_first[run as usize + 1] as usize);
    let mut hit: Option<RunHit> = None;
    let mut carried = 0;
    for n in nodes.filter(|&n| base.alive[n]) {
        let time = sim.time_of(base, n);
        let extra = time - base.time[n];
        // A held train gets later minute by minute while it stands there, not all at once when it moves again.
        let mut at = time - (extra - carried).max(0);
        while at < time {
            let end = ((at / BIN + 1) * BIN).min(time);
            change[bin(at)] += (end - at) as f32;
            at = end;
        }
        change[bin(time)] += (extra - carried).min(0) as f32;
        carried = extra;
        if hit.is_none() && extra >= MINUTE {
            hit = Some(RunHit {
                run,
                first: n as u32,
                peak: 0,
                at_end: 0,
                own: 0,
                cause: Cause::Timetable,
                parent: None,
                downstream: 0,
            });
        }
        if let Some(h) = &mut hit {
            h.peak = h.peak.max(extra);
            h.at_end = extra;
            if day.kind[n] == Kind::Arrival {
                h.own += extra as i64;
                h.downstream += extra as i64;
            }
        }
        if base.next[n] == NO_NODE {
            change[bin(time)] -= carried as f32;
        }
    }
    hit
}

/// One step of the way back from a late event to where its delay began.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Step {
    pub node: u32,
    pub cause: Cause,
    /// Delay at this event, tenths.
    pub delay: i32,
    /// Delay gained since the event it points to; negative where slack was used.
    pub added: i32,
}

/// Walks the binding constraints back from `node`. `rerun` = None explains the real day.
pub fn trace(day: &Day, base: &Base, rerun: Option<&WhatIf>, node: usize) -> Vec<Step> {
    let mut steps = Vec::new();
    let mut n = node;
    loop {
        let time = rerun.map_or(base.time[n], |s| s.time_of(base, n));
        let (cause, by) = rerun.map_or_else(|| base.cause(day, n), |s| s.cause_of(day, base, n));
        let delay = time - day.planned[n];
        let before = match by {
            NO_NODE => 0,
            by => rerun.map_or(base.time[by as usize], |s| s.time_of(base, by as usize)) - day.planned[by as usize],
        };
        steps.push(Step { node: n as u32, cause, delay, added: delay - before });
        if by == NO_NODE || delay < MINUTE || steps.len() > 4000 {
            return steps;
        }
        n = by as usize;
    }
}
