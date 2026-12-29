use crate::musicnames as names;
use crate::{procaudio, util, win};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::thread;
use std::time::{Duration, Instant};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Emitter};
#[cfg(windows)]
use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};

#[cfg(windows)]
struct Com(bool);
#[cfg(windows)]
impl Com {
    fn new() -> Self {
        Com(unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok())
    }
}
#[cfg(windows)]
impl Drop for Com {
    fn drop(&mut self) {
        if self.0 {
            unsafe { CoUninitialize() };
        }
    }
}

#[derive(Clone, Default, PartialEq)]
struct Now {
    found: bool,
    title: String,
    artist: String,
    album: String,
    app: String,
    exe: String,
    playing: bool,
    source: &'static str,
    art: String,
    art_key: String,
    pos_ms: i64,
    dur_ms: i64,
    pos_at: Option<Instant>,
}

struct Watch {
    now: Now,
    asked: Instant,
    running: bool,
    reads: u64,
}

fn watch() -> &'static Mutex<Watch> {
    static W: OnceLock<Mutex<Watch>> = OnceLock::new();
    W.get_or_init(|| Mutex::new(Watch { now: Now::default(), asked: Instant::now(), running: false, reads: 0 }))
}

#[derive(Default)]
struct Art {
    key: String,
    data: String,
    /// Reads since the track changed: the cover often arrives a moment after the title.
    age: u32,
}

#[cfg(windows)]
const ART_MAX: usize = 2 * 1024 * 1024;

const FULL_LOOK_EVERY: Duration = Duration::from_secs(5);

/// The player's process, so each read checks one pid; the whole process list is read again when
/// that pid has ended, the player changed, or FULL_LOOK_EVERY has passed.
#[derive(Default)]
struct Player {
    exe: String,
    pid: u32,
    looked: Option<Instant>,
}

impl Player {
    fn running(&mut self, exe: &str, now: Instant, alive: impl Fn(u32) -> bool, roots: impl Fn(&str) -> Vec<u32>) -> bool {
        if self.exe == exe && self.looked.is_some_and(|t| now.duration_since(t) < FULL_LOOK_EVERY) && alive(self.pid) {
            return true;
        }
        let pid = roots(exe).first().copied();
        *self = Player { exe: exe.to_string(), pid: pid.unwrap_or(0), looked: pid.map(|_| now) };
        pid.is_some()
    }
}

#[cfg(windows)]
fn read_stream(thumb: &windows::Storage::Streams::IRandomAccessStreamReference) -> windows::core::Result<String> {
    use windows::core::Interface;
    use windows::Storage::Streams::{DataReader, IInputStream};
    let stream = thumb.OpenReadAsync()?.get()?;
    let size = stream.Size()? as usize;
    if size == 0 || size > ART_MAX {
        return Ok(String::new());
    }
    let kind = stream.ContentType().map(|h| h.to_string()).unwrap_or_default();
    let reader = DataReader::CreateDataReader(&stream.cast::<IInputStream>()?)?;
    reader.LoadAsync(size as u32)?.get()?;
    let mut buf = vec![0u8; size];
    reader.ReadBytes(&mut buf)?;
    let kind = if buf.starts_with(&[0x89, b'P', b'N', b'G']) {
        "image/png".to_string()
    } else if buf.starts_with(&[0xff, 0xd8]) {
        "image/jpeg".to_string()
    } else if kind.starts_with("image/") && kind.len() < 40 && kind.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '-' | '+' | '.')) {
        kind
    } else {
        return Ok(String::new());
    };
    Ok(format!("data:{kind};base64,{}", names::base64(&buf)))
}

#[cfg(windows)]
type Manager = windows::Media::Control::GlobalSystemMediaTransportControlsSessionManager;

#[cfg(windows)]
/// Where a session's track is and how long it is, in ms: (0, 0) when the player does not say.
/// Windows keeps the position a player last told it and when that was, so a playing track is moved on
/// by the time since (Spotify only tells Windows on play, pause and seek).
fn read_timeline(s: &windows::Media::Control::GlobalSystemMediaTransportControlsSession, playing: bool) -> (i64, i64) {
    let Ok(t) = s.GetTimelineProperties() else { return (0, 0) };
    let start = t.StartTime().map(|v| v.Duration).unwrap_or(0);
    let dur = (t.EndTime().map(|v| v.Duration).unwrap_or(0) - start) / 10_000;
    if dur <= 0 || dur > 24 * 3600 * 1000 {
        return (0, 0);
    }
    let mut pos = (t.Position().map(|v| v.Duration).unwrap_or(0) - start) / 10_000;
    if playing {
        // Both clocks count 100 ns steps from the year 1601.
        let at = t.LastUpdatedTime().map(|v| v.UniversalTime).unwrap_or(0);
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as i64 / 100 + 116_444_736_000_000_000).unwrap_or(0);
        let ago = (now - at) / 10_000;
        if at > 0 && now > 0 && ago > 0 && ago < 24 * 3600 * 1000 {
            pos += ago;
        }
    }
    (pos.clamp(0, dur), dur)
}

#[cfg(windows)]
fn read_sessions(mgr: &Manager, art: &mut Art) -> windows::core::Result<Option<Now>> {
    use windows::Media::Control::GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status;
    let current = mgr.GetCurrentSession().ok().and_then(|s| s.SourceAppUserModelId().ok()).map(|h| h.to_string()).unwrap_or_default();
    let list = mgr.GetSessions()?;
    let mut best: Option<(i32, Now, String, Option<windows::Storage::Streams::IRandomAccessStreamReference>)> = None;
    for i in 0..list.Size()? {
        let Ok(s) = list.GetAt(i) else { continue };
        let id = s.SourceAppUserModelId().map(|h| h.to_string()).unwrap_or_default();
        let playing = s.GetPlaybackInfo().and_then(|p| p.PlaybackStatus()).is_ok_and(|v| v == Status::Playing);
        let Ok(props) = s.TryGetMediaPropertiesAsync().and_then(|op| op.get()) else { continue };
        let raw_title = props.Title().map(|h| h.to_string()).unwrap_or_default();
        if raw_title.trim().is_empty() {
            continue;
        }
        let raw_artist = props.Artist().map(|h| h.to_string()).unwrap_or_default();
        let (title, artist) = names::tidy(&raw_title, &raw_artist);
        let album = props.AlbumTitle().map(|h| h.to_string()).unwrap_or_default().trim().to_string();
        let (app, exe) = names::app_of(&id);
        let score = if playing { 100 } else { 0 } + if !exe.is_empty() && !names::is_browser(&exe) { 10 } else { 0 } + if id == current { 5 } else { 0 };
        if best.as_ref().is_some_and(|b| b.0 >= score) {
            continue;
        }
        let (pos_ms, dur_ms) = read_timeline(&s, playing);
        let now = Now { found: true, title, artist, album, app, exe, playing, source: "session", pos_ms, dur_ms, pos_at: Some(Instant::now()), ..Default::default() };
        best = Some((score, now, id, props.Thumbnail().ok()));
    }
    let Some((_, mut now, id, thumb)) = best else { return Ok(None) };
    // The cover: read when the track changes and once more two reads later (players often set it late).
    let key = names::short_hash(&format!("{id}|{}|{}|{}", now.title, now.artist, now.album));
    if art.key != key {
        *art = Art { key, data: String::new(), age: 0 };
    }
    if art.age == 0 || art.age == 2 || (art.data.is_empty() && art.age < 8) {
        if let Some(data) = thumb.as_ref().and_then(|t| read_stream(t).ok()) {
            if !data.is_empty() {
                art.data = data;
            }
        }
    }
    art.age = art.age.saturating_add(1);
    now.art = art.data.clone();
    now.art_key = if art.data.is_empty() { String::new() } else { format!("{}-{}", art.key, art.data.len()) };
    Ok(Some(now))
}

fn file_of(path: &str) -> String {
    path.rsplit(['\\', '/']).next().unwrap_or(path).to_lowercase()
}

fn read_windows(wins: &[win::WinInfo]) -> Option<Now> {
    wins.iter().find_map(|w| {
        let exe = file_of(&w.exe);
        let (title, artist, app) = names::from_window(&exe, &w.title)?;
        Some(Now { found: true, title, artist, app: app.to_string(), exe, playing: true, source: "window", ..Default::default() })
    })
}

#[cfg(windows)]
fn read_now(mgr: &mut Option<Manager>, art: &mut Art, player: &mut Player) -> Now {
    if mgr.is_none() {
        *mgr = Manager::RequestAsync().and_then(|op| op.get()).ok();
    }
    let session = match mgr.as_ref().map(|m| read_sessions(m, art)) {
        Some(Ok(n)) => n,
        Some(Err(_)) => {
            *mgr = None;
            None
        }
        None => None,
    };
    let need_windows = session.as_ref().map_or(true, |n| !n.playing || names::is_browser(&n.exe));
    let wins = if need_windows { win::windows() } else { Vec::new() };
    let mut now = match session {
        Some(n) if n.playing => n,
        paused => read_windows(&wins).or(paused).unwrap_or_default(),
    };
    if !now.found {
        return now;
    }
    if now.source == "session" && names::is_browser(&now.exe) && wins.iter().any(|w| file_of(&w.exe) == now.exe && w.title.contains("YouTube Music")) {
        now.app = "YouTube Music".into();
    }
    if !now.exe.is_empty() && !player.running(&now.exe, Instant::now(), win::process_alive, win::root_pids) {
        now.exe = String::new();
    }
    now
}

#[cfg(windows)]
fn watch_thread() {
    let _com = Com::new();
    let mut mgr: Option<Manager> = None;
    let mut art = Art::default();
    let mut player = Player::default();
    loop {
        let now = read_now(&mut mgr, &mut art, &mut player);
        {
            let mut w = watch().lock().unwrap();
            w.now = now;
            w.reads += 1;
            if w.asked.elapsed() > Duration::from_secs(15) {
                w.running = false;
                w.reads = 0;
                w.now = Now::default();
                return;
            }
        }
        thread::sleep(Duration::from_millis(1000));
    }
}

/// What is playing: { found, title, artist, album, app, exe, playing, source, pos_ms, dur_ms, art_key, art }.
/// `pos_ms` of `dur_ms` is where the track is right now; both are 0 when the player does not say.
/// `art` (the cover, a data URL) is left out when the caller already has the one called `have`.
#[tauri::command(async)]
pub fn media_now(have: Option<String>) -> Value {
    let start = {
        let mut w = watch().lock().unwrap();
        w.asked = Instant::now();
        let start = !w.running;
        w.running = true;
        start
    };
    if start {
        thread::spawn(watch_thread);
    }
    for _ in 0..40 {
        if watch().lock().unwrap().reads > 0 {
            break;
        }
        thread::sleep(Duration::from_millis(25));
    }
    let n = watch().lock().unwrap().now.clone();
    let since = if n.playing { n.pos_at.map_or(0, |t| t.elapsed().as_millis() as i64) } else { 0 };
    let pos_ms = if n.dur_ms > 0 { (n.pos_ms + since).clamp(0, n.dur_ms) } else { 0 };
    let mut v = json!({ "found": n.found, "title": n.title, "artist": n.artist, "album": n.album, "app": n.app, "exe": n.exe, "playing": n.playing, "source": n.source, "pos_ms": pos_ms, "dur_ms": n.dur_ms, "art_key": n.art_key });
    if have.as_deref() != Some(n.art_key.as_str()) {
        v["art"] = json!(n.art);
    }
    v
}

/// The programs that play sound right now, for a plugin's "which program" list: [{ exe, name }].
#[tauri::command(async)]
pub fn media_audio_apps() -> Vec<Value> {
    thread::spawn(|| {
        #[cfg(windows)]
        let _com = Com::new();
        let mut out: Vec<Value> = Vec::new();
        let mut seen: Vec<String> = Vec::new();
        for pid in procaudio::session_pids().unwrap_or_default() {
            let Some(path) = win::exe_of(pid) else { continue };
            let exe = file_of(&path);
            if exe.is_empty() || exe == "glint.exe" || exe == "glint" || exe == "msedgewebview2.exe" || exe.starts_with("webkit") || seen.contains(&exe) {
                continue;
            }
            let name = win::exe_product(&path).unwrap_or_else(|| exe.trim_end_matches(".exe").to_string());
            seen.push(exe.clone());
            out.push(json!({ "exe": exe, "name": name }));
        }
        out
    })
    .join()
    .unwrap_or_default()
}

const RATE: u32 = 48_000;
const PIECE_BYTES: usize = (RATE as usize / 25) * 4;
#[cfg(windows)]
/// `AUDCLNT_BUFFERFLAGS_SILENT`.
const BUFFERFLAGS_SILENT: u32 = 2;

struct Tap {
    id: u64,
    plugin: String,
    stop: Arc<AtomicBool>,
    seen: Arc<AtomicU64>,
}

fn tap() -> &'static Mutex<Option<Tap>> {
    static T: OnceLock<Mutex<Option<Tap>>> = OnceLock::new();
    T.get_or_init(|| Mutex::new(None))
}

fn tray_tip(app: &AppHandle, sharing: bool) {
    if let Some(t) = app.tray_by_id("main") {
        let lang = app_lang(app);
        let _ = t.set_tooltip(Some(if sharing { crate::lang::tr(&lang, "Glint: sharing your music with a jam") } else { "Glint" }));
    }
}

fn app_lang(app: &AppHandle) -> String {
    use tauri::Manager;
    app.try_state::<Arc<crate::core::Core>>().map(|c| c.settings().language).unwrap_or_default()
}

fn pick_pid(exe: &str) -> Option<u32> {
    let roots = win::root_pids(exe);
    if roots.len() > 1 {
        let sessions = procaudio::session_pids().unwrap_or_default();
        if let Some(r) = roots.iter().find(|r| sessions.contains(r) || win::descendants(**r).iter().any(|p| sessions.contains(p))) {
            return Some(*r);
        }
    }
    roots.first().copied()
}

fn wait(stop: &AtomicBool, ms: u64) -> bool {
    let until = Instant::now() + Duration::from_millis(ms);
    while Instant::now() < until {
        if stop.load(Ordering::Relaxed) {
            return false;
        }
        thread::sleep(Duration::from_millis(50));
    }
    !stop.load(Ordering::Relaxed)
}

#[cfg(windows)]
fn tap_thread(app: AppHandle, plugin: String, source: String, chan: Channel<InvokeResponseBody>, stop: Arc<AtomicBool>, seen: Arc<AtomicU64>, id: u64) {
    use windows::Win32::Media::Audio::{IAudioCaptureClient, AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM, AUDCLNT_STREAMFLAGS_LOOPBACK, AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY, WAVEFORMATEX};
    let _com = Com::new();
    let all = source == "all";
    let mut last = String::new();
    let mut say = |state: &str, error: &str| {
        let line = format!("{state}|{error}");
        if line != last {
            last = line;
            let _ = app.emit("plugin-audio", json!({ "plugin": plugin, "source": source, "state": state, "error": error }));
        }
    };
    let alive = |stop: &AtomicBool| !stop.load(Ordering::Relaxed) && util::now_secs() - f64::from_bits(seen.load(Ordering::Relaxed)) < 20.0;
    let fmt = WAVEFORMATEX { wFormatTag: 1, nChannels: 2, nSamplesPerSec: RATE, nAvgBytesPerSec: RATE * 4, nBlockAlign: 4, wBitsPerSample: 16, cbSize: 0 };
    let mut buf: Vec<u8> = Vec::with_capacity(PIECE_BYTES * 2);
    'outer: while alive(&stop) {
        let (pid, include) = if all {
            (std::process::id(), false)
        } else {
            match pick_pid(&source) {
                Some(p) => (p, true),
                None => {
                    say("waiting", "");
                    wait(&stop, 1000);
                    continue;
                }
            }
        };
        let flags = AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
        let started = procaudio::activate_mode(pid, include).and_then(|client| {
            unsafe { client.Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 10_000_000, 0, &fmt, None).and_then(|_| client.GetService::<IAudioCaptureClient>()).and_then(|c| client.Start().map(|_| c)) }
                .map(|cap| (client, cap))
                .map_err(|e| format!("stream did not start ({e})"))
        });
        let (client, cap) = match started {
            Ok(x) => x,
            Err(e) => {
                say("failed", &e);
                wait(&stop, 2000);
                continue;
            }
        };
        say("capturing", "");
        let mut idle = 0u32;
        let mut checked = Instant::now();
        let mut broken = false;
        while alive(&stop) {
            thread::sleep(Duration::from_millis(10));
            let before = buf.len();
            loop {
                let n = match unsafe { cap.GetNextPacketSize() } {
                    Ok(n) => n,
                    Err(_) => {
                        broken = true;
                        break;
                    }
                };
                if n == 0 {
                    break;
                }
                let mut data: *mut u8 = std::ptr::null_mut();
                let mut frames = 0u32;
                let mut bflags = 0u32;
                if unsafe { cap.GetBuffer(&mut data, &mut frames, &mut bflags, None, None) }.is_err() {
                    broken = true;
                    break;
                }
                let bytes = frames as usize * 4;
                if bflags & BUFFERFLAGS_SILENT != 0 || data.is_null() {
                    buf.resize(buf.len() + bytes, 0);
                } else {
                    buf.extend_from_slice(unsafe { std::slice::from_raw_parts(data, bytes) });
                }
                let _ = unsafe { cap.ReleaseBuffer(frames) };
            }
            idle = if buf.len() == before { idle + 1 } else { 0 };
            if buf.len() >= PIECE_BYTES || (idle >= 2 && !buf.is_empty()) {
                let piece = std::mem::replace(&mut buf, Vec::with_capacity(PIECE_BYTES * 2));
                if chan.send(InvokeResponseBody::Raw(piece)).is_err() {
                    let _ = unsafe { client.Stop() };
                    break 'outer;
                }
            }
            if broken {
                break;
            }
            if include && checked.elapsed() >= Duration::from_secs(1) {
                checked = Instant::now();
                if !win::process_alive(pid) {
                    break;
                }
            }
        }
        let _ = unsafe { client.Stop() };
        buf.clear();
        if broken && !wait(&stop, 500) {
            break;
        }
    }
    say("stopped", "");
    let mut t = tap().lock().unwrap();
    if t.as_ref().is_some_and(|x| x.id == id) {
        *t = None;
        drop(t);
        tray_tip(&app, false);
        util::log(&format!("music: {plugin} stopped listening to {source}"));
    }
}

#[cfg(not(windows))]
fn dbus_text(v: Option<&ashpd::zbus::zvariant::OwnedValue>) -> String {
    use ashpd::zbus::zvariant::Value as V;
    match v.map(|v| &**v) {
        Some(V::Str(s)) => s.to_string(),
        // xesam:artist is a list of names.
        Some(V::Array(a)) => a.iter().filter_map(|x| if let V::Str(s) = x { Some(s.to_string()) } else { None }).collect::<Vec<_>>().join(", "),
        _ => String::new(),
    }
}

#[cfg(not(windows))]
fn dbus_int(v: Option<&ashpd::zbus::zvariant::OwnedValue>) -> i64 {
    use ashpd::zbus::zvariant::Value as V;
    match v.map(|v| &**v) {
        Some(V::I64(n)) => *n,
        Some(V::U64(n)) => *n as i64,
        Some(V::I32(n)) => *n as i64,
        Some(V::U32(n)) => *n as i64,
        Some(V::F64(n)) => *n as i64,
        _ => 0,
    }
}

#[cfg(not(windows))]
fn read_art(url: &str) -> String {
    if url.starts_with("https://") || url.starts_with("http://") {
        return url.to_string();
    }
    let Some(path) = url.strip_prefix("file://") else { return String::new() };
    let mut bytes = Vec::with_capacity(path.len());
    let raw = path.as_bytes();
    let mut i = 0;
    while i < raw.len() {
        match (raw[i], raw.get(i + 1..i + 3).and_then(|h| std::str::from_utf8(h).ok()).and_then(|h| u8::from_str_radix(h, 16).ok())) {
            (b'%', Some(b)) => {
                bytes.push(b);
                i += 3;
            }
            (c, _) => {
                bytes.push(c);
                i += 1;
            }
        }
    }
    let Ok(buf) = std::fs::read(String::from_utf8_lossy(&bytes).as_ref()) else { return String::new() };
    if buf.is_empty() || buf.len() > 2 * 1024 * 1024 {
        return String::new();
    }
    let kind = if buf.starts_with(&[0x89, b'P', b'N', b'G']) {
        "image/png"
    } else if buf.starts_with(&[0xff, 0xd8]) {
        "image/jpeg"
    } else if buf.starts_with(b"RIFF") {
        "image/webp"
    } else {
        return String::new();
    };
    format!("data:{kind};base64,{}", names::base64(&buf))
}

#[cfg(not(windows))]
async fn read_mpris(conn: &ashpd::zbus::Connection, art: &mut Art) -> Option<Now> {
    use ashpd::zbus::zvariant::OwnedValue;
    use std::collections::HashMap;
    let bus = ashpd::zbus::fdo::DBusProxy::new(conn).await.ok()?;
    let names_list = bus.list_names().await.ok()?;
    let mut best: Option<(i32, Now, String, String)> = None;
    for name in names_list.iter().filter(|n| n.as_str().starts_with("org.mpris.MediaPlayer2.")) {
        let Ok(props) = ashpd::zbus::fdo::PropertiesProxy::builder(conn).destination(name.as_str()).ok()?.path("/org/mpris/MediaPlayer2").ok()?.build().await else { continue };
        let iface = ashpd::zbus::names::InterfaceName::from_static_str_unchecked("org.mpris.MediaPlayer2.Player");
        let Ok(all) = props.get_all(iface).await else { continue };
        let meta: HashMap<String, OwnedValue> = all.get("Metadata").and_then(|m| m.try_clone().ok()).and_then(|m| HashMap::<String, OwnedValue>::try_from(m).ok()).unwrap_or_default();
        let raw_title = dbus_text(meta.get("xesam:title"));
        if raw_title.trim().is_empty() {
            continue;
        }
        let playing = dbus_text(all.get("PlaybackStatus")) == "Playing";
        let (title, artist) = names::tidy(&raw_title, &dbus_text(meta.get("xesam:artist")));
        let album = dbus_text(meta.get("xesam:album")).trim().to_string();
        let pid = bus.get_connection_unix_process_id(name.clone().into()).await.unwrap_or(0);
        let exe = win::exe_of(pid).map(|p| file_of(&p)).unwrap_or_default();
        let root = ashpd::zbus::names::InterfaceName::from_static_str_unchecked("org.mpris.MediaPlayer2");
        let identity = props.get(root, "Identity").await.ok().map(|v| dbus_text(Some(&v))).filter(|s| !s.is_empty());
        let short = name.as_str().trim_start_matches("org.mpris.MediaPlayer2.").split('.').next().unwrap_or("").to_string();
        let browser = names::is_browser(&exe) || ["firefox", "chromium", "chrome", "brave", "vivaldi", "opera", "edge"].iter().any(|b| short.starts_with(b));
        let app = identity.unwrap_or(short);
        let score = if playing { 100 } else { 0 } + if !browser { 10 } else { 0 };
        if best.as_ref().is_some_and(|b| b.0 >= score) {
            continue;
        }
        let dur_ms = dbus_int(meta.get("mpris:length")) / 1000;
        let pos_ms = dbus_int(all.get("Position")) / 1000;
        let (pos_ms, dur_ms) = if dur_ms > 0 && dur_ms <= 24 * 3600 * 1000 { (pos_ms.clamp(0, dur_ms), dur_ms) } else { (0, 0) };
        let now = Now { found: true, title, artist, album, app, exe, playing, source: "session", pos_ms, dur_ms, pos_at: Some(Instant::now()), ..Default::default() };
        best = Some((score, now, name.to_string(), dbus_text(meta.get("mpris:artUrl"))));
    }
    let (_, mut now, id, art_url) = best?;
    let key = names::short_hash(&format!("{id}|{}|{}|{}|{art_url}", now.title, now.artist, now.album));
    if art.key != key {
        *art = Art { key, data: String::new(), age: 0 };
    }
    if art.age == 0 || art.age == 2 || (art.data.is_empty() && art.age < 8) {
        let data = read_art(&art_url);
        if !data.is_empty() {
            art.data = data;
        }
    }
    art.age = art.age.saturating_add(1);
    now.art = art.data.clone();
    now.art_key = if art.data.is_empty() { String::new() } else { format!("{}-{}", art.key, art.data.len()) };
    Some(now)
}

#[cfg(not(windows))]
fn watch_thread() {
    let mut conn: Option<ashpd::zbus::Connection> = None;
    let mut art = Art::default();
    let mut player = Player::default();
    loop {
        let now = tauri::async_runtime::block_on(async {
            if conn.is_none() {
                conn = ashpd::zbus::Connection::session().await.ok();
            }
            match conn.as_ref() {
                Some(c) => read_mpris(c, &mut art).await,
                None => None,
            }
        });
        let mut now = match now {
            Some(n) if n.playing => n,
            paused => read_windows(&win::windows()).or(paused).unwrap_or_default(),
        };
        if now.found && !now.exe.is_empty() && !player.running(&now.exe, Instant::now(), win::process_alive, win::root_pids) {
            now.exe = String::new();
        }
        {
            let mut w = watch().lock().unwrap();
            w.now = now;
            w.reads += 1;
            if w.asked.elapsed() > Duration::from_secs(15) {
                w.running = false;
                w.reads = 0;
                w.now = Now::default();
                return;
            }
        }
        thread::sleep(Duration::from_millis(1000));
    }
}

/// Linux: the live sound of one program (the playback streams of its process tree, added up) or
/// of everything this PC plays ("all": the default output's loopback), to the plugin's script.
/// "all" includes Glint's own sound here: the sound server can leave one program out only by
/// rerouting it, which Glint does not do to the user's setup.
#[cfg(not(windows))]
fn tap_thread(app: AppHandle, plugin: String, source: String, chan: Channel<InvokeResponseBody>, stop: Arc<AtomicBool>, seen: Arc<AtomicU64>, id: u64) {
    use std::io::Read;
    let all = source == "all";
    let mut last = String::new();
    let mut say = |state: &str, error: &str| {
        let line = format!("{state}|{error}");
        if line != last {
            last = line;
            let _ = app.emit("plugin-audio", json!({ "plugin": plugin, "source": source, "state": state, "error": error }));
        }
    };
    let alive = |stop: &AtomicBool| !stop.load(Ordering::Relaxed) && util::now_secs() - f64::from_bits(seen.load(Ordering::Relaxed)) < 20.0;
    'outer: while alive(&stop) {
        let (target, pid): (Vec<String>, u32) = if all {
            (vec!["--device=@DEFAULT_MONITOR@".into()], 0)
        } else {
            let Some(pid) = pick_pid(&source) else {
                say("waiting", "");
                wait(&stop, 1000);
                continue;
            };
            let mut tree = win::descendants(pid);
            tree.push(pid);
            match crate::pulse::playback_streams().into_iter().find(|(_, p)| tree.contains(p)) {
                Some((index, _)) => (vec![format!("--monitor-stream={index}")], pid),
                None => {
                    say("waiting", "");
                    wait(&stop, 1000);
                    continue;
                }
            }
        };
        let args: Vec<&str> = target.iter().map(String::as_str).collect();
        let mut child = match crate::pulse::record(&args) {
            Ok(c) => c,
            Err(e) => {
                say("failed", &e);
                wait(&stop, 2000);
                continue;
            }
        };
        let Some(mut out) = child.stdout.take() else { continue };
        say("capturing", "");
        let (tx, rx) = std::sync::mpsc::channel::<Vec<u8>>();
        thread::spawn(move || {
            let mut bytes = vec![0u8; PIECE_BYTES];
            loop {
                match out.read(&mut bytes) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        if tx.send(bytes[..n].to_vec()).is_err() {
                            break;
                        }
                    }
                }
            }
        });
        let mut buf: Vec<u8> = Vec::with_capacity(PIECE_BYTES * 2);
        let mut checked = Instant::now();
        let mut quiet = 0u32;
        loop {
            if !alive(&stop) {
                let _ = child.kill();
                let _ = child.wait();
                break 'outer;
            }
            match rx.recv_timeout(Duration::from_millis(20)) {
                Ok(piece) => {
                    // A monitor delivers silence too; pieces of pure silence are not sent on, as on Windows.
                    if piece.iter().all(|b| *b == 0) {
                        quiet += 1;
                    } else {
                        quiet = 0;
                        buf.extend_from_slice(&piece);
                    }
                }
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => quiet += 1,
                Err(_) => break,
            }
            let whole = buf.len() & !3;
            if whole >= PIECE_BYTES || (quiet >= 2 && whole > 0) {
                let rest = buf.split_off(whole);
                let piece = std::mem::replace(&mut buf, rest);
                crate::rtc::host_pcm(&piece);
                if chan.send(InvokeResponseBody::Raw(piece)).is_err() {
                    let _ = child.kill();
                    let _ = child.wait();
                    break 'outer;
                }
            }
            if !all && checked.elapsed() >= Duration::from_secs(1) {
                checked = Instant::now();
                if !win::process_alive(pid) {
                    break;
                }
            }
        }
        let _ = child.kill();
        let _ = child.wait();
        if !wait(&stop, 500) {
            break;
        }
    }
    say("stopped", "");
    let mut t = tap().lock().unwrap();
    if t.as_ref().is_some_and(|x| x.id == id) {
        *t = None;
        drop(t);
        tray_tip(&app, false);
        util::log(&format!("music: {plugin} stopped listening to {source}"));
    }
}

/// Send the live sound of `source` to the plugin's script: a program's file name ("spotify.exe":
/// that program and everything it started) or "all" (everything this PC plays except Glint).
/// `on_chunk` gets 48 kHz stereo signed 16-bit pieces of about 40 ms; nothing arrives while the
/// source is silent. A `plugin-audio` event says { plugin, source, state, error } when the state
/// changes: "waiting" (the program is not running), "capturing", "failed", "stopped".
#[tauri::command(async)]
pub fn plugin_audio_start(app: AppHandle, plugin: String, source: String, on_chunk: Channel<InvokeResponseBody>) -> Result<(), String> {
    let source = source.trim().to_lowercase();
    if source != "all" && !names::exe_name_ok(&source) {
        return Err("Unknown sound source".into());
    }
    if !procaudio::supported() {
        return Err(if cfg!(windows) { "This needs Windows 10 version 2004 or newer" } else { "This needs pactl and parec (install pulseaudio-utils)" }.into());
    }
    static SEQ: AtomicU64 = AtomicU64::new(1);
    let id = SEQ.fetch_add(1, Ordering::Relaxed);
    let stop = Arc::new(AtomicBool::new(false));
    let seen = Arc::new(AtomicU64::new(util::now_secs().to_bits()));
    if let Some(old) = tap().lock().unwrap().replace(Tap { id, plugin: plugin.clone(), stop: stop.clone(), seen: seen.clone() }) {
        old.stop.store(true, Ordering::Relaxed);
    }
    util::log(&format!("music: {plugin} listens to {source} (live to its page only, nothing is saved)"));
    tray_tip(&app, true);
    thread::spawn(move || tap_thread(app, plugin, source, on_chunk, stop, seen, id));
    Ok(())
}

/// The script is still there and still wants the sound. Without this for 20 seconds the sound stops.
#[tauri::command]
pub fn plugin_audio_keep(plugin: String) -> bool {
    match tap().lock().unwrap().as_ref() {
        Some(t) if t.plugin == plugin => {
            t.seen.store(util::now_secs().to_bits(), Ordering::Relaxed);
            true
        }
        _ => false,
    }
}

#[tauri::command]
pub fn plugin_audio_stop(plugin: String) -> bool {
    let t = tap().lock().unwrap();
    match t.as_ref() {
        Some(x) if x.plugin == plugin => {
            x.stop.store(true, Ordering::Relaxed);
            true
        }
        _ => false,
    }
}

static HOLDERS: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());
static TICKING: AtomicBool = AtomicBool::new(false);

fn holders() -> MutexGuard<'static, BTreeSet<String>> {
    HOLDERS.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn keep_open() -> bool {
    !holders().is_empty()
}

pub fn in_jam() -> bool {
    holders().contains("party")
}

/// A plugin has (or no longer has) live connections in the page. While on, the X button hides the
/// window instead of destroying it, and the page gets a `plugin-tick` event every second.
#[tauri::command]
pub fn plugin_keep_open(app: AppHandle, plugin: String, on: bool) {
    let changed = if on { holders().insert(plugin.clone()) } else { holders().remove(&plugin) };
    if changed {
        util::log(&format!("music: {plugin} {} the window alive in the tray", if on { "keeps" } else { "no longer keeps" }));
        crate::app::hold_changed(&app);
    }
    if on && !TICKING.swap(true, Ordering::SeqCst) {
        thread::spawn(move || {
            while keep_open() {
                let _ = app.emit("plugin-tick", ());
                thread::sleep(Duration::from_millis(1000));
            }
            TICKING.store(false, Ordering::SeqCst);
        });
    }
}

pub fn page_gone() {
    holders().clear();
    if let Some(t) = tap().lock().unwrap().as_ref() {
        t.stop.store(true, Ordering::Relaxed);
    }
    #[cfg(not(windows))]
    tauri::async_runtime::spawn(crate::rtc::close_all());
}
