//! C interface for the browser. JavaScript reads results directly from linear memory through pointer and length.

use crate::base::{Base, nodes_of};
use crate::graph::{Day, Net};
use crate::report::{self, Report};
use crate::whatif::{Closure, Draw, Target, WhatIf};
use std::cell::RefCell;

pub struct Session {
    net: Net,
    day: Day,
    base: Base,
    sim: WhatIf,
    /// Real times, patched with the current rerun.
    times: Vec<i32>,
    moved: Vec<u32>,
    alive: Vec<u8>,
    run_node: Vec<u32>,
    closures: Vec<Closure>,
    curve: Vec<f32>,
    runs: Vec<i32>,
    summary: Vec<f32>,
    steps: Vec<i32>,
    peaks: Vec<i32>,
}

thread_local! {
    static ERROR: RefCell<String> = const { RefCell::new(String::new()) };
}

/// Reserve `len` bytes for input; released by the call that consumes it.
#[unsafe(no_mangle)]
pub extern "C" fn reserve(len: usize) -> *mut u8 {
    Box::into_raw(vec![0u8; len].into_boxed_slice()).cast()
}

/// # Safety
/// `ptr` and `len` must come from `reserve`.
unsafe fn take(ptr: *mut u8, len: usize) -> Box<[u8]> {
    unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(ptr, len)) }
}

/// Returns null on bad input; `error_ptr`/`error_len` then hold the reason.
///
/// # Safety
/// Both buffers must come from `reserve` and be filled completely.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn session_open(net: *mut u8, net_len: usize, day: *mut u8, day_len: usize) -> *mut Session {
    let (net, day) = unsafe { (take(net, net_len), take(day, day_len)) };
    match Session::new(&net, &day) {
        Ok(session) => Box::into_raw(Box::new(session)),
        Err(message) => {
            ERROR.with(|e| *e.borrow_mut() = message);
            std::ptr::null_mut()
        }
    }
}

/// # Safety
/// `session` must come from `session_open` and not be used afterwards.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn session_close(session: *mut Session) {
    drop(unsafe { Box::from_raw(session) });
}

#[unsafe(no_mangle)]
pub extern "C" fn error_ptr() -> *const u8 {
    ERROR.with(|e| e.borrow().as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn error_len() -> usize {
    ERROR.with(|e| e.borrow().len())
}

impl Session {
    pub fn new(net: &[u8], day: &[u8]) -> Result<Self, String> {
        let net = Net::parse(net)?;
        let day = Day::parse(day, &net)?;
        let base = Base::new(&day, &net);
        let mut run_node: Vec<u32> = (0..day.runs())
            .map(|r| nodes_of(&day, day.run_first[r] as usize, day.run_first[r + 1] as usize).start as u32)
            .collect();
        run_node.push(day.len() as u32);
        Ok(Self {
            sim: WhatIf::new(&day, &net),
            times: base.time.clone(),
            alive: base.alive.iter().map(|&a| a as u8).collect(),
            moved: Vec::new(),
            run_node,
            closures: Vec::new(),
            curve: Vec::new(),
            runs: Vec::new(),
            summary: Vec::new(),
            steps: Vec::new(),
            peaks: Vec::new(),
            net,
            day,
            base,
        })
    }

    pub fn rerun(&mut self, seed: u64) -> Report {
        self.sim.run(&self.day, &self.net, &self.base, &self.closures, Draw { seed });
        report::report(&self.day, &self.base, &self.sim)
    }

    /// Central scenario; fills every result buffer.
    pub fn show(&mut self) {
        for &n in &self.moved {
            self.times[n as usize] = self.base.time[n as usize];
        }
        let report = self.rerun(0);
        self.moved.clear();
        for &n in &self.sim.touched {
            let time = self.sim.time_of(&self.base, n as usize);
            if time != self.base.time[n as usize] {
                self.times[n as usize] = time;
                self.moved.push(n);
            }
        }
        self.summary = vec![report.hit as f32, report.minutes, report.calm.unwrap_or(-1) as f32];
        self.curve = report.curve;
        self.runs.clear();
        for r in &report.runs {
            let parent = r.parent.map_or(-1, |p| p as i32);
            self.runs.extend([
                r.run as i32,
                r.first as i32,
                r.peak,
                r.at_end,
                r.cause as i32,
                parent,
                (r.own / 10) as i32,
                (r.downstream / 10) as i32,
            ]);
        }
    }
}

/// # Safety
/// `s` must come from `session_open`.
unsafe fn session<'a>(s: *mut Session) -> &'a mut Session {
    unsafe { &mut *s }
}

/// Buffers by number, see `BUFFERS` in web/src/engine/session.ts.
///
/// # Safety
/// `s` must come from `session_open`. The pointer is valid until the next call into the module.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn buffer_ptr(s: *mut Session, which: u32) -> *const u8 {
    let s = unsafe { session(s) };
    match which {
        0 => s.day.kind.as_ptr().cast(),
        1 => s.day.place.as_ptr().cast(),
        2 => s.day.section.as_ptr().cast(),
        3 => s.day.stop.as_ptr().cast(),
        4 => s.day.planned.as_ptr().cast(),
        5 => s.base.time.as_ptr().cast(),
        6 => s.times.as_ptr().cast(),
        7 => s.alive.as_ptr(),
        8 => s.run_node.as_ptr().cast(),
        9 => s.moved.as_ptr().cast(),
        10 => s.curve.as_ptr().cast(),
        11 => s.runs.as_ptr().cast(),
        12 => s.summary.as_ptr().cast(),
        13 => s.steps.as_ptr().cast(),
        14 => s.peaks.as_ptr().cast(),
        15 => s.day.run.as_ptr().cast(),
        _ => std::ptr::null(),
    }
}

/// # Safety
/// `s` must come from `session_open`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn buffer_len(s: *mut Session, which: u32) -> usize {
    let s = unsafe { session(s) };
    match which {
        0..=7 | 15 => s.day.len(),
        8 => s.run_node.len(),
        9 => s.moved.len(),
        10 => s.curve.len(),
        11 => s.runs.len(),
        12 => s.summary.len(),
        13 => s.steps.len(),
        14 => s.peaks.len(),
        _ => 0,
    }
}

/// # Safety
/// `s` must come from `session_open`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn clear_closures(s: *mut Session) {
    unsafe { session(s) }.closures.clear();
}

/// `kind` 0 closes a place, 1 a section (undirected number). Times in tenths of a minute.
///
/// # Safety
/// `s` must come from `session_open`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn add_closure(s: *mut Session, kind: u32, id: u32, from: i32, until: i32) {
    let target = if kind == 0 { Target::Place(id) } else { Target::Section(id) };
    unsafe { session(s) }.closures.push(Closure { target, from, until });
}

/// # Safety
/// `s` must come from `session_open`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn show(s: *mut Session) {
    unsafe { session(s) }.show();
}

/// One random draw. Fills `summary`, `curve` and `peaks` (run, peak in tenths) and leaves the shown times alone.
///
/// # Safety
/// `s` must come from `session_open`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn draw(s: *mut Session, seed: u32) {
    let s = unsafe { session(s) };
    let report = s.rerun(seed as u64);
    s.summary = vec![report.hit as f32, report.minutes, report.calm.unwrap_or(-1) as f32];
    s.curve = report.curve;
    s.peaks = report.runs.iter().flat_map(|r| [r.run as i32, r.peak]).collect();
}

/// Way back from `node`, for the real day or the shown rerun. Four numbers per step: node, cause, delay, delay added here.
///
/// # Safety
/// `s` must come from `session_open`; `node` must be a node of the day.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn trace(s: *mut Session, node: u32, rerun: u32) {
    let s = unsafe { session(s) };
    let sim = (rerun != 0).then_some(&s.sim);
    s.steps = report::trace(&s.day, &s.base, sim, node as usize)
        .iter()
        .flat_map(|t| [t.node as i32, t.cause as i32, t.delay, t.added])
        .collect();
}
