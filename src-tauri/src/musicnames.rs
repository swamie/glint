/// (name to show, program file in lower case or "") for a media session's app id
/// (`SourceAppUserModelId`): "Spotify.exe", "SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify",
/// "Chrome", "MSEdge", "308046B0AF4A39CB" (Firefox), "Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic".
pub fn app_of(id: &str) -> (String, String) {
    let low = id.to_lowercase();
    let browser = browser_of(&low);
    // YouTube Music installed as an app from a browser keeps that browser's processes.
    if low.contains("cinhimbnkkaeohfgghhklpknlkffjgod") {
        return ("YouTube Music".into(), browser.map(|b| b.1).unwrap_or("chrome.exe").into());
    }
    if let Some((name, exe)) = browser {
        return (name.into(), exe.into());
    }
    const KNOWN: &[(&str, &str, &str)] = &[
        ("spotify", "Spotify", "spotify.exe"),
        ("zunemusic", "Media Player", "microsoft.media.player.exe"),
        ("zunevideo", "Movies & TV", "video.ui.exe"),
        ("applemusic", "Apple Music", "applemusic.exe"),
        ("itunes", "iTunes", "itunes.exe"),
        ("tidal", "TIDAL", "tidal.exe"),
        ("deezer", "Deezer", "deezer.exe"),
        ("amazon music", "Amazon Music", "amazon music.exe"),
        ("foobar2000", "foobar2000", "foobar2000.exe"),
        ("musicbee", "MusicBee", "musicbee.exe"),
        ("aimp", "AIMP", "aimp.exe"),
        ("vlc", "VLC", "vlc.exe"),
        ("winamp", "Winamp", "winamp.exe"),
        ("youtube music", "YouTube Music", "youtube music.exe"),
    ];
    if let Some((_, name, exe)) = KNOWN.iter().find(|(k, _, _)| low.contains(k)) {
        return ((*name).into(), (*exe).into());
    }
    let file = id.rsplit(['\\', '/']).next().unwrap_or(id);
    if file.to_lowercase().ends_with(".exe") && file.len() > 4 {
        return (file[..file.len() - 4].to_string(), file.to_lowercase());
    }
    // A store app: "Publisher.Name_hash!App" is shown as "Name".
    let pkg = id.split('!').next().unwrap_or(id).split('_').next().unwrap_or(id);
    let name = pkg.rsplit('.').next().unwrap_or(pkg);
    (if name.is_empty() { id.to_string() } else { name.to_string() }, String::new())
}

fn browser_of(low: &str) -> Option<(&'static str, &'static str)> {
    const BROWSERS: &[(&str, &str, &str)] = &[
        ("msedge", "Edge", "msedge.exe"),
        ("chrome", "Chrome", "chrome.exe"),
        ("brave", "Brave", "brave.exe"),
        ("firefox", "Firefox", "firefox.exe"),
        ("308046b0af4a39cb", "Firefox", "firefox.exe"),
        ("opera", "Opera", "opera.exe"),
        ("vivaldi", "Vivaldi", "vivaldi.exe"),
        ("arc", "Arc", "arc.exe"),
    ];
    BROWSERS.iter().find(|(k, _, _)| if *k == "arc" { low == "arc" || low.starts_with("arc.") } else { low.starts_with(k) || low.contains(&format!("\\{k}")) || low == *k }).map(|(_, n, e)| (*n, *e))
}

pub fn is_browser(exe: &str) -> bool {
    matches!(exe, "chrome.exe" | "msedge.exe" | "brave.exe" | "firefox.exe" | "opera.exe" | "vivaldi.exe" | "arc.exe")
}

pub fn from_window(exe: &str, title: &str) -> Option<(String, String, &'static str)> {
    let t = title.trim();
    let (app, rest): (&'static str, &str) = match exe {
        "vlc.exe" => ("VLC", t.strip_suffix(" - VLC media player")?),
        "foobar2000.exe" => {
            let cut = t.rfind("[foobar2000")?;
            ("foobar2000", t[..cut].trim())
        }
        "winamp.exe" => {
            let r = t.strip_suffix(" - Winamp")?;
            let r = match r.split_once(". ") {
                Some((n, after)) if !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()) => after,
                _ => r,
            };
            ("Winamp", r)
        }
        "musicbee.exe" => ("MusicBee", t.strip_suffix(" - MusicBee")?),
        "aimp.exe" => ("AIMP", if t.eq_ignore_ascii_case("aimp") { return None } else { t }),
        "mediamonkey.exe" | "mediamonkeyengine.exe" => ("MediaMonkey", t.strip_suffix(" - MediaMonkey")?),
        _ => return None,
    };
    let rest = rest.trim();
    if rest.is_empty() || rest.eq_ignore_ascii_case("foobar2000") {
        return None;
    }
    let (title, artist) = split_artist(rest);
    Some((title, artist, app))
}

pub fn split_artist(text: &str) -> (String, String) {
    let text = text.trim();
    if let Some((a, b)) = text.split_once(" - ") {
        // foobar2000's default: "Artist - [Album #03] Title".
        let b = b.trim();
        let b = if b.starts_with('[') { b.split_once(']').map(|(_, x)| x.trim()).filter(|x| !x.is_empty()).unwrap_or(b) } else { b };
        if !a.trim().is_empty() && !b.is_empty() {
            return (b.to_string(), a.trim().to_string());
        }
    }
    let low = text.to_lowercase();
    for ext in [".mp3", ".flac", ".wav", ".m4a", ".ogg", ".opus", ".aac", ".wma", ".aiff", ".mp4", ".mkv", ".webm"] {
        if low.ends_with(ext) {
            return (text[..text.len() - ext.len()].to_string(), String::new());
        }
    }
    (text.to_string(), String::new())
}

pub fn tidy(title: &str, artist: &str) -> (String, String) {
    let (title, artist) = (title.trim(), artist.trim());
    if artist.is_empty() {
        return split_artist(title);
    }
    // YouTube's "Artist - Topic" channels.
    (title.to_string(), artist.strip_suffix(" - Topic").unwrap_or(artist).to_string())
}

pub fn base64(bytes: &[u8]) -> String {
    const A: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for c in bytes.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        out.push(A[(n >> 18) as usize & 63] as char);
        out.push(A[(n >> 12) as usize & 63] as char);
        out.push(if c.len() > 1 { A[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if c.len() > 2 { A[n as usize & 63] as char } else { '=' });
    }
    out
}

pub fn short_hash(text: &str) -> String {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in text.bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    format!("{h:016x}")
}

pub fn exe_name_ok(name: &str) -> bool {
    let named = if cfg!(windows) { name.len() > 4 && name.to_lowercase().ends_with(".exe") } else { !name.is_empty() };
    named && name.len() <= 80 && name.chars().all(|c| !c.is_control() && !"<>:\"/\\|?*".contains(c))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn apps() {
        let a = |id: &str| { let (n, e) = app_of(id); format!("{n}|{e}") };
        assert_eq!(a("Spotify.exe"), "Spotify|spotify.exe");
        assert_eq!(a("SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify"), "Spotify|spotify.exe");
        assert_eq!(a("Chrome"), "Chrome|chrome.exe");
        assert_eq!(a("Chrome._crx_cinhimbnkkaeohfgghhklpknlkffjgod"), "YouTube Music|chrome.exe");
        assert_eq!(a("MSEdge._crx_cinhimbnkkaeohfgghhklpknlkffjgod"), "YouTube Music|msedge.exe");
        assert_eq!(a("MSEdge"), "Edge|msedge.exe");
        assert_eq!(a("308046B0AF4A39CB"), "Firefox|firefox.exe");
        assert_eq!(a("firefox.exe"), "Firefox|firefox.exe");
        assert_eq!(a("Brave"), "Brave|brave.exe");
        assert_eq!(a("Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic"), "Media Player|microsoft.media.player.exe");
        assert_eq!(a("AppleInc.AppleMusicWin_nzyj5cx40ttqa!App"), "Apple Music|applemusic.exe");
        assert_eq!(a("foobar2000.exe"), "foobar2000|foobar2000.exe");
        assert_eq!(a("C:\\Tools\\Dopamine.exe"), "Dopamine|dopamine.exe");
        assert_eq!(a("Some.Publisher.Player_abc123!App"), "Player|");
        assert_eq!(a("Marcel.exe"), "Marcel|marcel.exe");
    }

    #[test]
    fn windows() {
        let w = |exe: &str, t: &str| from_window(exe, t).map(|(a, b, c)| format!("{a}|{b}|{c}"));
        assert_eq!(w("vlc.exe", "Daft Punk - Around the World - VLC media player").as_deref(), Some("Around the World|Daft Punk|VLC"));
        assert_eq!(w("vlc.exe", "track 04.flac - VLC media player").as_deref(), Some("track 04|​|VLC".replace('\u{200b}', "").as_str()));
        assert_eq!(w("vlc.exe", "VLC media player"), None);
        assert_eq!(w("foobar2000.exe", "Burial - [Untrue #02] Archangel  [foobar2000]").as_deref(), Some("Archangel|Burial|foobar2000"));
        assert_eq!(w("foobar2000.exe", "foobar2000 v2.1"), None);
        assert_eq!(w("winamp.exe", "7. Air - La Femme d'Argent - Winamp").as_deref(), Some("La Femme d'Argent|Air|Winamp"));
        assert_eq!(w("musicbee.exe", "Bonobo - Kerala - MusicBee").as_deref(), Some("Kerala|Bonobo|MusicBee"));
        assert_eq!(w("aimp.exe", "AIMP"), None);
        assert_eq!(w("notepad.exe", "a - b"), None);
    }

    #[test]
    fn tidying() {
        assert_eq!(tidy("Song", "Artist - Topic"), ("Song".into(), "Artist".into()));
        assert_eq!(tidy("Artist - Song", ""), ("Song".into(), "Artist".into()));
        assert_eq!(tidy("Song", ""), ("Song".into(), String::new()));
    }

    #[test]
    fn small_things() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foobar"), "Zm9vYmFy");
        assert!(exe_name_ok("Spotify.exe") && exe_name_ok("Amazon Music.exe"));
        assert!(!exe_name_ok("..\\x.exe") && !exe_name_ok("a/b.exe"));
        assert_eq!(exe_name_ok(".exe") || exe_name_ok("spotify"), !cfg!(windows));
        assert_ne!(short_hash("a"), short_hash("b"));
    }
}
