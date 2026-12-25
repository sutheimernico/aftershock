mod common;
use common::*;
use domino_engine::base::Cause;
use domino_engine::graph::NO_SECTION;
use domino_engine::reference::Reference;
use domino_engine::whatif::{Closure, Draw, Target, WhatIf};

fn delay(w: &World, sim: &WhatIf, stop: usize) -> i32 {
    let n = w.day.stop_dep[stop] as usize;
    (sim.time_of(&w.base, n) - w.day.planned[n]) / 10
}

/// The full rerun processes every event from midnight on, so this tests the explanation of the real day itself.
#[test]
fn rerun_without_closure_reproduces_the_real_day_for_every_draw() {
    for seed in 0..60 {
        let w = random_world(seed);
        let mut full = Reference::new(&w.day, &w.net);
        for draw in 0..6 {
            let nothing = Closure { target: Target::Place(0), from: 0, until: 0 };
            full.run(&w.day, &w.net, &w.base, &[nothing], Draw { seed: draw });
            let off: Vec<_> = (0..w.day.len()).filter(|&n| w.base.alive[n] && full.time[n] != w.base.time[n]).collect();
            assert!(off.is_empty(), "world {seed}, draw {draw}: {off:?}");
        }
    }
}

#[test]
fn overlapping_closures_hold_until_the_last_one_ends() {
    let w = world(&line_net(3, 0), &day_pack(&[local(3, 600, |_| (0, 0))], &[]));
    let shut = [
        Closure { target: Target::Place(1), from: 6100, until: 6300 },
        Closure { target: Target::Section(1), from: 6200, until: 6600 },
        Closure { target: Target::Place(1), from: 6100, until: 6150 },
    ];
    let (mut sim, mut full) = (WhatIf::new(&w.day, &w.net), Reference::new(&w.day, &w.net));
    sim.run(&w.day, &w.net, &w.base, &shut, Draw { seed: 0 });
    full.run(&w.day, &w.net, &w.base, &shut, Draw { seed: 0 });
    let left = w.day.stop_dep[1] as usize;
    assert_eq!((sim.time_of(&w.base, left), full.time[left]), (6600, 6600));
}

#[test]
fn the_central_scenario_uses_the_median_of_the_slack() {
    let mut w = world(&line_net(3, 0), &day_pack(&[local(3, 600, |_| (0, 0))], &[]));
    w.net.unused_slack = vec![0, 100, 256];
    assert_eq!(domino_engine::whatif::unused_slack(&w.net, Draw { seed: 0 }, 0), 100);
}

#[test]
fn nothing_happens_before_the_closure_and_nobody_moves_inside_it() {
    for seed in 0..40 {
        let w = random_world(seed);
        let mut sim = WhatIf::new(&w.day, &w.net);
        let closure = Closure { target: Target::Place(2), from: 4500, until: 4900 };
        sim.run(&w.day, &w.net, &w.base, &[closure], Draw { seed });
        for n in (0..w.day.len()).filter(|&n| w.base.alive[n]) {
            if w.base.time[n] < 4500 {
                assert_eq!(sim.time_of(&w.base, n), w.base.time[n]);
            }
            assert!(w.day.place[n] != 2 || !(4500..4900).contains(&sim.time_of(&w.base, n)));
            let prev = w.base.prev[n];
            assert!(
                prev == u32::MAX || sim.time_of(&w.base, n) >= sim.time_of(&w.base, prev as usize),
                "time runs backwards"
            );
        }
    }
}

#[test]
fn slack_absorbs_delay_and_the_rest_arrives() {
    // One train, held 30 minutes at place 1. Each leg gives back 2 minutes, each stop 1.
    let w = world(&line_net(5, 0), &day_pack(&[local(5, 600, |_| (0, 0))], &[]));
    let mut sim = WhatIf::new(&w.day, &w.net);
    let closure = Closure { target: Target::Place(1), from: 6120, until: 6420 };
    sim.run(&w.day, &w.net, &w.base, &[closure], Draw { seed: 0 });
    assert_eq!([1, 2, 3].map(|s| delay(&w, &sim, s)), [30, 27, 24]);
    let n = w.day.stop_dep[1] as usize;
    assert_eq!(sim.cause_of(&w.day, &w.base, n).0, Cause::Closure);
    assert_eq!(sim.cause_of(&w.day, &w.base, w.day.stop_arr[2] as usize).0, Cause::Run);
}

#[test]
fn queue_behind_a_closure_leaves_in_order_and_spaced() {
    let runs: Vec<_> = (0..5).map(|i| local(3, 600 + i * 5, |_| (0, 0))).collect();
    let w = world(&line_net(3, 30), &day_pack(&runs, &[]));
    let mut sim = WhatIf::new(&w.day, &w.net);
    let closure = Closure { target: Target::Section(1), from: 6100, until: 6500 };
    sim.run(&w.day, &w.net, &w.base, &[closure], Draw { seed: 0 });
    let left: Vec<_> = (0..5).map(|r| sim.time_of(&w.base, w.day.stop_dep[r * 3 + 1] as usize)).collect();
    assert_eq!(left, [6500, 6530, 6560, 6590, 6620]);
}

#[test]
fn turnaround_hands_the_delay_to_the_next_run_only_if_believed() {
    let runs = [local(3, 600, |_| (0, 0)), local(3, 640, |_| (0, 0))];
    for (belief, expected) in [(90, 20), (10, 0)] {
        let link = LinkRow { from: 2, to: 3, min: 50, patience: u16::MAX, belief, kind: 1 };
        let w = world(&line_net(3, 0), &day_pack(&runs, &[link]));
        let mut sim = WhatIf::new(&w.day, &w.net);
        // Held for 38 minutes at the start: arrives 33 late at 655, plus 5 to turn around: 660 instead of 640.
        let closure = Closure { target: Target::Place(0), from: 6000, until: 6380 };
        sim.run(&w.day, &w.net, &w.base, &[closure], Draw { seed: 0 });
        // The second run starts at 640 from place 0 and is not affected by the closure itself.
        assert_eq!(delay(&w, &sim, 3), expected, "belief {belief}");
    }
}

#[test]
fn connection_waits_but_not_forever() {
    let runs = [local(3, 600, |_| (0, 0)), local(3, 627, |_| (0, 0))];
    for (until, expected) in [(6110, 5), (6300, 6)] {
        let link = LinkRow { from: 2, to: 3, min: 40, patience: 60, belief: 90, kind: 2 };
        let w = world(&line_net(3, 0), &day_pack(&runs, &[link]));
        let mut sim = WhatIf::new(&w.day, &w.net);
        let closure = Closure { target: Target::Section(0), from: 6000, until };
        sim.run(&w.day, &w.net, &w.base, &[closure], Draw { seed: 0 });
        let n = w.day.stop_dep[3] as usize;
        assert_eq!(delay(&w, &sim, 3), expected, "closure until {until}");
        assert_eq!(sim.cause_of(&w.day, &w.base, n).0, Cause::Connection);
    }
}

#[test]
fn trains_keep_their_distance_in_the_rerun() {
    for seed in 0..40 {
        let w = random_world(seed);
        let mut sim = WhatIf::new(&w.day, &w.net);
        let closure = Closure { target: Target::Place(3), from: 4300, until: 4900 };
        sim.run(&w.day, &w.net, &w.base, &[closure], Draw { seed: 0 });
        let mut claims: Vec<_> = (0..w.day.len())
            .filter(|&n| w.base.alive[n] && w.day.section[n] != NO_SECTION)
            .map(|n| (w.day.section[n], sim.time_of(&w.base, n), n))
            .collect();
        claims.sort_unstable();
        for pair in claims.windows(2) {
            let ((s, t, a), (r, u, b)) = (pair[0], pair[1]);
            let coupled = w.base.time[a] == w.base.time[b];
            if s == r && !coupled {
                let need = (w.base.gap[b] as i32).min(w.base.gap[a] as i32);
                assert!(u - t >= need.min(25), "world {seed}: {} apart, {need} needed", u - t);
            }
        }
    }
}

/// The incremental engine must give the same answer as rerunning the whole day.
#[test]
fn incremental_equals_full_rerun() {
    let mut moved = 0;
    for seed in 0..1500 {
        let w = random_world(seed);
        let (mut fast, mut full) = (WhatIf::new(&w.day, &w.net), Reference::new(&w.day, &w.net));
        for (i, target) in
            [Target::Place(2), Target::Section(3), Target::Place(0), Target::Place(5)].into_iter().enumerate()
        {
            let from = 3300 + (seed as i32 * 37) % 3000;
            let closure = Closure { target, from, until: from + 50 + (seed as i32 * 13) % 700 };
            let draw = Draw { seed: seed * i as u64 };
            fast.run(&w.day, &w.net, &w.base, &[closure], draw);
            full.run(&w.day, &w.net, &w.base, &[closure], draw);
            for n in (0..w.day.len()).filter(|&n| w.base.alive[n]) {
                let (a, b) = (fast.time_of(&w.base, n), full.time[n]);
                assert_eq!(a, b, "world {seed} {closure:?} {draw:?}: node {n}, really at {}", w.base.time[n]);
                moved += (b != w.base.time[n]) as usize;
            }
        }
    }
    assert!(moved > 200_000, "the comparison needs real consequences, got {moved}");
}

#[test]
fn gaps_are_counted_per_section_and_coupled_trains_are_one() {
    // Two coupled trains, the next one 7 minutes later, one more 30 minutes later (outside the window).
    let runs: Vec<_> = [600, 600, 607, 637].iter().map(|&at| local(3, at, |_| (0, 0))).collect();
    let w = world(&line_net(3, 0), &day_pack(&runs, &[]));
    let mut counts = vec![0; w.net.headway.len() * 16];
    w.base.count_gaps(&w.day, 16, &mut counts);
    let section = w.day.section[w.day.stop_dep[0] as usize] as usize;
    let seen: Vec<_> = counts[section * 16..][..16].iter().enumerate().filter(|c| *c.1 > 0).collect();
    assert_eq!(seen, [(7, &1)]);
}
