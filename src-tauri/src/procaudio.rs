use crate::audio::{AudioRing, Plan};
use crate::audiotarget::{Pick, Place, Playing};
use crate::util::{self, now_secs};
use mixer::Mixer;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
#[cfg(windows)]
use std::sync::Condvar;
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};
#[cfg(windows)]
use windows::core::{implement, Interface, HRESULT, IUnknown};
#[cfg(windows)]
use windows::Win32::Media::Audio::{
    ActivateAudioInterfaceAsync, IActivateAudioInterfaceAsyncOperation, IActivateAudioInterfaceCompletionHandler, IActivateAudioInterfaceCompletionHandler_Impl,
    IAudioCaptureClient, IAudioClient, AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM, AUDCLNT_STREAMFLAGS_LOOPBACK, AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
    AUDIOCLIENT_ACTIVATION_PARAMS, AUDIOCLIENT_ACTIVATION_PARAMS_0, AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK, AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS,
    PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE, VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, WAVEFORMATEX,
};
#[cfg(windows)]
use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};

mod mixer;

const RATE: u32 = 48_000;
#[cfg(windows)]
const GAME_ATTEMPTS: u32 = 3;
#[cfg(windows)]
const GAME_RETRY: Duration = Duration::from_secs(2);
#[cfg(windows)]
const REOPEN: Duration = Duration::from_millis(500);
/// A stream that ran this long and then ended was not refused.
#[cfg(windows)]
const STEADY: Duration = Duration::from_secs(10);
#[cfg(windows)]
const PASSING_FAST: u32 = 15;
#[cfg(windows)]
const PASSING_SLOW: Duration = Duration::from_secs(30);
#[cfg(windows)]
const FIRST_SOUND_WINDOW: Duration = Duration::from_secs(5);
#[cfg(windows)]
const SILENT_FOR: Duration = Duration::from_secs(5);
/// How long a program that says it plays is silent before its output is tried for exclusive use.
#[cfg(windows)]
const PROBE_AFTER: [Duration; 2] = [Duration::from_secs(5), Duration::from_secs(60)];
#[cfg(windows)]
const LOOK_SECS: f64 = 2.0;
#[cfg(windows)]
const RESTS_AFTER: Duration = Duration::from_secs(1);
#[cfg(windows)]
const LIST_SECS: f64 = 1.0;
/// The list of processes is read again after this, or when another program has a session.
#[cfg(windows)]
const PROCS_FOR: Duration = Duration::from_secs(10);
#[cfg(windows)]
/// A session meter reading (0..1) that a listener would hear: about -40 dB.
const AUDIBLE_PEAK: f32 = 0.01;
#[cfg(windows)]
/// First Windows build with process loopback (Windows 10 version 2004).
const MIN_BUILD: u32 = 19041;
#[cfg(windows)]
/// `AUDCLNT_BUFFERFLAGS_SILENT`: the packet is silence, whatever the buffer holds.
const BUFFERFLAGS_SILENT: u32 = 2;
#[cfg(windows)]
/// `VT_BLOB`.
const VT_BLOB: u16 = 65;

#[derive(Clone, PartialEq, Debug)]
pub struct RingCfg {
    pub max_secs: f64,
    pub window: Option<f64>,
    pub dir: PathBuf,
}

struct Run {
    pid: u32,
    born: u64,
    stop: Arc<AtomicBool>,
    thread: Option<thread::JoinHandle<()>>,
}

struct State {
    run: Option<Run>,
    cfg: Option<RingCfg>,
}

#[derive(Default)]
struct Shared {
    status: Mutex<String>,
    spans: Mutex<Vec<(u64, f64, f64)>>,
    delivered: AtomicU64,
    loud: AtomicU64,
    app: Option<AppTap>,
    listening_to: Mutex<String>,
    sound_blocked: AtomicBool,
    place: Mutex<Place>,
    who: Mutex<Vec<Heard>>,
    rest: Option<Arc<RestTap>>,
    lost: Lost,
    lag: Mutex<Lag>,
}

/// How far what is in the ring is behind Desktop. `known`: measured since the last stream was opened.
#[derive(Clone, Copy, Default)]
struct Lag {
    secs: f64,
    known: bool,
}

/// The times in which a program played that could not be captured on its own.
#[derive(Default)]
pub struct Lost {
    spans: Mutex<Vec<(f64, f64)>>,
    total: Mutex<f64>,
}

impl Lost {
    #[cfg_attr(not(windows), allow(dead_code))]
    fn note(&self, at: f64) {
        let mut all = self.spans.lock().unwrap();
        let more = match all.last_mut().filter(|l| at - l.1 < 3.0) {
            Some(l) => at - std::mem::replace(&mut l.1, at),
            None => {
                all.push((at - 2.0, at));
                2.0
            }
        };
        *self.total.lock().unwrap() += more;
        if all.len() > 4096 {
            all.drain(..1024);
        }
    }

    pub fn secs(&self, segs: &[(f64, f64)]) -> f64 {
        overlap(&self.spans.lock().unwrap(), segs)
    }

    /// Since Glint started.
    pub fn so_far(&self) -> f64 {
        *self.total.lock().unwrap()
    }

    fn forget(&self, before: f64) {
        self.spans.lock().unwrap().retain(|l| l.1 >= before);
    }
}

fn overlap(spans: &[(f64, f64)], segs: &[(f64, f64)]) -> f64 {
    spans.iter().flat_map(|a| segs.iter().map(move |b| (a.1.min(b.1) - a.0.max(b.0)).max(0.0))).sum()
}

/// Every program that has no track of its own: what the game and `apps` (the file names of each) do not play.
#[derive(Default)]
pub struct RestTap {
    game: AtomicU32,
    apps: Mutex<Vec<Vec<String>>>,
    changed: AtomicBool,
    pub lost: Lost,
}

impl RestTap {
    pub fn set(&self, game: Option<u32>, apps: Vec<Vec<String>>) {
        let game = game.unwrap_or(0);
        let mut had = self.apps.lock().unwrap();
        if self.game.swap(game, Ordering::Relaxed) != game || *had != apps {
            *had = apps;
            self.changed.store(true, Ordering::Relaxed);
        }
    }
}

/// A program that was captured from `from` to `to`. `sure`: it was heard, not only listened to.
struct Heard {
    exe: String,
    pid: u32,
    from: f64,
    to: f64,
    sure: bool,
}

impl Shared {
    fn heard(&self, at: f64, playing: &[&Session], roots: &[u32]) {
        let loud: Vec<u32> = playing.iter().filter(|s| s.peak > 0.0001).map(|s| s.pid).collect();
        let mut who = self.who.lock().unwrap();
        for (pid, sure) in loud.iter().map(|p| (*p, true)).chain(roots.iter().map(|p| (*p, false))) {
            match who.iter_mut().rev().find(|w| w.pid == pid && w.sure == sure).filter(|w| at - w.to < 6.0) {
                Some(w) => w.to = at,
                None => who.push(Heard { exe: exe_file(pid), pid, from: at - 2.0, to: at, sure }),
            }
        }
        if who.len() > 4096 {
            who.drain(..1024);
        }
    }

    /// Nothing is said once the capture was told to stop: what came after it has the word.
    fn say(&self, stop: &AtomicBool, status: &str, listening_to: String, blocked: bool) {
        let mut now = self.status.lock().unwrap();
        if stop.load(Ordering::Relaxed) {
            return;
        }
        *now = status.into();
        *self.listening_to.lock().unwrap() = listening_to;
        self.sound_blocked.store(blocked, Ordering::Relaxed);
    }
}

#[derive(Clone)]
pub struct AppTap {
    pub name: String,
    pub exes: Vec<String>,
    pub fader: Arc<crate::audio::Fader>,
}

pub struct GameAudio {
    ring: Arc<Mutex<AudioRing>>,
    state: Mutex<State>,
    shared: Arc<Shared>,
    tag: &'static str,
}

pub fn global() -> &'static GameAudio {
    static G: OnceLock<GameAudio> = OnceLock::new();
    G.get_or_init(GameAudio::new)
}

#[cfg(not(windows))]
pub fn windows_build() -> u32 {
    0
}

#[cfg(not(windows))]
pub fn supported() -> bool {
    static S: OnceLock<bool> = OnceLock::new();
    *S.get_or_init(|| crate::plat::which(&["pactl"]).is_some() && crate::plat::which(&["parec"]).is_some())
}

#[cfg(windows)]
pub fn windows_build() -> u32 {
    use winreg::enums::HKEY_LOCAL_MACHINE;
    winreg::RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion")
        .and_then(|k| k.get_value::<String, _>("CurrentBuildNumber"))
        .ok()
        .and_then(|v| v.trim().parse().ok())
        .unwrap_or(0)
}

#[cfg(windows)]
pub fn supported() -> bool {
    static S: OnceLock<bool> = OnceLock::new();
    *S.get_or_init(|| {
        let b = windows_build();
        b == 0 || b >= MIN_BUILD
    })
}

impl GameAudio {
    pub fn new() -> Self {
        GameAudio {
            ring: Arc::new(Mutex::new(AudioRing::new())),
            state: Mutex::new(State { run: None, cfg: None }),
            shared: Arc::new(Shared { status: Mutex::new("off".into()), ..Default::default() }),
            tag: "g",
        }
    }

    pub fn new_app(tap: AppTap) -> Self {
        GameAudio {
            ring: Arc::new(Mutex::new(AudioRing::new())),
            state: Mutex::new(State { run: None, cfg: None }),
            shared: Arc::new(Shared { status: Mutex::new("off".into()), app: Some(tap), ..Default::default() }),
            tag: "a",
        }
    }

    pub fn new_rest(tap: Arc<RestTap>) -> Self {
        GameAudio {
            ring: Arc::new(Mutex::new(AudioRing::new())),
            state: Mutex::new(State { run: None, cfg: None }),
            shared: Arc::new(Shared { status: Mutex::new("off".into()), rest: Some(tap), ..Default::default() }),
            tag: "o",
        }
    }

    #[cfg(not(windows))]
    pub fn unavailable(&self) {
        self.off();
        self.set_status("unavailable");
    }

    pub fn status(&self) -> String {
        self.shared.status.lock().unwrap().clone()
    }

    fn set_status(&self, s: &str) {
        *self.shared.status.lock().unwrap() = s.to_string();
    }

    pub fn listening_to(&self) -> String {
        self.shared.listening_to.lock().unwrap().clone()
    }

    pub fn sound_blocked(&self) -> bool {
        self.shared.sound_blocked.load(Ordering::Relaxed)
    }

    /// The seconds of a clip made of `segs` in which this program is known to be in the Desktop sound.
    pub fn on_desk(&self, segs: &[(f64, f64)]) -> Vec<(f64, f64)> {
        self.shared.place.lock().unwrap().in_clip(segs)
    }

    /// Windows said in that time that the program plays, and never on the output recorded as Desktop.
    pub fn on_other_output(&self, segs: &[(f64, f64)]) -> bool {
        self.shared.place.lock().unwrap().elsewhere(segs)
    }

    /// The seconds of that time in which it played and could not be captured on its own.
    pub fn lost_secs(&self, segs: &[(f64, f64)]) -> f64 {
        self.shared.rest.as_ref().map_or(&self.shared.lost, |r| &r.lost).secs(segs)
    }

    pub fn lost_so_far(&self) -> f64 {
        self.shared.rest.as_ref().map_or(&self.shared.lost, |r| &r.lost).so_far()
    }

    /// The seconds of that time in which it was listened to.
    pub fn listened_secs(&self, segs: &[(f64, f64)]) -> f64 {
        let spans: Vec<(f64, f64)> = self.shared.spans.lock().unwrap().iter().map(|s| (s.1, s.2)).collect();
        overlap(&spans, segs)
    }

    /// Captured in some part of that time.
    pub fn was_in(&self, segs: &[(f64, f64)]) -> bool {
        self.shared.spans.lock().unwrap().iter().any(|&(_, a, b)| segs.iter().any(|&(x, y)| x < b && y > a))
    }

    /// The programs that were heard in that time; when none was, those that were listened to.
    pub fn who(&self, segs: &[(f64, f64)]) -> Vec<(String, u32)> {
        let who = self.shared.who.lock().unwrap();
        let of = |sure: bool| {
            let mut out: Vec<(String, u32)> = Vec::new();
            for w in who.iter().filter(|w| w.sure == sure && segs.iter().any(|(a, b)| w.from < *b && w.to + 2.0 > *a)) {
                if !out.iter().any(|o| o.1 == w.pid) {
                    out.push((w.exe.clone(), w.pid));
                }
            }
            out
        };
        let heard = of(true);
        if heard.is_empty() { of(false) } else { heard }
    }

    pub fn bytes(&self) -> (usize, usize) {
        self.ring.lock().unwrap().bytes()
    }

    pub fn off(&self) {
        let mut st = self.state.lock().unwrap();
        if let Some(r) = st.run.take() {
            r.stop.store(true, Ordering::Relaxed);
        }
        st.cfg = None;
        self.shared.sound_blocked.store(false, Ordering::Relaxed);
        self.ring.lock().unwrap().clear();
        self.shared.spans.lock().unwrap().clear();
        self.shared.who.lock().unwrap().clear();
        *self.shared.place.lock().unwrap() = Place::default();
        drop(st);
        self.set_status("off");
    }

    pub fn sync(&self, pid: Option<u32>, cfg: RingCfg) {
        let mut st = self.state.lock().unwrap();
        if !supported() {
            if let Some(r) = st.run.take() {
                r.stop.store(true, Ordering::Relaxed);
            }
            drop(st);
            if self.status() != "unavailable" {
                #[cfg(windows)]
                util::log(&format!("game audio: not available on Windows build {} (needs {MIN_BUILD} or newer)", windows_build()));
                #[cfg(not(windows))]
                util::log("game audio: not available (pactl and parec were not found: install pulseaudio-utils)");
                self.set_status("unavailable");
            }
            return;
        }
        let horizon = now_secs() - cfg.max_secs - 5.0;
        self.shared.spans.lock().unwrap().retain(|s| s.2 >= horizon);
        self.shared.place.lock().unwrap().forget(horizon);
        self.shared.rest.as_ref().map_or(&self.shared.lost, |r| &r.lost).forget(horizon);
        self.shared.who.lock().unwrap().retain(|w| w.to >= horizon);
        if st.cfg.as_ref() != Some(&cfg) {
            let mut ring = self.ring.lock().unwrap();
            ring.configure(RATE, cfg.max_secs);
            ring.spill_in_background();
            ring.set_spill(cfg.window, cfg.dir.clone(), self.tag);
            st.cfg = Some(cfg.clone());
        }
        match pid {
            None => {
                if let Some(r) = st.run.take() {
                    r.stop.store(true, Ordering::Relaxed);
                }
                self.shared.sound_blocked.store(false, Ordering::Relaxed);
                drop(st);
                self.set_status("waiting");
            }
            Some(p) if st.run.as_ref().is_some_and(|r| r.pid == p && if self.shared.app.is_some() || self.shared.rest.is_some() { !r.stop.load(Ordering::Relaxed) } else { [0, r.born].contains(&started(p)) }) => {}
            Some(p) => {
                let ended = st.run.take().and_then(|r| {
                    r.stop.store(true, Ordering::Relaxed);
                    r.thread
                });
                self.shared.sound_blocked.store(false, Ordering::Relaxed);
                let stop = Arc::new(AtomicBool::new(false));
                let thread = self.spawn(p, stop.clone(), ended);
                st.run = Some(Run { pid: p, born: started(p), stop, thread });
            }
        }
    }

    pub fn running_pid(&self) -> Option<u32> {
        self.state.lock().unwrap().run.as_ref().filter(|r| !r.stop.load(Ordering::Relaxed)).map(|r| r.pid)
    }

    fn spawn(&self, pid: u32, stop: Arc<AtomicBool>, ended: Option<thread::JoinHandle<()>>) -> Option<thread::JoinHandle<()>> {
        static IDS: AtomicU64 = AtomicU64::new(1);
        let id = IDS.fetch_add(1, Ordering::Relaxed);
        let ring = self.ring.clone();
        let shared = self.shared.clone();
        let started = thread::Builder::new().name("game-audio".into()).spawn(move || {
            if let Some(ended) = ended {
                let _ = ended.join();
            }
            let role = match (&shared.rest, &shared.app) {
                (Some(r), _) => Role::ClipRest(r.clone()),
                (None, Some(a)) => Role::ClipApp(a.clone()),
                (None, None) => Role::ClipGame,
            };
            let label = match &role {
                Role::ClipRest(_) => "other audio".to_string(),
                Role::ClipApp(a) => format!("{} audio", a.name),
                _ => "game audio".to_string(),
            };
            let result = capture_as(role, pid, &ring, &stop, &shared, id, &|line| util::log(&format!("{label}: {line}")));
            let asked = stop.swap(true, Ordering::Relaxed);
            match result {
                Ok(()) if !asked => *shared.status.lock().unwrap() = "waiting".into(),
                _ => {}
            }
        });
        if started.is_err() {
            self.set_status("failed");
        }
        started.ok()
    }

    /// The sound of that time, at the time at which Desktop has it.
    pub fn plan(&self, segs: &[(f64, f64)]) -> Option<Plan> {
        if !self.was_in(segs) {
            return None;
        }
        let lag = self.lag();
        self.ring.lock().unwrap().plan(&segs.iter().map(|s| (s.0 + lag, s.1 + lag)).collect::<Vec<_>>())
    }

    pub fn lag(&self) -> f64 {
        self.shared.lag.lock().unwrap().secs
    }

    pub fn unaligned(&self) -> bool {
        matches!(*self.shared.lag.lock().unwrap(), Lag { secs, known: false } if secs > 0.0)
    }

    /// Measures it, unless that is done: `desk` is what Desktop had in the time `segs`.
    pub fn align(&self, desk: &crate::audio::Pcm, segs: &[(f64, f64)]) {
        if !self.unaligned() || !self.was_in(segs) {
            return;
        }
        let Some(part) = self.ring.lock().unwrap().plan(segs).map(Plan::read) else { return };
        if let Some(secs) = crate::lag::measure(desk, &part) {
            *self.shared.lag.lock().unwrap() = Lag { secs: secs.max(0.001), known: true };
            let name = match (&self.shared.app, &self.shared.rest) {
                (Some(a), _) => format!("{} audio", a.name),
                (None, Some(_)) => "other audio".into(),
                (None, None) => "game audio".into(),
            };
            util::log(&format!("{name}: {:.0} ms behind Desktop, taken into account", secs * 1000.0));
        }
    }

    pub fn feed(&self, stereo: &[i16], t0: f64) {
        let n = stereo.len() / 2;
        let t1 = t0 + n as f64 / RATE as f64;
        let mut ring = self.ring.lock().unwrap();
        let step = (RATE / 100) as usize * 2;
        let mut at = 0usize;
        while at < stereo.len() {
            let end = (at + step).min(stereo.len());
            ring.push(&stereo[at..end], t0 + (end / 2) as f64 / RATE as f64);
            at = end;
        }
        drop(ring);
        self.shared.spans.lock().unwrap().push((0, t0, t1));
    }
}

#[cfg(windows)]
#[implement(IActivateAudioInterfaceCompletionHandler)]
struct Done(Arc<(Mutex<bool>, Condvar)>);

#[cfg(windows)]
impl IActivateAudioInterfaceCompletionHandler_Impl for Done_Impl {
    fn ActivateCompleted(&self, _op: Option<&IActivateAudioInterfaceAsyncOperation>) -> windows::core::Result<()> {
        let (lock, cv) = &*self.0;
        *lock.lock().unwrap() = true;
        cv.notify_all();
        Ok(())
    }
}

#[cfg(windows)]
/// PROPVARIANT holding a VT_BLOB, laid out as the real one (24 bytes on x64).
/// Built by hand so nothing ever tries to free the blob, which lives on our stack.
#[repr(C)]
struct BlobVariant {
    vt: u16,
    r1: u16,
    r2: u16,
    r3: u16,
    size: u32,
    data: *const u8,
}

#[cfg(windows)]
pub(crate) fn activate_mode(pid: u32, include: bool) -> Result<IAudioClient, String> {
    use windows::Win32::Media::Audio::PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE;
    let mode = if include { PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE } else { PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE };
    let params = AUDIOCLIENT_ACTIVATION_PARAMS {
        ActivationType: AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
        Anonymous: AUDIOCLIENT_ACTIVATION_PARAMS_0 {
            ProcessLoopbackParams: AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS { TargetProcessId: pid, ProcessLoopbackMode: mode },
        },
    };
    let pv = BlobVariant { vt: VT_BLOB, r1: 0, r2: 0, r3: 0, size: std::mem::size_of::<AUDIOCLIENT_ACTIVATION_PARAMS>() as u32, data: &params as *const _ as *const u8 };
    let signal = Arc::new((Mutex::new(false), Condvar::new()));
    let handler: IActivateAudioInterfaceCompletionHandler = Done(signal.clone()).into();
    unsafe {
        let op = ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, &IAudioClient::IID, Some(&pv as *const BlobVariant as *const windows::core::PROPVARIANT), &handler)
            .map_err(|e| format!("activation refused ({e})"))?;
        let (lock, cv) = &*signal;
        let guard = lock.lock().unwrap();
        let (guard, timeout) = cv.wait_timeout_while(guard, Duration::from_secs(5), |done| !*done).unwrap();
        drop(guard);
        if timeout.timed_out() {
            return Err("activation did not finish within 5 s".into());
        }
        let mut hr = HRESULT(0);
        let mut unk: Option<IUnknown> = None;
        op.GetActivateResult(&mut hr, &mut unk).map_err(|e| format!("no activation result ({e})"))?;
        hr.ok().map_err(|e| format!("activation failed ({e})"))?;
        unk.ok_or("activation gave nothing")?.cast::<IAudioClient>().map_err(|e| format!("not an audio client ({e})"))
    }
}

#[derive(Clone)]
pub enum Role {
    ClipGame,
    ClipApp(AppTap),
    SceneGame,
    /// One process and what it started. An app with several processes on top is one capture for each.
    SceneApp,
    ClipRest(Arc<RestTap>),
    SceneRest(Arc<RestTap>),
}

impl Role {
    fn game(&self) -> bool {
        matches!(self, Role::ClipGame | Role::SceneGame)
    }

    fn rest(&self) -> Option<&Arc<RestTap>> {
        match self {
            Role::ClipRest(r) | Role::SceneRest(r) => Some(r),
            _ => None,
        }
    }

    fn app(&self) -> Option<&AppTap> {
        match self {
            Role::ClipApp(a) => Some(a),
            _ => None,
        }
    }
}

static TROUBLE: Mutex<Vec<(u64, String, String)>> = Mutex::new(Vec::new());

/// The program whose sound cannot be captured on its own now, and why; the latest one of several.
/// `why` starts with "refused" (Windows or an anti-cheat), "blocked" (it plays and nothing arrives),
/// "exclusive" (it has the output for itself) or "mixed" (another program plays inside it).
pub fn trouble() -> Option<(String, String)> {
    TROUBLE.lock().unwrap().last().map(|(_, program, why)| (program.clone(), why.clone()))
}

/// One capture's entry in `trouble`, gone with the capture.
#[cfg(windows)]
struct Trouble(u64);

#[cfg(windows)]
impl Trouble {
    fn new() -> Self {
        static IDS: AtomicU64 = AtomicU64::new(1);
        Trouble(IDS.fetch_add(1, Ordering::Relaxed))
    }

    fn set(&self, now: Option<(String, String)>) {
        let mut all = TROUBLE.lock().unwrap();
        if now.as_ref().is_some_and(|(program, why)| all.iter().any(|t| t.0 == self.0 && t.1 == *program && t.2 == *why)) {
            return;
        }
        all.retain(|t| t.0 != self.0);
        if let Some((program, why)) = now {
            all.push((self.0, program, why));
        }
    }
}

#[cfg(windows)]
impl Drop for Trouble {
    fn drop(&mut self) {
        self.set(None);
    }
}

/// The sound of one program for the stream or a recording's own mix, until it ends or `stop`.
/// `note` is told what the log is told for a clip's capture.
pub fn capture_scene(role: Role, pid: u32, ring: &Mutex<AudioRing>, stop: &AtomicBool, note: &dyn Fn(&str)) -> Result<(), String> {
    #[cfg(windows)]
    if !supported() {
        return Err(format!("needs Windows build {MIN_BUILD} or newer"));
    }
    #[cfg(not(windows))]
    if !supported() {
        return Err("pactl and parec were not found (install pulseaudio-utils)".into());
    }
    capture_as(role, pid, ring, stop, &Shared::default(), 0, note)
}

struct Session {
    pid: u32,
    playing: bool,
    peak: f32,
    #[cfg_attr(not(windows), allow(dead_code))]
    output: String,
}

/// The running processes as of one moment.
struct Procs {
    at: Instant,
    #[cfg_attr(not(windows), allow(dead_code))]
    list: Vec<(u32, u32, String)>,
    table: Vec<(u32, u32)>,
    paths: Mutex<HashMap<u32, Option<String>>>,
    windowed: OnceLock<Vec<u32>>,
}

impl Procs {
    fn read(pids: &[u32]) -> Self {
        #[cfg(windows)]
        let list = crate::win::process_names();
        #[cfg(not(windows))]
        let list: Vec<(u32, u32, String)> = crate::win::process_table().into_iter().map(|(pid, parent)| (pid, parent, String::new())).collect();
        let mut table: Vec<(u32, u32)> = list.iter().map(|p| (p.0, p.1)).collect();
        // A parent id can outlive its process and be given to another one: a parent is older than its child.
        let mut born: HashMap<u32, u64> = HashMap::new();
        let mut age = |pid: u32| *born.entry(pid).or_insert_with(|| started(pid));
        for &pid in pids {
            for pair in crate::audiotarget::up(pid, &table).windows(2) {
                let (child, parent) = (age(pair[0]), age(pair[1]));
                if child != 0 && parent > child {
                    table.iter_mut().filter(|p| p.0 == pair[0]).for_each(|p| p.1 = 0);
                    break;
                }
            }
        }
        Procs { at: Instant::now(), list, table, paths: Mutex::new(HashMap::new()), windowed: OnceLock::new() }
    }

    fn exe(&self, pid: u32) -> Option<String> {
        self.paths.lock().unwrap().entry(pid).or_insert_with(|| crate::win::exe_of(pid)).clone()
    }

    fn has_window(&self, pid: u32) -> bool {
        self.windowed.get_or_init(|| crate::win::windows().iter().map(|w| w.pid).collect()).contains(&pid)
    }
}

/// What plays, on every output, as of `at`.
struct Look {
    at: f64,
    sessions: Vec<Session>,
    procs: Arc<Procs>,
}

#[cfg(windows)]
/// One list for all captures: they look at the same moments, and the first one to ask makes it.
fn look(need: &[u32]) -> Option<Arc<Look>> {
    static LAST: Mutex<Option<Arc<Look>>> = Mutex::new(None);
    let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
    let at = now_secs();
    let knows = |p: &Procs| need.iter().all(|n| p.table.iter().any(|t| t.0 == *n));
    if let Some(l) = last.as_ref().filter(|l| at - l.at < LIST_SECS && knows(&l.procs)) {
        return Some(l.clone());
    }
    let sessions = sessions().ok()?;
    let ids = |s: &[Session]| {
        let mut v: Vec<u32> = s.iter().map(|s| s.pid).collect();
        v.sort_unstable();
        v.dedup();
        v
    };
    let pids = ids(&sessions);
    let same = last.as_ref().filter(|l| ids(&l.sessions) == pids && l.procs.at.elapsed() < PROCS_FOR && knows(&l.procs)).map(|l| l.procs.clone());
    let procs = same.unwrap_or_else(|| Arc::new(Procs::read(&[&pids[..], need].concat())));
    let l = Arc::new(Look { at, sessions, procs });
    *last = Some(l.clone());
    Some(l)
}

#[cfg(windows)]
/// When the next look is due. The same moments for every capture, so that one list serves all.
fn next_look(now: f64) -> f64 {
    ((now / LOOK_SECS).floor() + 1.0) * LOOK_SECS
}

#[cfg(windows)]
fn output_name(dev: &windows::Win32::Media::Audio::IMMDevice) -> String {
    use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
    use windows::Win32::System::Com::STGM_READ;
    unsafe { dev.OpenPropertyStore(STGM_READ).and_then(|p| p.GetValue(&PKEY_Device_FriendlyName)) }.map(|v| v.to_string()).unwrap_or_default()
}

#[cfg(windows)]
fn outputs() -> Result<Vec<(String, windows::Win32::Media::Audio::IMMDevice)>, String> {
    use windows::Win32::Media::Audio::{eRender, IMMDeviceEnumerator, MMDeviceEnumerator, DEVICE_STATE_ACTIVE};
    use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_ALL};
    unsafe {
        let en: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(|e| e.to_string())?;
        let devs = en.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE).map_err(|e| e.to_string())?;
        let devs: Vec<_> = (0..devs.GetCount().map_err(|e| e.to_string())?).filter_map(|d| devs.Item(d).ok()).map(|d| (output_name(&d), d)).collect();
        // Two outputs of one name cannot be told apart by it.
        let once = |name: &str| devs.iter().filter(|d| d.0 == name).count() == 1;
        Ok(devs.iter().map(|(name, d)| (if once(name) { name.clone() } else { String::new() }, d.clone())).collect())
    }
}

#[cfg(windows)]
fn sessions() -> Result<Vec<Session>, String> {
    use windows::Win32::Media::Audio::Endpoints::IAudioMeterInformation;
    use windows::Win32::Media::Audio::{AudioSessionStateActive, AudioSessionStateExpired, IAudioSessionControl2, IAudioSessionManager2, ISimpleAudioVolume};
    use windows::Win32::System::Com::CLSCTX_ALL;
    let mut out: Vec<Session> = Vec::new();
    for (output, dev) in outputs()? {
        unsafe {
            let Ok(mgr) = dev.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None) else { continue };
            let Ok(list) = mgr.GetSessionEnumerator() else { continue };
            for i in 0..list.GetCount().unwrap_or(0) {
                let Ok(s) = list.GetSession(i) else { continue };
                let Ok(state) = s.GetState() else { continue };
                if state == AudioSessionStateExpired {
                    continue;
                }
                let Ok(s2) = s.cast::<IAudioSessionControl2>() else { continue };
                let pid = s2.GetProcessId().unwrap_or(0);
                if pid == 0 || pid == std::process::id() {
                    continue;
                }
                let playing = state == AudioSessionStateActive;
                let mut peak = if playing { s.cast::<IAudioMeterInformation>().and_then(|m| m.GetPeakValue()).unwrap_or(0.0) } else { 0.0 };
                if peak >= AUDIBLE_PEAK {
                    // Turned down or muted in Windows' volume mixer: it is meant to be silent, not blocked.
                    if let Ok(v) = s.cast::<ISimpleAudioVolume>() {
                        peak *= if v.GetMute().is_ok_and(|m| m.as_bool()) { 0.0 } else { v.GetMasterVolume().unwrap_or(1.0) };
                    }
                }
                out.push(Session { pid, playing, peak, output: output.clone() });
            }
        }
    }
    Ok(out)
}

/// Another program has this output for itself: nothing can be opened on it in the shared way.
#[cfg(windows)]
fn held_alone(output: &str) -> bool {
    use windows::Win32::Media::Audio::AUDCLNT_E_DEVICE_IN_USE;
    use windows::Win32::System::Com::{CoTaskMemFree, CLSCTX_ALL};
    if output.is_empty() {
        return false;
    }
    let Some((_, dev)) = outputs().unwrap_or_default().into_iter().find(|d| d.0 == output) else { return false };
    unsafe {
        let Ok(client) = dev.Activate::<IAudioClient>(CLSCTX_ALL, None) else { return false };
        let Ok(fmt) = client.GetMixFormat() else { return false };
        let opened = client.Initialize(AUDCLNT_SHAREMODE_SHARED, 0, 1_000_000, 0, fmt, None);
        CoTaskMemFree(Some(fmt as *const _));
        opened.is_err_and(|e| e.code() == AUDCLNT_E_DEVICE_IN_USE)
    }
}

#[cfg(not(windows))]
fn sessions() -> Result<Vec<Session>, String> {
    Ok(crate::pulse::playback_streams().into_iter().map(|(_, pid)| Session { pid, playing: true, peak: 1.0, output: String::new() }).collect())
}

pub(crate) fn session_pids() -> Result<Vec<u32>, String> {
    let mut out: Vec<u32> = Vec::new();
    for s in sessions()? {
        if !out.contains(&s.pid) {
            out.push(s.pid);
        }
    }
    Ok(out)
}

/// When a process started, in Windows' own count; 0 when that is not known. A process id is used again.
#[cfg(windows)]
pub(crate) fn started(pid: u32) -> u64 {
    use windows::Win32::Foundation::{CloseHandle, FILETIME};
    use windows::Win32::System::Threading::{GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    unsafe {
        let Ok(h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return 0 };
        let (mut c, mut e, mut k, mut u) = (FILETIME::default(), FILETIME::default(), FILETIME::default(), FILETIME::default());
        let ok = GetProcessTimes(h, &mut c, &mut e, &mut k, &mut u).is_ok();
        let _ = CloseHandle(h);
        if ok { ((c.dwHighDateTime as u64) << 32) | c.dwLowDateTime as u64 } else { 0 }
    }
}

#[cfg(not(windows))]
fn started(_pid: u32) -> u64 {
    0
}

fn same_process(pid: u32, born: u64) -> bool {
    crate::win::process_alive(pid) && (born == 0 || started(pid) == born)
}

const LAUNCHER_WORDS: &[&str] = &["launcher", "updater", "installer", "setup", "bootstrap"];
/// They only start other programs, whose sound belongs to whoever started them.
const CONSOLES: &[&str] = &["cmd", "conhost", "powershell", "pwsh", "windowsterminal"];

/// The kind of a program that is known to be one of its own: a chat, a browser, a player, a launcher.
fn known(stem: &str) -> Option<&'static str> {
    if stem == "msedgewebview2" || CONSOLES.contains(&stem) {
        return None;
    }
    crate::gamedetect::denied(stem).or_else(|| crate::appaudio::DISCORD_EXES.contains(&stem).then_some("chat"))
}

fn other_install(path: &str, home: Option<&str>, lib: &crate::gamedetect::Library) -> bool {
    lib.find(path).is_some_and(|i| home.and_then(|h| lib.find(h)).map_or(true, |own| own.dir != i.dir))
}

/// Never part of a game, whoever started it.
fn foreign_to_game(path: &str, home: Option<&str>, lib: &crate::gamedetect::Library) -> bool {
    let stem = crate::appaudio::exe_key(path);
    known(&stem).is_some() || LAUNCHER_WORDS.iter().any(|w| stem.contains(w)) || other_install(path, home, lib)
}

/// Never part of the program `home`, which the user named. A launcher's games are not its own sound.
fn foreign_to_app(path: &str, home: Option<&str>, lib: &crate::gamedetect::Library) -> bool {
    let stem = crate::appaudio::exe_key(path);
    let launcher = home.is_some_and(|h| known(&crate::appaudio::exe_key(h)) == Some("launcher"));
    match known(&stem) {
        Some("launcher") => !launcher,
        Some(_) => true,
        None if stem == "msedgewebview2" => false,
        None if launcher => lib.find(path).is_some() || !home.is_some_and(|h| crate::audiotarget::related(path, h)),
        None => other_install(path, home, lib),
    }
}

/// The trees to capture for `role` now. `held`: the trees captured until now; one beside the game's own
/// stays as long as its program has a session, so that a pause between two sounds does not close it.
fn choose(role: &Role, tops: &[u32], look: &Look, held: &[u32]) -> Pick {
    let procs = &look.procs;
    let table = &procs.table;
    let exe = |pid: u32| procs.exe(pid);
    if let Some(r) = role.rest() {
        return others(r, look);
    }
    let Some(&first) = tops.first() else { return Pick::default() };
    let home = exe(first);
    let mut playing: Vec<Playing> = Vec::new();
    for s in &look.sessions {
        match playing.iter_mut().find(|p| p.pid == s.pid) {
            Some(p) => {
                p.active |= s.playing;
                p.peak = p.peak.max(s.peak);
            }
            None => playing.push(Playing { pid: s.pid, active: s.playing, peak: s.peak }),
        }
    }
    let lib = crate::gamedetect::library();
    if !role.game() {
        let exes = role.app().map_or_else(|| home.iter().map(|h| crate::appaudio::exe_key(h)).collect(), |a| a.exes.clone());
        let own = |path: &str| exes.contains(&crate::appaudio::exe_key(path));
        return crate::audiotarget::pick_app(tops, table, &playing, &exe, &own, &|path| foreign_to_app(path, home.as_deref(), &lib));
    }
    for p in playing.iter_mut().filter(|p| p.pid != first && held.contains(&p.pid)) {
        p.active = true;
    }
    // A second copy of the game with a window of its own is a game of its own.
    let copy = |pid: u32| crate::audiotarget::up(pid, table).into_iter().any(|p| p != first && home.is_some() && exe(p) == home && procs.has_window(p));
    playing.retain(|p| crate::audiotarget::in_tree(p.pid, first, table) || !p.active || !copy(p.pid));
    crate::audiotarget::pick(first, table, &playing, &exe, &|path| foreign_to_game(path, home.as_deref(), &lib))
}

/// The trees of the game and the programs that have tracks of their own, as their own captures choose them.
fn taken(r: &RestTap, look: &Look) -> Vec<u32> {
    let game = r.game.load(Ordering::Relaxed);
    let mut out = Vec::new();
    if game != 0 {
        // The second time with the silent ones too: a helper of the game keeps its place through a pause.
        let all: Vec<u32> = look.sessions.iter().map(|s| s.pid).collect();
        out.extend([&[][..], &all].into_iter().flat_map(|held| choose(&Role::ClipGame, &[game], look, held).roots));
    }
    for exes in r.apps.lock().unwrap().iter() {
        let app = AppTap { name: String::new(), exes: exes.clone(), fader: Arc::new(crate::audio::Fader::new(0.0)) };
        let tops = crate::appaudio::tops(&look.procs.list, exes);
        out.extend(choose(&Role::ClipApp(app), &tops, look, &[]).roots);
    }
    out
}

/// More programs than this are never listened to at once; those that play come first.
const REST_MOST: usize = 24;

/// Also the programs that are silent now: one that is opened when it begins misses its first two seconds.
fn others(r: &RestTap, look: &Look) -> Pick {
    let output = crate::audio::recorded_output();
    let mut playing: Vec<Playing> = Vec::new();
    for s in look.sessions.iter().filter(|s| output.is_empty() || s.output.is_empty() || s.output == output) {
        match playing.iter_mut().find(|p| p.pid == s.pid) {
            Some(p) => p.active |= s.playing,
            None => playing.push(Playing { pid: s.pid, active: s.playing, peak: s.peak }),
        }
    }
    playing.sort_by_key(|p| (!p.active, p.pid));
    playing.truncate(REST_MOST);
    crate::audiotarget::rest(&taken(r, look), &look.procs.table, &playing)
}

/// A program with a track of its own is heard, but only on an output that is not recorded. A mixer program
/// (Sonar, Voicemeeter) then plays its sound once more on the one that is: it would be in two tracks.
#[cfg(windows)]
fn elsewhere(r: &RestTap, look: &Look) -> bool {
    let output = crate::audio::recorded_output();
    let taken = taken(r, look);
    let of = |root: u32| -> Vec<(&str, f32)> { look.sessions.iter().filter(|s| s.playing && crate::audiotarget::in_tree(s.pid, root, &look.procs.table)).map(|s| (s.output.as_str(), s.peak)).collect() };
    taken.iter().any(|t| crate::audiotarget::on_output(&of(*t), &output) == Some(false))
}

fn exe_file(pid: u32) -> String {
    crate::win::exe_of(pid).map(|e| e.rsplit(['\\', '/']).next().unwrap_or("").to_string()).unwrap_or_default()
}

fn target_text(target: u32) -> String {
    format!("process {target} ({})", exe_file(target))
}

fn targets_text(targets: &[u32]) -> String {
    targets.iter().map(|t| target_text(*t)).collect::<Vec<_>>().join(", ")
}

#[cfg(windows)]
fn parent_text(pid: u32) -> String {
    match crate::win::process_table().iter().find(|(p, _)| *p == pid) {
        Some(&(_, parent)) if parent != 0 => format!("started by {}", target_text(parent)),
        _ => "parent unknown".into(),
    }
}

/// Where a capture's sound goes: summed, at its volume, metered, into the ring by time.
struct Out<'a> {
    role: &'a Role,
    ring: &'a Mutex<AudioRing>,
    stop: &'a AtomicBool,
    shared: &'a Shared,
    id: u64,
    mixer: Option<Mixer>,
    sum: Vec<i32>,
    pcm: Vec<i16>,
    heard: bool,
    loud_at: Instant,
    open: bool,
    /// Its program runs and cannot be captured on its own: the time counts, as silence.
    owed: bool,
}

impl<'a> Out<'a> {
    fn new(role: &'a Role, ring: &'a Mutex<AudioRing>, stop: &'a AtomicBool, shared: &'a Shared, id: u64) -> Self {
        Out { role, ring, stop, shared, id, mixer: None, sum: Vec::new(), pcm: Vec::new(), heard: false, loud_at: Instant::now(), open: false, owed: false }
    }

    /// `got`: every open stream and what it gave since the last call. Empties them.
    fn write(&mut self, got: &mut [(u32, &mut Vec<i16>)]) {
        let now = now_secs();
        let mut end = now;
        self.sum.clear();
        self.pcm.clear();
        if got.len() > 1 || self.mixer.is_some() {
            let m = self.mixer.get_or_insert_with(|| Mixer::new(RATE, now));
            let ids: Vec<u32> = got.iter().map(|g| g.0).collect();
            m.only(&ids);
            for (id, buf) in got.iter_mut() {
                m.push(*id, buf, now);
                buf.clear();
            }
            end -= match ids[..] {
                [id] => m.finish(id, now, &mut self.sum),
                _ => m.take(now, &mut self.sum),
            };
            if ids.len() < 2 {
                self.mixer = None;
            }
            let sum = std::mem::take(&mut self.sum);
            self.fade(sum.iter().map(|v| *v as f32), sum.len());
            self.sum = sum;
        } else if let Some((_, buf)) = got.first_mut() {
            self.fade(buf.iter().map(|v| *v as f32), buf.len());
            buf.clear();
        }
        {
            let mut r = self.ring.lock().unwrap();
            if self.stop.load(Ordering::Relaxed) {
                return;
            }
            if self.pcm.is_empty() {
                r.pad_to(now);
            } else {
                r.push(&self.pcm, end);
                r.came(now - end + (self.pcm.len() / 2) as f64 / RATE as f64);
            }
        }
        let mut spans = self.shared.spans.lock().unwrap();
        if self.stop.load(Ordering::Relaxed) {
            return;
        }
        if got.is_empty() && !self.owed {
            self.open = false;
        } else if !self.open {
            self.open = true;
            spans.push((self.id, now, now));
        } else if let Some(s) = spans.iter_mut().rev().find(|s| s.0 == self.id) {
            s.2 = now;
        }
    }

    fn fade(&mut self, from: impl Iterator<Item = f32>, samples: usize) {
        if samples == 0 {
            return;
        }
        let g = match self.role {
            Role::ClipApp(a) => a.fader.gain(),
            Role::ClipGame => crate::audio::gain(crate::audio::Source::Game),
            Role::ClipRest(_) => crate::audio::gain(crate::audio::Source::Desktop),
            _ => 1.0,
        };
        let mut loud = 0u64;
        let mut peak = [0f32; 2];
        self.pcm.reserve(samples);
        for (i, v) in from.enumerate() {
            loud += (v.abs() > 32.0) as u64;
            let v = v * g;
            peak[i & 1] = peak[i & 1].max(v.abs());
            self.pcm.push(v.clamp(-32768.0, 32767.0) as i16);
        }
        let [l, r] = peak.map(|p| p / 32768.0);
        match self.role {
            Role::ClipApp(a) => a.fader.note_peak(l, r),
            Role::ClipGame => crate::audio::note_peak(crate::audio::Source::Game, l, r),
            _ => {}
        }
        if loud > 0 {
            self.heard = true;
            self.loud_at = Instant::now();
        }
        self.shared.loud.fetch_add(loud, Ordering::Relaxed);
        self.shared.delivered.fetch_add(samples as u64 / 2, Ordering::Relaxed);
    }
}

#[cfg(windows)]
struct Client {
    root: u32,
    since: Instant,
    /// Since when it gives nothing but silence.
    quiet: Option<Instant>,
    client: IAudioClient,
    cap: IAudioCaptureClient,
    buf: Vec<i16>,
}

#[cfg(windows)]
impl Drop for Client {
    fn drop(&mut self) {
        let _ = unsafe { self.client.Stop() };
    }
}

#[cfg(windows)]
impl Client {
    fn open(root: u32) -> Result<Client, String> {
        let fmt = WAVEFORMATEX { wFormatTag: 1, nChannels: 2, nSamplesPerSec: RATE, nAvgBytesPerSec: RATE * 4, nBlockAlign: 4, wBitsPerSample: 16, cbSize: 0 };
        let flags = AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
        let client = activate_mode(root, true)?;
        // A one-second buffer: polled every 10 ms, it never overflows.
        let cap: IAudioCaptureClient = unsafe { client.Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 10_000_000, 0, &fmt, None).and_then(|_| client.GetService::<IAudioCaptureClient>()).and_then(|c| client.Start().map(|_| c)) }.map_err(|e| format!("stream did not start ({e})"))?;
        Ok(Client { root, since: Instant::now(), quiet: None, client, cap, buf: Vec::new() })
    }

    fn read(&mut self) -> Result<(), String> {
        loop {
            if unsafe { self.cap.GetNextPacketSize() }.map_err(|e| format!("stream ended ({e})"))? == 0 {
                return Ok(());
            }
            let mut data: *mut u8 = std::ptr::null_mut();
            let (mut frames, mut flags) = (0u32, 0u32);
            unsafe { self.cap.GetBuffer(&mut data, &mut frames, &mut flags, None, None) }.map_err(|e| format!("read failed ({e})"))?;
            let samples = frames as usize * 2;
            if flags & BUFFERFLAGS_SILENT != 0 || data.is_null() {
                self.buf.resize(self.buf.len() + samples, 0);
            } else {
                self.buf.extend_from_slice(unsafe { std::slice::from_raw_parts(data as *const i16, samples) });
            }
            let _ = unsafe { self.cap.ReleaseBuffer(frames) };
        }
    }

    /// Silent for so long that its silence does not have to be mixed.
    fn rests(&mut self) -> bool {
        if self.buf.iter().any(|v| *v != 0) {
            self.quiet = None;
        } else if !self.buf.is_empty() {
            self.quiet.get_or_insert_with(Instant::now);
        }
        self.quiet.is_some_and(|q| q.elapsed() > RESTS_AFTER)
    }
}

/// The sound service or the output went away, which is not the program's refusal: RPC_S_SERVER_UNAVAILABLE,
/// RPC_S_CALL_FAILED and AUDCLNT_E_DEVICE_INVALIDATED, _SERVICE_NOT_RUNNING, _RESOURCES_INVALIDATED.
#[cfg(windows)]
fn passing(error: &str) -> bool {
    ["0x800706BA", "0x800706BE", "0x88890004", "0x88890010", "0x88890026"].iter().any(|code| error.contains(code))
}

/// The attempts to open one tree.
#[cfg(windows)]
struct Try {
    root: u32,
    fails: u32,
    passed: u32,
    at: Instant,
}

/// Processes that were asked three times and refused, with their start and Windows' error: no capture asks them again.
#[cfg(windows)]
static REFUSED: Mutex<Vec<(u32, u64, String)>> = Mutex::new(Vec::new());

#[cfg(windows)]
fn refused(root: u32) -> Option<String> {
    REFUSED.lock().unwrap().iter().find(|r| r.0 == root && r.1 == started(root)).map(|r| r.2.clone())
}

#[cfg(windows)]
struct Listener<'a> {
    role: &'a Role,
    say: &'a dyn Fn(&str),
    shared: &'a Shared,
    /// The program itself, whichever process plays its sound.
    top: u32,
    clients: Vec<Client>,
    tries: Vec<Try>,
    roots: Vec<u32>,
    mixed: Vec<String>,
    told: Vec<String>,
    told_why: Option<String>,
    refused: Vec<(u32, String)>,
    blocked: Option<String>,
    suspect: bool,
    probes: usize,
    /// What the last choice was made from.
    last: Option<(Vec<u32>, Vec<(u32, bool)>, Arc<Procs>)>,
    /// Something `report` says has changed.
    news: bool,
    /// Until when nothing but the program itself was in the captured trees.
    clean_at: f64,
    trouble: Trouble,
}

#[cfg(windows)]
impl Listener<'_> {
    fn program(&self) -> String {
        match self.role.rest() {
            Some(_) => self.refused.first().map_or_else(|| self.mixed.join(", "), |r| exe_file(r.0)),
            None => self.role.app().map(|a| a.name.clone()).unwrap_or_else(|| exe_file(self.top)),
        }
    }

    /// Looks at what plays: the trees to capture, where the program plays, and whether it is blocked.
    /// False when Windows gave no list.
    fn review(&mut self, tops: &[u32], out: &mut Out) -> bool {
        let Some(l) = look(tops) else { return false };
        let mut key: Vec<(u32, bool)> = l.sessions.iter().map(|s| (s.pid, s.playing)).collect();
        key.sort_unstable();
        key.dedup();
        // For all others it also depends on the output that is recorded.
        if self.role.rest().is_some() || !self.last.as_ref().is_some_and(|(t, k, p)| t == tops && *k == key && Arc::ptr_eq(p, &l.procs)) {
            let pick = choose(self.role, tops, &l, &self.roots);
            let moved = pick.roots != self.roots;
            self.follow(pick, tops, &l, out);
            self.last = (!moved).then(|| (tops.to_vec(), key, l.procs.clone()));
        }
        self.clean_at = l.at;

        let table = &l.procs.table;
        let open: Vec<u32> = self.clients.iter().map(|c| c.root).collect();
        let mine: Vec<&Session> = l.sessions.iter().filter(|s| s.playing && open.iter().any(|r| crate::audiotarget::in_tree(s.pid, *r, table))).collect();
        self.shared.heard(l.at, &mine, &open);
        let output = crate::audio::recorded_output();
        let here = if self.role.rest().is_some() { None } else { crate::audiotarget::on_output(&mine.iter().map(|s| (s.output.as_str(), s.peak)).collect::<Vec<_>>(), &output) };
        if self.shared.place.lock().unwrap().note(l.at, here) {
            (self.say)(&format!("plays on \"{output}\", the output recorded as Desktop: {}", here == Some(true)));
        }

        let silent = out.loud_at.elapsed();
        if silent < SILENT_FOR {
            self.suspect = false;
            self.probes = 0;
        } else if self.blocked.is_none() {
            let loudest = mine.iter().copied().max_by(|a, b| a.peak.total_cmp(&b.peak)).filter(|s| s.peak >= AUDIBLE_PEAK);
            if let Some(s) = loudest {
                // Twice in a row: the meter is read just before the sound arrives.
                if std::mem::replace(&mut self.suspect, true) {
                    let why = format!("blocked: it plays (session peak {:.0} dB) and no sound arrives", 20.0 * s.peak.log10());
                    (self.say)(&format!("{}: {why}; an anti-cheat, or the output is used in exclusive mode", target_text(s.pid)));
                    self.blocked = Some(why);
                    self.news = true;
                }
            } else {
                self.suspect = false;
                if PROBE_AFTER.get(self.probes).is_some_and(|at| silent >= *at) {
                    self.probes += 1;
                    if let Some(s) = mine.iter().find(|s| held_alone(&s.output)) {
                        let why = format!("exclusive: \"{}\" is used in exclusive mode", s.output);
                        (self.say)(&format!("{}: {why}; its sound cannot be captured", target_text(s.pid)));
                        self.blocked = Some(why);
                        self.news = true;
                    }
                }
            }
        }
        let heard = |pid: u32| l.sessions.iter().any(|s| s.playing && s.peak > 0.0001 && crate::audiotarget::in_tree(s.pid, pid, table));
        let gone = self.blocked.is_some() || !self.mixed.is_empty() || self.refused.iter().any(|r| heard(r.0));
        match self.role.rest() {
            Some(r) if gone || elsewhere(r, &l) => r.lost.note(l.at),
            None if gone => self.shared.lost.note(l.at),
            _ => {}
        }
        true
    }

    fn follow(&mut self, pick: Pick, tops: &[u32], l: &Look, out: &mut Out) {
        let table = &l.procs.table;
        let names = |pids: &[u32]| {
            let mut v: Vec<String> = pids.iter().map(|p| exe_file(*p)).collect();
            v.sort();
            v.dedup();
            v
        };
        let closed: Vec<u32> = self.clients.iter().map(|c| c.root).filter(|r| !pick.roots.contains(r)).collect();
        if !closed.is_empty() {
            self.clients.retain(|c| pick.roots.contains(&c.root));
            let playing: Vec<Playing> = l.sessions.iter().map(|s| Playing { pid: s.pid, active: s.playing, peak: s.peak }).collect();
            if self.role.rest().is_none() && crate::audiotarget::leaked(&closed, &pick.roots, table, &playing) {
                out.mixer = None;
                out.ring.lock().unwrap().silence_since(self.clean_at);
                (self.say)("another program began to play inside it; the last moments are silenced");
            }
        }
        if pick.roots != self.roots {
            if self.role.rest().is_some() {
                // No names: logs are sent with bug reports, and these are programs nobody chose.
                (self.say)(&format!("listening to {} other programs", pick.roots.len()));
            } else if !pick.roots.is_empty() && pick.roots != tops {
                (self.say)(&format!("its sound is played by {}; listening there", targets_text(&pick.roots)));
            }
            self.tries.retain(|t| pick.roots.contains(&t.root));
            self.refused.retain(|t| pick.roots.contains(&t.0));
            self.roots = pick.roots;
            self.blocked = None;
        }
        let mixed = names(&pick.mixed_in);
        if !mixed.is_empty() && mixed.iter().any(|m| !self.told.contains(m)) {
            (self.say)(&if self.role.rest().is_some() {
                format!("{} plays itself and started a program with a track of its own: it cannot be heard without that one", mixed.join(", "))
            } else {
                format!("{} plays inside {} and cannot be left out; silent while it plays", mixed.join(", "), targets_text(tops))
            });
            self.told.extend(mixed.iter().cloned());
        }
        self.mixed = mixed;
        self.news = true;
    }

    /// Opens what is not open yet and is due.
    fn open(&mut self) {
        let mut opened = false;
        for root in self.roots.clone() {
            if self.clients.iter().any(|c| c.root == root) || self.refused.iter().any(|r| r.0 == root) {
                continue;
            }
            let at = match self.tries.iter().position(|t| t.root == root) {
                Some(i) => i,
                None => {
                    if let Some(why) = refused(root) {
                        self.refused.push((root, why));
                        self.news = true;
                        continue;
                    }
                    self.tries.push(Try { root, fails: 0, passed: 0, at: Instant::now() });
                    self.tries.len() - 1
                }
            };
            if Instant::now() < self.tries[at].at {
                continue;
            }
            match Client::open(root) {
                Ok(c) => {
                    let fails = self.tries[at].fails;
                    if self.role.rest().is_none() || fails > 0 {
                        (self.say)(&format!("capturing {}, {}{}", target_text(root), parent_text(root), if fails > 0 { format!(" after {fails} failed attempts") } else { String::new() }));
                    }
                    self.clients.push(c);
                    opened = true;
                    self.news = true;
                }
                Err(e) => self.failed(root, &e),
            }
        }
        if opened {
            let mut lag = self.shared.lag.lock().unwrap();
            *lag = Lag { secs: if lag.secs > 0.0 { lag.secs } else { crate::lag::usual() }, known: false };
        }
    }

    fn failed(&mut self, root: u32, what: &str) {
        self.news = true;
        let Some(t) = self.tries.iter_mut().find(|t| t.root == root) else { return };
        t.at = Instant::now() + GAME_RETRY;
        if passing(what) {
            t.passed += 1;
            if t.passed > PASSING_FAST {
                t.at = Instant::now() + PASSING_SLOW;
            }
            if t.passed == 1 {
                (self.say)(&format!("{}: {what}; waiting for Windows' sound service", target_text(root)));
            }
            return;
        }
        t.fails += 1;
        (self.say)(&format!("{}: {what} (attempt {} of {GAME_ATTEMPTS})", target_text(root), t.fails));
        if t.fails < GAME_ATTEMPTS {
            return;
        }
        (self.say)(&format!("{} cannot be captured (an anti-cheat or Windows refuses it) and is not tried again", target_text(root)));
        let mut all = REFUSED.lock().unwrap();
        if all.len() >= 64 {
            all.remove(0);
        }
        let why = format!("refused: {what}");
        all.push((root, started(root), why.clone()));
        self.refused.push((root, why));
    }

    fn read(&mut self, out: &mut Out) {
        let mut ended: Vec<(u32, String, bool)> = Vec::new();
        for c in &mut self.clients {
            if let Err(e) = c.read() {
                ended.push((c.root, e, c.since.elapsed() >= STEADY));
            }
        }
        if self.clients.len() > 1 {
            for c in &mut self.clients {
                if c.rests() {
                    c.buf.clear();
                    if let Some(m) = &mut out.mixer {
                        m.pause(c.root);
                    }
                }
            }
        }
        let mut got: Vec<(u32, &mut Vec<i16>)> = self.clients.iter_mut().map(|c| (c.root, &mut c.buf)).collect();
        out.write(&mut got);
        for (root, e, steady) in ended {
            self.clients.retain(|c| c.root != root);
            if steady {
                if let Some(t) = self.tries.iter_mut().find(|t| t.root == root) {
                    (t.fails, t.passed, t.at) = (0, 0, Instant::now() + REOPEN);
                }
                self.news = true;
                (self.say)(&format!("{}: {e}, restarting", target_text(root)));
            } else {
                self.failed(root, &e);
            }
        }
    }

    fn report(&mut self, out: &mut Out) {
        if self.blocked.is_some() && out.loud_at.elapsed() < SILENT_FOR {
            self.blocked = None;
            self.news = true;
        }
        if !std::mem::take(&mut self.news) {
            return;
        }
        let none = self.clients.is_empty();
        let why = match self.refused.first() {
            Some(r) => Some(r.1.clone()),
            None if !self.mixed.is_empty() => Some(format!("mixed: {}", self.mixed.join(", "))),
            None => self.blocked.clone(),
        };
        let rest = self.role.rest().is_some();
        // No other program plays: that is known, and it is silence.
        out.owed = rest || (none && why.is_some());
        let trying = none && self.tries.iter().any(|t| t.fails + t.passed > 0);
        let names = self.clients.iter().map(|c| format!("{} {}", exe_file(c.root), c.root)).collect::<Vec<_>>().join(", ");
        let status = match () {
            _ if none && (why.is_some() || trying) => "failed",
            _ if self.blocked.is_some() => "blocked",
            _ => "capturing",
        };
        self.shared.say(out.stop, status, names, self.blocked.is_some() || (none && !self.refused.is_empty()));
        let program = self.program();
        if let Some(why) = why.as_ref().filter(|w| self.told_why.as_ref() != Some(*w)) {
            let what = match self.role {
                Role::ClipApp(a) => a.name.as_str(),
                Role::SceneApp => program.as_str(),
                Role::ClipRest(_) | Role::SceneRest(_) => "Other",
                _ => "Game",
            };
            (self.say)(&format!("{what} audio couldn't be separated: {program}: {why}"));
            self.told_why = Some(why.clone());
        }
        self.trouble.set(why.map(|w| (program, w)));
    }
}

#[cfg(windows)]
fn capture_as(role: Role, pid: u32, ring: &Mutex<AudioRing>, stop: &AtomicBool, shared: &Shared, id: u64, note: &dyn Fn(&str)) -> Result<(), String> {
    struct Com;
    impl Drop for Com {
        fn drop(&mut self) {
            unsafe { CoUninitialize() };
        }
    }
    let _com = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok().then_some(Com);
    let _urgent = crate::audio::BeforeGames::new();
    let mut out = Out::new(&role, ring, stop, shared, id);
    let mut on = Listener {
        role: &role,
        say: note,
        shared,
        top: pid,
        clients: Vec::new(),
        tries: Vec::new(),
        roots: Vec::new(),
        mixed: Vec::new(),
        told: Vec::new(),
        told_why: None,
        refused: Vec::new(),
        blocked: None,
        suspect: false,
        probes: 0,
        last: None,
        news: true,
        clean_at: now_secs(),
        trouble: Trouble::new(),
    };
    let mut tops = vec![(pid, started(pid))];
    if let Some(a) = role.app() {
        tops = tops_of(a, &crate::win::process_names());
    }
    if role.rest().is_some() {
        tops.clear();
    }
    let mut due = 0.0;
    let mut alive_at = Instant::now();
    let mut first_sound = matches!(role, Role::ClipGame).then(|| Instant::now() + FIRST_SOUND_WINDOW);
    while !stop.load(Ordering::Relaxed) {
        if alive_at.elapsed() >= Duration::from_secs(1) {
            alive_at = Instant::now();
            tops.retain(|(p, born)| same_process(*p, *born));
            if tops.is_empty() {
                if let Some(a) = role.app() {
                    tops = tops_of(a, &crate::win::process_names());
                }
            }
        }
        if tops.is_empty() && role.rest().is_none() {
            note(&format!("process {pid} ended"));
            return Ok(());
        }
        let now = now_secs();
        let changed = role.rest().is_some_and(|r| r.changed.swap(false, Ordering::Relaxed));
        if now >= due || changed {
            due = next_look(now);
            if let Some((a, l)) = role.app().zip(look(&[])) {
                for t in tops_of(a, &l.procs.list) {
                    if !tops.iter().any(|x| x.0 == t.0) && same_process(t.0, t.1) {
                        tops.push(t);
                    }
                }
            }
            if !on.review(&tops.iter().map(|t| t.0).collect::<Vec<_>>(), &mut out) && on.clients.is_empty() && on.roots.is_empty() && !tops.is_empty() {
                on.roots = vec![tops[0].0];
            }
        }
        on.open();
        if stop.load(Ordering::Relaxed) {
            break;
        }
        thread::sleep(Duration::from_millis(if on.clients.is_empty() { 50 } else { 10 }));
        on.read(&mut out);
        on.report(&mut out);
        if first_sound.is_some_and(|at| Instant::now() >= at) {
            first_sound = None;
            note(&format!("{} in its first {} s", if out.heard { "sound arrived" } else { "no sound" }, FIRST_SOUND_WINDOW.as_secs()));
        }
    }
    Ok(())
}

#[cfg(windows)]
fn tops_of(app: &AppTap, list: &[(u32, u32, String)]) -> Vec<(u32, u64)> {
    crate::appaudio::tops(list, &app.exes).into_iter().map(|p| (p, started(p))).collect()
}

#[cfg(not(windows))]
fn capture_as(role: Role, pid: u32, ring: &Mutex<AudioRing>, stop: &AtomicBool, shared: &Shared, id: u64, note: &dyn Fn(&str)) -> Result<(), String> {
    use std::collections::VecDeque;
    struct Reader {
        index: u32,
        child: std::process::Child,
        buf: Arc<Mutex<VecDeque<i16>>>,
        done: Arc<AtomicBool>,
        got: Vec<i16>,
    }
    impl Drop for Reader {
        fn drop(&mut self) {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
    let mut out = Out::new(&role, ring, stop, shared, id);
    let mut readers: Vec<Reader> = Vec::new();
    let mut roots = vec![pid];
    let mut logged = false;
    shared.say(stop, "capturing", format!("{} {pid}", exe_file(pid)), false);
    let mut next_look = Instant::now();
    let mut news = crate::pulse::stream_news();
    let mut next_list = Instant::now();
    while !stop.load(Ordering::Relaxed) {
        thread::sleep(Duration::from_millis(10));
        if Instant::now() >= next_look {
            next_look = Instant::now() + Duration::from_secs(1);
            if !crate::win::process_alive(pid) {
                note(&format!("process {pid} ended"));
                return Ok(());
            }
            let now_news = crate::pulse::stream_news();
            let due = now_news.is_none() || now_news != news || Instant::now() >= next_list || readers.is_empty() || readers.iter().any(|r| r.done.load(Ordering::Relaxed));
            news = now_news;
            if due {
                next_list = Instant::now() + Duration::from_secs(5);
                let playing = crate::pulse::playback_streams();
                let sessions = playing.iter().map(|(_, pid)| Session { pid: *pid, playing: true, peak: 1.0, output: String::new() }).collect();
                let l = Look { at: now_secs(), sessions, procs: Arc::new(Procs::read(&[pid])) };
                let pick = choose(&role, &[pid], &l, &roots);
                if pick.roots != roots && !pick.roots.is_empty() {
                    note(&format!("its sound is played by {}; listening there", targets_text(&pick.roots)));
                }
                roots = pick.roots;
                // One playback stream is one program's: what else plays in the tree is not in it.
                let ours = |p: u32| if roots.is_empty() { p == pid } else { roots.iter().any(|r| crate::audiotarget::in_tree(p, *r, &l.procs.table)) };
                shared.heard(l.at, &l.sessions.iter().filter(|s| ours(s.pid)).collect::<Vec<_>>(), &roots);
                let streams: Vec<u32> = playing.iter().filter(|(_, p)| ours(*p)).map(|(i, _)| *i).collect();
                readers.retain(|r| streams.contains(&r.index) && !r.done.load(Ordering::Relaxed));
                for index in streams {
                    if readers.iter().any(|r| r.index == index) {
                        continue;
                    }
                    let Ok(mut child) = crate::pulse::record(&[&format!("--monitor-stream={index}")]) else { continue };
                    let Some(mut from) = child.stdout.take() else { continue };
                    let buf = Arc::new(Mutex::new(VecDeque::new()));
                    let done = Arc::new(AtomicBool::new(false));
                    let (b, d) = (buf.clone(), done.clone());
                    let _ = thread::Builder::new().name("game-audio-read".into()).spawn(move || {
                        let mut bytes = vec![0u8; (RATE as usize / 100) * 4];
                        while let Some(n) = crate::pulse::read_frames(&mut from, &mut bytes) {
                            let mut q = b.lock().unwrap();
                            q.extend(bytes[..n].chunks_exact(2).map(|x| i16::from_le_bytes([x[0], x[1]])));
                            let over = q.len().saturating_sub(RATE as usize * 4);
                            q.drain(..over);
                        }
                        d.store(true, Ordering::Relaxed);
                    });
                    if !logged {
                        note(&format!("capturing {} (playback stream {index})", targets_text(&roots)));
                        logged = true;
                    }
                    readers.push(Reader { index, child, buf, done, got: Vec::new() });
                }
            }
        }
        for r in &mut readers {
            let mut q = r.buf.lock().unwrap();
            let n = q.len() & !1;
            r.got.extend(q.drain(..n));
        }
        out.write(&mut readers.iter_mut().map(|r| (r.index, &mut r.got)).collect::<Vec<_>>());
    }
    Ok(())
}

#[cfg(not(windows))]
fn test_live(r: &mut Report) {
    r.line("INFO live capture: not part of the Linux self-test");
}

struct Report {
    path: PathBuf,
    passed: u32,
    failed: u32,
}

impl Report {
    fn line(&self, s: &str) {
        use std::io::Write;
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&self.path) {
            let _ = writeln!(f, "{s}");
        }
    }
    fn check(&mut self, name: &str, ok: bool, detail: &str) {
        if ok {
            self.passed += 1;
        } else {
            self.failed += 1;
        }
        self.line(&format!("{} {name}{}", if ok { "PASS" } else { "FAIL" }, if detail.is_empty() { String::new() } else { format!(" ({detail})") }));
    }
}

pub fn self_test(report_path: &str) {
    let mut r = Report { path: PathBuf::from(report_path), passed: 0, failed: 0 };
    let _ = std::fs::remove_file(&r.path);
    if std::env::var_os("GLINT_DATA_DIR").is_none() {
        r.check("refused", false, "set GLINT_DATA_DIR so the real library and settings are never touched");
        return;
    }
    test_ring(&mut r);
    crate::audiotarget::self_test(&mut |name, ok, detail| r.check(name, ok, &detail));
    mixer::self_test(&mut |name, ok, detail| r.check(name, ok, &detail));
    test_captured(&mut r);
    test_clips(&mut r);
    crate::appaudio::self_test(&mut |name, ok, detail| r.check(&format!("apps: {name}"), ok, &detail));
    test_app_clips(&mut r);
    test_live(&mut r);
    let (p, f) = (r.passed, r.failed);
    r.line(&format!("DONE passed={p} failed={f}"));
}

fn test_app_clips(r: &mut Report) {
    use crate::appaudio::AppPcm;
    use crate::clip;
    use crate::recorder::Snapshot;
    use std::path::Path;
    let dir = util::data_dir().join("gameaudio-test").join("apps");
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::create_dir_all(&dir);
    let Some(ffmpeg) = util::find_exe("", "ffmpeg") else {
        r.check("apps: ffmpeg found", false, "");
        return;
    };
    let ts = dir.join("video.ts");
    let made = util::hidden_cmd(&ffmpeg)
        .args(["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=4", "-c:v", "libx264", "-preset", "ultrafast", "-g", "30", "-pix_fmt", "yuv420p", "-f", "mpegts"])
        .arg(&ts)
        .stdin(std::process::Stdio::null())
        .output()
        .is_ok_and(|o| o.status.success());
    let header = std::fs::read(&ts).unwrap_or_default();
    if !made || header.is_empty() {
        r.check("apps: test video made", false, "");
        return;
    }
    let s = crate::settings::Settings { clips_dir: dir.to_string_lossy().into_owned(), game_folders: false, mic_denoise: false, ..Default::default() };
    let pcm = |v: Vec<i16>| crate::audio::Pcm { rate: RATE, data: v };
    let add = |a: &[i16], b: &[i16]| -> Vec<i16> { a.iter().zip(b.iter().chain(std::iter::repeat(&0))).map(|(x, y)| x.saturating_add(*y)).collect() };
    let (d, m, g, dc, sp) = (tone(1000.0, 4.0, 0.2), tone(3000.0, 4.0, 0.2), tone(500.0, 4.0, 0.2), tone(700.0, 4.0, 0.2), tone(1500.0, 4.0, 0.2));
    let tap = AppTap { name: "Discord".into(), exes: vec!["discord".into()], fader: Arc::new(crate::audio::Fader::new(0.0)) };
    let ga = GameAudio::new_app(tap);
    ga.sync(None, RingCfg { max_secs: 1e9, window: None, dir: dir.clone() });
    ga.feed(&dc, 100.0);
    let planned = ga.plan(&[(100.0, 104.0)]).map(Plan::read);
    r.check("apps: a program source's ring gives the clip its sound", planned.as_ref().is_some_and(|p| p.data.len() >= dc.len() - 4), &format!("{:?}", planned.as_ref().map(|p| p.data.len())));
    let fader = crate::audio::Fader::new(-6.0206);
    fader.note_peak(0.5, 0.25);
    let lv = fader.level();
    r.check("apps: a source's fader and meter are its own", (fader.gain() - 0.5).abs() < 0.001 && (lv.left + 6.02).abs() < 0.05 && (crate::audio::gain(crate::audio::Source::Game) - 1.0).abs() < 0.001 && fader.level().left <= -119.0, &format!("{} {:?}", fader.gain(), lv));
    let elsewhere = std::cell::Cell::new(false);
    let write = |game_mode: bool, desk: Option<Vec<i16>>, mic: bool, game: bool, apps: Vec<(&str, Vec<i16>)>, name: &str| {
        let cap = clip::Capture {
            snap: Snapshot { header: header.clone(), gops: Vec::new(), segments: vec![(100.0, 104.0)], duration: 4.0, lead: 0.0, moves: Vec::new() },
            desk: desk.map(pcm),
            mic: mic.then(|| pcm(m.clone())),
            game: game.then(|| pcm(g.clone())),
            game_other_output: false,
            game_who: Vec::new(),
            apps: apps.into_iter().map(|(n, v)| AppPcm { id: n.into(), other_output: elsewhere.get(), who: Vec::new(), name: n.into(), pcm: pcm(v) }).collect(),
            rest: None,
            width: 320,
            height: 180,
            fps: 30,
        };
        if game_mode { clip::write_game(&s, cap, name) } else { clip::write(&s, cap, name) }
    };
    let desk = add(&add(&d, &g), &dc);
    match write(false, Some(desk), true, true, vec![("Discord", dc.clone())], "apps in desktop") {
        Ok(c) => {
            let got = titles(&ffmpeg, Path::new(&c.path));
            let (mix, deskl) = (band(&ffmpeg, Path::new(&c.path), 0, 700), band(&ffmpeg, Path::new(&c.path), 1, 700));
            r.check("apps: Discord on the recorded output: Mix, Desktop, Microphone, Game, Discord; not twice in Mix; listed for the editor", got == ["Mix", "Desktop", "Microphone", "Game", "Discord"] && c.audio_tracks == 5 && (mix - deskl).abs() < 2.0 && c.in_desktop == ["Discord"], &format!("{got:?}, Mix {mix:.1}, Desktop {deskl:.1} dB, in_desktop {:?}", c.in_desktop));
        }
        Err(e) => r.check("apps: clip with Discord in the desktop sound written", false, &e),
    }
    match write(false, Some(add(&d, &tone(700.0, 4.0, 0.02))), false, false, vec![("Discord", tone(700.0, 4.0, 0.02))], "apps quiet") {
        Ok(c) => {
            let (mix, deskl) = (band(&ffmpeg, Path::new(&c.path), 0, 700), band(&ffmpeg, Path::new(&c.path), 1, 700));
            r.check("apps: a quiet Discord on the recorded output is not twice in Mix either", (mix - deskl).abs() < 2.0 && c.in_desktop == ["Discord"], &format!("Mix {mix:.1}, Desktop {deskl:.1} dB, {:?}", c.in_desktop));
        }
        Err(e) => r.check("apps: clip with a quiet Discord written", false, &e),
    }
    match write(false, Some(d.clone()), false, false, vec![("Discord", dc.clone())], "apps unknown") {
        Ok(c) => {
            let mix = band(&ffmpeg, Path::new(&c.path), 0, 700);
            r.check("apps: a Discord that Desktop does not seem to hold is never added on a guess", titles(&ffmpeg, Path::new(&c.path)) == ["Desktop", "Discord"] && mix < -40.0, &format!("{:?}, 700 Hz {mix:.1} dB", titles(&ffmpeg, Path::new(&c.path))));
        }
        Err(e) => r.check("apps: clip with a Discord of unknown output written", false, &e),
    }
    elsewhere.set(true);
    match write(false, Some(d.clone()), false, false, vec![("Discord", dc.clone())], "apps apart") {
        Ok(c) => {
            let got = titles(&ffmpeg, Path::new(&c.path));
            let mix = band(&ffmpeg, Path::new(&c.path), 0, 700);
            r.check("apps: Discord on another output: Mix, Desktop, Discord and Mix holds Discord", got == ["Mix", "Desktop", "Discord"] && mix > -40.0 && c.in_desktop.is_empty(), &format!("{got:?}, Mix 700 Hz {mix:.1} dB"));
        }
        Err(e) => r.check("apps: clip with Discord apart written", false, &e),
    }
    elsewhere.set(false);
    match write(false, None, true, false, vec![("Discord", dc.clone()), ("Spotify", sp.clone())], "apps no desktop") {
        Ok(c) => {
            let got = titles(&ffmpeg, Path::new(&c.path));
            let (a, b) = (band(&ffmpeg, Path::new(&c.path), 0, 700), band(&ffmpeg, Path::new(&c.path), 0, 1500));
            r.check("apps: no desktop sound: Mix, Microphone, Discord, Spotify; Mix holds both programs", got == ["Mix", "Microphone", "Discord", "Spotify"] && a > -40.0 && b > -40.0, &format!("{got:?}, {a:.1} / {b:.1} dB"));
        }
        Err(e) => r.check("apps: clip without desktop written", false, &e),
    }
    match write(true, None, true, true, vec![("Discord", dc.clone())], "apps game mode") {
        Ok(c) => {
            let got = titles(&ffmpeg, Path::new(&c.path));
            let a = band(&ffmpeg, Path::new(&c.path), 0, 700);
            r.check("apps: GAME mode: Mix, Microphone, Game, Discord and Mix holds Discord", got == ["Mix", "Microphone", "Game", "Discord"] && a > -40.0, &format!("{got:?}, {a:.1} dB"));
        }
        Err(e) => r.check("apps: game mode clip written", false, &e),
    }
    match write(false, None, false, false, vec![("Voice", dc.clone()), ("Voice", sp.clone())], "apps names") {
        Ok(c) => {
            let got = titles(&ffmpeg, Path::new(&c.path));
            r.check("apps: titles never read as a role and never twice", got == ["Mix", "Voice (2)", "Voice (3)"], &format!("{got:?}"));
        }
        Err(e) => r.check("apps: clip with clashing names written", false, &e),
    }
    let _ = std::fs::remove_dir_all(&dir);
}

fn tone(freq: f64, secs: f64, amp: f64) -> Vec<i16> {
    let n = (secs * RATE as f64) as usize;
    let mut v = Vec::with_capacity(n * 2);
    for i in 0..n {
        let s = ((i as f64 / RATE as f64) * freq * std::f64::consts::TAU).sin() * amp * 32767.0;
        v.push(s as i16);
        v.push(s as i16);
    }
    v
}

fn test_ring(r: &mut Report) {
    let mut ring = AudioRing::new();
    ring.configure(RATE, 60.0);
    let t = tone(500.0, 0.5, 0.3);
    for (k, p) in t.chunks(960).enumerate() {
        ring.push(p, 10.0 + (k + 1) as f64 * 0.01);
    }
    let before = ring.bytes().0 / 4;
    ring.pad_to(10.05 + 0.5);
    let same = ring.bytes().0 / 4 == before;
    ring.pad_to(13.0);
    let frames = ring.bytes().0 / 4;
    r.check("silence: the ring advances with the clock", (143_000..=145_000).contains(&frames), &format!("{frames} frames for 3.0 s"));
    r.check("silence: a short pause adds nothing", same, &format!("{before} frames"));
    let got = ring.slices(&[(10.0, 13.0)]).map(|p| p.data).unwrap_or_default();
    let loud_head = got[..48_000].iter().filter(|v| v.unsigned_abs() > 1000).count();
    let tail_silent = got[60_000..].iter().all(|v| *v == 0);
    r.check("silence: sound stays at its time, the rest is silent", got.len() == 288_000 && loud_head > 10_000 && tail_silent, &format!("{} samples, {loud_head} loud in the first 0.5 s", got.len()));
    let mut fresh = AudioRing::new();
    fresh.configure(RATE, 60.0);
    fresh.pad_to(5.0);
    fresh.pad_to(6.0);
    let n = fresh.bytes().0 / 4;
    r.check("silence: a ring with no packet at all still keeps time", (47_000..=49_000).contains(&n), &format!("{n} frames for 1.0 s"));

    let dir = util::data_dir().join("gameaudio-test").join("ring");
    let _ = std::fs::create_dir_all(&dir);
    let ga = GameAudio::new();
    ga.sync(None, RingCfg { max_secs: 1e9, window: Some(0.0), dir: dir.clone() });
    r.check("no game: status waiting, nothing running", ga.status() == "waiting" && ga.running_pid().is_none(), &ga.status());
    r.check("empty game ring gives no track", ga.plan(&[(100.0, 104.0)]).is_none(), "");
    ga.feed(&tone(500.0, 2.0, 0.3), 101.0);
    let p = ga.plan(&[(100.0, 104.0)]).map(Plan::read);
    let ok = p.as_ref().is_some_and(|p| {
        let d = &p.data;
        d.len() == 4 * 96_000 && d[..96_000].iter().all(|v| *v == 0) && d[96_000..288_000].iter().filter(|v| v.unsigned_abs() > 1000).count() > 100_000 && d[290_000..].iter().all(|v| *v == 0)
    });
    r.check("game ring: a clip over the game gets it, silence where there was none", ok, &format!("{:?} samples", p.as_ref().map(|p| p.data.len())));
    r.check("game ring: a clip outside the game's time gets no track", ga.plan(&[(200.0, 204.0)]).is_none(), "");
    let first = p.map(|p| p.data).unwrap_or_default();
    ga.feed(&tone(700.0, 12.0, 0.3), 110.0);
    let again = ga.plan(&[(100.0, 104.0)]).map(Plan::read).map(|p| p.data).unwrap_or_default();
    r.check("game ring: older audio goes to the buffer folder and reads back the same", ga.bytes().1 > 0 && !first.is_empty() && again == first, &format!("{:?}", ga.bytes()));
    ga.off();
    r.check("off: the ring and its time are dropped", ga.plan(&[(100.0, 104.0)]).is_none() && ga.bytes() == (0, 0) && ga.status() == "off", "");
}

/// What a capture keeps beside the sound: who was heard, where, and sound taken back.
fn test_captured(r: &mut Report) {
    let dir = util::data_dir().join("gameaudio-test").join("captured");
    let _ = std::fs::create_dir_all(&dir);
    for window in [None, Some(0.0)] {
        let mut ring = AudioRing::new();
        ring.configure(RATE, 60.0);
        ring.set_spill(window, dir.clone(), "g");
        for k in 0..2500 {
            ring.push(&[1000; 960], 100.0 + (k + 1) as f64 * 0.01);
        }
        ring.silence_since(108.0);
        ring.push(&[500; 960], 125.01);
        let got = ring.slices(&[(100.0, 125.01)]).map(|p| p.data).unwrap_or_default();
        let part = |a: f64, b: f64, v: i16| got[(a * 96_000.0) as usize + 960..(b * 96_000.0) as usize - 960].iter().all(|x| *x == v);
        r.check(&format!("taken back: only what came after that moment is silent{}", if window.is_some() { ", also on disk" } else { "" }), got.len() == 2_400_960 && part(0.0, 8.0, 1000) && part(8.0, 25.0, 0) && got[got.len() - 100..].iter().all(|x| *x == 500), &format!("{} samples, {:?}", got.len(), ring.bytes()));
    }

    let mut ring = AudioRing::new();
    ring.configure(RATE, 20.0);
    let mut mix = Mixer::new(RATE, 50.0);
    let (mut sum, mut n) = (Vec::new(), 0u64);
    let (a, b) = (tone(500.0, 1.0, 0.2), tone(800.0, 1.0, 0.2));
    let (mut now, mut quiet, mut looked) = (50.0, 0usize, 0usize);
    // 600 s on a sound card that runs 50 in a million too fast.
    while n < 60_000 {
        now += 0.01 * (1.0 - 50.0 / 1e6);
        let at = (n % 100) as usize * 960;
        mix.push(1, &a[at..at + 960], now);
        mix.push(2, &b[at..at + 960], now + 0.004);
        sum.clear();
        let lag = mix.take(now + 0.004, &mut sum);
        let pcm: Vec<i16> = sum.iter().map(|v| (*v).clamp(-32768, 32767) as i16).collect();
        if !pcm.is_empty() {
            ring.push(&pcm, now + 0.004 - lag);
        }
        n += 1;
        if n % 1000 == 0 {
            let got = ring.slices(&[(now - 9.9, now - 0.1)]).map(|p| p.data).unwrap_or_default();
            quiet += got.chunks(960).filter(|c| c.iter().all(|v| v.unsigned_abs() < 200)).count();
            looked += got.len() / 960;
        }
    }
    let end = ring.slices(&[(now - 0.03, now)]).map(|p| p.data).unwrap_or_default();
    r.check("mix: two programs in the ring for 10 minutes: no gap, and its end is now", quiet == 0 && looked > 58_000 && end[..960].iter().any(|v| v.unsigned_abs() > 1000), &format!("{quiet} silent pieces of 10 ms in {looked}"));

    let ga = GameAudio::new();
    ga.sync(None, RingCfg { max_secs: 1e9, window: None, dir: dir.clone() });
    let me = std::process::id();
    let session = |peak: f32| Session { pid: me, playing: true, peak, output: "TV".into() };
    ga.shared.heard(102.0, &[&session(0.0)], &[7]);
    let listened = ga.who(&[(100.0, 104.0)]);
    ga.shared.heard(104.0, &[&session(0.5)], &[7]);
    let heard = ga.who(&[(100.0, 104.0)]);
    r.check("who: the program that was heard, else the one listened to, and nobody outside that time", listened == [(String::new(), 7)] && heard.len() == 1 && heard[0].1 == me && !heard[0].0.is_empty() && ga.who(&[(10.0, 90.0)]).is_empty() && ga.who(&[(200.0, 210.0)]).is_empty(), &format!("{listened:?} {heard:?}"));
    ga.shared.place.lock().unwrap().note(103.0, Some(false));
    r.check("another output: said by a look in that time only", ga.on_other_output(&[(100.0, 104.0)]) && !ga.on_other_output(&[(200.0, 204.0)]) && ga.on_desk(&[(100.0, 104.0)]).is_empty(), "");
    ga.feed(&tone(500.0, 1.0, 0.3), 101.0);
    r.check("was in: only in the time it was captured", ga.was_in(&[(100.0, 104.0)]) && !ga.was_in(&[(103.0, 104.0)]), "");
    ga.off();
    r.check("off: nobody was heard and nothing is known of an output", ga.who(&[(100.0, 104.0)]).is_empty() && !ga.on_other_output(&[(100.0, 104.0)]) && !ga.was_in(&[(100.0, 104.0)]), "");

    let lib = crate::gamedetect::Library::default();
    let solo = Some(r"D:\Games\Solo\Solo.exe");
    let game = |path: &str| foreign_to_game(path, solo, &lib);
    r.check(
        "foreign to a game: chats, browsers, players and launchers, not a WebView2 or a program of no known kind",
        [r"C:\D\Discord.exe", r"C:\D\legcord.exe", r"C:\C\chrome.exe", r"C:\S\Spotify.exe", r"C:\S\steam.exe", r"C:\X\XLauncher.exe"].iter().all(|p| game(p)) && ![r"C:\E\msedgewebview2.exe", r"C:\T\fmod.exe"].iter().any(|p| game(p)),
        "",
    );
    let steam = Some(r"C:\Steam\steam.exe");
    let discord = Some(r"C:\D\app\Discord.exe");
    r.check(
        "foreign to an app: a launcher's games, a chat's browser",
        foreign_to_app(r"D:\Lib\G\G.exe", steam, &lib) && !foreign_to_app(r"C:\Steam\bin\cef\x\steamwebhelper.exe", steam, &lib) && foreign_to_app(r"C:\C\chrome.exe", discord, &lib) && !foreign_to_app(r"C:\D\app\krisp.exe", discord, &lib) && !foreign_to_app(r"C:\E\msedgewebview2.exe", discord, &lib),
        "",
    );
}

use crate::clip::audio_titles as titles;

fn band(ffmpeg: &std::path::Path, file: &std::path::Path, stream: u32, freq: u32) -> f64 {
    let out = util::hidden_cmd(ffmpeg)
        .args(["-hide_banner", "-nostdin", "-i"])
        .arg(file)
        .args(["-map", &format!("0:a:{stream}"), "-af", &format!("bandpass=f={freq}:width_type=q:w=8,bandpass=f={freq}:width_type=q:w=8,volumedetect"), "-f", "null", "-"])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .output();
    let Ok(out) = out else { return -999.0 };
    String::from_utf8_lossy(&out.stderr)
        .lines()
        .find_map(|l| l.split("mean_volume:").nth(1).and_then(|v| v.trim().trim_end_matches("dB").trim().parse().ok()))
        .unwrap_or(-999.0)
}

fn test_clips(r: &mut Report) {
    use crate::clip;
    use crate::editor::{self, AudioEdit, ExportOpts};
    use crate::library;
    use crate::recorder::Snapshot;
    use std::path::Path;
    let dir = util::data_dir().join("gameaudio-test").join("clips");
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::create_dir_all(&dir);
    let Some(ffmpeg) = util::find_exe("", "ffmpeg") else {
        r.check("ffmpeg found", false, "");
        return;
    };
    let ts = dir.join("video.ts");
    let made = util::hidden_cmd(&ffmpeg)
        .args(["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=4", "-c:v", "libx264", "-preset", "ultrafast", "-g", "30", "-pix_fmt", "yuv420p", "-f", "mpegts"])
        .arg(&ts)
        .stdin(std::process::Stdio::null())
        .output()
        .is_ok_and(|o| o.status.success());
    let header = std::fs::read(&ts).unwrap_or_default();
    r.check("test video made", made && !header.is_empty(), "");
    if header.is_empty() {
        return;
    }
    let s = crate::settings::Settings { clips_dir: dir.to_string_lossy().into_owned(), game_folders: false, mic_denoise: false, ..Default::default() };
    let pcm = |v: Vec<i16>| Some(crate::audio::Pcm { rate: RATE, data: v });
    let ga = GameAudio::new();
    ga.sync(None, RingCfg { max_secs: 1e9, window: None, dir: dir.clone() });
    ga.feed(&tone(500.0, 2.0, 0.3), 101.0);
    let segs = [(100.0, 104.0)];
    let empty = GameAudio::new();
    let desk_with = |game: &Option<crate::audio::Pcm>| -> Vec<i16> {
        let mut d = tone(1000.0, 4.0, 0.3);
        if let Some(g) = game {
            for (x, y) in d.iter_mut().zip(g.data.iter()) {
                *x = x.saturating_add(*y);
            }
        }
        d
    };
    let write = |desk: bool, mic: bool, game: Option<&GameAudio>, name: &str| {
        let game_pcm = game.and_then(|g| g.plan(&segs)).map(Plan::read);
        let cap = clip::Capture {
            snap: Snapshot { header: header.clone(), gops: Vec::new(), segments: segs.to_vec(), duration: 4.0, lead: 0.0, moves: Vec::new() },
            desk: if desk { pcm(desk_with(&game_pcm)) } else { None },
            mic: if mic { pcm(tone(3000.0, 4.0, 0.3)) } else { None },
            game: game_pcm,
            game_other_output: false,
            game_who: Vec::new(),
            apps: Vec::new(),
            rest: None,
            width: 320,
            height: 180,
            fps: 30,
        };
        clip::write(&s, cap, name)
    };
    let mut clips: Vec<(&str, library::ClipMeta)> = Vec::new();
    for (label, desk, mic, game, want) in [
        ("desktop + mic + game", true, true, Some(&ga), vec!["Mix", "Desktop", "Microphone", "Game"]),
        ("desktop + game", true, false, Some(&ga), vec!["Desktop", "Game"]),
        ("desktop + mic, game ring empty", true, true, Some(&empty), vec!["Mix", "Desktop", "Microphone"]),
        ("desktop only", true, false, None, vec!["Desktop"]),
        ("mic + game", false, true, Some(&ga), vec!["Mix", "Microphone", "Game"]),
        ("game only", false, false, Some(&ga), vec!["Game"]),
    ] {
        match write(desk, mic, game, label) {
            Ok(m) => {
                let got = titles(&ffmpeg, Path::new(&m.path));
                r.check(&format!("clip {label}: tracks {want:?}"), got == want && m.audio_tracks as usize == want.len(), &format!("{got:?}, audio_tracks {}", m.audio_tracks));
                clips.push((label, m));
            }
            Err(e) => r.check(&format!("clip {label}"), false, &e),
        }
    }
    let Some(four) = clips.iter().find(|c| c.0 == "desktop + mic + game").map(|c| c.1.clone()) else { return };
    let two = clips.iter().find(|c| c.0 == "desktop + game").map(|c| c.1.clone());
    let three = clips.iter().find(|c| c.0 == "desktop + mic, game ring empty").map(|c| c.1.clone());
    let one = clips.iter().find(|c| c.0 == "desktop only").map(|c| c.1.clone());
    let fp = Path::new(&four.path);
    let (g500, g1000) = (band(&ffmpeg, fp, 3, 500), band(&ffmpeg, fp, 3, 1000));
    r.check("4-track: the Game track holds the game", g500 - g1000 > 20.0, &format!("500 Hz {g500:.1} dB, 1000 Hz {g1000:.1} dB"));
    let (m500, m1000, m3000) = (band(&ffmpeg, fp, 0, 500), band(&ffmpeg, fp, 0, 1000), band(&ffmpeg, fp, 0, 3000));
    let d500 = band(&ffmpeg, fp, 1, 500);
    r.check("4-track: the Mix is desktop + mic, without the Game track (the game once, as on Desktop)", m1000 > -40.0 && m3000 > -40.0 && (m500 - d500).abs() < 2.0, &format!("500 {m500:.1} (Desktop {d500:.1}), 1000 {m1000:.1}, 3000 {m3000:.1} dB"));
    let mic_game = clips.iter().find(|c| c.0 == "mic + game").map(|c| c.1.clone());
    if let Some(mg) = &mic_game {
        let p = Path::new(&mg.path);
        let (m500, m1000, m3000) = (band(&ffmpeg, p, 0, 500), band(&ffmpeg, p, 0, 1000), band(&ffmpeg, p, 0, 3000));
        let (k500, k3000) = (band(&ffmpeg, p, 1, 500), band(&ffmpeg, p, 1, 3000));
        let (g500, g3000) = (band(&ffmpeg, p, 2, 500), band(&ffmpeg, p, 2, 3000));
        let ok = m500 - m1000 > 20.0 && m3000 - m1000 > 20.0 && k3000 - k500 > 20.0 && g500 - g3000 > 20.0;
        r.check("mic + game: the Mix is mic + game, then each alone", ok, &format!("mix 500 {m500:.1} 1000 {m1000:.1} 3000 {m3000:.1}; mic 500 {k500:.1} 3000 {k3000:.1}; game 500 {g500:.1} 3000 {g3000:.1} dB"));
        match crate::compress::compress(&ffmpeg, p, 10, "gameaudio-compress-mic-game", "ultrafast", &AtomicBool::new(false), &mut |_| {}) {
            Ok(d) => {
                let (a, m) = (band(&ffmpeg, &d.file, 0, 500), band(&ffmpeg, &d.file, 0, 3000));
                r.check("compress mic + game: the one track has the game and the mic", titles(&ffmpeg, &d.file).len() == 1 && a > -60.0 && m > -60.0 && (a - m).abs() < 15.0, &format!("500 {a:.1}, 3000 {m:.1} dB"));
                let _ = std::fs::remove_file(&d.file);
            }
            Err(e) => r.check("compress mic + game", false, &e),
        }
    }
    if let Some(go) = clips.iter().find(|c| c.0 == "game only").map(|c| c.1.clone()) {
        let p = Path::new(&go.path);
        let (a, b) = (band(&ffmpeg, p, 0, 500), band(&ffmpeg, p, 0, 3000));
        r.check("game only: its one track is the game", a - b > 20.0, &format!("500 {a:.1}, 3000 {b:.1} dB"));
    }

    for (label, clip, want) in [
        ("4-track", Some(four.clone()), vec!["Mix", "Desktop", "Microphone", "Game"]),
        ("2-track", two.clone(), vec!["Desktop", "Game"]),
        ("old 3-track", three.clone(), vec!["Mix", "Desktop", "Microphone"]),
        ("old 1-track", one.clone(), vec!["Desktop"]),
        ("mic + game", mic_game.clone(), vec!["Mix", "Microphone", "Game"]),
    ] {
        let Some(c) = clip else { continue };
        match editor::audio_tracks(&s, &c) {
            Ok(t) => {
                let got: Vec<&str> = t.iter().map(|x| x.title.as_str()).collect();
                r.check(&format!("editor {label}: track titles"), got == want, &format!("{got:?}"));
            }
            Err(e) => r.check(&format!("editor {label}: track titles"), false, &e),
        }
    }
    let ex = |c: &library::ClipMeta, opts: ExportOpts| editor::export(&s, c, &opts, &mut |_| {});
    for (label, clip, n) in [("4-track", Some(four.clone()), 4usize), ("2-track", two.clone(), 2)] {
        let Some(c) = clip else { continue };
        match ex(&c, ExportOpts { speed: 2.0, ..Default::default() }) {
            Ok(m) => {
                let got = titles(&ffmpeg, Path::new(&m.path));
                r.check(&format!("editor {label}: speed 2 keeps every track and title"), got.len() == n && got == titles(&ffmpeg, Path::new(&c.path)), &format!("{got:?}"));
            }
            Err(e) => r.check(&format!("editor {label}: speed 2"), false, &e),
        }
        match ex(&c, ExportOpts { start: 1.0, end: 3.0, ..Default::default() }) {
            Ok(m) => {
                let got = titles(&ffmpeg, Path::new(&m.path));
                r.check(&format!("editor {label}: lossless cut keeps every track and title"), got.len() == n && got == titles(&ffmpeg, Path::new(&c.path)) && m.kind == "trim", &format!("{} {got:?}", m.kind));
            }
            Err(e) => r.check(&format!("editor {label}: lossless cut"), false, &e),
        }
    }
    let row = |index: u32| AudioEdit { source: "track".into(), index, volume: 1.0, ..Default::default() };
    match ex(&four, ExportOpts { audio: vec![row(2), row(3)], ..Default::default() }) {
        Ok(m) => {
            let p = Path::new(&m.path);
            let (a, b, c) = (band(&ffmpeg, p, 0, 500), band(&ffmpeg, p, 0, 1000), band(&ffmpeg, p, 0, 3000));
            r.check("editor 4-track: Game instead of Desktop mixes game + mic", titles(&ffmpeg, p).len() == 1 && a - b > 20.0 && c - b > 20.0, &format!("500 {a:.1}, 1000 {b:.1}, 3000 {c:.1} dB"));
        }
        Err(e) => r.check("editor 4-track: Game instead of Desktop", false, &e),
    }
    if let Some(two) = &two {
        match ex(two, ExportOpts { audio: vec![row(1)], ..Default::default() }) {
            Ok(m) => {
                let p = Path::new(&m.path);
                let (a, b) = (band(&ffmpeg, p, 0, 500), band(&ffmpeg, p, 0, 1000));
                r.check("editor 2-track: Game alone", titles(&ffmpeg, p) == ["Game"] && a - b > 20.0, &format!("{:?}, 500 {a:.1}, 1000 {b:.1} dB", titles(&ffmpeg, p)));
            }
            Err(e) => r.check("editor 2-track: Game alone", false, &e),
        }
    }

    for (label, clip, want) in [("4-track", Some(four.clone()), vec!["Desktop", "Game"]), ("2-track", two.clone(), vec!["Desktop", "Game"]), ("old 3-track", three.clone(), vec!["Desktop"]), ("mic + game", mic_game.clone(), vec!["Game"])] {
        let Some(c) = clip else { continue };
        match clip::trim(&s, &c, 0.0, 4.0, false) {
            Ok(m) => {
                let got = titles(&ffmpeg, Path::new(&m.path));
                r.check(&format!("trim without mic {label}"), got == want, &format!("{got:?}"));
            }
            Err(e) => r.check(&format!("trim without mic {label}"), false, &e),
        }
    }

    for (label, clip, has_mic) in [("4-track", Some(four.clone()), true), ("2-track", two.clone(), false), ("old 1-track", one.clone(), false)] {
        let Some(c) = clip else { continue };
        let tag = format!("gameaudio-compress-{}", label.replace(' ', "-"));
        match crate::compress::compress(&ffmpeg, Path::new(&c.path), 10, &tag, "ultrafast", &AtomicBool::new(false), &mut |_| {}) {
            Ok(d) => {
                let (a, b, m) = (band(&ffmpeg, &d.file, 0, 500), band(&ffmpeg, &d.file, 0, 1000), band(&ffmpeg, &d.file, 0, 3000));
                let mic_ok = if has_mic { m > -40.0 } else { b - m > 20.0 };
                let d500 = band(&ffmpeg, Path::new(&c.path), if titles(&ffmpeg, Path::new(&c.path)).first().is_some_and(|x| x == "Mix") { 1 } else { 0 }, 500);
                let game_ok = if label == "old 1-track" { b - a > 20.0 } else { (a - d500).abs() < 3.0 };
                r.check(&format!("compress {label}: one track, the mix without the Game track"), titles(&ffmpeg, &d.file).len() == 1 && b > -40.0 && game_ok && mic_ok, &format!("500 {a:.1} (Desktop {d500:.1}), 1000 {b:.1}, 3000 {m:.1} dB"));
                let _ = std::fs::remove_file(&d.file);
            }
            Err(e) => r.check(&format!("compress {label}"), false, &e),
        }
    }
    for (label, clip, want) in [("4-track", Some(four.clone()), 4usize), ("old 3-track", three.clone(), 3)] {
        let Some(c) = clip else { continue };
        let plain = dir.join(format!("untitled {label}.mp4"));
        let copied = util::hidden_cmd(&ffmpeg).args(["-hide_banner", "-loglevel", "error", "-y", "-i"]).arg(&c.path).args(["-map", "0", "-c", "copy"]).arg(&plain).stdin(std::process::Stdio::null()).status().is_ok_and(|s| s.success());
        let before = titles(&ffmpeg, &plain);
        clip::restore_titles(&ffmpeg, Path::new(&c.path), &plain);
        let after = titles(&ffmpeg, &plain);
        let ok = if want > 0 { after == titles(&ffmpeg, Path::new(&c.path)) && after.len() == want } else { after == before };
        r.check(&format!("titles put back after Blur: {label}{}", if want > 0 { "" } else { " left as it was" }), copied && ok, &format!("{before:?} -> {after:?}"));
    }
    test_track_one(r, &ffmpeg, &s, &header);
    let keep = util::data_dir().join("gameaudio-test");
    let _ = std::fs::copy(&four.path, keep.join("4-track.mp4"));
    if let Some(two) = &two {
        let _ = std::fs::copy(&two.path, keep.join("2-track.mp4"));
    }
    let _ = std::fs::remove_dir_all(&dir);
}

fn test_track_one(r: &mut Report, ffmpeg: &std::path::Path, s: &crate::settings::Settings, header: &[u8]) {
    use crate::audio::Pcm;
    use crate::clip;
    use crate::recorder::Snapshot;
    use std::path::Path;
    let pcm = |v: Vec<i16>| Some(Pcm { rate: RATE, data: v });
    let mixed = |a: Vec<i16>, b: Vec<i16>| -> Vec<i16> { a.iter().zip(b.iter()).map(|(x, y)| x.saturating_add(*y)).collect() };
    let silent = || vec![0i16; 4 * RATE as usize * 2];
    let segs = [(100.0, 104.0)];
    let elsewhere = std::cell::Cell::new(true);
    let write = |desk: Option<Pcm>, mic: Option<Pcm>, game: Option<Pcm>, name: &str| {
        let cap = clip::Capture { snap: Snapshot { header: header.to_vec(), gops: Vec::new(), segments: segs.to_vec(), duration: 4.0, lead: 0.0, moves: Vec::new() }, desk, mic, game, game_other_output: elsewhere.get(), game_who: Vec::new(), apps: Vec::new(), rest: None, width: 320, height: 180, fps: 30 };
        clip::write(s, cap, name)
    };
    let mic = || pcm(tone(3000.0, 4.0, 0.3));
    let lv = |p: &Path, st: u32| (band(ffmpeg, p, st, 500), band(ffmpeg, p, st, 1000), band(ffmpeg, p, st, 3000));
    match write(pcm(silent()), mic(), pcm(tone(500.0, 4.0, 0.3)), "silent desktop") {
        Ok(m) => {
            let p = Path::new(&m.path);
            let (g, _, k) = lv(p, 0);
            r.check("track 1, silent desktop + mic + game: Mix holds the game and the mic", titles(ffmpeg, p) == ["Mix", "Desktop", "Microphone", "Game"] && g > -40.0 && k > -40.0 && (g - k).abs() < 6.0, &format!("{:?}, 500 {g:.1}, 3000 {k:.1} dB", titles(ffmpeg, p)));
        }
        Err(e) => r.check("track 1, silent desktop + mic + game", false, &e),
    }
    match write(pcm(tone(1000.0, 4.0, 0.3)), mic(), pcm(tone(500.0, 4.0, 0.3)), "desktop without the game") {
        Ok(m) => {
            let p = Path::new(&m.path);
            let (g, d, k) = lv(p, 0);
            r.check("track 1, desktop without the game: Mix is desktop + mic + game", g > -40.0 && d > -40.0 && k > -40.0, &format!("500 {g:.1}, 1000 {d:.1}, 3000 {k:.1} dB"));
            let (g3, d3, _) = lv(p, 3);
            r.check("track 1, desktop without the game: the Game track is still the game alone", g3 - d3 > 20.0, &format!("500 {g3:.1}, 1000 {d3:.1} dB"));
        }
        Err(e) => r.check("track 1, desktop without the game", false, &e),
    }
    match write(pcm(silent()), None, pcm(tone(500.0, 4.0, 0.3)), "silent desktop no mic") {
        Ok(m) => {
            let p = Path::new(&m.path);
            let got = titles(ffmpeg, p);
            let (g, _, _) = lv(p, 0);
            r.check("track 1, silent desktop + game: tracks Mix, Desktop, Game and Mix holds the game", got == ["Mix", "Desktop", "Game"] && m.audio_tracks == 3 && g > -40.0, &format!("{got:?}, 500 {g:.1} dB"));
            match crate::editor::audio_tracks(s, &m) {
                Ok(t) => {
                    let rows: Vec<&str> = t.iter().map(|x| x.title.as_str()).collect();
                    r.check("track 1, silent desktop + game: the editor's titles are the ones it knows", rows == ["Mix", "Desktop", "Game"], &format!("{rows:?}"));
                }
                Err(e) => r.check("track 1, silent desktop + game: editor titles", false, &e),
            }
        }
        Err(e) => r.check("track 1, silent desktop + game", false, &e),
    }
    elsewhere.set(false);
    match write(pcm(mixed(tone(1000.0, 4.0, 0.3), tone(500.0, 4.0, 0.3))), mic(), pcm(tone(500.0, 4.0, 0.3)), "desktop with the game") {
        Ok(m) => {
            let p = Path::new(&m.path);
            let (g0, _, _) = lv(p, 0);
            let (g1, _, _) = lv(p, 1);
            r.check("track 1, desktop holding the game: Mix, Desktop, Microphone, Game, the game not doubled", titles(ffmpeg, p) == ["Mix", "Desktop", "Microphone", "Game"] && (g0 - g1).abs() < 2.0, &format!("Mix 500 {g0:.1}, Desktop 500 {g1:.1} dB"));
        }
        Err(e) => r.check("track 1, desktop holding the game", false, &e),
    }
    match write(pcm(mixed(tone(1000.0, 4.0, 0.5), tone(500.0, 4.0, 0.03))), None, pcm(tone(500.0, 4.0, 0.03)), "quiet game") {
        Ok(m) => {
            let p = Path::new(&m.path);
            let ((g0, _, _), (g1, _, _)) = (lv(p, 0), lv(p, 1));
            r.check("track 1, a quiet game under loud chat or music is not doubled", (g0 - g1).abs() < 2.0, &format!("Mix 500 {g0:.1}, Desktop 500 {g1:.1} dB"));
        }
        Err(e) => r.check("track 1, a quiet game under loud chat or music", false, &e),
    }
    elsewhere.set(true);
    let srcs: [(&str, u32, f64); 3] = [("Desktop", 1000, 1000.0), ("Microphone", 3000, 3000.0), ("Game", 500, 500.0)];
    let mut bad: Vec<String> = Vec::new();
    for bits in 1u32..8 {
        for silent_desk in [false, true] {
            let on = |k: usize| bits & (1 << k) != 0;
            if silent_desk && !on(0) {
                continue;
            }
            let desk = on(0).then(|| if silent_desk { Pcm { rate: RATE, data: silent() } } else { Pcm { rate: RATE, data: tone(srcs[0].2, 4.0, 0.3) } });
            let mic = on(1).then(|| Pcm { rate: RATE, data: tone(srcs[1].2, 4.0, 0.3) });
            let game = on(2).then(|| Pcm { rate: RATE, data: tone(srcs[2].2, 4.0, 0.3) });
            let label = format!("combo {bits}{}", if silent_desk { "s" } else { "" });
            match write(desk, mic, game, &label) {
                Ok(m) => {
                    let p = Path::new(&m.path);
                    for (k, (name, f, _)) in srcs.iter().enumerate() {
                        let has_sound = on(k) && !(k == 0 && silent_desk);
                        if has_sound && band(ffmpeg, p, 0, *f) < -40.0 {
                            bad.push(format!("{label}: {name} missing from track 1 {:?}", titles(ffmpeg, p)));
                        }
                    }
                }
                Err(e) => bad.push(format!("{label}: {e}")),
            }
        }
    }
    r.check("track 1 holds every source that was heard, in every combination of desktop, mic, game and a silent desktop", bad.is_empty(), &bad.join("; "));
}

#[cfg(windows)]
fn exe_name(pid: u32) -> Option<String> {
    use windows::core::PWSTR;
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len).is_ok();
        let _ = CloseHandle(h);
        let path = String::from_utf16_lossy(&buf[..len as usize]);
        ok.then(|| path.rsplit('\\').next().unwrap_or("").to_string())
    }
}

#[cfg(windows)]
fn playing_sessions() -> Result<Vec<(u32, f32)>, String> {
    use windows::Win32::Media::Audio::Endpoints::IAudioMeterInformation;
    use windows::Win32::Media::Audio::{eConsole, eRender, IAudioSessionControl2, IAudioSessionManager2, IMMDeviceEnumerator, MMDeviceEnumerator};
    use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_ALL};
    unsafe {
        let en: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(|e| e.to_string())?;
        let dev = en.GetDefaultAudioEndpoint(eRender, eConsole).map_err(|e| e.to_string())?;
        let mgr: IAudioSessionManager2 = dev.Activate(CLSCTX_ALL, None).map_err(|e| e.to_string())?;
        let list = mgr.GetSessionEnumerator().map_err(|e| e.to_string())?;
        let mut meters: Vec<(u32, IAudioMeterInformation)> = Vec::new();
        for i in 0..list.GetCount().map_err(|e| e.to_string())? {
            let Ok(s) = list.GetSession(i) else { continue };
            let (Ok(s2), Ok(m)) = (s.cast::<IAudioSessionControl2>(), s.cast::<IAudioMeterInformation>()) else { continue };
            let pid = s2.GetProcessId().unwrap_or(0);
            if pid != 0 && pid != std::process::id() {
                meters.push((pid, m));
            }
        }
        let mut peaks: Vec<(u32, f32)> = meters.iter().map(|(p, _)| (*p, 0.0)).collect();
        for _ in 0..10 {
            for (i, (_, m)) in meters.iter().enumerate() {
                peaks[i].1 = peaks[i].1.max(m.GetPeakValue().unwrap_or(0.0));
            }
            thread::sleep(Duration::from_millis(100));
        }
        Ok(peaks)
    }
}

#[cfg(windows)]
fn test_live(r: &mut Report) {
    let build = windows_build();
    r.line(&format!("INFO Windows build {build}"));
    if std::env::var("GLINT_LIVE_AUDIO_TEST").ok().as_deref() != Some("1") {
        r.line("INFO live test skipped: it captures a running program's sound; set GLINT_LIVE_AUDIO_TEST=1 to run it");
        return;
    }
    if !supported() {
        r.line("INFO process loopback needs build 19041 or newer: live test skipped");
        let ga = GameAudio::new();
        ga.sync(Some(4), RingCfg { max_secs: 60.0, window: None, dir: util::tmp_dir() });
        r.check("old Windows: the feature stays off with a status note", ga.status() == "unavailable" && ga.running_pid().is_none(), &ga.status());
        return;
    }
    let com = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok();
    let sessions = playing_sessions();
    if com {
        unsafe { CoUninitialize() };
    }
    let sessions = match sessions {
        Ok(s) => s,
        Err(e) => {
            r.line(&format!("INFO audio sessions could not be listed: {e}"));
            Vec::new()
        }
    };
    let name = |pid: u32| exe_name(pid).unwrap_or_else(|| "?".into());
    for (pid, peak) in &sessions {
        r.line(&format!("INFO session pid {pid} ({}) peak {peak:.3}", name(*pid)));
    }
    // Not a running Glint: its loopback capture shows as a session with a level,
    // but that process plays nothing (seen twice: 0 samples above silence).
    // Not Discord either: in a voice call one of its processes shows the call's level
    // while the sound itself comes from another one (seen twice: 0 samples above silence).
    let skip = |pid: u32| ["glint.exe", "discord.exe"].iter().any(|x| name(pid).eq_ignore_ascii_case(x));
    let loud = sessions.iter().filter(|s| s.1 > 0.001 && !skip(s.0)).max_by(|a, b| a.1.total_cmp(&b.1)).copied();
    let (pid, playing) = match loud {
        Some((p, _)) => (p, true),
        None => (std::process::id(), false),
    };
    r.line(&format!(
        "INFO live test on {}",
        if playing { format!("pid {pid} ({}), which is playing sound now", name(pid)) } else { format!("Glint's own process {pid}, which is silent (nothing was playing)") }
    ));
    let desk = Arc::new(AtomicBool::new(false));
    let ring = || Arc::new(Mutex::new(AudioRing::new()));
    crate::audio::spawn(ring(), ring(), true, false, 5.0, desk.clone());
    let t0 = std::time::Instant::now();
    while crate::audio::recorded_output().is_empty() && t0.elapsed() < Duration::from_secs(5) {
        thread::sleep(Duration::from_millis(20));
    }
    let ga = GameAudio::new();
    let cfg = RingCfg { max_secs: 60.0, window: None, dir: util::tmp_dir() };
    ga.sync(Some(pid), cfg.clone());
    let t0 = std::time::Instant::now();
    while ga.status() != "capturing" && ga.status() != "failed" && t0.elapsed() < Duration::from_secs(5) {
        thread::sleep(Duration::from_millis(20));
    }
    r.check("live: process loopback activates", ga.status() == "capturing", &format!("status {} after {} ms", ga.status(), t0.elapsed().as_millis()));
    if ga.status() != "capturing" {
        ga.off();
        return;
    }
    let (d0, f0, at0) = (ga.shared.delivered.load(Ordering::Relaxed), ga.bytes().0 / 4, now_secs());
    thread::sleep(Duration::from_secs(4));
    let (d1, f1, at1) = (ga.shared.delivered.load(Ordering::Relaxed), ga.bytes().0 / 4, now_secs());
    let secs = at1 - at0;
    let ring_rate = (f1 - f0) as f64 / secs;
    let api_rate = (d1 - d0) as f64 / secs;
    let loud_samples = ga.shared.loud.load(Ordering::Relaxed);
    r.check("live: the ring keeps time at about 48000 frames/s", (ring_rate - 48_000.0).abs() < 2_400.0, &format!("{ring_rate:.0} frames/s"));
    if playing {
        r.check("live: the API delivers about 48000 frames/s", (api_rate - 48_000.0).abs() < 4_800.0, &format!("{api_rate:.0} frames/s"));
        r.check("live: the samples are not silent", loud_samples > 1000, &format!("{loud_samples} samples above silence"));
        let (com, t0) = (unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok(), std::time::Instant::now());
        let outputs: Vec<String> = self::sessions().unwrap_or_default().into_iter().filter(|s| s.pid == pid && s.playing).map(|s| s.output).collect();
        let took = t0.elapsed().as_millis();
        if com {
            unsafe { CoUninitialize() };
        }
        let recorded = crate::audio::recorded_output();
        let known = ga.on_desk(&[(at0, at1)]);
        r.check("live: a program that plays on the recorded output is known to be in the desktop", !recorded.is_empty() && outputs.contains(&recorded) != known.is_empty(), &format!("recorded \"{recorded}\", it plays on {outputs:?}, known in {known:.1?} of 4 s, listed in {took} ms"));
    } else {
        r.line(&format!("INFO API delivered {api_rate:.0} frames/s from a silent process ({loud_samples} samples above silence)"));
    }
    desk.store(true, Ordering::Relaxed);
    let segs = [(at0, at1)];
    r.check("live: a clip over that time gets a Game track", ga.plan(&segs).map(Plan::read).is_some_and(|p| p.data.len() >= ((secs - 0.2) * 96_000.0) as usize), "");
    ga.sync(None, cfg.clone());
    thread::sleep(Duration::from_millis(300));
    r.check("live: no game stops the capture and keeps the audio", ga.running_pid().is_none() && ga.status() == "waiting" && ga.plan(&segs).is_some(), &ga.status());
    ga.off();

    let ping = std::path::PathBuf::from(std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into())).join("System32").join("PING.EXE");
    match util::hidden_cmd(&ping).args(["-n", "3", "127.0.0.1"]).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).stdin(std::process::Stdio::null()).spawn() {
        Ok(mut child) => {
            let ga = GameAudio::new();
            ga.sync(Some(child.id()), cfg.clone());
            let _ = child.wait();
            let t0 = std::time::Instant::now();
            while ga.running_pid().is_some() && t0.elapsed() < Duration::from_secs(5) {
                thread::sleep(Duration::from_millis(50));
            }
            r.check("live: the capture ends when its process exits", ga.running_pid().is_none() && ga.status() == "waiting", &format!("status {} {} ms after exit", ga.status(), t0.elapsed().as_millis()));
            ga.off();
        }
        Err(e) => r.line(&format!("INFO could not start a short process: {e}")),
    }
}
