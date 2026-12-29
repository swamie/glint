use crate::spill::Seg;
use crate::util::now_secs;
#[cfg(not(windows))]
use crate::pulse as cpal;
#[allow(unused_imports)]
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{SampleFormat, Stream, StreamConfig};
use std::collections::VecDeque;
use std::path::PathBuf;
use serde::Serialize;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::Duration;

pub struct Pcm {
    pub rate: u32,
    pub data: Vec<i16>,
}

const CHUNK_SECS: usize = 10;

struct Chunk {
    seg: Option<Arc<Seg>>,
    pending: Option<Arc<Pending>>,
    first: u64,
    frames: usize,
}

impl Chunk {
    fn stored(&self) -> bool {
        self.seg.is_some() || self.pending.is_some()
    }
}

struct Pending {
    ram: Mutex<Option<Vec<i16>>>,
    seg: OnceLock<Arc<Seg>>,
}

struct SpillJob {
    piece: Arc<Pending>,
    dir: PathBuf,
    tag: &'static str,
    broken: Arc<AtomicBool>,
}

fn le_bytes(samples: &[i16]) -> Vec<u8> {
    let mut out = Vec::with_capacity(samples.len() * 2);
    for s in samples {
        out.extend_from_slice(&s.to_le_bytes());
    }
    out
}

fn copy_range(buf: &VecDeque<i16>, s: usize, e: usize) -> Vec<i16> {
    let (a, b) = buf.as_slices();
    let mut out = Vec::with_capacity(e.saturating_sub(s));
    if s < a.len() {
        out.extend_from_slice(&a[s..e.min(a.len())]);
    }
    if e > a.len() {
        out.extend_from_slice(&b[s.saturating_sub(a.len())..e - a.len()]);
    }
    out
}

fn spill_later(job: SpillJob) {
    static TX: OnceLock<Mutex<std::sync::mpsc::Sender<SpillJob>>> = OnceLock::new();
    let tx = TX.get_or_init(|| {
        let (tx, rx) = std::sync::mpsc::channel::<SpillJob>();
        std::thread::spawn(move || {
            for job in rx {
                let bytes = match job.piece.ram.lock().unwrap_or_else(|e| e.into_inner()).as_deref() {
                    Some(samples) => le_bytes(samples),
                    None => continue,
                };
                match Seg::create(&job.dir, job.tag).and_then(|seg| seg.write_at(&bytes, 0).map(|_| seg)) {
                    Ok(seg) => {
                        let _ = job.piece.seg.set(Arc::new(seg));
                        *job.piece.ram.lock().unwrap_or_else(|e| e.into_inner()) = None;
                    }
                    Err(e) => {
                        if !job.broken.swap(true, Ordering::SeqCst) {
                            crate::util::log(&format!("audio buffer: cannot write to {} ({e}); staying in RAM", job.dir.display()));
                        }
                    }
                }
            }
        });
        Mutex::new(tx)
    });
    let _ = tx.lock().unwrap_or_else(|e| e.into_inner()).send(job);
}

enum Part {
    Silence(usize),
    Ram(Vec<i16>),
    Disk { seg: Arc<Seg>, off: u64, frames: usize },
}

pub struct Plan {
    rate: u32,
    parts: Vec<Part>,
}

impl Plan {
    pub fn read(self) -> Pcm {
        let frames: usize = self.parts.iter().map(|p| match p {
            Part::Silence(n) => *n,
            Part::Ram(d) => d.len() / 2,
            Part::Disk { frames, .. } => *frames,
        }).sum();
        let mut out: Vec<i16> = Vec::with_capacity(frames * 2);
        for p in self.parts {
            match p {
                Part::Silence(n) => out.extend(std::iter::repeat(0i16).take(n * 2)),
                Part::Ram(d) => out.extend_from_slice(&d),
                Part::Disk { seg, off, frames } => {
                    let mut bytes = vec![0u8; frames * 4];
                    if seg.read_at(&mut bytes, off).is_err() {
                        bytes.fill(0);
                    }
                    out.extend(bytes.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])));
                }
            }
        }
        Pcm { rate: self.rate, data: out }
    }
}

/// When each packet of a stream was heard. Windows hands packets over late when the PC is busy, several at
/// once after a stall, so the moment one arrives does not say when it was played: its device stamp does.
/// Stamps are compared with each other only, because some drivers' stamps are off by a fixed amount.
pub struct PacketClock {
    least: f64,
}

impl PacketClock {
    const LATEST: f64 = 2.0;

    pub fn new() -> Self {
        PacketClock { least: f64::INFINITY }
    }

    /// The time a packet that arrived at `now` ended. `waited`: how long before `now` its stamp puts that end.
    pub fn end(&mut self, now: f64, waited: Option<f64>) -> f64 {
        let Some(waited) = waited.filter(|w| w.abs() <= Self::LATEST) else { return now };
        self.least = self.least.min(waited);
        now - (waited - self.least)
    }
}

pub struct AudioRing {
    rate: u32,
    buf: VecDeque<i16>,
    cap_frames: usize,
    t0: f64,
    written: u64,
    active: bool,
    window: Option<f64>,
    dir: PathBuf,
    tag: &'static str,
    chunks: VecDeque<Chunk>,
    disk_frames: usize,
    disk_bytes: usize,
    broken: bool,
    broken_bg: Arc<AtomicBool>,
    background: bool,
}

impl AudioRing {
    pub fn new() -> Self {
        AudioRing {
            rate: 48_000,
            buf: VecDeque::new(),
            cap_frames: 0,
            t0: 0.0,
            written: 0,
            active: false,
            window: None,
            dir: PathBuf::new(),
            tag: "a",
            chunks: VecDeque::new(),
            disk_frames: 0,
            disk_bytes: 0,
            broken: false,
            broken_bg: Arc::new(AtomicBool::new(false)),
            background: false,
        }
    }

    pub fn spill_in_background(&mut self) {
        self.background = true;
    }

    pub fn configure(&mut self, rate: u32, max_secs: f64) {
        let cap = (rate as f64 * max_secs) as usize;
        if rate != self.rate || !self.active {
            self.clear();
        }
        self.rate = rate;
        self.cap_frames = cap;
        self.trim();
        self.fit();
    }

    pub fn set_spill(&mut self, window: Option<f64>, dir: PathBuf, tag: &'static str) {
        self.window = window;
        self.dir = dir;
        self.tag = tag;
        self.broken = false;
        self.broken_bg = Arc::new(AtomicBool::new(false));
        if window.is_some() {
            self.trim();
            self.buf.shrink_to_fit();
        }
        self.fit();
    }

    pub fn clear(&mut self) {
        self.buf = VecDeque::new();
        self.chunks = VecDeque::new();
        self.disk_frames = 0;
        self.disk_bytes = 0;
        self.active = false;
        self.written = 0;
    }

    pub fn bytes(&self) -> (usize, usize) {
        (self.buf.len() * 2, self.disk_bytes)
    }

    pub(crate) fn buf_limit(&self) -> usize {
        let rate = self.rate as usize;
        let frames = match self.window {
            Some(w) if !self.broken && !self.broken_bg.load(Ordering::Relaxed) => ((w * self.rate as f64) as usize + rate * CHUNK_SECS).min(self.cap_frames),
            _ => self.cap_frames,
        };
        (frames + 2 * rate) * 2
    }

    pub(crate) fn buf_capacity(&self) -> usize {
        self.buf.capacity()
    }

    fn grow_for(&mut self, add: usize) {
        let need = self.buf.len() + add;
        let have = self.buf.capacity();
        if need > have {
            let limit = self.buf_limit();
            let to = if need <= limit { (have * 2).max(need).min(limit) } else { (have * 2).max(need) };
            self.buf.reserve_exact(to - self.buf.len());
        }
    }

    fn fit(&mut self) {
        let limit = self.buf_limit();
        if self.buf.len() <= limit && self.buf.capacity() > limit + limit / 8 {
            self.buf.shrink_to(limit);
        }
    }

    fn spill_chunk(&mut self, n: usize) -> bool {
        let first = self.written - (self.buf.len() / 2) as u64;
        let silent = {
            let (a, b) = self.buf.as_slices();
            let in_a = (n * 2).min(a.len());
            a[..in_a].iter().all(|s| *s == 0) && b[..n * 2 - in_a].iter().all(|s| *s == 0)
        };
        if !silent && self.background {
            let samples = copy_range(&self.buf, 0, n * 2);
            let piece = Arc::new(Pending { ram: Mutex::new(Some(samples)), seg: OnceLock::new() });
            spill_later(SpillJob { piece: piece.clone(), dir: self.dir.clone(), tag: self.tag, broken: self.broken_bg.clone() });
            self.buf.drain(..n * 2);
            self.disk_bytes += n * 4;
            self.disk_frames += n;
            self.chunks.push_back(Chunk { seg: None, pending: Some(piece), first, frames: n });
            return true;
        }
        let seg = if silent {
            None
        } else {
            let bytes = le_bytes(&copy_range(&self.buf, 0, n * 2));
            match Seg::create(&self.dir, self.tag).and_then(|seg| seg.write_at(&bytes, 0).map(|_| seg)) {
                Ok(seg) => Some(Arc::new(seg)),
                Err(e) => {
                    crate::util::log(&format!("audio buffer: cannot write to {} ({e}); staying in RAM", self.dir.display()));
                    self.broken = true;
                    return false;
                }
            }
        };
        self.buf.drain(..n * 2);
        if seg.is_some() {
            self.disk_bytes += n * 4;
        }
        self.disk_frames += n;
        self.chunks.push_back(Chunk { seg, pending: None, first, frames: n });
        true
    }

    fn trim(&mut self) {
        if let Some(window) = self.window {
            let chunk = self.rate as usize * CHUNK_SECS;
            let keep = (window * self.rate as f64) as usize;
            while !self.broken && !self.broken_bg.load(Ordering::Relaxed) && self.buf.len() / 2 >= keep + chunk {
                if !self.spill_chunk(chunk) {
                    break;
                }
            }
        }
        let mut total = self.disk_frames + self.buf.len() / 2;
        while let Some(c) = self.chunks.front() {
            if total - c.frames < self.cap_frames {
                break;
            }
            total -= c.frames;
            self.disk_frames -= c.frames;
            if c.stored() {
                self.disk_bytes -= c.frames * 4;
            }
            self.chunks.pop_front();
        }
        if self.chunks.is_empty() {
            let cap = self.cap_frames * 2;
            if self.buf.len() > cap {
                let excess = self.buf.len() - cap;
                self.buf.drain(..excess);
            }
        }
    }

    /// `end` is when the last frame was heard. A gap over 100 ms is filled with silence. A sound card's
    /// clock never runs exactly at the PC's: past 20 ms, frames are left out or repeated, 1 in 240, too few to hear.
    pub fn push(&mut self, stereo: &[i16], end: f64) {
        let n = stereo.len() / 2;
        if n == 0 || self.cap_frames == 0 {
            return;
        }
        let rate = self.rate as f64;
        if !self.active {
            self.t0 = end - n as f64 / rate;
            self.written = 0;
            self.active = true;
        }
        let expected_end = ((end - self.t0) * rate) as i64;
        let diff = expected_end - (self.written as i64 + n as i64);
        let threshold = (self.rate / 10) as i64;
        let drift = (self.rate / 50) as i64;
        let step = (n / 240).max(1);
        let mut data = stereo;
        let mut repeat = 0usize;
        if diff > threshold {
            let diff = diff as usize;
            let fill = diff.min(self.cap_frames);
            if diff >= self.cap_frames {
                self.buf.clear();
                self.chunks.clear();
                self.disk_frames = 0;
                self.disk_bytes = 0;
            }
            self.written += (diff - fill) as u64;
            let piece = self.rate as usize;
            let mut left = fill;
            while left > 0 {
                let m = left.min(piece.max(1));
                self.grow_for(m * 2);
                self.buf.extend(std::iter::repeat(0i16).take(m * 2));
                self.written += m as u64;
                left -= m;
                self.trim();
            }
        } else if diff < -threshold {
            let drop = ((-diff) as usize).min(n);
            data = &stereo[drop * 2..];
        } else if diff < -drift {
            data = &stereo[..(n - step) * 2];
        } else if diff > drift {
            repeat = step;
        }
        self.grow_for(data.len() + repeat * 2);
        self.buf.extend(data.iter().copied());
        for _ in 0..repeat {
            self.buf.extend(stereo[(n - 1) * 2..n * 2].iter().copied());
        }
        self.written += (data.len() / 2 + repeat) as u64;
        self.trim();
    }

    pub fn pad_to(&mut self, now: f64) {
        if self.cap_frames == 0 {
            return;
        }
        if !self.active {
            self.t0 = now;
            self.written = 0;
            self.active = true;
            return;
        }
        let behind = ((now - self.t0) * self.rate as f64) as i64 - self.written as i64;
        if behind > (self.rate / 10) as i64 {
            self.push(&[0, 0], now);
        }
    }

    /// Takes back what was written after `from`: it was not this track's sound.
    pub fn silence_since(&mut self, from: f64) {
        if !self.active {
            return;
        }
        let from = (((from - self.t0) * self.rate as f64) as i64).max(0) as u64;
        let first = self.written - (self.buf.len() / 2) as u64;
        let at = (from.saturating_sub(first) as usize * 2).min(self.buf.len());
        self.buf.range_mut(at..).for_each(|v| *v = 0);
        for i in (0..self.chunks.len()).rev() {
            let c = &mut self.chunks[i];
            if c.first + c.frames as u64 <= from {
                break;
            }
            let keep = from.saturating_sub(c.first) as usize;
            let gone = c.frames - keep;
            if c.stored() {
                self.disk_bytes -= gone * 4;
            }
            let silent = Chunk { seg: None, pending: None, first: c.first + keep as u64, frames: gone };
            if keep == 0 {
                *c = silent;
            } else {
                c.frames = keep;
                self.chunks.insert(i + 1, silent);
            }
        }
    }

    pub fn plan(&self, segs: &[(f64, f64)]) -> Option<Plan> {
        if !self.active {
            return None;
        }
        let rate = self.rate as f64;
        let end = self.written as i64;
        let buf_first = end - (self.buf.len() / 2) as i64;
        let first = self.chunks.front().map(|c| c.first as i64).unwrap_or(buf_first);
        let mut parts: Vec<Part> = Vec::new();
        for &(a, b) in segs {
            let ia = ((a - self.t0) * rate).round() as i64;
            let ib = ((b - self.t0) * rate).round() as i64;
            if ib <= ia {
                continue;
            }
            let lo = ia.clamp(first, end);
            let hi = ib.clamp(first, end);
            if hi <= lo {
                parts.push(Part::Silence((ib - ia) as usize));
                continue;
            }
            if lo > ia {
                parts.push(Part::Silence((lo - ia) as usize));
            }
            if hi > lo {
                for c in &self.chunks {
                    let (c0, c1) = (c.first as i64, c.first as i64 + c.frames as i64);
                    let (x, y) = (lo.max(c0), hi.min(c1));
                    if y > x {
                        let on_disk = |seg: &Arc<Seg>| Part::Disk { seg: seg.clone(), off: (x - c0) as u64 * 4, frames: (y - x) as usize };
                        parts.push(match (&c.seg, &c.pending) {
                            (Some(seg), _) => on_disk(seg),
                            (None, Some(p)) => match p.seg.get() {
                                Some(seg) => on_disk(seg),
                                None => match p.ram.lock().unwrap_or_else(|e| e.into_inner()).as_deref() {
                                    Some(samples) => Part::Ram(samples[(x - c0) as usize * 2..(y - c0) as usize * 2].to_vec()),
                                    None => p.seg.get().map(on_disk).unwrap_or(Part::Silence((y - x) as usize)),
                                },
                            },
                            (None, None) => Part::Silence((y - x) as usize),
                        });
                    }
                }
                let x = lo.max(buf_first);
                if hi > x {
                    let s = ((x - buf_first) * 2) as usize;
                    let e = ((hi - buf_first) * 2) as usize;
                    parts.push(Part::Ram(copy_range(&self.buf, s, e)));
                }
            }
            if ib > hi {
                parts.push(Part::Silence((ib - hi) as usize));
            }
        }
        Some(Plan { rate: self.rate, parts })
    }

    pub fn slices(&self, segs: &[(f64, f64)]) -> Option<Pcm> {
        self.plan(segs).map(Plan::read)
    }
}

fn to_i16(v: f32) -> i16 {
    (v.clamp(-1.0, 1.0) * 32767.0) as i16
}

fn downmix(frame: &[f32]) -> (f32, f32) {
    match frame.len() {
        0 => (0.0, 0.0),
        1 => (frame[0], frame[0]),
        2 => (frame[0], frame[1]),
        // Windows' order: front left, front right, centre, bass, back left, back right, side left, side right.
        4 => (frame[0] + 0.7 * frame[2], frame[1] + 0.7 * frame[3]),
        6 => (frame[0] + 0.7 * (frame[2] + frame[4]), frame[1] + 0.7 * (frame[2] + frame[5])),
        8 => (frame[0] + 0.7 * (frame[2] + frame[4] + frame[6]), frame[1] + 0.7 * (frame[2] + frame[5] + frame[7])),
        _ => (frame[0] + 0.7 * frame[2], frame[1] + 0.7 * frame[2]),
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Source {
    Desktop = 0,
    Mic = 1,
    Game = 2,
}

pub const GAIN_DB_MIN: f32 = -40.0;
pub const GAIN_DB_MAX: f32 = 12.0;

const UNITY: u32 = 0x3f80_0000;
static GAIN: [AtomicU32; 3] = [AtomicU32::new(UNITY), AtomicU32::new(UNITY), AtomicU32::new(UNITY)];
static PEAK: [[AtomicU32; 2]; 3] = [
    [AtomicU32::new(0), AtomicU32::new(0)],
    [AtomicU32::new(0), AtomicU32::new(0)],
    [AtomicU32::new(0), AtomicU32::new(0)],
];

pub fn db_to_gain(db: f32) -> f32 {
    let db = if db.is_finite() { db.clamp(GAIN_DB_MIN, GAIN_DB_MAX) } else { 0.0 };
    10f32.powf(db / 20.0)
}

pub fn set_gains(desktop_db: f32, mic_db: f32, game_db: f32) {
    for (i, db) in [desktop_db, mic_db, game_db].into_iter().enumerate() {
        GAIN[i].store(db_to_gain(db).to_bits(), Ordering::Relaxed);
    }
}

pub fn gain(src: Source) -> f32 {
    f32::from_bits(GAIN[src as usize].load(Ordering::Relaxed))
}

pub fn note_peak(src: Source, left: f32, right: f32) {
    for (ch, v) in [left, right].into_iter().enumerate() {
        PEAK[src as usize][ch].fetch_max((v.clamp(0.0, 1.0) * 1_000_000.0) as u32, Ordering::Relaxed);
    }
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
pub struct Level {
    pub left: f32,
    pub right: f32,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Levels {
    pub desktop: Level,
    pub mic: Level,
    pub game: Level,
    pub apps: std::collections::BTreeMap<String, Level>,
}

pub struct Fader {
    gain: AtomicU32,
    peak: [AtomicU32; 2],
}

impl Fader {
    pub fn new(db: f32) -> Self {
        Fader { gain: AtomicU32::new(db_to_gain(db).to_bits()), peak: [AtomicU32::new(0), AtomicU32::new(0)] }
    }
    pub fn set_db(&self, db: f32) {
        self.gain.store(db_to_gain(db).to_bits(), Ordering::Relaxed);
    }
    pub fn gain(&self) -> f32 {
        f32::from_bits(self.gain.load(Ordering::Relaxed))
    }
    pub fn note_peak(&self, left: f32, right: f32) {
        for (ch, v) in [left, right].into_iter().enumerate() {
            self.peak[ch].fetch_max((v.clamp(0.0, 1.0) * 1_000_000.0) as u32, Ordering::Relaxed);
        }
    }
    pub fn level(&self) -> Level {
        Level { left: peak_db(&self.peak[0]), right: peak_db(&self.peak[1]) }
    }
}

fn peak_db(a: &AtomicU32) -> f32 {
    let v = a.swap(0, Ordering::Relaxed) as f32 / 1_000_000.0;
    if v > 0.000_001 { (20.0 * v.log10()).max(-120.0) } else { -120.0 }
}

pub fn levels() -> Levels {
    let one = |s: Source| Level { left: peak_db(&PEAK[s as usize][0]), right: peak_db(&PEAK[s as usize][1]) };
    Levels { desktop: one(Source::Desktop), mic: one(Source::Mic), game: one(Source::Game), apps: crate::appaudio::levels() }
}

fn build_stream(device: &cpal::Device, loopback: bool, ring: Arc<Mutex<AudioRing>>, max_secs: f64, failed: Arc<AtomicBool>, stop: Arc<AtomicBool>) -> Option<Stream> {
    build_stream_as(device, loopback, ring, max_secs, failed, Some(stop))
}

pub fn build_tap(device: &cpal::Device, loopback: bool, ring: Arc<Mutex<AudioRing>>, max_secs: f64, failed: Arc<AtomicBool>) -> Option<Stream> {
    build_stream_as(device, loopback, ring, max_secs, failed, None)
}

/// `clip` is the replay buffer's own stop flag: a stream that has been told to stop still runs for a
/// moment, and must not write into a ring that was just emptied for its successor.
fn build_stream_as(device: &cpal::Device, loopback: bool, ring: Arc<Mutex<AudioRing>>, max_secs: f64, failed: Arc<AtomicBool>, clip: Option<Arc<AtomicBool>>) -> Option<Stream> {
    let source = if loopback { Source::Desktop } else { Source::Mic };
    let cfg = if loopback { device.default_output_config().ok()? } else { device.default_input_config().ok()? };
    let rate = cfg.sample_rate().0;
    let ch = cfg.channels() as usize;
    let fmt = cfg.sample_format();
    let scfg: StreamConfig = cfg.into();
    ring.lock().unwrap().configure(rate, max_secs);

    let err = move |_e| failed.store(true, Ordering::Relaxed);
    let mut scratch: Vec<i16> = Vec::new();
    let mut frame = vec![0f32; ch.max(1)];
    let mut clock = PacketClock::new();
    macro_rules! stream {
        ($t:ty, $conv:expr) => {
            device.build_input_stream(
                &scfg,
                move |data: &[$t], info: &cpal::InputCallbackInfo| {
                    let at = info.timestamp();
                    let waited = at.callback.duration_since(&at.capture).map(|d| d.as_secs_f64() - (data.len() / ch.max(1)) as f64 / rate as f64);
                    let end = clock.end(now_secs(), waited);
                    scratch.clear();
                    let g = if clip.is_some() { gain(source) } else { 1.0 };
                    let (mut pl, mut pr) = (0f32, 0f32);
                    for f in data.chunks_exact(ch.max(1)) {
                        for (dst, s) in frame.iter_mut().zip(f.iter()) {
                            *dst = $conv(*s);
                        }
                        let (l, r) = downmix(&frame);
                        let (l, r) = (l * g, r * g);
                        pl = pl.max(l.abs());
                        pr = pr.max(r.abs());
                        scratch.push(to_i16(l));
                        scratch.push(to_i16(r));
                    }
                    if clip.is_some() {
                        note_peak(source, pl, pr);
                    }
                    if let Ok(mut ring) = ring.lock() {
                        if !clip.as_ref().is_some_and(|stop| stop.load(Ordering::Relaxed)) {
                            ring.push(&scratch, end);
                        }
                    }
                },
                err,
                None,
            )
        };
    }
    let stream = match fmt {
        SampleFormat::F32 => stream!(f32, |s: f32| s),
        SampleFormat::I16 => stream!(i16, |s: i16| s as f32 / 32768.0),
        SampleFormat::U16 => stream!(u16, |s: u16| (s as f32 - 32768.0) / 32768.0),
        SampleFormat::I32 => stream!(i32, |s: i32| s as f32 / 2_147_483_648.0),
        _ => return None,
    }
    .ok()?;
    stream.play().ok()?;
    Some(stream)
}

pub fn device_name(d: &Option<cpal::Device>) -> String {
    d.as_ref().and_then(|d| d.name().ok()).unwrap_or_default()
}

static RECORDED: Mutex<String> = Mutex::new(String::new());

/// The name of the output recorded as Desktop, empty while none is.
#[cfg(windows)]
pub fn recorded_output() -> String {
    RECORDED.lock().unwrap().clone()
}

static CHOICE: Mutex<(String, String, u64)> = Mutex::new((String::new(), String::new(), 0));

pub fn set_devices(desk: &str, mic: &str) {
    let mut c = CHOICE.lock().unwrap();
    if c.0 != desk || c.1 != mic {
        c.0 = desk.to_string();
        c.1 = mic.to_string();
        c.2 += 1;
    }
}

fn choice() -> (String, String, u64) {
    CHOICE.lock().unwrap().clone()
}

pub fn pick(names: &[String], want: &str) -> Option<usize> {
    let w = want.trim();
    if w.is_empty() {
        return None;
    }
    names.iter().position(|n| n == want).or_else(|| names.iter().position(|n| n.trim().eq_ignore_ascii_case(w)))
}

pub fn open_device(host: &cpal::Host, output: bool, want: &str) -> Option<cpal::Device> {
    open_named(host, output, want).or_else(|| if output { host.default_output_device() } else { host.default_input_device() })
}

/// The device of that name and no other: `None` while it is not connected.
pub fn open_named(host: &cpal::Host, output: bool, want: &str) -> Option<cpal::Device> {
    if want.trim().is_empty() {
        return None;
    }
    let devs: Vec<cpal::Device> = if output { host.output_devices() } else { host.input_devices() }.map(|d| d.collect()).unwrap_or_default();
    let names: Vec<String> = devs.iter().map(|d| d.name().unwrap_or_default()).collect();
    pick(&names, want).and_then(|i| devs.into_iter().nth(i))
}

#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub struct DeviceInfo {
    pub name: String,
    pub default: bool,
}

#[derive(serde::Serialize, Clone, Debug, Default)]
pub struct DeviceList {
    pub outputs: Vec<DeviceInfo>,
    pub inputs: Vec<DeviceInfo>,
}

pub fn list_devices() -> DeviceList {
    // A thread of its own: cpal sets COM up per thread, away from the caller's apartment.
    thread::spawn(|| {
        let host = cpal::default_host();
        let one = |devs: Option<Vec<cpal::Device>>, def: String| -> Vec<DeviceInfo> {
            let mut out: Vec<DeviceInfo> = Vec::new();
            for d in devs.unwrap_or_default() {
                let Ok(name) = d.name() else { continue };
                if name.is_empty() || out.iter().any(|o| o.name == name) {
                    continue;
                }
                out.push(DeviceInfo { default: name == def, name });
            }
            out
        };
        let outputs = one(host.output_devices().ok().map(|d| d.collect()), device_name(&host.default_output_device()));
        let inputs = one(host.input_devices().ok().map(|d| d.collect()), device_name(&host.default_input_device()));
        DeviceList { outputs, inputs }
    })
    .join()
    .unwrap_or_default()
}

const BACKOFF_MIN_MS: u64 = 500;
const BACKOFF_MAX_MS: u64 = 10_000;

fn rebuild_backoff(cur: u64, alive: Duration, failed: bool) -> (u64, u64) {
    let cur = if alive >= Duration::from_secs(10) { BACKOFF_MIN_MS } else { cur };
    let pause = if failed { cur } else { BACKOFF_MIN_MS };
    let next = if failed && alive < Duration::from_secs(3) { (cur * 2).min(BACKOFF_MAX_MS) } else { cur };
    (pause, next)
}

pub fn spawn(desk: Arc<Mutex<AudioRing>>, mic: Arc<Mutex<AudioRing>>, want_desk: bool, want_mic: bool, max_secs: f64, stop: Arc<AtomicBool>) {
    if !want_desk {
        desk.lock().unwrap().clear();
    }
    if !want_mic {
        mic.lock().unwrap().clear();
    }
    if !want_desk && !want_mic {
        return;
    }
    thread::Builder::new()
        .name("audio".into())
        .spawn(move || {
            let mut logged = (String::new(), String::new());
            let mut not_open = (false, false);
            let mut backoff = BACKOFF_MIN_MS;
            while !stop.load(Ordering::Relaxed) {
                let built = std::time::Instant::now();
                let host = cpal::default_host();
                let failed = Arc::new(AtomicBool::new(false));
                let (want_out, want_in, gen) = choice();
                let out_dev = if want_desk { open_device(&host, true, &want_out) } else { None };
                let in_dev = if want_mic { open_device(&host, false, &want_in) } else { None };
                let names = (device_name(&out_dev), device_name(&in_dev));
                *RECORDED.lock().unwrap() = names.0.clone();
                if names != logged {
                    crate::util::log(&format!("audio: desktop \"{}\", microphone \"{}\"", names.0, names.1));
                    logged = names.clone();
                }
                let mut s1 = out_dev.as_ref().and_then(|d| build_stream(d, true, desk.clone(), max_secs, failed.clone(), stop.clone()));
                let mut s2 = in_dev.as_ref().and_then(|d| build_stream(d, false, mic.clone(), max_secs, failed.clone(), stop.clone()));
                let unopened = (out_dev.is_some() && s1.is_none(), in_dev.is_some() && s2.is_none());
                for (missing, was, what, name) in [(unopened.0, not_open.0, "desktop", &names.0), (unopened.1, not_open.1, "microphone", &names.1)] {
                    if missing && !was {
                        crate::util::log(&format!("audio: the {what} device \"{name}\" could not be opened; trying again every few seconds"));
                    } else if was && !missing {
                        crate::util::log(&format!("audio: the {what} device \"{name}\" is open now"));
                    }
                }
                not_open = unopened;
                let mut ticks = 0u32;
                #[cfg(not(windows))]
                let mut news = crate::pulse::device_news();
                loop {
                    thread::sleep(Duration::from_millis(250));
                    if stop.load(Ordering::Relaxed) {
                        return;
                    }
                    if failed.load(Ordering::Relaxed) || CHOICE.lock().unwrap().2 != gen {
                        break;
                    }
                    ticks += 1;
                    if ticks % 16 == 0 {
                        #[cfg(windows)]
                        let look = true;
                        #[cfg(not(windows))]
                        let look = {
                            let now = crate::pulse::device_news();
                            let changed = now.is_none() || now != news || ticks % 240 == 0;
                            news = now;
                            changed
                        };
                        if look {
                            let host = cpal::default_host();
                            let cur = (
                                device_name(&if want_desk { open_device(&host, true, &want_out) } else { None }),
                                device_name(&if want_mic { open_device(&host, false, &want_in) } else { None }),
                            );
                            if cur != names {
                                break;
                            }
                        }
                        if let Some(d) = out_dev.as_ref().filter(|_| s1.is_none()) {
                            s1 = build_stream(d, true, desk.clone(), max_secs, failed.clone(), stop.clone());
                            if s1.is_some() {
                                not_open.0 = false;
                                crate::util::log(&format!("audio: the desktop device \"{}\" is open now", names.0));
                            }
                        }
                        if let Some(d) = in_dev.as_ref().filter(|_| s2.is_none()) {
                            s2 = build_stream(d, false, mic.clone(), max_secs, failed.clone(), stop.clone());
                            if s2.is_some() {
                                not_open.1 = false;
                                crate::util::log(&format!("audio: the microphone \"{}\" is open now", names.1));
                            }
                        }
                    }
                }
                let (pause, next) = rebuild_backoff(backoff, built.elapsed(), failed.load(Ordering::Relaxed));
                backoff = next;
                thread::sleep(Duration::from_millis(pause.min(BACKOFF_MIN_MS)));
                let mut left = pause.saturating_sub(BACKOFF_MIN_MS);
                while left > 0 && !stop.load(Ordering::Relaxed) && CHOICE.lock().unwrap().2 == gen {
                    let step = left.min(250);
                    thread::sleep(Duration::from_millis(step));
                    left -= step;
                }
            }
        })
        .ok();
}

pub fn self_test(report_path: &str) {
    use std::io::Write;
    let path = PathBuf::from(report_path);
    let _ = std::fs::remove_file(&path);
    let (mut passed, mut failed) = (0u32, 0u32);
    let mut check = |name: &str, ok: bool, detail: String| {
        if ok { passed += 1 } else { failed += 1 }
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
            let _ = writeln!(f, "{} {name}{}", if ok { "PASS" } else { "FAIL" }, if detail.is_empty() { String::new() } else { format!("  [{detail}]") });
        }
    };
    if std::env::var_os("GLINT_DATA_DIR").is_none() {
        check("refused", false, "set GLINT_DATA_DIR so the real settings are never touched".into());
        return;
    }

    let names: Vec<String> = ["Speakers (Realtek(R) Audio)", "Headphones (USB Audio)", "Microphone (USB Audio)", "Headphones (USB Audio)"].iter().map(|s| s.to_string()).collect();
    check("pick: \"\" is the Windows default", pick(&names, "").is_none() && pick(&names, "   ").is_none(), String::new());
    check("pick: the exact name", pick(&names, "Headphones (USB Audio)") == Some(1), format!("{:?}", pick(&names, "Headphones (USB Audio)")));
    check("pick: other case and spaces around it still match", pick(&names, "  speakers (realtek(r) audio) ") == Some(0), format!("{:?}", pick(&names, "  speakers (realtek(r) audio) ")));
    check("pick: an exact match wins over a case match", pick(&["mic".to_string(), "Mic".to_string()], "Mic") == Some(1), String::new());
    check("pick: an unplugged device falls back to the default", pick(&names, "Arctis 7 Game").is_none(), String::new());
    check("pick: no device at all falls back to the default", pick(&[], "Headphones (USB Audio)").is_none(), String::new());
    check("pick: a part of a name is not a match", pick(&names, "Headphones").is_none(), String::new());

    let near = |a: f32, b: f32| (a - b).abs() < 0.01;
    check("mixer: 0 dB is unity, -6 dB about half, +6 dB about double", near(db_to_gain(0.0), 1.0) && near(db_to_gain(-6.0206), 0.5) && near(db_to_gain(6.0206), 2.0), format!("{} {}", db_to_gain(-6.0206), db_to_gain(6.0206)));
    check("mixer: the fader stops at its ends, and not-a-number is 0 dB", near(db_to_gain(-500.0), db_to_gain(GAIN_DB_MIN)) && near(db_to_gain(99.0), db_to_gain(GAIN_DB_MAX)) && near(db_to_gain(f32::NAN), 1.0), String::new());
    set_gains(-6.0206, 0.0, 6.0206);
    check("mixer: each source reads its own fader", near(gain(Source::Desktop), 0.5) && near(gain(Source::Mic), 1.0) && near(gain(Source::Game), 2.0), format!("{} {} {}", gain(Source::Desktop), gain(Source::Mic), gain(Source::Game)));
    set_gains(0.0, 0.0, 0.0);
    let _ = levels();
    note_peak(Source::Mic, 0.5, 0.1);
    note_peak(Source::Mic, 0.25, 1.0);
    let lv = levels();
    check("mixer: a meter shows the loudest sample of each channel since the last reading", near(lv.mic.left, -6.02) && near(lv.mic.right, 0.0), format!("{:?}", lv.mic));
    check("mixer: sources that got nothing are silent", lv.desktop.left <= -119.0 && lv.game.right <= -119.0, format!("{:?} {:?}", lv.desktop, lv.game));
    let again = levels();
    check("mixer: a reading starts a new interval", again.mic.left <= -119.0 && again.mic.right <= -119.0, format!("{:?}", again.mic));
    let old: Result<crate::settings::Settings, _> = serde_json::from_str(r#"{"mic":true,"desktop_audio":true}"#);
    check("mixer: settings from before the faders load with 0 dB", old.as_ref().is_ok_and(|s| s.desktop_gain_db == 0.0 && s.mic_gain_db == 0.0 && s.game_gain_db == 0.0), String::new());

    let g0 = choice().2;
    set_devices("A", "B");
    let g1 = choice().2;
    set_devices("A", "B");
    let g2 = choice().2;
    set_devices("A", "");
    let c = choice();
    check("set_devices: a change moves the counter, the same choice does not", g1 == g0 + 1 && g2 == g1 && c.2 == g1 + 1 && c.0 == "A" && c.1.is_empty(), format!("{g0} {g1} {g2} {}", c.2));
    set_devices("", "");

    let d = crate::settings::Settings::default();
    check("settings: both devices default to \"\" (the Windows default)", d.desktop_device.is_empty() && d.mic_device.is_empty(), String::new());
    let old: Result<crate::settings::Settings, _> = serde_json::from_str(r#"{"desktop_audio":true,"mic":false,"mic_denoise":true,"game_audio":true}"#);
    check("settings: a file from before 0.1.27 loads, devices \"\"", old.as_ref().is_ok_and(|s| s.desktop_device.is_empty() && s.mic_device.is_empty() && !s.mic && s.mic_denoise && s.game_audio), format!("{:?}", old.as_ref().err()));
    let mut s = crate::settings::Settings::default();
    s.desktop_device = "Headphones (USB Audio)".into();
    s.mic_device = "Microphone (Яндекс 🎤)".into();
    let json = serde_json::to_value(&s).unwrap_or_default();
    check("settings: saved under the keys desktop_device and mic_device", json["desktop_device"] == "Headphones (USB Audio)" && json["mic_device"] == "Microphone (Яндекс 🎤)", String::new());
    let back: Option<crate::settings::Settings> = serde_json::from_value(json).ok();
    check("settings: the names come back unchanged", back.is_some_and(|b| b.desktop_device == s.desktop_device && b.mic_device == s.mic_device), String::new());

    let t0 = std::time::Instant::now();
    let list = list_devices();
    let ms = t0.elapsed().as_millis();
    let detail = format!("{} outputs, {} inputs, {ms} ms", list.outputs.len(), list.inputs.len());
    let ok = |v: &[DeviceInfo]| v.iter().filter(|d| d.default).count() <= 1 && v.iter().all(|d| !d.name.is_empty()) && v.iter().enumerate().all(|(i, d)| v.iter().position(|e| e.name == d.name) == Some(i));
    check("list: names are set, unique, at most one default per list", ok(&list.outputs) && ok(&list.inputs), detail.clone());
    check("list: an output is marked default when there are outputs", list.outputs.is_empty() || list.outputs.iter().any(|d| d.default), detail.clone());
    check("list: quick enough for the Refresh button", ms < 3000, detail.clone());
    let json = serde_json::to_value(&list).unwrap_or_default();
    check("list: JSON shape { outputs: [{ name, default }], inputs }", json["outputs"].is_array() && json["inputs"].is_array() && list.outputs.first().map_or(true, |_|json["outputs"][0]["name"].is_string() && json["outputs"][0]["default"].is_boolean()), String::new());
    let names: Vec<String> = list.outputs.iter().map(|d| d.name.clone()).collect();
    check("list: every listed output is found again by its name", names.iter().enumerate().all(|(i, n)| pick(&names, n) == Some(i)), detail);

    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
        let _ = writeln!(f, "DONE passed={passed} failed={failed}");
    }
}
