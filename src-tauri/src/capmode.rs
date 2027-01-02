use crate::core::{self, Core};
use crate::gamedetect::{self, Found, Source, Why};
use crate::games::{self, Game, Marks};
use crate::recorder::{CapStats, CaptureCfg};
use crate::settings::Settings;
use crate::util;
use crate::win::{self, Monitor, WinInfo};
use serde::Serialize;
use std::sync::{Arc, Mutex, OnceLock};

pub fn game_mode(s: &Settings) -> bool {
    s.capture_mode == "game"
}

pub fn game_only(s: &Settings) -> bool {
    game_mode(s) && !s.game_desktop_audio
}

fn records_desktop(s: &Settings, game_sound_blocked: bool) -> bool {
    s.game_desktop_audio || game_sound_blocked
}

fn desktop_now(s: &Settings) -> bool {
    records_desktop(s, crate::procaudio::global().sound_blocked())
}

#[derive(Clone, Debug, PartialEq, Default)]
pub struct Target {
    pub hwnd: u64,
    pub pid: u32,
    pub exe: String,
    pub name: String,
    pub monitor: u32,
    pub width: u32,
    pub height: u32,
}

#[derive(Default)]
struct State {
    target: Option<Target>,
    pending: Option<(u64, u32, u32)>,
    silent: Option<(u64, u64, u32, std::time::Instant)>,
    last: Option<String>,
    mem: gamedetect::Memory,
    source: Option<Source>,
    why: Why,
    logged: String,
    cands: Vec<gamedetect::Cand>,
    fail_why: Vec<(u64, &'static str)>,
}

fn set_fail_why(list: &mut Vec<(u64, &'static str)>, h: u64, why: &'static str) {
    list.retain(|(x, _)| *x != h);
    list.push((h, why));
}

pub fn method_detail(s: &Settings) -> &'static str {
    let Some(f) = util::find_exe(&s.ffmpeg_path, "ffmpeg") else { return "no_ffmpeg" };
    // Linux: X11 records one window (x11grab); a Wayland desktop shares whole screens only.
    if cfg!(not(windows)) {
        return if crate::recorder::resolve_method(&f, &s.method) == "x11" { "" } else { "wayland" };
    }
    match s.method.as_str() {
        "dda" => "setting_dda",
        "wgc" => "",
        _ if !crate::recorder::has_wgc(&f) => "no_gfxcapture",
        _ if { let b = win::windows_build(); b != 0 && b < crate::polish::BORDERLESS_WGC_BUILD } => "windows10",
        _ if !crate::capture2::border_info().can_remove => "border",
        _ => "",
    }
}

#[derive(Clone, Debug, Default)]
pub struct WatchView {
    pub why: Why,
    pub source: Option<Source>,
    pub target: Option<Target>,
    pub candidates: Vec<gamedetect::Cand>,
    pub failed: Vec<u64>,
    pub exclusive: Vec<u64>,
}

pub fn watch_view() -> WatchView {
    let st = state().lock().unwrap();
    WatchView { why: st.why.clone(), source: st.source, target: st.target.clone(), candidates: st.cands.clone(), failed: st.mem.failed.clone(), exclusive: st.mem.exclusive.clone() }
}

pub const MIN_WAITING_CLIP: f64 = 1.0;

pub fn held_in_range(segments: &[(f64, f64)], secs: f64, now: f64) -> f64 {
    let from = now - secs;
    segments.iter().map(|&(a, b)| (b.min(now) - a.max(from)).max(0.0)).sum()
}

pub fn enough_to_clip(segments: &[(f64, f64)], secs: f64) -> bool {
    held_in_range(segments, secs, util::now_secs()) >= MIN_WAITING_CLIP
}

pub fn last_game() -> Option<String> {
    state().lock().unwrap().last.clone()
}

const FIRST_FRAME_SECS: u64 = 12;

fn never_delivered(silent: &mut Option<(u64, u64, u32, std::time::Instant)>, c: &CapStats, minimized: bool, now: std::time::Instant) -> bool {
    if c.window == 0 || c.frames_here > 0 || minimized {
        *silent = None;
        return false;
    }
    if c.status.pid == 0 {
        return false;
    }
    match silent {
        Some((id, w, pid, since)) if *id == c.id && *w == c.window && *pid == c.status.pid => now.duration_since(*since).as_secs() >= FIRST_FRAME_SECS,
        _ => {
            *silent = Some((c.id, c.window, c.status.pid, now));
            false
        }
    }
}

fn state() -> &'static Mutex<State> {
    static S: OnceLock<Mutex<State>> = OnceLock::new();
    S.get_or_init(|| Mutex::new(State::default()))
}

fn marks<'a>(s: &'a Settings, seen: &'a [Game]) -> Marks<'a> {
    Marks { auto: s.game_auto, pick: &s.game_pick, games: &s.game_exes, not_games: &s.not_game_exes, seen }
}

fn rules(s: &Settings) -> gamedetect::Rules {
    gamedetect::Rules {
        auto: s.game_auto,
        pick: s.game_pick.clone(),
        pick_path: s.game_pick_path.clone(),
        games: s.game_exes.clone(),
        not_games: s.not_game_exes.clone(),
        apps: s.app_sources.iter().map(|a| crate::appaudio::exe_key(&a.exe)).filter(|e| !e.is_empty()).collect(),
    }
}

static DESKTOP: Mutex<Option<gamedetect::Follow>> = Mutex::new(None);

fn found_in_desktop(core: &Core, s: &Settings) -> Option<Found> {
    note_front_affinity();
    let start_of = |pid: u32| win::process_alive(pid).then(|| win::process_started(pid));
    let mut see = || {
        let (wins, lib) = (win::windows(), gamedetect::library());
        if let Some(fg) = wins.iter().find(|w| w.foreground) {
            gamedetect::library_hint(&fg.exe, &lib);
        }
        gamedetect::Seen { wins, lib, games: core.games.lock().unwrap().list.clone() }
    };
    let mut follow = DESKTOP.lock().unwrap_or_else(|e| e.into_inner());
    follow.get_or_insert_with(Default::default).look(&rules(s), win::foreground(), gamedetect::library_scans(), clock(), &start_of, &mut see)
}

pub fn window_size(cw: u32, ch: u32, cap: u32) -> (u32, u32, bool) {
    let even = |v: u32| (v.max(2) / 2) * 2;
    if cap > 0 && cap < ch {
        let h = even(cap.max(240));
        let w = even((cw as f64 * h as f64 / ch.max(1) as f64).round() as u32);
        (w, h, true)
    } else {
        (even(cw), even(ch), false)
    }
}

pub fn cfg_for(s: &Settings, t: &Target, m: &Monitor, window: bool) -> CaptureCfg {
    let mut c = core::capture_cfg_for(s, m, s.max_clip_secs());
    c.desktop_audio = desktop_now(s);
    if window && t.hwnd != 0 && t.width > 0 && t.height > 0 {
        let (w, h, scaled) = window_size(t.width, t.height, s.height_on(&m.id));
        c.window = t.hwnd;
        c.width = w;
        c.height = h;
        c.scaled = scaled;
        if cfg!(windows) {
            c.method = "wgc".into();
        }
    }
    c
}

pub fn window_capture_ok(s: &Settings) -> bool {
    if cfg!(not(windows)) {
        return method_detail(s).is_empty();
    }
    s.method != "dda" && util::find_exe(&s.ffmpeg_path, "ffmpeg").is_some_and(|f| crate::recorder::has_wgc(&f))
}

#[derive(Default)]
pub struct Tick {
    mons: std::cell::OnceCell<Vec<Monitor>>,
    window_capture: std::cell::RefCell<Option<(String, String, bool)>>,
}

impl Tick {
    pub fn with_monitors(mons: Vec<Monitor>) -> Tick {
        Tick { mons: mons.into(), ..Default::default() }
    }

    pub fn monitors(&self) -> &[Monitor] {
        self.mons.get_or_init(win::monitors)
    }

    pub fn window_capture(&self, s: &Settings) -> bool {
        let mut kept = self.window_capture.borrow_mut();
        if let Some((method, ffmpeg, ok)) = kept.as_ref() {
            if *method == s.method && *ffmpeg == s.ffmpeg_path {
                return *ok;
            }
        }
        let ok = window_capture_ok(s);
        *kept = Some((s.method.clone(), s.ffmpeg_path.clone(), ok));
        ok
    }
}

pub fn cfgs(s: &Settings, tick: &Tick) -> Vec<CaptureCfg> {
    let (target, failed, source) = {
        let st = state().lock().unwrap();
        let failed = st.target.as_ref().is_some_and(|t| st.mem.failed.contains(&t.hwnd));
        (st.target.clone(), failed, st.source)
    };
    let mons = tick.monitors();
    let game = target.as_ref().and_then(|t| {
        let m = mons.get(t.monitor as usize).or(mons.first())?;
        let mut c = match source {
            Some(Source::Park) | Some(Source::Wait) => return None,
            Some(Source::MonitorDda) => cfg_dda(s, t, m),
            Some(Source::Monitor) => cfg_for(s, t, m, false),
            Some(Source::Window) | None => cfg_for(s, t, m, !failed && tick.window_capture(s)),
        };
        c.game = true;
        Some(c)
    });
    let mut out: Vec<CaptureCfg> = game.into_iter().collect();
    out.extend(other_monitors(s, mons, out.first()));
    out
}

pub fn other_monitors(s: &Settings, mons: &[Monitor], game: Option<&CaptureCfg>) -> Vec<CaptureCfg> {
    let whole = game.filter(|g| g.window == 0).map(|g| g.monitor);
    core::capture_plan(s, mons.len())
        .into_iter()
        .skip(1)
        .filter(|(m, _)| Some(*m) != whole)
        .filter_map(|(m, secs)| mons.get(m as usize).map(|mon| core::capture_cfg_for(s, mon, secs)))
        .map(|mut c| {
            c.desktop_audio = desktop_now(s);
            c
        })
        .collect()
}

pub fn cfg_dda(s: &Settings, t: &Target, m: &Monitor) -> CaptureCfg {
    let mut c = cfg_for(s, t, m, false);
    if cfg!(windows) {
        c.method = "dda".into();
    }
    c
}

pub fn settle(prev: Option<&Target>, w: &WinInfo, name: String, pending: &mut Option<(u64, u32, u32)>, mons: &[Monitor]) -> Target {
    let same_window = prev.filter(|p| p.hwnd == w.hwnd);
    let same_game = prev.filter(|p| p.pid == w.pid);
    let (mut width, mut height) = (w.width, w.height);
    if w.minimized || width == 0 || height == 0 {
        (width, height) = match same_window.or(same_game) {
            Some(p) => (p.width, p.height),
            None => mons.get(w.monitor as usize).map_or((1920, 1080), |mon| (mon.width, mon.height)),
        };
        *pending = None;
    } else if let Some(p) = same_window {
        if (width, height) == (p.width, p.height) {
            *pending = None;
        } else if *pending == Some((w.hwnd, width, height)) {
            *pending = None;
        } else {
            *pending = Some((w.hwnd, width, height));
            (width, height) = (p.width, p.height);
        }
    } else {
        *pending = None;
    }
    Target { hwnd: w.hwnd, pid: w.pid, exe: w.exe.clone(), name, monitor: w.monitor, width, height }
}

pub fn found(core: &Core, tick: &Tick) -> Option<Found> {
    let s = core.settings();
    if !game_mode(&s) {
        return found_in_desktop(core, &s);
    }
    *DESKTOP.lock().unwrap_or_else(|e| e.into_inner()) = None;
    let seen = core.games.lock().unwrap().list.clone();
    let caps = core.rec.stats().captures;
    let wins = win::windows();
    let mons = tick.monitors();
    let lib = gamedetect::library();
    if let Some(fg) = wins.iter().find(|w| w.foreground) {
        gamedetect::library_hint(&fg.exe, &lib);
    }
    let method = util::find_exe(&s.ffmpeg_path, "ffmpeg").map(|f| crate::recorder::resolve_method(&f, &s.method));
    let env = gamedetect::Env { window_capture: tick.window_capture(&s), dda: method.as_deref() == Some("dda"), d3d_fullscreen: win::d3d_fullscreen(), now: clock() };
    let mut st = state().lock().unwrap();
    let facts = |h: u64| -> String {
        match wins.iter().find(|w| w.hwnd == h) {
            Some(w) => {
                let mon = mons.get(w.monitor as usize).map(|m| format!("{}x{}", m.width, m.height)).unwrap_or_else(|| "?".into());
                format!("window {h:#x} ({}, {}x{} on monitor {} of {mon}{}{}{})", games::exe_key(&w.exe), w.width, w.height, w.monitor + 1, if w.fullscreen { ", covers it" } else { "" }, if w.minimized { ", minimized" } else { "" }, if w.foreground { ", in front" } else { "" }) + &if w.affinity != 0 { format!(" display affinity {:#x}", w.affinity) } else { String::new() }
            }
            None => format!("window {h:#x}"),
        }
    };
    for c in caps.iter().filter(|c| c.window != 0 && c.status.window_failed) {
        if !st.mem.failed.contains(&c.window) {
            util::log(&format!("game mode: {} could not be captured: ffmpeg refused it twice in a row (encoder {}, last error: {})", facts(c.window), c.status.encoder, if c.status.error.is_empty() { "none" } else { &c.status.error }));
            st.mem.failed.push(c.window);
            set_fail_why(&mut st.fail_why, c.window, "refused");
        }
    }
    if let Some(c) = caps.iter().find(|c| c.game) {
        let minimized = wins.iter().find(|w| w.hwnd == c.window).map_or(true, |w| w.minimized);
        let mut silent = st.silent.take();
        if never_delivered(&mut silent, c, minimized, std::time::Instant::now()) && !st.mem.failed.contains(&c.window) {
            util::log(&format!("game mode: {} gave no picture in {FIRST_FRAME_SECS} s of one capture run (ffmpeg {}, by {}, encoder {}, last error: {})", facts(c.window), c.status.pid, c.status.method, c.status.encoder, if c.status.error.is_empty() { "none" } else { &c.status.error }));
            st.mem.failed.push(c.window);
            set_fail_why(&mut st.fail_why, c.window, "no_picture");
            silent = None;
        }
        st.silent = silent;
    }
    let prefs = gamedetect::Prefs { desktop: false, apps: &[], auto: s.game_auto, pick: &s.game_pick, pick_path: &s.game_pick_path, games: &s.game_exes, not_games: &s.not_game_exes, seen: &seen };
    let mut mem = std::mem::take(&mut st.mem);
    let (failed_before, exclusive_before) = (mem.failed.clone(), mem.exclusive.clone());
    let mut d = gamedetect::decide(&wins, &lib, &prefs, &env, &mut mem, &win::process_alive);
    for h in mem.exclusive.iter().filter(|h| !exclusive_before.contains(h)) {
        let rule = if env.d3d_fullscreen { "in front and covering its monitor while the shell says D3D fullscreen" } else { "covering its monitor while its window capture gave nothing" };
        util::log(&format!("game mode: {} is in exclusive fullscreen: {rule}", facts(*h)));
    }
    for h in exclusive_before.iter().filter(|h| !mem.exclusive.contains(h) && wins.iter().any(|w| w.hwnd == **h)) {
        let w = wins.iter().find(|w| w.hwnd == *h);
        let rule = match w {
            Some(w) if !w.fullscreen && !w.minimized => "it no longer covers its monitor",
            Some(w) if w.foreground && !env.d3d_fullscreen => "it is in front and the shell does not say D3D fullscreen",
            _ => "it changed mode",
        };
        util::log(&format!("game mode: {} is no longer in exclusive fullscreen: {rule}", facts(*h)));
    }
    for h in failed_before.iter().filter(|h| !mem.failed.contains(h) && wins.iter().any(|w| w.hwnd == **h)) {
        util::log(&format!("game mode: {} changed mode since its capture failed: its window is tried again", facts(*h)));
    }
    st.fail_why.retain(|(h, _)| mem.failed.contains(h));
    if d.why.code == "no_window_capture" {
        d.why.detail = method_detail(&s).into();
    } else if d.why.code == "window_failed" {
        let h = d.window.map(|i| wins[i].hwnd);
        d.why.detail = st.fail_why.iter().find(|(x, _)| Some(*x) == h).map(|(_, r)| r.to_string()).unwrap_or_default();
    }
    st.mem = mem;
    let prev = st.target.clone();
    let next = match d.window {
        Some(i) => {
            let mut pending = st.pending.take();
            let t = settle(prev.as_ref(), &wins[i], d.why.game.clone(), &mut pending, mons);
            st.pending = pending;
            Some(t)
        }
        None if d.source == Source::Park => prev.clone(),
        None => None,
    };
    let key = format!("{}|{}|{:?}|{:?}|{}", d.why.code, d.why.game, d.source, next.as_ref().map(|t| t.hwnd), d.why.excluded);
    if key != st.logged {
        let m = method.as_deref().unwrap_or("?");
        let why_method = match method_detail(&s) {
            "" => String::new(),
            code => format!(" ({})", gamedetect::detail_text(code)),
        };
        let enc = caps.first().map(|c| format!(", encoder {}", if c.status.encoder.is_empty() { "?" } else { &c.status.encoder })).unwrap_or_default();
        let detail = match &next {
            Some(t) => format!(" | {}; recorded by {}; shell D3D fullscreen {}; method {:?} -> {m}{why_method}{enc}", facts(t.hwnd), source_name(d.source, m), if env.d3d_fullscreen { "yes" } else { "no" }, s.method),
            None => String::new(),
        };
        util::log(&format!("game mode: {}{detail}", d.why.line()));
        st.logged = key;
    }
    st.why = d.why;
    st.cands = d.candidates;
    st.source = Some(d.source);
    if let Some(t) = &next {
        st.last = Some(t.name.clone());
    }
    st.target = next.clone();
    let why = st.why.evidence.clone();
    next.map(|t| Found { name: t.name, pid: t.pid, exe: t.exe, sure: d.strong, why })
}

fn note_front_affinity() {
    static LAST: Mutex<u64> = Mutex::new(0);
    let Some((hwnd, pid, affinity)) = win::front_affinity() else { return };
    let mut last = LAST.lock().unwrap();
    if *last == hwnd {
        return;
    }
    *last = hwnd;
    let exe = win::exe_of(pid).map(|e| games::exe_key(&e)).unwrap_or_else(|| "?".into());
    util::log(&format!("desktop mode: the window in front ({exe}, {hwnd:#x}) asks Windows to be left out of screen capture (display affinity {affinity:#x}); its monitor's clips may show what is behind it, or black"));
}

fn source_name(s: Source, method: &str) -> &'static str {
    match s {
        Source::Window => "window capture (Graphics Capture)",
        Source::MonitorDda => "its monitor (Desktop Duplication)",
        Source::Monitor if method == "dda" => "its monitor (Desktop Duplication)",
        Source::Monitor => "its monitor (Graphics Capture)",
        Source::Park => "nothing for now (paused, the buffer kept)",
        Source::Wait => "nothing",
    }
}

fn clock() -> f64 {
    static T0: OnceLock<std::time::Instant> = OnceLock::new();
    T0.get_or_init(std::time::Instant::now).elapsed().as_secs_f64()
}

pub fn why_of(s: &Settings, running: bool) -> Why {
    if !game_mode(s) || !running {
        return Why::default();
    }
    state().lock().unwrap().why.clone()
}

pub fn follow(core: &Core, tick: &Tick) {
    let s = core.settings();
    if !game_mode(&s) || !core.rec.is_running() {
        return;
    }
    let cfgs = core::capture_cfgs_in(&s, tick);
    if core.rec.current_cfgs() != cfgs {
        let what = match cfgs.iter().find(|c| c.game) {
            None => "nothing of the game (waiting)".to_string(),
            Some(c) if c.window != 0 => format!("window {:#x} at {}x{} @ {} fps", c.window, c.width, c.height, c.fps),
            Some(c) => format!("the whole monitor {} at {}x{} @ {} fps", c.monitor, c.width, c.height, c.fps),
        };
        let others: Vec<String> = cfgs.iter().filter(|c| !c.game).map(|c| c.monitor.to_string()).collect();
        let others = if others.is_empty() { String::new() } else { format!("; monitor {} for its keybind too", others.join(", ")) };
        util::log(&format!("game mode: capturing {what}{others}"));
        core.rec.start(cfgs);
        core.emit("status-changed", ());
    }
}

pub fn status_of(s: &Settings, running: bool, caps: &[CapStats]) -> (String, String) {
    if !game_mode(s) {
        return ("desktop".into(), String::new());
    }
    let target = if !running {
        ""
    } else {
        match caps.iter().find(|c| c.game) {
            None => "waiting",
            Some(c) if c.window != 0 => "window",
            Some(_) => {
                let st = state().lock().unwrap();
                if st.target.as_ref().is_some_and(|t| st.mem.failed.contains(&t.hwnd) || st.mem.exclusive.contains(&t.hwnd)) { "screen_failed" } else { "screen" }
            }
        }
    };
    ("game".into(), target.into())
}

pub fn marks_changed(old: &Settings, new: &Settings) -> bool {
    old.capture_mode != new.capture_mode || old.game_desktop_audio != new.game_desktop_audio || old.game_auto != new.game_auto || old.game_pick != new.game_pick || old.game_pick_path != new.game_pick_path || old.game_exes != new.game_exes || old.not_game_exes != new.not_game_exes
}

pub fn apply_mark(s: &mut Settings, action: &str, exe: &str) -> Result<(), String> {
    let raw = exe.trim();
    let path = (raw.contains('\\') || raw.contains('/')).then(|| raw.replace('/', "\\").to_lowercase());
    let key = match &path {
        Some(p) => games::exe_key(p),
        None => raw.to_lowercase(),
    };
    let need = || if key.is_empty() { Err("No program was named".to_string()) } else { Ok(()) };
    match action {
        "auto-on" => s.game_auto = true,
        "auto-off" => s.game_auto = false,
        "pick" => {
            need()?;
            if path.is_some() || s.game_pick != key {
                s.game_pick_path = path.clone().unwrap_or_default();
            }
            s.game_pick = key.clone();
            s.not_game_exes.retain(|e| *e != key);
            if !s.game_exes.contains(&key) {
                s.game_exes.push(key);
            }
        }
        "unpick" => {
            s.game_pick.clear();
            s.game_pick_path.clear();
        }
        "not-game" => {
            need()?;
            s.game_exes.retain(|e| *e != key);
            if s.game_pick == key {
                s.game_pick.clear();
                s.game_pick_path.clear();
            }
            if !s.not_game_exes.contains(&key) {
                s.not_game_exes.push(key);
            }
        }
        "is-game" => {
            need()?;
            s.not_game_exes.retain(|e| *e != key);
            if !s.game_exes.contains(&key) {
                s.game_exes.push(key);
            }
        }
        _ => return Err(format!("Unknown choice \"{action}\"")),
    }
    Ok(())
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct MenuRow {
    pub exe: String,
    pub name: String,
    pub title: String,
    pub game: bool,
    pub current: bool,
    pub picked: bool,
    pub not_game: bool,
    pub path: String,
    pub why: Vec<String>,
}

#[derive(Serialize, Clone, Debug)]
pub struct GameMenu {
    pub mode: String,
    pub auto: bool,
    pub pick: String,
    pub decision: Why,
    pub current: Option<MenuRow>,
    pub programs: Vec<MenuRow>,
}

const SHELL: &[&str] = &["explorer.exe", "searchhost.exe", "shellexperiencehost.exe", "startmenuexperiencehost.exe", "textinputhost.exe", "applicationframehost.exe", "lockapp.exe", "systemsettings.exe", "dwm.exe"];
const MENU_MAX: usize = 24;

pub fn menu_rows(wins: &[WinInfo], m: &Marks, current: Option<u32>) -> Vec<MenuRow> {
    menu_rows_with(wins, m, "", &gamedetect::Library::default(), current)
}

pub fn menu_rows_with(wins: &[WinInfo], m: &Marks, pick_path: &str, lib: &gamedetect::Library, current: Option<u32>) -> Vec<MenuRow> {
    let prefs = gamedetect::Prefs { desktop: false, apps: &[], auto: m.auto, pick: m.pick, pick_path, games: m.games, not_games: m.not_games, seen: m.seen };
    let mut rows: Vec<MenuRow> = Vec::new();
    for w in wins {
        let exe = games::exe_key(&w.exe);
        if exe.is_empty() || w.cloaked || SHELL.contains(&exe.as_str()) {
            continue;
        }
        let is_current = current == Some(w.pid);
        let ev = gamedetect::evidence(w, &prefs, lib, false);
        let why: Vec<String> = ev.as_ref().filter(|e| gamedetect::points(e) >= gamedetect::GAME_MIN).map(|e| e.iter().map(|x| x.code.clone()).collect()).unwrap_or_default();
        let game = !why.is_empty() || games::rate(w, m).is_some();
        if let Some(r) = rows.iter_mut().find(|r| r.exe == exe) {
            r.current |= is_current;
            r.game |= game;
            if r.why.is_empty() {
                r.why = why;
            }
            continue;
        }
        let title: String = w.title.trim().chars().take(60).collect();
        rows.push(MenuRow { name: gamedetect::name_of(w, m.seen, lib), exe: exe.clone(), title, game, current: is_current, picked: m.pick == exe, not_game: m.not_games.contains(&exe), path: w.exe.clone(), why });
    }
    rows.sort_by(|a, b| b.current.cmp(&a.current).then(b.picked.cmp(&a.picked)).then(b.game.cmp(&a.game)).then(a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    rows.truncate(MENU_MAX);
    rows
}

type St<'a> = tauri::State<'a, Arc<Core>>;

#[tauri::command(async)]
pub fn game_menu(core: St) -> GameMenu {
    let s = core.settings();
    let seen = core.games.lock().unwrap().list.clone();
    let current = if game_mode(&s) { state().lock().unwrap().target.as_ref().map(|t| t.pid) } else { core.playing_pid() };
    let m = marks(&s, &seen);
    let programs = menu_rows_with(&win::windows(), &m, &s.game_pick_path, &gamedetect::library(), current);
    let cur = programs.iter().find(|r| r.current).cloned();
    let decision = if game_mode(&s) { state().lock().unwrap().why.clone() } else { Why { code: "desktop".into(), ..Default::default() } };
    GameMenu { mode: s.capture_mode.clone(), auto: s.game_auto, pick: s.game_pick.clone(), decision, current: cur, programs }
}

#[tauri::command(async)]
pub fn game_pick_exe(core: St) -> Result<Option<Settings>, String> {
    let Some(file) = rfd::FileDialog::new().add_filter("Programs", &["exe"]).pick_file() else { return Ok(None) };
    let mut s = core.settings();
    apply_mark(&mut s, "pick", &file.to_string_lossy())?;
    util::log(&format!("game mode: pick {} (chosen by hand)", s.game_pick));
    core.apply_settings(s);
    core.emit("status-changed", ());
    Ok(Some(core.settings()))
}

#[tauri::command(async)]
pub fn game_mark(core: St, action: String, exe: String) -> Result<Settings, String> {
    let mut s = core.settings();
    apply_mark(&mut s, &action, &exe)?;
    util::log(&format!("game mode: {action} {}", if exe.contains('\\') { games::exe_key(&exe) } else { exe.clone() }));
    core.apply_settings(s);
    core.emit("status-changed", ());
    Ok(core.settings())
}

fn icon_cache() -> &'static Mutex<std::collections::HashMap<String, String>> {
    static C: OnceLock<Mutex<std::collections::HashMap<String, String>>> = OnceLock::new();
    C.get_or_init(|| Mutex::new(std::collections::HashMap::new()))
}

const PROG_ICON_PX: u32 = 32;

pub fn program_icon_url(path: &str) -> Option<String> {
    if !(path.contains('\\') || path.contains('/')) || !std::path::Path::new(path).is_file() {
        return None;
    }
    let rgba = crate::win::exe_icon_rgba(path, PROG_ICON_PX)?;
    if rgba.len() != (PROG_ICON_PX * PROG_ICON_PX * 4) as usize || rgba.chunks_exact(4).all(|p| p[3] == 0) {
        return None;
    }
    let mut png = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut png, PROG_ICON_PX, PROG_ICON_PX);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        enc.write_header().ok()?.write_image_data(&rgba).ok()?;
    }
    Some(format!("data:image/png;base64,{}", crate::monprev::base64(&png)))
}

#[tauri::command(async)]
pub fn program_icons(paths: Vec<String>) -> std::collections::HashMap<String, String> {
    let mut out = std::collections::HashMap::new();
    for p in paths.into_iter().take(64) {
        let key = p.to_lowercase();
        let known = icon_cache().lock().unwrap().get(&key).cloned();
        let url = match known {
            Some(u) => u,
            None => {
                let u = program_icon_url(&p).unwrap_or_default();
                icon_cache().lock().unwrap().insert(key, u.clone());
                u
            }
        };
        out.insert(p, url);
    }
    out
}

struct Report {
    lines: Vec<String>,
    failed: usize,
}

impl Report {
    fn check(&mut self, name: &str, ok: bool, detail: &str) {
        if !ok {
            self.failed += 1;
        }
        self.lines.push(format!("{} {name}{}", if ok { "PASS" } else { "FAIL" }, if detail.is_empty() { String::new() } else { format!("  [{detail}]") }));
    }
}

fn wi(hwnd: u64, pid: u32, exe: &str) -> WinInfo {
    WinInfo { hwnd, pid, exe: exe.into(), title: String::new(), class: String::new(), fullscreen: false, minimized: false, foreground: false, width: 1920, height: 1080, monitor: 0, ..Default::default() }
}

fn mon(index: u32, width: u32, height: u32, hz: u32) -> Monitor {
    Monitor { index, name: format!("DISPLAY{}", index + 1), width, height, hz, primary: index == 0, x: 0, y: 0, native_width: width, native_height: height, id: format!("id{}", index + 1), adapter: String::new() }
}

pub fn self_test(report_path: &str) {
    let mut r = Report { lines: Vec::new(), failed: 0 };
    if std::env::var_os("GLINT_DATA_DIR").is_none() {
        r.check("refused", false, "set GLINT_DATA_DIR so the real library and settings are never touched");
    } else {
        test_settings(&mut r);
        test_detection(&mut r);
        test_targets(&mut r);
        test_rebuild(&mut r);
        test_other_monitors(&mut r);
        test_args(&mut r);
        test_recorder(&mut r);
        test_clips(&mut r);
        test_refused_clips(&mut r);
    }
    let n = r.lines.len();
    let f = r.failed;
    r.lines.push(format!("{n} checks, {f} failed"));
    let _ = std::fs::write(report_path, r.lines.join("\n") + "\n");
}

fn test_settings(r: &mut Report) {
    let d = Settings::default();
    r.check("default: desktop mode, detection on, nothing marked", d.capture_mode == "desktop" && !game_mode(&d) && d.game_auto && rules(&d) == gamedetect::Rules { auto: true, ..Default::default() }, "");
    let old = r#"{"clips_dir":"C:\\Clips","fps":120,"mic":false,"game_audio":true}"#;
    let s: Settings = serde_json::from_str(old).unwrap_or_default();
    r.check("old settings load: other keys kept, new ones default", s.fps == 120 && !s.mic && s.game_audio && s.capture_mode == "desktop" && s.game_auto && s.game_pick.is_empty() && s.game_exes.is_empty() && s.not_game_exes.is_empty(), &format!("fps {} mode {}", s.fps, s.capture_mode));
    let mut g = Settings { capture_mode: "game".into(), ..Default::default() };
    let _ = apply_mark(&mut g, "pick", "Hades.EXE");
    let back: Settings = serde_json::to_string(&g).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    r.check("game mode and marks survive a save", back.capture_mode == "game" && back.game_pick == "hades.exe" && back.game_exes == ["hades.exe"], &format!("{} {:?}", back.game_pick, back.game_exes));
    let mut s = Settings::default();
    let _ = apply_mark(&mut s, "pick", "a.exe");
    let _ = apply_mark(&mut s, "not-game", "a.exe");
    r.check("mark: not a game undoes a pick", s.game_pick.is_empty() && s.game_exes.is_empty() && s.not_game_exes == ["a.exe"], "");
    let _ = apply_mark(&mut s, "pick", "a.exe");
    r.check("mark: picking it again clears the not-a-game mark", s.game_pick == "a.exe" && s.not_game_exes.is_empty() && s.game_exes == ["a.exe"], "");
    let _ = apply_mark(&mut s, "unpick", "");
    let _ = apply_mark(&mut s, "auto-off", "");
    r.check("mark: unpick keeps it a game; detection off", s.game_pick.is_empty() && s.game_exes == ["a.exe"] && !s.game_auto, "");
    r.check("mark: an unknown choice or a missing program is refused", apply_mark(&mut s, "boom", "x.exe").is_err() && apply_mark(&mut s, "pick", " ").is_err(), "");
    let a = Settings::default();
    let mut b = a.clone();
    b.fps = 30;
    let mut c = a.clone();
    c.capture_mode = "game".into();
    let mut e = a.clone();
    e.not_game_exes.push("x.exe".into());
    r.check("marks_changed: only the mode and the marks count", !marks_changed(&a, &b) && marks_changed(&a, &c) && marks_changed(&a, &e), "");
    let src = |exe: &str, on: bool| crate::settings::AppSource { id: exe.into(), exe: exe.into(), on, ..Default::default() };
    let with = Settings { app_sources: vec![src(r"C:\Apps\Player.EXE", true), src("radio", false), src("", true)], ..Settings::default() };
    r.check("rules: every program added as an app source is known without its path and ending, off or on", rules(&with).apps == ["player", "radio"], &format!("{:?}", rules(&with).apps));
    r.check("every program of the Discord source is one that is never a game", crate::appaudio::DISCORD_EXES.iter().all(|e| gamedetect::denied(e).is_some()), "");
}

fn test_detection(r: &mut Report) {
    let none: [String; 0] = [];

    let cs2 = wi(3, 12, r"D:\SteamLibrary\steamapps\common\Counter-Strike Global Offensive\game\bin\win64\cs2.exe");
    let notepad = WinInfo { foreground: true, ..wi(4, 13, r"C:\Windows\notepad.exe") };
    r.check("its name comes from the table", games::name_for(&cs2, &[]) == "Counter-Strike 2", &games::name_for(&cs2, &[]));

    let tool = wi(5, 14, r"C:\Tools\MyEmulator\emu.exe");

    let hades = wi(6, 15, r"C:\Program Files (x86)\Steam\steamapps\common\Hades\x64\Hades.exe");
    r.check("a Steam game is named after its folder", games::name_for(&hades, &[]) == "Hades", &games::name_for(&hades, &[]));

    let wins = [cs2.clone(), WinInfo { hwnd: 31, ..cs2.clone() }, notepad.clone(), wi(40, 50, r"C:\Windows\explorer.exe"), tool.clone()];
    let m = Marks { not_games: &none, ..Marks::none() };
    let rows = menu_rows(&wins, &m, Some(12));
    r.check("menu: one row per program, the current game first, the shell left out", rows.len() == 3 && rows[0].exe == "cs2.exe" && rows[0].current && rows[0].game && !rows.iter().any(|x| x.exe == "explorer.exe"), &format!("{:?}", rows.iter().map(|x| x.exe.as_str()).collect::<Vec<_>>()));
    let m = Marks { pick: "emu.exe", ..Marks::none() };
    let rows = menu_rows(&wins, &m, None);
    r.check("menu: the hand pick is marked and listed first", rows.first().is_some_and(|x| x.exe == "emu.exe" && x.picked && x.game), "");

    let ow = "/var/home/u/.local/share/Steam/steamapps/compatdata/2313695056/pfx/drive_c/Program Files (x86)/Overwatch/_retail_/Overwatch.exe";
    let mut s = Settings::default();
    let _ = apply_mark(&mut s, "pick", ow);
    r.check("a Linux path: a program chosen by its file is kept by its file name", s.game_pick == "overwatch.exe" && s.game_exes == ["overwatch.exe"] && s.game_pick_path.ends_with("\\_retail_\\overwatch.exe"), &format!("{:?} {:?} {:?}", s.game_pick, s.game_exes, s.game_pick_path));
    let lib = gamedetect::Library::default();
    let off = Settings { game_auto: false, ..s.clone() };
    let prefs = |s: &'_ Settings| -> Vec<String> {
        let p = gamedetect::Prefs { desktop: false, apps: &[], auto: s.game_auto, pick: &s.game_pick, pick_path: &s.game_pick_path, games: &s.game_exes, not_games: &s.not_game_exes, seen: &[] };
        let twin = "/var/home/u/.local/share/Steam/steamapps/compatdata/2313695056/pfx/drive_c/Program Files (x86)/Overwatch/_retail_/Overwatch_BE.exe";
        [ow, twin, "/usr/bin/dolphin", "/home/u/.local/share/Steam/steamapps/common/Some New Game/Binaries/Win64/SomeNewGame.exe", "/home/u/.local/share/Steam/steamapps/common/Proton 9.0 (Beta)/files/bin/wine64"]
            .iter()
            .map(|exe| gamedetect::evidence(&wi(60, 600, exe), &p, &lib, false).map(|e| e.iter().map(|x| x.code.clone()).collect::<Vec<_>>().join("+")).unwrap_or_else(|| "-".into()))
            .collect()
    };
    let got = prefs(&off);
    r.check("a Linux path: the chosen program's window is the pick, so is its anti-cheat twin, with detection off", got[0] == "pick" && got[1] == "pick" && got[2] == "-", &format!("{got:?}"));
    let got = prefs(&s);
    r.check("a Linux path: an unknown game in a Steam folder is a game in GAME mode, Proton's own programs are not", got[3].contains("folder") && !got[4].contains("folder") && got[2].is_empty(), &format!("{got:?}"));
    let mut n = Settings::default();
    let _ = apply_mark(&mut n, "not-game", "/home/u/.local/share/Steam/steamapps/common/Some New Game/Binaries/Win64/SomeNewGame.exe");
    r.check("a Linux path: a not-a-game mark by file holds", n.not_game_exes == ["somenewgame.exe"] && prefs(&n)[3] == "-", &format!("{:?} {:?}", n.not_game_exes, prefs(&n)));
    let root = |p: &str| gamedetect::pick_root(p, &lib);
    r.check(
        "a Linux path: a picked launcher's folder is its game's, the system's program folders and the home folder are nobody's",
        root("/home/u/Games/Foo/launcher/Foo Launcher.exe").as_deref() == Some("\\home\\u\\games\\foo\\") && root("/usr/bin/steam").is_none() && root("/home/u/game.x86_64").is_none() && root("/var/home/u/bin/thing").is_none() && root(r"D:\Games\Foo\Launcher\Foo Launcher.exe").as_deref() == Some("d:\\games\\foo\\"),
        &format!("{:?} {:?} {:?}", root("/home/u/Games/Foo/launcher/Foo Launcher.exe"), root("/usr/bin/steam"), root(r"D:\Games\Foo\Launcher\Foo Launcher.exe")),
    );
    r.check("the key of a program is its file name, whichever way its path is written", games::exe_key(r"C:\Games\A\Game.EXE") == "game.exe" && games::exe_key("/home/u/a/Game.x86_64") == "game.x86_64" && games::exe_key("game.exe") == "game.exe" && games::exe_key("").is_empty(), "");
}

fn test_targets(r: &mut Report) {
    let mons = [mon(0, 2560, 1440, 144), mon(1, 1920, 1080, 60)];
    let g = WinInfo { foreground: true, ..wi(100, 7, r"C:\Riot Games\VALORANT\live\VALORANT.exe") };
    let name = || games::name_for(&g, &[]);
    let mut pending = None;
    let t1 = settle(None, &g, name(), &mut pending, &mons);
    r.check("target: the game's window, its size and monitor", t1.hwnd == 100 && t1.pid == 7 && t1.width == 1920 && t1.height == 1080 && t1.name == "Valorant", &format!("{t1:?}"));
    let resized = WinInfo { width: 1280, height: 720, ..g.clone() };
    let t2 = settle(Some(&t1), &resized, name(), &mut pending, &mons);
    r.check("target: a new size waits for a second look", (t2.width, t2.height) == (1920, 1080) && pending == Some((100, 1280, 720)), "");
    let t3 = settle(Some(&t2), &resized, name(), &mut pending, &mons);
    r.check("target: a size that held is taken", (t3.width, t3.height) == (1280, 720) && pending.is_none(), "");
    let mini = WinInfo { minimized: true, width: 0, height: 0, ..g.clone() };
    let t4 = settle(Some(&t3), &mini, name(), &mut pending, &mons);
    r.check("target: minimized keeps its size (no restart)", t4 == t3, "");
    let fresh_mini = WinInfo { monitor: 1, ..mini.clone() };
    let t5 = settle(None, &fresh_mini, name(), &mut pending, &mons);
    r.check("target: a game found minimized takes its monitor's size", (t5.width, t5.height, t5.monitor) == (1920, 1080, 1), &format!("{t5:?}"));

    let s = Settings { capture_mode: "game".into(), ..Default::default() };
    let t = Target { hwnd: 0x2a0b4, pid: 7, exe: "x.exe".into(), name: "X".into(), monitor: 1, width: 1919, height: 1079 };
    let c = cfg_for(&s, &t, &mons[1], true);
    r.check("cfg: window capture at even numbers, no desktop sound, the game's monitor", c.window == 0x2a0b4 && (c.width, c.height) == (1918, 1078) && !c.scaled && !c.desktop_audio && c.mic && c.monitor == 1 && c.hz == 60, &format!("{}x{} scaled {} monitor {}", c.width, c.height, c.scaled, c.monitor));
    let auto_s = Settings { method: "auto".into(), ..s.clone() };
    let dda_s = Settings { method: "dda".into(), ..s.clone() };
    let have_wgc = util::find_exe(&auto_s.ffmpeg_path, "ffmpeg").is_some_and(|f| crate::recorder::has_wgc(&f));
    r.check("cfg: GAME mode captures the window by Graphics Capture under \"auto\", whatever auto picks for monitors; \"dda\" by hand means no window capture", cfg_for(&auto_s, &t, &mons[1], true).method == "wgc" && cfg_for(&dda_s, &t, &mons[1], true).method == "wgc" && !window_capture_ok(&dda_s) && window_capture_ok(&auto_s) == have_wgc && cfg_for(&auto_s, &t, &mons[1], false).method == "auto", &format!("gfxcapture here: {have_wgc}"));
    let f = cfg_for(&s, &t, &mons[1], false);
    let desk = core::capture_cfg_for(&s, &mons[1], s.max_clip_secs());
    r.check("cfg: the fallback is the monitor as desktop mode records it, without desktop sound", f.window == 0 && f.width == desk.width && f.height == desk.height && !f.desktop_audio && CaptureCfg { desktop_audio: true, ..f.clone() } == desk, "");
    let both = Settings { game_desktop_audio: true, ..s.clone() };
    r.check("cfg: game mode with desktop sound asked for records it, window and fallback alike", cfg_for(&both, &t, &mons[1], true).desktop_audio && cfg_for(&both, &t, &mons[1], false).desktop_audio && cfg_for(&both, &t, &mons[1], true).window == 0x2a0b4, "");
    r.check("cfg: desktop sound in game mode is off unless asked for, and a mark that needs a new look", !Settings::default().game_desktop_audio && marks_changed(&s, &both), "");
    r.check("cfg: a game whose sound is blocked records the desktop's sound to stand in", records_desktop(&s, true) && !records_desktop(&s, false) && records_desktop(&both, false), "");
    let capped = cfg_for(&Settings { height: 720, ..s.clone() }, &Target { width: 2560, height: 1440, ..t.clone() }, &mons[0], true);
    r.check("cfg: the height setting caps a window", (capped.width, capped.height) == (1280, 720) && capped.scaled, &format!("{}x{}", capped.width, capped.height));
    let old: Settings = serde_json::from_str(r#"{"fps":120,"height":1080}"#).unwrap_or_default();
    let (c0, c1) = (core::capture_cfg_for(&old, &mons[0], 30), core::capture_cfg_for(&old, &mons[1], 30));
    r.check("per monitor: an old settings file gives every monitor the shared values, limited to what each can show", (c0.fps, c0.height, c1.fps, c1.height) == (120, 1080, 60, 1080) && old.monitor_fps.is_empty(), &format!("{} {} {} {}", c0.fps, c0.height, c1.fps, c1.height));
    let mut per = old.clone();
    per.monitor_fps.insert("ID2".into(), 30);
    per.monitor_height.insert("id2".into(), 720);
    let per: Settings = serde_json::to_string(&per).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    let (c0, c1) = (core::capture_cfg_for(&per, &mons[0], 30), core::capture_cfg_for(&per, &mons[1], 30));
    r.check("per monitor: a monitor's own frame rate and resolution leave the other monitor alone, and survive a save", (c0.fps, c0.height, c1.fps, c1.height) == (120, 1080, 30, 720), &format!("{} {} {} {}", c0.fps, c0.height, c1.fps, c1.height));
    r.check("window_size: a height at or over the window's is no cap", window_size(1600, 900, 1080) == (1600, 900, false) && window_size(1600, 900, 900) == (1600, 900, false), "");
    let mut long = s.clone();
    long.keybinds.push(crate::settings::Keybind { seconds: 120, monitor: 1, ..Default::default() });
    r.check("cfg: the buffer holds the longest clip keybind, whatever monitor it names", cfg_for(&long, &t, &mons[1], true).max_secs == 125.0, "");

    let d = Settings::default();
    r.check("status: desktop mode", status_of(&d, true, &[]) == ("desktop".into(), String::new()), "");
    r.check("status: game mode, nothing to capture: waiting", status_of(&s, true, &[]) == ("game".into(), "waiting".into()), "");
    r.check("status: game mode paused: no target state", status_of(&s, false, &[]).1.is_empty(), "");
    let cap = |window: u64| CapStats { id: 1, monitor: 0, window, game: true, primary: true, status: Default::default(), frames: 0, frames_here: 0, video_bytes: 0, video_disk_bytes: 0, buffer_secs: 0.0, max_secs: 35.0 };
    r.check("status: the window, or the whole screen", status_of(&s, true, &[cap(5)]).1 == "window" && status_of(&s, true, &[cap(0)]).1 == "screen", "");

    let t0 = std::time::Instant::now();
    let later = |s: u64| t0 + std::time::Duration::from_secs(s);
    let mut silent = None;
    let run = |pid: u32| CapStats { status: crate::recorder::RecStatus { pid, ..Default::default() }, ..cap(5) };
    let w = run(100);
    let a = never_delivered(&mut silent, &w, false, t0);
    let b = never_delivered(&mut silent, &w, false, later(FIRST_FRAME_SECS - 1));
    let c = never_delivered(&mut silent, &w, false, later(FIRST_FRAME_SECS));
    r.check("no first frame: failed only after the wait", !a && !b && c, "");
    let mut silent = None;
    let _ = never_delivered(&mut silent, &w, false, t0);
    let mini = never_delivered(&mut silent, &w, true, later(60));
    let after = never_delivered(&mut silent, &w, false, later(61));
    let framed = never_delivered(&mut silent, &CapStats { frames: 3, frames_here: 3, ..run(100) }, false, later(200));
    r.check("no first frame: minimized or delivering never counts, and the wait starts again", !mini && !after && !framed, "");
    let mut silent = None;
    let moved = CapStats { frames: 900, ..run(100) };
    let _ = never_delivered(&mut silent, &moved, false, t0);
    r.check("no first frame: the pictures of the game before it do not count", never_delivered(&mut silent, &moved, false, later(FIRST_FRAME_SECS)), "");
    let mut silent = None;
    let r1 = never_delivered(&mut silent, &run(4101), false, t0);
    let gap = never_delivered(&mut silent, &run(0), false, later(7));
    let r2 = never_delivered(&mut silent, &run(4102), false, later(8));
    let r2b = never_delivered(&mut silent, &run(4102), false, later(14));
    let r3 = never_delivered(&mut silent, &run(4103), false, later(17));
    let r3b = never_delivered(&mut silent, &run(4103), false, later(18));
    r.check("no first frame: the wait is per ffmpeg run, so encoder restarts never fail the window", !r1 && !gap && !r2 && !r2b && !r3 && !r3b, &format!("{r1} {gap} {r2} {r2b} {r3} {r3b}"));
    let mut silent = None;
    let _ = never_delivered(&mut silent, &run(4200), false, t0);
    let still = never_delivered(&mut silent, &run(4200), false, later(FIRST_FRAME_SECS));
    r.check("no first frame: one ffmpeg run that captures nothing for the whole wait still fails the window", still, "");
}

fn test_rebuild(r: &mut Report) {
    let dir = util::data_dir().join("capmode-test").join("libraries");
    gamedetect::self_test(&mut |name, ok, detail| r.check(name, ok, &detail), &dir);
    let old = r#"{"capture_mode":"game","game_auto":false,"game_pick":"hades.exe","game_exes":["hades.exe","overwatch.exe"],"not_game_exes":["chrome.exe"]}"#;
    let s: Settings = serde_json::from_str(old).unwrap_or_default();
    r.check("0.1.40 settings: mode, pick, marks kept; the new pick path is empty", game_mode(&s) && !s.game_auto && s.game_pick == "hades.exe" && s.game_pick_path.is_empty() && s.game_exes.len() == 2 && s.not_game_exes == ["chrome.exe"], &format!("{} {:?}", s.game_pick, s.game_pick_path));
    let hades = WinInfo { foreground: true, ..wi(7, 70, r"C:\Program Files (x86)\Steam\steamapps\common\Hades\x64\Hades.exe") };
    let prefs = gamedetect::Prefs { desktop: false, apps: &[], auto: s.game_auto, pick: &s.game_pick, pick_path: &s.game_pick_path, games: &s.game_exes, not_games: &s.not_game_exes, seen: &[] };
    let env = gamedetect::Env { window_capture: true, dda: false, d3d_fullscreen: false, now: 0.0 };
    let d = gamedetect::decide(std::slice::from_ref(&hades), &gamedetect::Library::default(), &prefs, &env, &mut gamedetect::Memory::default(), &|_| true);
    r.check("0.1.40 settings: the pick by file name is recorded as before, detection off", d.window == Some(0) && d.source == Source::Window && d.why.game == "Hades", &format!("{:?}", d.why));
    let mut p = Settings::default();
    let _ = apply_mark(&mut p, "pick", r"D:\Games\Foo\Launcher\Foo Launcher.EXE");
    let by_path = p.game_pick == "foo launcher.exe" && p.game_pick_path == r"d:\games\foo\launcher\foo launcher.exe";
    let _ = apply_mark(&mut p, "pick", "foo launcher.exe");
    let kept = p.game_pick_path == r"d:\games\foo\launcher\foo launcher.exe";
    let _ = apply_mark(&mut p, "pick", "other.exe");
    let other = p.game_pick == "other.exe" && p.game_pick_path.is_empty();
    let _ = apply_mark(&mut p, "pick", r"C:\x\y.exe");
    let _ = apply_mark(&mut p, "unpick", "");
    r.check("pick: by path keeps the path; the same name again keeps it; another name drops it; unpick clears both", by_path && kept && other && p.game_pick.is_empty() && p.game_pick_path.is_empty(), &format!("{} {}", p.game_pick, p.game_pick_path));
    let a = Settings::default();
    let b = Settings { game_pick_path: "c:\\x.exe".into(), ..a.clone() };
    r.check("pick: a new pick path is a change that needs a new look", marks_changed(&a, &b), "");
    let mons = [mon(0, 2560, 1440, 144), mon(1, 1920, 1080, 60)];
    let s = Settings { capture_mode: "game".into(), ..Default::default() };
    let t = Target { hwnd: 0x77, pid: 7, exe: "x.exe".into(), name: "X".into(), monitor: 1, width: 1920, height: 1080 };
    let dda = cfg_dda(&s, &t, &mons[1]);
    r.check("cfg: exclusive fullscreen records the game's monitor by Desktop Duplication", dda.method == "dda" && dda.window == 0 && dda.monitor == 1 && CaptureCfg { method: s.method.clone(), ..dda.clone() } == cfg_for(&s, &t, &mons[1], false), &format!("{} monitor {}", dda.method, dda.monitor));
    let a = crate::recorder::capture_args(&dda, "nvenc", "dda", false, true);
    r.check("args: that capture is ddagrab of the game's monitor", a.iter().any(|x| x.starts_with("ddagrab=output_idx=1:")), "");
    {
        let mut st = state().lock().unwrap();
        *st = State::default();
        st.target = Some(t.clone());
        st.source = Some(Source::Park);
    }
    let parked = core::capture_cfgs(&s).is_empty();
    state().lock().unwrap().source = Some(Source::MonitorDda);
    let ex = core::capture_cfgs(&s);
    state().lock().unwrap().source = Some(Source::Monitor);
    let mo = core::capture_cfgs(&s);
    r.check("cfgs: paused gives nothing (the buffer is kept), exclusive gives Desktop Duplication, a refused window its monitor", parked && ex.first().is_some_and(|c| c.method == "dda" && c.window == 0) && mo.first().is_some_and(|c| c.window == 0 && c.method == s.method), "");
    state().lock().unwrap().why = Why { code: "exclusive".into(), game: "X".into(), monitor: 1, evidence: vec!["known".into()], ..Default::default() };
    r.check("status: the reason is given in game mode while clipping, not in desktop mode or paused", why_of(&s, true).code == "exclusive" && why_of(&Settings::default(), true).code.is_empty() && why_of(&s, false).code.is_empty(), "");
    *state().lock().unwrap() = State::default();
    let dda_set = Settings { method: "dda".into(), capture_mode: "game".into(), ..Default::default() };
    let w = Why { code: "no_window_capture".into(), game: "Terraria".into(), detail: "border".into(), ..Default::default() };
    let f = Why { code: "window_failed".into(), game: "tModLoader".into(), detail: "no_picture".into(), ..Default::default() };
    let json = serde_json::to_string(&w).unwrap_or_default();
    r.check("why: \"window capture is not available\" and \"gave no picture\" say why, in the log line and to the UI", (util::find_exe(&dda_set.ffmpeg_path, "ffmpeg").is_none() || method_detail(&dda_set) == "setting_dda") && w.line().contains("Screenshot borders") && f.line().contains("12 s without one frame") && json.contains("\"detail\":\"border\"") && Why { code: "window".into(), ..Default::default() }.line() == "recording the game's window", &format!("{} | {} | {json}", w.line(), f.line()));
    let mut m2 = mons.to_vec();
    m2[1].x = 2560;
    r.check("monitor of a window: by its device name first, then by position, else the main one", win::monitor_index_of(&m2, "DISPLAY2", -5, -5) == 1 && win::monitor_index_of(&m2, "", 2560, 0) == 1 && win::monitor_index_of(&m2, "DISPLAY9", 7, 7) == 0, "");
    {
        let ids = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<String>>();
        let mut st = Settings { monitor: 1, ..Settings::default() };
        st.keybinds = vec![crate::settings::Keybind { id: "a".into(), key: "F9".into(), monitor: 2, ..Default::default() }, crate::settings::Keybind { id: "b".into(), key: "F10".into(), ..Default::default() }];
        let (keep, notes) = st.follow_monitors(&ids(&["A", "B", "C"]));
        r.check("monitors: settings of an older version take the ids of the monitors they name", keep && notes.is_empty() && st.monitor_id == "B" && st.keybinds[0].monitor_id == "C" && st.keybinds[1].monitor_id.is_empty() && st.monitor == 1, &format!("{} {:?}", st.monitor_id, notes));
        let (keep, notes) = st.follow_monitors(&ids(&["B", "A", "C"]));
        r.check("monitors: the capture monitor follows its screen to its new number", keep && notes.len() == 1 && st.monitor == 0 && st.keybinds[0].monitor == 2 && st.keybinds[1].monitor == -1, &format!("{} {notes:?}", st.monitor));
        let (_, notes) = st.follow_monitors(&ids(&["B", "A"]));
        r.check("monitors: a keybind whose monitor is gone clips the capture monitor, and says so", notes.len() == 1 && st.keybinds[0].monitor == crate::settings::LOST_MONITOR && st.keybinds[0].monitor_id == "C" && core::bind_monitor(&st, &st.keybinds[0], 2) == 0, &format!("{}", st.keybinds[0].monitor));
        st.monitor = 1;
        st.monitor_id = "A".into();
        let _ = st.follow_monitors(&ids(&["B"]));
        r.check("monitors: a capture monitor that is gone gives the main one and keeps its id", st.monitor == 0 && st.monitor_id == "A", &format!("{} {}", st.monitor, st.monitor_id));
        let (_, notes) = st.follow_monitors(&ids(&["B", "C", "A"]));
        r.check("monitors: both are back where their screens are when those return", st.monitor == 2 && st.keybinds[0].monitor == 1 && notes.len() == 2, &format!("{} {} {notes:?}", st.monitor, st.keybinds[0].monitor));
        let old = st.clone();
        st.monitor = 0;
        st.keybinds[1].monitor = 1;
        st.name_monitors(&old, &ids(&["B", "C", "A"]));
        let quiet = st.clone().follow_monitors(&ids(&["B", "C", "A"]));
        r.check("monitors: a monitor picked by hand is remembered by its id, and stays picked", st.monitor_id == "B" && st.keybinds[1].monitor_id == "C" && st.keybinds[0].monitor_id == "C" && quiet == (false, vec![]), &format!("{} {quiet:?}", st.monitor_id));
    }
    let lib = gamedetect::Library { installs: vec![gamedetect::Install { store: "epic", name: "Rocket League".into(), dir: r"d:\epic\rocketleague\".into() }] };
    let rl = wi(9, 90, r"D:\Epic\rocketleague\Binaries\Win64\RocketLeague.exe");
    let tool = wi(10, 91, r"C:\Tools\thing.exe");
    let cloaked = WinInfo { cloaked: true, ..wi(11, 92, r"C:\Games2\hidden.exe") };
    let rows = menu_rows_with(&[rl, tool, cloaked], &Marks::none(), "", &lib, None);
    r.check("menu: each program says why it is a game (known, Epic library), others nothing; hidden windows are left out", rows.len() == 2 && rows[0].why.contains(&"library:epic".to_string()) && rows[0].why.contains(&"known".to_string()) && rows[1].why.is_empty() && !rows[1].game && rows[0].path.ends_with("RocketLeague.exe"), &format!("{:?}", rows.iter().map(|x| (&x.exe, &x.why)).collect::<Vec<_>>()));
}

fn test_other_monitors(r: &mut Report) {
    use crate::recorder::Recorder;
    let dir = util::data_dir().join("capmode-test").join("others");
    let _ = std::fs::create_dir_all(&dir);
    let mons = [mon(0, 2560, 1440, 144), Monitor { x: 2560, ..mon(1, 1920, 1080, 60) }];
    let key2 = crate::settings::Keybind { id: "m2".into(), key: "F9".into(), action: "clip".into(), seconds: 60, monitor: 1, ..Default::default() };
    let mut desk = Settings { buffer: "ram".into(), ..Default::default() };
    desk.keybinds.push(key2);
    let game = Settings { capture_mode: "game".into(), ..desk.clone() };
    let quiet = |mut c: CaptureCfg| {
        c.ffmpeg = None;
        c.buffer_dir = dir.clone();
        c
    };
    let desk_cfgs: Vec<CaptureCfg> = core::capture_plan(&desk, 2).into_iter().map(|(m, secs)| quiet(core::capture_cfg_for(&desk, &mons[m as usize], secs))).collect();
    let t = Target { hwnd: 0x10, pid: 7, exe: "g.exe".into(), name: "G".into(), monitor: 0, width: 1920, height: 1080 };
    let gwin = |t: &Target, m: usize| quiet(CaptureCfg { game: true, ..cfg_for(&game, t, &mons[m], true) });
    let gmon = |t: &Target, m: usize| quiet(CaptureCfg { game: true, ..cfg_dda(&game, t, &mons[m]) });
    let others = |g: Option<&CaptureCfg>| other_monitors(&game, &mons, g).into_iter().map(quiet).collect::<Vec<_>>();

    let w0 = gwin(&t, 0);
    let o = others(Some(&w0));
    r.check("others: the game's window, and the monitor its keybind names, as desktop mode records it", o.len() == 1 && o[0].monitor == 1 && !o[0].game && CaptureCfg { desktop_audio: desk_cfgs[1].desktop_audio, ..o[0].clone() } == desk_cfgs[1], &format!("{:?}", o.iter().map(|c| c.monitor).collect::<Vec<_>>()));
    r.check("others: their sound switches are GAME mode's (the shared audio capture stays as it is)", o[0].desktop_audio == game.game_desktop_audio && o[0].mic == game.mic, "");
    let t1 = Target { monitor: 1, ..t.clone() };
    r.check("others: the game as a window on that very monitor: both run (different pictures)", others(Some(&gwin(&t1, 1))).iter().any(|c| c.monitor == 1), "");
    r.check("others: the game recorded as that whole monitor: one capture, not two", others(Some(&gmon(&t1, 1))).is_empty(), "");
    r.check("others: no game (waiting or parked): the monitor keeps its capture", others(None).len() == 1, "");
    r.check("others: the capture monitor itself is the game's, never a second capture", !others(None).iter().any(|c| c.monitor == 0), "");
    let args = |c: &CaptureCfg| crate::recorder::capture_args(c, "x264", "wgc", false, true);
    r.check("others: the monitor's ffmpeg command is the same in both modes", args(&o[0]) == args(&desk_cfgs[1]), "");

    let ts = dir.join("v.ts");
    let made = util::find_exe("", "ffmpeg").is_some_and(|f| {
        util::hidden_cmd(&f).args(["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=4", "-c:v", "libx264", "-preset", "ultrafast", "-g", "30", "-pix_fmt", "yuv420p", "-f", "mpegts"]).arg(&ts).stdin(std::process::Stdio::null()).output().is_ok_and(|o| o.status.success())
    });
    let header = std::fs::read(&ts).unwrap_or_default();
    let rec = Recorder::new();
    let _ = rec.test_no_devices();
    let id_of = |rec: &Recorder, game: bool, m: u32| rec.stats().captures.iter().find(|c| c.game == game && c.monitor == m).map(|c| c.id);
    rec.start(desk_cfgs.clone());
    let m1 = id_of(&rec, false, 1);
    rec.drop_game();
    rec.start([vec![w0.clone()], o.clone()].concat());
    r.check("switch to GAME: the second monitor's capture is NOT restarted (same pipeline, its buffer kept)", m1.is_some() && id_of(&rec, false, 1) == m1, &format!("{m1:?} -> {:?}", id_of(&rec, false, 1)));
    r.check("switch to GAME: the game's capture is new and first; the desktop's capture of the main monitor is gone", rec.stats().captures.first().is_some_and(|c| c.game && c.window == 0x10) && id_of(&rec, false, 0).is_none() && rec.stats().captures.len() == 2, "");
    rec.test_feed(&header, util::now_secs() - 0.5, &[]);
    let g0 = id_of(&rec, true, 0);
    rec.start(o.clone());
    let st = rec.stats();
    r.check("game parked: its capture waits with its buffer, the other monitor goes on", st.captures.len() == 1 && st.captures[0].monitor == 1 && !st.captures[0].game && rec.buffered_cfgs().len() == 2 && !rec.game_capturing() && id_of(&rec, false, 1) == m1, &format!("{} running, {} kept", st.captures.len(), rec.buffered_cfgs().len()));
    r.check("game parked: status says waiting (the other monitor's capture is not the game's)", status_of(&game, true, &st.captures).1 == "waiting", "");
    let gs = rec.snapshot_game(30.0);
    r.check("game parked: the game's key still saves what the game's buffer holds", made && gs.as_ref().is_ok_and(|v| v.3.game && v.0.duration > 3.0), &format!("{:?}", gs.as_ref().map(|v| v.0.duration).err()));
    r.check("game parked: the other monitor's key clips its own buffer, not the game's", rec.snapshot(30.0, Some(1)).map(|v| v.3.game).unwrap_or(false) == false, "");
    rec.start([vec![w0.clone()], o.clone()].concat());
    r.check("the game comes back: the same game capture resumes, the other monitor untouched", id_of(&rec, true, 0) == g0 && rec.game_capturing() && id_of(&rec, false, 1) == m1, "");
    let gm1 = gmon(&t1, 1);
    rec.start([vec![gm1.clone()], others(Some(&gm1))].concat());
    rec.test_feed(&header, util::now_secs() - 0.5, &[]);
    let st = rec.stats();
    let snap1 = rec.snapshot(30.0, Some(1));
    r.check("the game as monitor 2: one capture of monitor 2, and monitor 2's key clips the game's buffer", st.captures.iter().filter(|c| c.monitor == 1).count() == 1 && made && snap1.as_ref().is_ok_and(|v| v.3.game && v.3.method == "dda"), &format!("{} captures", st.captures.len()));
    rec.start([vec![w0.clone()], o.clone()].concat());
    let m1b = id_of(&rec, false, 1);
    rec.drop_game();
    rec.start(desk_cfgs.clone());
    r.check("switch back to DESKTOP: monitor 2 keeps its capture, the game's capture and buffer are gone", m1b.is_some() && id_of(&rec, false, 1) == m1b && rec.stats().captures.iter().all(|c| !c.game) && rec.snapshot_game(5.0).is_err(), "");
    rec.drop_game();
    rec.start(o.clone());
    r.check("GAME with no game since the switch: the game's key finds no game; monitor 2 records", rec.snapshot_game(5.0).err().as_deref() == Some("No game is running") && id_of(&rec, false, 1) == m1b, "");
    r.check("desktop mode: its list is as before (no game capture)", desk_cfgs.len() == 2 && desk_cfgs.iter().all(|c| !c.game), "");
    rec.stop();
    *state().lock().unwrap() = State::default();
    let _ = std::fs::remove_dir_all(&dir);
}

fn test_args(r: &mut Report) {
    use crate::recorder::capture_args;
    let base = CaptureCfg {
        ffmpeg: None,
        monitor: 1,
        width: 2560,
        height: 1440,
        scaled: false,
        fps: 60,
        hz: 144,
        quality: "high".into(),
        bitrate: 0,
        encoder: "nvenc".into(),
        method: "auto".into(),
        cursor: true,
        desktop_audio: true,
        mic: true,
        max_secs: 35.0,
        buffer: "ram".into(),
        buffer_ram_secs: 30.0,
        buffer_dir: util::tmp_dir(),
        window: 0,
        game: false,
        light: false,
    };
    let filter = |c: &CaptureCfg, method: &str| -> String {
        let a = capture_args(c, "nvenc", method, false, true);
        a.iter().position(|x| x == "-filter_complex").and_then(|i| a.get(i + 1).cloned()).unwrap_or_default()
    };
    let desk = filter(&base, "wgc");
    r.check("args: desktop mode is the monitor, no size given", desk.starts_with("gfxcapture=monitor_idx=1:max_framerate=") && !desk.contains("hwnd") && !desk.contains(":width="), &desk);
    let win = CaptureCfg { window: 0x50a3c, width: 1918, height: 1078, ..base.clone() };
    let wf = filter(&win, "wgc");
    r.check("args: game mode captures the window by its handle, at its size, fitted whole", wf.starts_with(&format!("gfxcapture=hwnd={}:max_framerate=", 0x50a3c)) && !wf.contains("monitor_idx") && wf.contains(":width=1918:height=1078:resize_mode=scale_aspect:scale_mode=bicubic") && wf.contains(":display_border=0"), &wf);
    let ws = CaptureCfg { scaled: true, width: 1280, height: 720, ..win.clone() };
    let sf = filter(&ws, "wgc");
    r.check("args: a capped window is scaled to the capped size", sf.contains(":width=1280:height=720:resize_mode=scale_aspect"), &sf);
    let ms = filter(&CaptureCfg { scaled: true, width: 1920, height: 1080, ..base.clone() }, "wgc");
    r.check("args: a scaled monitor is as before", ms.contains("gfxcapture=monitor_idx=1:") && ms.contains(":width=1920:height=1080:resize_mode=scale:scale_mode=bicubic"), &ms);
    r.check("args: the frame thinning stays (drop-only select)", wf.contains(",select='if(gte(t+"), &wf);
    let same_rest = |a: &[String], b: &[String]| a.len() == b.len() && a.iter().zip(b).filter(|(x, y)| x != y).count() == 1;
    r.check("args: only the source differs between window and monitor", same_rest(&capture_args(&base, "nvenc", "wgc", false, true), &capture_args(&CaptureCfg { window: 7, ..base.clone() }, "nvenc", "wgc", false, true)), "");
    let fb = filter(&CaptureCfg { window: 0, ..win.clone() }, "wgc");
    r.check("args: the fallback (window 0) is the monitor capture", fb.starts_with("gfxcapture=monitor_idx=1:"), &fb);
    let dda = filter(&base, "dda");
    r.check("args: Desktop Duplication never sleeps, and gives the rate", dda.starts_with("ddagrab=output_idx=1:framerate=660:") && dda.contains(",fps=60,"), &dda);
    let lighter = filter(&CaptureCfg { light: true, ..base.clone() }, "dda");
    r.check("args: the lighter capture leaves it as it was", lighter == "ddagrab=output_idx=1:framerate=60:draw_mouse=1", &lighter);
}

fn test_recorder(r: &mut Report) {
    use crate::recorder::Recorder;
    let dir = util::data_dir().join("capmode-test").join("rec");
    let cfg = |window: u64, w: u32, h: u32| CaptureCfg {
        ffmpeg: None,
        monitor: 0,
        width: w,
        height: h,
        scaled: false,
        fps: 60,
        hz: 60,
        quality: "high".into(),
        bitrate: 0,
        encoder: "x264".into(),
        method: "wgc".into(),
        cursor: true,
        desktop_audio: false,
        mic: false,
        max_secs: 35.0,
        buffer: "ram".into(),
        buffer_ram_secs: 30.0,
        buffer_dir: dir.clone(),
        window,
        game: false,
        light: false,
    };
    let rec = Recorder::new();
    let ids = |rec: &Recorder| rec.stats().captures.iter().map(|c| (c.id, c.window)).collect::<Vec<_>>();
    rec.start(Vec::new());
    r.check("recorder: no game: clipping stays on and waits with nothing to capture", rec.is_running() && rec.current_cfgs().is_empty() && rec.stats().captures.is_empty(), "");
    rec.start(vec![cfg(0x10, 1920, 1080)]);
    let a = ids(&rec);
    r.check("recorder: a game appears: its window is captured", a.len() == 1 && a[0].1 == 0x10 && rec.current_cfgs() == vec![cfg(0x10, 1920, 1080)], &format!("{a:?}"));
    rec.start(vec![cfg(0x20, 1920, 1080)]);
    let b = ids(&rec);
    r.check("recorder: another game's window of the same size: same buffer, new window", b.len() == 1 && b[0].0 == a[0].0 && b[0].1 == 0x20 && rec.current_cfgs() == vec![cfg(0x20, 1920, 1080)], &format!("{a:?} -> {b:?}"));
    rec.start(vec![cfg(0x20, 1920, 1080)]);
    r.check("recorder: the same window again changes nothing", ids(&rec) == b, "");
    rec.start(vec![cfg(0x30, 1280, 720)]);
    let c = ids(&rec);
    r.check("recorder: another size starts a new capture", c.len() == 1 && c[0].0 != b[0].0 && c[0].1 == 0x30, &format!("{c:?}"));
    rec.start(vec![cfg(0, 1280, 720)]);
    let d = ids(&rec);
    r.check("recorder: window to monitor (the fallback) is a new capture", d.len() == 1 && d[0].0 != c[0].0 && d[0].1 == 0, &format!("{d:?}"));
    rec.start(vec![cfg(0x40, 1280, 720)]);
    r.check("recorder: a monitor capture never turns into a window capture in place", ids(&rec)[0].0 != d[0].0, "");
    rec.start(Vec::new());
    r.check("recorder: the game exits: the capture stops, clipping waits", rec.is_running() && rec.current_cfgs().is_empty(), "");
    let snap = rec.snapshot(5.0, None).err().unwrap_or_default();
    r.check("recorder: a clip while waiting has nothing to save", !snap.is_empty(), &snap);
    rec.stop();
    r.check("recorder: pause stops waiting too", !rec.is_running(), "");
    let s = Settings::default();
    let cfgs = core::capture_cfgs(&s);
    r.check("desktop mode: monitors with desktop sound, no window", !cfgs.is_empty() && cfgs.iter().all(|c| c.window == 0 && c.desktop_audio == s.desktop_audio), "");
    let g = Settings { capture_mode: "game".into(), ..Default::default() };
    state().lock().unwrap().target = None;
    r.check("game mode with no game: nothing to capture", core::capture_cfgs(&g).is_empty(), "");
    let mons = win::monitors();
    state().lock().unwrap().target = Some(Target { hwnd: 0x99, pid: 1, exe: "x.exe".into(), name: "X".into(), monitor: 0, width: 1600, height: 900 });
    let gc = core::capture_cfgs(&g);
    let wok = window_capture_ok(&g);
    r.check("game mode with a game: one capture, its window when this PC can capture one", gc.len() == 1 && !gc[0].desktop_audio && (if wok { gc[0].window == 0x99 && (gc[0].width, gc[0].height) == (1600, 900) } else { gc[0].window == 0 }), &format!("window capture {}, {} monitors", if wok { "available" } else { "not available" }, mons.len()));
    state().lock().unwrap().mem.failed.push(0x99);
    r.check("game mode: a window that failed twice is recorded as its monitor", core::capture_cfgs(&g).first().is_some_and(|c| c.window == 0), "");
    let caps = vec![CapStats { id: 1, monitor: 0, window: 0, game: true, primary: true, status: Default::default(), frames: 0, frames_here: 0, video_bytes: 0, video_disk_bytes: 0, buffer_secs: 0.0, max_secs: 35.0 }];
    r.check("status: that is told apart from no window capture", status_of(&g, true, &caps).1 == "screen_failed", "");
    *state().lock().unwrap() = State::default();
    let _ = std::fs::remove_dir_all(util::data_dir().join("capmode-test"));
}

fn band(ffmpeg: &std::path::Path, file: &std::path::Path, stream: u32, freq: u32) -> f64 {
    let out = util::hidden_cmd(ffmpeg)
        .args(["-hide_banner", "-nostdin", "-i"])
        .arg(file)
        .args(["-map", &format!("0:a:{stream}"), "-af", &format!("bandpass=f={freq}:width_type=q:w=8,bandpass=f={freq}:width_type=q:w=8,volumedetect"), "-f", "null", "-"])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .output();
    let Ok(out) = out else { return -999.0 };
    String::from_utf8_lossy(&out.stderr).lines().find_map(|l| l.split("mean_volume:").nth(1).and_then(|v| v.trim().trim_end_matches("dB").trim().parse().ok())).unwrap_or(-999.0)
}

fn tone(freq: f64, secs: f64) -> Vec<i16> {
    let n = (secs * 48_000.0) as usize;
    (0..n).flat_map(|i| {
        let v = ((i as f64 / 48_000.0) * freq * std::f64::consts::TAU).sin() * 0.3 * 32767.0;
        [v as i16, v as i16]
    }).collect()
}

fn test_refused_clips(r: &mut Report) {
    let core = crate::core::Core::new();
    let mut heard = |name: &str, mode: &str, sound: bool, running: bool, wanted: u32| {
        core.rec.stop();
        core.apply_settings(Settings { capture_mode: mode.into(), sound, sound_volume: 0, ..Settings::default() });
        if running {
            core.rec.wait();
        }
        let before = crate::sound::failed_plays();
        let clip = core.clip_blocking(30, -1);
        let played = crate::sound::failed_plays() - before;
        r.check(name, clip.is_err() && played == wanted, &format!("{:?}, played {played}", clip.err()));
    };
    heard("refused clip: paused, the failure sound once", "desktop", true, false, 1);
    heard("refused clip: nothing in the buffer, the failure sound once", "desktop", true, true, 1);
    heard("refused clip: no game in GAME mode, the failure sound once", "game", true, true, 1);
    heard("refused clip: silent with the sound off", "desktop", false, false, 0);
    core.rec.stop();

    core.hotkey_guarded(|| {
        let _held = core.settings.lock().unwrap();
        panic!("on purpose, for the test");
    });
    let went = core.watch_guarded(|| {
        let _held = (core.settings.lock().unwrap(), core.lib.lock().unwrap());
        panic!("on purpose, for the test");
    });
    r.check("watch: a turn that fails leaves nothing locked", !went && core.settings.lock().is_ok() && core.lib.lock().is_ok(), "");
    let id = core.settings().keybinds.first().map(|k| k.id.clone()).unwrap_or_default();
    let before = crate::sound::failed_plays();
    core.apply_settings(Settings { sound: true, sound_volume: 0, ..Settings::default() });
    core.hotkey_guarded(|| core.on_hotkey(&id));
    let until = std::time::Instant::now() + std::time::Duration::from_secs(5);
    while crate::sound::failed_plays() == before && std::time::Instant::now() < until {
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    r.check("keybinds: one that fails inside Glint does not end the others", crate::sound::failed_plays() == before + 1, "");
}

fn test_clips(r: &mut Report) {
    use crate::audio::{Pcm, Plan};
    use crate::clip::{self, audio_titles};
    use crate::procaudio::{GameAudio, RingCfg};
    use crate::recorder::Snapshot;
    use std::path::Path;
    let dir = util::data_dir().join("capmode-test").join("clips");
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
    let s = Settings { clips_dir: dir.to_string_lossy().into_owned(), game_folders: false, mic_denoise: false, capture_mode: "game".into(), ..Default::default() };
    let ga = GameAudio::new();
    ga.sync(None, RingCfg { max_secs: 1e9, window: None, dir: dir.clone() });
    ga.feed(&tone(500.0, 4.0), 100.0);
    let empty = GameAudio::new();
    let segs = [(100.0, 104.0)];
    let write = |game: &GameAudio, mic: bool, label: &str| {
        let cap = clip::Capture {
            snap: Snapshot { header: header.clone(), gops: Vec::new(), segments: segs.to_vec(), duration: 4.0, lead: 0.0, moves: Vec::new() },
            desk: Some(Pcm { rate: 48_000, data: tone(1000.0, 4.0) }),
            mic: mic.then(|| Pcm { rate: 48_000, data: tone(3000.0, 4.0) }),
            game: game.plan(&segs).map(Plan::read),
            game_other_output: false,
            game_who: Vec::new(),
            apps: Vec::new(),
            rest: None,
            width: 320,
            height: 180,
            fps: 30,
        };
        clip::write_game(&s, cap, label)
    };
    let mut full = None;
    for (label, game, mic, want) in [("game + mic", &ga, true, vec!["Mix", "Microphone", "Game"]), ("game only", &ga, false, vec!["Game"]), ("mic only", &empty, true, vec!["Microphone"])] {
        match write(game, mic, label) {
            Ok(m) => {
                let got = audio_titles(&ffmpeg, Path::new(&m.path));
                r.check(&format!("game clip {label}: tracks {want:?}"), got == want && m.audio_tracks as usize == want.len(), &format!("{got:?}"));
                if label == "game + mic" {
                    full = Some(m);
                }
            }
            Err(e) => r.check(&format!("game clip {label}"), false, &e),
        }
    }
    let Some(full) = full else { return };
    let p = Path::new(&full.path);
    let lv = |stream: u32| (band(&ffmpeg, p, stream, 500), band(&ffmpeg, p, stream, 1000), band(&ffmpeg, p, stream, 3000));
    let (m5, m1, m3) = lv(0);
    r.check("game clip: the Mix is game + mic, nothing of the desktop", m5 - m1 > 20.0 && m3 - m1 > 20.0, &format!("500 {m5:.1}, 1000 {m1:.1}, 3000 {m3:.1} dB"));
    let (g5, g1, g3) = lv(2);
    r.check("game clip: track 3 is the game alone", g5 - g1 > 20.0 && g5 - g3 > 20.0, &format!("500 {g5:.1}, 1000 {g1:.1}, 3000 {g3:.1} dB"));
    let (k5, k1, k3) = lv(1);
    r.check("game clip: track 2 is the microphone alone", k3 - k5 > 20.0 && k3 - k1 > 20.0, &format!("500 {k5:.1}, 1000 {k1:.1}, 3000 {k3:.1} dB"));
    match crate::editor::audio_tracks(&s, &full) {
        Ok(t) => {
            let got: Vec<&str> = t.iter().map(|x| x.title.as_str()).collect();
            r.check("editor: the game clip's rows are Mix, Microphone, Game", got == ["Mix", "Microphone", "Game"], &format!("{got:?}"));
        }
        Err(e) => r.check("editor: the game clip's rows", false, &e),
    }
    match clip::trim(&s, &full, 0.0, 4.0, false) {
        Ok(m) => {
            let got = audio_titles(&ffmpeg, Path::new(&m.path));
            r.check("trim without the microphone keeps the game", got == ["Game"], &format!("{got:?}"));
        }
        Err(e) => r.check("trim without the microphone", false, &e),
    }
    let cap = clip::Capture {
        snap: Snapshot { header: header.clone(), gops: Vec::new(), segments: segs.to_vec(), duration: 4.0, lead: 0.0, moves: Vec::new() },
        desk: Some(Pcm { rate: 48_000, data: tone(1000.0, 4.0) }),
        mic: Some(Pcm { rate: 48_000, data: tone(3000.0, 4.0) }),
        game: None,
        game_other_output: false,
        game_who: Vec::new(),
        apps: Vec::new(),
        rest: None,
        width: 320,
        height: 180,
        fps: 30,
    };
    match clip::write(&Settings { capture_mode: "desktop".into(), ..s.clone() }, cap, "desktop") {
        Ok(m) => {
            let got = audio_titles(&ffmpeg, Path::new(&m.path));
            r.check("desktop clip: still Mix, Desktop, Microphone", got == ["Mix", "Desktop", "Microphone"], &format!("{got:?}"));
        }
        Err(e) => r.check("desktop clip", false, &e),
    }
    let both = Settings { game_desktop_audio: true, ..s.clone() };
    r.check("clip path: game mode takes write_game, with desktop sound write", game_only(&s) && !game_only(&both) && !game_only(&Settings::default()), "");
    let cap = clip::Capture {
        snap: Snapshot { header: header.clone(), gops: Vec::new(), segments: segs.to_vec(), duration: 4.0, lead: 0.0, moves: Vec::new() },
        desk: Some(Pcm { rate: 48_000, data: vec![0; 4 * 48_000 * 2] }),
        mic: Some(Pcm { rate: 48_000, data: tone(3000.0, 4.0) }),
        game: ga.plan(&segs).map(Plan::read),
        game_other_output: true,
        game_who: Vec::new(),
        apps: Vec::new(),
        rest: None,
        width: 320,
        height: 180,
        fps: 30,
    };
    match clip::write(&both, cap, "game with desktop sound") {
        Ok(m) => {
            let p = Path::new(&m.path);
            let got = audio_titles(&ffmpeg, p);
            let (m5, m3) = (band(&ffmpeg, p, 0, 500), band(&ffmpeg, p, 0, 3000));
            r.check("game mode with desktop sound, the game on another output: track 1 holds the game and the mic", got == ["Mix", "Desktop", "Microphone", "Game"] && m5 > -40.0 && m3 > -40.0, &format!("{got:?}, 500 {m5:.1}, 3000 {m3:.1} dB"));
        }
        Err(e) => r.check("game mode with desktop sound, the game on another output", false, &e),
    }
    ga.off();
    test_switch(r, &header);
    test_waiting(r, &ffmpeg, &header, &s);
    test_restart(r, &ffmpeg, &header, &s);
    let _ = std::fs::remove_dir_all(util::data_dir().join("capmode-test"));
}

fn test_switch(r: &mut Report, ts: &[u8]) {
    use crate::recorder::Recorder;
    let dir = util::data_dir().join("capmode-test").join("switch");
    let _ = std::fs::create_dir_all(&dir);
    let cfg = |desk: bool, mic: bool| CaptureCfg {
        ffmpeg: None,
        monitor: 0,
        width: 320,
        height: 180,
        scaled: false,
        fps: 30,
        hz: 60,
        quality: "high".into(),
        bitrate: 0,
        encoder: "x264".into(),
        method: "wgc".into(),
        cursor: true,
        desktop_audio: desk,
        mic,
        max_secs: 35.0,
        buffer: "ram".into(),
        buffer_ram_secs: 30.0,
        buffer_dir: dir.clone(),
        window: 0x10,
        game: false,
        light: false,
    };
    let rec = Recorder::new();
    let starts0 = rec.test_no_devices();
    rec.start(vec![cfg(false, false)]);
    let id0 = rec.stats().captures.first().map(|c| c.id);
    rec.test_feed(ts, util::now_secs() - 0.5, &tone(3000.0, 4.0));
    let s1 = rec.test_no_devices();
    rec.start(vec![cfg(true, false)]);
    let s2 = rec.test_no_devices();
    let kept = rec.snapshot(30.0, None).is_ok_and(|v| v.0.duration > 3.0);
    r.check("switch: desktop sound on keeps the picture's capture and its buffer", rec.stats().captures.first().map(|c| c.id) == id0 && kept, &format!("{:?} -> {:?}", id0, rec.stats().captures.first().map(|c| c.id)));
    r.check("switch: the shared audio capture is restarted for it", s1 == starts0 + 1 && s2 == s1 + 1 && rec.current_cfgs() == vec![cfg(true, false)], &format!("starts {starts0} {s1} {s2}"));
    rec.start(vec![cfg(true, false)]);
    r.check("switch: the same switches again restart nothing", rec.test_no_devices() == s2, "");
    rec.start(vec![cfg(false, false)]);
    let desk = rec.snapshot(30.0, None).ok().and_then(|v| v.1);
    r.check("switch: desktop sound off drops the desktop ring, the picture stays", rec.stats().captures.first().map(|c| c.id) == id0 && desk.is_none(), "");
    let other = CaptureCfg { width: 640, height: 360, ..cfg(false, false) };
    rec.start(vec![other]);
    r.check("switch: a change of the picture still restarts the capture", rec.stats().captures.first().map(|c| c.id) != id0, "");
    rec.stop();
}

fn test_restart(r: &mut Report, ffmpeg: &std::path::Path, ts: &[u8], s: &Settings) {
    use crate::clip;
    use crate::recorder::Recorder;
    let dir = util::data_dir().join("capmode-test").join("restart");
    let _ = std::fs::create_dir_all(&dir);
    let (src, old) = (dir.join("new.ts"), dir.join("old.ts"));
    let shifted = std::fs::write(&src, ts).is_ok()
        && util::hidden_cmd(ffmpeg)
            .args(["-hide_banner", "-loglevel", "error", "-y", "-i"])
            .arg(&src)
            .args(["-c", "copy", "-output_ts_offset", "7200", "-f", "mpegts", "-muxdelay", "0", "-muxpreload", "0"])
            .arg(&old)
            .stdin(std::process::Stdio::null())
            .status()
            .is_ok_and(|x| x.success());
    let cfg = CaptureCfg { ffmpeg: None, monitor: 0, width: 320, height: 180, scaled: false, fps: 30, hz: 60, quality: "high".into(), bitrate: 0, encoder: "x264".into(), method: "wgc".into(), cursor: true, desktop_audio: false, mic: false, max_secs: 35.0, buffer: "ram".into(), buffer_ram_secs: 30.0, buffer_dir: dir.clone(), window: 0x10, game: false, light: false };
    let rec = Recorder::new();
    rec.start(vec![cfg]);
    let end = util::now_secs() - 0.5;
    rec.test_feed(&std::fs::read(&old).unwrap_or_default(), end - 5.0, &[]);
    rec.test_feed(ts, end, &[]);
    let name = "a clip across a capture restart keeps the picture that came after it";
    let snap = rec.snapshot(30.0, None).map(|v| v.0);
    rec.stop();
    let secs = snap.as_ref().map(|x| x.duration).unwrap_or(0.0);
    let desk = Some(crate::audio::Pcm { rate: 48_000, data: tone(1000.0, secs) });
    match snap.and_then(|snap| clip::write(s, clip::Capture { snap, desk, mic: None, game: None, game_other_output: false, game_who: Vec::new(), apps: Vec::new(), rest: None, width: 320, height: 180, fps: 30 }, "restart")) {
        Ok(m) => {
            let shown = crate::library::ffprobe_for(ffmpeg)
                .and_then(|p| util::hidden_cmd(&p).args(["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=duration", "-of", "csv=p=0"]).arg(&m.path).stdin(std::process::Stdio::null()).output().ok())
                .and_then(|o| String::from_utf8_lossy(&o.stdout).trim().parse::<f64>().ok())
                .unwrap_or(0.0);
            r.check(name, shifted && secs > 7.5 && (shown - secs).abs() < 0.5, &format!("{shown:.2} s of picture, {secs:.2} s of sound"));
        }
        Err(e) => r.check(name, false, &e),
    }
}

fn test_waiting(r: &mut Report, ffmpeg: &std::path::Path, ts: &[u8], s: &Settings) {
    use crate::audio::Plan;
    use crate::clip::{self, audio_titles};
    use crate::procaudio::{GameAudio, RingCfg};
    use crate::recorder::Recorder;
    use std::path::Path;
    let dir = util::data_dir().join("capmode-test").join("waiting");
    let _ = std::fs::create_dir_all(&dir);
    let cfg = |window: u64, w: u32, h: u32| CaptureCfg {
        ffmpeg: None,
        monitor: 0,
        width: w,
        height: h,
        scaled: false,
        fps: 30,
        hz: 60,
        quality: "high".into(),
        bitrate: 0,
        encoder: "x264".into(),
        method: "wgc".into(),
        cursor: true,
        desktop_audio: false,
        mic: false,
        max_secs: 35.0,
        buffer: "ram".into(),
        buffer_ram_secs: 30.0,
        buffer_dir: dir.clone(),
        window,
        game: false,
        light: false,
    };
    let rec = Recorder::new();
    rec.start(vec![cfg(0x10, 320, 180)]);
    let id0 = rec.stats().captures.first().map(|c| c.id);
    let end = util::now_secs() - 0.5;
    rec.test_feed(ts, end, &tone(3000.0, 4.0));
    let ga = GameAudio::new();
    ga.sync(None, RingCfg { max_secs: 1e9, window: None, dir: dir.clone() });
    ga.feed(&tone(500.0, 4.0), end - 4.0);
    let before = rec.stats().video_bytes;
    rec.start(Vec::new());
    let st = rec.stats();
    r.check("game exits: clipping waits, nothing is captured, the buffer is kept", rec.is_running() && rec.current_cfgs().is_empty() && st.captures.is_empty() && rec.buffered_cfgs().len() == 1 && before > 0 && st.video_bytes == before, &format!("{before} -> {} bytes", st.video_bytes));
    r.check("game exits: the status says waiting", status_of(&Settings { capture_mode: "game".into(), ..Default::default() }, true, &st.captures).1 == "waiting", "");
    match rec.snapshot(30.0, None) {
        Ok((snap, desk, mic, c)) => {
            r.check("clip while waiting: the buffer still holds the end of the game", enough_to_clip(&snap.segments, 30.0) && (snap.duration - 4.0).abs() < 0.6 && c.window == 0x10, &format!("{:.2} s", snap.duration));
            let game = ga.plan(&snap.segments).map(Plan::read);
            let cap = clip::Capture { snap, desk, mic, game, game_other_output: false, game_who: Vec::new(), apps: Vec::new(), rest: None, width: 320, height: 180, fps: 30 };
            match clip::write_game(s, cap, "Last game") {
                Ok(m) => {
                    let got = audio_titles(ffmpeg, Path::new(&m.path));
                    let p = Path::new(&m.path);
                    let (g5, g3) = (band(ffmpeg, p, 2, 500), band(ffmpeg, p, 1, 3000));
                    r.check("clip while waiting is written: video, the game's sound and the mic of that time", got == ["Mix", "Microphone", "Game"] && (m.duration - 4.0).abs() < 0.6 && g5 > -30.0 && g3 > -30.0, &format!("{got:?} {:.2} s, game {g5:.1} dB, mic {g3:.1} dB", m.duration));
                }
                Err(e) => r.check("clip while waiting is written", false, &e),
            }
        }
        Err(e) => r.check("clip while waiting: the buffer still holds the end of the game", false, &e),
    }
    let short = rec.snapshot(0.5, None);
    r.check("clip while waiting: under a second of the asked range is not enough (toast path)", !short.as_ref().is_ok_and(|v| enough_to_clip(&v.0.segments, 0.5)), &format!("{:?}", short.as_ref().map(|v| v.0.duration).err()));
    rec.start(vec![cfg(0x10, 320, 180)]);
    r.check("the game comes back: the same capture resumes on its buffer", rec.stats().captures.first().map(|c| c.id) == id0 && rec.current_cfgs().len() == 1 && rec.snapshot(30.0, None).is_ok_and(|v| v.0.duration > 3.0), "");
    rec.start(Vec::new());
    rec.start(vec![cfg(0x20, 1280, 720)]);
    r.check("another game of another size: a new capture, the old buffer freed", rec.stats().captures.first().map(|c| c.id) != id0 && rec.buffered_cfgs().len() == 1 && rec.snapshot(30.0, None).is_err(), "");
    rec.stop();
    let old = Recorder::new();
    old.start(vec![cfg(0x30, 320, 180)]);
    old.test_feed(ts, util::now_secs() - 300.0, &[]);
    old.start(Vec::new());
    let res = old.snapshot(30.0, None);
    r.check("clip while waiting with nothing in the asked range: the toast path", old.buffered_cfgs().len() == 1 && !res.as_ref().is_ok_and(|v| enough_to_clip(&v.0.segments, 30.0)), &format!("{:?}", res.as_ref().map(|v| v.0.duration).err()));
    old.stop();
    r.check("pause frees a kept buffer", !old.is_running() && old.buffered_cfgs().is_empty(), "");
    ga.off();
}
