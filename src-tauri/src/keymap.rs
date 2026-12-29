//! A keybind is saved as a KeyboardEvent.code, the name of a physical key ("Equal" is the key right
//! of the one right of 0, whatever is printed on it). Windows reports a pressed key as a virtual
//! key, and the virtual key of a typing key depends on the layout: the "Equal" key is VK_OEM_PLUS on
//! a US layout and VK_OEM_4 on a Swedish one, where VK_OEM_PLUS is the key left of it. So the typing
//! keys are matched by their scancode, which is the same on every layout, and are carried through
//! the hotkey code as the virtual key that scancode has on a US layout.

/// The typing keys: (KeyboardEvent.code, scancode (set 1), virtual key on a US layout).
/// Every other key (function keys, arrows, numpad ...) has the same virtual key on all layouts.
const TYPING: [(&str, u32, u32); 48] = [
    ("Digit1", 0x02, 0x31),
    ("Digit2", 0x03, 0x32),
    ("Digit3", 0x04, 0x33),
    ("Digit4", 0x05, 0x34),
    ("Digit5", 0x06, 0x35),
    ("Digit6", 0x07, 0x36),
    ("Digit7", 0x08, 0x37),
    ("Digit8", 0x09, 0x38),
    ("Digit9", 0x0A, 0x39),
    ("Digit0", 0x0B, 0x30),
    ("Minus", 0x0C, 0xBD),
    ("Equal", 0x0D, 0xBB),
    ("KeyQ", 0x10, 0x51),
    ("KeyW", 0x11, 0x57),
    ("KeyE", 0x12, 0x45),
    ("KeyR", 0x13, 0x52),
    ("KeyT", 0x14, 0x54),
    ("KeyY", 0x15, 0x59),
    ("KeyU", 0x16, 0x55),
    ("KeyI", 0x17, 0x49),
    ("KeyO", 0x18, 0x4F),
    ("KeyP", 0x19, 0x50),
    ("BracketLeft", 0x1A, 0xDB),
    ("BracketRight", 0x1B, 0xDD),
    ("KeyA", 0x1E, 0x41),
    ("KeyS", 0x1F, 0x53),
    ("KeyD", 0x20, 0x44),
    ("KeyF", 0x21, 0x46),
    ("KeyG", 0x22, 0x47),
    ("KeyH", 0x23, 0x48),
    ("KeyJ", 0x24, 0x4A),
    ("KeyK", 0x25, 0x4B),
    ("KeyL", 0x26, 0x4C),
    ("Semicolon", 0x27, 0xBA),
    ("Quote", 0x28, 0xDE),
    ("Backquote", 0x29, 0xC0),
    ("Backslash", 0x2B, 0xDC),
    ("KeyZ", 0x2C, 0x5A),
    ("KeyX", 0x2D, 0x58),
    ("KeyC", 0x2E, 0x43),
    ("KeyV", 0x2F, 0x56),
    ("KeyB", 0x30, 0x42),
    ("KeyN", 0x31, 0x4E),
    ("KeyM", 0x32, 0x4D),
    ("Comma", 0x33, 0xBC),
    ("Period", 0x34, 0xBE),
    ("Slash", 0x35, 0xBF),
    // The extra key of ISO keyboards, between left Shift and Z ("<" on Nordic ones).
    ("IntlBackslash", 0x56, 0xE2),
];

/// VK_PACKET: text typed by a program as Unicode. Its "scancode" is the character, not a key.
const VK_PACKET: u32 = 0xE7;

pub fn typing_vk(code: &str) -> Option<u32> {
    TYPING.iter().find(|(c, _, _)| *c == code).map(|(_, _, vk)| *vk)
}

pub fn layout_vk(vk: u32) -> bool {
    matches!(vk, 0x30..=0x39 | 0x41..=0x5A | 0xBA..=0xC0 | 0xDB..=0xDF | 0xE2)
}

pub fn phys_key(vk: u32, scan: u32, extended: bool) -> u32 {
    if extended || vk == VK_PACKET {
        return vk;
    }
    TYPING.iter().find(|(_, s, _)| *s == scan).map(|(_, _, us)| *us).unwrap_or(vk)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What a layout does: the virtual key Windows reports for a typing key's scancode
    /// (MapVirtualKeyExW(scan, MAPVK_VSC_TO_VK_EX, layout)). Only the keys that differ from US are listed.
    struct Layout(&'static [(u32, u32)]);
    impl Layout {
        fn vk(&self, scan: u32) -> u32 {
            self.0.iter().find(|(s, _)| *s == scan).map(|(_, v)| *v).unwrap_or_else(|| TYPING.iter().find(|(_, s, _)| *s == scan).unwrap().2)
        }
        fn scan_of_vk(&self, vk: u32) -> u32 {
            TYPING.iter().map(|(_, s, _)| *s).find(|s| self.vk(*s) == vk).unwrap()
        }
    }
    /// KLID 00000409, United States (kbdus.dll).
    const US: Layout = Layout(&[]);
    /// KLID 0000041D, Swedish (kbdsw.dll): + ´ on the two keys right of 0, å ¨ right of P, ö ä ' right of L,
    /// § left of 1, - left of right Shift.
    const SWEDISH: Layout = Layout(&[
        (0x0C, 0xBB),
        (0x0D, 0xDB),
        (0x1A, 0xDD),
        (0x1B, 0xBA),
        (0x27, 0xC0),
        (0x28, 0xDE),
        (0x29, 0xDC),
        (0x2B, 0xBF),
        (0x35, 0xBD),
    ]);
    /// KLID 0000040C, French (kbdfr.dll), letters only: A and Q, Z and W change places, M is right of L.
    const FRENCH: Layout = Layout(&[(0x10, 0x41), (0x1E, 0x51), (0x11, 0x5A), (0x2C, 0x57), (0x27, 0x4D), (0x32, 0xBC)]);

    fn scan(code: &str) -> u32 {
        TYPING.iter().find(|(c, _, _)| *c == code).unwrap().1
    }
    fn press(layout: &Layout, code: &str) -> u32 {
        phys_key(layout.vk(scan(code)), scan(code), false)
    }
    fn fires(layout: &Layout, bound: &str, pressed: &str) -> bool {
        typing_vk(bound).unwrap() == press(layout, pressed)
    }

    #[test]
    fn table_has_no_double_entries() {
        for (i, a) in TYPING.iter().enumerate() {
            for b in &TYPING[i + 1..] {
                assert!(a.0 != b.0 && a.1 != b.1 && a.2 != b.2, "{} and {}", a.0, b.0);
            }
            assert!(layout_vk(a.2), "{}", a.0);
        }
    }

    #[test]
    fn code_to_scancode_to_vk_us_and_swedish() {
        for (code, sc, us, sv) in [
            ("Minus", 0x0C, 0xBD, 0xBB),
            ("Equal", 0x0D, 0xBB, 0xDB),
            ("BracketLeft", 0x1A, 0xDB, 0xDD),
            ("BracketRight", 0x1B, 0xDD, 0xBA),
            ("Semicolon", 0x27, 0xBA, 0xC0),
            ("Quote", 0x28, 0xDE, 0xDE),
            ("Backquote", 0x29, 0xC0, 0xDC),
            ("Backslash", 0x2B, 0xDC, 0xBF),
            ("Slash", 0x35, 0xBF, 0xBD),
            ("KeyG", 0x22, 0x47, 0x47),
            ("Digit5", 0x06, 0x35, 0x35),
            ("IntlBackslash", 0x56, 0xE2, 0xE2),
        ] {
            assert_eq!(scan(code), sc, "{code}");
            assert_eq!(US.vk(sc), us, "{code} on US");
            assert_eq!(SWEDISH.vk(sc), sv, "{code} on Swedish");
            assert_eq!(press(&US, code), us, "{code}");
            assert_eq!(press(&SWEDISH, code), us, "{code}");
        }
    }

    #[test]
    fn swedish_plus_and_acute_are_two_keys() {
        assert!(fires(&SWEDISH, "Equal", "Equal"), "´ bound, ´ pressed");
        assert!(!fires(&SWEDISH, "Equal", "Minus"), "´ bound, + pressed");
        assert!(fires(&SWEDISH, "Minus", "Minus"), "+ bound, + pressed");
        assert!(!fires(&SWEDISH, "Minus", "Equal"), "+ bound, ´ pressed");
        assert_eq!(SWEDISH.vk(scan("Minus")), typing_vk("Equal").unwrap());
    }

    #[test]
    fn swedish_letters_bind_to_their_own_keys() {
        for (code, name) in [("BracketLeft", "å"), ("Quote", "ä"), ("Semicolon", "ö")] {
            for (other, _, _) in TYPING {
                assert_eq!(fires(&SWEDISH, code, other), code == other, "{name} bound, {other} pressed");
            }
        }
    }

    #[test]
    fn us_binds_are_unchanged() {
        for (code, sc, us) in TYPING {
            assert_eq!(press(&US, code), US.vk(sc));
            assert_eq!(press(&US, code), us);
        }
    }

    #[test]
    fn a_layout_switch_keeps_the_bind_on_the_same_physical_key() {
        for (bound, _, _) in TYPING {
            for layout in [&US, &SWEDISH, &FRENCH] {
                for (pressed, _, _) in TYPING {
                    assert_eq!(fires(layout, bound, pressed), bound == pressed, "{bound} bound, {pressed} pressed");
                }
            }
        }
    }

    #[test]
    fn other_keys_keep_their_virtual_key() {
        assert_eq!(phys_key(0x77, 0x42, false), 0x77);
        assert_eq!(phys_key(0x7C, 0x64, false), 0x7C);
        assert_eq!(phys_key(0x20, 0x39, false), 0x20);
        assert_eq!(phys_key(0x6A, 0x37, false), 0x6A);
        assert_eq!(phys_key(0x2D, 0x52, false), 0x2D);
        // Extended keys share scancodes with typing keys: numpad / is 0x35 like the Slash key.
        assert_eq!(phys_key(0x6F, 0x35, true), 0x6F);
        assert_eq!(phys_key(0xB3, 0x22, true), 0xB3);
        // Text sent as Unicode: the "scancode" is a character (here 'ä', 0xE4 is not a key; 0x22 is '"').
        assert_eq!(phys_key(0xE7, 0x22, false), 0xE7);
    }

    #[test]
    fn a_press_without_a_scancode_is_looked_up_in_the_layout() {
        let vk_plus = 0xBB;
        assert_eq!(phys_key(vk_plus, 0, false), vk_plus, "nothing to go by without the lookup");
        assert!(layout_vk(vk_plus));
        let on_sv = phys_key(vk_plus, SWEDISH.scan_of_vk(vk_plus), false);
        assert_eq!(on_sv, typing_vk("Minus").unwrap(), "Swedish: + is the physical Minus key");
        let on_us = phys_key(vk_plus, US.scan_of_vk(vk_plus), false);
        assert_eq!(on_us, typing_vk("Equal").unwrap(), "US: = is the physical Equal key");
        assert!(!layout_vk(0x7C));
        assert_eq!(phys_key(0x7C, 0, false), 0x7C);
    }
}
