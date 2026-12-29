use super::*;
use std::ffi::c_void;
use windows::core::{HSTRING, PCWSTR};
use windows::Win32::Foundation::{HANDLE, HWND};
use windows::Win32::Security::Cryptography::{szOID_ORGANIZATION_NAME, CertGetNameStringW, CERT_NAME_ATTR_TYPE};
use windows::Win32::Security::WinTrust::*;

/// Microsoft replaces its WebView2 installer without notice, so no checksum of it can be known here.
pub fn by_microsoft(file: &Path) -> Result<(), String> {
    match signer(file) {
        Ok(name) if name == "Microsoft Corporation" => Ok(()),
        Ok(name) => Err(format!("signed by \"{name}\", not by Microsoft")),
        Err(e) => Err(e),
    }
}

fn signer(file: &Path) -> Result<String, String> {
    let path = HSTRING::from(file.as_os_str());
    let mut of = WINTRUST_FILE_INFO { cbStruct: std::mem::size_of::<WINTRUST_FILE_INFO>() as u32, pcwszFilePath: PCWSTR(path.as_ptr()), ..Default::default() };
    let mut data = WINTRUST_DATA {
        cbStruct: std::mem::size_of::<WINTRUST_DATA>() as u32,
        dwUIChoice: WTD_UI_NONE,
        fdwRevocationChecks: WTD_REVOKE_NONE,
        dwUnionChoice: WTD_CHOICE_FILE,
        Anonymous: WINTRUST_DATA_0 { pFile: &mut of },
        dwStateAction: WTD_STATEACTION_VERIFY,
        ..Default::default()
    };
    let nobody = HWND(-1isize as *mut c_void);
    let mut action = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    unsafe {
        let trusted = WinVerifyTrust(nobody, &mut action, &mut data as *mut _ as *mut c_void);
        let name = if trusted == 0 { organisation(data.hWVTStateData) } else { None };
        data.dwStateAction = WTD_STATEACTION_CLOSE;
        WinVerifyTrust(nobody, &mut action, &mut data as *mut _ as *mut c_void);
        if trusted != 0 {
            return Err(format!("Windows does not trust its signature (0x{:08X})", trusted as u32));
        }
        name.ok_or("its signature names nobody".into())
    }
}

unsafe fn organisation(state: HANDLE) -> Option<String> {
    let found = WTHelperProvDataFromStateData(state);
    found.as_ref()?;
    let signer = WTHelperGetProvSignerFromChain(found, 0, false, 0);
    signer.as_ref()?;
    let cert = WTHelperGetProvCertFromChain(signer, 0).as_ref()?.pCert;
    let mut name = [0u16; 256];
    let n = CertGetNameStringW(cert, CERT_NAME_ATTR_TYPE, 0, Some(szOID_ORGANIZATION_NAME.0 as *const c_void), Some(&mut name)) as usize;
    Some(String::from_utf16_lossy(&name[..n.saturating_sub(1)]))
}
