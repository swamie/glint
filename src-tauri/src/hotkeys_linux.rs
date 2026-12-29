use std::io::Read;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Sender;
use std::sync::Mutex;
use std::time::Duration;

static BACKEND: Mutex<&'static str> = Mutex::new("");

pub fn backend() -> &'static str {
    *BACKEND.lock().unwrap_or_else(|e| e.into_inner())
}

/// A Linux key code (linux/input-event-codes.h) as the Windows virtual-key code Glint's keybinds use.
pub fn vk_from_evdev(code: u16) -> Option<u32> {
    const LETTERS: [(u16, u8); 26] = [
        (16, b'Q'), (17, b'W'), (18, b'E'), (19, b'R'), (20, b'T'), (21, b'Y'), (22, b'U'), (23, b'I'), (24, b'O'), (25, b'P'), (30, b'A'), (31, b'S'), (32, b'D'),
        (33, b'F'), (34, b'G'), (35, b'H'), (36, b'J'), (37, b'K'), (38, b'L'), (44, b'Z'), (45, b'X'), (46, b'C'), (47, b'V'), (48, b'B'), (49, b'N'), (50, b'M'),
    ];
    if let Some((_, c)) = LETTERS.iter().find(|(k, _)| *k == code) {
        return Some(*c as u32);
    }
    Some(match code {
        59..=68 => 0x70 + (code as u32 - 59),
        87 => 0x7A,
        88 => 0x7B,
        183..=194 => 0x7C + (code as u32 - 183),
        2..=10 => 0x31 + (code as u32 - 2),
        11 => 0x30,
        82 => 0x60,
        79..=81 => 0x61 + (code as u32 - 79),
        75..=77 => 0x64 + (code as u32 - 75),
        71..=73 => 0x67 + (code as u32 - 71),
        55 => 0x6A,
        78 => 0x6B,
        74 => 0x6D,
        83 => 0x6E,
        98 => 0x6F,
        110 => 0x2D,
        111 => 0x2E,
        102 => 0x24,
        107 => 0x23,
        104 => 0x21,
        109 => 0x22,
        105 => 0x25,
        103 => 0x26,
        106 => 0x27,
        108 => 0x28,
        41 => 0xC0,
        12 => 0xBD,
        13 => 0xBB,
        26 => 0xDB,
        27 => 0xDD,
        43 => 0xDC,
        39 => 0xBA,
        40 => 0xDE,
        51 => 0xBC,
        52 => 0xBE,
        53 => 0xBF,
        57 => 0x20,
        15 => 0x09,
        28 | 96 => 0x0D,
        14 => 0x08,
        58 => 0x14,
        99 => 0x2C,
        70 => 0x91,
        119 => 0x13,
        29 => 0xA2,
        97 => 0xA3,
        42 => 0xA0,
        54 => 0xA1,
        56 => 0xA4,
        100 => 0xA5,
        125 => 0x5B,
        126 => 0x5C,
        _ => return None,
    })
}

pub fn evdev_from_vk(vk: u32) -> Option<u16> {
    let vk = match vk {
        0x11 => 0xA2,
        0x10 => 0xA0,
        0x12 => 0xA4,
        v => v,
    };
    (1..=255u16).find(|c| vk_from_evdev(*c) == Some(vk))
}

fn keyboards() -> Vec<std::path::PathBuf> {
    let mut out = Vec::new();
    for e in std::fs::read_dir("/dev/input").into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if !name.starts_with("event") {
            continue;
        }
        // The keys a device has, as the kernel lists them (hex words, the last one holds keys 0..63).
        // A keyboard has the letter row; a mouse, a gamepad or a power button does not.
        let caps = std::fs::read_to_string(format!("/sys/class/input/{name}/device/capabilities/key")).unwrap_or_default();
        let low = caps.split_whitespace().last().and_then(|w| u64::from_str_radix(w, 16).ok()).unwrap_or(0);
        let has = |key: u32| low >> key & 1 == 1;
        if has(16) && has(30) && has(44) {
            out.push(e.path());
        }
    }
    out.sort();
    out
}

fn evdev_readable() -> bool {
    let k = keyboards();
    !k.is_empty() && k.iter().any(|p| std::fs::File::open(p).is_ok())
}

fn read_keyboard(path: std::path::PathBuf, gone: std::sync::Arc<Mutex<Vec<std::path::PathBuf>>>) {
    let Ok(mut f) = std::fs::File::open(&path) else {
        gone.lock().unwrap().retain(|p| *p != path);
        return;
    };
    // struct input_event on 64-bit Linux: a 16-byte time, then type (u16), code (u16), value (i32).
    let mut ev = [0u8; 24];
    while f.read_exact(&mut ev).is_ok() {
        let kind = u16::from_ne_bytes([ev[16], ev[17]]);
        let code = u16::from_ne_bytes([ev[18], ev[19]]);
        let value = i32::from_ne_bytes([ev[20], ev[21], ev[22], ev[23]]);
        // EV_KEY: 1 = pressed, 0 = released, 2 = the kernel's own repeat (ignored: `on_key` has its own rule).
        if kind == 1 && value != 2 {
            if let Some(vk) = vk_from_evdev(code) {
                super::on_key(vk, value == 1);
            }
        }
    }
    gone.lock().unwrap().retain(|p| *p != path);
}

fn run_evdev() {
    let open: std::sync::Arc<Mutex<Vec<std::path::PathBuf>>> = Default::default();
    let mut ticks = 0u32;
    loop {
        for path in keyboards() {
            if open.lock().unwrap().contains(&path) {
                continue;
            }
            open.lock().unwrap().push(path.clone());
            let gone = open.clone();
            let _ = std::thread::Builder::new().name("hotkeys-evdev".into()).spawn(move || read_keyboard(path, gone));
        }
        std::thread::sleep(Duration::from_secs(3));
        ticks += 1;
        if ticks % 600 == 0 {
            crate::util::log(&format!("hotkeys: alive, {} key events seen", super::EVENTS.load(Ordering::Relaxed)));
        }
    }
}

fn run_x11() -> Result<(), String> {
    use x11rb::connection::Connection;
    use x11rb::protocol::xinput::{self, ConnectionExt as _};
    use x11rb::protocol::Event;
    let (conn, screen) = x11rb::connect(None).map_err(|e| e.to_string())?;
    let root = conn.setup().roots.get(screen).ok_or("no screen")?.root;
    conn.xinput_xi_query_version(2, 2).map_err(|e| e.to_string())?.reply().map_err(|e| format!("XInput 2 is missing ({e})"))?;
    let mask = xinput::EventMask { deviceid: 1, mask: vec![xinput::XIEventMask::RAW_KEY_PRESS | xinput::XIEventMask::RAW_KEY_RELEASE] };
    conn.xinput_xi_select_events(root, &[mask]).map_err(|e| e.to_string())?.check().map_err(|e| e.to_string())?;
    conn.flush().map_err(|e| e.to_string())?;
    crate::util::log("hotkeys: listening to the X server's raw key events");
    *BACKEND.lock().unwrap() = "x11";
    loop {
        match conn.wait_for_event().map_err(|e| e.to_string())? {
            // An X key code is the Linux key code plus 8.
            Event::XinputRawKeyPress(e) => {
                if let Some(vk) = (e.detail as u16).checked_sub(8).and_then(vk_from_evdev) {
                    super::on_key(vk, true);
                }
            }
            Event::XinputRawKeyRelease(e) => {
                if let Some(vk) = (e.detail as u16).checked_sub(8).and_then(vk_from_evdev) {
                    super::on_key(vk, false);
                }
            }
            _ => {}
        }
    }
}

/// A keybind as the portal's "preferred trigger" (the XDG shortcuts syntax): "CTRL+SHIFT+F8".
fn trigger(b: &super::Bind) -> Option<String> {
    let code = evdev_from_vk(b.vk)?;
    let key = match code {
        59..=68 => format!("F{}", code - 58),
        87 => "F11".into(),
        88 => "F12".into(),
        183..=194 => format!("F{}", code - 170),
        _ if (b.vk as u8).is_ascii_alphanumeric() && b.vk < 0x5B => (b.vk as u8 as char).to_ascii_lowercase().to_string(),
        110 => "Insert".into(),
        111 => "Delete".into(),
        102 => "Home".into(),
        107 => "End".into(),
        104 => "Page_Up".into(),
        109 => "Page_Down".into(),
        99 => "Print".into(),
        119 => "Pause".into(),
        70 => "Scroll_Lock".into(),
        // Punctuation and the like, by their X keysym names ("[" is "bracketleft").
        12 => "minus".into(),
        13 => "equal".into(),
        26 => "bracketleft".into(),
        27 => "bracketright".into(),
        39 => "semicolon".into(),
        40 => "apostrophe".into(),
        41 => "grave".into(),
        43 => "backslash".into(),
        51 => "comma".into(),
        52 => "period".into(),
        53 => "slash".into(),
        57 => "space".into(),
        15 => "Tab".into(),
        103 => "Up".into(),
        108 => "Down".into(),
        105 => "Left".into(),
        106 => "Right".into(),
        82 => "KP_0".into(),
        79 => "KP_1".into(),
        80 => "KP_2".into(),
        81 => "KP_3".into(),
        75 => "KP_4".into(),
        76 => "KP_5".into(),
        77 => "KP_6".into(),
        71 => "KP_7".into(),
        72 => "KP_8".into(),
        73 => "KP_9".into(),
        55 => "KP_Multiply".into(),
        74 => "KP_Subtract".into(),
        78 => "KP_Add".into(),
        83 => "KP_Decimal".into(),
        98 => "KP_Divide".into(),
        96 => "KP_Enter".into(),
        _ => return None,
    };
    let mut t = String::new();
    for (bit, name) in [(super::M_CTRL, "CTRL+"), (super::M_ALT, "ALT+"), (super::M_SHIFT, "SHIFT+"), (super::M_WIN, "LOGO+")] {
        if b.mods & bit != 0 {
            t += name;
        }
    }
    Some(t + &key)
}

static REBIND: AtomicBool = AtomicBool::new(false);

pub fn binds_changed() {
    REBIND.store(true, Ordering::SeqCst);
}

fn run_portal(tx: Sender<String>) -> Result<(), String> {
    use ashpd::desktop::global_shortcuts::{GlobalShortcuts, NewShortcut};
    use futures_util::StreamExt;
    tauri::async_runtime::block_on(async move {
        let portal = GlobalShortcuts::new().await.map_err(|e| format!("no GlobalShortcuts portal ({e})"))?;
        loop {
            REBIND.store(false, Ordering::SeqCst);
            let binds: Vec<super::Bind> = super::BINDS.lock().unwrap().clone();
            let session = portal.create_session().await.map_err(|e| format!("the portal refused a session ({e})"))?;
            let shortcuts: Vec<NewShortcut> = binds.iter().map(|b| NewShortcut::new(b.id.clone(), format!("Glint: {}", b.id)).preferred_trigger(trigger(b).as_deref())).collect();
            let bound = portal.bind_shortcuts(&session, &shortcuts, None).await.map_err(|e| format!("the portal refused the shortcuts ({e})"))?.response().map_err(|e| format!("the shortcuts were not confirmed ({e})"))?;
            crate::util::log(&format!("hotkeys: the desktop holds {} of {} shortcuts for Glint", bound.shortcuts().len(), binds.len()));
            *BACKEND.lock().unwrap() = "portal";
            let mut activated = portal.receive_activated().await.map_err(|e| e.to_string())?;
            loop {
                let next = tokio::time::timeout(Duration::from_millis(500), activated.next()).await;
                match next {
                    Ok(Some(a)) => {
                        if super::suspended() {
                            let _ = tx.send("!hotkeys: key ignored while a keybind is being edited".into());
                        } else {
                            let _ = tx.send(a.shortcut_id().to_string());
                        }
                    }
                    Ok(None) => return Err("the portal closed the session".to_string()),
                    Err(_) => {
                        if REBIND.load(Ordering::SeqCst) {
                            break;
                        }
                    }
                }
            }
            let _ = session.close().await;
        }
    })
}

pub fn start(tx: Sender<String>) {
    if !super::listen(tx.clone()) {
        return;
    }
    let _ = std::thread::Builder::new().name("hotkeys".into()).spawn(move || {
        let forced = std::env::var("GLINT_HOTKEYS").unwrap_or_default();
        let wayland = crate::plat::wayland();
        let kde = std::env::var("XDG_CURRENT_DESKTOP").unwrap_or_default().to_uppercase().contains("KDE");
        let order: Vec<&str> = match forced.as_str() {
            "evdev" => vec!["evdev"],
            "x11" => vec!["x11"],
            "portal" => vec!["portal"],
            _ if !wayland => vec!["evdev", "x11"],
            // KDE Plasma lets X11 programs hear only some keys while another window is in front
            // (function keys yes, "[" or letters no), so a keybind could silently type into the
            // game instead of clipping. The desktop's own shortcuts hear every key.
            _ if kde => vec!["evdev", "portal", "x11"],
            _ => vec!["evdev", "portal", "x11"],
        };
        for way in order {
            match way {
                "evdev" => {
                    if evdev_readable() {
                        crate::util::log("hotkeys: reading the keyboards directly (evdev)");
                        *BACKEND.lock().unwrap() = "evdev";
                        run_evdev();
                    } else if forced == "evdev" {
                        crate::util::log("hotkeys: the keyboards cannot be read (/dev/input/event*): add this user to the input group and log in again");
                    }
                }
                "x11" if crate::plat::x11() => {
                    if let Err(e) = run_x11() {
                        crate::util::log(&format!("hotkeys: the X server's key events are not available ({e})"));
                    }
                }
                "portal" => {
                    if let Err(e) = run_portal(tx.clone()) {
                        crate::util::log(&format!("hotkeys: the desktop's global shortcuts are not available ({e})"));
                    }
                }
                _ => {}
            }
        }
        *BACKEND.lock().unwrap() = "";
        crate::util::log("hotkeys: no way to hear keys while Glint's window is not in front. Add this user to the input group (Bazzite: ujust add-user-to-input-group) and log in again");
    });
}

#[cfg(test)]
mod tests {
    use super::super::{Bind, M_CTRL};

    fn t(vk: u32, mods: u8) -> Option<String> {
        super::trigger(&Bind { vk, mods, id: "clip".into(), clip: true, when_held: false })
    }

    #[test]
    fn portal_triggers_name_every_common_key() {
        assert_eq!(t(0xDB, 0).as_deref(), Some("bracketleft"));
        assert_eq!(t(0xDD, 0).as_deref(), Some("bracketright"));
        assert_eq!(t(0x77, 0).as_deref(), Some("F8"));
        assert_eq!(t(0x43, M_CTRL).as_deref(), Some("CTRL+c"));
        assert_eq!(t(0x61, 0).as_deref(), Some("KP_1"));
        assert_eq!(t(0xBC, 0).as_deref(), Some("comma"));
    }
}
