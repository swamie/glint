//! What Glint keeps about a stream so that it can go on with it after a crash or a restart: where it went and
//! when, never a stream key.
use crate::util;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::process::Child;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub const BACK: &str = "--comeback";
pub const WATCH: &str = "--live-watch";
pub const AFTER_WINDOWS: &str = "--after-windows";
const RUN_ONCE: &str = "GlintStream";

const BEAT: Duration = Duration::from_secs(10);
/// A Glint that crashes again and again is not started for ever.
const STARTS: usize = 3;
const STARTS_WITHIN_MS: u64 = 10 * 60_000;
/// A restart of the PC that has not come by then was called off.
const RESTART_MS: u64 = 120_000;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq)]
#[serde(rename_all = "lowercase")]
enum How {
    /// Live, or cut off in the middle of it.
    #[default]
    Live,
    /// The player quit Glint, and knew that it ends the stream.
    Closed,
    /// The player asked for a restart that comes back to the stream.
    Restart,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
struct Cut {
    plugin: String,
    pid: u32,
    /// All times in Unix milliseconds.
    began: u64,
    seen: u64,
    how: How,
    /// When Glint was started again for this stream.
    starts: Vec<u64>,
    session: Value,
}

struct Now {
    cut: Cut,
    beat: Instant,
    watcher: Option<Child>,
}
static NOW: Mutex<Option<Now>> = Mutex::new(None);

fn file() -> PathBuf {
    util::data_dir().join("on-air.json")
}
fn save(c: &Cut) {
    if let Err(e) = util::write_atomic(&file(), json!(c).to_string()) {
        util::log(&format!("stream: could not note that it runs: {e}"));
    }
}
fn read() -> Option<Cut> {
    util::read_json_kept(&file())
}

fn same_stream(before: Option<Cut>, plugin: &str, now: u64) -> Vec<u64> {
    let mut starts = before.filter(|b| b.plugin == plugin).map(|b| b.starts).unwrap_or_default();
    starts.retain(|t| now.saturating_sub(*t) < STARTS_WITHIN_MS);
    starts
}

fn holds_a_key(text: &str, keys: &[String]) -> bool {
    keys.iter().filter(|k| k.len() > 3).any(|k| {
        let written = json!(k).to_string();
        text.contains(&written[1..written.len() - 1])
    })
}

/// A stream begins, or what is worth keeping of it changed. `keys`: must not be in it.
pub fn note(plugin: &str, session: &Value, keys: &[String]) {
    let text = session.to_string();
    if !session.is_object() || text.len() > 4000 || holds_a_key(&text, keys) {
        return;
    }
    let mut now = NOW.lock().unwrap();
    let at = util::unix_ms();
    match now.as_mut() {
        Some(n) if n.cut.session == *session => return,
        Some(n) => {
            n.cut.session = session.clone();
            n.cut.seen = at;
        }
        None => {
            let cut = Cut { plugin: plugin.into(), pid: std::process::id(), began: at, seen: at, how: How::Live, starts: same_stream(read(), plugin, at), session: session.clone() };
            *now = Some(Now { cut, beat: Instant::now(), watcher: watcher() });
            run_once(true);
        }
    }
    save(&now.as_ref().unwrap().cut);
}

/// While live, so that it is known when viewers saw it last.
pub fn beat() {
    let mut now = NOW.lock().unwrap();
    let Some(n) = now.as_mut().filter(|n| n.beat.elapsed() >= BEAT) else { return };
    n.beat = Instant::now();
    let at = util::unix_ms();
    if n.cut.how == How::Restart {
        // `seen` stands still from the moment the restart was asked for.
        if at.saturating_sub(n.cut.seen) < RESTART_MS {
            return;
        }
        n.cut.how = How::Live;
    }
    n.cut.seen = at;
    save(&n.cut);
}

/// The stream is over: nothing to come back to.
pub fn over() {
    end(None);
}
/// Glint closes while live. True when the stream is over with that, and not only cut off.
pub fn closed() -> bool {
    end(Some(How::Closed))
}
/// Glint quits. A restart of the PC that was called off is not gone on with at the next start.
pub fn quit() {
    closed();
    if PC_RESTARTS.load(Ordering::SeqCst) && !crate::session::ending() {
        forget();
    }
}
/// When Windows restarts or shuts down the player did not end the stream: it stays noted as cut off.
fn stays(how: How, windows_ends: bool) -> bool {
    how == How::Restart || windows_ends
}
fn end(how: Option<How>) -> bool {
    let windows_ends = crate::session::ending();
    let Some(mut n) = NOW.lock().unwrap().take() else { return !windows_ends };
    if let Some(w) = n.watcher.as_mut() {
        let _ = w.kill();
        let _ = w.wait();
    }
    match how {
        Some(_) if stays(n.cut.how, windows_ends) => {
            save(&n.cut);
            return false;
        }
        Some(how) => {
            run_once(false);
            n.cut.how = how;
            n.cut.seen = util::unix_ms();
            save(&n.cut);
        }
        None => forget(),
    }
    true
}
pub fn forget() {
    run_once(false);
    let _ = std::fs::remove_file(file());
}

/// The player restarts Glint or the PC and wants to go on after it. False when no stream runs.
pub fn restarting() -> bool {
    let mut now = NOW.lock().unwrap();
    let Some(n) = now.as_mut() else { return false };
    PC_RESTARTS.store(false, Ordering::SeqCst);
    n.cut.how = How::Restart;
    n.cut.seen = util::unix_ms();
    save(&n.cut);
    true
}
pub fn not_restarting() {
    if let Some(n) = NOW.lock().unwrap().as_mut() {
        n.cut.how = How::Live;
        save(&n.cut);
    }
}

/// The stream an earlier Glint was cut off from, for the plugin that made it. `by_itself`: go on without asking.
pub fn left(plugin: &str) -> Value {
    if NOW.lock().unwrap().is_some() {
        return Value::Null;
    }
    let again = std::env::args().any(|a| a == BACK);
    read().filter(|c| c.plugin == plugin).map_or(Value::Null, |c| describe(&c, again, util::unix_ms()))
}
fn describe(c: &Cut, again: bool, now: u64) -> Value {
    json!({ "began": c.began, "seen": c.seen, "ago": now.saturating_sub(c.seen), "closed": c.how == How::Closed, "by_itself": c.how == How::Restart || (again && c.how == How::Live), "session": c.session })
}

fn starts_again(c: &Cut, pid: u32, now: u64) -> bool {
    c.pid == pid && c.how == How::Live && c.starts.iter().filter(|t| now.saturating_sub(**t) < STARTS_WITHIN_MS).count() < STARTS
}

/// A second, tiny Glint that lives as long as the stream. When the first one ends without a word, it starts it again.
fn watcher() -> Option<Child> {
    let exe = std::env::current_exe().ok()?;
    let started = util::hidden_cmd(&exe).arg(WATCH).arg(std::process::id().to_string()).spawn();
    started.map_err(|e| util::log(&format!("stream: nothing watches over Glint: {e}"))).ok()
}

pub fn watch(pid: u32) {
    wait_for_end(pid);
    let now = util::unix_ms();
    let Some(mut c) = read().filter(|c| starts_again(c, pid, now)) else { return };
    c.starts.push(now);
    save(&c);
    util::log("stream: Glint ended while live; starting it again to go on with the stream");
    if let Ok(exe) = std::env::current_exe() {
        let mut again = std::process::Command::new(&exe);
        again.args(["--minimized", BACK]);
        if let Some(dir) = exe.parent() {
            again.current_dir(dir);
        }
        if let Err(e) = again.spawn() {
            util::log(&format!("stream: Glint could not be started again: {e}"));
        }
    }
}

#[cfg(windows)]
fn wait_for_end(pid: u32) {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{OpenProcess, WaitForSingleObject, INFINITE, PROCESS_SYNCHRONIZE};
    unsafe {
        if let Ok(h) = OpenProcess(PROCESS_SYNCHRONIZE, false, pid) {
            WaitForSingleObject(h, INFINITE);
            let _ = CloseHandle(h);
        }
    }
}
#[cfg(not(windows))]
fn wait_for_end(pid: u32) {
    while crate::win::process_alive(pid) {
        std::thread::sleep(Duration::from_millis(500));
    }
}

/// Windows opens Glint once after the next sign-in, also when the power went. The Store version may not write there:
/// it shows the same question when the player opens it.
#[cfg(all(windows, not(feature = "store")))]
fn run_once(on: bool) {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    let Ok((key, _)) = RegKey::predef(HKEY_CURRENT_USER).create_subkey(r"Software\Microsoft\Windows\CurrentVersion\RunOnce") else { return };
    let _ = match (on, std::env::current_exe()) {
        (true, Ok(exe)) => key.set_value(RUN_ONCE, &format!("\"{}\" {AFTER_WINDOWS}", exe.display())),
        _ => key.delete_value(RUN_ONCE),
    };
}
#[cfg(not(all(windows, not(feature = "store"))))]
fn run_once(_: bool) {
    let _ = (RUN_ONCE, AFTER_WINDOWS);
}

static PC_RESTARTS: AtomicBool = AtomicBool::new(false);
/// Restarts Windows in a few seconds.
pub fn restart_pc() -> Result<(), String> {
    let ended = util::hidden_cmd(std::path::Path::new(if cfg!(windows) { "shutdown.exe" } else { "false" })).args(["/r", "/t", "3"]).status();
    let restarts = ended.is_ok_and(|s| s.success());
    PC_RESTARTS.store(restarts, Ordering::SeqCst);
    if restarts { Ok(()) } else { Err("Windows did not let Glint restart the PC".into()) }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cut(how: How) -> Cut {
        Cut { plugin: "stream".into(), pid: 7, began: 1000, seen: 5000, how, starts: Vec::new(), session: json!({ "sites": ["twitch"] }) }
    }

    #[test]
    fn only_a_glint_that_ended_without_a_word_is_started_again() {
        let now = 5_000_000;
        assert!(starts_again(&cut(How::Live), 7, now));
        assert!(!starts_again(&cut(How::Live), 8, now), "another Glint has the stream by now");
        assert!(!starts_again(&cut(How::Closed), 7, now) && !starts_again(&cut(How::Restart), 7, now));
    }

    #[test]
    fn one_that_keeps_crashing_is_left_alone_for_a_while() {
        let (mut c, mut now) = (cut(How::Live), 5_000_000);
        for _ in 0..STARTS {
            assert!(starts_again(&c, 7, now));
            c.starts.push(now);
            now += 20_000;
        }
        assert!(!starts_again(&c, 7, now));
        assert!(starts_again(&c, 7, now + STARTS_WITHIN_MS));
        assert_eq!(same_stream(Some(c.clone()), "stream", now).len(), STARTS, "a stream that goes on remembers them");
        assert!(same_stream(Some(c), "other", now).is_empty());
    }

    #[test]
    fn it_goes_on_by_itself_only_after_a_crash_or_a_restart_that_was_asked_for() {
        let by_itself = |how, again| describe(&cut(how), again, 9000)["by_itself"] == true;
        assert!(by_itself(How::Live, true) && by_itself(How::Restart, false));
        assert!(!by_itself(How::Live, false) && !by_itself(How::Closed, true));
        assert_eq!(describe(&cut(How::Closed), false, 9000)["ago"], 4000);
    }

    #[test]
    fn only_the_player_ends_a_stream_by_closing_glint() {
        assert!(!stays(How::Live, false), "the player quit Glint");
        assert!(stays(How::Live, true), "Windows restarts");
        assert!(stays(How::Restart, false) && stays(How::Restart, true));
    }

    #[test]
    fn a_key_is_found_however_it_is_written() {
        let holds = |key: &str| holds_a_key(&json!({ "url": format!("rtmp://a/live/{key}") }).to_string(), &[key.to_string()]);
        assert!(holds("live_1234") && holds(r#"a"b\c"#));
        assert!(!holds_a_key(&json!({ "sites": ["twitch"] }).to_string(), &["live_1234".into(), String::new()]));
    }
}
