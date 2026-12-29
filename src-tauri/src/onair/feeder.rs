//! Keeps a picture coming. The ffmpeg that captures and encodes it can end, hang or have to change, and the
//! platforms must not notice: the next one starts first and takes over with its first keyframe.
use super::hub::Hub;
use super::rate::{Load, Rate};
use std::io::Read;
use std::process::Child;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

const TICK: Duration = Duration::from_millis(50);
/// Without a byte for this long another one is started beside it, and after `SILENT` it ends.
const QUIET: Duration = Duration::from_secs(2);
const SILENT: Duration = Duration::from_secs(5);
/// A new one gets this long to show its first picture.
const STARTS: Duration = Duration::from_secs(10);
const STEADY: Duration = Duration::from_secs(10);
/// While the stand-in is shown, the real picture is tried this often.
const REAL_AGAIN: Duration = Duration::from_secs(10);
const WAITS: [u64; 5] = [300, 600, 1000, 2000, 3000];
/// A run that only records says after this long that the screen cannot be captured.
const RECORD_ONLY: Duration = Duration::from_secs(30);

#[derive(Clone, Debug, PartialEq)]
pub struct Plan {
    pub args: Vec<String>,
    /// What it shows, for the log and the page.
    pub shows: String,
    /// It can show more than it should as soon as things change (a whole screen in place of a game): it ends before
    /// the next one starts.
    pub guarded: bool,
    /// Cameras only one program can open.
    pub owns: Vec<String>,
    /// A picture that does not move may give no bytes.
    pub can_be_silent: bool,
}

/// What the player's settings and the PC say.
pub trait Director: Sync {
    fn going(&self) -> bool;
    /// Platforms take the picture: it must never end by itself.
    fn streaming(&self) -> bool;
    /// `percent` of the bitrate; `stand_in`: the picture that needs neither a capture nor a graphics card.
    fn plan(&self, percent: u32, stand_in: bool) -> Plan;
    fn spawn(&self, args: &[String]) -> std::io::Result<Child>;
    fn loads(&self) -> Option<(Vec<Load>, f64)>;
    /// This one's picture goes out now.
    fn shown(&self, plan: &Plan, pid: u32, percent: u32, stand_in: bool);
    fn failed(&self, plan: &Plan, fails: usize, ran: Duration, streaming: bool);
    /// The last words of the ffmpeg that ended.
    fn why(&self) -> String;
}

struct Running {
    child: Child,
    plan: Plan,
    percent: u32,
    stand_in: bool,
    id: u64,
    began: Instant,
    bytes: Arc<AtomicU64>,
    ended: Arc<AtomicBool>,
    seen: u64,
    seen_at: Instant,
}

impl Running {
    fn start(d: &dyn Director, hub: &Arc<Hub>, id: u64, plan: Plan, percent: u32, stand_in: bool) -> std::io::Result<Running> {
        let mut child = d.spawn(&plan.args)?;
        let (bytes, ended) = (Arc::new(AtomicU64::new(0)), Arc::new(AtomicBool::new(false)));
        let mut out = child.stdout.take().ok_or(std::io::ErrorKind::BrokenPipe)?;
        let (hub, bytes2, ended2) = (hub.clone(), bytes.clone(), ended.clone());
        std::thread::Builder::new().name("live-picture".into()).spawn(move || {
            let mut feed = hub.begin(id);
            let mut buf = vec![0u8; 64 << 10];
            while let Ok(n @ 1..) = out.read(&mut buf) {
                bytes2.fetch_add(n as u64, Ordering::Relaxed);
                if !hub.video(&mut feed, buf[..n].to_vec()) {
                    break;
                }
            }
            ended2.store(true, Ordering::SeqCst);
        })?;
        Ok(Running { child, plan, percent, stand_in, id, began: Instant::now(), bytes, ended, seen: 0, seen_at: Instant::now() })
    }

    fn quiet(&self, now: Instant) -> bool {
        !self.plan.can_be_silent && self.seen > 0 && now - self.seen_at > QUIET
    }

    fn dead(&mut self, now: Instant) -> bool {
        let bytes = self.bytes.load(Ordering::Relaxed);
        if bytes != self.seen {
            (self.seen, self.seen_at) = (bytes, now);
        }
        self.ended.load(Ordering::SeqCst) || (!self.plan.can_be_silent && bytes > 0 && now - self.seen_at > SILENT)
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        // What it had already written still goes out, before the next one starts.
        let until = Instant::now() + Duration::from_millis(500);
        while !self.ended.load(Ordering::SeqCst) && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(2));
        }
    }
}

pub enum End {
    Stopped,
    CannotCapture(String),
}

pub fn run(d: &dyn Director, hub: &Arc<Hub>) -> End {
    let mut rate = Rate::default();
    let mut id = 0u64;
    let (mut now_on, mut next): (Option<Running>, Option<Running>) = (None, None);
    let (mut fails, mut bad_since, mut not_before) = (0usize, None::<Instant>, Instant::now());
    let (mut stand_in, mut real_again) = (false, Instant::now());
    let (mut differs, mut tick) = (0u32, 0u32);
    while d.going() {
        let now = Instant::now();
        tick = tick.wrapping_add(1);
        if next.as_ref().is_some_and(|n| hub.feed() >= n.id) {
            let n = next.take().unwrap();
            drop(now_on.take());
            d.shown(&n.plan, n.child.id(), n.percent, n.stand_in);
            if stand_in && !n.stand_in {
                stand_in = false;
            }
            differs = 0;
            now_on = Some(n);
        }
        let mut lost: Option<Running> = None;
        if now_on.as_mut().is_some_and(|r| r.dead(now)) {
            lost = now_on.take();
        } else if now_on.as_ref().is_some_and(|r| !r.stand_in && now - r.began > STEADY) && next.is_none() {
            (fails, bad_since) = (0, None);
        }
        if next.as_mut().is_some_and(|n| n.dead(now) || now - n.began > STARTS) {
            let n = next.take().unwrap();
            if stand_in && !n.stand_in && now_on.is_some() {
                // The real picture still does not come: the stand-in stays.
                real_again = now + REAL_AGAIN;
                drop(n);
            } else {
                // It may be the one that runs which keeps it from starting: a camera, or the graphics card's limit.
                now_on = None;
                lost = Some(n);
            }
        }
        if let Some(r) = lost {
            let (plan, ran) = (r.plan.clone(), r.began.elapsed());
            drop(r);
            fails += 1;
            let since = *bad_since.get_or_insert(now);
            let streaming = d.streaming();
            if !streaming && now - since > RECORD_ONLY {
                return End::CannotCapture(d.why());
            }
            d.failed(&plan, fails, ran, streaming);
            if streaming && fails >= 2 {
                stand_in = !stand_in || fails % 2 == 0;
                real_again = now + REAL_AGAIN;
            }
            not_before = now + Duration::from_millis(WAITS[(fails - 1).min(WAITS.len() - 1)]);
        }
        if tick % 10 == 0 {
            if let Some((sites, kbps)) = d.loads() {
                rate.look(now, &sites, kbps);
            } else if rate.percent() != 100 {
                rate = Rate::default();
            }
        }
        if now >= not_before && next.is_none() {
            let guarded = now_on.as_ref().is_some_and(|r| r.plan.guarded);
            let quiet = now_on.as_ref().is_some_and(|r| r.quiet(now));
            let look = now_on.is_none() || quiet || tick % if guarded { 4 } else { 10 } == 0 || hub.raw_waits() || now_on.as_ref().is_some_and(|r| r.percent != rate.percent());
            if look {
                let real = stand_in && now_on.is_some() && now >= real_again;
                let as_stand_in = stand_in && !real;
                let plan = d.plan(rate.percent(), as_stand_in);
                let (mut switch, mut at_once) = (now_on.is_none() || quiet || hub.raw_waits() || real, false);
                if let Some(r) = &now_on {
                    if r.percent != rate.percent() && r.plan != plan {
                        switch = true;
                    } else if r.plan != plan && !real {
                        differs += 1;
                        at_once = r.plan.guarded;
                        switch |= differs >= 2 || at_once;
                    } else {
                        differs = 0;
                    }
                }
                if switch {
                    let taken = now_on.as_ref().is_some_and(|r| r.plan.owns.iter().any(|o| plan.owns.contains(o)));
                    if at_once || taken {
                        now_on = None;
                    }
                    id += 1;
                    match Running::start(d, hub, id, plan, rate.percent(), as_stand_in) {
                        Ok(r) => next = Some(r),
                        Err(_) => {
                            fails += 1;
                            not_before = now + Duration::from_secs(1);
                            if !d.streaming() && fails > 5 {
                                return End::CannotCapture("ffmpeg does not start".into());
                            }
                        }
                    }
                }
            }
        }
        std::thread::sleep(TICK);
    }
    End::Stopped
}
