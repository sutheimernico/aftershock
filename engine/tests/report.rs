mod common;
use common::*;
use domino_engine::base::Cause;
use domino_engine::report::{report, trace};
use domino_engine::whatif::{Closure, Draw, Target, WhatIf};

fn chain_world() -> World {
    // Three runs of one train set: each starts where and shortly after the one before ends (same place numbers reused).
    let runs = [local(3, 600, |_| (0, 0)), local(3, 627, |_| (0, 0)), local(3, 654, |_| (0, 0))];
    let link = |from, to| LinkRow { from, to, min: 50, patience: u16::MAX, belief: 90, kind: 1 };
    world(&line_net(3, 0), &day_pack(&runs, &[link(2, 3), link(5, 6)]))
}

#[test]
fn report_counts_trains_minutes_and_the_chain_between_runs() {
    let w = chain_world();
    let mut sim = WhatIf::new(&w.day, &w.net);
    let closure = Closure { target: Target::Section(0), from: 6000, until: 6300 };
    sim.run(&w.day, &w.net, &w.base, &[closure], Draw { seed: 0 });
    let r = report(&w.day, &w.base, &sim);
    // 30 late at the start, 25 at the end; next run 25 -> 20; the last one 20 -> 15.
    assert_eq!(r.hit, 3);
    assert_eq!(r.runs.iter().map(|h| h.peak / 10).collect::<Vec<_>>(), [30, 25, 20]);
    assert_eq!(r.runs.iter().map(|h| h.parent).collect::<Vec<_>>(), [None, Some(0), Some(1)]);
    assert_eq!(r.runs[0].cause, Cause::Closure);
    assert_eq!(r.runs[1].cause, Cause::Turnaround);
    let own: Vec<i64> = r.runs.iter().map(|h| h.own / 10).collect();
    assert_eq!(own, [28 + 25, 23 + 20, 18 + 15]);
    assert_eq!(r.runs[0].downstream / 10, own.iter().sum::<i64>());
    assert_eq!(r.minutes, own.iter().sum::<i64>() as f32);
    // The first train stands still from 600 to 630 and gets later minute by minute.
    assert_eq!([r.curve[119], r.curve[122], r.curve[124]], [0.0, 15.0, 25.0]);
    // From 627 the next run is overdue as well while it waits for the train set: two late trains at most.
    assert!(r.curve.iter().copied().fold(0.0, f32::max) <= 30.0 + 25.0);
    let calm = r.calm.unwrap();
    assert!((6900..=7000).contains(&calm), "last arrival at 691, calm at {calm}");
}

#[test]
fn nothing_closed_means_an_empty_report() {
    let w = random_world(3);
    let mut sim = WhatIf::new(&w.day, &w.net);
    sim.run(&w.day, &w.net, &w.base, &[], Draw { seed: 0 });
    let r = report(&w.day, &w.base, &sim);
    assert_eq!((r.hit, r.minutes, r.calm, r.runs.len()), (0, 0.0, None, 0));
}

#[test]
fn trace_walks_back_to_the_closure_through_two_turnarounds() {
    let w = chain_world();
    let mut sim = WhatIf::new(&w.day, &w.net);
    let closure = Closure { target: Target::Section(0), from: 6000, until: 6300 };
    sim.run(&w.day, &w.net, &w.base, &[closure], Draw { seed: 0 });
    let last = w.day.stop_arr[8] as usize;
    let steps = trace(&w.day, &w.base, Some(&sim), last);
    let causes: Vec<_> = steps.iter().map(|s| s.cause).collect();
    assert_eq!(causes.iter().filter(|&&c| c == Cause::Turnaround).count(), 2);
    assert_eq!(*causes.last().unwrap(), Cause::Closure);
    assert_eq!(steps[0].delay, 150);
    assert_eq!(trace(&w.day, &w.base, None, last).len(), 1, "punctual on the real day");
}

#[test]
fn trace_names_the_place_where_a_real_delay_began() {
    let late = local(4, 600, |p| if p < 2 { (0, 0) } else { (12, 11) });
    let w = world(&line_net(4, 0), &day_pack(&[late], &[]));
    let steps = trace(&w.day, &w.base, None, w.day.stop_arr[3] as usize);
    let origin = steps.iter().max_by_key(|s| s.added).unwrap();
    assert_eq!((origin.node, origin.added), (w.day.stop_arr[2], 120));
}
