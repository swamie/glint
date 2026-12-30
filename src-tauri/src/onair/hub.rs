//! Hands the encoded picture and sound to every platform and recorder. Each has a queue of its own: one that
//! cannot keep up drops its own old video and never holds up another.
use super::ts::{Picture, Reader};
use std::collections::VecDeque;
use std::io::Write;
use std::net::TcpStream;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

pub const WIDE: u16 = 256;
pub const TALL: u16 = 257;
const SOUND: u16 = 0;
/// AAC-LC, 48 kHz, two channels.
pub const SOUND_CONFIG: [u8; 4] = [0xAF, 0, 0x11, 0x90];

/// Older than this, the video that waits for one platform is dropped up to the newest keyframe. Viewers see that as a
/// still picture, so there is time for a lower bitrate to take over first.
const LATE: Duration = Duration::from_millis(2500);
/// Picture and sound wait this long for each other.
const TOGETHER: Duration = Duration::from_millis(700);
/// A platform that joins gets the video since the last keyframe when that is no older than this.
const FRESH: Duration = Duration::from_millis(1000);
const RAW_MOST: usize = 64 << 20;

/// One thread that panicked costs its picture or sound, never the stream.
fn held<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// One picture or a piece of sound, as an FLV tag's body.
pub struct Frame {
    pub pid: u16,
    pub time: i64,
    pub key: bool,
    pub body: Vec<u8>,
    pub config: Option<Arc<Vec<u8>>>,
    pub at: Instant,
}

impl Frame {
    pub fn video(&self) -> bool {
        self.pid != SOUND
    }
}

/// What waits for one platform.
pub struct Queue {
    pub pid: u16,
    inner: Mutex<Waiting>,
    bell: Condvar,
}

#[derive(Default)]
struct Waiting {
    /// Each with the moment it could have been sent.
    frames: VecDeque<(Instant, Arc<Frame>)>,
    begun: bool,
    broken: bool,
    skipped: bool,
    dropped: u64,
}

impl Queue {
    pub fn new(pid: u16) -> Arc<Queue> {
        Arc::new(Queue { pid, inner: Mutex::default(), bell: Condvar::new() })
    }

    fn push(&self, f: &Arc<Frame>, at: Instant, now: Instant) {
        if f.video() && f.pid != self.pid {
            return;
        }
        let mut w = held(&self.inner);
        if f.video() && f.key {
            (w.begun, w.broken) = (true, false);
        }
        if !w.begun {
            return;
        }
        if f.video() && w.broken {
            w.dropped += 1;
            return;
        }
        w.frames.push_back((at, f.clone()));
        if w.frames.front().is_some_and(|o| now.saturating_duration_since(o.0) > LATE) {
            w.catch_up(now);
        }
        drop(w);
        self.bell.notify_one();
    }

    /// The next one to send. Waits a moment for it.
    pub fn pop(&self, wait: Duration) -> Option<Arc<Frame>> {
        let mut w = held(&self.inner);
        if w.frames.is_empty() {
            w = self.bell.wait_timeout(w, wait).unwrap_or_else(|e| e.into_inner()).0;
        }
        w.frames.pop_front().map(|f| f.1)
    }

    /// How old the oldest one is, whether video was dropped since the last call, and how much in all.
    pub fn behind(&self, now: Instant) -> (Duration, bool, u64) {
        let mut w = held(&self.inner);
        let behind = w.frames.front().map_or(Duration::ZERO, |f| now.saturating_duration_since(f.0));
        (behind, std::mem::take(&mut w.skipped), w.dropped)
    }
}

impl Waiting {
    fn catch_up(&mut self, now: Instant) {
        let before = self.frames.iter().filter(|f| f.1.video()).count();
        match self.frames.iter().rposition(|f| f.1.video() && f.1.key) {
            Some(newest) if now.saturating_duration_since(self.frames[newest].0) <= LATE => {
                let mut i = 0;
                self.frames.retain(|f| {
                    i += 1;
                    !f.1.video() || i > newest
                });
            }
            _ => {
                self.frames.retain(|f| !f.1.video());
                self.broken = true;
            }
        }
        self.frames.retain(|f| f.1.video() || now.saturating_duration_since(f.0) <= LATE * 2);
        let gone = before - self.frames.iter().filter(|f| f.1.video()).count();
        self.dropped += gone as u64;
        self.skipped |= gone > 0;
    }
}

/// The same bytes as the picture's ffmpeg writes them, for a recorder.
struct Raw {
    id: u64,
    to: Sender<Arc<Vec<u8>>>,
    waiting: Arc<AtomicUsize>,
    lost: Arc<AtomicBool>,
}

impl Raw {
    fn new(id: u64, mut out: TcpStream) -> Raw {
        let (to, blocks) = channel::<Arc<Vec<u8>>>();
        let (waiting, lost) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicBool::new(false)));
        let (waiting2, lost2) = (waiting.clone(), lost.clone());
        std::thread::spawn(move || {
            for block in blocks {
                if out.write_all(&block).is_err() {
                    lost2.store(true, Ordering::SeqCst);
                    return;
                }
                waiting2.fetch_sub(block.len(), Ordering::SeqCst);
            }
        });
        Raw { id, to, waiting, lost }
    }

    fn write(&self, block: &Arc<Vec<u8>>) -> bool {
        let full = self.waiting.fetch_add(block.len(), Ordering::SeqCst) > RAW_MOST;
        !full && !self.lost.load(Ordering::SeqCst) && self.to.send(block.clone()).is_ok()
    }
}

#[derive(Default)]
struct Track {
    pid: u16,
    last: i64,
    /// The time of the last one that went to the platforms.
    gone: i64,
    begun: bool,
    config: Option<Arc<Vec<u8>>>,
    /// Since the last keyframe, while that is fresh.
    recent: Vec<(Instant, Arc<Frame>)>,
}

#[derive(Default)]
struct Inner {
    feed_from: f64,
    feed: u64,
    tracks: Vec<Track>,
    held: VecDeque<Arc<Frame>>,
    queues: Vec<Arc<Queue>>,
    raws: Vec<Raw>,
    raws_waiting: Vec<Raw>,
    pictures: u64,
}

/// `clock`: the run's time in milliseconds. `drift`: how far the picture's clock has moved away from it.
pub struct Hub {
    inner: Mutex<Inner>,
    clock: Box<dyn Fn() -> f64 + Send + Sync>,
    drift: Box<dyn Fn() -> f64 + Send + Sync>,
}

/// One ffmpeg's picture on its way to the hub. It takes over from the one before it with its first whole pictures.
pub struct Feed {
    id: u64,
    reader: Reader,
    early: Vec<u8>,
    pictures: Vec<Picture>,
    current: bool,
}

impl Hub {
    pub fn new(clock: impl Fn() -> f64 + Send + Sync + 'static, drift: impl Fn() -> f64 + Send + Sync + 'static) -> Hub {
        Hub { inner: Mutex::default(), clock: Box::new(clock), drift: Box::new(drift) }
    }

    pub fn begin(&self, id: u64) -> Feed {
        Feed { id, reader: Reader::new(&[WIDE, TALL], (self.clock)() + (self.drift)()), early: Vec::new(), pictures: Vec::new(), current: false }
    }

    /// The id of the feed whose picture goes out. 0: none yet.
    pub fn feed(&self) -> u64 {
        held(&self.inner).feed
    }

    pub fn drifted(&self) -> f64 {
        (self.drift)()
    }

    /// The stamp of that feed's first picture, in ms. An encoder that opens slowly has moved it: see `first_taken`.
    pub fn feed_from(&self) -> f64 {
        held(&self.inner).feed_from
    }

    /// Bytes from a feed. False once a later one has taken over: it is not needed any more.
    pub fn video(&self, f: &mut Feed, bytes: Vec<u8>) -> bool {
        let new = f.reader.push(&bytes);
        let mut h = held(&self.inner);
        if h.feed > f.id {
            return false;
        }
        if f.current {
            h.pictures += std::mem::take(&mut f.reader.count);
            self.add_pictures(&mut h, new);
            h.raw(bytes);
            return true;
        }
        f.early.extend_from_slice(&bytes);
        f.pictures.extend(new);
        if f.reader.whole() {
            f.current = true;
            h.feed = f.id;
            let drift = (self.drift)();
            let first = f.pictures.iter().map(|p| p.dts).fold(f64::INFINITY, f64::min) - drift;
            h.feed_from = f.reader.from - drift;
            h.held.retain(|w| !w.video() || (w.time as f64) < first);
            let Inner { tracks, held, .. } = &mut *h;
            for t in tracks.iter_mut().filter(|t| t.pid != SOUND) {
                t.last = held.iter().filter(|w| w.pid == t.pid).map(|w| w.time).max().unwrap_or(t.gone);
                t.begun = false;
            }
            let waiting = std::mem::take(&mut h.raws_waiting);
            h.raws.extend(waiting);
            h.pictures += std::mem::take(&mut f.reader.count);
            self.add_pictures(&mut h, std::mem::take(&mut f.pictures));
            h.raw(std::mem::take(&mut f.early));
        }
        true
    }

    #[cfg(test)]
    pub fn show(&self, p: Picture) {
        self.add_pictures(&mut held(&self.inner), vec![p]);
    }

    fn add_pictures(&self, h: &mut Inner, new: Vec<Picture>) {
        for p in new {
            let time = p.dts - (self.drift)();
            let late = ((p.pts - p.dts).round() as i64).clamp(0, 0x7F_FFFF);
            let mut body = Vec::with_capacity(p.data.len() + 5);
            body.extend_from_slice(&[if p.key { 0x17 } else { 0x27 }, 1]);
            body.extend_from_slice(&(late as u32).to_be_bytes()[1..]);
            body.extend_from_slice(&p.data);
            let config = p.config.map(|c| Arc::new([&[0x17, 0, 0, 0, 0][..], &c].concat()));
            self.add(h, p.pid, time, p.key, body, config);
        }
    }

    /// One AAC frame without a header. `time` in milliseconds of the run.
    pub fn sound(&self, time: f64, frame: &[u8]) {
        let body = [&[0xAF, 1][..], frame].concat();
        self.add(&mut held(&self.inner), SOUND, time, false, body, None);
    }

    fn add(&self, h: &mut Inner, pid: u16, time: f64, key: bool, body: Vec<u8>, config: Option<Arc<Vec<u8>>>) {
        let now = Instant::now();
        // A clock that Windows has just set must not put a picture into the far future: nothing could follow it.
        let time = time.min((self.clock)() + 1000.0).round() as i64;
        let i = h.tracks.iter().position(|t| t.pid == pid).unwrap_or_else(|| {
            h.tracks.push(Track { pid, last: i64::MIN / 2, gone: i64::MIN / 2, ..Track::default() });
            h.tracks.len() - 1
        });
        let t = &mut h.tracks[i];
        if config.is_some() {
            t.config = config;
        }
        t.last = time.max(t.last + 1);
        t.begun = true;
        let frame = Arc::new(Frame { pid, time: t.last, key, body, config: if key { t.config.clone() } else { None }, at: now });
        let at = h.held.iter().rposition(|f| f.time <= frame.time).map_or(0, |i| i + 1);
        h.held.insert(at, frame);
        h.release(now);
    }

    /// How many there have been in all.
    pub fn pictures(&self) -> u64 {
        held(&self.inner).pictures
    }

    pub fn join(&self, q: &Arc<Queue>) {
        let mut h = held(&self.inner);
        *held(&q.inner) = Waiting::default();
        let now = Instant::now();
        if let Some(t) = h.tracks.iter().find(|t| t.pid == q.pid) {
            if t.recent.first().is_some_and(|k| now.saturating_duration_since(k.0) < FRESH) {
                t.recent.iter().for_each(|(at, f)| q.push(f, *at, now));
            }
        }
        h.queues.push(q.clone());
    }

    pub fn leave(&self, q: &Arc<Queue>) {
        held(&self.inner).queues.retain(|o| !Arc::ptr_eq(o, q));
        held(&q.inner).frames.clear();
    }

    /// A recorder joins. One that joins while a picture flows waits for the next feed, so that its file begins with a
    /// whole picture: not every encoder repeats what a decoder needs to begin in the middle. True: it waits.
    pub fn join_raw(&self, id: u64, to: TcpStream) -> bool {
        let mut h = held(&self.inner);
        let waits = h.feed > 0;
        let raw = Raw::new(id, to);
        if waits { h.raws_waiting.push(raw) } else { h.raws.push(raw) };
        waits
    }

    pub fn has_raw(&self, id: u64) -> bool {
        let h = held(&self.inner);
        h.raws.iter().chain(&h.raws_waiting).any(|r| r.id == id && !r.lost.load(Ordering::SeqCst))
    }

    pub fn raw_waits(&self) -> bool {
        !held(&self.inner).raws_waiting.is_empty()
    }

    pub fn leave_raw(&self, id: u64) {
        let mut h = held(&self.inner);
        h.raws.retain(|r| r.id != id);
        h.raws_waiting.retain(|r| r.id != id);
    }
}

impl Inner {
    fn raw(&mut self, bytes: Vec<u8>) {
        if !self.raws.is_empty() {
            let block = Arc::new(bytes);
            self.raws.retain(|r| r.write(&block));
        }
    }

    fn release(&mut self, now: Instant) {
        let whole = self.tracks.iter().any(|t| t.pid == SOUND) && self.tracks.iter().any(|t| t.pid != SOUND);
        let until = if whole { self.tracks.iter().filter(|t| t.begun).map(|t| t.last).min().unwrap_or(i64::MIN) } else { i64::MIN };
        while self.held.front().is_some_and(|f| f.time <= until || now.saturating_duration_since(f.at) > TOGETHER) {
            let f = self.held.pop_front().unwrap();
            if let Some(t) = self.tracks.iter_mut().find(|t| t.pid == f.pid) {
                t.gone = f.time;
                if f.key || t.recent.first().is_some_and(|k| now.saturating_duration_since(k.0) >= FRESH) {
                    t.recent.clear();
                }
                if f.key || !t.recent.is_empty() {
                    t.recent.push((now, f.clone()));
                }
            }
            self.queues.iter().for_each(|q| q.push(&f, now, now));
        }
    }
}
