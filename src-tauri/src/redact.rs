#[derive(Clone, Debug, Default)]
pub struct Private {
    pub people: Vec<String>,
    pub pc: String,
    pub titles: Vec<String>,
}

const MEDIA: [&str; 34] = [
    "mp4", "mkv", "mov", "webm", "avi", "m4v", "ts", "flv", "wmv", "gif", "png", "jpg", "jpeg", "webp", "bmp", "avif", "svg", "wav", "mp3", "m4a", "ogg", "flac", "aac", "opus", "srt", "ass", "vtt", "ttf", "otf", "ttc", "cube", "css", "txt",
    "part",
];
const PROGRAM: [&str; 3] = ["exe", "dll", "sys"];
const GLINTS_OWN: [&str; 7] = ["json", "log", "bak", "bad", "old", "tmp", "zip"];

const FOLDERS: [&str; 52] = [
    "users", "videos", "documents", "desktop", "downloads", "pictures", "music", "onedrive", "appdata", "local", "locallow", "roaming", "temp", "tmp", "programs", "program files", "program files (x86)", "programdata", "windows", "system32", "syswow64",
    "glint", "blur", "bin", "microsoft", "windowsapps", "edgewebview", "application", "winget", "packages", "links", "chocolatey", "scoop", "shims", "apps", "steam", "steamlibrary", "steamapps", "common", "epic games", "riot games", "ubisoft", "ea games",
    "xboxgames", "games", "thumbs", "previews", "buffer", "plugins", "stream recordings", "recordings", "screenshots",
];
const PLAIN_NAMES: [&str; 18] = ["user", "users", "admin", "administrator", "owner", "guest", "default", "public", "glint", "windows", "desktop", "gamer", "game", "home", "pc", "clip", "capture", "monitor"];

fn sep(c: char) -> bool {
    c == '\\' || c == '/'
}

fn known_folder(name: &str) -> bool {
    let n = name.to_lowercase();
    FOLDERS.contains(&n.as_str()) || n.starts_with("ffmpeg")
}

fn text(c: &[char]) -> String {
    c.iter().collect()
}

struct Start {
    len: usize,
    out: String,
    share: bool,
}

fn path_start(c: &[char], i: usize) -> Option<Start> {
    let at = |k: usize| c.get(i + k).copied().unwrap_or('\0');
    let before = if i == 0 { ' ' } else { c[i - 1] };
    if before.is_alphanumeric() {
        return None;
    }
    if at(0).is_ascii_alphabetic() {
        let colon = (1..4).find(|k| at(*k) != '\\')?;
        if at(colon) == ':' && sep(at(colon + 1)) {
            return Some(Start { len: colon + 1, out: format!("{}:", at(0)), share: false });
        }
    }
    if at(0) == '~' && sep(at(1)) {
        return Some(Start { len: 1, out: "~".into(), share: false });
    }
    if at(0) == '\\' && at(1) == '\\' && at(2).is_alphanumeric() && !sep(before) {
        return Some(Start { len: 2, out: "\\\\".into(), share: true });
    }
    if at(0) == '%' {
        let n = c[i + 1..].iter().take_while(|c| c.is_ascii_uppercase() || **c == '_').count();
        if n > 2 && at(n + 1) == '%' && sep(at(n + 2)) {
            return Some(Start { len: n + 2, out: text(&c[i..i + n + 2]), share: false });
        }
    }
    None
}

fn last_ext(c: &[char]) -> Option<(usize, String)> {
    let known = |e: &str| MEDIA.contains(&e) || PROGRAM.contains(&e) || GLINTS_OWN.contains(&e);
    (1..c.len()).rev().filter(|i| c[*i] == '.' && !c[*i - 1].is_whitespace()).find_map(|i| {
        let ext: String = c[i + 1..].iter().take_while(|c| c.is_ascii_alphanumeric()).collect();
        let end = i + 1 + ext.len();
        let ext = ext.to_lowercase();
        (known(&ext) && !c.get(end).is_some_and(|c| c.is_alphanumeric())).then_some((end, ext))
    })
}

fn folder_end(c: &[char]) -> usize {
    const AFTER: [&str; 5] = ["; ", " (os error", " (pid", " -> ", ") "];
    let s = text(c);
    let cut = AFTER.iter().filter_map(|a| s.find(a)).min().unwrap_or(s.len());
    s[..cut].trim_end().chars().count()
}

fn path_out(c: &[char], i: usize, s: Start) -> (String, usize) {
    let mut out = s.out;
    let mut i = i + s.len;
    let mut folders: Vec<String> = Vec::new();
    if s.share {
        let n = c[i..].iter().take_while(|c| !sep(**c) && !c.is_whitespace()).count();
        out.push_str("<pc>");
        i += n;
    }
    let slash = c.get(i).copied().filter(|x| sep(*x)).unwrap_or('\\');
    loop {
        let run = c[i..].iter().take_while(|x| sep(**x)).count();
        out.extend(&c[i..i + run]);
        i += run;
        let mut end = i;
        while end < c.len() && c[end] != slash && !"\"<>|*?:\n".contains(c[end]) && (end == i || path_start(c, end).is_none()) {
            end += 1;
        }
        let part = &c[i..end];
        if end < c.len() && c[end] == slash {
            let name = text(part);
            let users = folders.last().is_some_and(|f| f.eq_ignore_ascii_case("users")) && folders.len() == 1 && !out.starts_with("\\\\");
            if users {
                out = "~".into();
            } else if known_folder(&name) {
                out.push_str(&name);
            } else {
                out.push_str("<folder>");
            }
            folders.push(name);
            i = end;
            continue;
        }
        if part.is_empty() {
            return (out, i);
        }
        if let Some((len, ext)) = last_ext(part) {
            let own = GLINTS_OWN.contains(&ext.as_str()) && folders.iter().any(|f| f.eq_ignore_ascii_case("appdata"));
            let program = PROGRAM.contains(&ext.as_str());
            if own || program {
                out.push_str(&text(&part[..len]));
            } else {
                out.push_str(&format!("<file>.{ext}"));
            }
            return (out, i + len);
        }
        let len = folder_end(part);
        let name = text(&part[..len]);
        let word = name.split([' ', ',', ')', '\'']).next().unwrap_or("");
        if known_folder(&name) {
            out.push_str(&name);
            return (out, i + len);
        }
        if known_folder(word) && !name.contains('.') {
            out.push_str(word);
            return (out, i + word.chars().count());
        }
        out.push_str("<folder>");
        return (out, i + len);
    }
}

fn paths(line: &str) -> String {
    let c: Vec<char> = line.chars().collect();
    let mut out = String::with_capacity(line.len());
    let mut i = 0;
    while i < c.len() {
        match path_start(&c, i) {
            Some(s) => {
                let (new, next) = path_out(&c, i, s);
                out.push_str(&new);
                i = next.max(i + 1);
            }
            None => {
                out.push(c[i]);
                i += 1;
            }
        }
    }
    out
}

fn device(name: &str) -> String {
    for mark in ["'s ", "’s ", "의 "] {
        if let Some((owner, rest)) = name.split_once(mark) {
            let head = owner.rfind('(').map_or("", |p| &owner[..=p]);
            return format!("{head}<name>{mark}{rest}");
        }
    }
    name.to_string()
}

fn quotes(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut rest = line;
    while let Some((before, after)) = rest.split_once('"') {
        out.push_str(before);
        let Some((inside, next)) = after.split_once('"') else {
            out.push_str("\"<title>");
            return out;
        };
        let said = before.trim_end();
        let is_device = ["desktop", "microphone", "device", "input", "open"].iter().any(|w| said.ends_with(w));
        let system = said.ends_with("message:") || ["crash:", "panic:", ""].contains(&inside);
        let path = path_start(&inside.chars().collect::<Vec<_>>(), 0).is_some();
        out.push('"');
        out.push_str(&if is_device {
            device(inside)
        } else if system || path {
            inside.to_string()
        } else {
            "<title>".to_string()
        });
        out.push('"');
        rest = next;
    }
    out + rest
}

fn metadata(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut rest = line;
    while let Some(at) = rest.find("title=") {
        out.push_str(&rest[..at]);
        out.push_str("title=<title>");
        let tail = &rest[at + 6..];
        rest = tail.find(" -").map_or("", |e| &tail[e..]);
    }
    out + rest
}

fn stamp_len(line: &str) -> usize {
    let b = line.as_bytes();
    if b.len() > 24 && b[4] == b'-' && b[10] == b' ' && b[13] == b':' && b[23] == b' ' { 24 } else { 0 }
}

fn open_bracket(s: &str) -> Option<usize> {
    let mut closed = 0;
    for (i, c) in s.char_indices().rev() {
        match c {
            ')' => closed += 1,
            '(' if closed == 0 => return Some(i + 1),
            '(' => closed -= 1,
            _ => {}
        }
    }
    None
}

fn bare_files(line: &str) -> String {
    let mut out = String::new();
    let mut rest = line;
    while let Some((at, ext, end)) = rest.char_indices().filter(|(_, c)| *c == '.').find_map(|(i, _)| {
        let ext: String = rest[i + 1..].chars().take_while(|c| c.is_ascii_alphanumeric()).collect();
        let end = i + 1 + ext.len();
        let ends = !rest[end..].starts_with(|c: char| c.is_alphanumeric());
        let named = rest[..i].chars().next_back().is_some_and(|c| !c.is_whitespace() && !"(,=\"'".contains(c));
        (ends && named && MEDIA.contains(&ext.to_lowercase().as_str())).then_some((i, ext, end))
    }) {
        let head = &rest[..at];
        if head.ends_with("<file>") {
            out.push_str(&rest[..end]);
        } else {
            let from = [": ", "\"", "; ", "> ", "="].iter().filter_map(|d| head.rfind(d).map(|p| p + d.len())).chain(open_bracket(head)).max().unwrap_or(0);
            out.push_str(&head[..from]);
            out.push_str(&format!("<file>.{ext}"));
        }
        rest = &rest[end..];
    }
    out + rest
}

fn swap_words(text: &str, word: &str, to: &str, any_case: bool) -> String {
    let (hay, pat): (Vec<char>, Vec<char>) = (text.chars().collect(), word.chars().collect());
    let same = |a: char, b: char| a == b || any_case && a.to_lowercase().eq(b.to_lowercase());
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < hay.len() {
        let fits = i + pat.len() <= hay.len() && pat.iter().zip(&hay[i..]).all(|(a, b)| same(*a, *b));
        let alone = |edge: char, next: Option<&char>| !edge.is_alphanumeric() || !next.is_some_and(|c| c.is_alphanumeric());
        if fits && alone(pat[0], i.checked_sub(1).and_then(|p| hay.get(p))) && alone(pat[pat.len() - 1], hay.get(i + pat.len())) {
            out.push_str(to);
            i += pat.len();
        } else {
            out.push(hay[i]);
            i += 1;
        }
    }
    out
}

/// A widget's address is as good as a password: only its site stays.
fn widgets(l: &str) -> String {
    let (mut out, mut rest) = (String::new(), l);
    let after_host = |rest: &str| {
        let low = rest.to_ascii_lowercase();
        ["streamlabs.com", "streamelements.com"].iter().filter_map(|h| Some(low.find(h)? + h.len())).min()
    };
    while let Some(host) = after_host(rest) {
        let mut at = host + rest[host..].find(|c: char| !matches!(c, '.' | ':' | '0'..='9')).unwrap_or(0);
        let mut end = at;
        if rest[at..].starts_with(['/', '?']) {
            at += 1;
            end = rest[at..].find(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | '<' | '>' | ')')).map_or(rest.len(), |n| at + n);
        }
        out += &rest[..at];
        out += if end > at { "…" } else { "" };
        rest = &rest[end..];
    }
    out + rest
}

pub fn clean(log: &str, private: &Private) -> String {
    let long = |s: &&String| s.trim().chars().count() > 2;
    let mut titles: Vec<&String> = private.titles.iter().filter(long).filter(|t| log.contains(t.trim())).collect();
    titles.sort_by_key(|t| std::cmp::Reverse(t.len()));
    titles.dedup();
    let mut words: Vec<String> = Vec::new();
    for p in &private.people {
        words.push(p.trim().to_string());
        words.extend(p.split_whitespace().map(String::from));
    }
    words.retain(|w| w.chars().count() > 2 && !PLAIN_NAMES.contains(&w.to_lowercase().as_str()));
    words.sort_by_key(|w| std::cmp::Reverse(w.len()));
    words.dedup();
    let line = |l: &str| {
        let (stamp, l) = l.split_at(stamp_len(l));
        let mut l = quotes(&paths(&widgets(&metadata(l))));
        for t in &titles {
            l = swap_words(&l, t.trim(), "<title>", false);
        }
        l = bare_files(&l);
        if private.pc.trim().chars().count() > 2 {
            l = swap_words(&l, private.pc.trim(), "<pc>", true);
        }
        for w in &words {
            l = swap_words(&l, w, "<name>", true);
        }
        format!("{stamp}{l}")
    };
    log.split('\n').map(line).collect::<Vec<_>>().join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn jane() -> Private {
        Private { people: vec!["Jane Doe".into()], pc: "JANE-PC".into(), titles: vec!["my ex Sarah rage quits".into(), "ace, again".into()] }
    }

    #[test]
    fn a_widgets_address_does_not_leave_the_pc() {
        let none = Private { people: vec![], pc: String::new(), titles: vec![] };
        let said = clean("page https://streamlabs.com/alert-box/v3/ABC123?x=1 and https://www.streamelements.com/overlay/1/tok) at streamlabs.com", &none);
        assert!(!said.contains("ABC123") && !said.contains("tok") && said.contains("streamlabs.com/…") && said.ends_with("at streamlabs.com"), "{said}");
        for (line, wanted) in [
            ("https://StreamLabs.com/alert-box/v3/ABC", "https://StreamLabs.com/…"),
            ("https://streamelements.com:443/overlay/1/ABC x", "https://streamelements.com:443/… x"),
            ("https://streamlabs.com?token=ABC", "https://streamlabs.com?…"),
            ("streamlabs.com: refused, then STREAMLABS.COM/ABC.", "streamlabs.com: refused, then STREAMLABS.COM/…"),
        ] {
            assert_eq!(clean(line, &none), wanted);
        }
    }

    #[test]
    fn what_a_real_log_holds() {
        let at = "2026-12-24 20:01:02.123 ";
        for (line, wanted) in [
            (r"clip 30s of monitor 1 (DELL): saved 30.0s, 45.2 MB in 41 ms -> ~\Videos\Glint\VALORANT\VALORANT 2026-12-24 20-01-02.mp4; game audio target none", r"clip 30s of monitor 1 (DELL): saved 30.0s, 45.2 MB in 41 ms -> ~\Videos\Glint\<folder>\<file>.mp4; game audio target none"),
            (r"rename clip 17a: D:\Jane Doe clips\old one.mp4 -> D:\Jane Doe clips\my ex Sarah rage quits.mp4", r"rename clip 17a: D:\<folder>\<file>.mp4 -> D:\<folder>\<file>.mp4"),
            (r"library: C:\Users\JANEDO~1\Videos\a.b (c).mkv is not listed", r"library: ~\Videos\<file>.mkv is not listed"),
            (r"library: \\JANE-PC\share\Jane Doe\x.mp4 moved to E:\Clips\x.mp4", r"library: \\<pc>\<folder>\<folder>\<file>.mp4 moved to E:\<folder>\<file>.mp4"),
            (r"join: ~\Videos\a, b.mp4 to ~\Videos\c.mp4", r"join: ~\Videos\<file>.mp4 to ~\Videos\<file>.mp4"),
            (r#"audio: desktop "Speakers (Realtek)", microphone "Microphone (Jane's AirPods Pro)""#, r#"audio: desktop "Speakers (Realtek)", microphone "Microphone (<name>'s AirPods Pro)""#),
            (r#"library: clip 18 ("sarah") is back, its file returned: ~\Videos\Glint\sarah.mp4"#, r#"library: clip 18 ("<title>") is back, its file returned: ~\Videos\Glint\<file>.mp4"#),
            ("export: re-encode of my ex Sarah rage quits: 3 ranges, 12.0 s out, encoder amf", "export: re-encode of <title>: 3 ranges, 12.0 s out, encoder amf"),
            ("probe: my ex and me.mp4 did not answer within 20 s", "probe: <file>.mp4 did not answer within 20 s"),
            ("thumbnail: none for clip 18 (ace (2).mp4): no picture", "thumbnail: none for clip 18 (<file>.mp4): no picture"),
            (r"audio buffer: cannot write to D:\My Things (Access is denied. (os error 5)); staying in RAM", r"audio buffer: cannot write to D:\<folder> (os error 5)); staying in RAM"),
            ("polish: Sarah, me (2).png and Bob's.png: too small", "polish: <file>.png<file>.png: too small"),
            ("someone on JANE-PC, jane or DOE, not janet", "someone on <pc>, <name> or <name>, not janet"),
        ] {
            assert_eq!(clean(&format!("{at}{line}"), &jane()), format!("{at}{wanted}"));
        }
    }

    #[test]
    fn the_command_of_a_failed_export_keeps_its_options_only() {
        let line = r"  command: -hide_banner -ss 1.5 -i ~\Videos\Glint\Rust\my ex.mp4 -loop 1 -i D:\art\me and Bob.png -filter_complex [0:v]subtitles='C\:/Users/Jane Doe/AppData/Roaming/Glint/tmp/a.ass'[v] -metadata:s:a:0 title=Bob's mic -c:v h264_amf -metadata title=ace, again -movflags +faststart D:\out\ace, again.mp4";
        assert_eq!(
            clean(line, &jane()),
            r"  command: -hide_banner -ss 1.5 -i ~\Videos\Glint\<folder>\<file>.mp4 -loop 1 -i D:\<folder>\<file>.png -filter_complex [0:v]subtitles='~/AppData/Roaming/Glint/tmp/<file>.ass'[v] -metadata:s:a:0 title=<title> -c:v h264_amf -metadata title=<title> -movflags +faststart D:\<folder>\<file>.mp4"
        );
    }

    #[test]
    fn what_helps_stays_as_it_is() {
        for line in [
            "2026-12-24 20:01:02.123 capture 0: ended after 0.4 s, 0 frames: exit 0xFFFFFFEA, amf, frames from the card, Graphics Capture: [h264_amf @ 000001] AMF failed to initialise on the given D3D11 device: 1.",
            r"crash: exception 0xC0000005 in amfrt64.dll+0x1a2b3c",
            r"games: Rust <- D:\SteamLibrary\steamapps\common\RustClient.exe",
            r"C:\Program Files\ffmpeg-8.0\bin\ffmpeg.exe says: Error -22, 48.0 kHz, 7.1 MB/s",
            r"~\AppData\Roaming\Glint\settings.json could not be saved: The disk is full. (os error 112)",
            "clip 30s: Rust is not recorded right now (paused_away) and nothing in the buffer for that time",
            "export: output 1080p 60 fps, h264 high slow, rate cq (0 kbit/s, 0 MB), aac 192 kbit/s, .mp4",
            "https://github.com/swamie/glint/releases/download/v2.7.1/Glint.exe",
            "",
        ] {
            assert_eq!(clean(line, &Private { people: vec!["user".into(), "Al".into()], pc: "PC".into(), titles: vec!["".into(), "hi".into()] }), line);
        }
    }

    #[test]
    fn nothing_of_the_player_is_left() {
        let words = ["Sarah", "Jane", "Doe", "JANE", "ex ", "Bob"];
        for line in [
            r"D:\Jane Doe clips\my ex Sarah rage quits.mp4",
            r"C:\Users\Jane Doe",
            r"C:\Users\Jane Doe/Videos/Sarah.mp4",
            r"c:/users/jane doe/videos/Sarah and Bob.webm",
            r"{\x22path\x22:\x22D:\\Sarah\\Bob.mp4\x22}",
            r"\\JANE-PC\Jane",
            r"D:\Clips (Sarah)\Bob.exe.mp4 and D:\Sarah",
            "game \"unclosed Sarah",
            "import: skipped E:\\Sarah's 30.12.2025\\Bob vs. me.MP4: not a video",
        ] {
            let line = line.replace(r"\x22", "\"");
            let c = clean(&line, &jane());
            for w in words {
                assert!(!c.contains(w), "{w:?} is left in {c}");
            }
        }
    }
}
