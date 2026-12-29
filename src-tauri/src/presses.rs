#[derive(Clone, Copy, PartialEq, Debug)]
pub enum ClipPress {
    Single,
    Double,
    Hold,
}

#[derive(Clone, Copy, Debug)]
pub struct Timing {
    pub clip_press: ClipPress,
    pub hold_ms: u64,
}

pub const DOUBLE_TAP_MS: u64 = 400;
/// Windows repeats a held key at least once a second. After a longer silence its key-up was never seen
/// (lock screen, a window of an administrator), so the next key-down is a new press.
const REPEAT_MS: u64 = 1200;

#[derive(Clone, PartialEq, Debug)]
pub struct Bind {
    pub id: String,
    pub clip: bool,
    pub when_held: bool,
}

#[derive(Clone, PartialEq, Debug)]
pub enum Fire {
    Tap(String),
    Held(String),
    Up(String),
}

impl Fire {
    pub fn message(self) -> String {
        match self {
            Fire::Tap(id) => id,
            Fire::Held(id) => format!("held:{id}"),
            Fire::Up(id) => format!("up:{id}"),
        }
    }
}

struct Down {
    key: u32,
    seen: u64,
    pressed: u64,
    bind: Option<Bind>,
    held_at: Option<u64>,
}

#[derive(Default)]
pub struct Presses {
    down: Vec<Down>,
    tapped: Option<(String, u64)>,
}

impl Presses {
    pub fn press(&mut self, key: u32, now: u64, timing: Timing, bind: impl FnOnce() -> Option<Bind>) -> Vec<Fire> {
        if let Some(d) = self.down.iter_mut().find(|d| d.key == key) {
            let repeats = now.saturating_sub(d.seen) < REPEAT_MS;
            d.seen = now;
            if repeats {
                return Vec::new();
            }
        }
        let mut out = self.forget(key);
        let bind = bind();
        let waits = bind.as_ref().is_some_and(|b| b.when_held || b.clip && timing.clip_press == ClipPress::Hold);
        if let Some(b) = bind.as_ref().filter(|_| !waits) {
            out.extend(self.tap(b, now, now, timing));
        }
        self.down.push(Down { key, seen: now, pressed: now, bind, held_at: waits.then_some(now + timing.hold_ms) });
        out
    }

    pub fn release(&mut self, key: u32, now: u64, timing: Timing) -> Vec<Fire> {
        let Some(i) = self.down.iter().position(|d| d.key == key) else { return Vec::new() };
        let d = self.down.remove(i);
        let Some(b) = d.bind else { return Vec::new() };
        match d.held_at {
            Some(at) if b.when_held && now < at => self.tap(&b, d.pressed, now, timing),
            _ if b.clip || b.when_held => Vec::new(),
            _ => vec![Fire::Up(b.id)],
        }
    }

    pub fn next_hold(&self) -> Option<u64> {
        self.down.iter().filter_map(|d| d.held_at).min()
    }

    pub fn tick(&mut self, now: u64, still_down: impl Fn(u32) -> bool) -> Vec<Fire> {
        let mut out = Vec::new();
        for d in self.down.iter_mut().filter(|d| d.held_at.is_some_and(|at| at <= now)) {
            d.held_at = None;
            if !still_down(d.key) {
                continue;
            }
            if let Some(b) = &d.bind {
                out.push(if b.when_held { Fire::Held(b.id.clone()) } else { Fire::Tap(b.id.clone()) });
            }
        }
        out
    }

    pub fn forget(&mut self, key: u32) -> Vec<Fire> {
        let Some(i) = self.down.iter().position(|d| d.key == key) else { return Vec::new() };
        let bind = self.down.remove(i).bind;
        bind.filter(|b| !b.clip && !b.when_held).map(|b| Fire::Up(b.id)).into_iter().collect()
    }

    fn tap(&mut self, b: &Bind, pressed: u64, now: u64, timing: Timing) -> Vec<Fire> {
        if !b.clip || timing.clip_press != ClipPress::Double {
            return vec![Fire::Tap(b.id.clone())];
        }
        match self.tapped.take() {
            Some((id, at)) if id == b.id && pressed.saturating_sub(at) < DOUBLE_TAP_MS => vec![Fire::Tap(id)],
            _ => {
                self.tapped = Some((b.id.clone(), now));
                Vec::new()
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ClipPress::*;

    const F9: u32 = 0x78;
    const F10: u32 = 0x79;

    fn bind(kind: &str) -> Option<Bind> {
        Some(match kind {
            "clip" => Bind { id: "clip".into(), clip: true, when_held: false },
            "clip+rec" => Bind { id: "clip+rec".into(), clip: true, when_held: true },
            "pause+shot" => Bind { id: "pause+shot".into(), clip: false, when_held: true },
            "talk" => Bind { id: "talk".into(), clip: false, when_held: false },
            _ => return None,
        })
    }

    fn play(mode: ClipPress, kind: &str, keys: &[(u64, u32, bool)], until: u64) -> String {
        let timing = Timing { clip_press: mode, hold_ms: 500 };
        let (mut p, mut said) = (Presses::default(), Vec::new());
        let mut keys = keys.iter().peekable();
        for now in 0..=until {
            let mut fired = if p.next_hold().is_some_and(|at| at <= now) { p.tick(now, |_| true) } else { Vec::new() };
            while let Some((_, key, down)) = keys.next_if(|k| k.0 == now) {
                fired.extend(if *down { p.press(*key, now, timing, || bind(kind)) } else { p.release(*key, now, timing) });
            }
            said.extend(fired.into_iter().map(|f| format!("{now} {}", f.message())));
        }
        said.join(", ")
    }

    #[test]
    fn what_fires_and_when() {
        let tap = [(10, F9, true), (90, F9, false)];
        let long = [(10, F9, true), (900, F9, false)];
        let two = [(10, F9, true), (90, F9, false), (250, F9, true), (330, F9, false)];
        let slow_two = [(10, F9, true), (90, F9, false), (600, F9, true), (680, F9, false)];
        let tap_then_long = [(10, F9, true), (90, F9, false), (250, F9, true), (900, F9, false)];
        let table: [(ClipPress, &str, &[(u64, u32, bool)], &str); 23] = [
            (Single, "clip", &tap, "10 clip"),
            (Single, "clip", &long, "10 clip"),
            (Double, "clip", &tap, ""),
            (Double, "clip", &two, "250 clip"),
            (Double, "clip", &slow_two, ""),
            (Hold, "clip", &tap, ""),
            (Hold, "clip", &long, "510 clip"),
            (Single, "clip+rec", &tap, "90 clip+rec"),
            (Single, "clip+rec", &long, "510 held:clip+rec"),
            (Single, "clip+rec", &two, "90 clip+rec, 330 clip+rec"),
            (Double, "clip+rec", &tap, ""),
            (Double, "clip+rec", &two, "330 clip+rec"),
            (Double, "clip+rec", &long, "510 held:clip+rec"),
            (Double, "clip+rec", &tap_then_long, "750 held:clip+rec"),
            (Hold, "clip+rec", &tap, "90 clip+rec"),
            (Hold, "clip+rec", &long, "510 held:clip+rec"),
            (Single, "pause+shot", &tap, "90 pause+shot"),
            (Double, "pause+shot", &tap, "90 pause+shot"),
            (Hold, "pause+shot", &long, "510 held:pause+shot"),
            (Double, "talk", &tap, "10 talk, 90 up:talk"),
            (Hold, "talk", &long, "10 talk, 900 up:talk"),
            (Single, "", &long, ""),
            (Single, "clip+rec", &[(10, F9, false), (20, F10, false)], ""),
        ];
        for (mode, kind, keys, wanted) in table {
            assert_eq!(play(mode, kind, keys, 1000), wanted, "{mode:?} {kind} {keys:?}");
        }
    }

    #[test]
    fn a_held_key_repeats_without_firing_again() {
        let mut keys = vec![(10, F9, true)];
        keys.extend((0..60).map(|i| (260 + i * 33, F9, true)));
        keys.push((2400, F9, false));
        assert_eq!(play(Single, "clip+rec", &keys, 2500), "510 held:clip+rec");
        assert_eq!(play(Single, "clip", &keys, 2500), "10 clip");
    }

    #[test]
    fn a_key_up_that_never_came_costs_one_press_at_most() {
        let keys = [(10, F9, true), (2000, F9, true), (2080, F9, false)];
        assert_eq!(play(Single, "clip+rec", &keys, 3000), "510 held:clip+rec, 2080 clip+rec");
        assert_eq!(play(Single, "talk", &keys, 3000), "10 talk, 2000 up:talk, 2000 talk, 2080 up:talk");
    }

    #[test]
    fn two_keys_do_not_disturb_each_other() {
        let keys = [(10, F9, true), (100, F10, true), (150, F9, false), (800, F10, false)];
        assert_eq!(play(Single, "clip+rec", &keys, 1000), "150 clip+rec, 600 held:clip+rec");
    }

    #[test]
    fn a_key_let_go_behind_another_window_does_not_start_the_second_action() {
        let timing = Timing { clip_press: Single, hold_ms: 500 };
        let mut p = Presses::default();
        assert!(p.press(F9, 0, timing, || bind("clip+rec")).is_empty());
        assert!(p.tick(500, |_| false).is_empty());
        assert_eq!(p.next_hold(), None);
        assert!(p.release(F9, 700, timing).is_empty());
        p.press(F9, 800, timing, || bind("clip+rec"));
        assert!(p.forget(F9).is_empty(), "the window lost the focus: neither action");
        assert!(p.release(F9, 850, timing).is_empty());
        p.press(F9, 900, timing, || bind("talk"));
        assert_eq!(p.forget(F9), [Fire::Up("talk".into())]);
    }
}
