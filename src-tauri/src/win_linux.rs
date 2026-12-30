//! Monitors and windows: the X server (a real one, or XWayland on a Wayland desktop) through
//! RandR and the window manager's EWMH properties. On Wayland this sees the monitors and every
//! X11 program (games under Proton and most native games are X11 programs); a program that
//! draws straight to Wayland is not listed, because Wayland gives no program the window list.
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use x11rb::connection::Connection;
use x11rb::protocol::randr::ConnectionExt as _;
use x11rb::protocol::xproto::{Atom, AtomEnum, ConnectionExt as _, Window};
use x11rb::rust_connection::RustConnection;

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Monitor {
    pub index: u32,
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub hz: u32,
    pub primary: bool,
    pub x: i32,
    pub y: i32,
    pub native_width: u32,
    pub native_height: u32,
    pub id: String,
    pub adapter: String,
}

/// The display's real shape, from the modes it offers: the largest one. Many 16:9 screens also list
/// a slightly wider 17:9 mode of the same height; the 16:9 one is the panel then.
pub fn native_mode(modes: &[(u32, u32)]) -> (u32, u32) {
    let Some(&(w, h)) = modes.iter().max_by_key(|(w, h)| *w as u64 * *h as u64) else { return (1920, 1080) };
    let ratio = w as f64 / h.max(1) as f64;
    if ratio > 1.8 && ratio < 1.95 {
        if let Some(&m) = modes.iter().find(|(mw, mh)| *mh == h && (*mw as f64 / *mh as f64 - 16.0 / 9.0).abs() < 0.01) {
            return m;
        }
    }
    (w, h)
}

static X: Mutex<Option<(RustConnection, usize)>> = Mutex::new(None);

pub fn with_x<T>(f: impl FnOnce(&RustConnection, Window) -> Option<T>) -> Option<T> {
    if !crate::plat::x11() {
        return None;
    }
    let mut g = X.lock().unwrap_or_else(|e| e.into_inner());
    if g.is_none() {
        *g = x11rb::connect(None).ok();
    }
    let (conn, screen) = g.as_ref()?;
    let root = conn.setup().roots.get(*screen)?.root;
    let out = f(conn, root);
    if out.is_none() && conn.get_input_focus().ok().and_then(|c| c.reply().ok()).is_none() {
        *g = None;
    }
    out
}

fn atom(conn: &RustConnection, name: &str) -> Option<Atom> {
    static ATOMS: Mutex<Vec<(String, Atom)>> = Mutex::new(Vec::new());
    if let Some((_, a)) = ATOMS.lock().unwrap_or_else(|e| e.into_inner()).iter().find(|(n, _)| n == name) {
        return Some(*a);
    }
    let a = conn.intern_atom(false, name.as_bytes()).ok()?.reply().ok()?.atom;
    ATOMS.lock().unwrap_or_else(|e| e.into_inner()).push((name.to_string(), a));
    Some(a)
}

fn prop(conn: &RustConnection, w: Window, name: &str, kind: impl Into<Atom>) -> Option<Vec<u8>> {
    let r = conn.get_property(false, w, atom(conn, name)?, kind.into(), 0, 1 << 16).ok()?.reply().ok()?;
    (r.value_len > 0).then_some(r.value)
}

fn prop_u32(conn: &RustConnection, w: Window, name: &str, kind: AtomEnum) -> Vec<u32> {
    prop(conn, w, name, kind).map(|v| v.chunks_exact(4).map(|c| u32::from_ne_bytes([c[0], c[1], c[2], c[3]])).collect()).unwrap_or_default()
}

fn edid_tag(edid: &[u8]) -> String {
    if edid.len() < 12 || edid[..8] != [0, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0] {
        return String::new();
    }
    let m = u16::from_be_bytes([edid[8], edid[9]]);
    let letter = |v: u16| (b'A' + (v as u8 & 0x1f).saturating_sub(1)) as char;
    format!("{}{}{}{:02X}{:02X}", letter(m >> 10), letter(m >> 5), letter(m), edid[11], edid[10])
}

fn x_monitors() -> Option<Vec<Monitor>> {
    with_x(|conn, root| {
        let res = conn.randr_get_screen_resources_current(root).ok()?.reply().ok()?;
        let primary = conn.randr_get_output_primary(root).ok()?.reply().ok()?.output;
        let mut out = Vec::new();
        for &output in &res.outputs {
            let Some(info) = conn.randr_get_output_info(output, res.config_timestamp).ok().and_then(|c| c.reply().ok()) else { continue };
            if info.crtc == 0 {
                continue;
            }
            let Some(crtc) = conn.randr_get_crtc_info(info.crtc, res.config_timestamp).ok().and_then(|c| c.reply().ok()) else { continue };
            if crtc.width == 0 || crtc.height == 0 {
                continue;
            }
            let hz = res.modes.iter().find(|m| m.id == crtc.mode).map_or(60.0, |m| {
                let total = m.htotal as f64 * m.vtotal as f64;
                if total > 0.0 { m.dot_clock as f64 / total } else { 60.0 }
            });
            let modes: Vec<(u32, u32)> = info.modes.iter().filter_map(|id| res.modes.iter().find(|m| m.id == *id)).map(|m| (m.width as u32, m.height as u32)).chain([(crtc.width as u32, crtc.height as u32)]).collect();
            let (native_width, native_height) = native_mode(&modes);
            let name = String::from_utf8_lossy(&info.name).into_owned();
            let edid = atom(conn, "EDID").and_then(|a| conn.randr_get_output_property(output, a, AtomEnum::ANY, 0, 256, false, false).ok()).and_then(|c| c.reply().ok()).map(|r| edid_tag(&r.data)).unwrap_or_default();
            out.push(Monitor {
                index: 0,
                id: if edid.is_empty() { name.clone() } else { format!("{name}:{edid}") },
                name,
                width: crtc.width as u32,
                height: crtc.height as u32,
                hz: (hz.round() as u32).max(1),
                primary: output == primary,
                x: crtc.x as i32,
                y: crtc.y as i32,
                native_width,
                native_height,
                adapter: hardware().gpu.map(|g| g.name).unwrap_or_default(),
            });
        }
        Some(out)
    })
}

fn drm_monitors() -> Vec<Monitor> {
    let mut out = Vec::new();
    let mut dirs: Vec<PathBuf> = std::fs::read_dir("/sys/class/drm").into_iter().flatten().flatten().map(|e| e.path()).collect();
    dirs.sort();
    for d in dirs {
        if std::fs::read_to_string(d.join("status")).map_or(true, |s| s.trim() != "connected") {
            continue;
        }
        let modes: Vec<(u32, u32)> = std::fs::read_to_string(d.join("modes"))
            .unwrap_or_default()
            .lines()
            .filter_map(|l| l.trim_end_matches('i').split_once('x'))
            .filter_map(|(w, h)| Some((w.parse().ok()?, h.parse().ok()?)))
            .collect();
        let Some(&(width, height)) = modes.first() else { continue };
        let file = d.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let name = file.split_once('-').map_or(file.clone(), |(_, n)| n.to_string());
        let (native_width, native_height) = native_mode(&modes);
        let edid = std::fs::read(d.join("edid")).map(|e| edid_tag(&e)).unwrap_or_default();
        out.push(Monitor { index: 0, id: if edid.is_empty() { name.clone() } else { format!("{name}:{edid}") }, name, width, height, hz: 60, primary: out.is_empty(), x: 0, y: 0, native_width, native_height, adapter: String::new() });
    }
    out
}

pub fn cursor_pos() -> Option<(i32, i32)> {
    None
}

pub fn monitors() -> Vec<Monitor> {
    static LAST: Mutex<Option<(std::time::Instant, Vec<Monitor>)>> = Mutex::new(None);
    {
        let g = LAST.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((at, mons)) = g.as_ref() {
            if at.elapsed() < std::time::Duration::from_millis(500) {
                return mons.clone();
            }
        }
    }
    let mut out = x_monitors().filter(|m| !m.is_empty()).unwrap_or_else(drm_monitors);
    if !out.iter().any(|m| m.primary) {
        if let Some(m) = out.iter_mut().min_by_key(|m| (m.x, m.y)) {
            m.primary = true;
        }
    }
    out.sort_by_key(|m| (!m.primary, m.x, m.y));
    for (n, m) in out.iter_mut().enumerate() {
        m.index = n as u32;
    }
    if out.is_empty() {
        out.push(Monitor { index: 0, name: "DISPLAY1".into(), width: 1920, height: 1080, hz: 60, primary: true, x: 0, y: 0, native_width: 1920, native_height: 1080, id: "DISPLAY1".into(), adapter: String::new() });
    }
    *LAST.lock().unwrap_or_else(|e| e.into_inner()) = Some((std::time::Instant::now(), out.clone()));
    out
}

static RECENT: std::sync::Mutex<Option<(std::time::Instant, Vec<Monitor>)>> = std::sync::Mutex::new(None);

pub fn monitors_remember(mons: &[Monitor]) {
    *RECENT.lock().unwrap_or_else(|e| e.into_inner()) = Some((std::time::Instant::now(), mons.to_vec()));
}

pub fn monitors_recent() -> Vec<Monitor> {
    if let Some((at, m)) = RECENT.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
        if at.elapsed() < std::time::Duration::from_secs(1) {
            return m.clone();
        }
    }
    let m = monitors();
    monitors_remember(&m);
    m
}

pub fn monitor_ids() -> Vec<String> {
    monitors().into_iter().map(|m| m.id).collect()
}

pub fn describe_monitors(mons: &[Monitor]) -> Vec<String> {
    mons.iter()
        .map(|m| format!("Monitor {} in Settings (capture {}): {}{} {}x{} @ {} Hz at ({}, {}) on \"{}\", id {}", m.index + 1, m.index, m.name, if m.primary { " (main)" } else { "" }, m.width, m.height, m.hz, m.x, m.y, m.adapter, m.id))
        .collect()
}

#[derive(Debug, Clone, PartialEq)]
pub struct MonitorSource {
    pub name: String,
    pub hmonitor: u64,
    pub dxgi_output: Option<u32>,
    pub dxgi_adapter: Option<u32>,
    pub turned: u32,
}

pub fn monitor_handles() -> Vec<(u64, String)> {
    monitors().into_iter().map(|m| (m.index as u64 + 1, m.name)).collect()
}

pub fn dxgi_outputs() -> Vec<(u32, u32, String)> {
    Vec::new()
}

pub fn card_makers() -> Vec<u32> {
    Vec::new()
}

pub fn monitor_text(mons: &[Monitor], index: u32) -> String {
    match mons.get(index as usize) {
        Some(m) => format!("Monitor {} ({}, {}x{})", index + 1, m.name, m.width, m.height),
        None => format!("Monitor {} (not connected)", index + 1),
    }
}

pub fn source_among(name: &str, handles: &[(u64, String)], outputs: &[(u32, u32, String)]) -> MonitorSource {
    let same = |n: &str| n.eq_ignore_ascii_case(name);
    let out = outputs.iter().find(|(_, _, n)| same(n));
    MonitorSource { name: name.to_string(), hmonitor: handles.iter().find(|(_, n)| same(n)).map_or(0, |(h, _)| *h), dxgi_output: out.map(|(_, o, _)| *o), dxgi_adapter: out.map(|(a, _, _)| *a), turned: 0 }
}

pub fn monitor_source(_index: u32) -> Option<MonitorSource> {
    None
}

fn clk_tck() -> f64 {
    (unsafe { libc::sysconf(libc::_SC_CLK_TCK) }).max(1) as f64
}

fn page_size() -> u64 {
    (unsafe { libc::sysconf(libc::_SC_PAGESIZE) }).max(1) as u64
}

/// A small /proc file in one read. The kernel writes such a file whole into the first read that has
/// room for it; `read_to_string` asks five or six times for the same 300 bytes (it starts with a small
/// buffer and reads until an empty answer), and the status line's memory figure reads one file per
/// process every second (0.1.78: about 3,000 reads a second on a desktop with 500 processes).
fn read_small(path: &str) -> Option<String> {
    use std::io::Read;
    let mut f = std::fs::File::open(path).ok()?;
    let mut buf = [0u8; 4096];
    let mut n = 0;
    loop {
        match f.read(&mut buf[n..]) {
            Ok(0) => break,
            Ok(k) => {
                n += k;
                // Less than was asked for: that was all of it. A full buffer is a longer file: the rest is read the slow way.
                if n < buf.len() {
                    break;
                }
                return std::fs::read_to_string(path).ok();
            }
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => return None,
        }
    }
    Some(String::from_utf8_lossy(&buf[..n]).into_owned())
}

/// The fields of /proc/<pid>/stat after the name (which may hold spaces and brackets).
fn stat_fields(pid: u32) -> Option<Vec<String>> {
    let s = read_small(&format!("/proc/{pid}/stat"))?;
    let rest = &s[s.rfind(')')? + 1..];
    Some(rest.split_whitespace().map(str::to_string).collect())
}

pub fn proc_stats(pid: u32) -> Option<(f64, u64)> {
    let pid = if pid == 0 { std::process::id() } else { pid };
    let f = stat_fields(pid)?;
    // After the name: state(0) ppid(1) ... utime(11) stime(12) ... rss(21), counted from 0.
    let cpu = (f.get(11)?.parse::<f64>().ok()? + f.get(12)?.parse::<f64>().ok()?) / clk_tck();
    let rss = f.get(21)?.parse::<u64>().ok()? * page_size();
    Some((cpu, rss))
}

pub fn process_table() -> Vec<(u32, u32)> {
    let mut out = Vec::new();
    for e in std::fs::read_dir("/proc").into_iter().flatten().flatten() {
        let Some(pid) = e.file_name().to_str().and_then(|n| n.parse::<u32>().ok()) else { continue };
        if let Some(parent) = stat_fields(pid).and_then(|f| f.get(1)?.parse::<u32>().ok()) {
            out.push((pid, parent));
        }
    }
    out
}

pub fn descendants(root: u32) -> Vec<u32> {
    let pairs = process_table();
    let mut out: Vec<u32> = Vec::new();
    let mut todo = vec![root];
    while let Some(parent) = todo.pop() {
        for &(pid, ppid) in &pairs {
            if ppid == parent && pid != root && pid != 0 && !out.contains(&pid) {
                out.push(pid);
                todo.push(pid);
            }
        }
    }
    out
}

/// The processes started by `pid` itself, from the kernel's own list (/proc/<pid>/task/<thread>/children,
/// there since Linux 3.5 where the kernel is built with it: Fedora, Bazzite, Ubuntu, Arch and Debian are).
/// None where the kernel has no such file.
fn children_of(pid: u32) -> Option<Vec<u32>> {
    static HAS: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    if !*HAS.get_or_init(|| Path::new("/proc/self/task").read_dir().ok().and_then(|mut d| d.next()).and_then(|e| e.ok()).is_some_and(|e| e.path().join("children").is_file())) {
        return None;
    }
    let mut out = Vec::new();
    for task in std::fs::read_dir(format!("/proc/{pid}/task")).into_iter().flatten().flatten() {
        // A thread that ended meanwhile has no file any more: it has no children either.
        // A list, not one record: read to its end (one empty read for a thread that started nothing).
        use std::io::Read;
        let Ok(mut f) = std::fs::File::open(task.path().join("children")) else { continue };
        let mut s = String::new();
        if f.read_to_string(&mut s).is_ok() {
            out.extend(s.split_whitespace().filter_map(|c| c.parse::<u32>().ok()));
        }
    }
    Some(out)
}

/// `descendants` for a look that is repeated every second (the status line's memory figure): only the
/// tree itself is read, a hundred small files, where `descendants` reads one file of every process on the
/// PC. The kernel's list can miss a process for a moment while another one of the same parent ends, so
/// what has to find every process (ending a recorder's whole tree) keeps using `descendants`.
pub fn descendants_quick(root: u32) -> Vec<u32> {
    let mut out: Vec<u32> = Vec::new();
    let mut todo = vec![root];
    while let Some(parent) = todo.pop() {
        let Some(kids) = children_of(parent) else { return descendants(root) };
        for pid in kids {
            if pid != root && pid != 0 && !out.contains(&pid) {
                out.push(pid);
                todo.push(pid);
            }
        }
    }
    out
}

fn file_name_of(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().unwrap_or(path)
}

pub fn root_pids(name: &str) -> Vec<u32> {
    let same: Vec<(u32, u32)> = std::fs::read_dir("/proc")
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| e.file_name().to_str().and_then(|n| n.parse::<u32>().ok()))
        .filter(|pid| exe_of(*pid).is_some_and(|p| file_name_of(&p).eq_ignore_ascii_case(name)))
        .filter_map(|pid| Some((pid, stat_fields(pid)?.get(1)?.parse::<u32>().ok()?)))
        .collect();
    same.iter().filter(|(_, parent)| !same.iter().any(|(pid, _)| pid == parent)).map(|(pid, _)| *pid).collect()
}

pub fn process_paths() -> Vec<String> {
    let me = std::process::id();
    process_table().into_iter().filter(|(pid, _)| *pid != me).filter_map(|(pid, _)| exe_of(pid)).collect()
}

/// A Windows path a Wine program was started with, as the Linux file it is: "Z:\home\u\g.exe" is
/// /home/u/g.exe, and another drive letter is looked up in the Wine prefix of process `pid`.
fn wine_path(pid: u32, win: &str) -> Option<String> {
    let b = win.as_bytes();
    if b.len() < 3 || !b[0].is_ascii_alphabetic() || b[1] != b':' || (b[2] != b'\\' && b[2] != b'/') {
        return None;
    }
    let rest = win[3..].replace('\\', "/");
    if b[0].eq_ignore_ascii_case(&b'z') {
        return Some(format!("/{rest}"));
    }
    let env = std::fs::read(format!("/proc/{pid}/environ")).ok()?;
    let var = |name: &str| env.split(|c| *c == 0).find_map(|kv| std::str::from_utf8(kv).ok()?.strip_prefix(name)?.strip_prefix('=').map(str::to_string));
    let prefix = var("WINEPREFIX").or_else(|| var("STEAM_COMPAT_DATA_PATH").map(|p| format!("{p}/pfx")))?;
    let drive = (b[0] as char).to_ascii_lowercase();
    let linked = Path::new(&prefix).join("dosdevices").join(format!("{drive}:"));
    let base = std::fs::canonicalize(&linked).unwrap_or_else(|_| Path::new(&prefix).join(format!("drive_{drive}")));
    Some(base.join(rest).to_string_lossy().into_owned())
}

/// The full path of process `pid`'s program. For a Windows program run by Wine or Proton this is
/// the .exe it runs (what tells games apart), not Wine's own loader.
pub fn exe_of(pid: u32) -> Option<String> {
    let exe = std::fs::read_link(format!("/proc/{pid}/exe")).ok()?.to_string_lossy().trim_end_matches(" (deleted)").to_string();
    let base = file_name_of(&exe);
    if base.starts_with("wine") || base == "proton" {
        if let Ok(cmd) = std::fs::read(format!("/proc/{pid}/cmdline")) {
            for arg in cmd.split(|c| *c == 0).filter_map(|a| std::str::from_utf8(a).ok()) {
                if arg.to_ascii_lowercase().ends_with(".exe") {
                    return Some(wine_path(pid, arg).unwrap_or_else(|| arg.to_string()));
                }
            }
        }
    }
    Some(exe)
}

pub fn exe_product(_path: &str) -> Option<String> {
    None
}

pub fn process_alive(pid: u32) -> bool {
    pid != 0 && Path::new(&format!("/proc/{pid}")).exists() && stat_fields(pid).is_some_and(|f| f.first().is_some_and(|s| s != "Z"))
}

/// When a process started (clock ticks after the boot), 0 when it is gone.
pub fn process_started(pid: u32) -> u64 {
    stat_fields(pid).and_then(|f| f.get(19)?.parse().ok()).unwrap_or(0)
}

pub fn wait_for_exit(pid: u32, max_ms: u32) -> bool {
    let until = std::time::Instant::now() + std::time::Duration::from_millis(max_ms as u64);
    while process_alive(pid) {
        if std::time::Instant::now() >= until {
            return false;
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    true
}

#[derive(Clone, Copy, Default, Debug)]
pub struct TreeMem {
    pub own: u64,
    pub window: u64,
    pub tools: u64,
    pub private: bool,
    pub tools_cpu: Option<f64>,
}

impl TreeMem {
    pub fn total(&self) -> u64 {
        self.own + self.window + self.tools
    }
}

/// A process's own memory in bytes (RssAnon + RssShmem of /proc/<pid>/status).
fn private_bytes(pid: u32) -> Option<u64> {
    let s = read_small(&format!("/proc/{pid}/status"))?;
    let kb = |key: &str| s.lines().find_map(|l| l.strip_prefix(key)).and_then(|v| v.trim().trim_end_matches("kB").trim().parse::<u64>().ok());
    Some((kb("RssAnon:")? + kb("RssShmem:").unwrap_or(0)) * 1024)
}

pub fn tree_memory() -> TreeMem {
    use std::time::{Duration, Instant};
    static LAST: Mutex<Option<(Instant, TreeMem)>> = Mutex::new(None);
    let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((at, mem)) = last.as_ref() {
        if at.elapsed() < Duration::from_millis(900) {
            return *mem;
        }
    }
    let mem = tree_memory_now();
    *last = Some((Instant::now(), mem));
    mem
}

fn tree_memory_now() -> TreeMem {
    let me = std::process::id();
    let Some(own) = private_bytes(me) else {
        let own = proc_stats(0).map_or(0, |(_, rss)| rss);
        let kids: u64 = descendants_quick(me).iter().filter_map(|&pid| proc_stats(pid)).map(|(_, rss)| rss).sum();
        return TreeMem { own, window: 0, tools: kids, private: false, tools_cpu: None };
    };
    let mut mem = TreeMem { own, private: true, ..Default::default() };
    for pid in descendants_quick(me) {
        let bytes = private_bytes(pid).unwrap_or(0);
        let name = read_small(&format!("/proc/{pid}/comm")).unwrap_or_default();
        if name.starts_with("WebKit") {
            mem.window += bytes;
        } else {
            mem.tools += bytes;
        }
    }
    mem
}

pub fn memory_test(report_path: &str) {
    let mut lines: Vec<String> = Vec::new();
    let check = |lines: &mut Vec<String>, name: &str, ok: bool| lines.push(format!("{} {name}", if ok { "PASS" } else { "FAIL" }));
    let Ok(mut child) = crate::util::hidden_cmd(Path::new("sleep")).arg("6").spawn() else {
        let _ = std::fs::write(report_path, "FAIL could not start sleep\n");
        return;
    };
    std::thread::sleep(std::time::Duration::from_millis(300));
    check(&mut lines, "the child process is a descendant", descendants(std::process::id()).contains(&child.id()));
    check(&mut lines, "the process table has this process and the child with this process as its parent", process_table().iter().any(|(p, parent)| *p == child.id() && *parent == std::process::id()));
    let mut quick = descendants_quick(std::process::id());
    let mut full = descendants(std::process::id());
    quick.sort_unstable();
    full.sort_unstable();
    check(&mut lines, &format!("the quick look at the tree finds the same processes as the full one ({quick:?})"), quick == full && quick.contains(&child.id()));
    check(&mut lines, "a small /proc file is read whole in one go", read_small("/proc/self/stat").is_some_and(|s| s.ends_with('\n') && s.contains(')')) && read_small("/proc/self/status").is_some_and(|s| s.contains("RssAnon:")));
    let before = tree_memory_now();
    let mut block = vec![0u8; 64 << 20];
    for i in (0..block.len()).step_by(4096) {
        block[i] = 1;
    }
    let after = tree_memory_now();
    let grew = after.own.saturating_sub(before.own);
    check(&mut lines, "64 MB of new memory shows as 64 MB more of Glint's own", before.private && after.private && grew > (56 << 20) && grew < (80 << 20));
    drop(std::hint::black_box(block));
    check(&mut lines, "the child counts as a tool, not as the window", after.window == 0);
    let started = std::time::Instant::now();
    for _ in 0..10 {
        let _ = tree_memory();
    }
    check(&mut lines, "a cached call is cheap (under 5 ms)", started.elapsed().as_micros() / 10 < 5000);
    lines.push(format!("INFO own {:.1} MB, tree total {:.1} MB", after.own as f64 / 1e6, after.total() as f64 / 1e6));
    let _ = child.kill();
    let _ = child.wait();
    let _ = std::fs::write(report_path, lines.join("\n") + "\n");
}

#[derive(Clone, Debug, PartialEq)]
pub struct Foreground {
    pub pid: u32,
    pub exe: String,
    pub title: String,
    /// The window's class (the second part of WM_CLASS). Minecraft's Java window is "Minecraft*" or "GLFW".
    pub class: String,
    pub fullscreen: bool,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct WinInfo {
    pub hwnd: u64,
    pub pid: u32,
    pub exe: String,
    pub title: String,
    pub class: String,
    pub fullscreen: bool,
    pub minimized: bool,
    pub foreground: bool,
    pub width: u32,
    pub height: u32,
    pub monitor: u32,
    pub cloaked: bool,
    pub popup: bool,
    pub caption: bool,
    pub maximized: bool,
    pub excluded: bool,
    pub affinity: u32,
    pub hosted: bool,
}

fn text_prop(conn: &RustConnection, w: Window, name: &str) -> String {
    prop(conn, w, name, AtomEnum::ANY).map(|v| String::from_utf8_lossy(&v).trim_end_matches('\0').to_string()).unwrap_or_default()
}

fn window_info(conn: &RustConnection, root: Window, w: Window, active: Window, mons: &[Monitor], current_desktop: Option<u32>) -> Option<WinInfo> {
    let pid = *prop_u32(conn, w, "_NET_WM_PID", AtomEnum::CARDINAL).first()?;
    if pid == 0 || pid == std::process::id() {
        return None;
    }
    let exe = exe_of(pid)?;
    let geo = conn.get_geometry(w).ok()?.reply().ok()?;
    let at = conn.translate_coordinates(w, root, 0, 0).ok()?.reply().ok()?;
    let (x, y, width, height) = (at.dst_x as i32, at.dst_y as i32, geo.width as u32, geo.height as u32);
    let states = prop_u32(conn, w, "_NET_WM_STATE", AtomEnum::ATOM);
    let has = |name: &str| atom(conn, name).is_some_and(|a| states.contains(&a));
    let minimized = has("_NET_WM_STATE_HIDDEN");
    let monitor = mons
        .iter()
        .max_by_key(|m| {
            let ox = ((x + width as i32).min(m.x + m.width as i32) - x.max(m.x)).max(0) as i64;
            let oy = ((y + height as i32).min(m.y + m.height as i32) - y.max(m.y)).max(0) as i64;
            ox * oy
        })
        .cloned();
    let covers = monitor.as_ref().is_some_and(|m| x <= m.x && y <= m.y && x + width as i32 >= m.x + m.width as i32 && y + height as i32 >= m.y + m.height as i32);
    let class = prop(conn, w, "WM_CLASS", AtomEnum::STRING).map(|v| v.split(|c| *c == 0).filter(|p| !p.is_empty()).last().map(|p| String::from_utf8_lossy(p).into_owned()).unwrap_or_default()).unwrap_or_default();
    let mut title = text_prop(conn, w, "_NET_WM_NAME");
    if title.is_empty() {
        title = text_prop(conn, w, "WM_NAME");
    }
    // The window manager's frame: none (all zero, or the property missing) for a borderless window.
    let framed = prop_u32(conn, w, "_NET_FRAME_EXTENTS", AtomEnum::CARDINAL).iter().any(|v| *v > 0);
    let desktop = prop_u32(conn, w, "_NET_WM_DESKTOP", AtomEnum::CARDINAL).first().copied();
    Some(WinInfo {
        hwnd: w as u64,
        pid,
        exe,
        title,
        class,
        fullscreen: !minimized && (has("_NET_WM_STATE_FULLSCREEN") || covers),
        minimized,
        foreground: w == active,
        width: if minimized { 0 } else { width },
        height: if minimized { 0 } else { height },
        monitor: monitor.map_or(0, |m| m.index),
        cloaked: matches!((desktop, current_desktop), (Some(d), Some(c)) if d != c && d != u32::MAX),
        popup: !framed,
        caption: framed,
        maximized: has("_NET_WM_STATE_MAXIMIZED_VERT") && has("_NET_WM_STATE_MAXIMIZED_HORZ"),
        excluded: false,
        affinity: 0,
        hosted: false,
    })
}

pub fn windows() -> Vec<WinInfo> {
    let mons = monitors();
    with_x(|conn, root| {
        let active = prop_u32(conn, root, "_NET_ACTIVE_WINDOW", AtomEnum::WINDOW).first().copied().unwrap_or(0);
        let current = prop_u32(conn, root, "_NET_CURRENT_DESKTOP", AtomEnum::CARDINAL).first().copied();
        let list = prop_u32(conn, root, "_NET_CLIENT_LIST", AtomEnum::WINDOW);
        Some(list.into_iter().filter_map(|w| window_info(conn, root, w, active, &mons, current)).collect())
    })
    .unwrap_or_default()
}

pub fn foreground() -> Option<Foreground> {
    let mons = monitors();
    with_x(|conn, root| {
        let active = *prop_u32(conn, root, "_NET_ACTIVE_WINDOW", AtomEnum::WINDOW).first()?;
        if active == 0 {
            return None;
        }
        let w = window_info(conn, root, active, active, &mons, None)?;
        Some(Foreground { pid: w.pid, exe: w.exe, title: w.title, class: w.class, fullscreen: w.fullscreen })
    })
}

pub fn d3d_fullscreen() -> bool {
    false
}

pub fn front_affinity() -> Option<(u64, u32, u32)> {
    None
}

pub fn monitor_index_of(mons: &[Monitor], device: &str, x: i32, y: i32) -> u32 {
    mons.iter().find(|m| !device.is_empty() && m.name.eq_ignore_ascii_case(device)).or_else(|| mons.iter().find(|m| m.x == x && m.y == y)).map_or(0, |m| m.index)
}

pub fn exe_icon_rgba(path: &str, size: u32) -> Option<Vec<u8>> {
    exe_icon_rgba_at(path, 0, size)
}

pub fn exe_icon_rgba_at(path: &str, index: i32, size: u32) -> Option<Vec<u8>> {
    crate::peicon::rgba(path, index, size)
}

#[derive(Serialize, Clone, Debug)]
pub struct Gpu {
    pub name: String,
    pub vendor: String,
}

#[derive(Serialize, Clone, Debug)]
pub struct Hardware {
    pub gpus: Vec<Gpu>,
    pub cpu: String,
    pub gpu: Option<Gpu>,
    pub encoder: String,
    pub windows_build: u32,
}

pub fn hardware() -> Hardware {
    static HW: std::sync::OnceLock<Hardware> = std::sync::OnceLock::new();
    HW.get_or_init(read_hardware).clone()
}

pub fn drm_cards() -> Vec<(PathBuf, String, String, String)> {
    let mut out = Vec::new();
    let mut dirs: Vec<PathBuf> = std::fs::read_dir("/sys/class/drm").into_iter().flatten().flatten().map(|e| e.path()).filter(|p| p.file_name().is_some_and(|n| n.to_string_lossy().starts_with("renderD"))).collect();
    dirs.sort();
    for d in dirs {
        let dev = d.join("device");
        let vendor = match std::fs::read_to_string(dev.join("vendor")).unwrap_or_default().trim() {
            "0x10de" => "nvidia",
            "0x1002" | "0x1022" => "amd",
            "0x8086" => "intel",
            _ => "other",
        };
        let uevent = std::fs::read_to_string(dev.join("uevent")).unwrap_or_default();
        let val = |k: &str| uevent.lines().find_map(|l| l.strip_prefix(k)).unwrap_or("").to_string();
        out.push((Path::new("/dev/dri").join(d.file_name().unwrap_or_default()), vendor.to_string(), val("DRIVER="), val("PCI_SLOT_NAME=")));
    }
    out
}

fn read_hardware() -> Hardware {
    let mut gpus: Vec<Gpu> = Vec::new();
    let lspci = crate::plat::which(&["lspci"]).and_then(|p| { let mut c = std::process::Command::new(p); crate::plat::clean_env(&mut c); c.arg("-mm").output().ok() }).map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default();
    for (_, vendor, driver, slot) in drm_cards() {
        let short = slot.trim_start_matches("0000:");
        let named = lspci.lines().find(|l| !short.is_empty() && l.starts_with(short)).and_then(|l| {
            let parts: Vec<&str> = l.split('"').collect();
            // slot "class" "vendor" "device" ...
            Some(format!("{} {}", parts.get(3)?, parts.get(5)?).replace(" Corporation", "").replace("Advanced Micro Devices, Inc. [AMD/ATI]", "AMD"))
        });
        let name = named.unwrap_or_else(|| match vendor.as_str() {
            "nvidia" => "NVIDIA graphics".to_string(),
            "amd" => "AMD Radeon graphics".to_string(),
            "intel" => "Intel graphics".to_string(),
            _ => format!("Graphics ({driver})"),
        });
        if !gpus.iter().any(|g| g.name == name) {
            gpus.push(Gpu { name, vendor });
        }
    }
    let cpu = std::fs::read_to_string("/proc/cpuinfo").unwrap_or_default().lines().find_map(|l| l.strip_prefix("model name")).and_then(|v| v.split_once(':')).map(|(_, v)| v.split_whitespace().collect::<Vec<_>>().join(" ")).unwrap_or_default();
    let gpu = ["nvidia", "amd", "intel"].iter().find_map(|v| gpus.iter().find(|g| g.vendor == *v).cloned());
    let encoder = match gpu.as_ref().map(|g| g.vendor.as_str()) {
        Some("nvidia") => "nvenc",
        Some("amd") | Some("intel") => "vaapi",
        _ => "x264",
    };
    Hardware { gpus, cpu, gpu, encoder: encoder.to_string(), windows_build: 0 }
}

pub fn gpu_key() -> String {
    static KEY: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    KEY.get_or_init(|| {
        let nvidia = std::fs::read_to_string("/sys/module/nvidia/version").unwrap_or_default();
        let mesa = std::fs::read_dir("/usr/lib64/dri").or_else(|_| std::fs::read_dir("/usr/lib/x86_64-linux-gnu/dri")).ok().and_then(|d| d.flatten().filter_map(|e| e.metadata().ok()?.modified().ok()).max()).and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_secs());
        let cards: Vec<String> = drm_cards().into_iter().map(|(_, v, d, s)| format!("{v} {d} {s}")).collect();
        format!("{}; nvidia {}; mesa {mesa}; {}", cards.join("; "), nvidia.trim(), if crate::plat::wayland() { "wayland" } else { "x11" })
    })
    .clone()
}

pub fn windows_build() -> u32 {
    0
}

pub fn frame_message(_msg: u32, lparam: isize) -> (Option<isize>, isize) {
    (None, lparam)
}

pub fn calm_frame(_hwnd: isize) -> bool {
    true
}

pub fn monitor_under(_hwnd: u64) -> Option<String> {
    None
}

pub fn screen_taken() -> bool {
    false
}
