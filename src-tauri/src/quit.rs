use crate::core::Core;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Manager};

#[derive(Clone, Copy, Debug, Default, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(default)]
pub struct UnderWay {
    pub stream: bool,
    pub recording: bool,
    pub jam: bool,
    pub renders: usize,
}

impl UnderWay {
    fn covers(self, now: UnderWay) -> bool {
        (self.stream || !now.stream) && (self.recording || !now.recording) && (self.jam || !now.jam) && self.renders >= now.renders
    }
}

pub fn not_agreed(core: &Core, agreed: UnderWay) -> Option<UnderWay> {
    let now = under_way(core);
    (!agreed.covers(now)).then_some(now)
}

pub fn under_way(core: &Core) -> UnderWay {
    if crate::session::ending() {
        return UnderWay::default();
    }
    let live = crate::plugins::live_runs();
    UnderWay {
        stream: live.iter().any(|l| l.streams()),
        recording: crate::longrec::under_way() || live.iter().any(|l| l.records()),
        jam: crate::music::in_jam(),
        renders: core.jobs.active() + crate::editor::exports_running(),
    }
}

fn questions(u: UnderWay, lang: &str) -> Vec<String> {
    let mut all = Vec::new();
    if u.stream {
        all.push("You are live. Quitting Glint ends the stream. Quit anyway?");
    }
    if u.recording {
        all.push("A recording is running. Quitting Glint ends it and keeps what was recorded so far. Quit anyway?");
    }
    match u.renders {
        0 => {}
        1 => all.push("A render, compression or export is still running. Quitting Glint stops it and its result is lost. Quit anyway?"),
        _ => all.push("{n} renders, compressions or exports are still running. Quitting Glint stops them and their results are lost. Quit anyway?"),
    }
    all.into_iter().map(|q| crate::lang::tr(lang, q).replace("{n}", &u.renders.to_string())).collect()
}

static ASKING: AtomicBool = AtomicBool::new(false);

pub fn asking() -> bool {
    ASKING.load(Ordering::SeqCst)
}

/// Calls `go` once the player agreed to end what is under way, or at once when nothing is. For when no page can ask.
pub fn ask_first(app: &AppHandle, go: fn(&AppHandle)) {
    let core = app.state::<Arc<Core>>().inner().clone();
    let all = questions(under_way(&core), &core.settings().language);
    if all.is_empty() {
        return go(app);
    }
    if ASKING.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let yes = all.iter().all(|q| agreed(q));
        ASKING.store(false, Ordering::SeqCst);
        if yes {
            go(&app);
        }
    });
}

#[cfg(windows)]
fn agreed(question: &str) -> bool {
    use windows::core::{h, HSTRING};
    use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, IDNO, MB_DEFBUTTON2, MB_ICONWARNING, MB_SETFOREGROUND, MB_TOPMOST, MB_YESNO};
    // It returns 0 when the box could not be shown: quitting has to work then too.
    unsafe { MessageBoxW(None, &HSTRING::from(question), h!("Glint"), MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2 | MB_SETFOREGROUND | MB_TOPMOST) != IDNO }
}

#[cfg(not(windows))]
fn agreed(question: &str) -> bool {
    let tools: [(&str, &[&str]); 2] = [("zenity", &["--question", "--no-markup", "--title=Glint", "--text"]), ("kdialog", &["--title", "Glint", "--warningyesno"])];
    for (tool, args) in tools {
        if let Ok(end) = crate::util::hidden_cmd(std::path::Path::new(tool)).args(args).arg(question).status() {
            return end.success();
        }
    }
    crate::util::log("window: no program to ask with (zenity or kdialog); quitting");
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quitting_asks_about_each_thing_it_would_end() {
        let none = UnderWay::default();
        assert!(questions(none, "en").is_empty());
        let one = |u| questions(u, "en").join("|");
        assert!(one(UnderWay { stream: true, ..none }).starts_with("You are live."));
        assert!(one(UnderWay { recording: true, ..none }).starts_with("A recording is running."));
        assert!(one(UnderWay { renders: 1, ..none }).starts_with("A render, compression or export is still running."));
        assert!(one(UnderWay { renders: 3, ..none }).starts_with("3 renders, compressions or exports are still running."));
        assert_eq!(questions(UnderWay { stream: true, recording: true, renders: 2, ..none }, "en").len(), 3);
    }

    #[test]
    fn a_yes_counts_only_for_what_the_question_named() {
        let none = UnderWay::default();
        let all = UnderWay { stream: true, recording: true, jam: true, renders: 2 };
        assert!(none.covers(none) && all.covers(all) && all.covers(none));
        for new in [UnderWay { stream: true, ..none }, UnderWay { recording: true, ..none }, UnderWay { jam: true, ..none }, UnderWay { renders: 1, ..none }] {
            assert!(!none.covers(new), "{new:?}");
            assert!(all.covers(new), "{new:?}");
        }
        assert!(!all.covers(UnderWay { renders: 3, ..all }));
        assert!(!UnderWay { stream: false, ..all }.covers(all));
    }

    #[test]
    fn an_answer_that_names_nothing_agrees_to_nothing() {
        let agreed: UnderWay = serde_json::from_str("{}").unwrap();
        assert_eq!(agreed, UnderWay::default());
    }

    #[test]
    fn every_question_is_translated() {
        for renders in [1, 3] {
            let all = UnderWay { stream: true, recording: true, renders, ..Default::default() };
            let en = questions(all, "en");
            for lang in ["ko", "el"] {
                let to = questions(all, lang);
                assert!(en.iter().zip(&to).all(|(a, b)| a != b), "{lang}: {to:?}");
                assert_eq!(to[2].contains('3'), renders == 3, "{lang}: {}", to[2]);
            }
        }
    }
}
