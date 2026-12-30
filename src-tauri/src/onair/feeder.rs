//! Keeps a picture coming. The ffmpeg that captures and encodes it can end, hang or have to change, and the
//! platforms must not notice: the next one starts first and takes over with its first keyframe.
use super::hub::Hub;
use super::rate::{Rates, Share, Taker};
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

/// `{fade:30:one}` in the arguments: 30 pictures that fade in, and the scene they show.
const FADE: &str = "{fade:";

fn scene_of(args: &[String]) -> Option<&str> {
    let mark = args.iter().find_map(|a| a.split_once(FADE))?.1;
    Some(mark.split_once('}')?.0.split_once(':')?.1)
}

/// The scene fades in when the one before it was another. The picture starts anew for many other reasons.
pub fn with_fade(args: &[String], before: Option<&str>) -> Vec<String> {
    let on = before.is_some() && scene_of(args) != before;
    args.iter()
        .map(|a| {
            let mut parts = a.split(FADE);
            let mut out = parts.next().unwrap_or_default().to_string();
            for part in parts {
                let (mark, rest) = part.split_once('}').unwrap_or((part, ""));
                if on {
                    out += &format!("fade=t=in:s=0:n={},", mark.split(':').next().unwrap_or("1"));
                }
                out += rest;
            }
            out
        })
        .collect()
}

/// What the player's settings and the PC say.
pub trait Director: Sync {
    fn going(&self) -> bool;
    /// Platforms take the picture: it must never end by itself.
    fn streaming(&self) -> bool;
    /// `share`: how much of its bitrate each picture may have; `stand_in`: the picture that needs neither a capture nor a graphics card.
    fn plan(&self, share: Share, stand_in: bool) -> Plan;
    fn spawn(&self, args: &[String]) -> std::io::Result<Child>;
    fn loads(&self) -> Option<Vec<Taker>>;
    /// This one's picture goes out now.
    fn shown(&self, plan: &Plan, pid: u32, share: Share, stand_in: bool);
    /// True: the next plan goes another way, so what failed says nothing about it.
    fn failed(&self, plan: &Plan, pid: u32, fails: usize, ran: Duration, streaming: bool) -> bool;
    /// The last words of the ffmpeg that ended.
    fn why(&self) -> String;
}

struct Running {
    child: Child,
    plan: Plan,
    share: Share,
    stand_in: bool,
    id: u64,
    began: Instant,
    bytes: Arc<AtomicU64>,
    ended: Arc<AtomicBool>,
    seen: u64,
    seen_at: Instant,
}

impl Running {
    fn start(d: &dyn Director, hub: &Arc<Hub>, id: u64, plan: Plan, before: Option<&str>, share: Share, stand_in: bool) -> std::io::Result<Running> {
        let mut child = d.spawn(&with_fade(&plan.args, before))?;
        let (bytes, ended) = (Arc::new(AtomicU64::new(0)), Arc::new(AtomicBool::new(false)));
        let mut out = child.stdout.take().ok_or(std::io::ErrorKind::BrokenPipe)?;
        let (hub, bytes2, ended2) = (hub.clone(), bytes.clone(), ended.clone());
        std::thread::Builder::new().name("live-picture".into()).spawn(move || {
            let _ = crate::recend::guarded(|| {
                let mut feed = hub.begin(id);
                let mut buf = vec![0u8; 64 << 10];
                while let Ok(n @ 1..) = out.read(&mut buf) {
                    bytes2.fetch_add(n as u64, Ordering::Relaxed);
                    if !hub.video(&mut feed, buf[..n].to_vec()) {
                        break;
                    }
                }
            });
            ended2.store(true, Ordering::SeqCst);
        })?;
        Ok(Running { child, plan, share, stand_in, id, began: Instant::now(), bytes, ended, seen: 0, seen_at: Instant::now() })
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
    let mut rates = Rates::default();
    let mut id = 0u64;
    let (mut now_on, mut next): (Option<Running>, Option<Running>) = (None, None);
    let (mut fails, mut bad_since, mut not_before) = (0usize, None::<Instant>, Instant::now());
    let (mut stand_in, mut real_again) = (false, Instant::now());
    let (mut differs, mut tick) = (0u32, 0u32);
    let mut scene: Option<String> = None;
    while d.going() {
        let now = Instant::now();
        tick = tick.wrapping_add(1);
        if next.as_ref().is_some_and(|n| hub.feed() >= n.id) {
            let n = next.take().unwrap();
            drop(now_on.take());
            d.shown(&n.plan, n.child.id(), n.share, n.stand_in);
            if !n.stand_in {
                stand_in = false;
                scene = scene_of(&n.plan.args).map(String::from);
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
                let (plan, pid, ran) = (n.plan.clone(), n.child.id(), n.began.elapsed());
                drop(n);
                fails += 1;
                real_again = if d.failed(&plan, pid, fails, ran, d.streaming()) { now } else { now + REAL_AGAIN };
            } else {
                // It may be the one that runs which keeps it from starting: a camera, or the graphics card's limit.
                now_on = None;
                lost = Some(n);
            }
        }
        if let Some(r) = lost {
            let (plan, pid, ran) = (r.plan.clone(), r.child.id(), r.began.elapsed());
            drop(r);
            fails += 1;
            let since = *bad_since.get_or_insert(now);
            let streaming = d.streaming();
            if !streaming && now - since > RECORD_ONLY {
                return End::CannotCapture(d.why());
            }
            if d.failed(&plan, pid, fails, ran, streaming) {
                (fails, stand_in) = (0, false);
            } else if streaming && fails >= 2 {
                stand_in = !stand_in || fails % 2 == 0;
                real_again = now + REAL_AGAIN;
            }
            not_before = now + Duration::from_millis(WAITS[fails.saturating_sub(1).min(WAITS.len() - 1)]);
        }
        if tick % 10 == 0 {
            match d.loads() {
                Some(all) => rates.look(now, &all),
                None => rates = Rates::default(),
            }
        }
        if now >= not_before && next.is_none() {
            let guarded = now_on.as_ref().is_some_and(|r| r.plan.guarded);
            let quiet = now_on.as_ref().is_some_and(|r| r.quiet(now));
            let look = now_on.is_none() || quiet || tick % if guarded { 4 } else { 10 } == 0 || hub.raw_waits() || now_on.as_ref().is_some_and(|r| r.share != rates.share());
            if look {
                let real = stand_in && now_on.is_some() && now >= real_again;
                let as_stand_in = stand_in && !real;
                let plan = d.plan(rates.share(), as_stand_in);
                let (mut switch, mut at_once) = (now_on.is_none() || quiet || hub.raw_waits() || real, false);
                if let Some(r) = &mut now_on {
                    let changed = r.share != rates.share();
                    if changed && r.plan != plan {
                        switch = true;
                    } else if changed {
                        // Nobody takes the picture any more that had less.
                        r.share = rates.share();
                        d.shown(&r.plan, r.child.id(), r.share, r.stand_in);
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
                    match Running::start(d, hub, id, plan, scene.as_deref(), rates.share(), as_stand_in) {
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
