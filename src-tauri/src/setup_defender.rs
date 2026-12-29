use super::*;
use std::ffi::c_void;
use windows::core::{BSTR, HSTRING, PCWSTR, VARIANT};

pub const ADD_FLAG: &str = "--defender-add";
pub const REMOVE_FLAG: &str = "--defender-remove";
pub const REG_VALUE: &str = "DefenderExclusion";

const EXIT_OK: u32 = 0;
const EXIT_REFUSED: u32 = 2;
const EXIT_WMI: u32 = 3;

pub const MANUAL_ADD: &str = "To add it yourself: open Windows Security, go to Virus & threat protection, Manage settings, Exclusions, Add or remove exclusions, then Add an exclusion, Folder, and choose the Glint folder.";
pub const MANUAL_REMOVE: &str = "To remove it yourself: open Windows Security, go to Virus & threat protection, Manage settings, Exclusions, Add or remove exclusions, and remove the Glint folder.";

#[derive(Debug, PartialEq, Eq)]
pub enum Failure {
    Declined,
    Refused,
    Defender,
    Start(String),
}

impl Failure {
    pub fn text(&self, adding: bool) -> String {
        let why = match (self, adding) {
            (Failure::Declined, true) => tr("The Microsoft Defender exclusion was not added because administrator permission was not given."),
            (Failure::Declined, false) => tr("The Microsoft Defender exclusion was not removed because administrator permission was not given."),
            (Failure::Refused, true) => tr("The Microsoft Defender exclusion was not added because the folder is not a Glint program folder."),
            (Failure::Refused, false) => tr("The Microsoft Defender exclusion was not removed because the folder is not a Glint program folder."),
            (Failure::Defender, true) => tr("The Microsoft Defender exclusion was not added. Defender did not accept it (another antivirus may be in charge, or a policy blocks it)."),
            (Failure::Defender, false) => tr("The Microsoft Defender exclusion was not removed. Defender did not accept it (another antivirus may be in charge, or a policy blocks it)."),
            (Failure::Start(e), true) => trf("The Microsoft Defender exclusion was not added ({e}).", &[("e", e)]),
            (Failure::Start(e), false) => trf("The Microsoft Defender exclusion was not removed ({e}).", &[("e", e)]),
        };
        format!("{why} {}", tr(if adding { MANUAL_ADD } else { MANUAL_REMOVE }))
    }
}

fn norm(p: &Path) -> String {
    p.to_string_lossy().replace('/', "\\").trim_end_matches('\\').to_lowercase()
}

fn protected_folders() -> Vec<PathBuf> {
    use windows::Win32::UI::Shell::{FOLDERID_Desktop, FOLDERID_Documents, FOLDERID_Downloads, FOLDERID_Videos};
    let mut v: Vec<PathBuf> = ["SystemRoot", "windir", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "ProgramData", "TEMP", "TMP", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "PUBLIC"]
        .iter()
        .filter_map(std::env::var_os)
        .map(PathBuf::from)
        .collect();
    for id in [&FOLDERID_Desktop, &FOLDERID_Documents, &FOLDERID_Downloads, &FOLDERID_Videos] {
        v.extend(known_folder(id));
    }
    v.push(std::env::temp_dir());
    v.into_iter().filter(|p| !p.as_os_str().is_empty()).collect()
}

pub fn check_folder(dir: &Path, allowed: &[String], only_glint: bool) -> Result<(), String> {
    let n = norm(dir);
    let b = n.as_bytes();
    if !(b.len() > 3 && b[1] == b':' && b[2] == b'\\' && b[0].is_ascii_alphabetic()) {
        return Err(format!("not a full folder path on a drive: {}", dir.display()));
    }
    if n.contains("\\..") || n.contains("\\.\\") || n.contains(['*', '?', '"', '<', '>', '|']) {
        return Err(format!("not a plain folder path: {}", dir.display()));
    }
    let last = n.rsplit('\\').next().unwrap_or("");
    if !last.contains("glint") {
        return Err(format!("the folder's name does not say Glint: {}", dir.display()));
    }
    for p in protected_folders() {
        let pn = norm(&p);
        if pn.is_empty() {
            continue;
        }
        if n == pn || pn.starts_with(&format!("{n}\\")) {
            return Err(format!("{} is (or holds) a system or user folder ({})", dir.display(), p.display()));
        }
    }
    for inside_of in ["SystemRoot", "windir"].iter().filter_map(std::env::var_os).map(PathBuf::from).chain([std::env::temp_dir()]) {
        let pn = norm(&inside_of);
        if !pn.is_empty() && n.starts_with(&format!("{pn}\\")) {
            return Err(format!("{} is inside {}", dir.display(), inside_of.display()));
        }
    }
    if only_glint {
        let mut others = Vec::new();
        for e in fs::read_dir(dir).map_err(|e| format!("could not read {}: {e}", dir.display()))?.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if !(is_or_was_one_of(&name, &known_files()) || is_or_was_one_of(&name, allowed)) || !e.path().is_file() {
                others.push(name);
            }
        }
        if !others.is_empty() {
            return Err(format!("{} also holds other things ({}), so it is not excluded", dir.display(), others.join(", ")));
        }
    }
    Ok(())
}

pub fn elevated_main(adding: bool, dir: &Path, allowed: &[String]) -> i32 {
    let what = if adding { "add" } else { "remove" };
    log(&format!("[defender] {what} exclusion {}", dir.display()));
    if let Err(e) = check_folder(dir, allowed, adding) {
        log(&format!("      refused: {e}"));
        return EXIT_REFUSED as i32;
    }
    match unsafe { mp_preference(if adding { "Add" } else { "Remove" }, dir) } {
        Ok(()) => {
            log("      done");
            EXIT_OK as i32
        }
        Err(e) => {
            log(&format!("      Defender (WMI MSFT_MpPreference): {e}"));
            EXIT_WMI as i32
        }
    }
}

unsafe fn mp_preference(method: &str, dir: &Path) -> Result<(), String> {
    use windows::Win32::System::Com::*;
    use windows::Win32::System::Ole::{SafeArrayCreateVector, SafeArrayPutElement};
    use windows::Win32::System::Variant::{VT_ARRAY, VT_BSTR};
    use windows::Win32::System::Wmi::*;
    fn e(what: &'static str) -> impl Fn(windows::core::Error) -> String {
        move |err| format!("{what}: {} (0x{:08X})", err.message(), err.code().0 as u32)
    }
    let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    let _ = CoInitializeSecurity(windows::Win32::Security::PSECURITY_DESCRIPTOR::default(), -1, None, None, RPC_C_AUTHN_LEVEL_DEFAULT, RPC_C_IMP_LEVEL_IMPERSONATE, None, EOAC_NONE, None);
    let locator: IWbemLocator = CoCreateInstance(&WbemLocator, None, CLSCTX_INPROC_SERVER).map_err(e("WbemLocator"))?;
    let svc = locator.ConnectServer(&BSTR::from(r"ROOT\Microsoft\Windows\Defender"), &BSTR::new(), &BSTR::new(), &BSTR::new(), 0, &BSTR::new(), None).map_err(e("connect to Defender"))?;
    CoSetProxyBlanket(&svc, 10 , 0 , PCWSTR::null(), RPC_C_AUTHN_LEVEL_CALL, RPC_C_IMP_LEVEL_IMPERSONATE, None, EOAC_NONE).map_err(e("proxy security"))?;
    let class_name = BSTR::from("MSFT_MpPreference");
    let mut class = None;
    svc.GetObject(&class_name, WBEM_FLAG_RETURN_WBEM_COMPLETE, None, Some(&mut class), None).map_err(e("MSFT_MpPreference"))?;
    let class: IWbemClassObject = class.ok_or("MSFT_MpPreference: no class")?;
    let mut in_sig = None;
    class.GetMethod(&HSTRING::from(method), 0, &mut in_sig, std::ptr::null_mut()).map_err(e("method"))?;
    let in_sig: IWbemClassObject = in_sig.ok_or("no parameters")?;
    let params = in_sig.SpawnInstance(0).map_err(e("parameters"))?;
    // ExclusionPath is a string array: a VARIANT of VT_ARRAY | VT_BSTR holding one folder.
    let sa = SafeArrayCreateVector(VT_BSTR, 0, 1);
    if sa.is_null() {
        return Err("could not make the folder list".into());
    }
    let path = BSTR::from(dir.to_string_lossy().trim_end_matches('\\'));
    let idx = 0i32;
    // SafeArrayPutElement copies the string for a VT_BSTR array: it takes the BSTR's pointer itself.
    SafeArrayPutElement(sa, &idx, std::mem::transmute_copy::<BSTR, *const c_void>(&path)).map_err(e("folder list"))?;
    let mut list = VARIANT::new();
    {
        // VARIANT layout (oaidl.h): vt (u16) at 0, the value (here SAFEARRAY*) at 8 on 64-bit Windows.
        let raw = &mut list as *mut VARIANT as *mut u8;
        *(raw as *mut u16) = (VT_ARRAY.0 | VT_BSTR.0) as u16;
        *(raw.add(8) as *mut *mut SAFEARRAY) = sa;
    }
    params.Put(&HSTRING::from("ExclusionPath"), 0, &list, 0).map_err(e("ExclusionPath"))?;
    let mut out = None;
    svc.ExecMethod(&class_name, &BSTR::from(method), WBEM_FLAG_RETURN_WBEM_COMPLETE, None, &params, Some(&mut out), None).map_err(|err| format!("{method}: {} (0x{:08X})", err.message(), err.code().0 as u32))?;
    // Some versions answer with a ReturnValue; 0 is success. None (no value) is success too.
    if let Some(out) = out {
        let mut rv = VARIANT::new();
        if out.Get(&HSTRING::from("ReturnValue"), 0, &mut rv, None, None).is_ok() {
            if let Ok(code) = u32::try_from(&rv).or_else(|_| i32::try_from(&rv).map(|v| v as u32)) {
                if code != 0 {
                    return Err(format!("{method} answered {code}"));
                }
            }
        }
    }
    Ok(())
}

pub fn run_elevated(adding: bool, dir: &Path, allowed: &[String]) -> Result<(), Failure> {
    use windows::Win32::Foundation::{CloseHandle, ERROR_CANCELLED, WAIT_OBJECT_0};
    use windows::Win32::System::Threading::{GetExitCodeProcess, WaitForSingleObject, INFINITE};
    use windows::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW};
    let me = std::env::current_exe().map_err(|e| Failure::Start(e.to_string()))?;
    let mut args = format!("{} \"{}\"", if adding { ADD_FLAG } else { REMOVE_FLAG }, dir.to_string_lossy().trim_end_matches('\\'));
    if adding && !allowed.is_empty() {
        args.push_str(&format!(" --files \"{}\"", allowed.join("|")));
    }
    log(&format!("      asking for administrator permission: {} {args}", me.display()));
    let file = HSTRING::from(me.as_os_str());
    let params = HSTRING::from(args.as_str());
    let mut info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC,
        lpVerb: windows::core::w!("runas"),
        lpFile: PCWSTR(file.as_ptr()),
        lpParameters: PCWSTR(params.as_ptr()),
        nShow: 0,
        ..Default::default()
    };
    unsafe {
        if let Err(err) = ShellExecuteExW(&mut info) {
            if err.code() == ERROR_CANCELLED.to_hresult() {
                log("      administrator permission was not given");
                return Err(Failure::Declined);
            }
            log(&format!("      could not start the administrator copy: {}", err.message()));
            return Err(Failure::Start(err.message().to_string()));
        }
        if info.hProcess.is_invalid() {
            return Err(Failure::Start("no process".into()));
        }
        let waited = WaitForSingleObject(info.hProcess, INFINITE);
        let mut code = 1u32;
        let _ = GetExitCodeProcess(info.hProcess, &mut code);
        let _ = CloseHandle(info.hProcess);
        log(&format!("      administrator copy ended with {code}"));
        if waited != WAIT_OBJECT_0 {
            return Err(Failure::Start("it did not finish".into()));
        }
        match code {
            EXIT_OK => Ok(()),
            EXIT_REFUSED => Err(Failure::Refused),
            _ => Err(Failure::Defender),
        }
    }
}

pub fn open_settings() {
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    unsafe {
        ShellExecuteW(None, windows::core::w!("open"), windows::core::w!("windowsdefender://threatsettings"), PCWSTR::null(), PCWSTR::null(), SW_SHOWNORMAL);
    }
}

pub fn recorded(o: &Opts) -> Option<PathBuf> {
    use winreg::enums::HKEY_CURRENT_USER;
    let key = winreg::RegKey::predef(HKEY_CURRENT_USER).open_subkey(&o.places.uninstall_key).ok()?;
    let v: String = key.get_value(REG_VALUE).ok()?;
    let p = PathBuf::from(v);
    same_path(&p, &o.dir).then_some(p)
}

pub fn record(o: &Opts) {
    use winreg::enums::HKEY_CURRENT_USER;
    if let Ok((key, _)) = winreg::RegKey::predef(HKEY_CURRENT_USER).create_subkey(&o.places.uninstall_key) {
        let _ = key.set_value(REG_VALUE, &o.dir.to_string_lossy().trim_end_matches('\\').to_string());
    }
}
