//! Small hand-made and random worlds.
#![allow(dead_code)]

use domino_engine::base::Base;
use domino_engine::graph::{Day, LEVELS, Net};
use domino_engine::pack::{NONE16, Writer};

/// `places` stations on one line, legs between neighbours plus one express leg over the whole line per direction.
pub fn line_net(places: usize, headway: u8) -> Vec<u8> {
    let (mut first, mut place, mut mark, mut section) = (vec![0], vec![], vec![], vec![]);
    let mut leg = |chain: Vec<usize>| {
        for (i, &p) in chain.iter().enumerate() {
            place.push(p as u16);
            mark.push(i as f32 / (chain.len() - 1) as f32);
            section.push(match chain.get(i + 1) {
                Some(&q) => (p.min(q) * 2 + (p > q) as usize) as i32,
                None => -1,
            });
        }
        first.push(place.len() as i32);
    };
    for i in 0..places - 1 {
        leg(vec![i, i + 1]); // 2i
        leg(vec![i + 1, i]); // 2i + 1
    }
    leg((0..places).collect()); // 2 * (places - 1)
    leg((0..places).rev().collect());
    let mut w = Writer::default();
    w.i32s("leg_first", &first).u16s("leg_place", &place).f32s("leg_mark", &mark).i32s("leg_section", &section);
    w.u8s("headway", &vec![headway; 2 * (places - 1)]);
    // Class 0: ten minutes scheduled can be run in eight. Class 1: the express.
    w.u16s("run_min", &[80, 400]).u16s("run_noise", &[0, 0]);
    w.u16s("dwell_min", &[10]).u16s("dwell_noise", &[0]);
    w.i16s("noise", &[0; 2 * LEVELS]).u16s("unused_slack", &[0, 64, 128, 256]);
    w.f32s("place_lon", &vec![0.0; places]);
    w.finish()
}

#[derive(Clone)]
pub struct Stop {
    pub place: u16,
    pub leg: u16,
    pub class: u16,
    pub pa: i16,
    pub pd: i16,
    pub da: i16,
    pub dd: i16,
    pub flags: u8,
}

pub struct LinkRow {
    pub from: i32,
    pub to: i32,
    pub min: u16,
    pub patience: u16,
    pub belief: u8,
    pub kind: u8,
}

pub fn day_pack(runs: &[Vec<Stop>], links: &[LinkRow]) -> Vec<u8> {
    let stops: Vec<&Stop> = runs.iter().flatten().collect();
    let mut first = vec![0];
    for run in runs {
        first.push(first.last().unwrap() + run.len() as i32);
    }
    let i16s = |f: fn(&Stop) -> i16| stops.iter().map(|s| f(s)).collect::<Vec<_>>();
    let u16s = |f: fn(&Stop) -> u16| stops.iter().map(|s| f(s)).collect::<Vec<_>>();
    let mut w = Writer::default();
    w.i32s("run_first", &first).u8s("run_cat", &vec![1; runs.len()]);
    w.u16s("stop_place", &u16s(|s| s.place)).u16s("stop_leg", &u16s(|s| s.leg));
    w.u16s("stop_class", &u16s(|s| s.class)).u16s("stop_dwell", &vec![0; stops.len()]);
    w.i16s("stop_pa", &i16s(|s| s.pa)).i16s("stop_pd", &i16s(|s| s.pd));
    w.i16s("stop_da", &i16s(|s| s.da)).i16s("stop_dd", &i16s(|s| s.dd));
    w.u8s("stop_flags", &stops.iter().map(|s| s.flags).collect::<Vec<_>>());
    w.i32s("link_from", &links.iter().map(|l| l.from).collect::<Vec<_>>());
    w.i32s("link_to", &links.iter().map(|l| l.to).collect::<Vec<_>>());
    w.u16s("link_min", &links.iter().map(|l| l.min).collect::<Vec<_>>());
    w.u16s("link_patience", &links.iter().map(|l| l.patience).collect::<Vec<_>>());
    w.u8s("link_belief", &links.iter().map(|l| l.belief).collect::<Vec<_>>());
    w.u8s("link_kind", &links.iter().map(|l| l.kind).collect::<Vec<_>>());
    w.finish()
}

/// A stopping train from place 0 upwards: ten minutes per leg, two minutes at each station.
pub fn local(places: u16, start: i16, delay: impl Fn(u16) -> (i16, i16)) -> Vec<Stop> {
    (0..places)
        .map(|p| {
            let at = start + p as i16 * 12;
            let (da, dd) = delay(p);
            let last = p + 1 == places;
            Stop {
                place: p,
                leg: if last { u16::MAX } else { p * 2 },
                class: 0,
                pa: if p == 0 { NONE16 } else { at - 2 },
                pd: if last { NONE16 } else { at },
                da: if p == 0 { NONE16 } else { da },
                dd: if last { NONE16 } else { dd },
                flags: 0,
            }
        })
        .collect()
}

pub struct World {
    pub net: Net,
    pub day: Day,
    pub base: Base,
}

pub fn world(net: &[u8], day: &[u8]) -> World {
    let net = Net::parse(net).unwrap();
    let day = Day::parse(day, &net).unwrap();
    let base = Base::new(&day, &net);
    World { net, day, base }
}

pub struct Rng(pub u64);

impl Rng {
    pub fn below(&mut self, n: u64) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        domino_engine::whatif::mix(self.0) % n
    }
}

/// Many trains with random delays, cancellations and links.
pub fn random_world(seed: u64) -> World {
    let mut rng = Rng(seed);
    let places = 6;
    let mut runs = Vec::new();
    for i in 0..60 {
        let mut delay = 0i16;
        let mut stops = local(places, 300 + i * 7, |_| (0, 0));
        for s in &mut stops {
            delay = (delay + rng.below(5) as i16 - 2).max(-1);
            if rng.below(25) == 0 {
                delay += rng.below(40) as i16;
            }
            if s.pa != NONE16 {
                s.da = delay;
            }
            if s.pd != NONE16 {
                delay = delay.max(0);
                s.dd = delay;
            }
            if rng.below(30) == 0 {
                s.flags = 3;
            }
        }
        runs.push(stops);
    }
    let links: Vec<LinkRow> = (0..40)
        .map(|i| LinkRow {
            from: i * 6 + 5,
            to: (i + 12) * 6,
            min: 50,
            patience: if i % 3 == 0 { 40 } else { u16::MAX },
            belief: 30 + (i as u8),
            kind: if i % 3 == 0 { 2 } else { 1 },
        })
        .collect();
    world(&line_net(places as usize, 25), &day_pack(&runs, &links))
}
