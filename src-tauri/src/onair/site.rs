//! One platform: connects, sends, and connects again when that breaks, without touching the others.
use super::hub::{Hub, Queue, SOUND_CONFIG};
use super::rate::Load;
use super::retry::{Next, Tries, Why, STEADY};
use super::rtmp::{About, Conn, Fail, Target};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// A connection that takes nothing for this long is dead, even when nobody has said so.
const STALL: Duration = Duration::from_secs(6);
/// The player is told that the connection is slow.
const SLOW: Duration = Duration::from_millis(750);
const TOLD_EVERY: Duration = Duration::from_millis(500);

pub const RUN: u8 = 0;
/// The player ended the stream: the platform is told.
pub const END: u8 = 1;
/// Glint closes, restarts or crashed: the platform must take it for a drop.
pub const TEAR: u8 = 2;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Status {
    /// "starting", "live", "reconnecting" or "failed".
    pub state: &'static str,
    pub code: &'static str,
    pub note: String,
    /// When it went live, in Unix milliseconds. The others too; 0: not yet.
    pub started: u64,
    pub lost_at: u64,
    pub next_at: u64,
    pub kbps: f64,
    pub slow: bool,
    pub dropped: u64,
    pub drops: u32,
}

impl Status {
    pub fn json(&self) -> Value {
        json!({ "state": self.state, "code": self.code, "note": self.note, "started": self.started, "lost_at": self.lost_at, "next_at": self.next_at, "kbps": self.kbps.round(), "slow": self.slow, "dropped": self.dropped, "drops": self.drops })
    }
}

pub struct Site {
    pub hub: Arc<Hub>,
    pub target: Target,
    /// Another server of the same platform, for when this one is not reached.
    pub backup: Option<Target>,
    pub pid: u16,
    /// Set to `END` or `TEAR` from outside.
    pub order: AtomicU8,
    pub load: Mutex<Option<Load>>,
}

fn unix_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

/// Between 0 and 1, different for every platform and every try.
fn chance() -> f64 {
    use std::hash::{BuildHasher, Hasher};
    (std::collections::hash_map::RandomState::new().build_hasher().finish() % 1000) as f64 / 1000.0
}

impl Site {
    pub fn new(hub: Arc<Hub>, target: Target, backup: Option<Target>, pid: u16) -> Site {
        Site { hub, target, backup, pid, order: AtomicU8::new(RUN), load: Mutex::new(None) }
    }

    fn going(&self) -> bool {
        self.order.load(Ordering::SeqCst) == RUN
    }

    /// Until the player ends it or there is no point in going on. `tell` hears of every change, and twice a second how
    /// the sending goes.
    pub fn run(&self, about: &dyn Fn() -> About, limit: &dyn Fn() -> Option<Duration>, tell: &dyn Fn(&Status)) {
        let mut st = Status { state: "starting", ..Status::default() };
        let mut tries = Tries::default();
        let mut gone = Instant::now();
        let mut missed = 0;
        while self.going() {
            tell(&st);
            let mut live = None;
            // Every other time after two misses: which of the two is down is not known.
            let target = self.backup.as_ref().filter(|_| missed >= 2 && missed % 2 == 0).unwrap_or(&self.target);
            let end = Conn::open(target, &about(), &|| self.going()).and_then(|c| self.send(c, &mut st, &mut live, tell));
            *self.load.lock().unwrap() = None;
            let Err((why, note)) = end else { return };
            if !self.going() {
                return;
            }
            let held = live.map_or(Duration::ZERO, |l: Instant| l.elapsed());
            let down = matches!(why, Why::Dns | Why::Unreachable | Why::Tls | Why::HungUp) || (why == Why::Closed && held < STEADY);
            missed = if down { missed + 1 } else { 0 };
            if live.is_some() {
                st.drops += 1;
            }
            if held >= STEADY {
                gone = Instant::now();
            }
            if st.started > 0 && st.lost_at == 0 {
                st.lost_at = unix_ms();
            }
            (st.code, st.note, st.kbps, st.slow) = (why.code(), note, 0.0, false);
            let end = match tries.next(why, held, gone.elapsed(), limit(), chance()) {
                Next::After(d) => {
                    st.state = if st.started > 0 { "reconnecting" } else { "starting" };
                    st.next_at = unix_ms() + d.as_millis() as u64;
                    tell(&st);
                    self.wait(d);
                    continue;
                }
                Next::Hopeless => why.code(),
                Next::TooLong => "too-long",
            };
            (st.state, st.code, st.next_at) = ("failed", end, 0);
            tell(&st);
            return;
        }
    }

    fn wait(&self, d: Duration) {
        let until = Instant::now() + d;
        while self.going() && Instant::now() < until {
            std::thread::sleep((until - Instant::now()).min(Duration::from_millis(50)));
        }
    }

    fn send(&self, mut c: Conn, st: &mut Status, live: &mut Option<Instant>, tell: &dyn Fn(&Status)) -> Result<(), Fail> {
        let q = Queue::new(self.pid);
        self.hub.join(&q);
        let end = self.pass_on(&mut c, &q, st, live, tell);
        self.hub.leave(&q);
        match self.order.load(Ordering::SeqCst) {
            END if end.is_ok() => c.end(),
            _ => c.tear(),
        }
        end
    }

    fn pass_on(&self, c: &mut Conn, q: &Queue, st: &mut Status, live: &mut Option<Instant>, tell: &dyn Fn(&Status)) -> Result<(), Fail> {
        let (mut config, mut told, mut sent, mut slow_since) = (None, Instant::now(), c.total, None);
        let (mut speed, mut waited) = ([f64::MAX; 3], Duration::ZERO);
        let mut skips = [false; 3];
        let nothing = Instant::now();
        while self.going() {
            let moved = c.turn_live(STALL)?;
            if c.idle() {
                let asked = Instant::now();
                let next = q.pop(Duration::from_millis(100));
                waited += asked.elapsed();
                if let Some(f) = next {
                    if live.is_none() {
                        *live = Some(Instant::now());
                        (st.state, st.code, st.lost_at, st.next_at) = ("live", "", 0, 0);
                        st.note.clear();
                        if st.started == 0 {
                            st.started = unix_ms();
                        }
                        c.send(8, f.time, &SOUND_CONFIG);
                        tell(st);
                    }
                    if let Some(new) = f.config.as_ref().filter(|n| config.as_ref() != Some(*n)) {
                        c.send(9, f.time, new);
                        config = Some(new.clone());
                    }
                    c.send(if f.video() { 9 } else { 8 }, f.time, &f.body);
                } else if live.is_none() && nothing.elapsed() > Duration::from_secs(20) {
                    return Err((Why::Stalled, "there is no picture to send".into()));
                }
            } else if !moved {
                std::thread::sleep(Duration::from_millis(3));
            }
            let past = told.elapsed();
            if past >= TOLD_EVERY {
                let now = Instant::now();
                let (behind, skipped, dropped) = q.behind(now);
                let kbit = (c.total - sent) as f64 * 8.0 / 1000.0;
                let carried = kbit / past.as_secs_f64();
                speed = [speed[1], speed[2], kbit / past.saturating_sub(waited).as_secs_f64().max(0.001)];
                (told, sent, waited) = (now, c.total, Duration::ZERO);
                skips.rotate_left(1);
                skips[2] = skipped;
                st.kbps = if st.kbps == 0.0 { carried } else { st.kbps * 0.75 + carried * 0.25 };
                if skipped || behind > SLOW {
                    slow_since = Some(now);
                }
                st.slow = slow_since.is_some_and(|s: Instant| s.elapsed() < Duration::from_secs(5));
                st.dropped = dropped;
                if live.is_some() {
                    *self.load.lock().unwrap() = Some(Load { behind, skipped: skips.contains(&true), speed, carried: st.kbps });
                    tell(st);
                }
            }
        }
        Ok(())
    }
}
