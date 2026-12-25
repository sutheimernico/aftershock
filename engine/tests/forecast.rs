mod common;
use common::*;
use domino_engine::forecast::{ALL, Features, Forecaster};
use domino_engine::graph::{Day, LEVELS, Net};
use domino_engine::pack::NONE16;

const NOW: i32 = 5000;

/// The most important test here: nothing after `now` may influence the forecast.
#[test]
fn the_future_does_not_leak_into_the_forecast() {
    let net = Net::parse(&line_net(6, 25)).unwrap();
    let run = |scramble: bool| {
        let runs: Vec<_> = (0..40)
            .map(|i| {
                let start = 300 + i * 7;
                let mut stops = local(6, start, |p| ((i + p as i16) % 9, (i + p as i16) % 9));
                if scramble {
                    for s in &mut stops {
                        if s.pa != NONE16 && (s.pa + s.da) as i32 * 10 > NOW {
                            s.da = 90 + i;
                        }
                        if s.pd != NONE16 && (s.pd + s.dd) as i32 * 10 > NOW {
                            s.dd = 95 + i;
                        }
                        if s.pd != NONE16 && s.pd as i32 * 10 > NOW && i % 5 == 0 {
                            s.flags = 3;
                        }
                    }
                }
                stops
            })
            .collect();
        let link =
            |i: i32| LinkRow { from: i * 6 + 5, to: (i + 12) * 6, min: 50, patience: u16::MAX, belief: 60, kind: 1 };
        let day = Day::parse(&day_pack(&runs, &(0..25).map(link).collect::<Vec<_>>()), &net).unwrap();
        let f = Forecaster::new(&day, &net).run(NOW, 1200, 20, ALL, 1);
        (f.nodes, f.delays)
    };
    let (truth, scrambled) = (run(false), run(true));
    assert!(truth.0.len() > 50);
    assert_eq!(truth.0, scrambled.0);
    assert_eq!(truth.1, scrambled.1);
}

#[test]
fn an_overdue_train_is_never_predicted_in_the_past() {
    let net = Net::parse(&line_net(4, 0)).unwrap();
    // Left on time at 480, due at 490, has still not arrived at 500.
    let runs = [local(4, 480, |p| if p == 0 { (0, 0) } else { (40, 40) })];
    let day = Day::parse(&day_pack(&runs, &[]), &net).unwrap();
    let f = Forecaster::new(&day, &net).run(NOW, 600, 50, ALL, 3);
    for (i, &n) in f.nodes.iter().enumerate() {
        for d in &f.delays[i * 50..(i + 1) * 50] {
            assert!(day.planned[n as usize] + *d as i32 > NOW);
        }
    }
    assert!(f.quantile(0, 0.5) > 100, "ten minutes overdue already");
}

#[test]
fn a_late_feeder_delays_the_next_run_through_the_turnaround() {
    let net = Net::parse(&line_net(3, 0)).unwrap();
    // First run is 30 late at place 1, second run starts with the same train 12 minutes after its planned arrival.
    let runs = [local(3, 470, |_| (30, 30)), local(3, 504, |_| (25, 25))];
    let link = LinkRow { from: 2, to: 3, min: 50, patience: u16::MAX, belief: 100, kind: 1 };
    let day = Day::parse(&day_pack(&runs, &[link]), &net).unwrap();
    let median = |use_: Features| {
        let f = Forecaster::new(&day, &net).run(5130, 600, 11, use_, 5);
        let i = f.nodes.iter().position(|&n| n == day.stop_dep[3]).unwrap();
        f.quantile(i, 0.5)
    };
    // Departs place 1 at 512, arrives at 520, leaves again at 525: 21 minutes late.
    assert_eq!(median(ALL), 210);
    assert!(median(Features { turnarounds: false, ..ALL }) < 110);
}

#[test]
fn more_noise_gives_wider_bands() {
    let bytes = line_net(6, 0);
    let mut net = Net::parse(&bytes).unwrap();
    let day = Day::parse(&day_pack(&[local(6, 480, |_| (0, 0))], &[]), &net).unwrap();
    net.noise = (0..2 * LEVELS).map(|i| (i % LEVELS) as i16 * 5).collect();
    let f = Forecaster::new(&day, &net).run(4805, 900, 200, ALL, 9);
    let width = |i| f.quantile(i, 0.9) - f.quantile(i, 0.1);
    assert!(width(0) > 40);
    assert!(f.quantile(f.nodes.len() - 1, 0.5) > f.quantile(0, 0.5), "delays accumulate");
}

#[test]
fn a_closure_the_forecast_is_told_about_holds_trains_until_it_ends() {
    use domino_engine::whatif::{Closure, Target};
    let net = Net::parse(&line_net(4, 30)).unwrap();
    let runs = [local(4, 505, |_| (0, 0)), local(4, 560, |_| (0, 0))];
    let day = Day::parse(&day_pack(&runs, &[]), &net).unwrap();
    let mut open = Forecaster::new(&day, &net);
    let free = open.run(NOW, 1500, 4, ALL, 1);
    assert!(free.delays.iter().all(|&d| d == 0));
    // The first train is due at place 1 at 515 and has to stand until 545.
    open.closures.push(Closure { target: Target::Place(1), from: 5100, until: 5450 });
    let f = open.run(NOW, 1500, 4, ALL, 1);
    let late = |stop: usize| {
        let i = f.nodes.iter().position(|&n| n == day.stop_arr[stop]).unwrap();
        f.quantile(i, 0.5)
    };
    assert_eq!(late(1), 300);
    assert_eq!(late(3), 300 - 20 - 40, "slack of two stops and two legs is used up");
    assert_eq!(late(5), 0, "the second train comes after the closure");
}

/// Regression: an express between two far stops was put behind every train seen on its way since, as if it had stood still.
#[test]
fn an_express_does_not_queue_behind_trains_that_used_the_line_after_it() {
    let net = Net::parse(&line_net(6, 25)).unwrap();
    // Due at the far end at 505. The stopping train follows it on the same sections.
    let mut fast = express(6, 460);
    (fast[0].dd, fast[1].da) = (0, 0);
    let runs = [fast, local(6, 466, |_| (0, 0))];
    let day = Day::parse(&day_pack(&runs, &[]), &net).unwrap();
    let f = Forecaster::new(&day, &net).run(NOW, 600, 21, ALL, 3);
    let i = f.nodes.iter().position(|&n| n == day.stop_arr[1]).unwrap();
    assert!(f.quantile(i, 0.5) <= 10, "{} tenths late, but it is on time", f.quantile(i, 0.5));
}
