use std::sync::Mutex;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Win {
    Away,
    Back,
    Front,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Act {
    Nothing,
    Hide,
    Show,
}

#[derive(Default, Debug)]
pub struct State {
    game: String,
    start: u64,
    active: bool,
    pending: bool,
    hid: bool,
}

impl State {
    pub fn game_changed(&mut self, after: Option<&str>, on: bool, now_ms: u64) -> Act {
        match after {
            Some(name) => {
                if !(self.active && self.game == name) {
                    self.game = name.to_string();
                    self.start = now_ms;
                }
                self.active = true;
                self.pending = on && !self.hid;
                Act::Nothing
            }
            None => {
                self.active = false;
                self.pending = false;
                let was_hidden = std::mem::take(&mut self.hid);
                if was_hidden && on { Act::Show } else { Act::Nothing }
            }
        }
    }

    pub fn look(&mut self, win: Win, on: bool) -> Act {
        if !self.pending {
            return Act::Nothing;
        }
        if !on || !self.active {
            self.pending = false;
            return Act::Nothing;
        }
        match win {
            Win::Away => {
                self.pending = false;
                Act::Nothing
            }
            Win::Front => Act::Nothing,
            Win::Back => {
                self.pending = false;
                self.hid = true;
                Act::Hide
            }
        }
    }

    pub fn wants_look(&self) -> bool {
        self.pending
    }

    pub fn session(&self) -> (String, u64) {
        (self.game.clone(), if self.game.is_empty() { 0 } else { self.start })
    }
}

static STATE: Mutex<State> = Mutex::new(State { game: String::new(), start: 0, active: false, pending: false, hid: false });

pub fn game_changed(after: Option<&str>, on: bool) -> Act {
    STATE.lock().unwrap().game_changed(after, on, crate::util::unix_ms())
}

pub fn wants_look() -> bool {
    STATE.lock().unwrap().wants_look()
}

pub fn look(win: Win, on: bool) -> Act {
    STATE.lock().unwrap().look(win, on)
}

pub fn session() -> (String, u64) {
    STATE.lock().unwrap().session()
}

pub fn self_test(report: &str) {
    let mut lines: Vec<String> = Vec::new();
    let mut failed = 0;
    let mut check = |name: &str, ok: bool| {
        if !ok {
            failed += 1;
        }
        lines.push(format!("{} {name}", if ok { "PASS" } else { "FAIL" }));
    };
    let mut s = State::default();
    check("before any game: no session", s.session() == (String::new(), 0));
    check("game starts: nothing yet, a hide is owed", s.game_changed(Some("Overwatch"), true, 1000) == Act::Nothing && s.wants_look());
    check("window in front: it stays", s.look(Win::Front, true) == Act::Nothing && s.wants_look());
    check("window behind the game: it goes to the tray", s.look(Win::Back, true) == Act::Hide && !s.wants_look());
    check("one hide per game: a window brought back stays", s.look(Win::Back, true) == Act::Nothing);
    check("session: the game and when it started", s.session() == ("Overwatch".to_string(), 1000));
    check("game ends: the window comes back", s.game_changed(None, true, 5000) == Act::Show);
    check("session outlives the game", s.session() == ("Overwatch".to_string(), 1000));
    check("ended twice: shown once", s.game_changed(None, true, 6000) == Act::Nothing);
    check("next game: a new session", s.game_changed(Some("Valorant"), true, 9000) == Act::Nothing && s.session() == ("Valorant".to_string(), 9000) && s.wants_look());
    check("no window: nothing to hide", s.look(Win::Away, true) == Act::Nothing && !s.wants_look());
    check("no window was hidden: none is opened at the end", s.game_changed(None, true, 12_000) == Act::Nothing);
    let mut s = State::default();
    check("setting off: no hide is owed", s.game_changed(Some("Overwatch"), false, 1000) == Act::Nothing && !s.wants_look() && s.look(Win::Back, false) == Act::Nothing);
    check("setting off: session kept", s.session() == ("Overwatch".to_string(), 1000));
    check("setting off: nothing at the end", s.game_changed(None, false, 2000) == Act::Nothing);
    let mut s = State::default();
    s.game_changed(Some("Overwatch"), true, 1000);
    check("turned off before the hide: no hide", s.look(Win::Back, false) == Act::Nothing && !s.wants_look());
    let mut s = State::default();
    s.game_changed(Some("Overwatch"), true, 1000);
    s.look(Win::Back, true);
    check("turned off while hidden: not opened at the end", s.game_changed(None, false, 2000) == Act::Nothing);
    let mut s = State::default();
    s.game_changed(Some("Overwatch"), true, 1000);
    s.look(Win::Back, true);
    check("another game while hidden: no second hide", s.game_changed(Some("Valorant"), true, 3000) == Act::Nothing && !s.wants_look() && s.session() == ("Valorant".to_string(), 3000));
    check("it ends: the window comes back", s.game_changed(None, true, 4000) == Act::Show);
    let mut s = State::default();
    s.game_changed(Some("Overwatch"), true, 1000);
    s.game_changed(Some("Overwatch"), true, 2000);
    check("same game again: the session keeps its start", s.session() == ("Overwatch".to_string(), 1000));
    let n = lines.len();
    lines.push(format!("{n} checks, {failed} failed"));
    let _ = std::fs::write(report, lines.join("\n") + "\n");
}
