//! One preview: which ffmpeg runs for it, and the memory its pictures go through to the page. Nothing here knows Windows
//! or the window, so `pvruntest.rs` runs all of it with a program of its own in place of ffmpeg.
use crate::util;
use serde::Deserialize;
use std::fmt;
use std::io::Read;
use std::process::Child;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::{Receiver, Sender};
use std::sync::Mutex;
use std::thread::{Scope, ScopedJoinHandle};
use std::time::{Duration, Instant};

pub const SETTLES: Duration = Duration::from_millis(150);
pub const BESIDE: Duration = Duration::from_secs(3);
const TICK: Duration = Duration::from_millis(50);
const RETRY: Duration = Duration::from_secs(2);
const LASTED: Duration = Duration::from_secs(10);
const TRIES: u32 = 3;
const ROOM_FOR: Duration = Duration::from_secs(5);

const FULL_COLOUR: u64 = 130_000_000;
const MOST: u64 = 2560 * 1440;
const MOST_FAST: u64 = 1920 * 1080;
const FAST: u32 = 60;

/// What the page would like: the canvas in screen pixels. It never says how.
#[derive(Deserialize, Clone, Copy, PartialEq, Debug)]
pub struct Want {
    pub monitor: u32,
    pub fps: u32,
    pub w: u32,
    pub h: u32,
}

/// What Windows says at the moment; `None` for what is not known.
#[derive(Clone, Copy, PartialEq, Debug, Default)]
pub struct Around {
    pub screen: Option<(u32, u32)>,
    pub hz: Option<u32>,
}

/// What one ffmpeg is started for. `screen` is part of it: a monitor with a new resolution needs a new capture.
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Spec {
    pub monitor: u32,
    pub screen: Option<(u32, u32)>,
    pub fps: u32,
    pub w: u32,
    pub h: u32,
    pub full: bool,
}

pub fn plan(want: &Want, around: &Around) -> Spec {
    let fps = want.fps.min(around.hz.filter(|hz| *hz > 1).unwrap_or(240)).clamp(1, 240);
    let (sw, sh) = around.screen.unwrap_or((u32::MAX, u32::MAX));
    let (w, h) = (want.w.min(sw).max(2), want.h.min(sh).max(2));
    let most = if fps > FAST { MOST_FAST } else { MOST };
    let k = (most as f64 / (w as f64 * h as f64)).sqrt().min(1.0);
    let (w, h) = (((w as f64 * k) as u32).max(2), ((h as f64 * k) as u32).max(2));
    Spec { monitor: want.monitor, screen: around.screen, fps, w, h, full: w as u64 * h as u64 * fps as u64 <= FULL_COLOUR }
}

pub fn args(s: &Spec) -> Vec<String> {
    let pixels = if s.full { "yuvj444p" } else { "yuvj420p" };
    let graph = format!("ddagrab=output_idx={}:framerate={}:draw_mouse=1:dup_frames=0,hwdownload,format=bgra,scale={}:{}:flags=area,format={pixels},settb=1/{},setpts=N", s.monitor, s.fps, s.w, s.h, s.fps);
    let mut a = vec!["-hide_banner", "-loglevel", "error", "-nostdin", "-filter_complex", &graph, "-an"];
    a.extend(ENCODE);
    a.iter().map(|s| s.to_string()).collect()
}

/// `dup_frames=0` in the graph: a still screen makes no pictures at all.
/// Slices: with frame threads the encoder keeps finished pictures back, also the last one before the screen goes still.
/// `passthrough`: ffmpeg otherwise repeats pictures up to the source's nominal rate. The graph numbers
/// the pictures, in steps of the rate: the capture gives two of them the same time now and then, and the encoder ends at the
/// second one. It counts in microseconds, so `setpts=N` alone would give almost all of them the same.
pub const ENCODE: [&str; 13] = ["-c:v", "mjpeg", "-q:v", "3", "-threads", "4", "-thread_type", "slice", "-fps_mode", "passthrough", "-f", "mjpeg", "pipe:1"];

/// The memory Glint and the page both see, in little-endian u32 words. Glint only writes and the page only reads
/// (`movStep` in recording.js), so nothing is sent for a picture.
///
/// header    0 the newest picture's number, 0 before the first | 1 slots | 2 bytes from one slot to the next
/// slot      from `HEADER` on; picture n is in slot n % SLOTS:
///           0 count, odd while it is written | 1 n | 2 monitor | 3 bytes | 4 ms since the picture before it was made
///           and the JPEG from `SLOT_HEAD` on
pub struct Ring {
    at: *mut u8,
    writer: Mutex<Writer>,
}

pub const SLOTS: usize = 4;
pub const HEADER: usize = 4096;
pub const SLOT_HEAD: usize = 32;
const STEP: usize = MOST as usize + 4096;
pub const RING: usize = HEADER + SLOTS * STEP;
pub const ROOM: usize = STEP - SLOT_HEAD;

#[derive(Default)]
struct Writer {
    run: u32,
    made: u32,
    left_out: u32,
    made_at: Option<Instant>,
}

// `writer` lets one thread write at a time; the page reads and checks the count.
unsafe impl Send for Ring {}
unsafe impl Sync for Ring {}

impl Ring {
    /// `at` is aligned for a u32 and stays valid for `RING` bytes for as long as the Ring lives.
    pub unsafe fn new(at: *mut u8) -> Ring {
        let ring = Ring { at, writer: Mutex::default() };
        ring.word(4).store(SLOTS as u32, Ordering::SeqCst);
        ring.word(8).store(STEP as u32, Ordering::SeqCst);
        ring
    }

    #[cfg_attr(not(windows), allow(dead_code))]
    pub fn start(&self) -> *mut u8 {
        self.at
    }

    fn word(&self, at: usize) -> &AtomicU32 {
        unsafe { AtomicU32::from_ptr(self.at.add(at).cast()) }
    }

    /// `false`: not written, because a newer run has written before it or because it is too large.
    pub fn put(&self, run: u32, monitor: u32, jpeg: &[u8]) -> bool {
        let mut w = self.writer.lock().unwrap();
        if run < w.run {
            return false;
        }
        if jpeg.len() > ROOM {
            w.left_out += 1;
            return false;
        }
        let since = w.made_at.map_or(0, |t| t.elapsed().as_millis() as u32);
        let n = w.made + 1;
        let at = HEADER + n as usize % SLOTS * STEP;
        self.word(at).fetch_add(1, Ordering::SeqCst);
        unsafe { std::ptr::copy_nonoverlapping(jpeg.as_ptr(), self.at.add(at + SLOT_HEAD), jpeg.len()) };
        for (i, v) in [n, monitor, jpeg.len() as u32, since].into_iter().enumerate() {
            self.word(at + 4 + i * 4).store(v, Ordering::SeqCst);
        }
        self.word(at).fetch_add(1, Ordering::SeqCst);
        self.word(0).store(n, Ordering::SeqCst);
        *w = Writer { run, made: n, made_at: Some(Instant::now()), ..*w };
        true
    }

    /// The run that wrote last. Older ones cannot write any more.
    fn run(&self) -> u32 {
        self.writer.lock().unwrap().run
    }

    fn counts(&self) -> (u32, u32) {
        let w = self.writer.lock().unwrap();
        (w.made, w.left_out)
    }

    pub fn newest(&self) -> u32 {
        self.word(0).load(Ordering::SeqCst)
    }

    /// What the page does: nothing while the picture is being written, when another is in its place, or when it changed under the copy.
    pub fn take(&self, n: u32) -> Option<Taken> {
        let at = HEADER + n as usize % SLOTS * STEP;
        let word = |i: usize| self.word(at + i * 4).load(Ordering::SeqCst);
        let count = word(0);
        if count & 1 == 1 || word(1) != n {
            return None;
        }
        let taken = Taken { monitor: word(2), since: word(4), jpeg: unsafe { std::slice::from_raw_parts(self.at.add(at + SLOT_HEAD), (word(3) as usize).min(ROOM)) }.to_vec() };
        (word(0) == count).then_some(taken)
    }
}

#[derive(PartialEq, Debug)]
pub struct Taken {
    pub monitor: u32,
    pub since: u32,
    pub jpeg: Vec<u8>,
}

/// `looked` is how far `buf` was already searched for the end of its first frame.
pub fn frames(buf: &mut Vec<u8>, looked: &mut usize, mut out: impl FnMut(&[u8])) {
    loop {
        if !buf.starts_with(&[0xFF, 0xD8]) {
            *looked = 0;
            match buf.windows(2).position(|w| w == [0xFF, 0xD8]) {
                Some(start) => drop(buf.drain(..start)),
                None => {
                    let half = buf.last() == Some(&0xFF);
                    buf.clear();
                    if half {
                        buf.push(0xFF);
                    }
                    return;
                }
            }
        }
        let from = (*looked).max(2).min(buf.len());
        let Some(end) = buf[from..].windows(2).position(|w| w == [0xFF, 0xD9]).map(|e| from + e + 2) else {
            *looked = buf.len().saturating_sub(1);
            return;
        };
        out(&buf[..end]);
        buf.drain(..end);
        *looked = 0;
    }
}

/// What the page says about its own side. `late_ms`: how much later than it was made a picture came at most, against the one before it.
#[derive(Deserialize, Clone, Copy, PartialEq, Debug)]
pub struct Stats {
    pub drawn: u32,
    pub skipped: u32,
    pub late_ms: u32,
}

pub enum Event {
    Want(Want),
    Seen(Stats),
    First(u32),
    Ended(u32, String),
}

/// The preview in one line, for the log and the bug report.
pub struct Said {
    pub spec: Spec,
    pub made: u32,
    pub left_out: u32,
    pub page: Option<Stats>,
}

impl fmt::Display for Said {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        let s = &self.spec;
        let screen = s.screen.map_or("monitor".to_string(), |(w, h)| format!("{w}x{h}"));
        write!(f, "Preview: JPEG, Desktop Duplication, {screen} -> {}x{} {}, {} asked, {} made", s.w, s.h, if s.full { "4:4:4" } else { "4:2:0" }, s.fps, self.made)?;
        if self.left_out > 0 {
            write!(f, ", {} too large", self.left_out)?;
        }
        match self.page {
            Some(p) => write!(f, ", {} drawn, {} skipped, at most {} ms late", p.drawn, p.skipped, p.late_ms),
            None => write!(f, ", nothing heard from the page"),
        }
    }
}

struct Run<'s> {
    no: u32,
    spec: Spec,
    child: Child,
    begun: Instant,
    pump: ScopedJoinHandle<'s, ()>,
}

fn end(run: Option<Run>) {
    if let Some(mut r) = run {
        let _ = r.child.kill();
        let _ = r.child.wait();
        let _ = r.pump.join();
    }
}

fn pump<'s, 'e>(scope: &'s Scope<'s, 'e>, child: &mut Child, no: u32, monitor: u32, ring: &'e Ring, tell: Sender<Event>) -> ScopedJoinHandle<'s, ()> {
    let (mut out, mut err) = (child.stdout.take().expect("piped"), child.stderr.take().expect("piped"));
    let why = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = err.read_to_string(&mut s);
        s.trim().lines().next().unwrap_or("").to_string()
    });
    scope.spawn(move || {
        let (mut buf, mut looked) = (Vec::with_capacity(256 * 1024), 0);
        let (mut chunk, mut before, mut written) = (vec![0u8; 64 * 1024], Vec::new(), false);
        while buf.len() <= ROOM {
            let n = match out.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(n) => n,
            };
            buf.extend_from_slice(&chunk[..n]);
            frames(&mut buf, &mut looked, |jpeg| {
                if before == jpeg {
                    return;
                }
                if ring.put(no, monitor, jpeg) && !written {
                    written = true;
                    let _ = tell.send(Event::First(no));
                }
                before.clear();
                before.extend_from_slice(jpeg);
            });
        }
        drop(out);
        let _ = tell.send(Event::Ended(no, why.join().unwrap_or_default()));
    })
}

static SECOND: AtomicBool = AtomicBool::new(false);
/// One preview's captures at a time: the last one has ended its own before the next one starts.
static ALONE: Mutex<()> = Mutex::new(());
static ROOM_ASKED: Mutex<Option<Instant>> = Mutex::new(None);

/// Windows lets four programs duplicate a screen at once. The recorder, the stream and the screenshots call this before they
/// start ffmpeg: a preview that holds two places has given one back when it returns, and takes no second one for `ROOM_FOR`.
pub fn make_room_for(args: &[String]) {
    if !args.iter().any(|a| a.contains("ddagrab=")) {
        return;
    }
    crate::stage::run::give_way();
    *ROOM_ASKED.lock().unwrap() = Some(Instant::now());
    let t0 = Instant::now();
    while SECOND.load(Ordering::SeqCst) && t0.elapsed() < Duration::from_millis(500) {
        std::thread::sleep(Duration::from_millis(5));
    }
}

fn room_asked() -> bool {
    ROOM_ASKED.lock().unwrap().is_some_and(|t| t.elapsed() < ROOM_FOR)
}

pub struct World<'a> {
    pub start: &'a dyn Fn(&Spec) -> std::io::Result<Child>,
    /// `None`: nobody can see the window.
    pub look: &'a dyn Fn(u32) -> Option<Around>,
    /// Another capture of Glint's needs the places: the preview must not take a second one.
    pub busy: &'a dyn Fn() -> bool,
    pub going: &'a dyn Fn() -> bool,
    pub said: &'a dyn Fn(&Said),
}

/// Runs one preview until `going` ends it or its ffmpeg cannot be kept alive. A changed want starts the next ffmpeg while the
/// one before goes on, and that one ends with the first picture of the new one.
pub fn supervise(world: &World, ring: &Ring, tell: &Sender<Event>, told: &Receiver<Event>, mut want: Want) {
    let _alone = ALONE.lock().unwrap_or_else(|e| e.into_inner());
    let mut said: Option<Said> = None;
    std::thread::scope(|scope| {
        let (mut now, mut next): (Option<Run>, Option<Run>) = (None, None);
        let (mut goal, mut since): (Option<Spec>, Option<Instant>) = (None, None);
        let (mut runs, mut tries, mut again_at) = (0, 0, Instant::now());
        let (mut one_place, mut tick) = (false, Duration::ZERO);
        while (world.going)() && tries < TRIES {
            match told.recv_timeout(std::mem::replace(&mut tick, TICK)) {
                Ok(Event::Want(w)) => want = w,
                Ok(Event::Seen(stats)) => {
                    if let Some(said) = &mut said {
                        (said.made, said.left_out) = ring.counts();
                        said.page = Some(stats);
                        (world.said)(said);
                    }
                }
                Ok(Event::First(no)) if next.as_ref().is_some_and(|r| r.no == no) => {
                    end(now.take());
                    now = next.take();
                }
                Ok(Event::Ended(no, why)) => {
                    let ended = |r: &mut Option<Run>| r.take_if(|r| r.no == no).map(|r| (r.begun.elapsed(), end(Some(r))).0);
                    let lasted = ended(&mut next).or_else(|| ended(&mut now));
                    if let Some(lasted) = lasted {
                        util::log(&format!("livepreview: ffmpeg ended after {} s: {why}", lasted.as_secs()));
                        if now.is_some() {
                            one_place = true;
                        } else if next.is_none() {
                            tries = if lasted > LASTED { 1 } else { tries + 1 };
                            again_at = Instant::now() + if tries > 1 { RETRY } else { Duration::ZERO };
                        }
                    }
                }
                _ => {}
            }
            let fresh = (world.look)(want.monitor).map(|a| plan(&want, &a));
            if fresh != goal {
                since = (goal.is_some() && fresh.is_some()).then(Instant::now);
                (goal, tries, again_at) = (fresh, 0, Instant::now());
            }
            let Some(goal) = goal else {
                if now.is_some() || next.is_some() {
                    end(now.take());
                    end(next.take());
                    SECOND.store(false, Ordering::SeqCst);
                }
                continue;
            };
            if now.as_ref().is_some_and(|r| r.spec.monitor != goal.monitor) {
                end(now.take());
            }
            if now.as_ref().is_some_and(|r| r.spec == goal) {
                end(next.take());
                if now.as_ref().is_some_and(|r| r.no < ring.run()) {
                    end(now.take());
                }
            }
            if now.is_some() && next.as_ref().is_some_and(|r| r.begun.elapsed() >= BESIDE || room_asked() || (world.busy)()) {
                end(now.take());
            }
            let there = [&now, &next].into_iter().flatten().any(|r| r.spec == goal);
            if !there && since.is_none_or(|t| t.elapsed() >= SETTLES) && Instant::now() >= again_at {
                end(next.take());
                SECOND.store(now.is_some(), Ordering::SeqCst);
                if now.is_some() && (one_place || room_asked() || (world.busy)()) {
                    end(now.take());
                }
                said.get_or_insert(Said { spec: goal, made: 0, left_out: 0, page: None }).spec = goal;
                runs += 1;
                match (world.start)(&goal) {
                    Ok(mut child) => {
                        let pump = pump(scope, &mut child, runs, goal.monitor, ring, tell.clone());
                        next = Some(Run { no: runs, spec: goal, child, begun: Instant::now(), pump });
                    }
                    Err(e) => {
                        util::log(&format!("livepreview: ffmpeg did not start: {e}"));
                        tries += 1;
                        again_at = Instant::now() + RETRY;
                    }
                }
            }
            SECOND.store(now.is_some() && next.is_some(), Ordering::SeqCst);
        }
        end(next);
        end(now);
        SECOND.store(false, Ordering::SeqCst);
    });
    let Some(mut said) = said else { return };
    (said.made, said.left_out) = ring.counts();
    for e in told.try_iter() {
        if let Event::Seen(stats) = e {
            said.page = Some(stats);
        }
    }
    (world.said)(&said);
    util::log(&said.to_string());
}
