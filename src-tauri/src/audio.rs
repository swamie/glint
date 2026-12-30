use crate::samples::{longer, Limiter, Mono, Resampler, RATE};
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
    /// The time of the first frame, in whole frames: time is cut into the same ones for all who read and write.
    t0: i64,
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
    latest: f64,
    /// Packets that were made longer and shorter, pauses that were filled up, and how long those were.
    kept: (u64, u64, u64, u64),
}

impl AudioRing {
    pub fn new() -> Self {
        AudioRing {
            rate: 48_000,
            buf: VecDeque::new(),
            cap_frames: 0,
            t0: 0,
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
            latest: 0.0,
            kept: (0, 0, 0, 0),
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

    fn frame(&self, t: f64) -> i64 {
        (t * self.rate as f64).round() as i64
    }

    /// `end` is when the last frame was heard. A gap over 100 ms is filled with silence. A sound card's
    /// clock never runs exactly at the PC's: past 20 ms, a packet is made shorter or longer by 1 frame in 240.
    pub fn push(&mut self, stereo: &[i16], end: f64) {
        let n = stereo.len() / 2;
        if n == 0 || self.cap_frames == 0 {
            return;
        }
        let end = self.frame(end);
        if !self.active {
            self.t0 = end - n as i64;
            self.written = 0;
            self.active = true;
        }
        let diff = end - self.t0 - (self.written as i64 + n as i64);
        let threshold = (self.rate / 10) as i64;
        let drift = (self.rate / 50) as i64;
        let step = (n / 240).max(1);
        let mut data = stereo;
        let mut frames = n;
        if diff > threshold {
            let diff = diff as usize;
            self.kept.2 += 1;
            self.kept.3 += diff as u64;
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
            frames = n - drop;
        } else if diff < -drift {
            frames = n.saturating_sub(step).max(1);
            self.kept.1 += 1;
        } else if diff > drift {
            frames = n + step;
            self.kept.0 += 1;
        }
        self.grow_for(frames * 2);
        if frames == data.len() / 2 {
            self.buf.extend(data.iter().copied());
        } else {
            self.buf.extend(longer(data, frames));
        }
        self.written += frames as u64;
        self.trim();
    }

    pub fn pad_to(&mut self, now: f64) {
        if self.cap_frames == 0 {
            return;
        }
        if !self.active {
            self.t0 = self.frame(now);
            self.written = 0;
            self.active = true;
            return;
        }
        let behind = self.frame(now) - self.t0 - self.written as i64;
        if behind > (self.rate / 10) as i64 {
            self.push(&[0, 0], now);
        }
    }

    /// Takes back what was written after `from`: it was not this track's sound.
    pub fn silence_since(&mut self, from: f64) {
        if !self.active {
            return;
        }
        let from = (self.frame(from) - self.t0).max(0) as u64;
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

    /// A piece arrived with its first frame `late` seconds old.
    pub fn came(&mut self, late: f64) {
        self.latest = self.latest.max(late);
    }

    /// How late a piece has ever arrived: who reads sooner than that can miss some.
    pub fn latest(&self) -> f64 {
        self.latest
    }

    /// How it went, for the log.
    pub fn story(&self) -> String {
        let (longer, shorter, pauses, filled) = self.kept;
        let secs = |frames: u64| frames as f64 / self.rate as f64;
        format!("{:.0} s, {pauses} pauses of {:.1} s in all, {longer} packets made longer and {shorter} shorter, the latest came after {:.0} ms", secs(self.written), secs(filled), self.latest * 1000.0)
    }

    pub fn plan(&self, segs: &[(f64, f64)]) -> Option<Plan> {
        if !self.active {
            return None;
        }
        let end = self.written as i64;
        let buf_first = end - (self.buf.len() / 2) as i64;
        let first = self.chunks.front().map(|c| c.first as i64).unwrap_or(buf_first);
        let mut parts: Vec<Part> = Vec::new();
        for &(a, b) in segs {
            let ia = self.frame(a) - self.t0;
            let ib = self.frame(b) - self.t0;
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

/// From a device's packets to stereo at 48 kHz, with the time each piece ended.
struct Intake {
    channels: usize,
    rate: u32,
    clock: PacketClock,
    to_48k: Option<Resampler>,
    limiter: Limiter,
    mono: Mono,
    sound: Vec<f32>,
    made: Vec<f32>,
    pcm: Vec<i16>,
}

impl Intake {
    fn new(channels: u16, rate: u32) -> Intake {
        Intake {
            channels: channels.max(1) as usize,
            rate,
            clock: PacketClock::new(),
            to_48k: Resampler::new(rate, RATE),
            limiter: Limiter::new(1.0),
            mono: Mono::new(),
            sound: Vec::new(),
            made: Vec::new(),
            pcm: Vec::new(),
        }
    }

    /// `waited`: how long ago the packet began, by its device stamp. Leaves its sound in `pcm` and says when that
    /// ended, how late the packet came, and how loud each side was.
    fn take<T: Copy>(&mut self, data: &[T], level: impl Fn(T) -> f32, now: f64, waited: Option<f64>, gain: f32, mono: bool) -> (f64, f64, [f32; 2]) {
        let secs = (data.len() / self.channels) as f64 / self.rate as f64;
        let mut end = self.clock.end(now, waited.map(|w| w - secs));
        let late = now - end + secs;
        let mut frame = [0f32; 32];
        self.sound.clear();
        for f in data.chunks_exact(self.channels) {
            let wide = &mut frame[..self.channels.min(32)];
            wide.iter_mut().zip(f).for_each(|(to, s)| *to = level(*s));
            let (l, r) = downmix(wide);
            self.sound.extend([l * gain, r * gain]);
        }
        if mono {
            self.mono.run(&mut self.sound);
        }
        let mut peak = [0f32; 2];
        for f in self.sound.chunks_exact(2) {
            peak = [peak[0].max(f[0].abs()), peak[1].max(f[1].abs())];
        }
        if let Some(to_48k) = &mut self.to_48k {
            self.made.clear();
            to_48k.run(&self.sound, &mut self.made);
            std::mem::swap(&mut self.sound, &mut self.made);
            end -= to_48k.lag();
        }
        // Six or eight speakers on two sides, or a fader above 0 dB, add up to more than full scale.
        self.limiter.run(&mut self.sound);
        self.pcm.clear();
        self.pcm.extend(self.sound.iter().map(|v| to_i16(*v)));
        (end, late, peak)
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
    #[cfg_attr(not(windows), allow(unused_mut))]
    let mut scfg: StreamConfig = cfg.into();
    // Without a number Windows gives the smallest, 20 ms: a thread held up for longer by a game loses sound.
    #[cfg(windows)]
    {
        scfg.buffer_size = cpal::BufferSize::Fixed(rate);
    }
    ring.lock().unwrap().configure(RATE, max_secs);

    let err = move |_e| failed.store(true, Ordering::Relaxed);
    let mut intake = Intake::new(ch as u16, rate);
    let mut urgent: Option<BeforeGames> = None;
    macro_rules! stream {
        ($t:ty, $conv:expr) => {
            device.build_input_stream(
                &scfg,
                move |data: &[$t], info: &cpal::InputCallbackInfo| {
                    urgent.get_or_insert_with(BeforeGames::new);
                    let at = info.timestamp();
                    let waited = at.callback.duration_since(&at.capture).map(|d| d.as_secs_f64());
                    let (g, mono) = if clip.is_some() { (gain(source), !loopback && MIC_MONO.load(Ordering::Relaxed)) } else { (1.0, false) };
                    let (end, late, peak) = intake.take(data, $conv, now_secs(), waited, g, mono);
                    if clip.is_some() {
                        note_peak(source, peak[0], peak[1]);
                    }
                    if let Ok(mut ring) = ring.lock() {
                        if !clip.as_ref().is_some_and(|stop| stop.load(Ordering::Relaxed)) {
                            ring.push(&intake.pcm, end);
                            ring.came(late);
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

static MIC_MONO: AtomicBool = AtomicBool::new(false);

/// The microphone of clips on both sides, whichever one its voice is on.
pub fn set_mic_mono(on: bool) {
    MIC_MONO.store(on, Ordering::Relaxed);
}

/// The present thread has the priority Windows keeps for sound, above any game's, until this is dropped on it. cpal
/// means to give it and does not: it hands SetThreadPriority the thread's id in place of its handle.
pub struct BeforeGames(#[cfg(windows)] isize);

impl BeforeGames {
    #[cfg(windows)]
    pub fn new() -> BeforeGames {
        use windows::Win32::System::Threading::{AvSetMmThreadCharacteristicsW, GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_TIME_CRITICAL};
        let mut task = 0u32;
        let given = unsafe { AvSetMmThreadCharacteristicsW(windows::core::w!("Audio"), &mut task) };
        if given.is_err() {
            let _ = unsafe { SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_TIME_CRITICAL) };
        }
        BeforeGames(given.map_or(0, |h| h.0 as isize))
    }
    #[cfg(not(windows))]
    pub fn new() -> BeforeGames {
        BeforeGames()
    }
}

#[cfg(windows)]
impl Drop for BeforeGames {
    fn drop(&mut self) {
        use windows::Win32::{Foundation::HANDLE, System::Threading::AvRevertMmThreadCharacteristics};
        if self.0 != 0 {
            let _ = unsafe { AvRevertMmThreadCharacteristics(HANDLE(self.0 as _)) };
        }
    }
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

#[cfg(not(windows))]
pub use crate::pulse::device_news;

/// Changes when Windows' default device or the list of devices does. `None` while nobody tells.
#[cfg(windows)]
pub fn device_news() -> Option<u64> {
    use std::sync::atomic::AtomicU64;
    use windows::core::{implement, Result, PCWSTR};
    use windows::Win32::Media::Audio::{EDataFlow, ERole, IMMDeviceEnumerator, IMMNotificationClient, IMMNotificationClient_Impl, MMDeviceEnumerator, DEVICE_STATE};
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED};
    use windows::Win32::UI::Shell::PropertiesSystem::PROPERTYKEY;
    static NEWS: AtomicU64 = AtomicU64::new(0);
    static LISTENS: AtomicBool = AtomicBool::new(false);
    static STARTED: std::sync::Once = std::sync::Once::new();

    #[implement(IMMNotificationClient)]
    struct Told;
    #[allow(non_snake_case)]
    impl IMMNotificationClient_Impl for Told_Impl {
        fn OnDeviceStateChanged(&self, _: &PCWSTR, _: DEVICE_STATE) -> Result<()> {
            NEWS.fetch_add(1, Ordering::Relaxed);
            Ok(())
        }
        fn OnDeviceAdded(&self, _: &PCWSTR) -> Result<()> {
            NEWS.fetch_add(1, Ordering::Relaxed);
            Ok(())
        }
        fn OnDeviceRemoved(&self, _: &PCWSTR) -> Result<()> {
            NEWS.fetch_add(1, Ordering::Relaxed);
            Ok(())
        }
        fn OnDefaultDeviceChanged(&self, _: EDataFlow, _: ERole, _: &PCWSTR) -> Result<()> {
            NEWS.fetch_add(1, Ordering::Relaxed);
            Ok(())
        }
        fn OnPropertyValueChanged(&self, _: &PCWSTR, _: &PROPERTYKEY) -> Result<()> {
            Ok(())
        }
    }

    STARTED.call_once(|| {
        let _ = thread::Builder::new().name("audio-news".into()).spawn(|| unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let told: IMMNotificationClient = Told.into();
            let listens = CoCreateInstance::<_, IMMDeviceEnumerator>(&MMDeviceEnumerator, None, CLSCTX_ALL).and_then(|all| all.RegisterEndpointNotificationCallback(&told).map(|_| all));
            match listens {
                // Both live as long as Glint: Windows calls `told` from threads of its own.
                Ok(all) => {
                    LISTENS.store(true, Ordering::Relaxed);
                    std::mem::forget((all, told));
                    loop {
                        thread::park();
                    }
                }
                Err(e) => crate::util::log(&format!("audio: Windows does not tell about device changes ({e})")),
            }
        });
    });
    LISTENS.load(Ordering::Relaxed).then(|| NEWS.load(Ordering::Relaxed))
}

const BACKOFF_MIN_MS: u64 = 500;
const BACKOFF_MAX_MS: u64 = 10_000;
/// The devices are looked at this often without news, which is every 4 s.
const LOOK_TICKS: u32 = 16;
const TICK: Duration = Duration::from_millis(250);

fn rebuild_backoff(cur: u64, alive: Duration) -> (u64, u64) {
    let cur = if alive >= Duration::from_secs(10) { BACKOFF_MIN_MS } else { cur };
    let next = if alive < Duration::from_secs(3) { (cur * 2).min(BACKOFF_MAX_MS) } else { cur };
    (cur, next)
}

/// Desktop or the microphone of the replay buffer. One that fails or changes leaves the other one alone.
struct Line {
    what: &'static str,
    output: bool,
    ring: Arc<Mutex<AudioRing>>,
    want: String,
    found: String,
    failed: Arc<AtomicBool>,
    stream: Option<Stream>,
    opened: std::time::Instant,
    next_try: std::time::Instant,
    backoff: u64,
    refused: bool,
}

impl Line {
    fn new(what: &'static str, output: bool, ring: Arc<Mutex<AudioRing>>, want: &str) -> Line {
        let now = std::time::Instant::now();
        Line { what, output, ring, want: want.into(), found: String::new(), failed: Default::default(), stream: None, opened: now, next_try: now, backoff: BACKOFF_MIN_MS, refused: false }
    }

    fn open(&mut self, max_secs: f64, stop: &Arc<AtomicBool>) {
        self.stream = None;
        let device = open_device(&cpal::default_host(), self.output, &self.want);
        self.found = device_name(&device);
        if self.output {
            *RECORDED.lock().unwrap() = self.found.clone();
        }
        self.failed = Arc::new(AtomicBool::new(false));
        self.stream = device.as_ref().and_then(|d| build_stream(d, self.output, self.ring.clone(), max_secs, self.failed.clone(), stop.clone()));
        self.opened = std::time::Instant::now();
        let refused = device.is_some() && self.stream.is_none();
        if refused && !self.refused {
            crate::util::log(&format!("audio: the {} device \"{}\" could not be opened; trying again every few seconds", self.what, self.found));
        } else if self.refused && !refused {
            crate::util::log(&format!("audio: the {} device \"{}\" is open now", self.what, self.found));
        }
        self.refused = refused;
        if self.stream.is_none() {
            let (pause, next) = rebuild_backoff(self.backoff, Duration::ZERO);
            self.backoff = next;
            self.next_try = self.opened + Duration::from_millis(pause).min(TICK * LOOK_TICKS);
        }
    }

    fn mind(&mut self, want: &str, look: bool, max_secs: f64, stop: &Arc<AtomicBool>) {
        if self.failed.swap(false, Ordering::Relaxed) {
            let (pause, next) = rebuild_backoff(self.backoff, self.opened.elapsed());
            self.backoff = next;
            self.stream = None;
            self.next_try = std::time::Instant::now() + Duration::from_millis(pause);
            return;
        }
        let asked = self.want != want;
        self.want = want.into();
        let another = || device_name(&open_device(&cpal::default_host(), self.output, want)) != self.found;
        if asked || (self.stream.is_none() && std::time::Instant::now() >= self.next_try) || (look && another()) {
            self.open(max_secs, stop);
        }
    }
}

pub fn spawn(desk: Arc<Mutex<AudioRing>>, mic: Arc<Mutex<AudioRing>>, want_desk: bool, want_mic: bool, max_secs: f64, stop: Arc<AtomicBool>) {
    if !want_desk {
        RECORDED.lock().unwrap().clear();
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
            let (out, input, _) = choice();
            let mut lines: Vec<Line> = Vec::new();
            if want_desk {
                lines.push(Line::new("desktop", true, desk, &out));
            }
            if want_mic {
                lines.push(Line::new("microphone", false, mic, &input));
            }
            let (mut logged, mut news) = (Vec::new(), device_news());
            for tick in 0u32.. {
                if stop.load(Ordering::Relaxed) {
                    return;
                }
                let now = device_news();
                let look = tick % (LOOK_TICKS * 15) == 0 || (tick % LOOK_TICKS == 0 && (now.is_none() || cfg!(windows))) || now != news;
                news = now;
                let (out, input, _) = choice();
                for l in &mut lines {
                    l.mind(if l.output { &out } else { &input }, look && tick > 0, max_secs, &stop);
                }
                let names: Vec<String> = lines.iter().map(|l| format!("{} \"{}\"", l.what, l.found)).collect();
                if names != logged {
                    crate::util::log(&format!("audio: {}", names.join(", ")));
                    logged = names;
                }
                thread::sleep(TICK);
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::samples::tests::{heard, tone};

    /// A device whose packets are given by hand, at the times its card would.
    fn play(intake: &mut Intake, ring: &mut AudioRing, from: f64, secs: f64, sides: usize, sound: &dyn Fn(usize) -> f64) {
        let n = intake.rate as usize / 100;
        for k in 0..(secs * 100.0).round() as usize {
            let data: Vec<f32> = (k * n..(k + 1) * n).flat_map(|i| std::iter::repeat_n(sound(i) as f32, sides)).collect();
            let (end, late, _) = intake.take(&data, |v| v, from + (k + 1) as f64 / 100.0, Some(0.01), 1.0, false);
            ring.push(&intake.pcm, end);
            ring.came(late);
        }
    }

    fn left(ring: &AudioRing, from: f64, to: f64) -> Vec<f64> {
        ring.slices(&[(from, to)]).unwrap().data.chunks_exact(2).map(|f| f[0] as f64).collect()
    }

    #[test]
    fn a_device_with_another_rate_keeps_what_was_heard_before_it() {
        let dir = std::env::temp_dir().join(format!("glint-rates-{}", std::process::id()));
        let mut ring = AudioRing::new();
        ring.set_spill(Some(5.0), dir.clone(), "d");
        let mut from = 50.0;
        for (rate, freq) in [(48_000u32, 1_000.0), (44_100, 700.0), (96_000, 900.0), (48_000, 1_100.0)] {
            ring.configure(RATE, 200.0);
            play(&mut Intake::new(2, rate), &mut ring, from, 20.0, 2, &tone(freq, rate, 0.25));
            from += 20.5;
        }
        assert!(ring.bytes().1 > 0, "some of it is on the disk");
        for (from, freq) in [(50.0, 1_000.0), (70.5, 700.0), (91.0, 900.0), (111.5, 1_100.0)] {
            let (level, clean) = heard(&left(&ring, from + 0.1, from + 19.9), freq);
            assert!((level / 8_191.0 - 1.0).abs() < 0.01 && clean > 75.0, "{freq} Hz: {level} {clean}");
            assert!(left(&ring, from + 20.1, from + 20.4).iter().all(|v| *v == 0.0), "the pause after it");
        }
        drop(ring);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_card_that_runs_fast_or_slow_gives_no_ticks_and_stays_in_step() {
        for ppm in [-150.0, 100.0] {
            let (mut ring, freq, sound) = (AudioRing::new(), 1_000.0, tone(1_000.0, RATE, 16_000.0));
            ring.configure(RATE, 30.0);
            let heard_at = |frame: f64| 100.0 + frame / RATE as f64 * (1.0 + ppm / 1e6);
            let secs = 600;
            for k in 0..secs * 100 {
                let data: Vec<i16> = (k * 480..(k + 1) * 480).flat_map(|i| [sound(i).round() as i16; 2]).collect();
                ring.push(&data, heard_at(((k + 1) * 480) as f64));
            }
            let end = heard_at((secs * RATE as usize) as f64);
            let got = left(&ring, end - 25.0, end - 0.1);
            // A sine's second difference is as large as the sine times this. A tick is many times more.
            let most = 16_000.0 * (freq / RATE as f64 * std::f64::consts::TAU).powi(2);
            let worst = got.windows(3).map(|w| (w[0] - 2.0 * w[1] + w[2]).abs()).fold(0.0, f64::max);
            assert!(worst < most * 1.15 + 3.0, "{ppm} ppm: {worst:.0}, the sine alone {most:.0}");
            let off = (ring.frame(end) - ring.t0 - ring.written as i64).abs();
            assert!(off < 1_100, "{ppm} ppm: {off} samples off");
        }
    }

    #[test]
    fn eight_speakers_on_two_sides_are_not_cut_off() {
        let run = |level: f64| {
            let (mut intake, mut ring) = (Intake::new(8, RATE), AudioRing::new());
            ring.configure(RATE, 10.0);
            play(&mut intake, &mut ring, 10.0, 2.0, 8, &tone(200.0, RATE, level));
            heard(&left(&ring, 10.5, 11.5), 200.0)
        };
        let (_, loud) = run(0.5);
        let (level, quiet) = run(0.2);
        assert!(loud > 28.0 && quiet > 80.0 && (level / 32_767.0 / 0.2 - 3.1).abs() < 0.01, "{loud} {quiet} {level}");
    }

    #[test]
    fn how_late_a_piece_came_is_known() {
        let (mut intake, mut ring) = (Intake::new(2, RATE), AudioRing::new());
        ring.configure(RATE, 10.0);
        play(&mut intake, &mut ring, 10.0, 1.0, 2, &|_| 0.1);
        assert!((ring.latest() - 0.01).abs() < 1e-6, "{}", ring.latest());
        // The thread was held up for 0.4 s: the packets that waited come at once, each with its own stamp.
        for k in 0..40 {
            let (end, late, _) = intake.take(&[0.1f32; 960], |v| v, 11.4, Some(0.4 - k as f64 / 100.0), 1.0, false);
            assert!((end - 11.01 - k as f64 / 100.0).abs() < 1e-6);
            ring.push(&intake.pcm, end);
            ring.came(late);
        }
        assert!((ring.latest() - 0.4).abs() < 1e-6 && left(&ring, 10.0, 11.4).iter().all(|v| *v > 3_000.0));
    }
}
