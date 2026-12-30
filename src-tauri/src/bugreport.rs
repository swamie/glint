use crate::core::Core;
use crate::{util, win};
use serde::Serialize;
use std::fs;
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

const REPORT_URL: &str = "https://clips.glintclip.com/report";

const LOG_LINES: usize = 150;
const MIN_SUGGESTION: usize = 10;
const NO_TEXT: &str = "(no description)";
const MAX_TEXT: usize = 4000;
const MAX_CONTACT: usize = 200;
const PAUSE: Duration = Duration::from_secs(30);

fn version() -> String {
    crate::vername::both(crate::vername::REAL)
}

static LAST_SENT: Mutex<Option<Instant>> = Mutex::new(None);

#[derive(Serialize, Clone, Debug, Default)]
pub struct BugInfo {
    pub version: String,
    pub system: String,
    pub log: String,
}

fn endpoint() -> String {
    match std::env::var("GLINT_REPORT_URL") {
        Ok(u) if !u.trim().is_empty() => u.trim().to_string(),
        _ => REPORT_URL.to_string(),
    }
}

pub fn sanitize(text: &str) -> String {
    #[cfg(windows)]
    let profile = std::env::var("USERPROFILE").unwrap_or_default();
    #[cfg(not(windows))]
    let profile = crate::plat::home().to_string_lossy().into_owned();
    // Fedora Atomic (Bazzite, Silverblue): /home is a link to /var/home, and programs name the folder both
    // ways. The long spelling goes first, so "/var/home/u/x" reads "~/x" and not "/var~/x"; with a home of
    // "/var/home/u" the short spelling "/home/u" would otherwise stay in the report.
    #[cfg(not(windows))]
    {
        let short = profile.strip_prefix("/var").filter(|p| p.starts_with("/home/")).unwrap_or(&profile).to_string();
        if short.starts_with("/home/") {
            return sanitize_with(&sanitize_with(text, &format!("/var{short}")), &short);
        }
    }
    sanitize_with(text, &profile)
}

fn private(core: &Core) -> crate::redact::Private {
    let var = |n: &str| std::env::var(n).unwrap_or_default();
    #[cfg(windows)]
    let shown = {
        use winreg::enums::{HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_64KEY};
        winreg::RegKey::predef(HKEY_LOCAL_MACHINE)
            .open_subkey_with_flags(r"SOFTWARE\Microsoft\Windows\CurrentVersion\Authentication\LogonUI", KEY_READ | KEY_WOW64_64KEY)
            .and_then(|k| k.get_value::<String, _>("LastLoggedOnDisplayName"))
            .unwrap_or_default()
    };
    #[cfg(not(windows))]
    let shown = String::new();
    let profile = var("USERPROFILE");
    let folder = profile.rsplit('\\').next().unwrap_or("").to_string();
    let games: std::collections::HashSet<String> = core.games.lock().unwrap().list.iter().map(|g| g.name.clone()).collect();
    let mut titles: Vec<String> = Vec::new();
    for c in &core.lib.lock().unwrap().clips {
        titles.push(c.title.clone());
        titles.extend(Path::new(&c.path).file_stem().map(|s| s.to_string_lossy().into_owned()));
    }
    titles.retain(|t| !games.contains(t));
    crate::redact::Private { people: vec![var("USERNAME"), folder, shown], pc: var("COMPUTERNAME"), titles }
}

fn sanitize_with(text: &str, profile: &str) -> String {
    let pat: Vec<char> = profile.trim_end_matches(['\\', '/']).chars().collect();
    if pat.len() < 3 {
        return text.to_string();
    }
    let is_sep = |c: char| c == '\\' || c == '/';
    let same = |a: char, b: char| a == b || a.to_lowercase().eq(b.to_lowercase());
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < chars.len() {
        let (mut j, mut k) = (i, 0);
        while k < pat.len() && j < chars.len() {
            if is_sep(pat[k]) {
                if !is_sep(chars[j]) {
                    break;
                }
                while j < chars.len() && is_sep(chars[j]) {
                    j += 1;
                }
            } else if same(pat[k], chars[j]) {
                j += 1;
            } else {
                break;
            }
            k += 1;
        }
        let ends = chars.get(j).map_or(true, |c| !(c.is_alphanumeric() || *c == '_' || *c == '-'));
        if k == pat.len() && ends {
            out.push('~');
            i = j;
        } else {
            out.push(chars[i]);
            i += 1;
        }
    }
    out
}

#[cfg(not(windows))]
fn windows_version() -> String {
    crate::plat::os_version()
}

#[cfg(windows)]
fn windows_version() -> String {
    use winreg::enums::HKEY_LOCAL_MACHINE;
    use winreg::RegKey;
    let Ok(key) = RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion") else { return "Windows (version unknown)".into() };
    let s = |name: &str| key.get_value::<String, _>(name).unwrap_or_default();
    let build = s("CurrentBuildNumber");
    let mut product = s("ProductName");
    // Windows 11 still calls itself "Windows 10" here; the build number tells them apart.
    if build.parse::<u32>().unwrap_or(0) >= 22000 {
        product = product.replace("Windows 10", "Windows 11");
    }
    let ubr = key.get_value::<u32, _>("UBR").map(|u| format!(".{u}")).unwrap_or_default();
    let display = s("DisplayVersion");
    let display = if display.is_empty() { String::new() } else { format!(" {display}") };
    format!("{}{display} (build {build}{ubr})", if product.is_empty() { "Windows".to_string() } else { product })
}

fn capture_monitor_settings(s: &crate::settings::Settings) -> (u32, u32) {
    let all = win::monitors();
    match all.get(crate::core::capture_monitor(s, all.len()) as usize) {
        Some(m) => (s.height_on(&m.id), s.fps_on(&m.id)),
        None => (s.height, s.fps),
    }
}

fn system_text(core: &Core) -> String {
    let s = core.settings();
    let st = core.status();
    let hw = win::hardware();
    let mut lines = vec![format!("Glint {}", version()), windows_version()];
    let gpus: Vec<&str> = hw.gpus.iter().map(|g| g.name.as_str()).collect();
    lines.push(format!("Graphics: {}", if gpus.is_empty() { "none found".to_string() } else { gpus.join(", ") }));
    let drivers = gpu_drivers();
    if !drivers.is_empty() {
        lines.push(format!("Graphics drivers: {}", drivers.join(", ")));
    }
    lines.push(format!("CPU: {}", if hw.cpu.is_empty() { "unknown" } else { &hw.cpu }));
    if let Some(v) = util::find_exe(&s.ffmpeg_path, "ffmpeg").and_then(|f| ffmpeg_version(&f)) {
        lines.push(format!("ffmpeg: {v}"));
    }
    let mons = win::monitors();
    if !mons.is_empty() {
        let each: Vec<String> = mons
            .iter()
            .map(|m| {
                let dda = win::monitor_source(m.index).and_then(|src| Some(format!("card {} output {}", src.dxgi_adapter?, src.dxgi_output?))).unwrap_or_else(|| "not found".into());
                format!("{} {} on {} (Desktop Duplication {dda})", m.index + 1, m.name, if m.adapter.is_empty() { "?" } else { &m.adapter })
            })
            .collect();
        lines.push(format!("Monitors: {}", each.join("; ")));
    }
    if st.recording {
        let mons: Vec<String> = st
            .captures
            .iter()
            .map(|c| format!("monitor {}{} {}x{} at {} fps (clips up to {} s{})", c.monitor + 1, if c.primary && st.captures.len() > 1 { " (capture monitor)" } else { "" }, c.width, c.height, c.fps, c.buffer_max.round(), if c.error.is_empty() { String::new() } else { format!(", error: {}", c.error) }))
            .collect();
        if mons.is_empty() {
            let (h, fps) = capture_monitor_settings(&s);
            let height = if h == 0 { "native".to_string() } else { format!("{h}p") };
            let why = if st.capture_why.code.is_empty() { "no capture is running".to_string() } else { format!("GAME mode, {}", st.capture_why.line()) };
            lines.push(format!("Capture: nothing right now ({why}; settings: {height} at {fps} fps, encoder {}, method {})", s.encoder, s.method));
        } else {
            let mode = if st.capture_why.code.is_empty() { String::new() } else { format!(" (GAME mode, {})", st.capture_why.line()) };
            lines.push(format!("Capture: {}, encoder {}, method {}{mode}", mons.join("; "), core.rec.stats().status.encoding, st.method));
        }
        let all = win::monitors();
        if all.len() > 1 {
            lines.extend(crate::core::keybind_targets(&s, &all));
        }
    } else {
        let (h, fps) = capture_monitor_settings(&s);
        let height = if h == 0 { "native".to_string() } else { format!("{h}p") };
        lines.push(format!("Capture: paused (settings: {height} at {fps} fps, encoder {}, method {})", s.encoder, s.method));
    }
    if !st.error.is_empty() {
        lines.push(format!("Capture error: {}", st.error));
    }
    let live = crate::live::last_encoding();
    if !live.is_empty() {
        lines.push(format!("Last recording or stream: {live}"));
    }
    let preview = crate::livepreview::last();
    if !preview.is_empty() {
        lines.push(preview);
    }
    let stage = crate::stage::run::last();
    if !stage.is_empty() {
        lines.push(stage);
    }
    let encoder_note = crate::recorder::encoder_note("en");
    if !encoder_note.is_empty() {
        lines.push(format!("Encoder: {encoder_note}"));
    }
    let buffer = match s.buffer.as_str() {
        "mixed" => format!("mixed ({} s in RAM, the rest on disk)", s.buffer_ram_secs),
        other => other.to_string(),
    };
    lines.push(format!("Replay buffer: {buffer}, clips up to {} s", s.max_clip_secs()));
    let mb = |b: u64| format!("{:.0} MB", b as f64 / 1e6);
    lines.push(format!("Memory: {} in all (Glint {}, replay buffer in RAM {}, window {}, ffmpeg and tools {})", mb(st.ram_total), mb(st.ram_app), mb(st.buffer_bytes), mb(st.ram_window), mb(st.ram_ffmpeg)));
    lines.push(format!("Interface language: {}", s.language));
    crate::redact::clean(&sanitize(&lines.join("\n")), &private(core))
}

#[cfg(windows)]
fn gpu_drivers() -> Vec<String> {
    win::gpu_key()
        .split("; ")
        .filter(|c| !c.trim().is_empty())
        .map(|c| {
            let ver = c.rsplit(' ').next().unwrap_or("");
            match crate::encerr::nvidia_version(ver).filter(|_| c.to_lowercase().contains("nvidia")) {
                Some(nv) => format!("{c} (NVIDIA {nv})"),
                None => c.to_string(),
            }
        })
        .collect()
}

#[cfg(not(windows))]
fn gpu_drivers() -> Vec<String> {
    Vec::new()
}

fn ffmpeg_version(ffmpeg: &Path) -> Option<String> {
    let out = util::hidden_cmd(ffmpeg).args(["-hide_banner", "-version"]).stdin(Stdio::null()).stderr(Stdio::null()).output().ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    let line = text.lines().next()?;
    let mut words = line.split_whitespace();
    words.find(|w| *w == "version")?;
    words.next().map(str::to_string)
}

fn log_text(core: &Core) -> String {
    let read = |name: &str| String::from_utf8_lossy(&fs::read(util::data_dir().join(name)).unwrap_or_default()).into_owned();
    let mut text = read("glint.log");
    if text.lines().count() < LOG_LINES {
        text = read("glint.old.log") + &text;
    }
    let lines: Vec<&str> = text.lines().collect();
    crate::redact::clean(&sanitize(&lines[lines.len().saturating_sub(LOG_LINES)..].join("\n")), &private(core))
}

pub fn info(core: &Core) -> BugInfo {
    BugInfo { version: version(), system: system_text(core), log: log_text(core) }
}

fn cut(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    text.chars().take(max.saturating_sub(1)).collect::<String>() + "…"
}

fn system_parts(text: &str, max: usize) -> Vec<String> {
    let mut parts: Vec<String> = Vec::new();
    let mut cur = String::new();
    for line in text.lines() {
        if !cur.is_empty() && cur.chars().count() + 1 + line.chars().count() > max {
            parts.push(std::mem::take(&mut cur));
        }
        if !cur.is_empty() {
            cur.push('\n');
        }
        cur.push_str(line);
    }
    if !cur.is_empty() {
        parts.push(cur);
    }
    parts
}

fn payload(text: &str, contact: &str, system: &str) -> serde_json::Value {
    let content = format!("Bug report · Glint {}", version());
    let mut fields = Vec::new();
    if !contact.is_empty() {
        fields.push(serde_json::json!({ "name": "Contact", "value": cut(contact, 1024), "inline": false }));
    }
    let text = if text.is_empty() { NO_TEXT } else { text };
    let system = system.replace("```", "'''");
    for (i, part) in system_parts(&system, 1024 - 8).into_iter().take(3).enumerate() {
        fields.push(serde_json::json!({ "name": if i == 0 { "System" } else { "System (more)" }, "value": format!("```\n{}\n```", cut(&part, 1024 - 8)), "inline": false }));
    }
    serde_json::json!({
        "content": cut(&content, 2000),
        "allowed_mentions": { "parse": [] },
        "embeds": [{ "description": cut(text, 4096), "color": 0xf5b83d, "fields": fields }],
    })
}

fn scrub(msg: &str, url: &str) -> String {
    let mut m = msg.to_string();
    if !url.is_empty() {
        m = m.replace(url, "(the report address)");
    }
    sanitize(&m)
}

pub fn send(core: &Core, text: &str, contact: &str, include_log: bool) -> Result<(), String> {
    let text = text.trim();
    let contact = cut(contact.trim(), MAX_CONTACT);
    let n = text.chars().count();
    if n > MAX_TEXT {
        return Err(format!("The description is too long: {n} characters, at most {MAX_TEXT} fit."));
    }
    if LAST_SENT.lock().unwrap().is_some_and(|t| t.elapsed() < PAUSE) {
        return Err("Wait a moment before sending another report.".into());
    }
    let url = endpoint();
    let system = system_text(core);
    let body = serde_json::to_string(&payload(text, &contact, &system)).map_err(|e| format!("Could not prepare the report: {e}"))?;
    let log = include_log.then(|| {
        let log = log_text(core);
        let data = if log.is_empty() { "(the log is empty)".to_string() } else { log }.into_bytes();
        Attached { name: "glint-log.txt".into(), mime: "text/plain", data }
    });
    let result = post(&url, "bug", &body, log.as_slice(), "report");
    match &result {
        Ok(()) => {
            *LAST_SENT.lock().unwrap() = Some(Instant::now());
            util::log(&format!("bug report: sent ({n} characters, log {})", if include_log { "attached" } else { "not attached" }));
        }
        Err(e) => util::log(&format!("bug report: not sent: {e}")),
    }
    result
}

static TEST_ONLY: AtomicBool = AtomicBool::new(false);

struct Attached {
    name: String,
    mime: &'static str,
    data: Vec<u8>,
}

fn post(url: &str, prefix: &str, body: &str, files: &[Attached], what: &str) -> Result<(), String> {
    if TEST_ONLY.load(Ordering::SeqCst) && !url.starts_with("http://127.0.0.1:") {
        return Err("Test run: nothing is sent anywhere but the test listener.".into());
    }
    // curl reads all parts from files named relative to its working folder,
    // so a profile path with spaces or non-English letters never has to pass
    // through its command line.
    let dir = util::tmp_dir();
    let id = util::new_id();
    let json_name = format!("{prefix}-{id}.json");
    let file_name = |i: usize| format!("{prefix}-{id}-{i}.part");
    let slowest_upload = 40_000;
    let seconds = 20 + files.iter().map(|f| f.data.len()).sum::<usize>() / slowest_upload;
    let result = (|| {
        fs::write(dir.join(&json_name), body).map_err(|e| format!("Could not prepare the {what}: {e}"))?;
        let mut cmd = util::hidden_cmd(Path::new("curl.exe"));
        cmd.current_dir(&dir)
            .args(["-sS", "--max-time", &seconds.to_string(), "-A", "Glint", "-H", "Expect:", "-o", "-", "-w", "\n%{http_code}"])
            .arg("-F")
            .arg(format!("payload_json=<{json_name};type=application/json"));
        for (i, f) in files.iter().enumerate() {
            fs::write(dir.join(file_name(i)), &f.data).map_err(|e| format!("Could not attach {}: {e}", f.name))?;
            cmd.arg("-F").arg(format!("files[{i}]=@{};filename={};type={}", file_name(i), f.name, f.mime));
        }
        let kind = match prefix {
            "fb" => "feedback",
            "sg" => "suggestion",
            _ => "bug",
        };
        let out = cmd.arg(format!("{url}?kind={kind}")).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).output().map_err(|e| format!("Could not run curl.exe: {e}"))?;
        let stdout = String::from_utf8_lossy(&out.stdout).to_string();
        let (answer, code) = stdout.rsplit_once('\n').unwrap_or(("", stdout.as_str()));
        let code: u16 = code.trim().parse().unwrap_or(0);
        if code == 0 {
            let why = util::last_lines(&out.stderr, 1);
            return Err(scrub(&format!("Could not reach Discord. Check the internet connection and try again. ({})", if why.is_empty() { "no answer" } else { &why }), url));
        }
        if !(200..=299).contains(&code) {
            let v = serde_json::from_str::<serde_json::Value>(answer.trim()).ok();
            let said = v.as_ref().and_then(|v| v["error"].as_str().map(|m| cut(m, 200)));
            let detail = v.as_ref().and_then(|v| v["message"].as_str().map(|m| cut(m, 120))).unwrap_or_default();
            let detail = if detail.is_empty() { String::new() } else { format!(": {detail}") };
            let msg = match said {
                Some(m) if !m.is_empty() => m,
                _ if code == 429 => format!("Discord is busy right now (HTTP 429{detail}). Try again in a minute."),
                _ => format!("Discord did not accept the {what} (HTTP {code}{detail})."),
            };
            return Err(scrub(&msg, url));
        }
        Ok(())
    })();
    let _ = fs::remove_file(dir.join(&json_name));
    for i in 0..files.len() {
        let _ = fs::remove_file(dir.join(file_name(i)));
    }
    result
}

const MAX_STARS: u8 = 5;
static LAST_FEEDBACK: Mutex<Option<Instant>> = Mutex::new(None);

#[derive(Serialize, Clone, Debug, Default)]
pub struct FeedbackInfo {
    pub version: String,
    pub language: String,
}

pub fn feedback_info(core: &Core) -> FeedbackInfo {
    FeedbackInfo { version: version(), language: core.settings().language.clone() }
}

fn stars_text(stars: u8) -> String {
    let n = stars.min(MAX_STARS) as usize;
    if n == 0 {
        return "No stars given".into();
    }
    format!("{}{} {n} / {MAX_STARS}", "★".repeat(n), "☆".repeat(MAX_STARS as usize - n))
}

fn feedback_payload(stars: u8, text: &str, contact: &str, language: &str) -> serde_json::Value {
    let version = version();
    let mut fields = vec![serde_json::json!({ "name": "Stars", "value": stars_text(stars), "inline": true })];
    if !contact.is_empty() {
        fields.push(serde_json::json!({ "name": "Contact", "value": cut(contact, 1024), "inline": false }));
    }
    fields.push(serde_json::json!({ "name": "Glint", "value": format!("{version} · language {language}"), "inline": true }));
    let mut embed = serde_json::json!({ "title": "Feedback", "color": 0xe5527a, "fields": fields });
    if !text.is_empty() {
        embed["description"] = cut(text, 4096).into();
    }
    serde_json::json!({
        "content": format!("Feedback · Glint {version}"),
        "allowed_mentions": { "parse": [] },
        "embeds": [embed],
    })
}

pub fn send_feedback(core: &Core, stars: u8, text: &str, contact: &str) -> Result<(), String> {
    let text = text.trim();
    let contact = cut(contact.trim(), MAX_CONTACT);
    let n = text.chars().count();
    if stars > MAX_STARS {
        return Err("Pick from one to five stars.".into());
    }
    if stars == 0 && n == 0 {
        return Err("Give some stars or write a few words before sending.".into());
    }
    if n > MAX_TEXT {
        return Err(format!("The text is too long: {n} characters, at most {MAX_TEXT} fit."));
    }
    if LAST_FEEDBACK.lock().unwrap().is_some_and(|t| t.elapsed() < PAUSE) {
        return Err("Wait a moment before sending more feedback.".into());
    }
    let url = endpoint();
    let language = core.settings().language.clone();
    let body = serde_json::to_string(&feedback_payload(stars, text, &contact, &language)).map_err(|e| format!("Could not prepare the feedback: {e}"))?;
    let result = post(&url, "fb", &body, &[], "feedback");
    match &result {
        Ok(()) => {
            *LAST_FEEDBACK.lock().unwrap() = Some(Instant::now());
            util::log(&format!("feedback: sent ({stars} stars, {n} characters)"));
        }
        Err(e) => util::log(&format!("feedback: not sent: {e}")),
    }
    result
}

const MAX_SHOTS: usize = 3;
const MAX_SHOT_BYTES: usize = 1024 * 1024;
static LAST_SUGGESTION: Mutex<Option<Instant>> = Mutex::new(None);

fn suggestion_payload(text: &str, name: &str, shots: usize, language: &str) -> serde_json::Value {
    let version = version();
    let mut fields = Vec::new();
    if !name.is_empty() {
        fields.push(serde_json::json!({ "name": "Name for credit", "value": name, "inline": true }));
    }
    if shots > 0 {
        fields.push(serde_json::json!({ "name": "Screenshots", "value": shots.to_string(), "inline": true }));
    }
    fields.push(serde_json::json!({ "name": "Glint", "value": format!("{version} · language {language}"), "inline": true }));
    serde_json::json!({
        "content": format!("Suggestion · Glint {version}"),
        "allowed_mentions": { "parse": [] },
        "embeds": [{ "title": "Suggestion", "description": cut(text, 4096), "color": 0x4f9cf5, "fields": fields }],
    })
}

fn screenshot(i: usize, data: &str) -> Result<Attached, String> {
    let bytes = data.strip_prefix("data:image/jpeg;base64,").and_then(crate::editor::base64_decode).filter(|b| b.starts_with(b"\xff\xd8\xff")).ok_or("That picture could not be opened.")?;
    if bytes.len() > MAX_SHOT_BYTES {
        return Err("A screenshot is too big.".into());
    }
    Ok(Attached { name: format!("screenshot-{}.jpg", i + 1), mime: "image/jpeg", data: bytes })
}

pub fn send_suggestion(core: &Core, text: &str, name: &str, shots: &[String]) -> Result<(), String> {
    let text = text.trim();
    let name = cut(name.trim(), MAX_CONTACT);
    let n = text.chars().count();
    if n < MIN_SUGGESTION {
        return Err("Describe your idea in a few more words.".into());
    }
    if n > MAX_TEXT {
        return Err(format!("The text is too long: {n} characters, at most {MAX_TEXT} fit."));
    }
    if shots.len() > MAX_SHOTS {
        return Err(format!("You can add up to {MAX_SHOTS} screenshots."));
    }
    let files = shots.iter().enumerate().map(|(i, s)| screenshot(i, s)).collect::<Result<Vec<_>, _>>()?;
    if LAST_SUGGESTION.lock().unwrap().is_some_and(|t| t.elapsed() < PAUSE) {
        return Err("Wait a moment before sending another suggestion.".into());
    }
    let language = core.settings().language.clone();
    let body = suggestion_payload(text, &name, files.len(), &language).to_string();
    let result = post(&endpoint(), "sg", &body, &files, "suggestion");
    match &result {
        Ok(()) => {
            *LAST_SUGGESTION.lock().unwrap() = Some(Instant::now());
            util::log(&format!("suggestion: sent ({n} characters, {} screenshots)", files.len()));
        }
        Err(e) => util::log(&format!("suggestion: not sent: {e}")),
    }
    result
}

#[derive(Clone, Default)]
struct Received {
    method: String,
    path: String,
    body: String,
}

struct Listener {
    url: String,
    got: std::sync::Arc<Mutex<Vec<Received>>>,
    status: std::sync::Arc<std::sync::atomic::AtomicU16>,
}

fn listen() -> std::io::Result<Listener> {
    use std::io::{Read, Write};
    let server = std::net::TcpListener::bind("127.0.0.1:0")?;
    let url = format!("http://127.0.0.1:{}/report", server.local_addr()?.port());
    let got = std::sync::Arc::new(Mutex::new(Vec::new()));
    let status = std::sync::Arc::new(std::sync::atomic::AtomicU16::new(204));
    let (g, s) = (got.clone(), status.clone());
    std::thread::spawn(move || {
        for stream in server.incoming() {
            let Ok(mut stream) = stream else { continue };
            let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
            let mut buf: Vec<u8> = Vec::new();
            let mut chunk = [0u8; 16384];
            let mut head_end = None;
            let mut length = 0usize;
            let mut continued = false;
            loop {
                if let Some(h) = head_end {
                    if buf.len() >= h + length {
                        break;
                    }
                }
                let n = match stream.read(&mut chunk) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => n,
                };
                buf.extend_from_slice(&chunk[..n]);
                if head_end.is_none() {
                    if let Some(p) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                        head_end = Some(p + 4);
                        let head = String::from_utf8_lossy(&buf[..p]).to_lowercase();
                        length = head.lines().find_map(|l| l.strip_prefix("content-length:").map(|v| v.trim().parse().unwrap_or(0))).unwrap_or(0);
                        if head.contains("expect: 100-continue") && !continued {
                            continued = true;
                            let _ = stream.write_all(b"HTTP/1.1 100 Continue\r\n\r\n");
                        }
                    }
                }
            }
            let h = head_end.unwrap_or(buf.len());
            let head = String::from_utf8_lossy(&buf[..h]).to_string();
            let mut words = head.split_whitespace();
            let method = words.next().unwrap_or("").to_string();
            let path = words.next().unwrap_or("").to_string();
            g.lock().unwrap().push(Received { method, path, body: String::from_utf8_lossy(&buf[h..]).into_owned() });
            let answer = match s.load(Ordering::Relaxed) {
                400 => {
                    let body = r#"{"message": "Invalid Form Body", "code": 50035}"#;
                    format!("HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len())
                }
                429 => {
                    let body = r#"{"error": "Wait a moment before sending another report."}"#;
                    format!("HTTP/1.1 429 Too Many Requests\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len())
                }
                _ => "HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n".to_string(),
            };
            let _ = stream.write_all(answer.as_bytes());
            let _ = stream.flush();
        }
    });
    Ok(Listener { url, got, status })
}

fn part<'a>(body: &'a str, name: &str) -> Option<&'a str> {
    let at = body.find(&format!("name=\"{name}\""))?;
    let rest = &body[at..];
    let end = rest.find("\r\n--").unwrap_or(rest.len());
    Some(&rest[..end])
}

pub fn self_test(report_path: &str) {
    TEST_ONLY.store(true, Ordering::SeqCst);
    let lines: std::cell::RefCell<Vec<String>> = std::cell::RefCell::new(Vec::new());
    if std::env::var_os("GLINT_DATA_DIR").is_none() {
        let _ = fs::write(report_path, "FAIL GLINT_DATA_DIR is not set\n");
        return;
    }
    let server = match listen() {
        Ok(s) => s,
        Err(e) => {
            let _ = fs::write(report_path, format!("FAIL could not start the test listener: {e}\n"));
            return;
        }
    };
    std::env::set_var("GLINT_REPORT_URL", &server.url);
    if !endpoint().starts_with("http://127.0.0.1:") {
        let _ = fs::write(report_path, "FAIL the report address does not point at the test listener\n");
        return;
    }
    #[cfg(windows)]
    let profile = std::env::var("USERPROFILE").unwrap_or_default();
    #[cfg(not(windows))]
    let profile = crate::plat::home().to_string_lossy().into_owned();
    let has_profile = |t: &str| {
        let t = t.to_lowercase().replace('/', "\\").replace("\\\\", "\\");
        !profile.is_empty() && t.contains(&profile.to_lowercase())
    };
    let _ = fs::remove_file(util::data_dir().join("glint.log"));
    let _ = fs::remove_file(util::data_dir().join("glint.old.log"));
    util::log(&format!("test: clips in {profile}\\Videos\\Glint"));
    util::log(&format!("test: upper case {}\\VIDEOS", profile.to_uppercase()));
    util::log(&format!("test: slashes {}/AppData/Roaming", profile.replace('\\', "/")));
    util::log(r"clip 30s: saved 30.0s, 45.2 MB -> D:\Private things\me and Sarah.mp4; game audio target none");
    util::log("export: re-encode of \"me and Sarah\": 3 ranges, encoder amf");
    util::log(&format!("test: json {}", serde_json::to_string(&format!("{profile}\\x")).unwrap_or_default()));
    let core = Core::new();
    let count = || server.got.lock().unwrap().len();
    let last = || server.got.lock().unwrap().last().cloned().unwrap_or_default();
    let note = |line: String| lines.borrow_mut().push(line);
    let check = |name: &str, ok: bool| note(format!("{} {name}", if ok { "PASS" } else { "FAIL" }));

    check("sanitize: both slash styles and any case", sanitize_with(r"a C:\Users\Bob\x c:/users/bob/y C:\\Users\\BOB\\z", r"C:\Users\bob") == r"a ~\x ~/y ~\\z");
    #[cfg(not(windows))]
    {
        let home = crate::plat::home().to_string_lossy().into_owned();
        let short = home.strip_prefix("/var").filter(|p| p.starts_with("/home/")).unwrap_or(&home).to_string();
        if short.starts_with("/home/") {
            check("sanitize: Linux, the home folder under /home and under /var/home both read ~", sanitize(&format!("a {short}/Videos/x.mp4 b /var{short}/.local/share c {short}er/x")) == format!("a ~/Videos/x.mp4 b ~/.local/share c {short}er/x"));
        }
    }
    check("sanitize: a longer user name is not cut", sanitize_with(r"C:\Users\bobby\x", r"C:\Users\bob") == r"C:\Users\bobby\x");
    check("sanitize: non-English user name", sanitize_with(r"D:\Пользователи\Ärger\a C:\Users\김민수\clips", r"C:\Users\김민수") == r"D:\Пользователи\Ärger\a ~\clips");

    let info = info(&core);
    note(format!("INFO version={} system lines={} log lines={}", info.version, info.system.lines().count(), info.log.lines().count()));
    check("info: version and Windows build", info.system.contains(&format!("Glint {}", version())) && (info.system.contains("(build ") || (cfg!(not(windows)) && info.system.lines().nth(1).is_some_and(|l| !l.trim().is_empty()))));
    check("info: graphics, CPU, capture, buffer and language lines", ["Graphics: ", "CPU: ", "Capture: ", "Replay buffer: ", "Interface language: "].iter().all(|k| info.system.contains(k)));
    check("info: log holds the test lines", info.log.contains("test: clips in ~\\Videos") && info.log.contains("test: slashes ~/AppData"));
    check("info: no title, file or folder name in the log, but what happened", !info.log.contains("Sarah") && !info.log.contains("Private") && info.log.contains(r"45.2 MB -> D:\<folder>\<file>.mp4;") && info.log.contains("3 ranges, encoder amf"));
    check("info: no profile path in system or log", !has_profile(&info.system) && !has_profile(&info.log));

    let text = "The clip I saved had no sound from the game.";
    check("too long text is refused", send(&core, &"x".repeat(MAX_TEXT + 1), "", false).is_err_and(|e| e.contains("too long")));
    check("no request was made for refused text", count() == 0);

    let r = send(&core, text, "", false);
    check(&format!("report is sent: {r:?}"), r.is_ok() && count() == 1);
    let req = last();
    let json = part(&req.body, "payload_json").and_then(|p| p.split_once("\r\n\r\n")).and_then(|(_, j)| serde_json::from_str::<serde_json::Value>(j).ok()).unwrap_or_default();
    check("it is a POST to /report?kind=bug", req.method == "POST" && req.path == "/report?kind=bug");
    check("payload_json is JSON", json.is_object());
    let content = json["content"].as_str().unwrap_or("");
    check("content names the version and pings no one (the server adds the pings)", content == format!("Bug report · Glint {}", version()));
    check("allowed_mentions: none", json["allowed_mentions"] == serde_json::json!({ "parse": [] }));
    check("embed carries the text", json["embeds"][0]["description"].as_str() == Some(text));
    let fields = json["embeds"][0]["fields"].as_array().cloned().unwrap_or_default();
    check("no Contact field when none was given", !fields.iter().any(|f| f["name"] == "Contact"));
    let system = fields.iter().find(|f| f["name"] == "System").and_then(|f| f["value"].as_str()).unwrap_or("");
    check("System field in a code block, within 1024", system.starts_with("```") && system.ends_with("```") && system.chars().count() <= 1024 && system.contains("Glint "));
    check("no log part when not asked", part(&req.body, "files[0]").is_none());
    check("no profile path in the request", !has_profile(&req.body));

    check("a second report at once is refused", send(&core, text, "", false).is_err_and(|e| e.contains("Wait a moment")) && count() == 1);
    *LAST_SENT.lock().unwrap() = None;
    for (typed, sent) in [("   ", NO_TEXT), ("  hi ", "hi")] {
        let r = send(&core, typed, "", false);
        let req = server.got.lock().unwrap().pop().unwrap_or_default();
        check(&format!("a report with {typed:?} typed is sent: {r:?}"), r.is_ok() && count() == 1 && req.body.contains(&format!("\"description\":\"{sent}\"")) && req.body.contains("Glint "));
        *LAST_SENT.lock().unwrap() = None;
    }

    let r = send(&core, text, "  someone#1234  ", true);
    check(&format!("report with the log is sent: {r:?}"), r.is_ok() && count() == 2);
    let req = last();
    let log = part(&req.body, "files[0]").unwrap_or("");
    check("log part is present, named glint-log.txt", log.contains("filename=\"glint-log.txt\""));
    check("log part holds the log, with ~ for the profile", log.contains("test: clips in ~\\Videos\\Glint") && log.contains("test: upper case ~\\VIDEOS"));
    check("no profile path in the log part", !has_profile(log) && !has_profile(&req.body));
    check("Contact field is present", req.body.contains("\"name\":\"Contact\"") && req.body.contains("someone#1234"));
    let leftovers = fs::read_dir(util::tmp_dir()).into_iter().flatten().flatten().filter(|e| e.file_name().to_string_lossy().starts_with("bug-")).count();
    check("temporary files were removed", leftovers == 0);

    *LAST_SENT.lock().unwrap() = None;
    server.status.store(400, Ordering::Relaxed);
    let r = send(&core, text, "", false);
    note(format!("INFO HTTP 400 gives: {r:?}"));
    check("HTTP 400 is an error with its code", r.as_ref().is_err_and(|e| e.contains("400")) && count() == 3);
    check("the error does not show the address", r.as_ref().is_err_and(|e| !e.contains(&server.url) && !e.contains("127.0.0.1") && !e.contains("/report")));
    check("a failed report does not start the pause", send(&core, text, "", false).is_err_and(|e| e.contains("400")) && count() == 4);
    server.status.store(429, Ordering::Relaxed);
    let r = send(&core, text, "", false);
    note(format!("INFO server 429 gives: {r:?}"));
    check("the server's error text is shown as it is", r.as_ref().is_err_and(|e| e == "Wait a moment before sending another report."));
    server.status.store(204, Ordering::Relaxed);

    *LAST_SENT.lock().unwrap() = None;
    let dead = std::net::TcpListener::bind("127.0.0.1:0").ok().and_then(|l| l.local_addr().ok()).map(|a| format!("http://127.0.0.1:{}/report", a.port())).unwrap_or_default();
    std::env::set_var("GLINT_REPORT_URL", &dead);
    let r = send(&core, text, "", false);
    note(format!("INFO no listener gives: {r:?}"));
    check("no answer is an error without the address", r.as_ref().is_err_and(|e| e.contains("Could not reach Discord") && !e.contains(&dead)));
    std::env::set_var("GLINT_REPORT_URL", &server.url);

    *LAST_SENT.lock().unwrap() = None;
    let before = count();
    std::env::set_var("GLINT_REPORT_URL", "https://example.invalid/report");
    let r = send(&core, text, "", false);
    let rf = send_feedback(&core, 4, "guard", "");
    let rs = send_suggestion(&core, "guard guard", "", &[]);
    std::env::set_var("GLINT_REPORT_URL", &server.url);
    check("test guard: a post to any other address is refused", r.is_err_and(|e| e.starts_with("Test run")) && rf.is_err_and(|e| e.starts_with("Test run")) && rs.is_err_and(|e| e.starts_with("Test run")) && count() == before);
    *LAST_SENT.lock().unwrap() = None;
    *LAST_FEEDBACK.lock().unwrap() = None;

    let json_of = |req: &Received| part(&req.body, "payload_json").and_then(|p| p.split_once("\r\n\r\n")).and_then(|(_, j)| serde_json::from_str::<serde_json::Value>(j).ok()).unwrap_or_default();
    let field = |json: &serde_json::Value, name: &str| json["embeds"][0]["fields"].as_array().and_then(|a| a.iter().find(|f| f["name"] == name)).and_then(|f| f["value"].as_str().map(String::from));
    let no_ping = |json: &serde_json::Value, body: &str| json["allowed_mentions"] == serde_json::json!({ "parse": [] }) && !json["content"].as_str().unwrap_or("@").contains('@') && !body.contains("<@");
    let version = version();
    let before = count();
    check("feedback: nothing at all is refused", send_feedback(&core, 0, "   ", "someone").is_err_and(|e| e.contains("Give some stars")));
    check("feedback: six stars are refused", send_feedback(&core, 6, "nice", "").is_err_and(|e| e.contains("one to five")));
    check("feedback: too long text is refused", send_feedback(&core, 3, &"x".repeat(MAX_TEXT + 1), "").is_err_and(|e| e.contains("too long")));
    check("feedback: no request was made for refused feedback", count() == before);

    let fb_text = "The editor is great, but the timeline could zoom further.";
    let r = send_feedback(&core, 4, &format!("  {fb_text}  "), "  someone#1234  ");
    check(&format!("feedback is sent: {r:?}"), r.is_ok() && count() == before + 1);
    let req = last();
    let json = json_of(&req);
    note(format!("INFO feedback payload: {json}"));
    check("feedback: a POST to /report?kind=feedback with payload_json", req.method == "POST" && req.path == "/report?kind=feedback" && json.is_object());
    check("feedback: content says Feedback and the version, not Bug report", json["content"] == format!("Feedback · Glint {version}"));
    check("feedback: embed title is Feedback", json["embeds"][0]["title"] == "Feedback");
    check("feedback: pings no one (allowed_mentions parse [], no mention)", no_ping(&json, &req.body));
    check("feedback: stars as characters and as 4 / 5", field(&json, "Stars").as_deref() == Some("★★★★☆ 4 / 5"));
    check("feedback: the text, trimmed", json["embeds"][0]["description"].as_str() == Some(fb_text));
    check("feedback: the contact, trimmed", field(&json, "Contact").as_deref() == Some("someone#1234"));
    check("feedback: Glint version and language", field(&json, "Glint") == Some(format!("{version} · language {}", core.settings().language)));
    check("feedback: no system lines, no log", field(&json, "System").is_none() && part(&req.body, "files[0]").is_none() && !req.body.contains("test: clips") && !req.body.contains("Graphics:") && !has_profile(&req.body));
    check("feedback: exactly the three fields", json["embeds"][0]["fields"].as_array().map(|a| a.len()) == Some(3));

    check("feedback: a second one at once is refused", send_feedback(&core, 5, "again", "").is_err_and(|e| e.contains("Wait a moment")) && count() == before + 1);
    *LAST_SENT.lock().unwrap() = None;
    check("feedback: its pause does not hold back a bug report", send(&core, text, "", false).is_ok() && count() == before + 2);
    *LAST_FEEDBACK.lock().unwrap() = None;

    let r = send_feedback(&core, 5, "", "");
    let req = last();
    let json = json_of(&req);
    check(&format!("feedback: stars alone are sent: {r:?}"), r.is_ok() && count() == before + 3);
    check("feedback: stars alone have no description and no Contact", json["embeds"][0].get("description").is_none() && field(&json, "Contact").is_none() && field(&json, "Stars").as_deref() == Some("★★★★★ 5 / 5"));
    *LAST_FEEDBACK.lock().unwrap() = None;

    let r = send_feedback(&core, 0, "@everyone <@123456789> @here love it", "");
    let req = last();
    let json = json_of(&req);
    check(&format!("feedback: text alone is sent: {r:?}"), r.is_ok() && count() == before + 4);
    check("feedback: text alone says no stars given", field(&json, "Stars").as_deref() == Some("No stars given"));
    check("feedback: mentions typed in the text ping no one", json["allowed_mentions"] == serde_json::json!({ "parse": [] }) && json["content"] == format!("Feedback · Glint {version}"));
    *LAST_FEEDBACK.lock().unwrap() = None;

    server.status.store(400, Ordering::Relaxed);
    let r = send_feedback(&core, 2, "", "");
    note(format!("INFO feedback HTTP 400 gives: {r:?}"));
    check("feedback: HTTP 400 is an error naming the feedback, without the address", r.as_ref().is_err_and(|e| e.contains("400") && e.contains("feedback") && !e.contains("127.0.0.1") && !e.contains("/report")) && count() == before + 5);
    check("feedback: a failed one does not start the pause", send_feedback(&core, 2, "", "").is_err_and(|e| e.contains("400")) && count() == before + 6);
    server.status.store(204, Ordering::Relaxed);
    let leftovers = fs::read_dir(util::tmp_dir()).into_iter().flatten().flatten().filter(|e| e.file_name().to_string_lossy().starts_with("fb-")).count();
    check("feedback: temporary files were removed", leftovers == 0);

    let before = count();
    let jpeg = |bytes: usize| format!("data:image/jpeg;base64,/9j/{}", "AAAA".repeat(bytes / 3));
    let idea = "Let me sort clips by length.";
    check("suggestion: a few letters are refused", send_suggestion(&core, "  more  ", "", &[]).is_err_and(|e| e.contains("few more words")));
    check("suggestion: too long text is refused", send_suggestion(&core, &"x".repeat(MAX_TEXT + 1), "", &[]).is_err_and(|e| e.contains("too long")));
    check("suggestion: four screenshots are refused", send_suggestion(&core, idea, "", &vec![jpeg(30); 4]).is_err_and(|e| e.contains("up to 3")));
    check("suggestion: a file that is no JPEG is refused", ["data:image/png;base64,iVBORw0KGgo=", "data:image/jpeg;base64,iVBORw0KGgo=", "data:image/jpeg;base64,?", "C:\\x.jpg"].iter().all(|s| send_suggestion(&core, idea, "", &[s.to_string()]).is_err_and(|e| e.contains("could not be opened"))));
    check("suggestion: a screenshot over 1 MB is refused", send_suggestion(&core, idea, "", &[jpeg(MAX_SHOT_BYTES + 3)]).is_err_and(|e| e.contains("too big")));
    check("suggestion: no request was made for refused ones", count() == before);
    let r = send_suggestion(&core, &format!("  {idea} @everyone "), "  Sam <@123456789>  ", &[jpeg(300), jpeg(300), jpeg(MAX_SHOT_BYTES - 6)]);
    let req = last();
    let json = json_of(&req);
    note(format!("INFO suggestion payload: {json}"));
    check(&format!("suggestion is sent with 3 screenshots: {r:?}"), r.is_ok() && count() == before + 1 && req.method == "POST" && req.path == "/report?kind=suggestion");
    check("suggestion: the text and the name, trimmed", json["embeds"][0]["description"] == format!("{idea} @everyone") && field(&json, "Name for credit").as_deref() == Some("Sam <@123456789>"));
    check("suggestion: content and mentions ping no one", json["content"] == format!("Suggestion · Glint {version}") && json["allowed_mentions"] == serde_json::json!({ "parse": [] }));
    check("suggestion: Glint version and language, no PC details, no log", field(&json, "Glint") == Some(format!("{version} · language {}", core.settings().language)) && field(&json, "System").is_none() && !req.body.contains("glint-log") && !has_profile(&req.body));
    check("suggestion: three JPEG files", (0..3).all(|i| part(&req.body, &format!("files[{i}]")).is_some_and(|p| p.contains(&format!("filename=\"screenshot-{}.jpg\"", i + 1)) && p.contains("Content-Type: image/jpeg"))) && part(&req.body, "files[3]").is_none());
    check("suggestion: a second one at once is refused", send_suggestion(&core, idea, "", &[]).is_err_and(|e| e.contains("Wait a moment")) && count() == before + 1);
    *LAST_SUGGESTION.lock().unwrap() = None;
    let r = send_suggestion(&core, idea, "", &[]);
    let json = json_of(&last());
    check(&format!("suggestion: text alone is sent: {r:?}"), r.is_ok() && count() == before + 2 && json["embeds"][0]["fields"].as_array().map(|a| a.len()) == Some(1));
    *LAST_SUGGESTION.lock().unwrap() = None;
    server.status.store(400, Ordering::Relaxed);
    check("suggestion: HTTP 400 is an error naming the suggestion, without the address", send_suggestion(&core, idea, "", &[jpeg(300)]).is_err_and(|e| e.contains("400") && e.contains("suggestion") && !e.contains("127.0.0.1")) && LAST_SUGGESTION.lock().unwrap().is_none());
    server.status.store(204, Ordering::Relaxed);
    let leftovers = fs::read_dir(util::tmp_dir()).into_iter().flatten().flatten().filter(|e| e.file_name().to_string_lossy().starts_with("sg-")).count();
    check("suggestion: temporary files were removed", leftovers == 0);
    let fi = feedback_info(&core);
    check("feedback info: version, language", fi.version == version && fi.language == core.settings().language);

    let _ = fs::write(report_path, lines.borrow().join("\n") + "\n");
}
