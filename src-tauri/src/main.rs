#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod app;
mod appaudio;
mod audio;
mod audiotarget;
mod bench;
mod blur;
mod bugreport;
#[cfg(windows)]
mod camperm;
mod capmode;
mod capture2;
mod cfa;
mod clip;
mod clippause;
mod cliplisttest;
mod comeback;
mod compress;
mod core;
mod crashlog;
mod denoise;
mod deps;
mod downloads;
mod detectwatch;
mod e2e;
mod edcache;
mod encerr;
mod editor;
mod exclusive;
mod expout;
mod fonts;
mod ffrun;
mod gamedetect;
mod games;
mod gametray;
mod gif;
mod heard;
mod hotkeys;
#[cfg(windows)]
mod iconlinks;
mod icons;
mod import;
#[cfg(windows)]
mod inputview;
/// Linux: no input overlay (it is Windows' raw input and WebView2); the commands say so.
#[cfg(not(windows))]
mod inputview {
    use serde_json::{json, Value};
    const NO: &str = "The keystrokes overlay needs Windows";
    pub fn stop_for(_plugin: &str) {}
    pub fn resume(_app: &tauri::AppHandle, _settings: &crate::settings::Settings) {}
    #[tauri::command]
    pub fn inputview_start(_plugin: String, _spec: Value) -> Result<Value, String> {
        Err(NO.into())
    }
    #[tauri::command]
    pub fn inputview_stop() -> Value {
        json!({ "on": false })
    }
    #[tauri::command]
    pub fn inputview_status() -> Value {
        json!({ "on": false })
    }
    #[tauri::command]
    pub fn inputview_edit(_on: bool) -> Result<Value, String> {
        Err(NO.into())
    }
}
mod jobs;
mod join;
#[cfg_attr(not(windows), allow(dead_code))]
mod keyfeed;
#[cfg_attr(not(windows), allow(dead_code))]
mod keyblock;
mod keymap;
mod keys;
mod lag;
mod lang;
mod live;
mod longrec;
mod mp4end;
mod dupes;
mod library;
#[cfg(not(windows))]
mod lincap;
#[cfg(windows)]
mod livecheck;
#[cfg(not(windows))]
mod livecheck {
    pub fn dpi_aware() -> bool {
        true
    }
    pub fn window_main(_args: &[String]) {}
    pub fn run(dir: &str) {
        let _ = std::fs::create_dir_all(dir);
        let _ = std::fs::write(std::path::Path::new(dir).join("report.txt"), "The live check is a Windows test.\n");
    }
}
mod monprev;
mod livepreview;
mod pvrun;
mod pvruntest;
mod music;
mod musicnames;
mod naming;
mod onair;
mod ovcrop;
mod pace;
mod presses;
mod preview;
#[cfg(not(windows))]
mod nvview;
#[cfg(not(windows))]
mod peicon;
#[cfg(not(windows))]
mod plat;
mod polish;
#[cfg(not(windows))]
mod portal;
mod plugins;
mod plugstuck;
mod polls;
mod procaudio;
mod rain;
mod raintest;
mod tracks;
mod quit;
#[cfg(not(windows))]
mod pulse;
mod projects;
mod projexport;
mod recend;
mod recorder;
mod redact;
mod relname;
#[cfg(not(windows))]
mod rtc;
#[cfg(not(windows))]
mod rtccmd;
/// Windows: the window (WebView2) has WebRTC itself; ctx.rtc is never used there.
#[cfg(windows)]
mod rtccmd {
    const NO: &str = "WebRTC is the window's own on Windows";
    #[tauri::command]
    pub async fn rtc_open(_ice: Vec<serde_json::Value>, _on_event: tauri::ipc::Channel<serde_json::Value>) -> Result<u64, String> {
        Err(NO.into())
    }
    #[tauri::command]
    pub async fn rtc_offer(_id: u64) -> Result<String, String> {
        Err(NO.into())
    }
    #[tauri::command]
    pub async fn rtc_answer(_id: u64, _sdp: String, _audio: bool) -> Result<String, String> {
        Err(NO.into())
    }
    #[tauri::command]
    pub async fn rtc_remote(_id: u64, _sdp: String) -> Result<(), String> {
        Err(NO.into())
    }
    #[tauri::command]
    pub async fn rtc_send(_id: u64, _text: String) -> Result<bool, String> {
        Err(NO.into())
    }
    #[tauri::command]
    pub fn rtc_mute(_id: u64, _on: bool) -> Result<(), String> {
        Err(NO.into())
    }
    #[tauri::command]
    pub fn rtc_volume(_id: u64, _volume: f32, _muted: bool) -> Result<(), String> {
        Err(NO.into())
    }
    #[tauri::command]
    pub async fn rtc_close(_id: u64) {}
}
mod rules;
mod samples;
mod sceneimport;
mod runlog;
mod screenshot;
mod shotpop;
mod shotstore;
mod shottext;
mod selftest;
mod session;
mod settings;
mod share;
mod signed;
mod signing_keys;
mod sound;
#[cfg(windows)]
mod stage;
/// Linux: the preview is the page's own there.
#[cfg(not(windows))]
mod stage {
    pub mod run {
        #[tauri::command]
        pub fn stage_open(_scene: serde_json::Value, _on_event: tauri::ipc::Channel<serde_json::Value>) -> Result<(), String> {
            Err("The preview on the graphics card needs Windows".into())
        }
        #[tauri::command]
        pub fn stage_scene(_scene: serde_json::Value) {}
        #[tauri::command]
        pub fn stage_close() {}
        #[tauri::command]
        pub fn stage_said() -> serde_json::Value {
            serde_json::json!({ "way": "off" })
        }
        pub fn last() -> String {
            String::new()
        }
        pub fn look_again() {}
        pub fn give_way() {}
        pub fn page_gone(_window: &str) {}
        pub fn watch(_window: &tauri::WebviewWindow) {}
        pub fn quit() {}
    }
}
#[cfg(windows)]
mod stagetest;
mod steady;
mod store;
mod speedtest;
mod spill;
mod split;
mod tspeek;
mod rangedl;
#[cfg_attr(not(windows), allow(dead_code))]
mod trial;
mod update;
mod websrc;
mod upscale;
mod util;
mod vername;
#[cfg(windows)]
mod win;
#[cfg(not(windows))]
#[path = "win_linux.rs"]
mod win;
#[cfg(windows)]
mod wvmem;
#[cfg(windows)]
mod warm;

/// Linux: a closed window is closed.
#[cfg(not(windows))]
mod warm {
    use std::sync::atomic::{AtomicBool, Ordering};
    use tauri::Manager;
    static GOING: AtomicBool = AtomicBool::new(false);
    pub fn waits() -> bool { false }
    pub fn unused() -> bool { going() }
    pub fn going() -> bool { GOING.load(Ordering::SeqCst) }
    pub fn gone() { GOING.store(false, Ordering::SeqCst); }
    pub fn drop_now(app: &tauri::AppHandle) {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            let Some(window) = handle.get_webview_window("main") else { return };
            GOING.store(true, Ordering::SeqCst);
            if window.destroy().is_err() {
                gone();
            }
        });
    }
    pub fn drawn() {}
    pub fn take(_window: &tauri::WebviewWindow) -> bool { false }
    pub fn keep(_app: &tauri::AppHandle, _core: &std::sync::Arc<crate::core::Core>, _window: &tauri::WebviewWindow) -> bool { false }
}

/// Linux: WebKitGTK has no memory target to set; a minimized window's pages are the kernel's to reclaim.
#[cfg(not(windows))]
mod wvmem {
    pub fn fresh() {}
    pub fn follow<R: tauri::Runtime>(_window: &tauri::WebviewWindow<R>) {}
    pub fn rests<R: tauri::Runtime>(_window: &tauri::WebviewWindow<R>, _rests: bool) {}
}

#[cfg(windows)]
mod assets;
#[cfg(not(windows))]
mod assets {
    pub fn page_script() -> String {
        String::new()
    }
    pub fn chosen(_path: &str) {}
}

#[cfg(windows)]
mod wvseal;
#[cfg(windows)]
mod wvsealtest;
#[cfg(not(windows))]
mod wvseal {
    use tauri::http::{Request, Response};
    pub fn serve_files(app: tauri::Builder<tauri::Wry>, _answered: impl Fn(&Request<Vec<u8>>, &Response<Vec<u8>>)) -> tauri::Builder<tauri::Wry> {
        app
    }
    pub fn blank() -> tauri::WebviewUrl {
        tauri::WebviewUrl::External("about:blank".parse().unwrap())
    }
    pub fn open<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>, _page: tauri::Url) -> Result<(), String> {
        let _ = window.destroy();
        Err("this needs Windows".into())
    }
    pub fn no_file_frames<R: tauri::Runtime>(_window: &tauri::WebviewWindow<R>) {}
}

/// Linux: WebKitGTK asks for the camera through the window's permission request, which the web
/// view answers itself; Glint's own popup (the plugin's) is still what the user sees first.
#[cfg(not(windows))]
mod camperm {
    pub fn install<R: tauri::Runtime>(_window: &tauri::WebviewWindow<R>, _core: std::sync::Arc<crate::core::Core>) {}
}

fn main() {
    session::quiet_errors();
    util::now_secs();
    if let Err(store::OtherGlintRuns) = store::bring_old_data() {
        return;
    }
    crashlog::install();
    #[cfg(not(windows))]
    plat::webview_env();
    if deps::fake_ffmpeg() {
        return;
    }
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|a| a == update::START_CHECK) {
        return;
    }
    if let Some(i) = args.iter().position(|a| a == comeback::WATCH) {
        return comeback::watch(args.get(i + 1).and_then(|p| p.parse().ok()).unwrap_or(0));
    }
    update::wait_for_old_copy(&args);
    if update::start_trial(&args) {
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--errmode-child") {
        session::errmode_child(args.get(i + 1).map(String::as_str).unwrap_or("errmode.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--session-test") {
        session::self_test(args.get(i + 1).map(String::as_str).unwrap_or("session.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--gametray-test") {
        gametray::self_test(args.get(i + 1).map(String::as_str).unwrap_or("gametray.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--deps-test") {
        deps::self_test(args.get(i + 1).map(String::as_str).unwrap_or("deps.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--bench") {
        bench::run(&args[i + 1..]);
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--hotkey-test") {
        keys::self_test(args.get(i + 1).map(String::as_str).unwrap_or("hotkeys.json"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--blur-sync-test") {
        blur::sync_self_test(args.get(i + 1).map(String::as_str).unwrap_or("blur-sync.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--blur-start-test") {
        blur::start_self_test(args.get(i + 1).map(String::as_str).unwrap_or("blur-start.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--blur-test") {
        let (Some(input), Some(output), Some(report)) = (args.get(i + 1), args.get(i + 2), args.get(i + 3)) else { return };
        let s = settings::Settings::load();
        let mut last = 0.0f32;
        let result = match blur::find(&s) {
            Some(cli) => blur::render(&cli, input.as_ref(), output.as_ref(), &s.blur, |p| last = p),
            None => Err("blur-cli.exe was not found".into()),
        };
        let _ = std::fs::write(report, format!("result={result:?} last_progress={last}"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--diag") {
        bench::diag(args.get(i + 1).map(String::as_str).unwrap_or("diag.txt"), args.get(i + 2).map(String::as_str).filter(|s| !s.is_empty()), args.get(i + 3).map(String::as_str));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--update-test") {
        update::self_test(args.get(i + 1).map(String::as_str).unwrap_or("update.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--polls-test") {
        polls::self_test(args.get(i + 1).map(String::as_str).unwrap_or("polls.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--jobs-test") {
        jobs::self_test(args.get(i + 1).map(String::as_str).unwrap_or("jobs.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--import-test") {
        import::self_test(args.get(i + 1).map(String::as_str).unwrap_or("import.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--e2e-test") {
        e2e::self_test(args.get(i + 1).map(String::as_str).unwrap_or("e2e.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--editor-test") {
        editor::self_test(args.get(i + 1).map(String::as_str).unwrap_or("editor.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--denoise-test") {
        let (Some(input), Some(output), Some(rate), Some(report)) = (args.get(i + 1), args.get(i + 2), args.get(i + 3), args.get(i + 4)) else { return };
        let bytes = std::fs::read(input).unwrap_or_default();
        let mut pcm = audio::Pcm { rate: rate.parse().unwrap_or(48_000), data: bytes.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect() };
        let secs = pcm.data.len() as f64 / 2.0 / pcm.rate as f64;
        let started = std::time::Instant::now();
        denoise::process(&mut pcm);
        let ms = started.elapsed().as_millis();
        let out: Vec<u8> = pcm.data.iter().flat_map(|v| v.to_le_bytes()).collect();
        let _ = std::fs::write(output, out);
        let _ = std::fs::write(report, format!("audio_secs={secs:.1} process_ms={ms}"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--sound-test") {
        let Some(dir) = args.get(i + 1) else { return };
        let _ = std::fs::create_dir_all(dir);
        for (id, _) in sound::SOUNDS {
            let _ = std::fs::write(std::path::Path::new(dir).join(format!("{id}.wav")), sound::wav(id, 100));
        }
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--gameaudio-test") {
        procaudio::self_test(args.get(i + 1).map(String::as_str).unwrap_or("gameaudio.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--live-rec-test") {
        live::rec_test(args.get(i + 1).map(String::as_str).unwrap_or("live-rec-test.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--longrec-test") {
        longrec::self_test(args.get(i + 1).map(String::as_str).unwrap_or("longrec-test.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--live-test") {
        live::self_test(args.get(i + 1).map(String::as_str).unwrap_or("live-test.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--audio-test") {
        audio::self_test(args.get(i + 1).map(String::as_str).unwrap_or("audio.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--capmode-test") {
        capmode::self_test(args.get(i + 1).map(String::as_str).unwrap_or("capmode.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--rain-player") {
        raintest::player(&args[i + 1..]);
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--rain-front-test") {
        raintest::front_test(args.get(i + 1).map(String::as_str).unwrap_or("rain-front.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--rain-programs") {
        raintest::programs(args.get(i + 1).map(String::as_str).unwrap_or("rain"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--rain-look") {
        if let [ffmpeg, file, out] = &args[i + 1..] {
            raintest::look(ffmpeg, file, out);
        }
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--rain-long-test") {
        raintest::long_test(args.get(i + 1).map(String::as_str).unwrap_or("rain-long.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--rain-test") {
        raintest::self_test(args.get(i + 1).map(String::as_str).unwrap_or("rain.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--live-window") {
        livecheck::window_main(&args[i + 1..]);
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--live-check") {
        livecheck::run(args.get(i + 1).map(String::as_str).unwrap_or("live"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--detect-watch") {
        detectwatch::run(&args[i + 1..]);
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--livepreview-test") {
        livepreview::self_test(args.get(i + 1).map(String::as_str).unwrap_or("livepreview.txt"));
        return;
    }
    #[cfg(windows)]
    if let Some(i) = args.iter().position(|a| a == "--stage-test") {
        stagetest::self_test(args.get(i + 1).map(String::as_str).unwrap_or("stage.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--monprev-test") {
        monprev::self_test(args.get(i + 1).map(String::as_str).unwrap_or("monprev.txt"));
        return;
    }
    #[cfg(not(windows))]
    if let Some(i) = args.iter().position(|a| a == "--lincap-test") {
        lincap::self_test(args.get(i + 1).map(String::as_str).unwrap_or("lincap.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--buffer-test") {
        recorder::self_test(args.get(i + 1).map(String::as_str).unwrap_or("buffer.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--bug-test") {
        bugreport::self_test(args.get(i + 1).map(String::as_str).unwrap_or("bug.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--memory-test") {
        win::memory_test(args.get(i + 1).map(String::as_str).unwrap_or("memory.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--join-test") {
        join::self_test(args.get(i + 1).map(String::as_str).unwrap_or("join.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--speed-test") {
        speedtest::self_test(args.get(i + 1).map(String::as_str).unwrap_or("speed.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--project-check") {
        projexport::check_all(args.get(i + 1).map(String::as_str).unwrap_or("project-check.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--project-test") {
        projects::self_test(args.get(i + 1).map(String::as_str).unwrap_or("project.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--compress-test") {
        compress::self_test(args.get(i + 1).map(String::as_str).unwrap_or("compress.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--screenshot-test") {
        screenshot::self_test(args.get(i + 1).map(String::as_str).unwrap_or("screenshot.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--gif-test") {
        gif::self_test(args.get(i + 1).map(String::as_str).unwrap_or("gif.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--upscale-test") {
        upscale::self_test(args.get(i + 1).map(String::as_str).unwrap_or("upscale.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--rules-test") {
        rules::self_test(args.get(i + 1).map(String::as_str).unwrap_or("rules.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--polish-test") {
        polish::self_test(args.get(i + 1).map(String::as_str).unwrap_or("polish.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--icons-test") {
        icons::self_test(args.get(i + 1).map(String::as_str).unwrap_or("icons.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--folders-test") {
        bench::folders_test(args.get(i + 1).map(String::as_str).unwrap_or("folders.txt"));
        return;
    }
    #[cfg(all(windows, feature = "store"))]
    if let Some(i) = args.iter().position(|a| a == "--store-test") {
        store::self_test(args.get(i + 1).map(String::as_str).unwrap_or("store.txt"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--naming-test") {
        naming::self_test(args.get(i + 1).map(String::as_str).unwrap_or("naming.txt"));
        return;
    }
    #[cfg(windows)]
    if let Some(i) = args.iter().position(|a| a == "--websrc-test") {
        wvsealtest::self_test(args.get(i + 1).map(String::as_str).unwrap_or("websrc.txt"));
        return;
    }
    let by_windows = store::started_by_windows();
    if by_windows && store::already_running() || !store::webview_ready() {
        return;
    }
    std::thread::spawn(deps::clean_up_at_start);
    app::run(args.iter().any(|a| a == "--minimized") || by_windows);
}
