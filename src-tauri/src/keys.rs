#[cfg(windows)]
use std::mem::size_of;
use std::sync::mpsc::Receiver;
use std::time::Duration;
#[cfg(windows)]
use windows::Win32::UI::Input::KeyboardAndMouse::{SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP, KEYEVENTF_SCANCODE, VIRTUAL_KEY};

#[cfg(windows)]
fn key(vk: u16, up: bool) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT { wVk: VIRTUAL_KEY(vk), wScan: 0, dwFlags: if up { KEYEVENTF_KEYUP } else { KEYBD_EVENT_FLAGS(0) }, time: 0, dwExtraInfo: 0 },
        },
    }
}

#[cfg(windows)]
pub fn tap(vk: u16, mods: &[u16]) {
    let mut seq: Vec<INPUT> = mods.iter().map(|m| key(*m, false)).collect();
    seq.push(key(vk, false));
    seq.push(key(vk, true));
    seq.extend(mods.iter().rev().map(|m| key(*m, true)));
    for input in seq {
        unsafe { SendInput(&[input], size_of::<INPUT>() as i32) };
        std::thread::sleep(Duration::from_millis(25));
    }
}

#[cfg(windows)]
pub fn tap_scan(scan: u16) {
    for up in [false, true] {
        let flags = if up { KEYEVENTF_SCANCODE | KEYEVENTF_KEYUP } else { KEYEVENTF_SCANCODE };
        let input = INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(0), wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: 0 } } };
        unsafe { SendInput(&[input], size_of::<INPUT>() as i32) };
        std::thread::sleep(Duration::from_millis(25));
    }
}

#[cfg(not(windows))]
pub fn tap(vk: u16, mods: &[u16]) {
    use x11rb::connection::Connection;
    use x11rb::protocol::xtest::ConnectionExt as _;
    let Ok((conn, screen)) = x11rb::connect(None) else { return };
    let Some(root) = conn.setup().roots.get(screen).map(|s| s.root) else { return };
    let code = |v: u16| crate::hotkeys::linux_keycode(v as u32).map(|c| (c + 8) as u8);
    let mut seq: Vec<(u8, u8)> = mods.iter().filter_map(|m| code(*m)).map(|c| (2u8, c)).collect();
    if let Some(c) = code(vk) {
        seq.push((2, c));
        seq.push((3, c));
    }
    seq.extend(mods.iter().rev().filter_map(|m| code(*m)).map(|c| (3u8, c)));
    for (kind, c) in seq {
        let _ = conn.xtest_fake_input(kind, c, 0, root, 0, 0, 0);
        let _ = conn.flush();
        std::thread::sleep(Duration::from_millis(25));
    }
}

#[cfg(windows)]
fn hold(vk: u16, ms: u64) {
    unsafe { SendInput(&[key(vk, false)], size_of::<INPUT>() as i32) };
    std::thread::sleep(Duration::from_millis(ms));
    unsafe { SendInput(&[key(vk, true)], size_of::<INPUT>() as i32) };
}

pub fn self_test(report: &str) {
    use crate::settings::Keybind;
    let binds = vec![
        Keybind { id: "plain".into(), key: "F13".into(), seconds: 30, ..Default::default() },
        Keybind { id: "shift".into(), key: "F13".into(), shift: true, seconds: 600, ..Default::default() },
        Keybind { id: "ctrl-alt".into(), key: "F13".into(), ctrl: true, alt: true, action: "toggle".into(), ..Default::default() },
        Keybind { id: "plain-again".into(), key: "F13".into(), action: "tray".into(), ..Default::default() },
        Keybind { id: "both".into(), key: "F14".into(), hold_action: "record".into(), ..Default::default() },
        Keybind { id: "minus".into(), key: "Minus".into(), action: "tray".into(), ..Default::default() },
        Keybind { id: "equal".into(), key: "Equal".into(), action: "tray".into(), ..Default::default() },
    ];
    crate::hotkeys::set_binds(&binds);
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    crate::hotkeys::start(tx);
    std::thread::sleep(Duration::from_millis(400));

    let recv = |rx: &Receiver<String>| loop {
        match rx.recv_timeout(Duration::from_millis(800)) {
            Ok(m) if m.starts_with('!') || m.starts_with("up:") => continue,
            Ok(m) => break m,
            Err(_) => break "<none>".to_string(),
        }
    };
    let cases: [(&str, &[u16], &str); 5] = [
        ("F13", &[], "plain"),
        ("Shift+F13", &[0x10], "shift"),
        ("Ctrl+F13 (unbound, falls back)", &[0x11], "plain"),
        ("Ctrl+Alt+F13", &[0x11, 0x12], "ctrl-alt"),
        ("Ctrl+Shift+F13 (most specific wins)", &[0x11, 0x10], "shift"),
    ];
    let mut results = Vec::new();
    for (name, mods, expect) in cases {
        tap(0x7C, mods);
        let got = recv(&rx);
        results.push(serde_json::json!({ "press": name, "expected": expect, "got": got, "ok": got == expect }));
    }
    #[cfg(windows)]
    for (name, scan, expect) in [("physical Minus key (scancode 0x0C)", 0x0Cu16, "minus"), ("physical Equal key (scancode 0x0D)", 0x0D, "equal")] {
        tap_scan(scan);
        let got = recv(&rx);
        results.push(serde_json::json!({ "press": name, "expected": expect, "got": got, "ok": got == expect }));
    }
    #[cfg(windows)]
    for (name, ms, expect) in [("F14 tapped", 80, "both"), ("F14 held", 900, "held:both")] {
        hold(0x7D, ms);
        let got = recv(&rx);
        let nothing_more = recv(&rx) == "<none>";
        results.push(serde_json::json!({ "press": name, "expected": expect, "got": got, "ok": got == expect && nothing_more }));
    }
    crate::hotkeys::suspend(true);
    tap(0x7C, &[]);
    let got = recv(&rx);
    results.push(serde_json::json!({ "press": "F13 while suspended", "expected": "<none>", "got": got, "ok": got == "<none>" }));
    let lines: Vec<String> = results.iter().map(|r| format!("{} {}: expected {}, got {}", if r["ok"] == true { "PASS" } else { "FAIL" }, r["press"], r["expected"], r["got"])).collect();
    let _ = std::fs::write(report, lines.join("\n"));
}
