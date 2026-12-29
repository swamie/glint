use crate::util;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;
use tauri::{AppHandle, Manager};

const LOOK_EVERY: Duration = Duration::from_secs(1);
const STUCK_AFTER_LOOKS: u32 = 4;
const _: () = assert!(LOOK_EVERY.as_secs() * (STUCK_AFTER_LOOKS as u64) < crate::app::PAGE_ANSWERS.as_secs(), "closing a frozen window must not come before the note");

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Stuck {
    version: String,
    pub at: u64,
}

type List = BTreeMap<String, Stuck>;
type Script = (String, String);

#[derive(Debug, PartialEq)]
enum Look {
    Over,
    Wait,
    TooLong(Script),
}

struct AtWork {
    now: Option<Script>,
    looks: u32,
    watched: bool,
}

impl AtWork {
    fn goes_on(&mut self, next: Option<Script>) -> Option<Script> {
        let came_back_late = self.now.take().filter(|_| self.looks >= STUCK_AFTER_LOOKS);
        self.now = next;
        self.looks = 0;
        came_back_late
    }

    fn look(&mut self, page_there: bool) -> Look {
        if !page_there {
            self.now = None;
        }
        let Some(script) = &self.now else {
            self.watched = false;
            return Look::Over;
        };
        self.looks += 1;
        if self.looks == STUCK_AFTER_LOOKS { Look::TooLong(script.clone()) } else { Look::Wait }
    }
}

static AT_WORK: Mutex<AtWork> = Mutex::new(AtWork { now: None, looks: 0, watched: false });

fn at_work() -> MutexGuard<'static, AtWork> {
    AT_WORK.lock().unwrap_or_else(|e| e.into_inner())
}

fn file() -> PathBuf {
    util::data_dir().join("plugin-stuck.json")
}

fn read(file: &Path) -> List {
    std::fs::read_to_string(file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

fn change(file: &Path, how: impl FnOnce(&mut List)) -> List {
    static ONE: Mutex<()> = Mutex::new(());
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    let was = read(file);
    let mut list = was.clone();
    how(&mut list);
    if list != was {
        let _ = util::write_atomic(file, serde_json::to_string_pretty(&list).unwrap_or_default());
    }
    list
}

pub fn left_out(have: &[Script]) -> BTreeMap<String, Stuck> {
    left_out_in(&file(), have)
}

fn left_out_in(file: &Path, have: &[Script]) -> List {
    change(file, |l| l.retain(|id, s| have.iter().any(|(i, v)| i == id && *v == s.version)))
}

pub fn forget(id: &str) {
    change(&file(), |l| {
        l.remove(id);
    });
}

pub fn page_gone() {
    at_work().goes_on(None);
}

pub fn goes_on(app: &AppHandle, next: Option<Script>) {
    let mut w = at_work();
    let start = next.is_some() && !w.watched;
    w.watched |= start;
    if let Some((id, version)) = w.goes_on(next) {
        util::log(&format!("plugins: {id} {version} came back after all"));
        forget(&id);
    }
    drop(w);
    if start {
        let app = app.clone();
        std::thread::spawn(move || watch(&app));
    }
}

fn watch(app: &AppHandle) {
    loop {
        std::thread::sleep(LOOK_EVERY);
        let page_there = app.get_webview_window("main").is_some();
        let mut w = at_work();
        match w.look(page_there) {
            Look::Over => return,
            Look::Wait => {}
            Look::TooLong((id, version)) => {
                util::log(&format!("plugins: the script of {id} {version} does not come back; it is left out from the next time the window opens"));
                change(&file(), |l| {
                    l.insert(id, Stuck { version, at: util::unix_ms() });
                });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn script(id: &str) -> Script {
        (id.into(), "1.0.0".into())
    }
    fn idle() -> AtWork {
        AtWork { now: None, looks: 0, watched: true }
    }

    #[test]
    fn a_script_that_does_not_come_back_is_noted_once() {
        let mut w = idle();
        assert_eq!(w.goes_on(Some(script("a"))), None);
        for _ in 1..STUCK_AFTER_LOOKS {
            assert_eq!(w.look(true), Look::Wait);
        }
        assert_eq!(w.look(true), Look::TooLong(script("a")));
        assert_eq!(w.look(true), Look::Wait);
    }

    #[test]
    fn each_script_has_the_whole_time() {
        let mut w = idle();
        for id in ["a", "b", "c", "d", "e", "f"] {
            assert_eq!(w.goes_on(Some(script(id))), None);
            assert_eq!(w.look(true), Look::Wait);
        }
        assert_eq!(w.goes_on(None), None);
        assert_eq!(w.look(true), Look::Over);
        assert!(!w.watched);
    }

    #[test]
    fn a_window_that_closes_early_blames_nobody() {
        let mut w = idle();
        w.goes_on(Some(script("a")));
        w.look(true);
        assert_eq!(w.look(false), Look::Over);
        w.goes_on(Some(script("a")));
        w.look(true);
        assert_eq!(w.goes_on(None), None, "a reload");
    }

    #[test]
    fn a_slow_script_is_struck_off_when_it_comes_back() {
        let mut w = idle();
        w.goes_on(Some(script("a")));
        for _ in 0..STUCK_AFTER_LOOKS {
            w.look(true);
        }
        assert_eq!(w.goes_on(Some(script("b"))), Some(script("a")));
        assert_eq!(w.goes_on(None), None);
    }

    #[test]
    fn only_the_noted_version_is_left_out() {
        let dir = std::env::temp_dir().join(format!("glint-stuck-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("plugin-stuck.json");
        let note = |id: &str| change(&file, |l| { l.insert(id.into(), Stuck { version: "1.0.0".into(), at: 5 }); });
        note("a");
        note("b");
        let left: Vec<String> = left_out_in(&file, &[script("a"), ("b".into(), "1.0.1".into()), script("c")]).into_keys().collect();
        assert_eq!(left, ["a"]);
        assert_eq!(read(&file).len(), 1);
        std::fs::write(&file, "{ half").unwrap();
        assert!(read(&file).is_empty());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
