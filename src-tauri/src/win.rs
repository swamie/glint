use serde::Serialize;
use std::ffi::c_void;
use std::mem::size_of;
use windows::core::{PCWSTR, PWSTR};
use windows::Win32::Foundation::{CloseHandle, FILETIME, HWND};
use windows::Win32::Graphics::Gdi::{EnumDisplayDevicesW, EnumDisplaySettingsW, DEVMODEW, DISPLAY_DEVICEW, ENUM_CURRENT_SETTINGS};
use windows::Win32::Storage::FileSystem::{GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW};
use windows::Win32::System::ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};
use windows::Win32::System::Threading::{
    GetCurrentProcess, GetProcessTimes, OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, GetWindowLongPtrW, GetWindowThreadProcessId, GWL_EXSTYLE, WS_EX_TOOLWINDOW,
};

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

fn wide_to_string(w: &[u16]) -> String {
    let end = w.iter().position(|c| *c == 0).unwrap_or(w.len());
    String::from_utf16_lossy(&w[..end])
}

/// The display's real shape, from the modes it offers: the largest one. Many
/// 16:9 screens also list a slightly wider 17:9 mode of the same height
/// (4096x2160 beside 3840x2160); the 16:9 one is the panel then.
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

static NATIVE: std::sync::Mutex<std::collections::BTreeMap<String, ((u32, u32), std::time::Instant)>> = std::sync::Mutex::new(std::collections::BTreeMap::new());

pub fn monitors() -> Vec<Monitor> {
    let mut out = Vec::new();
    let mut i = 0u32;
    loop {
        let mut dd = DISPLAY_DEVICEW { cb: size_of::<DISPLAY_DEVICEW>() as u32, ..Default::default() };
        if !unsafe { EnumDisplayDevicesW(PCWSTR::null(), i, &mut dd, 0) }.as_bool() {
            break;
        }
        i += 1;
        let flags = dd.StateFlags;
        if flags & 1 == 0 || flags & 8 != 0 {
            continue; // not attached to the desktop, or a mirroring driver (a remote desktop's copy of a screen)
        }
        let mut dm = DEVMODEW { dmSize: size_of::<DEVMODEW>() as u16, ..Default::default() };
        if unsafe { EnumDisplaySettingsW(PCWSTR(dd.DeviceName.as_ptr()), ENUM_CURRENT_SETTINGS, &mut dm) }.as_bool() {
            let id = stable_id(&dd);
            let current = (dm.dmPelsWidth, dm.dmPelsHeight);
            let kept = NATIVE.lock().unwrap_or_else(|e| e.into_inner()).get(&id).filter(|(_, at)| at.elapsed() < std::time::Duration::from_secs(60)).map(|(n, _)| *n);
            let kept = kept.filter(|n| current.0 as u64 * current.1 as u64 <= n.0 as u64 * n.1 as u64);
            let (native_width, native_height) = kept.unwrap_or_else(|| {
                let mut modes: Vec<(u32, u32)> = vec![current];
                let mut mode = 0u32;
                loop {
                    let mut m = DEVMODEW { dmSize: size_of::<DEVMODEW>() as u16, ..Default::default() };
                    if !unsafe { EnumDisplaySettingsW(PCWSTR(dd.DeviceName.as_ptr()), windows::Win32::Graphics::Gdi::ENUM_DISPLAY_SETTINGS_MODE(mode), &mut m) }.as_bool() {
                        break;
                    }
                    if !modes.contains(&(m.dmPelsWidth, m.dmPelsHeight)) {
                        modes.push((m.dmPelsWidth, m.dmPelsHeight));
                    }
                    mode += 1;
                }
                let n = native_mode(&modes);
                NATIVE.lock().unwrap_or_else(|e| e.into_inner()).insert(id.clone(), (n, std::time::Instant::now()));
                n
            });
            out.push(Monitor {
                native_width,
                native_height,
                id,
                adapter: wide_to_string(&dd.DeviceString),
                index: 0,
                name: wide_to_string(&dd.DeviceName).trim_start_matches("\\\\.\\").to_string(),
                width: dm.dmPelsWidth,
                height: dm.dmPelsHeight,
                hz: dm.dmDisplayFrequency.max(1),
                primary: flags & 4 != 0,
                // For a display device this union member holds the position.
                x: unsafe { dm.Anonymous1.Anonymous2.dmPosition.x },
                y: unsafe { dm.Anonymous1.Anonymous2.dmPosition.y },
            });
        }
    }
    out.sort_by_key(|m| !m.primary);
    for (n, m) in out.iter_mut().enumerate() {
        m.index = n as u32;
    }
    if out.is_empty() {
        out.push(Monitor { index: 0, name: "DISPLAY1".into(), width: 1920, height: 1080, hz: 60, primary: true, x: 0, y: 0, native_width: 1920, native_height: 1080, id: "DISPLAY1".into(), adapter: String::new() });
    }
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

fn stable_id(dd: &DISPLAY_DEVICEW) -> String {
    const EDD_GET_DEVICE_INTERFACE_NAME: u32 = 1;
    let mut first = String::new();
    for j in 0..16u32 {
        let mut mon = DISPLAY_DEVICEW { cb: size_of::<DISPLAY_DEVICEW>() as u32, ..Default::default() };
        if !unsafe { EnumDisplayDevicesW(PCWSTR(dd.DeviceName.as_ptr()), j, &mut mon, EDD_GET_DEVICE_INTERFACE_NAME) }.as_bool() {
            break;
        }
        let id = wide_to_string(&mon.DeviceID);
        if id.is_empty() {
            continue;
        }
        if mon.StateFlags & 1 != 0 {
            return id;
        }
        if first.is_empty() {
            first = id;
        }
    }
    if !first.is_empty() {
        return first;
    }
    wide_to_string(&dd.DeviceName).trim_start_matches("\\\\.\\").to_string()
}

pub fn describe_monitors(mons: &[Monitor]) -> Vec<String> {
    let handles = monitor_handles();
    let outputs = dxgi_outputs();
    mons.iter()
        .map(|m| {
            let src = source_among(&m.name, &handles, &outputs);
            let dda = match (src.dxgi_adapter, src.dxgi_output) {
                (Some(a), Some(o)) => format!("card {a} output {o}"),
                _ => "not found".into(),
            };
            format!(
                "Monitor {} in Settings (capture {}): {}{} {}x{} @ {} Hz at ({}, {}) on \"{}\", handle {:#x}, Desktop Duplication {dda}, id {}",
                m.index + 1, m.index, m.name, if m.primary { " (main)" } else { "" }, m.width, m.height, m.hz, m.x, m.y, m.adapter, src.hmonitor, m.id
            )
        })
        .collect()
}

/// How ffmpeg is told to capture one monitor of `monitors()` so that it cannot take another.
///
/// Glint numbers the monitors "main first". ffmpeg's `monitor_idx` (Graphics Capture) counts
/// them in the order Windows enumerates them, and `output_idx` (Desktop Duplication) counts the
/// graphics card's outputs. On a PC where those orders differ the same number means another
/// screen. So the monitor is named by what cannot be mixed up: its handle for Graphics Capture, and its place
/// among the card's outputs, found by device name, for Desktop Duplication.
#[derive(Debug, Clone, PartialEq)]
pub struct MonitorSource {
    pub name: String,
    pub hmonitor: u64,
    pub dxgi_output: Option<u32>,
    /// The graphics adapter that has it among its outputs, in DXGI's order. Desktop Duplication must be run on that adapter.
    pub dxgi_adapter: Option<u32>,
    /// How far the monitor is turned, in degrees: Desktop Duplication hands its picture over unturned.
    pub turned: u32,
}

fn device_name(wide: &[u16]) -> String {
    wide_to_string(wide).trim_start_matches("\\\\.\\").to_string()
}

/// The name of the monitor that most of the window is on, `None` while it is hidden or minimized.
pub fn monitor_under(hwnd: u64) -> Option<String> {
    use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITORINFOEXW, MONITOR_DEFAULTTONEAREST};
    use windows::Win32::UI::WindowsAndMessaging::{IsIconic, IsWindowVisible};
    let hwnd = HWND(hwnd as usize as *mut c_void);
    let mut info = MONITORINFOEXW::default();
    info.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
    let shown = unsafe { IsWindowVisible(hwnd).as_bool() && !IsIconic(hwnd).as_bool() };
    (shown && unsafe { GetMonitorInfoW(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), &mut info as *mut MONITORINFOEXW as *mut MONITORINFO) }.as_bool()).then(|| device_name(&info.szDevice))
}

pub fn monitor_handles() -> Vec<(u64, String)> {
    use windows::Win32::Foundation::{BOOL, LPARAM, RECT};
    use windows::Win32::Graphics::Gdi::{EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFO, MONITORINFOEXW};
    unsafe extern "system" fn each(h: HMONITOR, _: HDC, _: *mut RECT, data: LPARAM) -> BOOL {
        let out = &mut *(data.0 as *mut Vec<(u64, String)>);
        let mut info = MONITORINFOEXW::default();
        info.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
        if GetMonitorInfoW(h, &mut info as *mut MONITORINFOEXW as *mut MONITORINFO).as_bool() {
            out.push((h.0 as usize as u64, device_name(&info.szDevice)));
        }
        BOOL(1)
    }
    let mut out: Vec<(u64, String)> = Vec::new();
    unsafe {
        let _ = EnumDisplayMonitors(HDC::default(), None, Some(each), LPARAM(&mut out as *mut Vec<(u64, String)> as isize));
    }
    out
}

/// The outputs of every graphics adapter as (adapter, output, device name), in the order Desktop
/// Duplication counts them (`ddagrab`'s `output_idx` is an output of the adapter it runs on).
pub fn dxgi_outputs() -> Vec<(u32, u32, String)> {
    dxgi_turned().into_iter().map(|(a, o, name, _)| (a, o, name)).collect()
}

/// `dxgi_outputs` with how far each is turned.
fn dxgi_turned() -> Vec<(u32, u32, String, u32)> {
    use windows::Win32::Graphics::Dxgi::Common::{DXGI_MODE_ROTATION_ROTATE180, DXGI_MODE_ROTATION_ROTATE270, DXGI_MODE_ROTATION_ROTATE90};
    use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIFactory1};
    let mut out = Vec::new();
    unsafe {
        let Ok(factory) = CreateDXGIFactory1::<IDXGIFactory1>() else { return out };
        let mut a = 0u32;
        while let Ok(adapter) = factory.EnumAdapters1(a) {
            let mut i = 0u32;
            while let Ok(output) = adapter.EnumOutputs(i) {
                let (name, turned) = output.GetDesc().map(|d| {
                    let turned = match d.Rotation {
                        DXGI_MODE_ROTATION_ROTATE90 => 90,
                        DXGI_MODE_ROTATION_ROTATE180 => 180,
                        DXGI_MODE_ROTATION_ROTATE270 => 270,
                        _ => 0,
                    };
                    (device_name(&d.DeviceName), turned)
                }).unwrap_or_default();
                out.push((a, i, name, turned));
                i += 1;
            }
            a += 1;
        }
    }
    out
}

/// The makers of the graphics adapters by their PCI numbers, in DXGI's order. ffmpeg takes the first unless told otherwise.
pub fn card_makers() -> Vec<u32> {
    use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIFactory1};
    let Ok(factory) = (unsafe { CreateDXGIFactory1::<IDXGIFactory1>() }) else { return Vec::new() };
    (0..).map_while(|i| unsafe { factory.EnumAdapters1(i) }.ok()).map(|a| unsafe { a.GetDesc1() }.map_or(0, |d| d.VendorId)).collect()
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
    MonitorSource {
        name: name.to_string(),
        hmonitor: handles.iter().find(|(_, n)| same(n)).map_or(0, |(h, _)| *h),
        dxgi_output: out.map(|(_, o, _)| *o),
        dxgi_adapter: out.map(|(a, _, _)| *a),
        turned: 0,
    }
}

/// The lock screen, a permission prompt or a screen saver has the screen instead of the player's desktop.
pub fn screen_taken() -> bool {
    #[link(name = "user32")]
    extern "system" {
        fn OpenInputDesktop(flags: u32, inherit: i32, access: u32) -> *mut c_void;
        fn GetUserObjectInformationW(obj: *mut c_void, index: i32, info: *mut c_void, len: u32, needed: *mut u32) -> i32;
        fn CloseDesktop(desk: *mut c_void) -> i32;
    }
    const DESKTOP_READOBJECTS: u32 = 1;
    const UOI_NAME: i32 = 2;
    unsafe {
        let desk = OpenInputDesktop(0, 0, DESKTOP_READOBJECTS);
        if desk.is_null() {
            return true;
        }
        let mut name = [0u16; 64];
        let named = GetUserObjectInformationW(desk, UOI_NAME, name.as_mut_ptr() as *mut c_void, std::mem::size_of_val(&name) as u32, std::ptr::null_mut()) != 0;
        CloseDesktop(desk);
        named && wide_to_string(&name) != "Default"
    }
}

pub fn monitor_source(index: u32) -> Option<MonitorSource> {
    let mons = monitors();
    let m = mons.get(index as usize)?;
    let outputs = dxgi_turned();
    let turned = outputs.iter().find(|(_, _, n, _)| n.eq_ignore_ascii_case(&m.name)).map_or(0, |o| o.3);
    Some(MonitorSource { turned, ..source_among(&m.name, &monitor_handles(), &outputs.into_iter().map(|(a, o, name, _)| (a, o, name)).collect::<Vec<_>>()) })
}

unsafe fn version_string(path: &str, key: &str) -> Option<String> {
    let wpath: Vec<u16> = path.encode_utf16().chain(Some(0)).collect();
    let size = GetFileVersionInfoSizeW(PCWSTR(wpath.as_ptr()), None);
    if size == 0 {
        return None;
    }
    let mut data = vec![0u8; size as usize];
    GetFileVersionInfoW(PCWSTR(wpath.as_ptr()), 0, size, data.as_mut_ptr() as *mut c_void).ok()?;
    let mut ptr: *mut c_void = std::ptr::null_mut();
    let mut len = 0u32;
    let tr: Vec<u16> = "\\VarFileInfo\\Translation".encode_utf16().chain(Some(0)).collect();
    if !VerQueryValueW(data.as_ptr() as *const c_void, PCWSTR(tr.as_ptr()), &mut ptr, &mut len).as_bool() || len < 4 {
        return None;
    }
    let lang = *(ptr as *const u16);
    let cp = *(ptr as *const u16).add(1);
    let sub: Vec<u16> = format!("\\StringFileInfo\\{lang:04x}{cp:04x}\\{key}").encode_utf16().chain(Some(0)).collect();
    let mut sptr: *mut c_void = std::ptr::null_mut();
    let mut slen = 0u32;
    if !VerQueryValueW(data.as_ptr() as *const c_void, PCWSTR(sub.as_ptr()), &mut sptr, &mut slen).as_bool() || slen == 0 {
        return None;
    }
    let s = std::slice::from_raw_parts(sptr as *const u16, slen as usize);
    Some(wide_to_string(s))
}

pub fn proc_stats(pid: u32) -> Option<(f64, u64)> {
    unsafe {
        let h = if pid == 0 { GetCurrentProcess() } else { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()? };
        let (mut c, mut e, mut k, mut u) = (FILETIME::default(), FILETIME::default(), FILETIME::default(), FILETIME::default());
        let ok = GetProcessTimes(h, &mut c, &mut e, &mut k, &mut u).is_ok();
        let mut pmc = PROCESS_MEMORY_COUNTERS::default();
        let ok2 = K32GetProcessMemoryInfo(h, &mut pmc, size_of::<PROCESS_MEMORY_COUNTERS>() as u32).as_bool();
        if pid != 0 {
            let _ = CloseHandle(h);
        }
        if !ok || !ok2 {
            return None;
        }
        let ft = |f: FILETIME| (((f.dwHighDateTime as u64) << 32) | f.dwLowDateTime as u64) as f64 / 1e7;
        Some((ft(k) + ft(u), pmc.WorkingSetSize as u64))
    }
}

pub fn process_table() -> Vec<(u32, u32)> {
    use windows::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};
    let mut pairs: Vec<(u32, u32)> = Vec::new();
    unsafe {
        let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return pairs };
        let mut e = PROCESSENTRY32W { dwSize: size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut ok = Process32FirstW(snap, &mut e).is_ok();
        while ok {
            if e.th32ProcessID != 0 {
                pairs.push((e.th32ProcessID, e.th32ParentProcessID));
            }
            ok = Process32NextW(snap, &mut e).is_ok();
        }
        let _ = CloseHandle(snap);
    }
    pairs
}

pub fn process_names() -> Vec<(u32, u32, String)> {
    use windows::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};
    let mut out: Vec<(u32, u32, String)> = Vec::new();
    unsafe {
        let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return out };
        let mut e = PROCESSENTRY32W { dwSize: size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut ok = Process32FirstW(snap, &mut e).is_ok();
        while ok {
            if e.th32ProcessID != 0 {
                let len = e.szExeFile.iter().position(|c| *c == 0).unwrap_or(e.szExeFile.len());
                out.push((e.th32ProcessID, e.th32ParentProcessID, String::from_utf16_lossy(&e.szExeFile[..len])));
            }
            ok = Process32NextW(snap, &mut e).is_ok();
        }
        let _ = CloseHandle(snap);
    }
    out
}

pub fn descendants(root: u32) -> Vec<u32> {
    use windows::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};
    let mut pairs: Vec<(u32, u32)> = Vec::new();
    unsafe {
        let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return Vec::new() };
        let mut e = PROCESSENTRY32W { dwSize: size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut ok = Process32FirstW(snap, &mut e).is_ok();
        while ok {
            pairs.push((e.th32ProcessID, e.th32ParentProcessID));
            ok = Process32NextW(snap, &mut e).is_ok();
        }
        let _ = CloseHandle(snap);
    }
    // A parent id can outlive its process and be reused, so walk outwards from
    // `root` and never visit a process twice.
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

pub fn root_pids(name: &str) -> Vec<u32> {
    use windows::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};
    let mut same: Vec<(u32, u32)> = Vec::new();
    unsafe {
        let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return Vec::new() };
        let mut e = PROCESSENTRY32W { dwSize: size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut ok = Process32FirstW(snap, &mut e).is_ok();
        while ok {
            if e.th32ProcessID != 0 && wide_to_string(&e.szExeFile).eq_ignore_ascii_case(name) {
                same.push((e.th32ProcessID, e.th32ParentProcessID));
            }
            ok = Process32NextW(snap, &mut e).is_ok();
        }
        let _ = CloseHandle(snap);
    }
    same.iter().filter(|(_, parent)| !same.iter().any(|(pid, _)| pid == parent)).map(|(pid, _)| *pid).collect()
}

pub fn process_paths() -> Vec<String> {
    use windows::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};
    let mut pids: Vec<u32> = Vec::new();
    let mut out: Vec<String> = Vec::new();
    unsafe {
        let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return out };
        let mut e = PROCESSENTRY32W { dwSize: size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut ok = Process32FirstW(snap, &mut e).is_ok();
        while ok {
            if e.th32ProcessID != 0 && e.th32ProcessID != std::process::id() {
                pids.push(e.th32ProcessID);
            }
            ok = Process32NextW(snap, &mut e).is_ok();
        }
        let _ = CloseHandle(snap);
        for pid in pids {
            let Ok(h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { continue };
            let mut buf = [0u16; 1024];
            let mut len = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len).is_ok();
            let _ = CloseHandle(h);
            if ok {
                out.push(String::from_utf16_lossy(&buf[..len as usize]));
            }
        }
    }
    out
}

/// What Glint holds in memory, counted as Task Manager's "Memory" column counts it: private working
/// set, the pages that belong to one process alone. (Plain working sets count every shared page
/// once per process: about 380 MB too much over the window's seven WebView2 processes.)
#[derive(Clone, Copy, Default, Debug)]
pub struct TreeMem {
    pub own: u64,
    pub window: u64,
    pub tools: u64,
    pub private: bool,
    /// What the programs behind `tools` take of the processor, 1.0 = one core. None: ask for each of them.
    pub tools_cpu: Option<f64>,
}

impl TreeMem {
    pub fn total(&self) -> u64 {
        self.own + self.window + self.tools
    }
}

struct SysProc {
    pid: u32,
    parent: u32,
    private_ws: u64,
    working_set: u64,
    /// Seconds of the processor since it started.
    cpu: f64,
    webview: bool,
}

fn system_processes() -> Option<Vec<SysProc>> {
    #[link(name = "ntdll")]
    extern "system" {
        fn NtQuerySystemInformation(class: u32, info: *mut c_void, len: u32, ret_len: *mut u32) -> i32;
    }
    const SYSTEM_PROCESS_INFORMATION: u32 = 5;
    const STATUS_INFO_LENGTH_MISMATCH: i32 = 0xC000_0004u32 as i32;
    // SYSTEM_PROCESS_INFORMATION on 64-bit Windows (unchanged since Vista), only the fields read here.
    const OFF_NEXT: usize = 0; // u32, 0 on the last entry
    const OFF_PRIVATE_WS: usize = 8; // i64 WorkingSetPrivateSize
    const OFF_USER: usize = 40; // i64, 100 ns
    const OFF_KERNEL: usize = 48; // i64, 100 ns
    const OFF_NAME_LEN: usize = 56; // u16, bytes
    const OFF_NAME_PTR: usize = 64; // *const u16
    const OFF_PID: usize = 80; // usize
    const OFF_PARENT: usize = 88; // usize
    const OFF_WS: usize = 144; // usize WorkingSetSize
    const MIN_ENTRY: usize = 152;
    if size_of::<usize>() != 8 {
        return None;
    }
    // u64 storage: the entries hold pointers and 64-bit numbers, so they must be aligned.
    let mut buf: Vec<u64> = vec![0; (1 << 20) / 8];
    let mut tries = 0;
    loop {
        let mut need = 0u32;
        let status = unsafe { NtQuerySystemInformation(SYSTEM_PROCESS_INFORMATION, buf.as_mut_ptr() as *mut c_void, (buf.len() * 8) as u32, &mut need) };
        if status == STATUS_INFO_LENGTH_MISMATCH && tries < 4 {
            tries += 1;
            buf = vec![0; (need as usize).max(buf.len() * 8) / 8 + (64 << 10)];
            continue;
        }
        if status < 0 {
            return None;
        }
        break;
    }
    let base = buf.as_ptr() as *const u8;
    let size = buf.len() * 8;
    let mut out = Vec::new();
    let mut at = 0usize;
    unsafe {
        while at + MIN_ENTRY <= size {
            let e = base.add(at);
            let rd32 = |o: usize| std::ptr::read_unaligned(e.add(o) as *const u32);
            let rd64 = |o: usize| std::ptr::read_unaligned(e.add(o) as *const u64);
            let name_len = std::ptr::read_unaligned(e.add(OFF_NAME_LEN) as *const u16) as usize / 2;
            let name_ptr = rd64(OFF_NAME_PTR) as usize;
            let lo = base as usize;
            let webview = name_ptr >= lo && name_ptr + name_len * 2 <= lo + size && {
                let name = std::slice::from_raw_parts(name_ptr as *const u8, name_len * 2);
                let name: Vec<u16> = name.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
                String::from_utf16_lossy(&name).eq_ignore_ascii_case("msedgewebview2.exe")
            };
            out.push(SysProc { pid: rd64(OFF_PID) as u32, parent: rd64(OFF_PARENT) as u32, private_ws: rd64(OFF_PRIVATE_WS), working_set: rd64(OFF_WS), cpu: (rd64(OFF_USER) + rd64(OFF_KERNEL)) as f64 / 1e7, webview });
            let next = rd32(OFF_NEXT) as usize;
            if next == 0 {
                break;
            }
            at += next;
        }
    }
    Some(out)
}

pub fn tree_memory() -> TreeMem {
    use std::sync::Mutex;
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

type Times = Option<(std::time::Instant, std::collections::HashMap<u32, f64>)>;
static TOOL_TIMES: std::sync::Mutex<Times> = std::sync::Mutex::new(None);

/// From each program's own time, so that one that ends takes nothing away from the others. A new one counts from its start.
fn cores_used(last: &mut Times, now: std::time::Instant, times: std::collections::HashMap<u32, f64>) -> f64 {
    let used = last.as_ref().map_or(0.0, |(at, had)| {
        let secs = now.duration_since(*at).as_secs_f64().max(0.05);
        times.iter().map(|(pid, t)| had.get(pid).filter(|h| *h <= t).map_or(t.min(secs * 64.0), |h| t - h)).sum::<f64>() / secs
    });
    *last = Some((now, times));
    used
}

fn tree_memory_now() -> TreeMem {
    let me = std::process::id();
    let own_ws = proc_stats(0).map(|(_, ws)| ws).unwrap_or(0);
    if let Some(table) = system_processes() {
        let own = table.iter().find(|p| p.pid == me);
        if let Some(own) = own.filter(|p| p.private_ws > 0 && p.private_ws <= p.working_set.max(own_ws) + (64 << 20)) {
            let mut mem = TreeMem { own: own.private_ws, private: true, ..Default::default() };
            // A parent id can outlive its process and be reused, so walk outwards from this
            // process and never visit one twice.
            let mut seen = vec![me];
            let mut todo = vec![me];
            let mut times = std::collections::HashMap::new();
            while let Some(parent) = todo.pop() {
                for p in &table {
                    if p.parent == parent && p.pid != 0 && !seen.contains(&p.pid) {
                        seen.push(p.pid);
                        todo.push(p.pid);
                        if p.webview {
                            mem.window += p.private_ws;
                        } else {
                            mem.tools += p.private_ws;
                            times.insert(p.pid, p.cpu);
                        }
                    }
                }
            }
            mem.tools_cpu = Some(cores_used(&mut TOOL_TIMES.lock().unwrap_or_else(|e| e.into_inner()), std::time::Instant::now(), times));
            return mem;
        }
    }
    let kids: u64 = descendants(me).iter().filter_map(|&pid| proc_stats(pid)).map(|(_, ws)| ws).sum();
    TreeMem { own: own_ws, window: 0, tools: kids, private: false, tools_cpu: None }
}

pub fn memory_test(report_path: &str) {
    let mut lines: Vec<String> = Vec::new();
    let check = |lines: &mut Vec<String>, name: &str, ok: bool| lines.push(format!("{} {name}", if ok { "PASS" } else { "FAIL" }));
    let child = crate::util::hidden_cmd(std::path::Path::new("ping.exe")).args(["-n", "6", "127.0.0.1"]).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).spawn();
    let Ok(mut child) = child else {
        let _ = std::fs::write(report_path, "FAIL could not start ping.exe\n");
        return;
    };
    std::thread::sleep(std::time::Duration::from_millis(300));
    let kids = descendants(std::process::id());
    check(&mut lines, "the child process is a descendant", kids.contains(&child.id()));
    let own_ws = proc_stats(0).map(|(_, ws)| ws).unwrap_or(0);
    let child_ws = proc_stats(child.id()).map(|(_, ws)| ws).unwrap_or(0);
    let started = std::time::Instant::now();
    let table = system_processes();
    let table_us = started.elapsed().as_micros();
    check(&mut lines, "Windows' process table is read", table.as_ref().is_some_and(|t| t.len() > 5));
    let table = table.unwrap_or_default();
    let me = table.iter().find(|p| p.pid == std::process::id());
    let kid = table.iter().find(|p| p.pid == child.id());
    check(&mut lines, "the table has this process, and the child with this process as its parent", me.is_some() && kid.is_some_and(|k| k.parent == std::process::id()));
    let near = |a: u64, b: u64| a.abs_diff(b) <= a.max(b) / 4 + (4 << 20);
    check(&mut lines, "the table's working sets match the ones asked per process", me.is_some_and(|p| near(p.working_set, own_ws)) && kid.is_some_and(|k| near(k.working_set, child_ws)));
    check(&mut lines, "private memory is above zero and not above the working set", me.is_some_and(|p| p.private_ws > 0 && p.private_ws <= p.working_set + (8 << 20)) && kid.is_some_and(|k| k.private_ws > 0 && k.private_ws <= k.working_set + (8 << 20)));
    let before = tree_memory_now();
    let mut block = vec![0u8; 64 << 20];
    for i in (0..block.len()).step_by(4096) {
        block[i] = 1;
    }
    let after = tree_memory_now();
    let grew = after.own.saturating_sub(before.own);
    check(&mut lines, "64 MB of new memory shows as 64 MB more of Glint's own", before.private && after.private && grew > (56 << 20) && grew < (80 << 20));
    drop(std::hint::black_box(block));
    check(&mut lines, "the child counts as a tool, not as the window", after.tools >= kid.map_or(u64::MAX, |k| k.private_ws / 2) && after.window == 0);
    let started = std::time::Instant::now();
    for _ in 0..10 {
        let _ = tree_memory();
    }
    let per_call_us = started.elapsed().as_micros() / 10;
    check(&mut lines, "a cached call is cheap (under 5 ms)", per_call_us < 5000);
    check(&mut lines, "an uncached call is cheap (under 50 ms)", table_us < 50_000);
    lines.push(format!(
        "INFO own: private {:.1} MB, working set {:.1} MB; child: private {:.1} MB, working set {:.1} MB; tree total {:.1} MB; processes {}; table read {table_us} us; cached call {per_call_us} us",
        after.own as f64 / 1e6,
        own_ws as f64 / 1e6,
        kid.map_or(0.0, |k| k.private_ws as f64 / 1e6),
        child_ws as f64 / 1e6,
        after.total() as f64 / 1e6,
        table.len()
    ));
    let _ = child.kill();
    let _ = child.wait();
    let _ = std::fs::write(report_path, lines.join("\n") + "\n");
}

#[derive(Clone, Debug, PartialEq)]
pub struct Foreground {
    pub pid: u32,
    pub exe: String,
    pub title: String,
    /// The window's class name. Minecraft's Java window is "GLFW30" (or "LWJGL" in old versions).
    pub class: String,
    pub fullscreen: bool,
}

pub fn foreground() -> Option<Foreground> {
    use windows::Win32::Foundation::RECT;
    use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST};
    use windows::Win32::UI::WindowsAndMessaging::{GetWindowRect, GetWindowTextW};
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.0.is_null() {
            return None;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == 0 || pid == std::process::id() {
            return None;
        }
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len).is_ok();
        let _ = CloseHandle(h);
        if !ok {
            return None;
        }
        let exe = String::from_utf16_lossy(&buf[..len as usize]);
        let mut tbuf = [0u16; 256];
        let tlen = GetWindowTextW(hwnd, &mut tbuf).max(0) as usize;
        let title = String::from_utf16_lossy(&tbuf[..tlen]);
        let mut cbuf = [0u16; 128];
        let clen = windows::Win32::UI::WindowsAndMessaging::GetClassNameW(hwnd, &mut cbuf).max(0) as usize;
        let class = String::from_utf16_lossy(&cbuf[..clen]);
        let mut wr = RECT::default();
        let mut mi = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
        let fullscreen = GetWindowRect(hwnd, &mut wr).is_ok()
            && GetMonitorInfoW(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), &mut mi).as_bool()
            && wr.left <= mi.rcMonitor.left
            && wr.top <= mi.rcMonitor.top
            && wr.right >= mi.rcMonitor.right
            && wr.bottom >= mi.rcMonitor.bottom;
        Some(Foreground { pid, exe, title, class, fullscreen })
    }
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
    /// Hidden by the desktop window manager (a suspended store app, another virtual
    /// desktop). Listed so a game that is only hidden for a moment is not taken for gone.
    pub cloaked: bool,
    /// Its styles: WS_POPUP (a swap chain's window usually is one) and WS_CAPTION (a title bar).
    pub popup: bool,
    pub caption: bool,
    pub maximized: bool,
    pub excluded: bool,
    /// The display affinity read (0 none, 0x1 WDA_MONITOR, 0x11 WDA_EXCLUDEFROMCAPTURE), for the log.
    pub affinity: u32,
    /// A store app's window: the frame belongs to ApplicationFrameHost, `pid` and `exe` are the
    /// app's own (its CoreWindow's process).
    pub hosted: bool,
}

pub fn d3d_fullscreen() -> bool {
    use windows::Win32::UI::Shell::{SHQueryUserNotificationState, QUNS_RUNNING_D3D_FULL_SCREEN};
    unsafe { SHQueryUserNotificationState().is_ok_and(|s| s == QUNS_RUNNING_D3D_FULL_SCREEN) }
}

pub fn cursor_pos() -> Option<(i32, i32)> {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;
    let mut p = POINT::default();
    // SAFETY: GetCursorPos only writes the POINT given.
    unsafe { GetCursorPos(&mut p).ok()? };
    Some((p.x, p.y))
}

pub fn front_affinity() -> Option<(u64, u32, u32)> {
    use windows::Win32::UI::WindowsAndMessaging::GetWindowDisplayAffinity;
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.0.is_null() {
            return None;
        }
        let mut affinity = 0u32;
        if GetWindowDisplayAffinity(hwnd, &mut affinity).is_err() || affinity == 0 {
            return None;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        (pid != 0 && pid != std::process::id()).then_some((hwnd.0 as usize as u64, pid, affinity))
    }
}

/// The index of the monitor called `device` ("DISPLAY2") among `mons`, else the one whose corner
/// is at (`x`, `y`), else 0. By name first: positions move while a game switches the display mode.
pub fn monitor_index_of(mons: &[Monitor], device: &str, x: i32, y: i32) -> u32 {
    mons.iter()
        .find(|m| !device.is_empty() && m.name.eq_ignore_ascii_case(device))
        .or_else(|| mons.iter().find(|m| m.x == x && m.y == y))
        .map_or(0, |m| m.index)
}

#[link(name = "dwmapi")]
extern "system" {
    fn DwmGetWindowAttribute(hwnd: isize, attr: u32, value: *mut c_void, size: u32) -> i32;
}

pub fn windows() -> Vec<WinInfo> {
    use windows::Win32::Foundation::{BOOL, LPARAM, RECT};
    use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITORINFOEXW, MONITOR_DEFAULTTONEAREST};
    use windows::Win32::UI::WindowsAndMessaging::{EnumChildWindows, EnumWindows, GetClassNameW, GetClientRect, GetWindow, GetWindowDisplayAffinity, GetWindowRect, GetWindowTextW, IsIconic, IsWindowVisible, GWL_STYLE, GW_OWNER, WS_CAPTION, WS_MAXIMIZE, WS_POPUP};
    unsafe extern "system" fn collect(hwnd: HWND, lp: LPARAM) -> BOOL {
        let list = &mut *(lp.0 as *mut Vec<HWND>);
        list.push(hwnd);
        BOOL(1)
    }
    unsafe fn hosted_pid(frame: HWND, frame_pid: u32) -> Option<u32> {
        let mut kids: Vec<HWND> = Vec::new();
        let _ = EnumChildWindows(frame, Some(collect), LPARAM(&mut kids as *mut Vec<HWND> as isize));
        kids.into_iter().find_map(|k| {
            let mut cbuf = [0u16; 64];
            let n = GetClassNameW(k, &mut cbuf).max(0) as usize;
            if String::from_utf16_lossy(&cbuf[..n]) != "Windows.UI.Core.CoreWindow" {
                return None;
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(k, Some(&mut pid));
            (pid != 0 && pid != frame_pid).then_some(pid)
        })
    }
    let mut all: Vec<HWND> = Vec::new();
    let mons = monitors_recent();
    let own = std::process::id();
    let mut exes: Vec<(u32, Option<String>)> = Vec::new();
    let mut out = Vec::new();
    unsafe {
        let _ = EnumWindows(Some(collect), LPARAM(&mut all as *mut Vec<HWND> as isize));
        let fg = GetForegroundWindow();
        for hwnd in all {
            if !IsWindowVisible(hwnd).as_bool() || GetWindow(hwnd, GW_OWNER).is_ok_and(|o| !o.0.is_null()) {
                continue;
            }
            let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            if ex & WS_EX_TOOLWINDOW.0 as isize != 0 {
                continue;
            }
            let mut cloak = 0u32;
            let cloaked = DwmGetWindowAttribute(hwnd.0 as isize, 14, &mut cloak as *mut u32 as *mut c_void, 4) == 0 && cloak != 0;
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            if pid == 0 || pid == own {
                continue;
            }
            let mut cbuf = [0u16; 128];
            let clen = GetClassNameW(hwnd, &mut cbuf).max(0) as usize;
            let class = String::from_utf16_lossy(&cbuf[..clen]);
            // A store app (UWP): the frame is ApplicationFrameHost's, the app is its CoreWindow's process.
            let hosted = if class == "ApplicationFrameWindow" { hosted_pid(hwnd, pid) } else { None };
            let pid = hosted.unwrap_or(pid);
            let exe = match exes.iter().find(|(p, _)| *p == pid) {
                Some((_, e)) => e.clone(),
                None => {
                    let e = exe_of(pid);
                    exes.push((pid, e.clone()));
                    e
                }
            };
            let Some(exe) = exe else { continue };
            let mut tbuf = [0u16; 256];
            let tlen = GetWindowTextW(hwnd, &mut tbuf).max(0) as usize;
            let style = GetWindowLongPtrW(hwnd, GWL_STYLE);
            let mut affinity = 0u32;
            let excluded = GetWindowDisplayAffinity(hwnd, &mut affinity).is_ok() && affinity != 0;
            let minimized = IsIconic(hwnd).as_bool();
            let mut cr = RECT::default();
            let (width, height) = if !minimized && GetClientRect(hwnd, &mut cr).is_ok() { ((cr.right - cr.left).max(0) as u32, (cr.bottom - cr.top).max(0) as u32) } else { (0, 0) };
            let mut wr = RECT::default();
            let mut mx = MONITORINFOEXW::default();
            mx.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
            let have_mon = GetMonitorInfoW(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), &mut mx as *mut MONITORINFOEXW as *mut MONITORINFO).as_bool();
            let mi = mx.monitorInfo;
            let fullscreen = !minimized
                && have_mon
                && GetWindowRect(hwnd, &mut wr).is_ok()
                && wr.left <= mi.rcMonitor.left
                && wr.top <= mi.rcMonitor.top
                && wr.right >= mi.rcMonitor.right
                && wr.bottom >= mi.rcMonitor.bottom;
            let monitor = if have_mon { monitor_index_of(&mons, &device_name(&mx.szDevice), mi.rcMonitor.left, mi.rcMonitor.top) } else { 0 };
            out.push(WinInfo {
                hwnd: hwnd.0 as usize as u64,
                pid,
                exe,
                title: String::from_utf16_lossy(&tbuf[..tlen]),
                class,
                fullscreen,
                minimized,
                foreground: hwnd == fg,
                width,
                height,
                monitor,
                cloaked,
                popup: style & WS_POPUP.0 as isize != 0,
                caption: style & WS_CAPTION.0 as isize == WS_CAPTION.0 as isize,
                maximized: style & WS_MAXIMIZE.0 as isize != 0,
                excluded,
                affinity,
                hosted: hosted.is_some(),
            });
        }
    }
    out
}

pub fn exe_of(pid: u32) -> Option<String> {
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len).is_ok();
        let _ = CloseHandle(h);
        ok.then(|| String::from_utf16_lossy(&buf[..len as usize]))
    }
}

pub fn exe_product(path: &str) -> Option<String> {
    unsafe { version_string(path, "ProductName").or_else(|| version_string(path, "FileDescription")) }.map(|s| s.trim().to_string()).filter(|s| !s.is_empty() && s.len() < 60)
}

pub fn ms_since_boot() -> u64 {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetTickCount64() -> u64;
    }
    unsafe { GetTickCount64() }
}

pub fn mutex_exists(name: &str) -> bool {
    use windows::Win32::Foundation::ERROR_ACCESS_DENIED;
    use windows::Win32::System::Threading::{OpenMutexW, SYNCHRONIZATION_SYNCHRONIZE};
    match unsafe { OpenMutexW(SYNCHRONIZATION_SYNCHRONIZE, false, &windows::core::HSTRING::from(name)) } {
        Ok(mutex) => {
            let _ = unsafe { CloseHandle(mutex) };
            true
        }
        Err(e) => e.code() == ERROR_ACCESS_DENIED.to_hresult(),
    }
}

pub fn process_alive(pid: u32) -> bool {
    use windows::Win32::System::Threading::GetExitCodeProcess;
    unsafe {
        let Ok(h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return false };
        let mut code = 0u32;
        let ok = GetExitCodeProcess(h, &mut code).is_ok();
        let _ = CloseHandle(h);
        ok && code == 259
    }
}

/// When a process started, in Windows' own units: with its number it names one process for good, where
/// the number alone is given to another program later. 0 when Windows does not say.
pub fn process_started(pid: u32) -> u64 {
    unsafe {
        let Ok(h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return 0 };
        let (mut c, mut e, mut k, mut u) = (FILETIME::default(), FILETIME::default(), FILETIME::default(), FILETIME::default());
        let ok = GetProcessTimes(h, &mut c, &mut e, &mut k, &mut u).is_ok();
        let _ = CloseHandle(h);
        if ok { ((c.dwHighDateTime as u64) << 32) | c.dwLowDateTime as u64 } else { 0 }
    }
}

pub fn wait_for_exit(pid: u32, max_ms: u32) -> bool {
    use windows::Win32::Foundation::WAIT_TIMEOUT;
    use windows::Win32::System::Threading::{WaitForSingleObject, PROCESS_SYNCHRONIZE};
    unsafe {
        let Ok(h) = OpenProcess(PROCESS_SYNCHRONIZE, false, pid) else { return true };
        let r = WaitForSingleObject(h, max_ms);
        let _ = CloseHandle(h);
        r != WAIT_TIMEOUT
    }
}

pub fn exe_icon_rgba(path: &str, size: u32) -> Option<Vec<u8>> {
    exe_icon_rgba_at(path, 0, size)
}

pub fn exe_icon_rgba_at(path: &str, index: i32, size: u32) -> Option<Vec<u8>> {
    use windows::Win32::Graphics::Gdi::{CreateCompatibleDC, DeleteDC, DeleteObject, GetDIBits, BITMAPINFO, BITMAPINFOHEADER, DIB_RGB_COLORS};
    use windows::Win32::UI::WindowsAndMessaging::{DestroyIcon, GetIconInfo, PrivateExtractIconsW, HICON, ICONINFO};
    unsafe {
        let mut wide = [0u16; 260];
        let chars: Vec<u16> = path.encode_utf16().collect();
        if chars.len() >= wide.len() {
            return None;
        }
        wide[..chars.len()].copy_from_slice(&chars);
        let mut icon = [HICON::default()];
        let got = PrivateExtractIconsW(&wide, index, size as i32, size as i32, Some(&mut icon), None, 0);
        if got == 0 || got == u32::MAX || icon[0].is_invalid() {
            return None;
        }
        let mut info = ICONINFO::default();
        let mut out = None;
        if GetIconInfo(icon[0], &mut info).is_ok() {
            let dc = CreateCompatibleDC(None);
            let read = |hbm| -> Option<Vec<u8>> {
                let mut bmi = BITMAPINFO::default();
                bmi.bmiHeader = BITMAPINFOHEADER { biSize: size_of::<BITMAPINFOHEADER>() as u32, biWidth: size as i32, biHeight: -(size as i32), biPlanes: 1, biBitCount: 32, ..Default::default() };
                let mut px = vec![0u8; (size * size * 4) as usize];
                let lines = GetDIBits(dc, hbm, 0, size, Some(px.as_mut_ptr() as *mut c_void), &mut bmi, DIB_RGB_COLORS);
                (lines as u32 == size).then_some(px)
            };
            if let Some(mut px) = read(info.hbmColor) {
                // Old icons carry no alpha channel: take transparency from the mask instead.
                if px.chunks_exact(4).all(|p| p[3] == 0) {
                    let mask = read(info.hbmMask);
                    for (i, p) in px.chunks_exact_mut(4).enumerate() {
                        p[3] = match &mask {
                            Some(m) if m[i * 4] != 0 => 0,
                            _ => 255,
                        };
                    }
                }
                for p in px.chunks_exact_mut(4) {
                    p.swap(0, 2);
                }
                out = Some(px);
            }
            let _ = DeleteDC(dc);
            let _ = DeleteObject(info.hbmColor);
            let _ = DeleteObject(info.hbmMask);
        }
        let _ = DestroyIcon(icon[0]);
        out
    }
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

fn read_hardware() -> Hardware {
    use winreg::enums::HKEY_LOCAL_MACHINE;
    use winreg::RegKey;
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let mut gpus: Vec<Gpu> = Vec::new();
    // The "display adapters" device class. Each numbered subkey is one installed adapter.
    if let Ok(class) = hklm.open_subkey(r"SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}") {
        for sub in class.enum_keys().flatten().filter(|k| k.len() == 4 && k.chars().all(|c| c.is_ascii_digit())) {
            let Ok(key) = class.open_subkey(&sub) else { continue };
            let Ok(name) = key.get_value::<String, _>("DriverDesc") else { continue };
            let id = key.get_value::<String, _>("MatchingDeviceId").unwrap_or_default().to_lowercase();
            let vendor = if id.contains("ven_10de") {
                "nvidia"
            } else if id.contains("ven_1002") || id.contains("ven_1022") {
                "amd"
            } else if id.contains("ven_8086") {
                "intel"
            } else {
                "other"
            };
            if !gpus.iter().any(|g| g.name == name) {
                gpus.push(Gpu { name, vendor: vendor.to_string() });
            }
        }
    }
    let cpu = hklm
        .open_subkey(r"HARDWARE\DESCRIPTION\System\CentralProcessor\0")
        .and_then(|k| k.get_value::<String, _>("ProcessorNameString"))
        .map(|s| s.split_whitespace().collect::<Vec<_>>().join(" "))
        .unwrap_or_default();
    let gpu = ["nvidia", "amd", "intel"].iter().find_map(|v| gpus.iter().find(|g| g.vendor == *v).cloned());
    let encoder = match gpu.as_ref().map(|g| g.vendor.as_str()) {
        Some("nvidia") => "nvenc",
        Some("amd") => "amf",
        Some("intel") => "qsv",
        _ => "x264",
    };
    Hardware { gpus, cpu, gpu, encoder: encoder.to_string(), windows_build: windows_build() }
}

pub fn gpu_key() -> String {
    static KEY: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    KEY.get_or_init(|| {
        use winreg::enums::HKEY_LOCAL_MACHINE;
        use winreg::RegKey;
        let mut cards: Vec<String> = Vec::new();
        if let Ok(class) = RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey(r"SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}") {
            for sub in class.enum_keys().flatten().filter(|k| k.len() == 4 && k.chars().all(|c| c.is_ascii_digit())) {
                let Ok(key) = class.open_subkey(&sub) else { continue };
                let Ok(name) = key.get_value::<String, _>("DriverDesc") else { continue };
                cards.push(format!("{name} {}", key.get_value::<String, _>("DriverVersion").unwrap_or_default()));
            }
        }
        cards.sort();
        cards.dedup();
        cards.join("; ")
    })
    .clone()
}

/// The Windows build number (19045 = Windows 10 22H2, 22000 and up = Windows 11), 0 if unknown.
pub fn windows_build() -> u32 {
    static BUILD: std::sync::OnceLock<u32> = std::sync::OnceLock::new();
    *BUILD.get_or_init(|| {
        use winreg::enums::HKEY_LOCAL_MACHINE;
        use winreg::RegKey;
        RegKey::predef(HKEY_LOCAL_MACHINE)
            .open_subkey(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion")
            .and_then(|k| k.get_value::<String, _>("CurrentBuildNumber"))
            .ok()
            .and_then(|v| v.trim().parse().ok())
            .unwrap_or(0)
    })
}

// Glint's window has no title bar of its own (`decorations(false)`), but it is
// still an ordinary resizable window to Windows. On some messages the default
// window procedure repaints the non-client area with the classic themed
// caption (the look of a Windows 7 "Basic" window): it flashed
// for a few milliseconds while resizing the window fast. The two undocumented
// messages UxTheme sends to draw that caption and frame are swallowed here,
// and WM_NCACTIVATE is passed on with lParam -1, which tells the default
// procedure not to repaint the non-client area. Both are what other
// frameless windows do (Chromium among them). The window's own subclass
// (tao's) still sees every other message unchanged.

#[link(name = "comctl32")]
extern "system" {
    fn SetWindowSubclass(hwnd: isize, proc_: unsafe extern "system" fn(isize, u32, usize, isize, usize, usize) -> isize, id: usize, data: usize) -> i32;
    fn DefSubclassProc(hwnd: isize, msg: u32, wparam: usize, lparam: isize) -> isize;
}

const WM_NCACTIVATE: u32 = 0x0086;
const WM_NCUAHDRAWCAPTION: u32 = 0x00AE;
const WM_NCUAHDRAWFRAME: u32 = 0x00AF;

pub fn frame_message(msg: u32, lparam: isize) -> (Option<isize>, isize) {
    match msg {
        WM_NCUAHDRAWCAPTION | WM_NCUAHDRAWFRAME => (Some(0), lparam),
        WM_NCACTIVATE => (None, -1),
        _ => (None, lparam),
    }
}

unsafe extern "system" fn frame_proc(hwnd: isize, msg: u32, wparam: usize, lparam: isize, _id: usize, _data: usize) -> isize {
    match frame_message(msg, lparam) {
        (Some(result), _) => result,
        (None, lparam) => DefSubclassProc(hwnd, msg, wparam, lparam),
    }
}

/// Shows a window over the others and leaves the focus where it is.
pub fn show_quietly(hwnd: isize) {
    use windows::Win32::UI::WindowsAndMessaging::{SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW};
    let _ = unsafe { SetWindowPos(HWND(hwnd as *mut c_void), HWND_TOPMOST, 0, 0, 0, 0, SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW) };
}

/// Keep the classic caption from flashing on window `hwnd`. Must run on the thread that owns
/// the window (the event loop's). False if Windows refused the subclass.
pub fn calm_frame(hwnd: isize) -> bool {
    unsafe { SetWindowSubclass(hwnd, frame_proc, 0x676c_696e, 0) != 0 }
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_processor_time_of_helpers_counts_new_ones_and_loses_nothing_when_one_ends() {
        let t0 = std::time::Instant::now();
        let at = |s: u64| t0 + std::time::Duration::from_secs(s);
        let times = |l: &[(u32, f64)]| l.iter().copied().collect::<std::collections::HashMap<_, _>>();
        let mut last = None;
        assert_eq!(cores_used(&mut last, at(0), times(&[(1, 50.0), (2, 7.0)])), 0.0);
        assert_eq!(cores_used(&mut last, at(1), times(&[(1, 50.5), (2, 7.25)])), 0.75);
        assert_eq!(cores_used(&mut last, at(3), times(&[(2, 8.25), (3, 1.0)])), 1.0, "one ended, one began");
        assert_eq!(cores_used(&mut last, at(4), times(&[(2, 0.5)])), 0.5, "another program with the number of an old one");
    }
}
