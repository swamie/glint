use crate::library::{self, ClipMeta, Library};
use crate::recorder::{CaptureCfg, Recorder};
use crate::settings::{Keybind, Settings, Unread};
use crate::util::{self, same_path};
use crate::{clip, games, hotkeys, win};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;

#[derive(Serialize, Clone, Default, Debug)]
pub struct Status {
    pub recording: bool,
    pub encoder: String,
    pub method: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub fps_actual: f64,
    pub buffer_secs: f64,
    pub buffer_max: f64,
    pub buffer_bytes: u64,
    pub buffer_disk_bytes: u64,
    pub cpu_pct: f64,
    pub ram_app: u64,
    pub ram_ffmpeg: u64,
    pub ram_window: u64,
    pub ram_total: u64,
    pub max_mbps: f64,
    pub error: String,
    pub encoder_note: String,
    pub keys_hidden_in: String,
    pub game: String,
    pub session_game: String,
    pub session_start: u64,
    pub game_audio: String,
    pub app_audio: std::collections::BTreeMap<String, String>,
    pub border: String,
    pub captures: Vec<CaptureStatus>,
    pub capture_mode: String,
    pub capture_target: String,
    pub capture_why: crate::gamedetect::Why,
}

#[derive(Serialize, Clone, Default, Debug)]
pub struct CaptureStatus {
    pub monitor: u32,
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub fps_actual: f64,
    pub buffer_secs: f64,
    pub buffer_max: f64,
    pub error: String,
    pub primary: bool,
}

#[derive(Clone)]
struct Playing {
    name: String,
    pid: u32,
    started: u64,
}

impl Playing {
    fn lives(&self) -> bool {
        win::process_alive(self.pid) && crate::gamedetect::same_start(self.started, win::process_started(self.pid))
    }
}

struct Sample {
    t: f64,
    frames: HashMap<u64, (u64, f64)>,
    cpu: f64,
    cpu_pct: f64,
}

pub struct Core {
    pub settings: Mutex<Settings>,
    pub rec: Recorder,
    pub lib: Mutex<Library>,
    pub app: OnceLock<tauri::AppHandle>,
    sample: Mutex<Sample>,
    last_hotkey: Mutex<HashMap<String, std::time::Instant>>,
    pending_edit: Mutex<Option<String>>,
    pending_page: Mutex<Option<String>>,
    pub games: Mutex<games::Games>,
    playing: Mutex<Option<Playing>>,
    pub jobs: crate::jobs::Jobs,
    /// Clips being written right now.
    writing: AtomicUsize,
    clip_pause: Mutex<crate::clippause::ClipPause>,
}

const WATCH_EVERY: std::time::Duration = std::time::Duration::from_secs(2);

/// One that fails every time writes a line of the log each time, so it is tried less and less often.
fn watch_again(last: std::time::Duration, went: bool) -> std::time::Duration {
    if went { WATCH_EVERY } else { (last * 2).min(std::time::Duration::from_secs(120)) }
}

pub fn target_ratio(aspect: &str, mode: (u32, u32), native: (u32, u32)) -> f64 {
    let of = |w: u32, h: u32| w.max(1) as f64 / h.max(1) as f64;
    let (src, display) = (of(mode.0, mode.1), of(native.0, native.1));
    match aspect {
        "source" => src,
        "auto" => if src < display * 0.92 { display } else { src },
        other => other
            .split_once(':')
            .and_then(|(a, b)| Some((a.trim().parse::<f64>().ok()?, b.trim().parse::<f64>().ok()?)))
            .filter(|(a, b)| *a > 0.0 && *b > 0.0)
            .map(|(a, b)| a / b)
            .unwrap_or(src),
    }
}

pub fn output_size(mode: (u32, u32), native: (u32, u32), height: u32, aspect: &str) -> (u32, u32) {
    let even = |v: u32| (v.max(2) / 2) * 2;
    let h = if height == 0 || height >= mode.1 { mode.1 } else { height.max(240) };
    let ratio = target_ratio(aspect, mode, native);
    let src = mode.0.max(1) as f64 / mode.1.max(1) as f64;
    let w = if (ratio / src - 1.0).abs() < 0.01 { mode.0 as f64 * h as f64 / mode.1.max(1) as f64 } else { h as f64 * ratio };
    (even(w.round() as u32), even(h))
}

pub fn capture_monitor(s: &Settings, count: usize) -> u32 {
    if (s.monitor as usize) < count { s.monitor } else { 0 }
}

pub fn bind_monitor(s: &Settings, k: &Keybind, count: usize) -> u32 {
    resolve_monitor(s, k.monitor, count)
}

pub fn resolve_monitor(s: &Settings, monitor: i32, count: usize) -> u32 {
    if monitor >= 0 && (monitor as usize) < count { monitor as u32 } else { capture_monitor(s, count) }
}

pub fn clip_target_text(s: &Settings, mons: &[win::Monitor], monitor: i32) -> String {
    let cap = capture_monitor(s, mons.len());
    let to = resolve_monitor(s, monitor, mons.len());
    let named = monitor >= 0 && (monitor as usize) < mons.len();
    if !named {
        let why = if monitor >= 0 { " (this keybind's own monitor is not connected)" } else { "" };
        format!("the capture monitor, {}{why}", win::monitor_text(mons, cap))
    } else if to == cap {
        format!("{}, which this keybind names; it is also the capture monitor", win::monitor_text(mons, to))
    } else {
        format!("{}, which this keybind names; the capture monitor is {}", win::monitor_text(mons, to), win::monitor_text(mons, cap))
    }
}

pub fn keybind_targets(s: &Settings, mons: &[win::Monitor]) -> Vec<String> {
    s.keybinds.iter().filter(|k| k.action == "clip" && !k.key.is_empty()).map(|k| format!("keybind {} ({}) clips {}", k.id, k.key, clip_target_text(s, mons, k.monitor))).collect()
}

pub fn capture_plan(s: &Settings, count: usize) -> Vec<(u32, u32)> {
    let count = count.max(1);
    let primary = capture_monitor(s, count);
    let mut plan: Vec<(u32, Option<u32>)> = vec![(primary, None)];
    for (k, secs) in s.keybinds.iter().filter_map(|k| Some((k, k.longest_clip()?))) {
        let m = bind_monitor(s, k, count);
        let secs = secs.clamp(5, 3600);
        match plan.iter_mut().find(|(pm, _)| *pm == m) {
            Some((_, len)) => *len = Some(len.map_or(secs, |l| l.max(secs))),
            None => plan.push((m, Some(secs))),
        }
    }
    plan.into_iter().map(|(m, len)| (m, len.unwrap_or_else(|| s.default_clip_secs().clamp(5, 3600)))).collect()
}

pub fn capture_cfgs(s: &Settings) -> Vec<CaptureCfg> {
    capture_cfgs_in(s, &crate::capmode::Tick::default())
}

pub fn capture_cfgs_in(s: &Settings, tick: &crate::capmode::Tick) -> Vec<CaptureCfg> {
    if crate::capmode::game_mode(s) {
        return crate::capmode::cfgs(s, tick);
    }
    let mons = tick.monitors();
    capture_plan(s, mons.len()).into_iter().filter_map(|(m, secs)| mons.get(m as usize).map(|mon| capture_cfg_for(s, mon, secs))).collect()
}

pub fn capture_cfg(s: &Settings) -> CaptureCfg {
    let mons = win::monitors();
    let plan = capture_plan(s, mons.len());
    capture_cfg_for(s, &mons[plan[0].0 as usize], plan[0].1)
}

pub fn capture_quality(s: &Settings) -> String {
    if s.chroma444 { format!("{}+444", s.quality) } else { s.quality.clone() }
}

pub fn capture_cfg_for(s: &Settings, m: &win::Monitor, clip_secs: u32) -> CaptureCfg {
    let (width, height) = output_size((m.width, m.height), (m.native_width, m.native_height), s.height_on(&m.id), &s.aspect);
    CaptureCfg {
        ffmpeg: util::find_exe(&s.ffmpeg_path, "ffmpeg"),
        monitor: m.index,
        width,
        height,
        scaled: (width, height) != (m.width, m.height),
        fps: s.fps_on(&m.id).clamp(5, m.hz.max(60)),
        hz: m.hz,
        quality: capture_quality(s),
        bitrate: s.bitrate.min(150),
        encoder: s.encoder.clone(),
        method: s.method.clone(),
        cursor: s.cursor,
        desktop_audio: s.desktop_audio,
        mic: s.mic,
        max_secs: clip_secs as f64 + 5.0,
        buffer: s.buffer.clone(),
        buffer_ram_secs: s.buffer_ram_secs.clamp(5, 600) as f64,
        buffer_dir: crate::spill::dir(&s.buffer_dir),
        window: 0,
        game: false,
        light: s.capture_light,
    }
}

#[cfg(not(windows))]
fn set_autostart(on: bool) {
    crate::plat::set_autostart(on)
}

#[cfg(all(windows, feature = "store"))]
pub(crate) fn set_autostart(on: bool) {
    crate::store::set_startup(on)
}

#[cfg(all(windows, not(feature = "store")))]
fn set_autostart(on: bool) {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;
    let Ok((key, _)) = RegKey::predef(HKEY_CURRENT_USER).create_subkey(r"Software\Microsoft\Windows\CurrentVersion\Run") else {
        return;
    };
    if on {
        if let Ok(exe) = std::env::current_exe() {
            let _ = key.set_value("Glint", &format!("\"{}\" --minimized", exe.display()));
        }
    } else {
        let _ = key.delete_value("Glint");
    }
}

impl Core {
    pub fn new() -> Arc<Self> {
        let settings = Settings::load();
        util::set_export_priority(&settings.export_priority);
        hotkeys::set_binds(&settings.keybinds);
        hotkeys::set_clip_press(&settings.clip_press, settings.clip_hold_ms);
        crate::audio::set_devices(&settings.desktop_device, &settings.mic_device);
        crate::audio::set_gains(settings.desktop_gain_db, settings.mic_gain_db, settings.game_gain_db);
        crate::audio::set_mic_mono(settings.mic_mono);
        crate::appaudio::set_gains(&settings);
        if settings.sound_name == "custom" || settings.shot_sound_name == "custom" {
            let s = settings.clone();
            std::thread::spawn(move || crate::sound::warm_all(&s));
        }
        let mut lib = Library::start(Path::new(&settings.clips_dir));
        let retagged = lib.retag_games();
        let mut games = games::Games::load();
        let mut used: Vec<String> = lib.clips.iter().map(|c| c.game.clone()).collect();
        used.sort_unstable();
        used.dedup();
        if !lib.unread {
            games.tidy(&used);
        }
        for name in &used {
            games.note(name, "");
        }
        if retagged > 0 {
            util::log(&format!("games: {retagged} clips filed under their game's one name"));
        }
        Arc::new(Core {
            settings: Mutex::new(settings),
            rec: Recorder::new(),
            lib: Mutex::new(lib),
            app: OnceLock::new(),
            sample: Mutex::new(Sample { t: util::now_secs(), frames: HashMap::new(), cpu: 0.0, cpu_pct: 0.0 }),
            last_hotkey: Mutex::new(HashMap::new()),
            pending_edit: Mutex::new(None),
            pending_page: Mutex::new(None),
            games: Mutex::new(games),
            playing: Mutex::new(None),
            jobs: crate::jobs::Jobs::new(),
            writing: AtomicUsize::new(0),
            clip_pause: Mutex::default(),
        })
    }

    pub fn game_running(&self) -> Option<String> {
        if let Some(p) = self.playing.lock().unwrap().as_ref() {
            if p.lives() {
                return Some(p.name.clone());
            }
        }
        let seen = self.games.lock().unwrap().list.clone();
        games::game_among(&win::process_paths(), &seen)
    }

    pub fn playing_pid(&self) -> Option<u32> {
        self.playing.lock().unwrap().as_ref().map(|p| p.pid)
    }

    pub fn track_game(&self) {
        self.track_game_in(&crate::capmode::Tick::default());
    }

    fn track_game_in(&self, tick: &crate::capmode::Tick) {
        let found = crate::capmode::found(self, tick);
        let before = self.playing.lock().unwrap().as_ref().map(|p| p.name.clone());
        let mut text = String::new();
        match found {
            Some(g) => {
                let started = win::process_started(g.pid);
                {
                    let mut cur = self.playing.lock().unwrap();
                    if !cur.as_ref().is_some_and(|p| p.name == g.name && p.pid == g.pid && crate::gamedetect::same_start(p.started, started)) {
                        *cur = Some(Playing { name: g.name.clone(), pid: g.pid, started });
                        text = format!("{} ({}, pid {}) [{}]", g.name, games::exe_key(&g.exe), g.pid, g.why.join(", "));
                    }
                }
                if g.sure && self.games.lock().unwrap().note(&g.name, &g.exe) {
                    self.emit("games-changed", ());
                }
            }
            None => {
                if self.playing.lock().unwrap().take().is_some() {
                    text = "none".into();
                }
            }
        }
        let after = self.playing.lock().unwrap().as_ref().map(|p| p.name.clone());
        if !text.is_empty() {
            util::log(&format!("game: {text}"));
        }
        if before != after {
            let act = crate::gametray::game_changed(after.as_deref(), self.settings().game_tray);
            self.game_tray_do(act);
            self.emit("status-changed", ());
        }
        if crate::gametray::wants_look() {
            let win = self.app.get().map_or(crate::gametray::Win::Away, crate::app::main_place);
            let act = crate::gametray::look(win, self.settings().game_tray);
            self.game_tray_do(act);
        }
        crate::capmode::follow(self, tick);
        self.sync_game_audio();
    }

    fn game_tray_do(&self, act: crate::gametray::Act) {
        let Some(app) = self.app.get() else { return };
        match act {
            crate::gametray::Act::Hide => {
                if crate::app::hide_main(app) {
                    util::log("game tray: a game started, the window went to the tray");
                }
            }
            crate::gametray::Act::Show => {
                util::log("game tray: the game ended, the window is back");
                crate::app::show_main(app);
            }
            crate::gametray::Act::Nothing => {}
        }
    }

    pub fn sync_game_audio(&self) {
        let ga = crate::procaudio::global();
        let on = { let s = self.settings.lock().unwrap(); s.game_audio || crate::split::on(&s) || crate::capmode::game_mode(&s) };
        let cfgs = self.rec.buffered_cfgs();
        let cfg = (self.rec.is_running() && !cfgs.is_empty()).then(|| {
            let max_secs = cfgs.iter().map(|c| c.max_secs).fold(0.0, f64::max);
            let first = &cfgs[0];
            crate::procaudio::RingCfg { max_secs: max_secs + 5.0, window: crate::spill::window(&first.buffer, first.buffer_ram_secs, max_secs), dir: first.buffer_dir.clone() }
        });
        let pid = self.playing.lock().unwrap().as_ref().map(|p| p.pid);
        let s = self.settings();
        crate::appaudio::sync(&s, cfg.clone());
        crate::split::sync(&s, pid, cfg.clone());
        let Some(cfg) = cfg.filter(|_| on) else {
            if ga.status() != "off" {
                ga.off();
            }
            return;
        };
        ga.sync(pid, cfg);
    }

    pub(crate) fn game_now(&self) -> String {
        // No new look here: a clip is about to read the game's sound, and a look can move that to another program.
        let game_mode = crate::capmode::game_mode(&self.settings());
        let playing = self.playing.lock().unwrap().as_ref().map(|p| p.name.clone());
        let playing = if game_mode { playing.or_else(crate::capmode::last_game) } else { playing };
        playing.unwrap_or_else(|| games::DESKTOP.to_string())
    }

    pub fn watch(self: &Arc<Self>) {
        let ending = self.clone();
        crate::session::watch(Box::new(move || {
            crate::util::log("session: ending; the captures are stopped");
            crate::crashlog::closed();
            ending.forget_clip_pause();
            ending.rec.stop();
            crate::spill::drain(std::time::Duration::from_secs(3));
        }));
        let core = self.clone();
        thread::spawn(move || {
            let modes = |mons: &[win::Monitor]| mons.iter().map(|m| (m.width, m.height, m.hz)).collect::<Vec<_>>();
            let mut seen = modes(&win::monitors());
            let mut pending_mode: Option<Vec<(u32, u32, u32)>> = None;
            let mut wait = WATCH_EVERY;
            loop {
                thread::sleep(wait);
                let went = core.watch_guarded(|| {
                    core.read_held();
                    core.lib.lock().unwrap().save_due(false);
                    core.settings.lock().unwrap().save_due(false);
                    let tick = crate::capmode::Tick::with_monitors(win::monitors());
                    let mons = tick.monitors();
                    core.follow_monitors_with(mons);
                    core.track_game_in(&tick);
                    #[cfg(windows)]
                    {
                        let playing = core.playing.lock().unwrap().clone();
                        if let Some(p) = playing {
                            crate::keyblock::look(&p.name, p.pid);
                        }
                    }

                    let now = modes(mons);
                    if now == seen {
                        pending_mode = None;
                    } else if pending_mode.as_ref() != Some(&now) {
                        pending_mode = Some(now);
                    } else {
                        pending_mode = None;
                        seen = now;
                        if core.rec.is_running() {
                            let cfgs = capture_cfgs_in(&core.settings(), &tick);
                            if core.rec.current_cfgs() != cfgs {
                                let what: Vec<String> = cfgs.iter().map(|c| format!("monitor {} {}x{} @ {} fps", c.monitor, c.width, c.height, c.fps)).collect();
                                util::log(&format!("display mode changed: capturing {}", what.join(", ")));
                                core.rec.start(cfgs);
                                core.emit("status-changed", ());
                            }
                        }
                    }
                });
                wait = watch_again(wait, went);
            }
        });
    }

    pub fn sync_autostart(&self) {
        if self.settings.lock().unwrap().autostart {
            set_autostart(true);
        }
    }

    pub fn settings(&self) -> Settings {
        self.settings.lock().unwrap().clone()
    }

    pub fn follow_monitors_with(&self, mons: &[win::Monitor]) {
        static LAST: Mutex<Vec<String>> = Mutex::new(Vec::new());
        win::monitors_remember(mons);
        let mut listed = false;
        let key: Vec<String> = mons.iter().map(|m| format!("{} {} {} {}x{} {},{} {}", m.index, m.name, m.primary, m.width, m.height, m.x, m.y, m.id)).collect();
        {
            let mut last = LAST.lock().unwrap();
            if *last != key {
                util::log(&format!("monitors: {} connected{}", mons.len(), if last.is_empty() { "" } else { " (the list changed)" }));
                for l in win::describe_monitors(mons) {
                    util::log(&format!("  {l}"));
                }
                *last = key;
                listed = true;
            }
        }
        let ids: Vec<String> = mons.iter().map(|m| m.id.clone()).collect();
        let (changed, notes) = {
            let mut s = self.settings.lock().unwrap();
            let before = s.monitor;
            let (keep, notes) = s.follow_monitors(&ids);
            if keep {
                s.save();
            }
            (keep && (!notes.is_empty() || s.monitor != before), notes)
        };
        let now = (changed || listed || !notes.is_empty()).then(|| self.settings());
        for n in &notes {
            util::log(&format!("monitors: {n}"));
        }
        if let Some(now) = &now {
            if listed || !notes.is_empty() {
                for l in keybind_targets(now, mons) {
                    util::log(&format!("  {l}"));
                }
            }
        }
        if let Some(now) = now.filter(|_| changed) {
            hotkeys::set_binds(&now.keybinds);
            if self.rec.is_running() {
                let cfgs = capture_cfgs(&now);
                if !cfgs.is_empty() && self.rec.current_cfgs() != cfgs {
                    self.rec.start(cfgs);
                }
            }
            self.emit("settings-changed", ());
            self.emit("status-changed", ());
        }
    }

    pub fn start_recording(&self) {
        self.follow_monitors_with(&win::monitors());
        if crate::capmode::game_mode(&self.settings()) {
            self.track_game();
        }
        self.rec.start(capture_cfgs(&self.settings()));
    }

    pub fn first_recording(&self) {
        {
            let _pause = self.clip_pause();
            if !self.rec.is_running() {
                self.start_recording();
            }
        }
        self.emit("status-changed", ());
    }

    pub fn toggle_recording(&self) {
        {
            let mut pause = self.clip_pause();
            pause.forget();
            if self.rec.is_running() {
                self.rec.stop();
            } else {
                self.start_recording();
            }
        }
        self.sync_game_audio();
    }

    fn clip_pause(&self) -> std::sync::MutexGuard<'_, crate::clippause::ClipPause> {
        self.clip_pause.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Not while a recording "Same as clips" runs: that one lives from the replay buffer's capture.
    pub fn pause_clips_for(&self, run: &str) {
        {
            let mut pause = self.clip_pause();
            if crate::longrec::recording() || !pause.began(run, self.rec.is_running()) {
                return;
            }
            self.rec.stop();
        }
        util::log("clipping pauses until the recording or stream ends");
        self.sync_game_audio();
        self.emit("status-changed", ());
    }

    pub fn clips_run_ended(&self, run: &str) {
        {
            let mut pause = self.clip_pause();
            if !pause.ended(run, self.rec.is_running()) {
                return;
            }
            self.start_recording();
        }
        util::log("the recording or stream ended: clipping resumes");
        self.sync_game_audio();
        self.emit("status-changed", ());
    }

    pub fn forget_clip_pause(&self) {
        self.clip_pause().forget();
    }

    pub fn clipping_wanted(&self) -> bool {
        self.clip_pause().wanted(self.rec.is_running())
    }

    pub fn status(&self) -> Status {
        let st = self.rec.stats();
        let (cpu_self, _) = win::proc_stats(0).unwrap_or((0.0, 0));
        let mem = win::tree_memory();
        let (cpu_ff, _) = st
            .captures
            .iter()
            .filter(|c| c.status.pid != 0 && mem.tools_cpu.is_none())
            .filter_map(|c| win::proc_stats(c.status.pid))
            .fold((0.0, 0u64), |(c, r), (c2, r2)| (c + c2, r + r2));
        let now = util::now_secs();
        let cpu = cpu_self + cpu_ff;
        let mut s = self.sample.lock().unwrap();
        let dt = now - s.t;
        if dt >= 0.5 {
            let cores = thread::available_parallelism().map(|n| n.get()).unwrap_or(1) as f64;
            let frames = st.captures.iter().map(|c| (c.id, (c.frames, s.frames.get(&c.id).map_or(0.0, |(f, _)| c.frames.saturating_sub(*f) as f64 / dt)))).collect();
            s.frames = frames;
            s.cpu_pct = (((cpu - s.cpu).max(0.0) / dt + mem.tools_cpu.unwrap_or(0.0)) / cores * 100.0).min(100.0);
            s.t = now;
            s.cpu = cpu;
        }
        let fps_of = |id: u64| if st.running { s.frames.get(&id).map_or(0.0, |(_, fps)| *fps) } else { 0.0 };
        #[cfg(not(windows))]
        let fps_of = |id: u64| {
            let got = fps_of(id);
            let real = st.captures.iter().find(|c| c.id == id).map_or(0, |c| crate::lincap::source_fps(c.monitor));
            if real > 0 && st.running { got.min(real as f64) } else { got }
        };
        let mons = win::monitors();
        let captures: Vec<CaptureStatus> = st
            .captures
            .iter()
            .map(|c| CaptureStatus {
                monitor: c.monitor,
                name: mons.get(c.monitor as usize).map(|m| m.name.clone()).unwrap_or_default(),
                width: c.status.width,
                height: c.status.height,
                fps: c.status.fps,
                fps_actual: fps_of(c.id),
                buffer_secs: c.buffer_secs.min((c.max_secs - 5.0).max(0.0)),
                buffer_max: (c.max_secs - 5.0).max(0.0),
                error: c.status.error.clone(),
                primary: c.primary,
            })
            .collect();
        let settings = self.settings();
        let (capture_mode, capture_target) = crate::capmode::status_of(&settings, st.running, &st.captures);
        let game_audio = crate::procaudio::global();
        let (game_ram, game_disk) = game_audio.bytes();
        let (app_ram, app_disk) = crate::appaudio::bytes();
        let (rest_ram, rest_disk) = crate::split::bytes();
        let (game_ram, game_disk) = (game_ram + app_ram + rest_ram, game_disk + app_disk + rest_disk);
        let buffer_bytes = st.video_bytes + st.audio_bytes + game_ram as u64;
        Status {
            recording: st.running,
            encoder: st.status.encoder,
            method: st.status.method,
            width: st.status.width,
            height: st.status.height,
            fps: st.status.fps,
            fps_actual: st.captures.first().map_or(0.0, |c| fps_of(c.id)),
            buffer_secs: st.buffer_secs.min((st.max_secs - 5.0).max(0.0)),
            buffer_max: (st.max_secs - 5.0).max(0.0),
            buffer_bytes,
            buffer_disk_bytes: st.video_disk_bytes + st.audio_disk_bytes + game_disk as u64,
            cpu_pct: s.cpu_pct,
            ram_app: mem.own.saturating_sub(buffer_bytes),
            ram_ffmpeg: mem.tools,
            ram_window: mem.window,
            ram_total: mem.total(),
            max_mbps: st.status.maxrate as f64 / 1e6,
            error: st.status.error,
            encoder_note: crate::recorder::encoder_note(&settings.language),
            keys_hidden_in: crate::keyblock::game(),
            game: self.playing.lock().unwrap().as_ref().map(|p| p.name.clone()).unwrap_or_default(),
            session_game: crate::gametray::session().0,
            session_start: crate::gametray::session().1,
            game_audio: game_audio.status(),
            app_audio: crate::appaudio::statuses(),
            border: if st.running { st.status.border.clone() } else { String::new() },
            captures,
            capture_mode,
            capture_target,
            capture_why: crate::capmode::why_of(&settings, st.running),
        }
    }

    pub fn emit<T: Serialize + Clone>(&self, event: &str, payload: T) {
        use tauri::Emitter;
        if let Some(app) = self.app.get() {
            let _ = app.emit(event, payload);
        }
    }

    pub(crate) fn toast(&self, title: &str, sub: &str) {
        util::log(&if sub.is_empty() { format!("notice: {title}") } else { format!("notice: {title}: {sub}") });
    }

    pub fn clip(self: &Arc<Self>, seconds: u32, monitor: i32) {
        let core = self.clone();
        thread::spawn(move || {
            if let Err(e) = core.clip_blocking(seconds, monitor) {
                core.emit("clip-failed", e);
            }
        });
    }

    /// Waits for clips that are still being written, so quitting right after the hotkey keeps them.
    pub fn finish_clips(&self, wait: std::time::Duration) {
        let until = std::time::Instant::now() + wait;
        while self.writing.load(Ordering::SeqCst) > 0 && std::time::Instant::now() < until {
            thread::sleep(std::time::Duration::from_millis(50));
        }
    }

    pub fn clip_blocking(self: &Arc<Self>, seconds: u32, monitor: i32) -> Result<ClipMeta, String> {
        self.writing.fetch_add(1, Ordering::SeqCst);
        let saved = self.save_clip(seconds, monitor);
        self.writing.fetch_sub(1, Ordering::SeqCst);
        if saved.is_err() {
            crate::sound::play_failed(&self.settings());
        }
        saved
    }

    /// Says once that a program's sound could not be captured on its own, and again only after that ended.
    fn tell_not_separated(&self, game: Option<&str>) {
        static TOLD: Mutex<Vec<String>> = Mutex::new(Vec::new());
        let failed = |status: &str| status == "failed" || status == "blocked";
        let apps = crate::appaudio::wanted(&self.settings());
        let statuses = crate::appaudio::statuses();
        let game = game.filter(|_| failed(&crate::procaudio::global().status())).map(|g| (format!("game {g}"), String::new()));
        let apps = apps.into_iter().filter(|a| statuses.get(&a.id).is_some_and(|x| failed(x))).map(|a| (a.id, a.name));
        let now: Vec<(String, String)> = game.into_iter().chain(apps).collect();
        let before = std::mem::replace(&mut *TOLD.lock().unwrap_or_else(|e| e.into_inner()), now.iter().map(|n| n.0.clone()).collect());
        if let Some((_, name)) = now.into_iter().find(|n| !before.contains(&n.0)) {
            self.emit("audio-not-separated", name);
        }
    }

    fn save_clip(self: &Arc<Self>, seconds: u32, monitor: i32) -> Result<ClipMeta, String> {
        let s = self.settings();
        let game_mode = crate::capmode::game_mode(&s);
        let count = win::monitors().len();
        let mon = resolve_monitor(&s, monitor, count);
        let primary = mon == capture_monitor(&s, count);
        let game = self.game_now();
        if !self.rec.is_running() {
            self.toast("Clipping is paused", "Resume clipping to save clips");
            return Err("Clipping is paused".into());
        }
        let game_clip = game_mode && primary;
        let waiting = game_clip && !self.rec.game_capturing();
        let snapped = if game_clip { self.rec.snapshot_game(seconds as f64) } else { self.rec.snapshot(seconds as f64, if primary { None } else { Some(mon) }) };
        if waiting && !snapped.as_ref().is_ok_and(|v| crate::capmode::enough_to_clip(&v.0.segments, seconds as f64)) {
            let why = crate::capmode::why_of(&s, true);
            if !why.game.is_empty() && ["paused_away", "minimized", "hidden", "waiting_window"].contains(&why.code.as_str()) {
                util::log(&format!("clip {seconds}s: {} is not recorded right now ({}) and nothing in the buffer for that time", why.game, why.line()));
                self.toast("The game is not recorded right now", "Glint records it while it is in front");
                return Err("The game is not recorded right now".into());
            }
            util::log(&format!("clip {seconds}s: no game is running (game mode) and nothing in the buffer for that time"));
            self.toast("No game is running", "Glint records the game as soon as one starts");
            return Err("No game is running".into());
        }
        let (snap, desk, mic, cfg) = match snapped {
            Ok(v) => v,
            Err(e) => {
                util::log(&format!("clip {seconds}s of {}: nothing to save: {e}", win::monitor_text(&win::monitors(), mon)));
                self.toast("Nothing to clip yet", &e);
                return Err(e);
            }
        };
        crate::sound::play_for(&s, crate::sound::Which::Clip);
        let mon = cfg.monitor;
        let split = crate::split::on(&s);
        if let Some(&(from, to)) = snap.segments.last().filter(|_| crate::split::lag() > 0.0) {
            // The programs' last moment arrives after Desktop's.
            let left = to + crate::split::lag() + 0.03 - util::now_secs();
            thread::sleep(std::time::Duration::from_secs_f64(left.clamp(0.0, 0.15)));
            let from = from.max(to - 20.0);
            if crate::split::unaligned() {
                if let (Some(near), _) = self.rec.audio_parts(from, to) {
                    crate::split::align(&near, &[(from, to)]);
                }
            }
        }
        let game_pcm = if s.game_audio || split || game_clip { crate::procaudio::global().plan(&snap.segments).map(crate::audio::Plan::read) } else { None };
        let no_desktop = crate::capmode::game_only(&s);
        let game_audio = crate::procaudio::global();
        let game_silent = game_pcm.as_ref().and_then(clip::peak_db).map_or(true, |db| db <= crate::tracks::SILENT_DB);
        let desk_stands_in = no_desktop && game_clip && game_silent && game_audio.sound_blocked() && desk.as_ref().is_some_and(|p| !p.data.is_empty());
        if desk_stands_in {
            util::log("clip audio: the game's own sound could not be captured, so this GAME mode clip keeps the desktop's sound");
        }
        let desk = if no_desktop && !desk_stands_in { None } else { desk };
        let game_only = no_desktop && game_clip && !desk_stands_in;
        let apps = crate::appaudio::plans(&snap.segments);
        let (game_other_output, game_who) = (game_audio.on_other_output(&snap.segments), game_audio.who(&snap.segments));
        let segs = snap.segments.clone();
        let cap = clip::Capture { snap, desk, mic, game: game_pcm, game_other_output, game_who, apps, rest: split.then(|| crate::split::for_clip(&segs)), width: cfg.width, height: cfg.height, fps: cfg.fps };
        let started = std::time::Instant::now();
        match clip::write_quick(&s, cap, &game, game_only) {
            Ok(meta) => {
                let listening_to = Some(game_audio.listening_to()).filter(|t| !t.is_empty()).unwrap_or_else(|| "none".into());
                util::log(&format!("clip {seconds}s of {}: saved {:.1}s, {:.1} MB in {} ms -> {}; game audio target {listening_to}", win::monitor_text(&win::monitors(), mon), meta.duration, meta.size as f64 / 1e6, started.elapsed().as_millis(), meta.path));
                crate::import::set_thumb_pending(&meta.id, true);
                {
                    let mut lib = self.lib.lock().unwrap();
                    lib.add(meta.clone());
                    // Also in the middle of a long import or move, which holds saves back.
                    lib.save_due(true);
                }
                self.emit("clips-changed", meta.id.clone());
                if crate::cfa::is_kept(&meta.path) {
                    self.toast("Clip saved", crate::cfa::KEPT);
                    self.emit("cfa-blocked", ());
                } else {
                    self.toast("Clip saved", &meta.game);
                }
                self.tell_not_separated((s.game_audio || split || game_clip).then_some(game.as_str()));
                let (core, id, path, duration, ffmpeg_path) = (self.clone(), meta.id.clone(), PathBuf::from(&meta.path), meta.duration, s.ffmpeg_path.clone());
                std::thread::spawn(move || {
                    let _ = util::flush_file(&path);
                    let thumb = util::find_exe(&ffmpeg_path, "ffmpeg").map(|f| crate::library::make_thumb(&f, &path, &id, crate::library::thumb_at(duration))).unwrap_or_default();
                    crate::import::set_thumb_pending(&id, false);
                    if !thumb.is_empty() {
                        let listed = core.lib.lock().unwrap().update(&id, |c| c.thumb = thumb.clone()).is_some();
                        if listed {
                            core.emit("clips-changed", id);
                        } else {
                            let _ = std::fs::remove_file(&thumb);
                        }
                    }
                });
                Ok(meta)
            }
            Err(e) => {
                util::log(&format!("clip {seconds}s of {}: failed: {e}", win::monitor_text(&win::monitors(), mon)));
                self.toast("Clip failed", &e);
                if e == crate::cfa::BLOCKED {
                    self.emit("cfa-blocked", ());
                }
                Err(e)
            }
        }
    }

    /// Opens the window with this clip in its editor.
    pub fn edit_now(&self, id: String) {
        *self.pending_edit.lock().unwrap() = Some(id);
        if let Some(app) = self.app.get() {
            crate::app::show_main(app);
        }
        self.emit("edit-last", ());
    }

    pub fn take_pending_edit(&self) -> Option<String> {
        self.pending_edit.lock().unwrap().take()
    }

    pub fn take_pending_page(&self) -> Option<String> {
        self.pending_page.lock().unwrap().take()
    }

    fn unpoison(&self) {
        self.settings.clear_poison();
        self.lib.clear_poison();
        self.sample.clear_poison();
        self.last_hotkey.clear_poison();
        self.pending_edit.clear_poison();
        self.pending_page.clear_poison();
        self.games.clear_poison();
        self.playing.clear_poison();
        self.clip_pause.clear_poison();
    }

    /// False when `turn` panicked: that costs this one turn and leaves no lock behind.
    pub fn watch_guarded(&self, turn: impl FnOnce()) -> bool {
        let went = crate::recend::guarded(turn).is_ok();
        if !went {
            self.unpoison();
        }
        went
    }

    pub fn hotkey_guarded(&self, act: impl FnOnce()) {
        if std::panic::catch_unwind(std::panic::AssertUnwindSafe(act)).is_err() {
            util::log("hotkeys: the last keybind failed inside Glint; the keybinds go on");
            self.unpoison();
        }
    }

    pub fn on_hotkey(self: &Arc<Self>, id: &str) {
        if let Some(id) = id.strip_prefix("up:") {
            let action = self.settings.lock().unwrap().keybinds.iter().find(|k| k.id == id).map(|k| k.action.clone());
            if let Some(a) = action.filter(|a| a.starts_with("plugin:")) {
                crate::plugins::fire_up(self, &a);
            }
            return;
        }
        let held = id.strip_prefix("held:");
        let bind = self.settings.lock().unwrap().keybinds.iter().find(|k| k.id == held.unwrap_or(id)).cloned();
        let Some(mut b) = bind else { return };
        if let Some(second) = b.held() {
            let pressed_ago = self.settings.lock().unwrap().clip_hold_ms.div_ceil(1000);
            if held.is_some() {
                b = second;
            }
            b.seconds += pressed_ago;
        } else if held.is_some() {
            return;
        }
        {
            let mut last = self.last_hotkey.lock().unwrap();
            let now = std::time::Instant::now();
            if last.get(id).is_some_and(|at| crate::presses::too_soon(&b.action, crate::plugins::is_held(&b.action), now.duration_since(*at))) {
                return;
            }
            last.insert(id.to_string(), now);
        }
        if b.action == "clip" {
            let s = self.settings();
            util::log(&format!("hotkey {} -> clip {}s of {}", id, b.seconds, clip_target_text(&s, &win::monitors(), b.monitor)));
        } else {
            util::log(&format!("hotkey {} -> {} {}s (monitor {}{})", id, b.action, b.seconds, b.monitor, if b.monitor_id.is_empty() { String::new() } else { format!(", {}", b.monitor_id) }));
        }
        match b.action.as_str() {
            "clip" => self.clip(b.seconds, b.monitor),
            "toggle" => {
                self.toggle_recording();
                let on = self.rec.is_running();
                self.toast(if on { "Clipping resumed" } else { "Clipping paused" }, if on { "Replay buffer is filling" } else { "Replay buffer cleared" });
                self.emit("status-changed", ());
            }
            a if a.starts_with("plugin:") => crate::plugins::fire(self, a),
            "show" => {
                if let Some(app) = self.app.get() {
                    crate::app::show_main(app);
                }
            }
            "tray" => {
                if let Some(app) = self.app.get() {
                    let hidden = crate::app::tray_toggle(app);
                    util::log(if hidden { "hotkey: the window went to the tray" } else { "hotkey: the window came back from the tray" });
                }
            }
            "library" | "editor" | "settings" => {
                *self.pending_page.lock().unwrap() = Some(b.action.clone());
                if let Some(app) = self.app.get() {
                    crate::app::show_main(app);
                }
                self.emit("go-page", ());
            }
            "favorite" => {
                let newest = self.lib.lock().unwrap().visible().into_iter().max_by_key(|c| c.created).map(|c| c.id);
                let Some(id) = newest else {
                    self.toast("No clip to favorite yet", "Save a clip first");
                    return;
                };
                self.lib.lock().unwrap().update(&id, |c| c.favorite = true);
                self.emit("clips-changed", String::new());
            }
            "screenshot" => {
                let core = self.clone();
                let monitor = b.monitor;
                thread::spawn(move || {
                    if let Ok(meta) = crate::screenshot::take(&core, monitor, true) {
                        crate::shotpop::show(&core, &meta);
                    }
                });
            }
            "record" if !crate::longrec::recording() && scene_recording(&self.settings()) => {
                if crate::live::recording() {
                    crate::live::stopped_by_key();
                } else {
                    crate::sound::play_for(&self.settings(), crate::sound::Which::RecStart);
                }
                crate::plugins::fire(self, "plugin:recording:record");
            }
            "record-marker" if !crate::longrec::recording() && scene_recording(&self.settings()) => {
                crate::plugins::fire(self, "plugin:recording:marker");
            }
            "record" if crate::longrec::recording() => {
                crate::longrec::stop(self);
                crate::sound::play_for(&self.settings(), crate::sound::Which::RecStop);
                self.toast("Recording stopped", "Saving the file");
            }
            "record" => {
                let core = self.clone();
                thread::spawn(move || {
                    let s = core.settings();
                    crate::sound::play_for(&s, crate::sound::Which::RecStart);
                    if s.rec_sound {
                        thread::sleep(crate::sound::REC_START_HEARD);
                    }
                    match crate::longrec::start(&core) {
                        Ok(_) => core.toast("Recording", "Press the key again to stop"),
                        Err(e) => {
                            crate::recend::by_itself(&s);
                            core.toast("Could not record", &e);
                        }
                    }
                });
            }
            "record-marker" => match crate::longrec::marker(self) {
                Ok(n) => self.toast("Marker added", &format!("#{n}")),
                Err(e) => self.toast("No marker added", &e),
            },
            "record-pause" => match crate::longrec::pause(self) {
                Ok(v) if v["paused"] == true => self.toast("Recording paused", "Press the key again to resume"),
                Ok(_) => self.toast("Recording resumed", ""),
                Err(e) => self.toast("Not paused", &e),
            },
            "record-split" => match crate::longrec::split(self) {
                Ok(_) => self.toast("Recording split", "It goes on in a new file"),
                Err(e) => self.toast("Not split", &e),
            },
            "folder" => {
                if let Err(e) = crate::app::open_clips_folder(&self.settings()) {
                    util::log(&format!("hotkey: the clips folder did not open: {e}"));
                }
            }
            "edit" => {
                let newest = self.lib.lock().unwrap().visible().into_iter().filter(|c| library::refuse_gif(c).is_ok()).max_by_key(|c| c.created).map(|c| c.id);
                let Some(id) = newest else {
                    self.toast("No clip to edit yet", "Save a clip first");
                    return;
                };
                self.edit_now(id);
            }
            "monitor" => {
                let mons = win::monitors();
                if mons.len() < 2 {
                    return;
                }
                let mut s = self.settings();
                let cur = capture_monitor(&s, mons.len());
                let to = if b.monitor >= 0 && (b.monitor as usize) < mons.len() { b.monitor as u32 } else { (cur + 1) % mons.len() as u32 };
                if to != cur {
                    s.monitor = to;
                    self.apply_settings(s);
                    util::log(&format!("capture monitor: {} -> {}", win::monitor_text(&mons, cur), win::monitor_text(&mons, to)));
                }
                let m = &mons[to as usize];
                self.toast("Capture monitor", &format!("Monitor {} · {}×{}", m.index + 1, m.width, m.height));
                self.emit("settings-changed", ());
                self.emit("status-changed", ());
            }
            _ => {}
        }
    }

    /// Reads the files again that another program held at the start.
    pub fn read_held(&self) {
        self.settings_again();
        self.games.lock().unwrap().read_again();
        let root = PathBuf::from(self.settings().clips_dir);
        let used: std::collections::BTreeSet<String> = {
            let mut lib = self.lib.lock().unwrap();
            if !lib.unread || Library::held() || !lib.take_over(&root) {
                return;
            }
            util::log(&format!("library: library.json could be read now, {} clips", lib.clips.len()));
            lib.clips.iter().map(|c| c.game.clone()).collect()
        };
        for name in &used {
            self.games.lock().unwrap().note(name, "");
        }
        self.emit("clips-changed", ());
    }

    fn settings_again(&self) {
        if self.settings.lock().unwrap().unread != Unread::Held || Settings::held() {
            return;
        }
        let new = Settings::load();
        let old = {
            let mut cur = self.settings.lock().unwrap();
            if new.unread == Unread::Held || cur.unread != Unread::Held {
                return;
            }
            std::mem::replace(&mut *cur, new.clone())
        };
        util::log(&format!("settings: settings.json could be opened now ({:?})", new.unread));
        self.put_to_use(&old, &new);
        self.emit("settings-changed", ());
    }

    pub fn apply_settings(&self, mut new: Settings) {
        if new.unread == Unread::Held {
            self.settings_again();
            let now = self.settings.lock().unwrap().unread;
            if now == Unread::No {
                // Made from the defaults, so the user's own settings win, and the window has to hear of them.
                self.emit("settings-changed", ());
                return;
            }
            new.unread = now;
        }
        if new.unread == Unread::Damaged {
            new.unread = Unread::No;
        }
        {
            let ids = win::monitor_ids();
            let old = self.settings.lock().unwrap().clone();
            new.name_monitors(&old, &ids);
        }
        for k in &mut new.keybinds {
            k.seconds = k.seconds.clamp(5, 3600);
            k.hold_seconds = k.hold_seconds.clamp(5, 3600);
            if k.id.is_empty() {
                k.id = util::new_id();
            }
        }
        let was_due = Settings::is_due();
        let old = {
            let mut cur = self.settings.lock().unwrap();
            let old = std::mem::replace(&mut *cur, new.clone());
            new.save();
            old
        };
        if Settings::is_due() && !was_due {
            self.emit("settings-not-saved", ());
        }
        self.put_to_use(&old, &new);
    }

    fn put_to_use(&self, old: &Settings, new: &Settings) {
        util::set_export_priority(&new.export_priority);
        hotkeys::set_binds(&new.keybinds);
        hotkeys::set_clip_press(&new.clip_press, new.clip_hold_ms);
        crate::audio::set_devices(&new.desktop_device, &new.mic_device);
        crate::audio::set_gains(new.desktop_gain_db, new.mic_gain_db, new.game_gain_db);
        crate::audio::set_mic_mono(new.mic_mono);
        crate::appaudio::set_gains(new);
        let sounds = |s: &Settings| [crate::sound::Which::Clip, crate::sound::Which::Shot].map(|w| crate::sound::Spec::of(s, w, false));
        if (new.sound_name == "custom" || new.shot_sound_name == "custom") && (sounds(new) != sounds(old) || new.ffmpeg_path != old.ffmpeg_path) {
            let s = new.clone();
            std::thread::spawn(move || crate::sound::warm_all(&s));
        }
        if new.autostart != old.autostart {
            set_autostart(new.autostart);
        }
        if crate::capmode::marks_changed(old, new) {
            if old.capture_mode != new.capture_mode && self.rec.is_running() {
                self.rec.drop_game();
            }
            self.track_game();
        }
        if self.rec.is_running() {
            let cfgs = capture_cfgs(new);
            if cfgs.is_empty() && old.capture_mode != new.capture_mode {
                self.rec.stop();
                self.rec.wait();
            } else if self.rec.current_cfgs() != cfgs {
                self.rec.start(cfgs);
            }
        }
        if new.game_audio != old.game_audio || self.rec.is_running() {
            self.sync_game_audio();
        }
    }

    pub fn blur_clip(self: &Arc<Self>, id: String, drop_source: bool, look: Option<crate::editor::Color>) -> Result<(), String> {
        crate::jobs::enqueue_blur(self, id, drop_source, look).map(|_| ())
    }

    /// Gives what kept it from looking. Without the refresh, a file that the user renamed or moved
    /// would be listed as a new clip.
    pub fn rescan(&self) -> Option<&'static str> {
        self.read_held();
        if self.lib.lock().unwrap().unread {
            return Some(library::UNREAD);
        }
        if !self.refresh() {
            return Some(library::STILL_MOVING);
        }
        self.list_new(None);
        None
    }

    /// `Library::refresh`. False while clips are moved: it would take a file for lost, or one that
    /// has its name in between for renamed.
    fn refresh(&self) -> bool {
        let Ok(_moving) = library::moving() else { return false };
        let root = PathBuf::from(self.settings().clips_dir);
        let mut lib = self.lib.lock().unwrap();
        if lib.refresh(&root) {
            lib.save();
        }
        true
    }

    /// Lists the videos, GIFs and screenshots of the clips folder that are not in the library: all
    /// of them, or the ones that came there in `span` (unix ms). False when some could not be looked at.
    fn list_new(&self, span: Option<(u64, u64)>) -> (usize, bool) {
        let s = self.settings();
        let Some(ffmpeg) = util::find_exe(&s.ffmpeg_path, "ffmpeg") else { return (0, false) };
        let root = PathBuf::from(&s.clips_dir);
        let mut complete = true;
        let (known, twins) = {
            let lib = self.lib.lock().unwrap();
            let known: std::collections::HashSet<String> = lib.clips.iter().map(|c| c.path.to_lowercase()).collect();
            let mut twins: HashMap<(String, u64), Vec<PathBuf>> = HashMap::new();
            for c in lib.clips.iter().filter(|c| c.size > 0) {
                let path = PathBuf::from(&c.path);
                twins.entry((library::file_name(&path).to_lowercase(), c.size)).or_default().push(path);
            }
            (known, twins)
        };
        let mut added = 0;
        let mut batch = Some(library::batch(&self.lib));
        let mut since = (0usize, std::time::Instant::now());
        let mut dirs = vec![(root.clone(), String::new())];
        dirs.extend(self.folders().into_iter().map(|f| (root.join(&f), f)));
        let kept = crate::cfa::kept_dir();
        let in_root = dirs.len();
        if kept.is_dir() && !same_path(&kept, &root) && !in_clips_dir(&root, &kept.to_string_lossy()) {
            dirs.push((kept, String::new()));
        }
        let (search, due) = (span.is_some(), span);
        for (i, (dir, folder)) in dirs.into_iter().enumerate() {
            // Only Glint puts files in its own folder, so whatever is not listed there is a lost clip.
            let span = span.filter(|_| i < in_root);
            let Ok(rd) = std::fs::read_dir(&dir) else {
                complete &= i >= in_root;
                continue;
            };
            for entry in rd {
                let Ok(entry) = entry else {
                    complete = false;
                    continue;
                };
                let p = entry.path();
                if crate::jobs::is_blur_work(&p) && !known.contains(&p.to_string_lossy().to_lowercase()) {
                    let old = due.is_some_and(|(_, started)| entry.metadata().ok().and_then(|m| library::arrived_ms(&m)).is_some_and(|at| at < started));
                    if old && !self.jobs.blur_running() && std::fs::remove_file(&p).is_ok() {
                        util::log(&format!("library: removed {}, a Blur render that never finished", p.display()));
                    }
                    continue;
                }
                if let Some((_, started)) = span.filter(|_| util::part_of(&p).is_some()) {
                    let old = entry.metadata().ok().and_then(|m| library::arrived_ms(&m)).is_some_and(|at| at < started);
                    if old && self.lib.lock().unwrap().left_over(&p) {
                        util::log(&format!("library: removed {}, half a copy of a clip that is whole", p.display()));
                        let _ = std::fs::remove_file(&p);
                    }
                    continue;
                }
                let is_video = library::is_video_path(&p);
                let is_gif = library::is_gif_path(&p);
                let is_shot = crate::screenshot::is_shot_path(&p);
                if !(is_video || is_gif || is_shot) || !p.is_file() || known.contains(&p.to_string_lossy().to_lowercase()) {
                    continue;
                }
                // The folder's own note of the size is only right once the writer has closed the file, which a
                // recording that a power cut ended never was. A rescan has to leave out what is being recorded.
                let Ok(md) = (if search { std::fs::metadata(&p) } else { entry.metadata() }) else {
                    complete = false;
                    continue;
                };
                let written = library::modified_ms(&md);
                // An empty file is one that is being made right now (`clip::reserve_path`).
                if md.len() == 0 || span.is_some_and(|(from, to)| library::arrived_ms(&md).map_or(true, |at| at < from || at > to)) {
                    continue;
                }
                // Not every clip twice when the clips folder was copied, or can be reached over a link too.
                let twin = twins.get(&(library::file_name(&p).to_lowercase(), md.len()));
                if twin.is_some_and(|listed| search || listed.iter().any(|l| util::same_file(l, &p))) {
                    continue;
                }
                let title = p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
                let mut meta = library::register(&ffmpeg, &p, &title, "Imported", if is_gif { "gif" } else if is_shot { crate::screenshot::KIND } else { "import" });
                if is_gif || is_shot {
                    meta.audio_tracks = 0;
                }
                if is_shot {
                    meta.duration = 0.0;
                    meta.fps = 0;
                }
                if search && meta.width == 0 {
                    util::log(&format!("library: {} is not listed, it cannot be read as a video", p.display()));
                    library::remove_thumb(&meta.thumb);
                    complete = false;
                    continue;
                }
                meta.folder = folder.clone();
                meta.moved_out = i >= in_root;
                meta.created = written.unwrap_or(meta.created);
                {
                    let mut lib = self.lib.lock().unwrap();
                    if lib.lists(&meta.path) || lib.being_moved(&meta.path) || !p.is_file() {
                        library::remove_thumb(&meta.thumb);
                        continue;
                    }
                    lib.add(meta);
                }
                added += 1;
                since.0 += 1;
                if since.0 >= 25 || since.1.elapsed() >= std::time::Duration::from_secs(5) {
                    drop(batch.take());
                    batch = Some(library::batch(&self.lib));
                    since = (0, std::time::Instant::now());
                }
            }
        }
        // The folders are only known while the clips folder is there.
        let names = Some(self.folders()).filter(|_| span.is_none() && std::fs::read_dir(&root).is_ok());
        let mut lib = self.lib.lock().unwrap();
        let mut changed = false;
        for c in lib.clips.iter_mut().filter(|c| !c.draft && c.kind != "gif" && library::is_gif_path(Path::new(&c.path))) {
            c.kind = "gif".into();
            changed = true;
        }
        for c in lib.clips.iter_mut().filter(|c| !c.draft && c.kind != crate::screenshot::KIND && crate::screenshot::is_shot_path(Path::new(&c.path))) {
            c.kind = crate::screenshot::KIND.into();
            changed = true;
        }
        for c in lib.clips.iter_mut().filter(|c| !c.draft) {
            let f = if in_clips_dir(&root, &c.path) {
                folder_of(&root, &c.path)
            } else {
                match &names {
                    Some(names) => names.iter().find(|n| n.eq_ignore_ascii_case(&c.folder)).cloned().unwrap_or_default(),
                    None => continue,
                }
            };
            if c.folder != f {
                c.folder = f;
                changed = true;
            }
        }
        if changed {
            lib.save();
        }
        (added, complete)
    }

    /// Once per start: lists the clips whose file was saved but that never got into library.json (a
    /// crash, a power cut, a full disk). Older files that are not listed were there before and stay out.
    /// While the clips folder cannot be read the search stays due (`Library::search`).
    pub fn find_unlisted(&self) -> usize {
        let span = {
            let mut lib = self.lib.lock().unwrap();
            if lib.unread { None } else { lib.search.take() }
        };
        let Some(span) = span else { return 0 };
        let s = self.settings();
        if let Some(old) = crate::cfa::old_kept_dir().filter(|_| s.unread == Unread::No) {
            self.move_kept(&old, &crate::cfa::kept_dir());
        }
        let ready = util::find_exe(&s.ffmpeg_path, "ffmpeg").filter(|_| s.unread == Unread::No && std::fs::read_dir(&s.clips_dir).is_ok());
        // The start could not see the files of a clips folder that was away.
        let Some(ffmpeg) = ready.filter(|_| self.refresh()) else {
            self.lib.lock().unwrap().search = Some(span);
            return 0;
        };
        crate::cfa::rescue_staged(&ffmpeg, span.1, &|name, size| {
            let lib = self.lib.lock().unwrap();
            lib.clips.iter().any(|c| c.size == size && library::file_name(Path::new(&c.path)).eq_ignore_ascii_case(name) && Path::new(&c.path).is_file())
        });
        let (found, complete) = self.list_new(Some(span));
        if found > 0 {
            util::log(&format!("library: {found} clips found in the clips folder that were not listed"));
        }
        if complete {
            self.lib.lock().unwrap().note_searched(span.1, Path::new(&s.clips_dir));
        }
        found
    }

    /// Up to Glint 2.5 the clips that Windows kept out of the clips folder were in a folder that
    /// removing Glint deletes.
    pub fn move_kept(&self, old: &Path, to: &Path) {
        // The user can have made it the clips folder, or a folder in there.
        let root = PathBuf::from(self.settings().clips_dir);
        if !old.is_dir() || same_path(old, &root) || in_clips_dir(&root, &old.to_string_lossy()) {
            return;
        }
        if let Err(e) = std::fs::create_dir_all(to) {
            util::log(&format!("library: {} could not be made: {e}", to.display()));
            return;
        }
        let Ok(_moving) = library::moving() else { return };
        for from in std::fs::read_dir(old).into_iter().flatten().flatten().map(|e| e.path()).filter(|p| p.is_file()) {
            let [stem, ext] = [from.file_stem(), from.extension()].map(|n| n.map(|n| n.to_string_lossy().into_owned()).unwrap_or_default());
            let dest = util::unique_path(to, &stem, &ext);
            let path = from.to_string_lossy().into_owned();
            let id = self.lib.lock().unwrap().clips.iter().find(|c| c.path.eq_ignore_ascii_case(&path)).map(|c| c.id.clone());
            if let Some(id) = &id {
                if self.lib.lock().unwrap().note_moves(&[(id.as_str(), vec![dest.as_path()])]).is_err() {
                    return;
                }
            }
            match util::move_new(&from, &dest) {
                Ok(()) => {
                    util::log(&format!("library: {path} moved to {}", dest.display()));
                    if let Some(id) = &id {
                        self.lib.lock().unwrap().update(id, |c| c.moved_to(&dest));
                        self.emit("clips-changed", String::new());
                    }
                }
                Err(e) => util::log(&format!("library: {path} could not be moved to {}: {e}", dest.display())),
            }
        }
        let _ = std::fs::remove_dir(old);
    }

    /// Puts a clip's file in the Recycle Bin and takes it off the list.
    pub fn bin_clip(&self, id: &str) -> Result<(), String> {
        let _moving = library::moving()?;
        let (meta, shared) = {
            let lib = self.lib.lock().unwrap();
            (lib.get(id).ok_or("Clip not found")?, lib.shares_file(id))
        };
        crate::longrec::let_go(&[id]);
        if !shared && !meta.cloud_only && Path::new(&meta.path).exists() {
            trash::delete(&meta.path).map_err(|e| format!("Could not move the clip to the Recycle Bin: {e}"))?;
        }
        library::remove_thumb(&meta.thumb);
        self.lib.lock().unwrap().remove(id);
        crate::shotstore::forget(id);
        Ok(())
    }

    pub fn folders(&self) -> Vec<String> {
        let mut out: Vec<String> = std::fs::read_dir(self.settings().clips_dir)
            .into_iter()
            .flatten()
            .flatten()
            .filter(is_folder)
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| !n.starts_with('.'))
            .collect();
        out.sort_by_key(|n| n.to_lowercase());
        out
    }

    fn has_folder(&self, name: &str) -> bool {
        self.folders().iter().any(|f| f.eq_ignore_ascii_case(name))
    }

    pub fn create_folder(&self, name: &str) -> Result<String, String> {
        let name = folder_name(name)?;
        let root = PathBuf::from(self.settings().clips_dir);
        let dir = root.join(&name);
        if dir.exists() || folder_taken(&root, &name, "") {
            return Err(format!("A folder named \"{name}\" already exists"));
        }
        std::fs::create_dir_all(&dir).map_err(|e| format!("Could not create the folder: {e}"))?;
        Ok(name)
    }

    pub fn rename_folder(&self, from: &str, to: &str) -> Result<String, String> {
        let to = folder_name(to)?;
        let root = PathBuf::from(self.settings().clips_dir);
        let (old, new) = (root.join(from), root.join(&to));
        if !self.has_folder(from) {
            return Err("That folder no longer exists".into());
        }
        // A change of letter case only is the same directory on Windows: rename it anyway.
        if (new.exists() || folder_taken(&root, &to, from)) && !from.eq_ignore_ascii_case(&to) {
            return Err(format!("A folder named \"{to}\" already exists"));
        }
        let _moving = library::moving()?;
        {
            let mut lib = self.lib.lock().unwrap();
            let moves: Vec<(String, PathBuf)> = lib.clips.iter().filter_map(|c| Some((c.id.clone(), new.join(path_under(Path::new(&c.path), &old)?)))).collect();
            lib.note_moves(&moves.iter().map(|(id, to)| (id.as_str(), vec![to.as_path()])).collect::<Vec<_>>())?;
        }
        std::fs::rename(&old, &new).map_err(|e| format!("Could not rename the folder: {e}"))?;
        let mut lib = self.lib.lock().unwrap();
        for c in lib.all_mut().filter(|c| !c.draft) {
            if let Some(rest) = path_under(Path::new(&c.path), &old) {
                c.moved_to(&new.join(rest));
            }
            if c.folder.eq_ignore_ascii_case(from) {
                c.folder = to.clone();
            }
        }
        lib.save();
        drop(lib);
        let mut s = self.settings.lock().unwrap();
        if s.carry_folder_color(from, Some(&to)) {
            s.save();
        }
        Ok(to)
    }

    pub fn delete_folder(&self, name: &str) -> Result<(), String> {
        let dir = PathBuf::from(self.settings().clips_dir).join(name);
        if !self.has_folder(name) {
            return Err("That folder no longer exists".into());
        }
        let moving = library::moving()?;
        let ids: Vec<String> = {
            let mut lib = self.lib.lock().unwrap();
            let (gone, here): (Vec<&mut ClipMeta>, Vec<&mut ClipMeta>) = lib.clips.iter_mut().filter(|c| c.folder.eq_ignore_ascii_case(name)).partition(|c| !Path::new(&c.path).is_file());
            let ids = here.into_iter().map(|c| c.id.clone()).collect();
            gone.into_iter().for_each(|c| c.folder.clear());
            ids
        };
        self.move_clips_held(&moving, &ids, "")?;
        std::fs::remove_dir(&dir).map_err(|_| "The clips were moved out, but the folder still holds other files, so it was kept".to_string())?;
        let mut s = self.settings.lock().unwrap();
        if s.carry_folder_color(name, None) {
            s.save();
        }
        Ok(())
    }

    pub fn sort_by_game(&self) -> Result<usize, String> {
        let moving = library::moving()?;
        let loose: Vec<(String, String)> = self.lib.lock().unwrap().clips.iter().filter(|c| c.folder.is_empty()).map(|c| (c.id.clone(), util::game_folder(&c.game))).collect();
        let mut moved = 0;
        let mut failed: Vec<String> = Vec::new();
        let mut folders: Vec<&String> = loose.iter().map(|(_, f)| f).collect();
        folders.sort();
        folders.dedup();
        for folder in folders {
            let ids: Vec<String> = loose.iter().filter(|(_, f)| f == folder).map(|(id, _)| id.clone()).collect();
            match self.move_clips_held(&moving, &ids, folder) {
                Ok(n) => moved += n,
                Err(e) => failed.push(e),
            }
        }
        if failed.is_empty() { Ok(moved) } else { Err(failed.join("; ")) }
    }

    pub fn set_game(&self, ids: &[String], game: &str) -> Result<(), String> {
        let game: String = game.trim().chars().take(60).collect();
        if game.is_empty() {
            return Err("Type a game name".into());
        }
        let moving = if self.settings().game_folders { Some(library::moving()?) } else { None };
        let follow: Vec<String> = {
            let mut lib = self.lib.lock().unwrap();
            let mut follow = Vec::new();
            for c in lib.clips.iter_mut().filter(|c| !c.draft && ids.contains(&c.id)) {
                if c.folder.eq_ignore_ascii_case(&util::game_folder(&c.game)) {
                    follow.push(c.id.clone());
                }
                c.game = game.clone();
            }
            lib.save();
            follow
        };
        if let Some(moving) = moving.filter(|_| !follow.is_empty()) {
            self.move_clips_held(&moving, &follow, &util::game_folder(&game))?;
        }
        Ok(())
    }

    pub fn rename_clip(&self, id: &str, title: &str) -> Result<ClipMeta, String> {
        let title: String = title.trim().chars().take(200).collect();
        if title.is_empty() {
            return Err("Type a name for the clip".into());
        }
        if title.chars().all(|c| "<>:\"/\\|?*.".contains(c) || c.is_whitespace() || c.is_control()) {
            return Err("That name has nothing a file name can use. Use letters or digits".into());
        }
        let _moving = library::moving()?;
        let meta = self.lib.lock().unwrap().get_saved(id)?;
        if self.jobs.busy(id) {
            return Err("This clip is being rendered. Rename it when the render has finished".into());
        }
        if meta.is_theirs(Path::new(&self.settings().clips_dir)) {
            return self.lib.lock().unwrap().update(id, |c| c.title = title).ok_or_else(|| "Clip not found".into());
        }
        let src = PathBuf::from(&meta.path);
        if !src.is_file() {
            return Err("The clip's file is missing, so it cannot be renamed".into());
        }
        let dir = src.parent().map(Path::to_path_buf).unwrap_or_default();
        let ext = src.extension().map(|e| e.to_string_lossy().into_owned()).unwrap_or_else(|| "mp4".into());
        let base = util::sanitize_filename(&title);
        let same_file = |p: &Path| p.to_string_lossy().to_lowercase() == src.to_string_lossy().to_lowercase();
        let mut dest = dir.join(format!("{base}.{ext}"));
        let mut n = 2;
        while dest.exists() && !same_file(&dest) {
            dest = dir.join(format!("{base} ({n}).{ext}"));
            n += 1;
        }
        if dest.as_os_str() != src.as_os_str() {
            self.lib.lock().unwrap().note_moves(&[(id, vec![dest.as_path()])])?;
            let renamed = if same_file(&dest) { std::fs::rename(&src, &dest) } else { util::rename_new(&src, &dest) };
            renamed.map_err(|e| match e.raw_os_error() {
                Some(32) | Some(33) => "The clip is open in another program, so its file could not be renamed. Close the program (or the clip in the player) and try again".to_string(),
                Some(5) => "Windows did not allow the clip's file to be renamed (access denied)".to_string(),
                Some(2) | Some(3) => "The clip's file is missing, so it cannot be renamed".to_string(),
                _ => format!("The clip's file could not be renamed: {e}"),
            })?;
            util::log(&format!("rename clip {id}: {} -> {}", src.display(), dest.display()));
        }
        let done = self.lib.lock().unwrap().update(id, |c| {
            c.title = title;
            c.moved_to(&dest);
        });
        self.lib.lock().unwrap().claim(id);
        if done.is_none() && dest.as_os_str() != src.as_os_str() {
            let _ = util::rename_new(&dest, &src);
        }
        done.ok_or_else(|| "Clip not found".into())
    }

    pub fn replace_clips(&self, id: &str, ids: &[String], adopt: bool, expect: f64, probe: &dyn Fn(&Path) -> Option<f64>, bin: &dyn Fn(&Path) -> Result<(), String>) -> Result<Replaced, String> {
        let new = self.lib.lock().unwrap().get_saved(id)?;
        if let Err(e) = check_export(Path::new(&new.path), expect, probe) {
            util::log(&format!("replace: {id} ({}) failed its check, nothing replaced: {e}", new.path));
            return Err(e);
        }
        util::log(&format!("replace: {id} ({}) checked, replacing {ids:?}", new.path));
        util::flush_file(Path::new(&new.path)).map_err(|e| format!("The export is not safely on the disk yet: {e}"))?;
        let _once = crate::library::batch(&self.lib);
        let mut out = Replaced::default();
        let mut first: Option<ClipMeta> = None;
        let mut seen: Vec<&String> = Vec::new();
        let moving = library::moving()?;
        crate::longrec::let_go(&ids.iter().map(String::as_str).collect::<Vec<_>>());
        for (n, old) in ids.iter().enumerate() {
            if old == id || seen.contains(&old) {
                continue;
            }
            seen.push(old);
            let Ok(meta) = self.lib.lock().unwrap().get_saved(old) else { continue };
            if self.jobs.busy(old) {
                out.failed.push(format!("{}: it is being rendered", meta.title));
                continue;
            }
            let file = Path::new(&meta.path);
            if same_path(file, Path::new(&new.path)) {
                util::log(&format!("replace: {old} shares {id}'s file ({}), kept", meta.path));
                out.failed.push(format!("{}: it is the exported clip's own file", meta.title));
                continue;
            }
            let takes_over = adopt && n == 0;
            let take = |created: u64, favorite: bool| {
                self.lib.lock().unwrap().update(id, |c| {
                    c.created = created;
                    c.favorite = favorite;
                })
            };
            if takes_over {
                take(meta.created, meta.favorite);
            }
            // The original goes only once the clip that takes its place is in the saved list.
            if !self.lib.lock().unwrap().save_now() {
                if takes_over {
                    take(new.created, new.favorite);
                }
                out.failed.push(format!("{}: {}", meta.title, library::NOT_SAVED));
                continue;
            }
            if file.exists() && !self.lib.lock().unwrap().shares_file(old) {
                let mut res = bin(file);
                for _ in 0..5 {
                    if res.is_ok() {
                        break;
                    }
                    thread::sleep(std::time::Duration::from_millis(200));
                    res = bin(file);
                }
                if let Err(e) = res {
                    if takes_over {
                        take(new.created, new.favorite);
                    }
                    out.failed.push(format!("{}: {e}", meta.title));
                    continue;
                }
            }
            if !meta.thumb.is_empty() {
                let _ = std::fs::remove_file(&meta.thumb);
            }
            self.lib.lock().unwrap().remove(old);
            util::log(&format!("replace: clip {old} ({}) replaced by {id}", meta.path));
            if n == 0 {
                first = Some(meta);
            }
            out.replaced.push(old.clone());
        }
        // `rename_clip` takes it itself.
        drop(moving);
        if let (true, Some(o)) = (adopt, first) {
            if !Path::new(&new.path).is_file() {
                util::log(&format!("replace: {id}'s file {} is missing after the originals were removed", new.path));
            } else if let Err(e) = self.rename_clip(id, &o.title) {
                util::log(&format!("replace: {id} keeps its file name ({e})"));
                self.lib.lock().unwrap().update(id, |c| c.title = o.title.clone());
            }
        }
        out.clip = self.lib.lock().unwrap().get(id).unwrap_or(new);
        Ok(out)
    }

    pub fn move_clips(&self, ids: &[String], folder: &str) -> Result<usize, String> {
        self.move_clips_held(&library::moving()?, ids, folder)
    }

    fn move_clips_held(&self, _moving: &library::Moving, ids: &[String], folder: &str) -> Result<usize, String> {
        let root = PathBuf::from(self.settings().clips_dir);
        let folder = if folder.is_empty() { String::new() } else { folder_name(folder)? };
        let dest = if folder.is_empty() { root.clone() } else { root.join(&folder) };
        std::fs::create_dir_all(&dest).map_err(|e| format!("Could not create the folder: {e}"))?;
        let mut moved = 0;
        let mut failed: Vec<String> = Vec::new();
        let mut moves: Vec<(ClipMeta, PathBuf)> = Vec::new();
        let _once = crate::library::batch(&self.lib);
        for id in ids {
            let Some(meta) = self.lib.lock().unwrap().get(id) else { continue };
            let src = PathBuf::from(&meta.path);
            if meta.draft || src.parent().map(|p| same_path(p, &dest)).unwrap_or(false) {
                continue;
            }
            if !in_clips_dir(&root, &meta.path) {
                if !meta.folder.eq_ignore_ascii_case(&folder) {
                    self.lib.lock().unwrap().update(id, |c| c.folder = folder.clone());
                    moved += 1;
                }
                continue;
            }
            match self.place_for(&meta, &dest, &moves) {
                Ok(to) => moves.push((meta, to)),
                Err(e) => failed.push(e),
            }
        }
        moved += self.move_files(&moves, &mut failed, &|c| c.folder = folder.clone());
        if failed.is_empty() {
            Ok(moved)
        } else {
            Err(format!("{} of {} clips could not be moved: {}", failed.len(), ids.len(), failed.join("; ")))
        }
    }

    pub fn move_clips_to(&self, ids: &[String], dir: &str) -> Result<usize, String> {
        let dest = PathBuf::from(dir.trim());
        if !dest.is_absolute() || !dest.is_dir() {
            return Err("That folder was not found".into());
        }
        let root = PathBuf::from(self.settings().clips_dir);
        if same_path(&dest, &root) {
            return self.move_clips_real(ids, &dest, Some(""));
        }
        let probe = dest.join("x");
        if in_clips_dir(&root, &probe.to_string_lossy()) {
            let lib_folder = folder_of(&root, &probe.to_string_lossy());
            return self.move_clips_real(ids, &dest, Some(&lib_folder));
        }
        self.move_clips_real(ids, &dest, None)
    }

    fn move_clips_real(&self, ids: &[String], dest: &Path, folder: Option<&str>) -> Result<usize, String> {
        let root = PathBuf::from(self.settings().clips_dir);
        let mut moved = 0;
        let mut failed: Vec<String> = Vec::new();
        let mut moves: Vec<(ClipMeta, PathBuf)> = Vec::new();
        let refile = |c: &mut ClipMeta| {
            c.moved_out = c.kind == "import" && !in_clips_dir(&root, &c.path);
            if let Some(f) = folder {
                c.folder = f.to_string();
            }
        };
        let _moving = library::moving()?;
        let _once = crate::library::batch(&self.lib);
        for id in ids {
            let Some(meta) = self.lib.lock().unwrap().get(id) else { continue };
            if meta.draft {
                continue;
            }
            if meta.is_theirs(&root) {
                failed.push(format!("{} (it belongs to the program that recorded it; import it with a copy to move it)", meta.title));
                continue;
            }
            if Path::new(&meta.path).parent().is_some_and(|p| same_path(p, dest)) {
                self.lib.lock().unwrap().update(id, refile);
                moved += folder.is_some_and(|f| !meta.folder.eq_ignore_ascii_case(f)) as usize;
                continue;
            }
            match self.place_for(&meta, dest, &moves) {
                Ok(to) => moves.push((meta, to)),
                Err(e) => failed.push(e),
            }
        }
        moved += self.move_files(&moves, &mut failed, &refile);
        if failed.is_empty() {
            Ok(moved)
        } else {
            Err(format!("{} of {} clips could not be moved: {}", failed.len(), ids.len(), failed.join("; ")))
        }
    }

    /// A free place for the clip's file in `dest` that no other planned move takes.
    fn place_for(&self, meta: &ClipMeta, dest: &Path, planned: &[(ClipMeta, PathBuf)]) -> Result<PathBuf, String> {
        if self.jobs.busy(&meta.id) {
            return Err(format!("{} (it is being rendered)", meta.title));
        }
        let src = PathBuf::from(&meta.path);
        if !src.is_file() {
            return Err(format!("{} (its file is missing)", meta.title));
        }
        let stem = src.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "Clip".into());
        let ext = src.extension().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "mp4".into());
        Ok(util::unique_path_but(dest, &stem, &ext, |p| planned.iter().any(|(_, to)| same_path(to, p))))
    }

    fn move_files(&self, moves: &[(ClipMeta, PathBuf)], failed: &mut Vec<String>, refile: &dyn Fn(&mut ClipMeta)) -> usize {
        if moves.is_empty() {
            return 0;
        }
        let noted = self.lib.lock().unwrap().note_moves(&moves.iter().map(|(m, to)| (m.id.as_str(), vec![to.as_path()])).collect::<Vec<_>>());
        if let Err(e) = noted {
            failed.extend(moves.iter().map(|(m, _)| format!("{} ({e})", m.title)));
            return 0;
        }
        let mut moved = 0;
        for (meta, to) in moves {
            if let Err(e) = util::move_new(Path::new(&meta.path), to) {
                failed.push(format!("{} ({e})", meta.title));
                continue;
            }
            let mut lib = self.lib.lock().unwrap();
            lib.update(&meta.id, |c| {
                c.moved_to(to);
                refile(c);
            });
            lib.claim(&meta.id);
            moved += 1;
        }
        moved
    }
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct Replaced {
    pub clip: ClipMeta,
    pub replaced: Vec<String>,
    pub failed: Vec<String>,
}

fn folder_name(name: &str) -> Result<String, String> {
    if name.trim().trim_matches('.').trim().is_empty() {
        return Err("Type a folder name".into());
    }
    Ok(util::sanitize_filename(name))
}

fn folder_taken(root: &Path, name: &str, except: &str) -> bool {
    std::fs::read_dir(root).into_iter().flatten().flatten().any(|e| {
        let n = e.file_name().to_string_lossy().into_owned();
        e.path().is_dir() && n.eq_ignore_ascii_case(name) && !n.eq_ignore_ascii_case(except)
    })
}

pub const MIN_EXPORT_BYTES: u64 = 16 * 1024;

pub fn check_export(path: &Path, expect: f64, probe: &dyn Fn(&Path) -> Option<f64>) -> Result<f64, String> {
    let size = std::fs::metadata(path).ok().filter(|m| m.is_file()).map(|m| m.len()).ok_or("The exported clip's file is missing, so nothing was replaced")?;
    if size < MIN_EXPORT_BYTES {
        return Err(format!("The exported clip's file is only {size} bytes, so nothing was replaced"));
    }
    let len = probe(path).filter(|d| d.is_finite()).unwrap_or(0.0);
    if len < 0.1 {
        return Err("The exported clip could not be read back, so nothing was replaced".into());
    }
    if expect.is_finite() && expect > 0.0 {
        let room = (expect * 0.1).max(1.0);
        if len + room < expect {
            return Err(format!("The exported clip is {len:.1} s long instead of {expect:.1} s, so nothing was replaced"));
        }
    }
    Ok(len)
}

fn path_under(path: &Path, dir: &Path) -> Option<PathBuf> {
    let top = path.ancestors().skip(1).find(|a| same_path(a, dir))?;
    path.strip_prefix(top).ok().map(Path::to_path_buf)
}

pub fn in_clips_dir(clips_dir: &Path, path: &str) -> bool {
    let root = util::path_key(clips_dir);
    !root.is_empty() && util::path_key(Path::new(path)).starts_with(&format!("{root}\\"))
}

/// A folder, or a link to one, that Windows does not keep for itself (System Volume Information, $RECYCLE.BIN).
#[cfg(windows)]
fn is_folder(e: &std::fs::DirEntry) -> bool {
    use std::os::windows::fs::{FileTypeExt, MetadataExt};
    const HIDDEN_SYSTEM: u32 = 0x6;
    e.file_type().is_ok_and(|t| t.is_dir() || t.is_symlink_dir()) && e.metadata().map_or(true, |m| m.file_attributes() & HIDDEN_SYSTEM != HIDDEN_SYSTEM)
}

#[cfg(not(windows))]
fn is_folder(e: &std::fs::DirEntry) -> bool {
    e.path().is_dir()
}

pub(crate) fn folder_of(clips_dir: &Path, path: &str) -> String {
    let Some(parent) = Path::new(path).parent() else { return String::new() };
    match (parent.parent(), parent.file_name()) {
        (Some(grand), Some(name)) if same_path(grand, clips_dir) => name.to_string_lossy().into_owned(),
        _ => String::new(),
    }
}

fn scene_recording(s: &crate::settings::Settings) -> bool {
    s.plugins.get("recording").map(|v| v["rec"]["video"].as_str().unwrap_or("own") != "clips").unwrap_or(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_watch_turn_that_fails_every_time_is_tried_less_often_and_one_that_goes_as_before() {
        let secs = |goes: &[bool]| goes.iter().fold(WATCH_EVERY, |w, went| watch_again(w, *went)).as_secs();
        assert_eq!([secs(&[true]), secs(&[false]), secs(&[false; 3]), secs(&[false; 40])], [2, 4, 16, 120]);
        assert_eq!(secs(&[false, false, true]), 2);
    }
}
