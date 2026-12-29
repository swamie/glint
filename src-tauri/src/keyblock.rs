//! Windows gives the keyboard hook (hotkeys.rs) no key presses while the window in front belongs to
//! a program that runs as administrator and Glint does not.
#[cfg(any(windows, test))]
use std::sync::atomic::{AtomicIsize, AtomicU64, Ordering};
use std::sync::Mutex;

/// Looks, one every 2 s, in which the PC was used but no key was seen, before a game that Windows
/// tells nothing about counts as one that hides its keys. Anti-cheats close their game too, so
/// "access denied" alone proves nothing, and a minute of play with the mouse alone is rare.
const SILENT_LOOKS: u32 = 30;

#[cfg_attr(test, derive(Default))]
struct Watch {
    pid: u32,
    keys: u64,
    silent: u32,
}

impl Watch {
    fn hides_keys(&mut self, pid: u32, elevated: Option<bool>, keys: u64, used: bool) -> bool {
        if (self.pid, self.keys) != (pid, keys) {
            *self = Watch { pid, keys, silent: 0 };
        } else if used {
            self.silent = (self.silent + 1).min(SILENT_LOOKS);
        }
        elevated.unwrap_or(self.silent == SILENT_LOOKS)
    }
}

static GAME: Mutex<String> = Mutex::new(String::new());

/// The game's window at the last look, and the key events that came while it was in front: a player
/// who switches to another program and types there, or only presses Alt+Tab, proves nothing.
#[cfg(any(windows, test))]
static WINDOW: AtomicIsize = AtomicIsize::new(0);
#[cfg(any(windows, test))]
static KEYS: AtomicU64 = AtomicU64::new(0);

#[cfg(any(windows, test))]
pub fn key_seen(front: isize) {
    if front == WINDOW.load(Ordering::Relaxed) {
        KEYS.fetch_add(1, Ordering::Relaxed);
    }
}

pub fn game() -> String {
    GAME.lock().unwrap().clone()
}

#[cfg(windows)]
pub fn look(name: &str, pid: u32) {
    use std::sync::atomic::AtomicU32;
    use std::sync::OnceLock;
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
    static ADMIN: OnceLock<bool> = OnceLock::new();
    static WATCH: Mutex<Watch> = Mutex::new(Watch { pid: 0, keys: 0, silent: 0 });
    static INPUT: AtomicU32 = AtomicU32::new(0);
    if *ADMIN.get_or_init(|| elevated(std::process::id()) == Some(true)) {
        return;
    }
    let window = unsafe { GetForegroundWindow() };
    let mut front = 0u32;
    let mut input = LASTINPUTINFO { cbSize: size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
    unsafe {
        GetWindowThreadProcessId(window, Some(&mut front));
        let _ = GetLastInputInfo(&mut input);
    }
    let used = INPUT.swap(input.dwTime, Ordering::Relaxed) != input.dwTime;
    if front != pid {
        return;
    }
    WINDOW.store(window.0 as isize, Ordering::Relaxed);
    let known = elevated(pid);
    let hides = WATCH.lock().unwrap().hides_keys(pid, known, KEYS.load(Ordering::Relaxed), used);
    let mut game = GAME.lock().unwrap();
    if hides && *game != name {
        crate::util::log(&format!("hotkeys: no keybind works in {name}: {} and Windows hides its keys from Glint, which does not run as administrator", if known.is_some() { "it runs as administrator," } else { "no key arrived in a minute of play. It most likely runs as administrator," }));
        *game = name.to_string();
    } else if !hides && *game == name {
        game.clear();
    }
}

#[cfg(windows)]
fn elevated(pid: u32) -> Option<bool> {
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::Security::{GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY};
    use windows::Win32::System::Threading::{OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION};
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut token = HANDLE::default();
        let opened = OpenProcessToken(process, TOKEN_QUERY, &mut token);
        let _ = CloseHandle(process);
        opened.ok()?;
        let mut e = TOKEN_ELEVATION::default();
        let mut len = 0u32;
        let read = GetTokenInformation(token, TokenElevation, Some(&mut e as *mut _ as *mut _), size_of::<TOKEN_ELEVATION>() as u32, &mut len);
        let _ = CloseHandle(token);
        read.ok()?;
        Some(e.TokenIsElevated != 0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_windows_says_counts_at_once() {
        let mut w = Watch::default();
        assert!(w.hides_keys(7, Some(true), 0, false));
        assert!(!w.hides_keys(8, Some(false), 0, true));
        for _ in 0..100 {
            assert!(!w.hides_keys(8, Some(false), 0, true));
        }
    }

    #[test]
    fn unknown_needs_a_minute_of_use_without_a_key() {
        let mut w = Watch::default();
        for _ in 0..SILENT_LOOKS {
            assert!(!w.hides_keys(7, None, 5, true));
        }
        assert!(w.hides_keys(7, None, 5, true));
        assert!(w.hides_keys(7, None, 5, false), "it stays while the player rests");
        assert!(!w.hides_keys(7, None, 6, true), "a key that arrives ends it");
    }

    #[test]
    fn nobody_at_the_pc_proves_nothing() {
        let mut w = Watch::default();
        for _ in 0..500 {
            assert!(!w.hides_keys(7, None, 5, false));
        }
    }

    #[test]
    fn keys_pressed_outside_the_game_change_nothing() {
        let (game, discord) = (0x10, 0x20);
        WINDOW.store(game, Ordering::Relaxed);
        let mut w = Watch::default();
        let mut look = || w.hides_keys(7, None, KEYS.load(Ordering::Relaxed), true);
        for n in 0..SILENT_LOOKS {
            assert!(!look());
            if n % 5 == 0 {
                key_seen(discord);
            }
        }
        assert!(look(), "it comes although the player switches to Discord every 10 s");
        key_seen(discord);
        assert!(look(), "and stays");
        key_seen(game);
        assert!(!look(), "until a key arrives in the game");
    }

    #[test]
    fn another_game_starts_from_the_beginning() {
        let mut w = Watch::default();
        for _ in 0..=SILENT_LOOKS {
            w.hides_keys(7, None, 5, true);
        }
        assert!(!w.hides_keys(8, None, 5, true));
    }
}
