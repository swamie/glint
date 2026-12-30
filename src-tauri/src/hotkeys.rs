//! A hook (not RegisterHotKey) lets several bindings share one key: F8 and
//! Shift+F8 are separate bindings, and the most specific match wins. Extra
//! held modifiers that belong to no binding (Ctrl while crouching) still fall
//! back to the plain key, and the key press is never swallowed from the game.
#[cfg(windows)]
use crate::presses::Buttons;
use crate::presses::{self, ClipPress, Presses, Timing};
use crate::settings::Keybind;
use std::collections::HashMap;
#[cfg(windows)]
use std::sync::atomic::AtomicBool;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
#[cfg(windows)]
use windows::Win32::Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, WPARAM};
#[cfg(windows)]
use windows::Win32::System::Threading::{GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_HIGHEST};
#[cfg(windows)]
use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, GetKeyboardLayout, MapVirtualKeyExW, MAPVK_VK_TO_VSC};
#[cfg(windows)]
use windows::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, GetForegroundWindow, GetMessageW, GetWindowThreadProcessId, SetTimer, SetWindowsHookExW, UnhookWindowsHookEx, HHOOK,
    KBDLLHOOKSTRUCT, LLKHF_EXTENDED, MSG, WH_KEYBOARD_LL, WM_KEYDOWN, WM_KEYUP, WM_SYSKEYDOWN, WM_SYSKEYUP, WM_TIMER,
};

const M_CTRL: u8 = 1;
const M_SHIFT: u8 = 2;
const M_ALT: u8 = 4;
const M_WIN: u8 = 8;

#[derive(Clone)]
struct Bind {
    vk: u32,
    mods: u8,
    id: String,
    clip: bool,
    when_held: bool,
}

struct KeyEvent {
    key: u32,
    vk: u32,
    down: bool,
    mods: u8,
    at: Instant,
    from_window: bool,
}

static BINDS: Mutex<Vec<Bind>> = Mutex::new(Vec::new());
static SUSPEND_UNTIL: Mutex<Option<Instant>> = Mutex::new(None);
static EVENTS: AtomicU64 = AtomicU64::new(0);
static DEBUG: OnceLock<bool> = OnceLock::new();
static TX: OnceLock<Sender<String>> = OnceLock::new();
static KEYS: OnceLock<Sender<KeyEvent>> = OnceLock::new();
static TIMING: Mutex<Timing> = Mutex::new(Timing { clip_press: ClipPress::Single, hold_ms: 500 });

pub fn set_clip_press(mode: &str, hold_ms: u32) {
    let clip_press = match mode {
        "double" => ClipPress::Double,
        "hold" => ClipPress::Hold,
        _ => ClipPress::Single,
    };
    *TIMING.lock().unwrap() = Timing { clip_press, hold_ms: hold_ms.clamp(100, 5000) as u64 };
}

fn is_bound(key: u32) -> bool {
    BINDS.try_lock().map_or(true, |b| b.iter().any(|b| b.vk == key))
}

fn send_key(key: u32, vk: u32, down: bool) {
    if !is_bound(key) {
        return;
    }
    if let Some(keys) = KEYS.get() {
        let mods = if down { current_mods() } else { 0 };
        let _ = keys.send(KeyEvent { key, vk, down, mods, at: Instant::now(), from_window: false });
    }
}

pub fn window_key(code: &str, down: bool, mods: [bool; 4]) {
    let Some(key) = vk_from_code(code) else { return };
    if let Some(keys) = KEYS.get() {
        let mods = [M_CTRL, M_SHIFT, M_ALT, M_WIN].into_iter().zip(mods).filter(|(_, on)| *on).map(|(bit, _)| bit).sum();
        let _ = keys.send(KeyEvent { key, vk: key, down, mods, at: Instant::now(), from_window: true });
    }
}

const WINDOW_LEFT: u32 = 0;

pub fn window_left() {
    if let Some(keys) = KEYS.get() {
        let _ = keys.send(KeyEvent { key: WINDOW_LEFT, vk: 0, down: false, mods: 0, at: Instant::now(), from_window: true });
    }
}

/// Windows does not always keep the keys of Glint's own window from the hook. A press that both report counts once.
#[derive(Default)]
struct OnePress(HashMap<u32, Instant>);

impl OnePress {
    fn again(&mut self, e: &KeyEvent) -> bool {
        if !e.from_window {
            self.0.insert(e.key, e.at);
            return false;
        }
        e.down && self.0.get(&e.key).is_some_and(|hook| e.at.saturating_duration_since(*hook) < Duration::from_secs(1))
    }
}

fn bind_for(key: u32, mods: u8) -> Option<presses::Bind> {
    let binds = BINDS.lock().unwrap();
    let best = binds.iter().rev().filter(|b| b.vk == key && b.mods & mods == b.mods).max_by_key(|b| b.mods.count_ones())?;
    if suspended() {
        if let Some(tx) = TX.get() {
            let _ = tx.send("!hotkeys: key ignored while a keybind is being edited".into());
        }
        return None;
    }
    Some(presses::Bind { id: best.id.clone(), clip: best.clip, when_held: best.when_held })
}

/// How often Windows is asked about a key whose release matters, or a mouse button with a keybind.
const ASK_EVERY: Duration = Duration::from_millis(15);

fn follow_keys(events: Receiver<KeyEvent>, tx: Sender<String>) {
    let began = Instant::now();
    let ms = |at: Instant| at.saturating_duration_since(began).as_millis() as u64;
    let mut presses = Presses::default();
    let mut down_as: HashMap<u32, (u32, bool)> = HashMap::new();
    let mut one_press = OnePress::default();
    let mut asked = began;
    loop {
        let hold = presses.next_hold().map(|at| Duration::from_millis(at.saturating_sub(ms(Instant::now()))));
        let wait = hold.into_iter().chain(presses.awaits_up().then_some(ASK_EVERY)).min();
        let event = match wait {
            Some(wait) => events.recv_timeout(wait),
            None => events.recv().map_err(|_| RecvTimeoutError::Disconnected),
        };
        let timing = *TIMING.lock().unwrap();
        let mut fired = match event {
            Err(RecvTimeoutError::Disconnected) => return,
            Err(RecvTimeoutError::Timeout) => presses.tick(ms(Instant::now()), |key| still_held(&down_as, key)),
            Ok(e) if e.key == WINDOW_LEFT => {
                let left: Vec<u32> = down_as.iter().filter(|(_, (_, from_window))| *from_window).map(|(key, _)| *key).collect();
                left.into_iter().flat_map(|key| {
                    down_as.remove(&key);
                    presses.forget(key)
                }).collect()
            }
            Ok(e) if one_press.again(&e) => continue,
            Ok(e) if e.down => {
                down_as.insert(e.key, (e.vk, e.from_window));
                presses.press(e.key, ms(e.at), timing, || bind_for(e.key, e.mods))
            }
            Ok(e) => {
                down_as.remove(&e.key);
                presses.release(e.key, ms(e.at), timing)
            }
        };
        if asked.elapsed() >= ASK_EVERY {
            asked = Instant::now();
            fired.extend(presses.lost(|key| still_held(&down_as, key)));
        }
        for f in fired {
            if tx.send(f.message()).is_err() {
                return;
            }
        }
    }
}

/// A key that only Glint's own window reported is let go by that window.
fn still_held(down_as: &HashMap<u32, (u32, bool)>, key: u32) -> bool {
    down_as.get(&key).is_some_and(|(vk, from_window)| *from_window || held(*vk as i32))
}

const MOUSE: [(&str, u32); 3] = [("Mouse3", 0x04), ("Mouse4", 0x05), ("Mouse5", 0x06)];

/// Asks for the mouse buttons that have a keybind, as OBS does. A mouse hook would run at every move of the mouse.
#[cfg(windows)]
fn watch_mouse() {
    static ON: AtomicBool = AtomicBool::new(false);
    if ON.swap(true, Ordering::SeqCst) {
        return;
    }
    let look = || {
        let mut buttons = Buttons::default();
        loop {
            let bound: Vec<u32> = {
                let binds = BINDS.lock().unwrap();
                let bound: Vec<u32> = MOUSE.iter().map(|(_, vk)| *vk).filter(|vk| binds.iter().any(|b| b.vk == *vk)).collect();
                if bound.is_empty() {
                    ON.store(false, Ordering::SeqCst);
                    return;
                }
                bound
            };
            for (vk, down) in buttons.look(&bound, |vk| held(vk as i32)) {
                send_key(vk, vk, down);
            }
            std::thread::sleep(ASK_EVERY);
        }
    };
    if std::thread::Builder::new().name("hotkeys-mouse".into()).spawn(look).is_err() {
        ON.store(false, Ordering::SeqCst);
    }
}

fn listen(tx: Sender<String>) -> bool {
    let (keys, events) = std::sync::mpsc::channel();
    if TX.set(tx.clone()).is_err() || KEYS.set(keys).is_err() {
        return false;
    }
    std::thread::Builder::new().name("hotkey-presses".into()).spawn(move || follow_keys(events, tx)).is_ok()
}

pub fn vk_from_code(code: &str) -> Option<u32> {
    if let Some(vk) = crate::keymap::typing_vk(code) {
        return Some(vk);
    }
    if let Some(n) = code.strip_prefix('F').and_then(|n| n.parse::<u32>().ok()) {
        return (1..=24).contains(&n).then(|| 0x70 + n - 1);
    }
    if let Some(d) = code.strip_prefix("Numpad").and_then(|n| n.parse::<u32>().ok()) {
        return (d <= 9).then(|| 0x60 + d);
    }
    if let Some((_, vk)) = MOUSE.iter().find(|(name, _)| *name == code) {
        return Some(*vk);
    }
    Some(match code {
        "NumpadMultiply" => 0x6A,
        "NumpadAdd" => 0x6B,
        "NumpadSubtract" => 0x6D,
        "NumpadDecimal" => 0x6E,
        "NumpadDivide" => 0x6F,
        "Insert" => 0x2D,
        "Delete" => 0x2E,
        "Home" => 0x24,
        "End" => 0x23,
        "PageUp" => 0x21,
        "PageDown" => 0x22,
        "ArrowLeft" => 0x25,
        "ArrowUp" => 0x26,
        "ArrowRight" => 0x27,
        "ArrowDown" => 0x28,
        "Space" => 0x20,
        "Tab" => 0x09,
        "Enter" => 0x0D,
        "Backspace" => 0x08,
        "CapsLock" => 0x14,
        "PrintScreen" => 0x2C,
        "ScrollLock" => 0x91,
        "Pause" => 0x13,
        _ => return None,
    })
}

pub fn set_binds(keybinds: &[Keybind]) {
    let binds: Vec<Bind> = keybinds
        .iter()
        .filter_map(|k| {
            let vk = vk_from_code(&k.key)?;
            let mods = (k.ctrl as u8 * M_CTRL) | (k.shift as u8 * M_SHIFT) | (k.alt as u8 * M_ALT) | (k.win as u8 * M_WIN);
            Some(Bind { vk, mods, id: k.id.clone(), clip: k.action == "clip", when_held: k.held().is_some() })
        })
        .collect();
    let mouse = binds.iter().any(|b| MOUSE.iter().any(|(_, vk)| *vk == b.vk));
    *BINDS.lock().unwrap() = binds;
    #[cfg(windows)]
    if mouse {
        watch_mouse();
    }
    #[cfg(not(windows))]
    if mouse {
        crate::util::log("hotkeys: mouse buttons work as keybinds on Windows only");
    }
    #[cfg(not(windows))]
    linux::binds_changed();
}

/// The press that chose a mouse button is seen by `watch_mouse` up to two of its looks later.
const CHOSEN: Duration = Duration::from_millis(80);

pub fn suspend(on: bool) {
    *SUSPEND_UNTIL.lock().unwrap() = Some(Instant::now() + if on { Duration::from_secs(12) } else { CHOSEN });
}

fn suspended() -> bool {
    SUSPEND_UNTIL.try_lock().map(|g| g.is_some_and(|t| Instant::now() < t)).unwrap_or(false)
}

#[cfg(windows)]
fn held(vk: i32) -> bool {
    unsafe { (GetAsyncKeyState(vk) as u16 & 0x8000) != 0 }
}

#[cfg(not(windows))]
fn held(_vk: i32) -> bool {
    true
}

#[cfg(not(windows))]
#[path = "hotkeys_linux.rs"]
mod linux;
#[cfg(not(windows))]
pub use linux::{backend, evdev_from_vk as linux_keycode, start};

#[cfg(not(windows))]
fn current_mods() -> u8 {
    let Ok(seen) = MOD_DOWN.try_lock() else { return 0 };
    [M_CTRL, M_SHIFT, M_ALT, M_WIN].into_iter().enumerate().filter(|(i, _)| seen[*i].is_some()).map(|(_, bit)| bit).sum()
}

#[cfg(not(windows))]
fn on_key(vk: u32, is_down: bool) {
    EVENTS.fetch_add(1, Ordering::Relaxed);
    if *DEBUG.get_or_init(|| std::env::var_os("GLINT_DEBUG_KEYS").is_some()) {
        if let Some(tx) = TX.get() {
            let _ = tx.send(format!("!key vk={vk:#x} down={is_down} suspended={}", suspended()));
        }
    }
    if let Some(i) = mod_index(vk) {
        if let Ok(mut seen) = MOD_DOWN.try_lock() {
            seen[i] = is_down.then(Instant::now);
        }
    } else {
        send_key(vk, vk, is_down);
    }
}

static MOD_DOWN: Mutex<[Option<Instant>; 4]> = Mutex::new([None; 4]);

fn mod_index(vk: u32) -> Option<usize> {
    match vk {
        0x11 | 0xA2 | 0xA3 => Some(0),
        0x10 | 0xA0 | 0xA1 => Some(1),
        0x12 | 0xA4 | 0xA5 => Some(2),
        0x5B | 0x5C => Some(3),
        _ => None,
    }
}

#[cfg(windows)]
/// Held modifiers. The async key state lags the hook by one event, so a
/// modifier pressed a few milliseconds before the key is also taken from the
/// hook's own record of recent modifier presses.
fn current_mods() -> u8 {
    let mut mods =
        (held(0x11) as u8 * M_CTRL) | (held(0x10) as u8 * M_SHIFT) | (held(0x12) as u8 * M_ALT) | ((held(0x5B) || held(0x5C)) as u8 * M_WIN);
    if let Ok(seen) = MOD_DOWN.try_lock() {
        for (i, bit) in [M_CTRL, M_SHIFT, M_ALT, M_WIN].into_iter().enumerate() {
            if seen[i].is_some_and(|t| t.elapsed() < Duration::from_millis(300)) {
                mods |= bit;
            }
        }
    }
    mods
}

/// The scancode of a hook event. A program that presses a key by its virtual key alone sends no
/// scancode: for a typing key it is then looked up in the layout of the window in front, so that
/// press too lands on the physical key the layout has it on.
#[cfg(windows)]
unsafe fn event_scan(kb: &KBDLLHOOKSTRUCT) -> u32 {
    if kb.scanCode != 0 || !crate::keymap::layout_vk(kb.vkCode) {
        return kb.scanCode;
    }
    let layout = GetKeyboardLayout(GetWindowThreadProcessId(GetForegroundWindow(), None));
    MapVirtualKeyExW(kb.vkCode, MAPVK_VK_TO_VSC, layout)
}

#[cfg(windows)]
unsafe extern "system" fn hook_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code >= 0 {
        EVENTS.fetch_add(1, Ordering::Relaxed);
        crate::keyblock::key_seen(GetForegroundWindow().0 as isize);
        let kb = &*(lparam.0 as *const KBDLLHOOKSTRUCT);
        let vk = kb.vkCode;
        let msg = wparam.0 as u32;
        let is_down = msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN;
        if *DEBUG.get_or_init(|| std::env::var_os("GLINT_DEBUG_KEYS").is_some()) {
            if let Some(tx) = TX.get() {
                let _ = tx.send(format!("!key vk={vk:#x} scan={:#x} msg={msg:#x} flags={:#x} suspended={}", kb.scanCode, kb.flags.0, suspended()));
            }
        }
        // try_lock only: this callback must never block system-wide input.
        let key = crate::keymap::phys_key(vk, event_scan(kb), kb.flags.contains(LLKHF_EXTENDED));
        if let Some(i) = mod_index(vk) {
            if let Ok(mut seen) = MOD_DOWN.try_lock() {
                seen[i] = is_down.then(Instant::now);
            }
        } else if is_down || msg == WM_KEYUP || msg == WM_SYSKEYUP {
            send_key(key, vk, is_down);
        }
    }
    CallNextHookEx(HHOOK::default(), code, wparam, lparam)
}

#[cfg(windows)]
pub fn start(tx: Sender<String>) {
    if !listen(tx) {
        return;
    }
    std::thread::Builder::new()
        .name("hotkeys".into())
        .spawn(|| unsafe {
            let _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_HIGHEST);
            let install = || SetWindowsHookExW(WH_KEYBOARD_LL, Some(hook_proc), HINSTANCE::default(), 0);
            let mut hook = match install() {
                Ok(h) => {
                    crate::util::log("hotkeys: keyboard hook installed");
                    Some(h)
                }
                Err(e) => {
                    crate::util::log(&format!("hotkeys: keyboard hook FAILED: {e}"));
                    None
                }
            };
            // Windows silently removes a low-level hook whose thread was once slow to
            // answer, and nothing reports it. Re-installing on a timer makes any such
            // loss last at most 20 seconds instead of until the next restart.
            SetTimer(HWND::default(), 0, 20_000, None);
            let mut msg = MSG::default();
            let mut ticks = 0u32;
            while GetMessageW(&mut msg, HWND::default(), 0, 0).as_bool() {
                if msg.message != WM_TIMER {
                    continue;
                }
                match install() {
                    Ok(new) => {
                        if let Some(old) = hook.replace(new) {
                            let _ = UnhookWindowsHookEx(old);
                        }
                    }
                    Err(e) => crate::util::log(&format!("hotkeys: re-install failed: {e}")),
                }
                ticks += 1;
                if ticks % 90 == 0 {
                    crate::util::log(&format!("hotkeys: alive, {} key events seen", EVENTS.load(Ordering::Relaxed)));
                }
            }
        })
        .ok();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_press_that_chose_a_mouse_button_does_nothing_else() {
        suspend(true);
        suspend(false);
        assert!(suspended(), "the button is still to be looked at");
        std::thread::sleep(CHOSEN + Duration::from_millis(20));
        assert!(!suspended());
    }

    #[test]
    fn a_press_that_the_hook_and_the_window_report_counts_once() {
        let began = Instant::now();
        let event = |ms, down, from_window| KeyEvent { key: 0x77, vk: 0x77, down, mods: 0, at: began + Duration::from_millis(ms), from_window };
        let mut both = OnePress::default();
        assert!(!both.again(&event(0, true, false)));
        assert!(!both.again(&event(80, false, false)));
        assert!(both.again(&event(120, true, true)));
        assert!(!both.again(&event(125, false, true)));
        assert!(!both.again(&event(5000, true, true)));
        let mut window_only = OnePress::default();
        for ms in [0, 200, 400] {
            assert!(!window_only.again(&event(ms, true, true)));
            assert!(!window_only.again(&event(ms + 80, false, true)));
        }
    }
}
