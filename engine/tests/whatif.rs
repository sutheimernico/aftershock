mod common;
use common::*;
use domino_engine::base::Cause;
use domino_engine::graph::NO_SECTION;
use domino_engine::whatif::{Closure, Draw, Target, WhatIf};

fn delay(w: &World, sim: &WhatIf, stop: usize) -> i32 {
    let n = w.day.stop_dep[stop] as usize;
    (sim.time[n] - w.day.planned[n]) / 10
}

#[test]
fn rerun_without_effect_reproduces_the_real_day_for_every_draw() {
    for seed in 0..60 {
        let w = random_world(seed);
        let mut sim = WhatIf::new(&w.day, &w.net);
        for draw in 0..6 {
            let nothing = Closure { target: Target::Place(0), from: 0, until: 0 };
            sim.run(&w.day, &w.net, &w.base, &[nothing], Draw { seed: draw });
            let off = (0..w.day.len()).filter(|&n| w.base.alive[n] && sim.time[n] != w.base.time[n]).count();
            assert_eq!(off, 0, "world {seed}, draw {draw}");
        }
    }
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
                assert_eq!(sim.time[n], w.base.time[n]);
            }
            assert!(w.day.place[n] != 2 || !(4500..4900).contains(&sim.time[n]));
            let prev = w.base.prev[n];
            assert!(prev == u32::MAX || sim.time[n] >= sim.time[prev as usize], "time runs backwards");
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
    assert_eq!(sim.cause[n], Cause::Closure);
    assert_eq!(sim.cause[w.day.stop_arr[2] as usize], Cause::Run);
}

#[test]
fn queue_behind_a_closure_leaves_in_order_and_spaced() {
    let runs: Vec<_> = (0..5).map(|i| local(3, 600 + i * 5, |_| (0, 0))).collect();
    let w = world(&line_net(3, 30), &day_pack(&runs, &[]));
    let mut sim = WhatIf::new(&w.day, &w.net);
    let closure = Closure { target: Target::Section(1), from: 6100, until: 6500 };
    sim.run(&w.day, &w.net, &w.base, &[closure], Draw { seed: 0 });
    let left: Vec<_> = (0..5).map(|r| sim.time[w.day.stop_dep[r * 3 + 1] as usize]).collect();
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
        assert_eq!(sim.cause[n], Cause::Connection);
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
            .map(|n| (w.day.section[n], sim.time[n], n))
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
