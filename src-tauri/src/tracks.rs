//! The sound tracks of a clip and of a recording: which there are, in what order, how they are called and what the Mix holds.

#[derive(Clone, Debug, PartialEq)]
pub enum Kind {
    Desktop,
    Mic,
    Game,
    App(String),
    /// Every program without a track of its own. With it, Desktop is only for the Mix (`split.rs`).
    Rest,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Source {
    pub kind: Kind,
    pub title: String,
    pub other_output: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Track {
    pub title: String,
    pub parts: Vec<usize>,
}

/// Known of a source once its sound was read, for the log.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Heard {
    pub who: Vec<(String, u32)>,
    pub peak: Option<f64>,
}

pub const MIX: &str = "Mix";
pub const SILENT_DB: f64 = -90.0;
/// ffmpeg's limiter for the Mix, the only track in which several sounds add up.
pub const LIMITER: &str = "alimiter=limit=0.97:level=0:latency=1";
const LIMIT: f64 = 0.97;

impl Source {
    pub fn new(kind: Kind, title: &str) -> Source {
        Source { kind, title: title.into(), other_output: false }
    }

    /// What its track is called. An app's depends on the others too (`app_titles`).
    fn name(&self) -> Option<&'static str> {
        match self.kind {
            Kind::Desktop => Some("Desktop"),
            Kind::Mic => Some("Microphone"),
            Kind::Game => Some("Game"),
            Kind::App(_) => None,
            Kind::Rest => Some("Other"),
        }
    }

    fn rank(&self) -> u8 {
        match self.kind {
            Kind::Desktop => 0,
            Kind::Mic => 1,
            Kind::Game => 2,
            Kind::App(_) => 3,
            Kind::Rest => 4,
        }
    }
}

pub fn has_desktop(sources: &[Source]) -> bool {
    sources.iter().any(|s| s.kind == Kind::Desktop)
}

/// Desktop holds the game and the apps already, unless they play on another output than the one it is recorded from.
pub fn in_mix(source: &Source, has_desktop: bool) -> bool {
    !has_desktop || source.other_output || matches!(source.kind, Kind::Desktop | Kind::Mic)
}

pub fn has_rest(sources: &[Source]) -> bool {
    sources.iter().any(|s| s.kind == Kind::Rest)
}

pub fn layout(sources: &[Source], separate: bool) -> Vec<Track> {
    if sources.is_empty() {
        return Vec::new();
    }
    let desktop = has_desktop(sources);
    let mut order: Vec<usize> = (0..sources.len()).collect();
    order.sort_by_key(|&i| sources[i].rank());
    let mixed: Vec<usize> = order.iter().copied().filter(|&i| in_mix(&sources[i], desktop)).collect();
    let mut out = Vec::new();
    if !separate || mixed.len() >= 2 || has_rest(sources) {
        out.push(Track { title: MIX.into(), parts: mixed });
    }
    if separate {
        let apps: Vec<usize> = order.iter().copied().filter(|&i| matches!(sources[i].kind, Kind::App(_))).collect();
        let mut titles = app_titles(&apps.iter().map(|&i| sources[i].title.as_str()).collect::<Vec<_>>()).into_iter();
        out.extend(order.into_iter().map(|i| Track {
            title: sources[i].name().map(String::from).or_else(|| titles.next()).unwrap_or_default(),
            parts: vec![i],
        }));
    }
    out
}

/// The track that holds only this source.
fn own(tracks: &[Track], source: usize) -> Option<&Track> {
    tracks.iter().find(|t| t.title != MIX && t.parts == [source])
}

/// The tracks of `layout` to leave out of a recording: those of programs that were never heard, and a Mix
/// that is a copy of the one source left in it. `apart`: the other tracks hold all that Desktop does, so it goes;
/// otherwise Other goes, which would be a part of Desktop.
pub fn never_heard(sources: &[Source], tracks: &[Track], heard: &[bool], apart: bool) -> Vec<String> {
    let apart = apart && has_rest(sources);
    let gone = |i: usize| match sources[i].kind {
        Kind::Desktop => apart,
        Kind::Mic => false,
        Kind::Rest if !apart => true,
        Kind::Game | Kind::App(_) | Kind::Rest => !heard.get(i).copied().unwrap_or(false),
    };
    let alone = tracks.len() > 1;
    tracks
        .iter()
        .filter(|t| if t.title == MIX { alone && !apart && t.parts.iter().filter(|&&i| !gone(i)).count() < 2 } else { t.parts.iter().all(|&i| gone(i)) })
        .map(|t| t.title.clone())
        .collect()
}

/// The apps whose sound Desktop holds too. The editor plays those only where Desktop is muted.
pub fn in_desktop(sources: &[Source], tracks: &[Track]) -> Vec<String> {
    if !has_desktop(sources) {
        return Vec::new();
    }
    let app = |i: usize| matches!(sources[i].kind, Kind::App(_)) && !sources[i].other_output;
    (0..sources.len()).filter(|&i| app(i)).filter_map(|i| own(tracks, i)).map(|t| t.title.clone()).collect()
}

/// Names never read as one of Glint's own, and never twice.
pub fn app_titles(names: &[&str]) -> Vec<String> {
    const ROLES: &[&str] = &[
        "Desktop", "Desktop audio", "All PC Audio", "PC Audio", "System", "System Audio", "Computer", "Game + Desktop", "Microphone", "Mic", "Mic audio", "Voice", "Input", "Game", "Game audio", "Other", "Mix",
        "All Audio", "Master", "Full Mix", "Audio", "Clip audio",
    ];
    let key = |s: &str| s.to_lowercase().chars().filter(|c| !c.is_whitespace() && *c != '_' && *c != '-').collect::<String>();
    let mut out: Vec<String> = Vec::new();
    for n in names {
        let clean: String = n.chars().filter(|c| !c.is_control()).collect::<String>().trim().chars().take(40).collect();
        let base = if clean.is_empty() { "App".to_string() } else { clean };
        let mut t = base.clone();
        let mut k = 2;
        while ROLES.iter().any(|r| key(r) == key(&t)) || out.iter().any(|o| key(o) == key(&t)) {
            t = format!("{base} ({k})");
            k += 1;
        }
        out.push(t);
    }
    out
}

pub fn db(peak: f64) -> f64 {
    if peak > 1e-6 { (20.0 * peak.log10()).max(-120.0) } else { -120.0 }
}

/// What the limiter leaves of the loudest moment of a Mix.
pub fn mix_db(peak: f64) -> f64 {
    db(peak.min(LIMIT))
}

/// One line for the log: every track, the programs behind it, its loudest level, and what was done instead.
pub fn note(sources: &[Source], heard: &[Heard], tracks: &[Track], mix: Option<f64>) -> String {
    let level = |peak: Option<f64>| match peak {
        Some(p) if p > SILENT_DB => format!("{p:.1} dB"),
        Some(_) => "silent".into(),
        None => "not captured".into(),
    };
    let programs = |i: usize| {
        let who = heard.get(i).map(|h| h.who.as_slice()).unwrap_or_default();
        who.iter().map(|(exe, pid)| format!("{} {pid}", exe.rsplit(['\\', '/']).next().unwrap_or(""))).collect::<Vec<_>>().join(" + ")
    };
    let name = |i: usize| own(tracks, i).map_or_else(|| sources[i].name().unwrap_or(&sources[i].title).to_string(), |t| t.title.clone());
    let mut lines: Vec<String> = tracks
        .iter()
        .map(|t| {
            if t.title == MIX {
                return format!("{MIX} ({}) {}", t.parts.iter().map(|&i| name(i)).collect::<Vec<_>>().join(" + "), level(mix));
            }
            let i = t.parts[0];
            let who = programs(i);
            format!("{}{} {}", t.title, if who.is_empty() { String::new() } else { format!(" ({who})") }, level(heard.get(i).and_then(|h| h.peak)))
        })
        .collect();
    let apart: Vec<String> = (0..sources.len()).filter(|&i| sources[i].other_output && has_desktop(sources)).map(name).collect();
    if !apart.is_empty() {
        lines.push(format!("on another output than Desktop: {}", apart.join(", ")));
    }
    if lines.is_empty() { "no sound".into() } else { lines.join("; ") }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn text(v: &Value) -> String {
        v.as_str().unwrap_or_default().to_string()
    }

    fn cases() -> Vec<Value> {
        let v: Value = serde_json::from_str(include_str!("../../tools/audio-layout.json")).unwrap();
        v["cases"].as_array().unwrap().clone()
    }

    fn sources(case: &Value) -> Vec<Source> {
        let of = |s: &Value| Source {
            kind: match s["kind"].as_str().unwrap() {
                "desktop" => Kind::Desktop,
                "mic" => Kind::Mic,
                "game" => Kind::Game,
                "rest" => Kind::Rest,
                _ => Kind::App(text(&s["id"])),
            },
            title: text(&s["title"]),
            other_output: s["other_output"] == true,
        };
        case["sources"].as_array().unwrap().iter().map(of).collect()
    }

    #[test]
    fn the_table_of_sources_and_tracks() {
        for case in cases() {
            let ids: Vec<String> = case["sources"].as_array().unwrap().iter().map(|s| text(&s["id"])).collect();
            let got: Vec<(String, Vec<String>)> = layout(&sources(&case), case["separate"] == true).into_iter().map(|t| (t.title, t.parts.iter().map(|&i| ids[i].clone()).collect())).collect();
            let want: Vec<(String, Vec<String>)> = case["tracks"].as_array().unwrap().iter().map(|t| (text(&t["title"]), t["parts"].as_array().unwrap().iter().map(text).collect())).collect();
            assert_eq!(got, want, "{}", case["name"]);
        }
    }

    #[test]
    fn nothing_is_in_the_mix_twice_and_no_two_tracks_share_a_name() {
        for case in cases() {
            let s = sources(&case);
            let tracks = layout(&s, case["separate"] == true);
            for t in &tracks {
                let twice = t.parts.iter().any(|&i| t.parts.iter().any(|&d| s[d].kind == Kind::Desktop && d != i && s[i].kind != Kind::Mic && !s[i].other_output));
                assert!(!twice, "{}: {t:?}", case["name"]);
                assert_eq!(tracks.iter().filter(|o| o.title == t.title).count(), 1, "{}", case["name"]);
            }
            // The editor shows no row for the Mix once there is another one.
            if tracks.len() > 1 {
                assert!((0..s.len()).all(|i| own(&tracks, i).is_some()), "{}: a source has no track of its own", case["name"]);
            }
        }
    }

    fn all_on() -> Vec<Source> {
        vec![Source::new(Kind::Desktop, ""), Source::new(Kind::Mic, ""), Source::new(Kind::Game, ""), Source::new(Kind::App("discord".into()), "Discord")]
    }

    #[test]
    fn what_a_recording_leaves_out() {
        let s = all_on();
        let t = layout(&s, true);
        assert_eq!(never_heard(&s, &t, &[true, true, false, false], false), ["Game", "Discord"]);
        assert_eq!(never_heard(&s, &t, &[false, false, true, false], false), ["Discord"], "Desktop and the microphone stay, silent or not");
        assert!(never_heard(&s, &t, &[true, true, true, true], false).is_empty());
        let no_desktop = &s[1..];
        let t = layout(no_desktop, true);
        assert_eq!(never_heard(no_desktop, &t, &[true, false, false], false), ["Mix", "Game", "Discord"], "the Mix would be a copy of the microphone");
        assert_eq!(never_heard(no_desktop, &t, &[true, false, true], false), ["Game"]);
        let one = layout(no_desktop, false);
        assert!(never_heard(no_desktop, &one, &[true, false, false], false).is_empty(), "the single mix stays");
        let game = &s[2..3];
        assert_eq!(never_heard(game, &layout(game, true), &[false], false), ["Game"]);
    }

    #[test]
    fn with_everything_on_a_track_of_its_own_desktop_is_only_in_the_mix() {
        let mut s = all_on();
        s.push(Source::new(Kind::Rest, ""));
        let left = |s: &[Source], heard: &[bool], apart| {
            let all = layout(s, true);
            let out = never_heard(s, &all, heard, apart);
            all.into_iter().map(|t| t.title).filter(|t| !out.contains(t)).collect::<Vec<_>>()
        };
        assert_eq!(left(&s, &[true; 5], true), ["Mix", "Microphone", "Game", "Discord", "Other"]);
        assert_eq!(left(&s, &[true, true, true, false, false], true), ["Mix", "Microphone", "Game"]);
        assert_eq!(left(&s, &[true; 5], false), ["Mix", "Desktop", "Microphone", "Game", "Discord"], "as it was before");
        assert_eq!(left(&s, &[true, true, false, false, true], false), ["Mix", "Desktop", "Microphone"]);
        s.remove(1);
        assert_eq!(left(&s, &[true; 4], true), ["Mix", "Game", "Discord", "Other"], "no microphone: the Mix is the only place with all of it");
        assert_eq!(left(&s, &[true; 4], false), ["Desktop", "Game", "Discord"]);
    }

    #[test]
    fn what_the_file_is_left_with_is_the_layout_of_what_was_heard() {
        let s = all_on();
        for on in 1u32..16 {
            let some: Vec<Source> = (0..4).filter(|i| on & (1 << i) != 0).map(|i| s[i].clone()).collect();
            for bits in 0u32..16 {
                let heard: Vec<bool> = some.iter().enumerate().map(|(i, x)| matches!(x.kind, Kind::Desktop | Kind::Mic) || bits & (1 << i) != 0).collect();
                let all = layout(&some, true);
                let out = never_heard(&some, &all, &heard, false);
                let left: Vec<String> = all.into_iter().map(|t| t.title).filter(|t| !out.contains(t)).collect();
                let only: Vec<Source> = some.iter().zip(&heard).filter(|(_, h)| **h).map(|(x, _)| x.clone()).collect();
                let want: Vec<String> = layout(&only, true).into_iter().map(|t| t.title).collect();
                assert_eq!(left, want, "{some:?} {heard:?}");
            }
        }
    }

    #[test]
    fn the_editor_is_told_what_desktop_holds() {
        let mut s = all_on();
        s.push(Source { other_output: true, ..Source::new(Kind::App("a".into()), "Spotify") });
        assert_eq!(in_desktop(&s, &layout(&s, true)), ["Discord"]);
        assert!(in_desktop(&s[1..], &layout(&s[1..], true)).is_empty());
        assert!(in_desktop(&s, &layout(&s, false)).is_empty());
    }

    #[test]
    fn the_log_names_programs_and_no_folders() {
        let mut s = all_on();
        s[3].other_output = true;
        let h = |who: &[(&str, u32)], peak| Heard { who: who.iter().map(|(e, p)| (e.to_string(), *p)).collect(), peak };
        let heard = [h(&[], Some(-3.0)), h(&[], Some(-120.0)), h(&[(r"C:\Users\me\Game\game.exe", 12), ("sound.exe", 14)], Some(-8.04)), h(&[("Discord.exe", 77)], None)];
        assert_eq!(
            note(&s, &heard, &layout(&s, true), Some(-2.5)),
            "Mix (Desktop + Microphone + Discord) -2.5 dB; Desktop -3.0 dB; Microphone silent; Game (game.exe 12 + sound.exe 14) -8.0 dB; Discord (Discord.exe 77) not captured; on another output than Desktop: Discord"
        );
        assert_eq!(note(&s, &heard, &layout(&s, false), None), "Mix (Desktop + Microphone + Discord) not captured; on another output than Desktop: Discord");
        assert_eq!(note(&[], &[], &[], None), "no sound");
    }
}
