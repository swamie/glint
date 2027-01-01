use std::fs;
#[cfg(not(windows))]
use crate::plat::CommandExt;
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

static T0: OnceLock<Instant> = OnceLock::new();

pub fn now_secs() -> f64 {
    T0.get_or_init(Instant::now).elapsed().as_secs_f64()
}

pub fn unix_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// The time and a counter. No two ids of one run are the same, however fast they are made.
pub fn new_id() -> String {
    static LAST: AtomicU64 = AtomicU64::new(0);
    let next = |last: u64| (unix_ms() << 8).max(last + 1);
    let mut last = LAST.load(Ordering::SeqCst);
    loop {
        let id = next(last);
        match LAST.compare_exchange(last, id, Ordering::SeqCst, Ordering::SeqCst) {
            Ok(_) => return format!("{id:x}"),
            Err(now) => last = now,
        }
    }
}

pub fn data_dir() -> PathBuf {
    let dir = data_dir_path();
    let _ = fs::create_dir_all(&dir);
    dir
}

/// For what is large and can be fetched or made again: `bin`, `blur` and `buffer`.
#[cfg(windows)]
pub fn local_dir() -> PathBuf {
    #[cfg(test)]
    return data_dir_path().join("local");
    #[cfg(not(test))]
    crate::store::home().unwrap_or_else(|| PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap_or_default()).join("Glint"))
}

fn data_dir_path() -> PathBuf {
    match std::env::var_os("GLINT_DATA_DIR") {
        Some(d) => PathBuf::from(d),
        // `cargo test` also runs on a PC where Glint is in use: nothing of it may reach the real folder.
        #[cfg(test)]
        None => std::env::temp_dir().join("glint-unit-tests"),
        #[cfg(all(windows, not(test)))]
        None => match crate::store::home() {
            Some(home) => home.join("Glint"),
            None => PathBuf::from(std::env::var_os("APPDATA").unwrap_or_default()).join("Glint"),
        },
        #[cfg(all(not(windows), not(test)))]
        None => crate::plat::xdg("XDG_DATA_HOME", ".local/share").join("Glint"),
    }
}

/// Write a whole file so that a crash or power cut mid-write leaves the old file, not half of the
/// new one: the bytes go to `<name>.tmp` beside it, which then takes the file's place. Where the
/// swap is refused (a scanner holding the file open), the file is written in place. A full disk
/// already fails at the `.tmp`, and the old file stays.
pub fn write_atomic(path: &Path, data: impl AsRef<[u8]>) -> std::io::Result<()> {
    write_atomic_if(path, data, || true)
}

/// `write_atomic`, but a file that is there is written in place only if `may_write_over` says so: a crash then leaves half of it.
pub fn write_atomic_if(path: &Path, data: impl AsRef<[u8]>, may_write_over: impl FnOnce() -> bool) -> std::io::Result<()> {
    let written = write_swapped(path, data.as_ref(), may_write_over);
    if let Err(e) = &written {
        log(&format!("{} could not be saved: {e}", path.display()));
    }
    written
}

/// Writes a file and its backup (`<name>.bak`), so that one of the two is whole at every moment and
/// the newest text is in one of them. False when either failed.
pub fn write_pair(path: &Path, text: &str) -> bool {
    let (backup, ahead) = (beside(path, ".bak"), beside(path, ".ahead"));
    let holds = |p: &Path| fs::read(p).is_ok_and(|b| b == text.as_bytes());
    // Says that only the backup has the newest text. Dates do not: a file that the user puts back keeps its old one.
    let note = || fs::write(&ahead, "");
    // A crash can leave half of a file that is written in place, so only while the other one has the new text.
    let main = write_atomic_if(path, text, || note().is_ok() && write_atomic_if(&backup, text, || false).is_ok()).is_ok();
    if !main {
        let _ = note();
    }
    let copy = holds(&backup) || write_atomic_if(&backup, text, || holds(path)).is_ok();
    if main {
        let _ = fs::remove_file(&ahead);
    }
    main && copy
}

/// Another program holds the file, so nobody knows now what is in it.
#[derive(Debug, PartialEq)]
pub struct Held;

fn is_held(e: &std::io::Error) -> bool {
    const SHARING_VIOLATION: i32 = 32;
    const LOCK_VIOLATION: i32 = 33;
    cfg!(windows) && matches!(e.raw_os_error(), Some(SHARING_VIOLATION | LOCK_VIOLATION))
}

/// `read_pair` would only find out again that one of the two files is held.
pub fn pair_held(path: &Path) -> bool {
    [path, &beside(path, ".bak")].iter().any(|p| fs::File::open(p).is_err_and(|e| is_held(&e)))
}

/// What `write_pair` wrote: the data, the file it came from, and whether both files say the same.
/// The backup is used when the file is unusable, or when only the backup could be saved last.
/// `Held` when the newest text can be in a file that cannot be read now.
pub fn read_pair<T: serde::de::DeserializeOwned>(path: &Path) -> Result<Option<(T, PathBuf, bool)>, Held> {
    let backup = beside(path, ".bak");
    let (main, copy) = (read_kept(path), read_kept(&backup));
    let modified = |p: &Path| fs::metadata(p).and_then(|m| m.modified()).ok();
    let paired = fs::read(path).ok() == fs::read(&backup).ok();
    let behind = !paired && beside(path, ".ahead").exists() && modified(&backup) > modified(path);
    match (main, copy) {
        (Ok(Some(_)), Ok(Some(data))) if behind => {
            let _ = fs::copy(path, beside(path, ".old"));
            log(&format!("{} was older than its backup; the backup is used", path.display()));
            Ok(Some((data, backup, false)))
        }
        (Ok(Some(_)), Err(Held)) if behind => Err(Held),
        (Ok(Some(data)), copy) => Ok(Some((data, path.to_path_buf(), paired && matches!(copy, Ok(Some(_)))))),
        (Err(Held), Ok(Some(_))) if modified(path) > modified(&backup) => Err(Held),
        (_, Ok(Some(data))) => {
            log(&format!("{} could not be used; its backup is used", path.display()));
            Ok(Some((data, backup, false)))
        }
        (Ok(None), Ok(None)) => Ok(None),
        _ => Err(Held),
    }
}

/// Files that could not be read and have no copy yet: they are copied before anything is saved over them.
static NOT_COPIED: std::sync::Mutex<Vec<PathBuf>> = std::sync::Mutex::new(Vec::new());

fn keep_not_copied(path: &Path) -> std::io::Result<()> {
    let mut waiting = NOT_COPIED.lock().unwrap_or_else(|e| e.into_inner());
    let Some(i) = waiting.iter().position(|p| p == path) else { return Ok(()) };
    let bad = beside(path, ".bad");
    match fs::copy(path, &bad) {
        Err(e) if is_held(&e) => return Err(e),
        // A file on a bad sector can never be copied, but it can be renamed.
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => fs::rename(path, &bad)?,
        _ => {}
    }
    waiting.remove(i);
    Ok(())
}

fn write_swapped(path: &Path, data: &[u8], may_write_over: impl FnOnce() -> bool) -> std::io::Result<()> {
    let tmp = beside(path, ".tmp");
    // Flushed before the swap: a power cut soon after can otherwise leave a file of zeros.
    let write_to = |p: &Path| fs::File::create(p).and_then(|mut f| std::io::Write::write_all(&mut f, data).and_then(|_| f.sync_all()));
    if let Err(e) = write_to(&tmp).and_then(|_| keep_not_copied(path)) {
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }
    if let Err(e) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return if !path.exists() || may_write_over() { write_to(path) } else { Err(e) };
    }
    Ok(())
}

pub fn beside(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.file_name().map(|n| n.to_os_string()).unwrap_or_default();
    name.push(suffix);
    path.with_file_name(name)
}

/// A JSON file, or `None` when it is missing or unusable. A file held by another program is tried
/// again for half a second, and one that stays unusable is copied to `<name>.bad`.
pub fn read_json_kept<T: serde::de::DeserializeOwned>(path: &Path) -> Option<T> {
    read_kept(path).unwrap_or(None)
}

pub fn read_kept<T: serde::de::DeserializeOwned>(path: &Path) -> Result<Option<T>, Held> {
    let mut why = String::new();
    let mut held = false;
    for attempt in 0..4 {
        if attempt > 0 {
            std::thread::sleep(std::time::Duration::from_millis(150));
        }
        match fs::read(path) {
            Ok(bytes) => {
                held = false;
                let text = String::from_utf8_lossy(&bytes);
                if text.trim().is_empty() {
                    return Ok(None);
                }
                match serde_json::from_str(&text) {
                    Ok(v) => {
                        NOT_COPIED.lock().unwrap_or_else(|e| e.into_inner()).retain(|p| p != path);
                        return Ok(Some(v));
                    }
                    Err(e) => why = e.to_string(),
                }
                break;
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => {
                held = is_held(&e);
                why = e.to_string();
            }
        }
    }
    let kept = !held && fs::copy(path, beside(path, ".bad")).is_ok();
    if !kept {
        let mut waiting = NOT_COPIED.lock().unwrap_or_else(|e| e.into_inner());
        if !waiting.iter().any(|p| p == path) {
            waiting.push(path.to_path_buf());
        }
    }
    log(&format!("{} could not be read ({why}){}", path.display(), if kept { "; a copy was kept beside it as .bad" } else { "" }));
    if held { Err(Held) } else { Ok(None) }
}

/// A path as text for comparing: Windows ignores letter case, and a folder may end in a slash.
pub fn path_key(p: &Path) -> String {
    p.to_string_lossy().replace('/', "\\").trim_end_matches('\\').to_lowercase()
}

pub fn same_path(a: &Path, b: &Path) -> bool {
    path_key(a) == path_key(b)
}

/// One file under two paths, because a folder on the way is a link to another one.
pub fn same_file(a: &Path, b: &Path) -> bool {
    same_path(a, b) || matches!((fs::canonicalize(a), fs::canonicalize(b)), (Ok(a), Ok(b)) if a == b)
}

static LOG: std::sync::Mutex<Option<(fs::File, PathBuf, u64)>> = std::sync::Mutex::new(None);

pub fn log(msg: &str) {
    use std::io::Write;
    let dir = data_dir_path();
    let mut g = LOG.lock().unwrap_or_else(|e| e.into_inner());
    if g.as_ref().is_some_and(|(_, d, len)| *d != dir || *len > 1_000_000) {
        let full = g.as_ref().is_some_and(|(_, d, len)| *d == dir && *len > 1_000_000);
        *g = None;
        if full {
            let _ = fs::rename(dir.join("glint.log"), dir.join("glint.old.log"));
        }
    }
    if g.is_none() {
        let _ = fs::create_dir_all(&dir);
        let path = dir.join("glint.log");
        if fs::metadata(&path).map(|m| m.len() > 1_000_000).unwrap_or(false) {
            let _ = fs::rename(&path, dir.join("glint.old.log"));
        }
        // Others may read, write and delete it meanwhile (the bug report reads it, a second Glint appends).
        let Ok(f) = fs::OpenOptions::new().create(true).append(true).open(&path) else { return };
        let len = f.metadata().map(|m| m.len()).unwrap_or(0);
        *g = Some((f, dir, len));
    }
    if let Some((f, _, len)) = g.as_mut() {
        let line = format!("{} {}\n", chrono::Local::now().format("%Y-%m-%d %H:%M:%S%.3f"), msg);
        if f.write_all(line.as_bytes()).is_err() {
            *g = None;
            return;
        }
        *len += line.len() as u64;
    }
}

pub fn tmp_dir() -> PathBuf {
    let d = data_dir().join("tmp");
    let _ = fs::create_dir_all(&d);
    d
}

pub(crate) const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const ABOVE_NORMAL_PRIORITY_CLASS: u32 = 0x0000_8000;

/// The program a command gets while Windows is ending the session (`session::ending`): a
/// path that cannot exist, so `spawn` / `output` / `status` return an error and nothing is started
/// (a process started then fails with 0xC0000142 and Windows shows an error box for it).
pub const SESSION_ENDING_PROGRAM: &str = r"\\?\glint-session-ending\nothing-is-started.exe";

fn gated(program: &Path) -> &Path {
    if crate::session::ending() { Path::new(SESSION_ENDING_PROGRAM) } else { program }
}

/// Linux: the tools Windows ships as "curl.exe" and "tar.exe" are plain `curl` and `tar` here
/// (`bsdtar` when it is installed: like Windows' tar it also opens zip files). A program named
/// with a folder is taken as it is.
#[cfg(not(windows))]
fn native(program: &Path) -> std::borrow::Cow<'_, Path> {
    let s = program.to_string_lossy();
    if s.contains('/') || s.contains('\\') {
        return program.into();
    }
    match s.strip_suffix(".exe") {
        Some("tar") => crate::plat::which(&["bsdtar"]).unwrap_or_else(|| PathBuf::from("tar")).into(),
        Some(bare) => PathBuf::from(bare).into(),
        None => program.into(),
    }
}

#[cfg(windows)]
fn native(program: &Path) -> std::borrow::Cow<'_, Path> {
    program.into()
}

pub fn hidden_cmd(program: &Path) -> Command {
    let program = native(program);
    let program = program.as_ref();
    let mut c = Command::new(gated(program));
    c.creation_flags(CREATE_NO_WINDOW);
    #[cfg(not(windows))]
    crate::plat::clean_env(&mut c);
    c
}

/// For what nobody waits for: pictures and sound shapes of a long project, made while it is edited.
pub fn hidden_cmd_low(program: &Path) -> Command {
    const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;
    let mut c = hidden_cmd(program);
    c.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);
    c
}

static EXPORT_PRIORITY: AtomicU32 = AtomicU32::new(0);

pub fn set_export_priority(name: &str) {
    EXPORT_PRIORITY.store(match name { "normal" => 1, "high" => 2, _ => 0 }, Ordering::Relaxed);
}

pub fn hidden_cmd_export(program: &Path) -> Command {
    let program = native(program);
    let mut c = Command::new(gated(program.as_ref()));
    c.creation_flags(CREATE_NO_WINDOW | export_class());
    #[cfg(not(windows))]
    crate::plat::clean_env(&mut c);
    c
}

pub fn export_class() -> u32 {
    const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;
    match EXPORT_PRIORITY.load(Ordering::Relaxed) {
        1 => 0,
        2 => ABOVE_NORMAL_PRIORITY_CLASS,
        _ => BELOW_NORMAL_PRIORITY_CLASS,
    }
}

/// libx264's thread count while a game runs: the cores shared with the game, never under 4 (the
/// editor's share for each of its decoders). With no game the encoder keeps its own count.
pub fn x264_threads(beside_game: bool) -> Vec<String> {
    if !beside_game {
        return Vec::new();
    }
    let cpus = std::thread::available_parallelism().map_or(4, |n| n.get());
    vec!["-threads".into(), (cpus / 2).max(4).to_string()]
}

pub fn hidden_cmd_prio(program: &Path) -> Command {
    let program = native(program);
    let mut c = Command::new(gated(program.as_ref()));
    c.creation_flags(CREATE_NO_WINDOW | ABOVE_NORMAL_PRIORITY_CLASS);
    #[cfg(not(windows))]
    crate::plat::clean_env(&mut c);
    c
}

/// Locate a tool: explicit path, next to our exe, `%LOCALAPPDATA%\Glint\bin`, then PATH. Scoop shims are
/// resolved to the real exe so kill() and CPU stats hit the right process.
pub fn find_exe(custom: &str, name: &str) -> Option<PathBuf> {
    const KEEP: std::time::Duration = std::time::Duration::from_secs(5);
    {
        let mut g = FOUND.lock().unwrap_or_else(|e| e.into_inner());
        g.retain(|(_, _, _, at)| at.elapsed() < KEEP);
        if let Some((_, _, p, _)) = g.iter().find(|(c, n, _, _)| c == custom && n == name) {
            if p.is_file() {
                return Some(p.clone());
            }
        }
    }
    let found = find_exe_now(custom, name);
    let mut g = FOUND.lock().unwrap_or_else(|e| e.into_inner());
    g.retain(|(c, n, _, _)| !(c == custom && n == name));
    if let Some(p) = &found {
        g.push((custom.to_string(), name.to_string(), p.clone(), Instant::now()));
    }
    found
}

static FOUND: std::sync::Mutex<Vec<(String, String, PathBuf, Instant)>> = std::sync::Mutex::new(Vec::new());

pub fn forget_exes() {
    FOUND.lock().unwrap_or_else(|e| e.into_inner()).clear();
}

fn find_exe_now(custom: &str, name: &str) -> Option<PathBuf> {
    let exe_dir = std::env::current_exe().ok().and_then(|e| e.parent().map(Path::to_path_buf));
    let path_dirs: Vec<PathBuf> = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    find_exe_in(custom, name, exe_dir.as_deref(), &crate::deps::local_bin_dir(), &path_dirs)
}

pub fn exe_key(exe: &Path) -> String {
    let meta = fs::metadata(exe).ok();
    let time = meta.as_ref().and_then(|m| m.modified().ok()).and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_secs());
    format!("{}|{}|{}", exe.display(), time, meta.map_or(0, |m| m.len()))
}

pub fn find_exe_in(custom: &str, name: &str, exe_dir: Option<&Path>, local_bin: &Path, path_dirs: &[PathBuf]) -> Option<PathBuf> {
    let file = format!("{name}{}", std::env::consts::EXE_SUFFIX);
    if !custom.trim().is_empty() {
        let p = PathBuf::from(custom.trim());
        if p.is_file() {
            return Some(resolve_shim(p));
        }
    }
    let beside = exe_dir.and_then(|d| [d.join(&file), d.join("bin").join(&file)].into_iter().find(|c| c.is_file()));
    let local = Some(local_bin.join(&file)).filter(|c| c.is_file());
    let mtime = |p: &Path| fs::metadata(p).and_then(|m| m.modified()).ok();
    let first = match (beside, local) {
        (Some(b), Some(l)) => Some(if crate::store::ON || mtime(&b) > mtime(&l) { b } else { l }),
        (b, l) => b.or(l),
    };
    first.or_else(|| path_dirs.iter().map(|d| d.join(&file)).find(|c| c.is_file())).map(resolve_shim)
}

fn resolve_shim(p: PathBuf) -> PathBuf {
    if let Ok(txt) = fs::read_to_string(p.with_extension("shim")) {
        for line in txt.lines() {
            if let Some(rest) = line.trim().strip_prefix("path") {
                let v = rest.trim_start().trim_start_matches('=').trim().trim_matches('"');
                let target = PathBuf::from(v);
                if target.is_file() {
                    return target;
                }
            }
        }
    }
    p
}

pub fn sanitize_filename(s: &str) -> String {
    let cleaned = crate::naming::clean(s, 60);
    if cleaned.is_empty() { "Clip".into() } else { cleaned }
}

pub fn game_folder(game: &str) -> String {
    if game.trim().trim_matches('.').trim().is_empty() { "Other".into() } else { sanitize_filename(game) }
}

/// The Explorer argument that opens a file's folder with the file selected.
///
/// Explorer does not follow the usual quoting rules: only the path may be in
/// quotes, never the whole `/select,…` argument. Quoted as a whole (which is
/// what happens to any argument with a space in it) Explorer cannot read it
/// and opens Documents instead. Explorer also wants backslashes.
pub fn select_arg(path: &Path) -> String {
    format!("/select,\"{}\"", path.to_string_lossy().replace('/', "\\"))
}

#[cfg(windows)]
pub fn reveal(path: &Path) -> Result<(), String> {
    let mut cmd = Command::new(gated(Path::new("explorer.exe")));
    if path.exists() {
        cmd.raw_arg(select_arg(path));
    } else {
        let mut dir = path.parent().map(Path::to_path_buf).unwrap_or_default();
        while !dir.as_os_str().is_empty() && !dir.is_dir() {
            if !dir.pop() {
                break;
            }
        }
        if !dir.is_dir() {
            return Err("The clip's folder no longer exists".into());
        }
        cmd.raw_arg(format!("\"{}\"", dir.to_string_lossy().replace('/', "\\")));
    }
    cmd.spawn().map(|_| ()).map_err(|e| e.to_string())
}

/// Open the folder that holds `path` in the file manager, with the file selected where the file
/// manager can do that (the FileManager1 D-Bus call: Dolphin, Nautilus, Nemo, Thunar). Otherwise,
/// or if the file is gone, the nearest folder that still exists is opened.
#[cfg(not(windows))]
pub fn reveal(path: &Path) -> Result<(), String> {
    if path.exists() {
        if let Some(dbus) = crate::plat::which(&["dbus-send"]) {
            let mut c = Command::new(dbus);
            c.args(["--session", "--print-reply", "--dest=org.freedesktop.FileManager1", "--type=method_call", "/org/freedesktop/FileManager1", "org.freedesktop.FileManager1.ShowItems"])
                .arg(format!("array:string:file://{}", crate::plat::uri_path(path)))
                .arg("string:")
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null());
            crate::plat::clean_env(&mut c);
            if c.status().is_ok_and(|s| s.success()) {
                return Ok(());
            }
        }
    }
    let mut dir = if path.is_dir() { path.to_path_buf() } else { path.parent().map(Path::to_path_buf).unwrap_or_default() };
    while !dir.as_os_str().is_empty() && !dir.is_dir() {
        if !dir.pop() {
            break;
        }
    }
    if !dir.is_dir() {
        return Err("The clip's folder no longer exists".into());
    }
    crate::plat::open(&dir)
}

/// `Command::output` for a run that can take long: it ends with Glint.
pub fn output_tracked(cmd: &mut std::process::Command) -> std::io::Result<std::process::Output> {
    let child = cmd.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped()).spawn()?;
    track_child(&child);
    child.wait_with_output()
}

pub fn copy_checked(from: &Path, to: &Path) -> std::io::Result<u64> {
    // Without this a power cut can ruin the original too, while the copy is not checked yet.
    flush_file(from)?;
    let n = std::fs::copy(from, to)?;
    let want = std::fs::metadata(from)?.len();
    let got = std::fs::metadata(to)?.len();
    if n != want || got != want {
        return Err(std::io::Error::other(format!("the copy is {got} bytes, the original {want}")));
    }
    flush_file(to)?;
    Ok(n)
}

/// Waits until the file is on the disk itself, where a power cut cannot take it back.
pub fn flush_file(path: &Path) -> std::io::Result<()> {
    let marked = std::fs::metadata(path)?.permissions();
    if !marked.readonly() {
        return flush_writable(path);
    }
    // Windows flushes only through a handle that may write, which a read-only file does not give.
    let mut open = marked.clone();
    #[allow(clippy::permissions_set_readonly_false)]
    open.set_readonly(false);
    let done = std::fs::set_permissions(path, open).and_then(|_| flush_writable(path));
    let _ = std::fs::set_permissions(path, marked);
    match done {
        Err(e) if cfg!(windows) && e.raw_os_error() == Some(WRITE_PROTECTED) => Ok(()),
        done => done,
    }
}

/// ERROR_WRITE_PROTECT: nothing on such a disk waits to be written.
const WRITE_PROTECTED: i32 = 19;

fn flush_writable(path: &Path) -> std::io::Result<()> {
    let mut tries = 0;
    loop {
        match std::fs::OpenOptions::new().write(true).open(path).and_then(|f| f.sync_all()) {
            // ERROR_SHARING_VIOLATION: a scanner holds a new file for a moment.
            Err(e) if cfg!(windows) && e.raw_os_error() == Some(32) && tries < 10 => std::thread::sleep(std::time::Duration::from_millis(200)),
            // ERROR_INVALID_FUNCTION, ERROR_NOT_SUPPORTED: some network and cloud drives have no flush.
            Err(e) if cfg!(windows) && matches!(e.raw_os_error(), Some(1 | 50 | WRITE_PROTECTED)) => return Ok(()),
            done => return done,
        }
        tries += 1;
    }
}

/// Removes the empty file that kept a name free for a move that failed.
fn give_back(name: &Path) {
    if std::fs::metadata(name).is_ok_and(|m| m.is_file() && m.len() == 0) {
        let _ = std::fs::remove_file(name);
    }
}

/// Renames a file to a name that is still free. `fs::rename` alone would take the place of a file that is there.
pub fn rename_new(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::OpenOptions::new().write(true).create_new(true).open(to)?;
    std::fs::rename(from, to).inspect_err(|_| give_back(to))
}

/// The name that a file Glint is still writing has until it is whole: `<name>.glint-<id>.part`.
pub fn part_beside(whole: &Path) -> PathBuf {
    beside(whole, &format!(".glint-{}.part", new_id()))
}

/// The file that a name from `part_beside` was for.
pub fn part_of(path: &Path) -> Option<PathBuf> {
    let name = path.file_name()?.to_str()?.strip_suffix(".part")?;
    let (whole, _) = name.rsplit_once(".glint-")?;
    Some(path.with_file_name(whole))
}

/// `rename_new` that can also go to another drive. There it is a copy under another name, which
/// takes the free name when it is whole and on the disk. Only then the original goes.
pub fn move_new(from: &Path, to: &Path) -> std::io::Result<()> {
    if rename_new(from, to).is_ok() {
        return Ok(());
    }
    std::fs::OpenOptions::new().write(true).create_new(true).open(to)?;
    copy_whole(from, to).and_then(|_| std::fs::remove_file(from)).inspect_err(|_| {
        if from.is_file() {
            let _ = std::fs::remove_file(to);
        }
        give_back(to);
    })
}

/// Copies a file so that `to` is never half of it, not even after a power cut.
fn copy_whole(from: &Path, to: &Path) -> std::io::Result<()> {
    let part = part_beside(to);
    // Flushed again under its name: the original is on another disk, which can be quicker to forget it.
    copy_checked(from, &part).and_then(|_| std::fs::rename(&part, to)).and_then(|_| flush_file(to)).inspect_err(|_| {
        let _ = std::fs::remove_file(&part);
    })
}

/// Deletes a file that another program, like a virus scanner, can hold for a moment.
fn remove_held(path: &Path) {
    for _ in 0..10 {
        match std::fs::remove_file(path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => std::thread::sleep(std::time::Duration::from_millis(200)),
            _ => return,
        }
    }
}

/// Puts a finished file at `to`, a name from `clip::reserve_path`. To another drive it is a copy,
/// checked before the original goes.
pub fn move_file(from: &Path, to: &Path) -> std::io::Result<()> {
    if std::fs::rename(from, to).is_ok() {
        return Ok(());
    }
    copy_whole(from, to).inspect_err(|_| give_back(to))?;
    remove_held(from);
    Ok(())
}

pub fn sv(a: &[&str]) -> Vec<String> {
    a.iter().map(|s| s.to_string()).collect()
}

pub fn unique_path(dir: &Path, base: &str, ext: &str) -> PathBuf {
    unique_path_but(dir, base, ext, |_| false)
}

pub fn unique_path_but(dir: &Path, base: &str, ext: &str, taken: impl Fn(&Path) -> bool) -> PathBuf {
    let mut p = dir.join(format!("{base}.{ext}"));
    let mut n = 2;
    while p.exists() || taken(&p) {
        p = dir.join(format!("{base} ({n}).{ext}"));
        n += 1;
    }
    p
}

/// The first `max` bytes of `s` at most, cut between two characters (`&s[..max]` panics when byte
/// `max` is inside one, as in a line with an accented letter or other script there).
#[cfg(not(windows))]
pub fn head(s: &str, max: usize) -> &str {
    if s.len() <= max {
        return s;
    }
    let mut end = max;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

pub fn last_lines(bytes: &[u8], n: usize) -> String {
    let s = String::from_utf8_lossy(bytes);
    let lines: Vec<&str> = s.lines().filter(|l| !l.trim().is_empty()).collect();
    lines[lines.len().saturating_sub(n)..].join(" | ")
}

#[cfg(windows)]
/// A job object that ends every process in it when its last handle closes: when Glint exits, crashes or is
/// killed, Windows ends the export / join / render ffmpegs it started. Made once; never shared with another
/// process.
fn kill_on_close_job() -> Option<isize> {
    use windows::Win32::System::JobObjects::{CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE};
    static JOB: OnceLock<Option<isize>> = OnceLock::new();
    *JOB.get_or_init(|| unsafe {
        let job = CreateJobObjectW(None, None).ok()?;
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(job, JobObjectExtendedLimitInformation, &info as *const _ as *const std::ffi::c_void, std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32).ok()?;
        // The handle stays open for the life of the process (closing it would end the children).
        Some(job.0 as isize)
    })
}

#[cfg(windows)]
pub fn track_child(child: &std::process::Child) {
    use std::os::windows::io::AsRawHandle;
    track_process(child.as_raw_handle(), child.id());
}

#[cfg(windows)]
pub fn track_process(handle: *mut std::ffi::c_void, pid: u32) {
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::System::JobObjects::AssignProcessToJobObject;
    if let Some(job) = kill_on_close_job() {
        let ok = unsafe { AssignProcessToJobObject(HANDLE(job as *mut std::ffi::c_void), HANDLE(handle)) };
        if let Err(e) = ok {
            log(&format!("child {pid}: not tied to Glint's life ({e})"));
        }
    }
}

#[cfg(windows)]
pub fn child_is_tracked(child: &std::process::Child) -> bool {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::Foundation::{BOOL, HANDLE};
    use windows::Win32::System::JobObjects::IsProcessInJob;
    let Some(job) = kill_on_close_job() else { return false };
    let mut inside = BOOL(0);
    unsafe { IsProcessInJob(HANDLE(child.as_raw_handle()), HANDLE(job as *mut std::ffi::c_void), &mut inside) }.is_ok() && inside.as_bool()
}
#[cfg(not(windows))]
static CHILDREN: std::sync::Mutex<Vec<u32>> = std::sync::Mutex::new(Vec::new());

#[cfg(not(windows))]
pub fn track_child(child: &std::process::Child) {
    let mut g = CHILDREN.lock().unwrap_or_else(|e| e.into_inner());
    g.retain(|p| crate::win::process_alive(*p));
    g.push(child.id());
}

#[cfg(not(windows))]
pub fn end_children() {
    crate::lincap::end_all_gsr();
    let me = std::process::id();
    let pids: Vec<u32> = std::mem::take(&mut *CHILDREN.lock().unwrap_or_else(|e| e.into_inner()));
    let table = crate::win::process_table();
    for pid in pids {
        if table.iter().any(|(p, parent)| *p == pid && *parent == me) {
            unsafe { libc::kill(pid as i32, libc::SIGKILL) };
        }
    }
}

/// The CPU seconds a child has used. Linux reports this only for all waited-for children together,
/// so a single child's share is not known here.
#[cfg(not(windows))]
pub fn child_cpu_secs(_child: &std::process::Child) -> Option<f64> {
    None
}

#[cfg(not(windows))]
pub fn child_is_tracked(child: &std::process::Child) -> bool {
    CHILDREN.lock().unwrap_or_else(|e| e.into_inner()).contains(&child.id())
}
