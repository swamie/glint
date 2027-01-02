use crate::audio::{Fader, Level, Pcm};
use crate::procaudio::{AppTap, GameAudio, RingCfg};
use crate::settings::Settings;
use serde::Serialize;
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, OnceLock};

pub const DISCORD: &str = "discord";
pub const DISCORD_EXES: &[&str] = &["discord", "discordptb", "discordcanary", "discorddevelopment", "vesktop", "legcord", "armcord"];

pub fn discord_exes() -> Vec<String> {
    DISCORD_EXES.iter().map(|e| e.to_string()).collect()
}

#[derive(Clone, Debug, PartialEq)]
pub struct Want {
    pub id: String,
    pub name: String,
    pub exes: Vec<String>,
    pub db: f32,
}

struct Entry {
    id: String,
    name: Mutex<String>,
    exes: Vec<String>,
    fader: Arc<Fader>,
    audio: GameAudio,
}

fn reg() -> &'static Mutex<Vec<Arc<Entry>>> {
    static R: OnceLock<Mutex<Vec<Arc<Entry>>>> = OnceLock::new();
    R.get_or_init(|| Mutex::new(Vec::new()))
}

pub fn exe_key(name: &str) -> String {
    let base = name.rsplit(['\\', '/']).next().unwrap_or("").trim().to_ascii_lowercase();
    base.strip_suffix(".exe").unwrap_or(&base).to_string()
}

pub fn wanted(s: &Settings) -> Vec<Want> {
    let mut out: Vec<Want> = Vec::new();
    if s.discord_audio || crate::split::on(s) {
        out.push(Want { id: DISCORD.into(), name: "Discord".into(), exes: discord_exes(), db: s.discord_gain_db });
    }
    for a in &s.app_sources {
        let exe = exe_key(&a.exe);
        if !a.on || exe.is_empty() || a.id.is_empty() || out.iter().any(|w| w.id == a.id || w.exes.contains(&exe)) {
            continue;
        }
        let name = a.name.trim();
        out.push(Want { id: a.id.clone(), name: if name.is_empty() { exe.clone() } else { name.to_string() }, exes: vec![exe], db: a.gain_db });
    }
    out
}

pub fn set_gains(s: &Settings) {
    let want = wanted(s);
    for e in reg().lock().unwrap().iter() {
        if let Some(w) = want.iter().find(|w| w.id == e.id) {
            e.fader.set_db(w.db);
        }
    }
}

pub fn sync(s: &Settings, cfg: Option<RingCfg>) {
    let want = if cfg.is_some() { wanted(s) } else { Vec::new() };
    let mut reg = reg().lock().unwrap();
    reg.retain(|e| {
        let keep = want.iter().any(|w| w.id == e.id && w.exes == e.exes);
        if !keep {
            e.audio.off();
        }
        keep
    });
    let Some(cfg) = cfg else { return };
    if want.is_empty() {
        return;
    }
    #[cfg(windows)]
    let mut procs: Option<Vec<(u32, u32, String)>> = None;
    let mut ordered: Vec<Arc<Entry>> = Vec::new();
    for w in &want {
        let e = match reg.iter().find(|e| e.id == w.id) {
            Some(e) => e.clone(),
            None => {
                let fader = Arc::new(Fader::new(w.db));
                Arc::new(Entry { id: w.id.clone(), name: Mutex::new(w.name.clone()), exes: w.exes.clone(), fader: fader.clone(), audio: GameAudio::new_app(AppTap { name: w.name.clone(), exes: w.exes.clone(), fader }) })
            }
        };
        *e.name.lock().unwrap() = w.name.clone();
        e.fader.set_db(w.db);
        #[cfg(windows)]
        {
            let pid = e.audio.running_pid().or_else(|| tops(procs.get_or_insert_with(crate::win::process_names), &w.exes).first().copied());
            e.audio.sync(pid, cfg.clone());
        }
        #[cfg(not(windows))]
        {
            let _ = &cfg;
            if e.audio.status() != "unavailable" {
                crate::util::log(&format!("{} audio: one program's sound is a Windows feature for now", w.name));
                e.audio.unavailable();
            }
        }
        ordered.push(e);
    }
    *reg = ordered;
}

/// The processes of a program that none of its others started, not even through a helper.
pub fn tops(procs: &[(u32, u32, String)], exes: &[String]) -> Vec<u32> {
    let me = std::process::id();
    let hits: Vec<u32> = procs.iter().filter(|p| p.0 != me && exes.contains(&exe_key(&p.2))).map(|p| p.0).collect();
    if hits.is_empty() {
        return hits;
    }
    let table: Vec<(u32, u32)> = procs.iter().map(|p| (p.0, p.1)).collect();
    hits.iter().copied().filter(|h| !crate::audiotarget::up(*h, &table)[1..].iter().any(|p| hits.contains(p))).collect()
}

pub struct AppPcm {
    pub id: String,
    pub other_output: bool,
    pub who: Vec<(String, u32)>,
    pub name: String,
    pub pcm: Pcm,
}

pub fn plans(segs: &[(f64, f64)]) -> Vec<AppPcm> {
    let list: Vec<Arc<Entry>> = reg().lock().unwrap().clone();
    list.iter().filter_map(|e| e.audio.plan(segs).map(|p| AppPcm { id: e.id.clone(), other_output: e.audio.on_other_output(segs), who: e.audio.who(segs), name: e.name.lock().unwrap().clone(), pcm: p.read() })).collect()
}

/// `GameAudio::align` for each of them.
pub fn align(desk: &Pcm, segs: &[(f64, f64)]) {
    let list: Vec<Arc<Entry>> = reg().lock().unwrap().clone();
    list.iter().for_each(|e| e.audio.align(desk, segs));
}

pub fn unaligned() -> bool {
    reg().lock().unwrap().iter().any(|e| e.audio.unaligned())
}

pub fn lag() -> f64 {
    reg().lock().unwrap().iter().map(|e| e.audio.lag()).fold(0.0, f64::max)
}

pub fn lost_secs(segs: &[(f64, f64)]) -> f64 {
    reg().lock().unwrap().iter().map(|e| e.audio.lost_secs(segs)).sum()
}

pub fn lost_so_far() -> f64 {
    reg().lock().unwrap().iter().map(|e| e.audio.lost_so_far()).sum()
}

pub fn statuses() -> BTreeMap<String, String> {
    reg().lock().unwrap().iter().map(|e| (e.id.clone(), e.audio.status())).collect()
}

pub fn levels() -> BTreeMap<String, Level> {
    reg().lock().unwrap().iter().map(|e| (e.id.clone(), e.fader.level())).collect()
}

pub fn bytes() -> (usize, usize) {
    reg().lock().unwrap().iter().map(|e| e.audio.bytes()).fold((0, 0), |a, b| (a.0 + b.0, a.1 + b.1))
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Program {
    pub exe: String,
    pub name: String,
    pub playing: bool,
}

#[cfg(windows)]
pub fn programs() -> Vec<Program> {
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
    let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    let me = std::process::id();
    let mut paths: Vec<(String, bool)> = Vec::new();
    for pid in crate::procaudio::session_pids().unwrap_or_default() {
        if let Some(p) = crate::win::exe_of(pid) {
            paths.push((p, true));
        }
    }
    for w in crate::win::windows() {
        if w.pid != me && !w.exe.is_empty() {
            paths.push((w.exe.clone(), false));
        }
    }
    let windir = std::env::var("WINDIR").unwrap_or_else(|_| r"C:\Windows".into()).to_ascii_lowercase();
    let mut out: Vec<Program> = Vec::new();
    for (path, playing) in paths {
        let low = path.to_ascii_lowercase();
        let exe = exe_key(&path);
        if exe.is_empty() || exe == "glint" || low.starts_with(&windir) {
            continue;
        }
        if let Some(p) = out.iter_mut().find(|p| p.exe == exe) {
            p.playing |= playing;
            continue;
        }
        let name = crate::win::exe_product(&path).unwrap_or_else(|| path.rsplit(['\\', '/']).next().unwrap_or(&exe).trim_end_matches(".exe").trim_end_matches(".EXE").to_string());
        out.push(Program { exe, name, playing });
    }
    out.sort_by(|a, b| b.playing.cmp(&a.playing).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    out
}

#[cfg(not(windows))]
pub fn programs() -> Vec<Program> {
    Vec::new()
}

pub fn self_test(check: &mut dyn FnMut(&str, bool, String)) {
    let old: Settings = serde_json::from_str(r#"{"game_audio":true,"game_gain_db":3.0}"#).unwrap_or_default();
    check("settings: a file from before 0.1.80 loads with Discord off and no added sources", !old.discord_audio && old.discord_gain_db == 0.0 && old.app_sources.is_empty() && old.game_audio, String::new());
    let mut s = Settings::default();
    check("Discord is the only one on by default, for separate tracks", wanted(&s).iter().all(|w| w.id == DISCORD) && wanted(&s).len() == crate::split::possible() as usize, String::new());
    s.split_audio = false;
    check("without separate tracks no source is on by default", wanted(&s).is_empty(), String::new());
    s.discord_audio = true;
    s.discord_gain_db = -6.0;
    s.app_sources = vec![
        crate::settings::AppSource { id: "a1".into(), name: " Spotify ".into(), exe: r"C:\Apps\Spotify.EXE".into(), on: true, gain_db: 2.0 },
        crate::settings::AppSource { id: "a2".into(), name: "Off".into(), exe: "x".into(), on: false, gain_db: 0.0 },
        crate::settings::AppSource { id: "a3".into(), name: "".into(), exe: "obs64".into(), on: true, gain_db: 0.0 },
        crate::settings::AppSource { id: "a4".into(), name: "No program".into(), exe: "".into(), on: true, gain_db: 0.0 },
    ];
    let w = wanted(&s);
    let ids: Vec<&str> = w.iter().map(|w| w.id.as_str()).collect();
    check("wanted: Discord first, then the added sources that are on and name a program", ids == ["discord", "a1", "a3"], format!("{ids:?}"));
    check("wanted: names trimmed, an empty name is the program's", w[1].name == "Spotify" && w[2].name == "obs64" && w[1].exes == ["spotify"] && w[0].db == -6.0, format!("{w:?}"));
    s.app_sources = [("a1", "vesktop", true), ("a2", "spotify", false), ("a3", r"C:\Apps\Spotify.EXE", true), ("a4", "spotify", true)].map(|(id, exe, on)| crate::settings::AppSource { id: id.into(), name: id.into(), exe: exe.into(), on, gain_db: 0.0 }).to_vec();
    let ids = |s: &Settings| wanted(s).into_iter().map(|w| w.id).collect::<Vec<_>>();
    let both = ids(&s);
    s.discord_audio = false;
    check("wanted: each program once, in Discord's list or named twice; one that is off takes no place", both == ["discord", "a3"] && ids(&s) == ["a1", "a3"], format!("{both:?} {:?}", ids(&s)));
    s.discord_audio = true;
    let procs: Vec<(u32, u32, String)> = vec![
        (5, 1, "Update.exe".into()),
        (10, 5, "Discord.exe".into()),
        (11, 10, "Discord.exe".into()),
        (12, 10, "Discord.exe".into()),
        (13, 11, "Discord.exe".into()),
        (20, 1, "Spotify.exe".into()),
        (21, 20, "Spotify.exe".into()),
        (30, 1, "Spotify.exe".into()),
        (31, 30, "Spotify.exe".into()),
        (40, 1, "vesktop.exe".into()),
        (41, 40, "helper.exe".into()),
        (42, 41, "vesktop.exe".into()),
    ];
    let disc: Vec<String> = DISCORD_EXES.iter().map(|e| e.to_string()).collect();
    check("tops: Discord and Vesktop at once, each once, also when a helper started a part of it", tops(&procs, &disc) == [10, 40], format!("{:?}", tops(&procs, &disc)));
    check("tops: every copy of a program", tops(&procs, &["spotify".to_string()]) == [20, 30], String::new());
    check("tops: a program that is not running gives none", tops(&procs, &["obs64".to_string()]).is_empty(), String::new());
    check("the Discord list is one list", discord_exes() == disc && wanted(&s)[0].exes == disc, String::new());
    check("exe_key: folder, case and .exe dropped", exe_key(r"C:\X\Discord.EXE") == "discord" && exe_key("/app/discord/Discord") == "discord", String::new());
}
