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

pub fn started() {
    if running_file().exists() {
        util::log("start: the last run did not close normally (a crash, a kill, or the PC lost power); a \"crash:\" or \"panic:\" line above names the cause when Glint saw it");
    }
    let _ = std::fs::write(running_file(), std::process::id().to_string());
}

pub fn closed() {
    util::log("exit: closed normally");
    crate::update::closed(crate::session::ending());
    let _ = std::fs::remove_file(running_file());
}

#[cfg(all(test, windows))]
mod tests {
    #[test]
    fn an_address_names_its_module() {
        use windows::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress};
        let at = unsafe { GetProcAddress(GetModuleHandleW(windows::core::w!("kernel32.dll")).unwrap(), windows::core::s!("GetTickCount")).unwrap() as usize };
        let place = super::place_of(at).to_lowercase();
        assert!(place.starts_with("kernel32.dll+0x"), "{place}");
        assert!(super::place_of(8).starts_with("no module"));
    }
}
