//! Native command line: residuals for fitting, forecasts for the benchmark, what-if runs and timing.

use domino_engine::base::{Base, residuals};
use domino_engine::forecast::{Features, Forecaster};
use domino_engine::graph::{Day, Kind, MINUTE, Net};
use domino_engine::pack::Writer;
use domino_engine::reference::Reference;
use domino_engine::whatif::{Closure, Draw, Target, WhatIf};
use std::time::Instant;

const USAGE: &str = "domino gaps <net> <out> <day>...
domino residuals <net> <out dir> <day>...
domino forecast <net> <out dir> <times, minutes, comma separated> <horizon min> <samples> <links: tch or -, then @place:id:from:until if closed> <day>...
domino whatif <net> <day> <place|section> <id> <from min> <until min> <draws> <out>
domino bench <net> <day> <place>";

/// Gaps between trains are counted from 0 to 15 minutes, like `HEADWAY_WINDOW` in the fitting code.
const GAP_WINDOW: usize = 16;
/// Quantile levels written by `forecast`.
const LEVELS: [f32; 11] = [0.02, 0.05, 0.1, 0.25, 0.4, 0.5, 0.6, 0.75, 0.9, 0.95, 0.98];

fn read(path: &str) -> Result<Vec<u8>, String> {
    std::fs::read(path).map_err(|e| format!("{path}: {e}"))
}

fn write(path: &str, w: &Writer) -> Result<(), String> {
    std::fs::write(path, w.finish()).map_err(|e| format!("{path}: {e}"))
}

fn number<T: std::str::FromStr>(text: &str) -> Result<T, String> {
    text.parse().map_err(|_| format!("not a number: {text}"))
}

/// `place:18:480:510`, or nothing.
fn parse_closure(text: &str) -> Result<Option<Closure>, String> {
    if text.is_empty() {
        return Ok(None);
    }
    let parts: Vec<&str> = text.split(':').collect();
    let [kind, id, from, until] = parts[..] else { return Err(format!("not a closure: {text}")) };
    let target = if kind == "place" { Target::Place(number(id)?) } else { Target::Section(number(id)?) };
    Ok(Some(Closure { target, from: number::<i32>(from)? * MINUTE, until: number::<i32>(until)? * MINUTE }))
}

fn stem(path: &str) -> &str {
    std::path::Path::new(path).file_stem().and_then(|s| s.to_str()).unwrap_or("day")
}

/// Run one job per day on a few threads; days are independent.
fn each_day(days: &[String], job: impl Fn(&str) -> Result<(), String> + Sync) -> Result<(), String> {
    let next = std::sync::atomic::AtomicUsize::new(0);
    let threads = std::env::var("DOMINO_THREADS").ok().and_then(|t| t.parse().ok()).unwrap_or(4);
    std::thread::scope(|scope| {
        let workers: Vec<_> = (0..threads)
            .map(|_| {
                scope.spawn(|| {
                    while let Some(day) = days.get(next.fetch_add(1, std::sync::atomic::Ordering::Relaxed)) {
                        job(day).map_err(|e| format!("{day}: {e}"))?;
                    }
                    Ok::<(), String>(())
                })
            })
            .collect();
        workers.into_iter().try_for_each(|w| w.join().map_err(|_| "worker panicked".to_string())?)
    })
}

fn run(args: &[String]) -> Result<(), String> {
    let command = args.first().map(String::as_str);
    match (command, args.len()) {
        (Some("residuals"), 4..) => {
            let net = Net::parse(&read(&args[1])?)?;
            each_day(&args[3..], |path| {
                let day = Day::parse(&read(path)?, &net)?;
                let r = residuals(&day, &Base::new(&day, &net));
                let mut w = Writer::default();
                w.i32s("stop", &r.stop).u8s("arrival", &r.arrival).i16s("before", &r.before);
                w.i16s("residual", &r.residual).u8s("behind", &r.behind);
                write(&format!("{}/{}.bin", args[2], stem(path)), &w)
            })
        }
        (Some("gaps"), 4..) => {
            let net = Net::parse(&read(&args[1])?)?;
            let total = std::sync::Mutex::new(vec![0; net.headway.len() * GAP_WINDOW]);
            each_day(&args[3..], |path| {
                let day = Day::parse(&read(path)?, &net)?;
                let base = Base::new(&day, &net);
                base.count_gaps(&day, GAP_WINDOW, &mut total.lock().map_err(|e| e.to_string())?);
                Ok(())
            })?;
            let mut w = Writer::default();
            w.i32s("gaps", &total.lock().map_err(|e| e.to_string())?);
            write(&args[2], &w)
        }
        (Some("forecast"), 8..) => {
            let net = Net::parse(&read(&args[1])?)?;
            let times: Vec<i32> = args[3].split(',').map(number).collect::<Result<_, _>>()?;
            let horizon: i32 = number(&args[4])?;
            let samples: usize = number(&args[5])?;
            let (links, closure) = args[6].split_once('@').unwrap_or((&args[6], ""));
            let has = |c: char| links.contains(c);
            let closure = parse_closure(closure)?;
            let use_ = Features { turnarounds: has('t'), connections: has('c'), headways: has('h') };
            each_day(&args[7..], |path| {
                let day = Day::parse(&read(path)?, &net)?;
                let mut forecaster = Forecaster::new(&day, &net);
                forecaster.closures.extend(closure);
                let (mut at, mut stop, mut arrival) = (vec![], vec![], vec![]);
                let mut levels = vec![vec![]; LEVELS.len()];
                for &time in &times {
                    let f = forecaster.run(time * MINUTE, horizon * MINUTE, samples, use_, time as u64);
                    for (i, &n) in f.nodes.iter().enumerate() {
                        at.push(time as i16);
                        stop.push(day.stop[n as usize] as i32);
                        arrival.push((day.kind[n as usize] == Kind::Arrival) as u8);
                        for (k, &level) in LEVELS.iter().enumerate() {
                            levels[k].push(f.quantile(i, level));
                        }
                    }
                }
                let mut w = Writer::default();
                w.i16s("now", &at).i32s("stop", &stop).u8s("arrival", &arrival);
                for (k, &level) in LEVELS.iter().enumerate() {
                    w.i16s(&format!("q{:02}", (level * 100.0).round()), &levels[k]);
                }
                write(&format!("{}/{}.bin", args[2], stem(path)), &w)
            })
        }
        (Some("whatif"), 9) => {
            let net = Net::parse(&read(&args[1])?)?;
            let day = Day::parse(&read(&args[2])?, &net)?;
            let base = Base::new(&day, &net);
            let id = number(&args[4])?;
            let target = if args[3] == "place" { Target::Place(id) } else { Target::Section(id) };
            let (from, until) = (number::<i32>(&args[5])? * MINUTE, number::<i32>(&args[6])? * MINUTE);
            let mut sim = WhatIf::new(&day, &net);
            let draws: u64 = number(&args[7])?;
            let nodes: Vec<usize> = (0..day.len()).filter(|&n| base.alive[n] && day.kind[n] != Kind::Pass).collect();
            let mut extra: Vec<Vec<i16>> = vec![vec![]; nodes.len()];
            for seed in 0..draws.max(1) {
                sim.run(&day, &net, &base, &[Closure { target, from, until }], Draw { seed });
                for (row, &n) in extra.iter_mut().zip(&nodes) {
                    row.push((sim.time_of(&base, n) - base.time[n]).clamp(-30000, 30000) as i16);
                }
            }
            for row in &mut extra {
                row.sort_unstable();
            }
            let at = |level: f32| -> Vec<i16> {
                extra.iter().map(|r| r[((r.len() - 1) as f32 * level).round() as usize]).collect()
            };
            let mut w = Writer::default();
            w.i32s("stop", &nodes.iter().map(|&n| day.stop[n] as i32).collect::<Vec<_>>());
            w.u8s("arrival", &nodes.iter().map(|&n| (day.kind[n] == Kind::Arrival) as u8).collect::<Vec<_>>());
            w.i32s("base", &nodes.iter().map(|&n| base.time[n]).collect::<Vec<_>>());
            w.i16s("q10", &at(0.1)).i16s("q50", &at(0.5)).i16s("q90", &at(0.9));
            write(&args[8], &w)
        }
        (Some("bench"), 4) => {
            let (net_bytes, day_bytes) = (read(&args[1])?, read(&args[2])?);
            let began = Instant::now();
            let net = Net::parse(&net_bytes)?;
            let day = Day::parse(&day_bytes, &net)?;
            let parsed = began.elapsed();
            let base = Base::new(&day, &net);
            let explained = began.elapsed() - parsed;
            let id = number(&args[3])?;
            let closure = Closure { target: Target::Place(id), from: 480 * MINUTE, until: 510 * MINUTE };
            let (mut fast, mut full) = (WhatIf::new(&day, &net), Reference::new(&day, &net));
            let millis = |job: &mut dyn FnMut(u64)| {
                let mut spent: Vec<f64> = (0..21)
                    .map(|seed| {
                        let start = Instant::now();
                        job(seed);
                        start.elapsed().as_secs_f64() * 1e3
                    })
                    .collect();
                spent.sort_by(f64::total_cmp);
                (spent[10], spent[20])
            };
            let (full_ms, full_worst) = millis(&mut |seed| full.run(&day, &net, &base, &[closure], Draw { seed }));
            let (fast_ms, fast_worst) = millis(&mut |seed| fast.run(&day, &net, &base, &[closure], Draw { seed }));
            let alive: Vec<usize> = (0..day.len()).filter(|&n| base.alive[n]).collect();
            let mut different = 0;
            for seed in 0..5 {
                fast.run(&day, &net, &base, &[closure], Draw { seed });
                full.run(&day, &net, &base, &[closure], Draw { seed });
                different += alive.iter().filter(|&&n| fast.time_of(&base, n) != full.time[n]).count();
            }
            fast.run(&day, &net, &base, &[closure], Draw { seed: 0 });
            let touched = fast.touched.len();
            full.run(&day, &net, &base, &[Closure { from: 0, until: 0, ..closure }], Draw { seed: 0 });
            let wrong = alive.iter().filter(|&&n| full.time[n] != base.time[n]).count();
            println!("events {} runs {} links {}", alive.len(), day.runs(), day.links.len());
            println!("parse_ms {:.1} explain_ms {:.1}", parsed.as_secs_f64() * 1e3, explained.as_secs_f64() * 1e3);
            println!("full_rerun_ms median {full_ms:.1} worst {full_worst:.1}");
            println!("incremental_ms median {fast_ms:.2} worst {fast_worst:.2} touched {touched}");
            println!("replay_mismatches {wrong}");
            println!("incremental_vs_full_mismatches {different}");
            Ok(())
        }
        _ => Err(USAGE.into()),
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let Err(message) = run(&args) {
        eprintln!("{message}");
        std::process::exit(1);
    }
}
