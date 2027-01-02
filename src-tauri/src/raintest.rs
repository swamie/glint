//! Several programs that each play a soft rain of their own (rain.rs), and what every track of a clip or recording
//! then holds. `--rain-test <report>`, on a real PC; it can be heard there, so it only runs when it is named.
//! `--rain-player` is one of those programs: this same exe under another name.
use crate::core::Core;
use crate::rain::Found;
use crate::settings::Settings;
use crate::util;
use serde_json::json;
use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::process::Child;
use std::sync::Arc;
use std::time::{Duration, Instant};

pub const GAME: u32 = 1;
pub const HELPER: u32 = 2;
pub const CHAT: u32 = 3;
pub const BROWSER: u32 = 4;
pub const OTHER: u32 = 5;
pub const VOICES: [(u32, &str); 5] = [(GAME, "game"), (HELPER, "game's helper"), (CHAT, "Chat"), (BROWSER, "browser"), (OTHER, "other app")];

/// `--rain-player <voice, 0 = silent> <seconds> [--window title] [--full] [--child exe voice]... [--parent pid]`
pub fn player(args: &[String]) {
    let voice: u32 = args.first().and_then(|a| a.parse().ok()).unwrap_or(0);
    let secs: f64 = args.get(1).and_then(|a| a.parse().ok()).unwrap_or(10.0);
    let end = Instant::now() + Duration::from_secs_f64(secs);
    // Nobody goes on raining after the test, or the program that started it, is gone.
    if let Some(parent) = args.iter().position(|a| a == "--parent").and_then(|i| args.get(i + 1)).and_then(|p| p.parse::<u32>().ok()) {
        std::thread::spawn(move || {
            while crate::win::process_alive(parent) {
                std::thread::sleep(Duration::from_millis(200));
            }
            std::process::exit(0);
        });
    }
    let me = std::process::id().to_string();
    let mut children: Vec<Child> = Vec::new();
    for (i, a) in args.iter().enumerate() {
        if a == "--child" {
            if let (Some(exe), Some(f)) = (args.get(i + 1), args.get(i + 2)) {
                children.extend(util::hidden_cmd(Path::new(exe)).args(["--rain-player", f, &secs.to_string(), "--parent", &me]).spawn());
            }
        }
    }
    let title = args.iter().position(|a| a == "--window").and_then(|i| args.get(i + 1).cloned());
    let full = args.iter().any(|a| a == "--full");
    let sound = std::thread::spawn(move || {
        if voice > 0 {
            let _ = play(voice, end);
        }
    });
    if let Some(t) = title {
        window(&t, full, end);
    }
    let _ = sound.join();
    while Instant::now() < end {
        std::thread::sleep(Duration::from_millis(50));
    }
    for mut c in children {
        let _ = c.kill();
    }
}

#[cfg(windows)]
fn play(voice: u32, end: Instant) -> windows::core::Result<()> {
    use windows::Win32::Media::Audio::*;
    use windows::Win32::System::Com::*;
    unsafe {
        CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
        let en: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        let client: IAudioClient = en.GetDefaultAudioEndpoint(eRender, eConsole)?.Activate(CLSCTX_ALL, None)?;
        let fmt = WAVEFORMATEX { wFormatTag: 1, nChannels: 2, nSamplesPerSec: 48_000, nAvgBytesPerSec: 192_000, nBlockAlign: 4, wBitsPerSample: 16, cbSize: 0 };
        client.Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY, 2_000_000, 0, &fmt, None)?;
        let out: IAudioRenderClient = client.GetService()?;
        let size = client.GetBufferSize()?;
        let rain = crate::rain::fall(voice);
        let mut n = 0usize;
        client.Start()?;
        while Instant::now() < end {
            let free = size - client.GetCurrentPadding()?;
            if free > 0 {
                let p = std::slice::from_raw_parts_mut(out.GetBuffer(free)? as *mut i16, free as usize * 2);
                for pair in p.chunks_exact_mut(2) {
                    let soft = (n as f32 / 72_000.0).min(1.0);
                    pair.fill((rain[n % rain.len()] * soft * 32767.0) as i16);
                    n += 1;
                }
                out.ReleaseBuffer(free, 0)?;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        client.Stop()
    }
}
#[cfg(not(windows))]
fn play(_: u32, _: Instant) -> Result<(), ()> {
    Ok(())
}

#[cfg(windows)]
fn window(title: &str, full: bool, end: Instant) {
    use windows::core::{w, HSTRING};
    use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, RECT, WPARAM};
    use windows::Win32::Graphics::Gdi::*;
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
    use windows::Win32::UI::Input::KeyboardAndMouse::{keybd_event, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP, VK_MENU};
    use windows::Win32::UI::WindowsAndMessaging::*;
    unsafe extern "system" fn proc_(h: HWND, m: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
        DefWindowProcW(h, m, wp, lp)
    }
    crate::livecheck::dpi_aware();
    unsafe {
        let inst = GetModuleHandleW(None).unwrap_or_default();
        let wc = WNDCLASSW { lpfnWndProc: Some(proc_), hInstance: inst.into(), lpszClassName: w!("GlintRain"), hbrBackground: CreateSolidBrush(COLORREF(0x503020)), ..Default::default() };
        RegisterClassW(&wc);
        let (wd, ht) = if full { (GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN)) } else { (720, 420) };
        let at = if full { 0 } else { 80 };
        let Ok(h) = CreateWindowExW(WINDOW_EX_STYLE(0), w!("GlintRain"), &HSTRING::from(title), WS_POPUP | WS_VISIBLE, at, at, wd, ht, None, None, windows::Win32::Foundation::HINSTANCE::from(inst), None) else { return };
        let _ = ShowWindow(h, SW_SHOWNORMAL);
        let _ = ShowWindow(h, SW_SHOWNORMAL);
        let brushes = [CreateSolidBrush(COLORREF(0x503020)), CreateSolidBrush(COLORREF(0x603828))];
        let (mut msg, mut k) = (MSG::default(), 0usize);
        // For its first seconds only: afterwards whoever sits at the PC may use it.
        let (mut asks, mut ask) = (0, Instant::now());
        while Instant::now() < end {
            if asks < 12 && Instant::now() >= ask {
                (asks, ask) = (asks + 1, Instant::now() + Duration::from_millis(400));
                let front = GetForegroundWindow();
                if front == h {
                    asks = 12;
                } else {
                    // Windows lets a program come to the front only from the thread that has it, or after a key.
                    let (theirs, mine) = (GetWindowThreadProcessId(front, None), GetCurrentThreadId());
                    let joined = AttachThreadInput(mine, theirs, true).as_bool();
                    keybd_event(VK_MENU.0 as u8, 0, KEYBD_EVENT_FLAGS(0), 0);
                    keybd_event(VK_MENU.0 as u8, 0, KEYEVENTF_KEYUP, 0);
                    let _ = BringWindowToTop(h);
                    let _ = SetForegroundWindow(h);
                    if joined {
                        let _ = AttachThreadInput(mine, theirs, false);
                    }
                }
            }
            while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            let dc = GetDC(h);
            FillRect(dc, &RECT { left: 0, top: 0, right: wd, bottom: ht }, brushes[k % 2]);
            ReleaseDC(h, dc);
            k += 1;
            std::thread::sleep(Duration::from_millis(33));
        }
        let _ = DestroyWindow(h);
    }
}
#[cfg(not(windows))]
fn window(_: &str, _: bool, _: Instant) {}

struct Prog(Child);
impl Drop for Prog {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
        wait(0.5);
    }
}

/// This same exe under another name.
fn dressed(dir: &Path, place: &str) -> PathBuf {
    let to = dir.join(place);
    if !to.is_file() {
        let me = std::env::current_exe().unwrap_or_default();
        let _ = std::fs::create_dir_all(to.parent().unwrap_or(dir));
        // Without the names that say it is Glint, by which detection would refuse it.
        let mut bytes = std::fs::read(&me).unwrap_or_default();
        for name in ["ProductName", "FileDescription"] {
            let wide: Vec<u8> = name.encode_utf16().chain([0]).flat_map(u16::to_le_bytes).collect();
            let first = wide[0];
            let mut at = 0;
            while let Some(next) = bytes[at..].iter().position(|b| *b == first).map(|i| at + i) {
                if bytes[next..].starts_with(&wide) {
                    bytes[next] = b'_';
                }
                at = next + 1;
            }
        }
        let _ = std::fs::write(&to, bytes);
        let dll = me.with_file_name("WebView2Loader.dll");
        if dll.is_file() {
            let _ = std::fs::copy(dll, to.with_file_name("WebView2Loader.dll"));
        }
    }
    to
}

struct Lab {
    core: Arc<Core>,
    dir: PathBuf,
    ffmpeg: PathBuf,
    out: String,
    report: String,
    failed: usize,
    rains: Vec<crate::rain::Rain>,
    /// Every rain in what the last file's mix has besides Desktop.
    beside_desk: Vec<Found>,
    /// With separate tracks on: what is wanted is then worked out from what Desktop and the programs hold.
    split: bool,
}
impl Lab {
    fn say(&mut self, line: &str) {
        let _ = writeln!(self.out, "{line}");
        let _ = std::fs::write(&self.report, &self.out);
    }
    fn check(&mut self, name: &str, ok: bool, detail: &str) {
        self.failed += !ok as usize;
        self.say(&format!("{} {name}{}", if ok { "PASS" } else { "FAIL" }, if detail.is_empty() { String::new() } else { format!("  [{detail}]") }));
    }
    fn exe(&self, place: &str) -> PathBuf {
        dressed(&self.dir, place)
    }
    fn run(&self, place: &str, voice: u32, more: &[&str]) -> Option<Prog> {
        util::hidden_cmd(&self.exe(place)).args(["--rain-player", &voice.to_string(), "40000", "--parent", &std::process::id().to_string()]).args(more).spawn().ok().map(Prog)
    }
    fn game(&self) -> Option<Prog> {
        self.run("games/Fake Game/fakegame.exe", GAME, &["--window", "Fake Game"])
    }
    fn chat(&self) -> Option<Prog> {
        // Like the real one: the sound comes from a child of the program that was started.
        let exe = self.exe("Guilded/guilded.exe").to_string_lossy().into_owned();
        self.run("Guilded/guilded.exe", 0, &["--child", &exe, &CHAT.to_string()])
    }
    fn browser(&self) -> Option<Prog> {
        self.run("Browser/chrome.exe", BROWSER, &[])
    }
    /// Settings by their saved names, so that the same test runs on a version that does not have them all.
    fn set(&self, change: serde_json::Value) {
        let mut v = serde_json::to_value(self.core.settings()).unwrap_or_default();
        for (k, x) in change.as_object().into_iter().flatten() {
            v[k] = x.clone();
        }
        if let Ok(s) = serde_json::from_value::<Settings>(v) {
            self.core.apply_settings(s);
        }
        self.core.sync_game_audio();
    }
    /// What each track of a file holds: its name, how each rain was found in it, and its length.
    fn tracks(&mut self, file: &str) -> Vec<(String, Vec<Found>, f64)> {
        let names = crate::clip::audio_titles(&self.ffmpeg, Path::new(file));
        let sound: Vec<Vec<f64>> = (0..names.len()).map(|i| {
            let o = util::hidden_cmd(&self.ffmpeg).args(["-v", "error", "-nostdin", "-i", file, "-map", &format!("0:a:{i}"), "-ac", "1", "-ar", "8000", "-f", "s16le", "-"]).output();
            o.map(|o| o.stdout).unwrap_or_default().chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]]) as f64 / 32768.0).collect()
        }).collect();
        let of = |n: &str| names.iter().position(|x| x == n).map(|i| &sound[i]);
        self.beside_desk = vec![Found { level: -120.0, sure: 0.0, at: 0.0 }; VOICES.len()];
        if let (Some(mix), Some(desk)) = (of("Mix"), of("Desktop")) {
            let left: Vec<f64> = mix.iter().zip(desk).map(|(m, d)| m - d).collect();
            self.beside_desk = crate::rain::look(&[left], &self.rains).remove(0);
        }
        let found = crate::rain::look(&sound, &self.rains);
        names.into_iter().zip(found).zip(&sound).map(|((n, f), s)| (n, f, s.len() as f64 / 8_000.0)).collect()
    }
    /// The microphone hears the speakers, so only its name is looked at. Without one there is no mix either.
    fn judge(&mut self, name: &str, file: &str, want: &[(&str, &[u32])]) {
        let got = self.tracks(file);
        let mut want: Vec<(&str, &[u32])> = want.to_vec();
        let (desk, mut other) = (want[0].1, Vec::new());
        if self.split {
            want.retain(|w| !w.1.is_empty());
            // A chat inside the game's own tree cannot be taken out of it: Desktop is kept then.
            if want.len() > 1 && !got.is_empty() && !name.contains("started a chat program itself") {
                other.extend(desk.iter().copied().filter(|v| !want[1..].iter().any(|w| w.1.contains(v))));
                want[0].0 = "Mix";
                if !other.is_empty() {
                    want.push(("Other", &other));
                }
                if got.iter().any(|t| t.0 == "Microphone") {
                    want.insert(1, ("Microphone", &[]));
                }
                let mix = &got[0].1;
                let beside: Vec<String> = got[1..].iter().filter(|t| t.0 != "Microphone").flat_map(|t| t.1.iter().zip(mix).enumerate().filter(|(_, (a, b))| a.there() && b.there()).map(move |(k, (a, b))| format!("{} {}: {:+.1} dB, {:+.0} ms", t.0, VOICES[k].1, a.level - b.level, (a.at - b.at) * 1000.0))).collect();
                self.say(&format!("TRACKS {name}, beside the Mix | {}", beside.join(" | ")));
            }
        }
        if got.iter().any(|t| t.0 == "Microphone") {
            if let Some(d) = want.iter().position(|w| w.0 == "Desktop") {
                want.insert(d, ("Mix", want[d].1));
                want.insert(d + 2, ("Microphone", &[]));
            }
        }
        let holds = |t: &(String, Vec<Found>, f64)| -> Vec<u32> { VOICES.iter().zip(&t.1).filter(|(_, f)| f.there()).map(|(v, _)| v.0).collect() };
        let text = |voices: &[u32]| if voices.is_empty() { "nothing".to_string() } else { voices.iter().map(|h| VOICES.iter().find(|t| t.0 == *h).map_or("?", |t| t.1)).collect::<Vec<_>>().join(" + ") };
        let found: Vec<String> = got.iter().map(|t| format!("{}: {}", t.0, text(&holds(t)))).collect();
        self.say(&format!("TRACKS {name} | {}", found.join(" | ")));
        let names: Vec<&str> = got.iter().map(|t| t.0.as_str()).collect();
        let wanted: Vec<&str> = want.iter().map(|w| w.0).collect();
        // A game's first seconds are on Other, until Glint has found it: softer there, by how short they are.
        let begins = self.split && (name.contains("restarted in the middle") || name.contains("joined in the middle"));
        let level = |title: &str| got.iter().find(|t| t.0 == title).map_or(0.0, |t| t.1[0].level);
        let as_wanted = |t: &(String, Vec<Found>, f64), w: &(&str, &[u32])| {
            let mut has = holds(t);
            if begins && t.0 == "Other" && level("Other") < level("Game") - 3.0 {
                has.retain(|v| *v != GAME);
            }
            has == w.1
        };
        let right = names == wanted && got.iter().zip(&want).all(|(t, w)| t.0 == "Microphone" || as_wanted(t, w));
        let levels: Vec<String> = got.iter().map(|t| format!("{} {}", t.0, t.1.iter().map(|f| if f.there() { format!("{:.0}", f.level) } else { "-".into() }).collect::<Vec<_>>().join("/"))).collect();
        self.check(name, right, &format!("{}{}", levels.join(", "), if right { String::new() } else { format!("; wanted {}", want.iter().map(|w| format!("{}: {}", w.0, text(w.1))).collect::<Vec<_>>().join(" | ")) }));
        if let (Some(mic), Some(_)) = (got.iter().find(|t| t.0 == "Microphone"), got.iter().find(|t| t.0 == "Mix")) {
            // Take Desktop out of the mix: a program that is still there was added a second time.
            let twice: Vec<String> = VOICES.iter().enumerate().filter(|(k, _)| self.beside_desk[*k].there() && !mic.1[*k].there()).map(|(k, t)| format!("{} {:.1}", t.1, self.beside_desk[k].sure)).collect();
            self.check(&format!("{name}: nothing is in the mix twice"), twice.is_empty(), &twice.join(", "));
        }
        let (short, long) = got.iter().fold((f64::MAX, 0f64), |a, t| (a.0.min(t.2), a.1.max(t.2)));
        self.check(&format!("{name}: the tracks are of one length"), got.is_empty() || long - short < 0.05, &format!("{short:.2} to {long:.2} s"));
    }
    fn done(&mut self) {
        self.core.rec.stop();
        crate::procaudio::global().off();
        let _ = std::fs::remove_dir_all(&self.dir);
        let log = std::fs::read_to_string(util::data_dir().join("glint.log")).unwrap_or_default();
        for line in log.lines().filter(|l| ["other audio:", "behind Desktop", "clip audio:", "game: "].iter().any(|w| l.contains(w))) {
            self.say(&format!("TRACKS log {line}"));
        }
        let end = format!("{} failed", self.failed);
        self.say(&end);
    }
    /// Somebody else's game on this PC is not the test's: it is marked as no game, in the test's own settings.
    fn alone(&mut self) {
        for _ in 0..6 {
            wait(4.0);
            let Some(exe) = self.core.playing_pid().and_then(crate::win::exe_of) else { break };
            if Path::new(&exe).starts_with(&self.dir) {
                break;
            }
            self.say(&format!("TRACKS another game runs here and is left out: {}", crate::games::exe_key(&exe)));
            let mut not = self.core.settings().not_game_exes;
            not.push(crate::games::exe_key(&exe));
            self.set(json!({ "not_game_exes": not }));
        }
    }
    /// The program in front: a person at the PC may have taken it from the test's window.
    fn front(&mut self, name: &str) -> String {
        let front = crate::win::windows().into_iter().find(|w| w.foreground).map(|w| crate::games::exe_key(&w.exe)).unwrap_or_default();
        let ours = ["fakegame.exe", "secondgame.exe", "fullviewer.exe"].contains(&front.as_str());
        self.say(&format!("FRONT {name}: {}", if ours { front.as_str() } else { "another program" }));
        front
    }
    fn clip(&mut self, name: &str, secs: u32, want: &[(&str, &[u32])]) {
        self.front(name);
        match self.core.clip_blocking(secs, -1) {
            Ok(m) => {
                self.judge(name, &m.path, want);
                let _ = std::fs::remove_file(&m.path);
            }
            Err(e) => self.check(name, false, &e),
        }
    }
    fn recording(&mut self, name: &str, secs: u64, want: &[(&str, &[u32])]) {
        if let Err(e) = crate::longrec::start(&self.core) {
            return self.check(name, false, &e);
        }
        wait(secs as f64);
        let file = crate::longrec::status()["file"].as_str().unwrap_or("").to_string();
        crate::longrec::stop(&self.core);
        let until = Instant::now() + Duration::from_secs(30);
        while (crate::longrec::recording() || crate::longrec::at_work()) && Instant::now() < until {
            wait(0.1);
        }
        self.judge(name, &file, want);
        let _ = std::fs::remove_file(&file);
    }
}

fn wait(secs: f64) {
    std::thread::sleep(Duration::from_secs_f64(secs));
}

/// Glint with settings and a library of the test's own, and its replay buffer running.
fn lab(report: &str) -> Option<Lab> {
    let none = |why: &str| {
        let _ = std::fs::write(report, format!("FAIL {why}\n"));
        None
    };
    if std::env::var_os("GLINT_DATA_DIR").is_none() {
        return none("refused: set GLINT_DATA_DIR so the real settings and library are never touched");
    }
    let Some(ffmpeg) = util::find_exe("", "ffmpeg") else { return none("ffmpeg found") };
    crate::livecheck::dpi_aware();
    let dir = util::data_dir().join("rain");
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::create_dir_all(dir.join("clips"));
    let l = Lab { core: Core::new(), dir: dir.clone(), ffmpeg, out: String::new(), report: report.into(), failed: 0, rains: VOICES.iter().map(|v| crate::rain::Rain::new(v.0)).collect(), beside_desk: Vec::new(), split: std::env::var_os("GLINT_RAIN_SPLIT").is_some() };
    let settings = json!({
        "clips_dir": dir.join("clips"), "game_folders": false, "sound": false, "rec_sound": false, "mic": true, "mic_denoise": false, "desktop_audio": true, "game_audio": true, "discord_audio": false, "app_sources": [{ "id": "rain-chat", "exe": "guilded.exe", "name": "Chat", "on": true, "gain_db": 0.0 }],
        "split_audio": l.split, "game_desktop_audio": true, "capture_mode": "desktop", "game_auto": true, "height": 480, "fps": 30, "record_tracks": true, "buffer_ram_secs": 15, "autostart": false,
    });
    l.set(settings);
    l.core.start_recording();
    l.core.watch();
    Some(l)
}

/// Not the check of what is in the tracks, but what they cost and whether they stay together: about 16 minutes of rain,
/// or as many more as `GLINT_RAIN_MINUTES` says instead of ten.
pub fn long_test(report: &str) {
    let Some(mut l) = lab(report) else { return };
    l.alone();
    let _all = (l.chat(), l.browser(), l.run("Tools/Viewer/viewer.exe", OTHER, &[]), l.game());
    let app = |id: &str, exe: &str| json!({ "id": id, "exe": exe, "name": id, "on": true, "gain_db": 0.0 });
    let three = [app("Chat", "guilded.exe")];
    let five = [app("Chat", "guilded.exe"), app("Browser", "chrome.exe"), app("Viewer", "viewer.exe")];
    let cores = std::thread::available_parallelism().map_or(1.0, |n| n.get() as f64);
    let me = std::process::id();
    for round in 1..=2 {
        for (n, game, apps) in [(1, false, &three[..0]), (3, true, &three[..]), (5, true, &five[..])] {
            l.set(json!({ "mic": false, "game_audio": game, "app_sources": apps }));
            wait(15.0);
            let (c0, t0, mut most) = (crate::win::proc_stats(me).map_or(0.0, |p| p.0), Instant::now(), 0u64);
            while t0.elapsed() < Duration::from_secs(40) {
                wait(1.0);
                most = most.max(crate::win::proc_stats(me).map_or(0, |p| p.1));
            }
            let used = (crate::win::proc_stats(me).map_or(0.0, |p| p.0) - c0) / t0.elapsed().as_secs_f64();
            l.say(&format!("TRACKS cost, round {round}, {n} tracks: {:.3} % of the processor ({:.2} % of one core), {} MB", used / cores * 100.0, used * 100.0, most >> 20));
        }
    }
    l.set(json!({ "mic": false, "game_audio": true, "app_sources": three }));
    wait(10.0);
    if let Err(e) = crate::longrec::start(&l.core) {
        l.check("the recording starts", false, &e);
        return;
    }
    let minutes = std::env::var("GLINT_RAIN_MINUTES").ok().and_then(|m| m.parse::<f64>().ok()).unwrap_or(10.0).clamp(1.0, 600.0);
    let secs = minutes * 60.0;
    wait(secs);
    let file = crate::longrec::status()["file"].as_str().unwrap_or("").to_string();
    crate::longrec::stop(&l.core);
    let until = Instant::now() + Duration::from_secs(60 + secs as u64 / 20);
    while (crate::longrec::recording() || crate::longrec::at_work()) && Instant::now() < until {
        wait(0.2);
    }
    let names = crate::clip::audio_titles(&l.ffmpeg, Path::new(&file));
    let piece = |i: usize, from: f64| -> Vec<f64> {
        let o = util::hidden_cmd(&l.ffmpeg).args(["-v", "error", "-nostdin", "-ss", &from.to_string(), "-t", "10", "-i", &file, "-map", &format!("0:a:{i}"), "-ac", "1", "-ar", "8000", "-f", "s16le", "-"]).output();
        o.map(|o| o.stdout).unwrap_or_default().chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]]) as f64 / 32768.0).collect()
    };
    let desk = names.iter().position(|n| n == "Desktop").unwrap_or(0);
    let mut lines = Vec::new();
    for (name, voice) in [("Game", 0usize), ("Chat", 2)] {
        let Some(i) = names.iter().position(|n| n == name) else {
            lines.push((format!("{minutes} minutes: there is a {name} track"), false, format!("{names:?}")));
            continue;
        };
        let apart = |from: f64| -> Option<f64> {
            let (a, b) = (l.rains[voice].find(&piece(desk, from)), l.rains[voice].find(&piece(i, from)));
            (a.there() && b.there()).then(|| (b.at - a.at) * 1000.0)
        };
        let all: Vec<Option<f64>> = [5.0, secs / 4.0, secs / 2.0, secs * 0.75, secs - 15.0].into_iter().map(apart).collect();
        let known: Vec<f64> = all.iter().flatten().copied().collect();
        let (low, high) = known.iter().fold((f64::MAX, f64::MIN), |a, v| (a.0.min(*v), a.1.max(*v)));
        lines.push((format!("{minutes} minutes: {name} stays with Desktop"), known.len() == all.len() && high - low < 20.0 && high.abs().max(low.abs()) < 120.0, format!("ms apart at the start, each quarter and the end: {}", all.iter().map(|v| v.map_or("not found".into(), |v| format!("{v:.1}"))).collect::<Vec<_>>().join(", "))));
    }
    let probe = crate::library::probe(&l.ffmpeg, Path::new(&file), false).map_or(0.0, |p| p.duration);
    lines.push((format!("{minutes} minutes: the file is that long"), (probe - secs).abs() < 3.0, format!("{probe:.2} s")));
    for (name, ok, detail) in lines {
        l.say(&format!("TRACKS {name}: {detail}"));
        l.check(&name, ok, &detail);
    }
    l.done();
}

/// A game, a chat program and a browser that rain in `dir`, until the program that asked for them ends: for tools/app-test.js.
pub fn programs(dir: &str) {
    let dir = Path::new(dir);
    let me = std::process::id().to_string();
    let start = |place: &str, voice: u32, more: &[&str]| util::hidden_cmd(&dressed(dir, place)).args(["--rain-player", &voice.to_string(), "180", "--parent", &me]).args(more).spawn().ok().map(Prog);
    let _all = [start("Guilded/guilded.exe", CHAT, &[]), start("Browser/chrome.exe", BROWSER, &[]), start("games/Fake Game/fakegame.exe", GAME, &["--window", "Fake Game"])];
    wait(180.0);
}

/// Which programs are heard in each track of a file, one track a line.
pub fn look(ffmpeg: &str, file: &str, out: &str) {
    let ffmpeg = Path::new(ffmpeg);
    let rains: Vec<crate::rain::Rain> = VOICES.iter().map(|v| crate::rain::Rain::new(v.0)).collect();
    let lines: Vec<String> = crate::clip::audio_titles(ffmpeg, Path::new(file)).iter().enumerate().map(|(i, name)| {
        let o = util::hidden_cmd(ffmpeg).args(["-v", "error", "-nostdin", "-i", file, "-map", &format!("0:a:{i}"), "-ac", "1", "-ar", "8000", "-f", "s16le", "-"]).output();
        let pcm: Vec<f64> = o.map(|o| o.stdout).unwrap_or_default().chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]]) as f64 / 32768.0).collect();
        let heard: Vec<&str> = VOICES.iter().zip(&rains).filter(|(_, r)| r.find(&pcm).there()).map(|(v, _)| v.1).collect();
        format!("{name}: {}", if heard.is_empty() { "nothing".into() } else { heard.join(" + ") })
    }).collect();
    let _ = std::fs::write(out, lines.join("\n"));
}

/// Only the one case that needs a full-screen window really in front: about a minute of rain.
pub fn front_test(report: &str) {
    let Some(mut l) = lab(report) else { return };
    let (chat, browser, game) = (l.chat(), l.browser(), l.game());
    wait(12.0);
    let front = || crate::win::windows().into_iter().find(|w| w.foreground).map(|w| crate::games::exe_key(&w.exe)).unwrap_or_default();
    let mut other = None;
    let mut held = 0;
    for _ in 0..4 {
        other = None;
        wait(0.5);
        other = l.run("Tools/Viewer/fullviewer.exe", OTHER, &["--window", "Full screen video", "--full"]).or(other);
        held = 0;
        for _ in 0..24 {
            wait(0.5);
            held = if front() == "fullviewer.exe" { held + 1 } else { 0 };
            if held >= 12 {
                break;
            }
        }
        if held >= 12 {
            break;
        }
    }
    if held < 12 {
        l.check("a full-screen app in front: this could be tried", false, "its window was never in front for 6 s, so this says nothing about Glint");
    } else {
        wait(6.0);
        l.clip("a full-screen app in front of the game", 5, &[("Desktop", &[GAME, CHAT, BROWSER, OTHER]), ("Game", &[GAME]), ("Chat", &[CHAT])]);
    }
    drop((other, chat, browser, game));
    l.done();
}

pub fn self_test(report: &str) {
    let Some(mut l) = lab(report) else { return };
    let shown = crate::win::exe_product(&l.exe("games/Fake Game/fakegame.exe").to_string_lossy());
    l.check("the test's programs do not carry Glint's name", shown.is_none(), &format!("{shown:?}"));
    l.alone();
    let only = std::env::var("GLINT_RAIN").unwrap_or_default();
    let on = |n: &str| only.is_empty() || only.split(',').any(|x| x == n);
    const ALL: &[u32] = &[GAME, CHAT, BROWSER];
    let split: &[(&str, &[u32])] = &[("Desktop", ALL), ("Game", &[GAME]), ("Chat", &[CHAT])];
    let (chat, browser) = (l.chat(), l.browser());
    if on("none") {
        wait(8.0);
        l.clip("no game open: no Game track", 5, &[("Desktop", &[CHAT, BROWSER]), ("Chat", &[CHAT])]);
    }
    let game = l.game();
    wait(12.0);
    if on("basic") {
        for (mode, label) in [("desktop", "desktop capture"), ("game", "game capture")] {
            l.set(json!({ "capture_mode": mode }));
            wait(12.0);
            for ext in ["mp4", "mkv"] {
                l.set(json!({ "clip_format": ext, "record_format": ext }));
                l.clip(&format!("{label}, clip, {ext}"), 6, split);
                l.recording(&format!("{label}, recording, {ext}"), 6, split);
            }
        }
        l.set(json!({ "capture_mode": "game", "game_pick": "fakegame.exe" }));
        wait(10.0);
        l.clip("picked window, clip", 6, split);
        l.set(json!({ "capture_mode": "desktop", "game_pick": "", "clip_format": "mp4", "record_format": "mp4" }));
        wait(8.0);
    }
    if on("full") {
        let other = l.run("Tools/Viewer/fullviewer.exe", OTHER, &["--window", "Full screen video", "--full"]);
        wait(12.0);
        l.clip("a full-screen app in front of the game (alt-tab)", 6, &[("Desktop", &[GAME, CHAT, BROWSER, OTHER]), ("Game", &[GAME]), ("Chat", &[CHAT])]);
        drop(other);
        wait(6.0);
    }
    drop(game);
    wait(6.0);
    if on("restart") {
        let first = l.game();
        wait(9.0);
        drop(first);
        wait(4.0);
        let second = l.game();
        wait(9.0);
        l.clip("the game restarted in the middle of the clip", 20, split);
        drop(second);
        wait(6.0);
    }
    if on("child") {
        // As a launcher or an overlay does: the game itself starts the chat program.
        let talk = l.exe("Guilded/guilded.exe").to_string_lossy().into_owned();
        drop(chat);
        let g = l.run("games/Fake Game/fakegame.exe", GAME, &["--window", "Fake Game", "--child", &talk, &CHAT.to_string()]);
        wait(14.0);
        // Windows hears a program with all it started. The game's own track stays silent rather than hold the chat.
        l.clip("the game started a chat program itself", 6, &[("Desktop", ALL), ("Game", &[]), ("Chat", &[CHAT])]);
        drop(g);
        let helper = l.exe("games/Fake Game/bin/fakesound.exe").to_string_lossy().into_owned();
        wait(6.0);
        let g = l.run("games/Fake Game/fakegame.exe", 0, &["--window", "Fake Game", "--child", &helper, &HELPER.to_string()]);
        wait(14.0);
        l.clip("the game's sound comes from a process of its own", 6, &[("Desktop", &[HELPER, BROWSER]), ("Game", &[HELPER])]);
        drop(g);
        let launcher = l.exe("games/Fake Game/launcher.exe").to_string_lossy().into_owned();
        wait(6.0);
        let _ = launcher;
        let g = l.run("games/Fake Game/launcher.exe", 0, &["--child", &l.exe("Browser/chrome.exe").to_string_lossy(), &OTHER.to_string()]);
        let real = l.game();
        wait(14.0);
        l.clip("a launcher in the game's folder has a browser of its own", 6, &[("Desktop", &[GAME, BROWSER, OTHER]), ("Game", &[GAME])]);
        drop((g, real));
        wait(6.0);
    } else {
        drop(chat);
    }
    if on("two") {
        let one = l.game();
        wait(8.0);
        let two = l.run("games/Second Game/secondgame.exe", OTHER, &["--window", "Second Game"]);
        wait(12.0);
        let theirs = if l.front("two games open") == "secondgame.exe" { OTHER } else { GAME };
        l.clip(if theirs == OTHER { "two games open: the one in front" } else { "two games open, neither in front: the first one stays" }, 5, &[("Desktop", &[GAME, BROWSER, OTHER]), ("Game", &[theirs])]);
        drop((one, two));
        wait(6.0);
    }
    if on("joins") {
        let g = l.game();
        wait(10.0);
        let d = l.chat();
        wait(8.0);
        l.clip("the chat joined in the middle of the clip", 14, split);
        drop(d);
        drop(g);
        wait(6.0);
    }
    if on("mute") {
        let g = l.run("games/Fake Game/fakegame.exe", 0, &["--window", "Fake Game"]);
        wait(12.0);
        l.clip("a muted game: its track is silent, not a copy", 5, &[("Desktop", &[BROWSER]), ("Game", &[])]);
        drop(g);
        wait(4.0);
    }
    if on("cost") {
        let (g, d) = (l.game(), l.chat());
        let me = std::process::id();
        for split in [false, true, false, true, false, true] {
            l.set(json!({ "split_audio": split }));
            wait(6.0);
            let (c0, t0) = (crate::win::proc_stats(me).map_or(0.0, |p| p.0), Instant::now());
            wait(12.0);
            let (c1, ram) = crate::win::proc_stats(me).map_or((0.0, 0), |p| (p.0, p.1));
            l.say(&format!("TRACKS cost, separate tracks {split}: {:.2} % of one core, {} MB", (c1 - c0) / t0.elapsed().as_secs_f64() * 100.0, ram >> 20));
        }
        l.set(json!({ "split_audio": l.split }));
        drop((g, d));
        wait(4.0);
    }
    if on("late") && l.split {
        let g = l.game();
        wait(12.0);
        let d = l.run("Tools/Viewer/viewer.exe", OTHER, &[]);
        wait(4.0);
        l.clip("a program that has only just begun is on Other from its start", 5, &[("Desktop", &[GAME, BROWSER, OTHER]), ("Game", &[GAME])]);
        drop((g, d));
        wait(4.0);
    }
    if on("long") {
        let (g, d) = (l.game(), l.chat());
        wait(45.0);
        l.clip("a clip longer than the part of the buffer in memory", 40, split);
        drop((g, d));
    }
    drop(browser);
    l.done();
}
