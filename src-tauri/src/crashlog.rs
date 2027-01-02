use crate::util;
use std::path::PathBuf;

fn running_file() -> PathBuf {
    util::data_dir().join("running")
}

pub fn install() {
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        util::log(&format!("panic: thread {}: {info}", std::thread::current().name().unwrap_or("without a name")));
        if std::thread::current().name() == Some("main") {
            crate::update::crashed();
        }
        default(info);
    }));
    #[cfg(windows)]
    unsafe {
        windows::Win32::System::Diagnostics::Debug::SetUnhandledExceptionFilter(Some(on_exception));
    }
}

#[cfg(windows)]
unsafe extern "system" fn on_exception(info: *const windows::Win32::System::Diagnostics::Debug::EXCEPTION_POINTERS) -> i32 {
    // EXCEPTION_CONTINUE_SEARCH: Windows Error Reporting still gets the crash after this line is written.
    const CONTINUE_SEARCH: i32 = 0;
    if let Some(record) = info.as_ref().and_then(|i| i.ExceptionRecord.as_ref()) {
        util::log(&format!("crash: exception {:#010X} in {}", record.ExceptionCode.0, place_of(record.ExceptionAddress as usize)));
    }
    crate::update::crashed();
    CONTINUE_SEARCH
}

#[cfg(windows)]
fn place_of(address: usize) -> String {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::HMODULE;
    use windows::Win32::System::LibraryLoader::{GetModuleFileNameW, GetModuleHandleExW, GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS, GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT};
    let mut module = HMODULE::default();
    let mut name = [0u16; 512];
    let len = unsafe {
        let found = GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT, PCWSTR(address as *const u16), &mut module).is_ok();
        if found { GetModuleFileNameW(module, &mut name) as usize } else { 0 }
    };
    let path = String::from_utf16_lossy(&name[..len]);
    match path.rsplit('\\').next().filter(|n| !n.is_empty()) {
        Some(file) => format!("{file}+{:#x}", address - module.0 as usize),
        None => format!("no module, at {address:#x}"),
    }
}

/// What ended the last run, as far as the times tell. `sign`: its last line in the log. `signed_in`: since when this
/// user is signed in. Both in seconds since 1970.
fn ended_by(sign: Option<u64>, signed_in: Option<u64>) -> &'static str {
    match (sign, signed_in) {
        (Some(sign), Some(signed_in)) if signed_in > sign => "the PC was restarted, switched off or signed out since, and Windows gave Glint no notice",
        (Some(_), Some(_)) => "Windows ran on, so Glint itself ended: a crash, or something closed it by force",
        _ => "a crash, a kill, or the PC lost power",
    }
}

#[cfg(windows)]
fn signed_in() -> Option<u64> {
    // Both start at sign-in. Explorer can be started again later, so the older one counts.
    let procs = crate::win::process_names();
    let of = |name: &str| procs.iter().filter(|p| p.2.eq_ignore_ascii_case(name)).map(|p| crate::procaudio::started(p.0)).filter(|t| *t > 0).max();
    // 100 ns steps since 1601.
    [of("sihost.exe"), of("explorer.exe")].into_iter().flatten().min().map(|t| (t / 10_000_000).saturating_sub(11_644_473_600))
}

#[cfg(not(windows))]
fn signed_in() -> Option<u64> {
    None
}

pub fn started() {
    if running_file().exists() {
        let written = std::fs::metadata(util::data_dir().join("glint.log")).and_then(|m| m.modified()).ok();
        let sign = written.and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs());
        util::log(&format!("start: the last run did not close normally ({}); a \"crash:\" or \"panic:\" line above names the cause when Glint saw it", ended_by(sign, signed_in())));
    }
    let _ = std::fs::write(running_file(), std::process::id().to_string());
}

pub fn closed() {
    util::log("exit: closed normally");
    crate::update::closed(crate::session::ending());
    let _ = std::fs::remove_file(running_file());
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_times_tell_a_restart_from_a_crash() {
        assert!(super::ended_by(Some(1000), Some(1500)).contains("the PC was restarted"));
        assert!(super::ended_by(Some(1500), Some(1000)).contains("Windows ran on"));
        assert!(super::ended_by(None, Some(1)).contains("or the PC lost power") && super::ended_by(Some(1), None).contains("or the PC lost power"));
    }

    #[cfg(windows)]
    #[test]
    fn the_sign_in_is_in_the_past_and_not_years_ago() {
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs();
        if let Some(t) = super::signed_in() {
            assert!(t <= now && now - t < 400 * 86_400, "{t} of {now}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn an_address_names_its_module() {
        use windows::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress};
        let at = unsafe { GetProcAddress(GetModuleHandleW(windows::core::w!("kernel32.dll")).unwrap(), windows::core::s!("GetTickCount")).unwrap() as usize };
        let place = super::place_of(at).to_lowercase();
        assert!(place.starts_with("kernel32.dll+0x"), "{place}");
        assert!(super::place_of(8).starts_with("no module"));
    }
}
