//! The files of this PC as Glint's own pages load them: `http://asset.<key>.localhost/<path>`. This stands in
//! for Tauri's own handler, which gives them to every page and frame of a window. The key is new at each start
//! and only a page of Glint's is told it, so an outside page in a frame has no address to ask for.
use std::collections::BTreeSet;
use std::fs::{self, File};
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use tauri::http::{header, Method, Request, Response, StatusCode, Uri};
use tauri::utils::mime_type::MimeType;

const PAGE: &str = "http://tauri.localhost";
const MOST_AT_ONCE: u64 = 1000 * 1024;

static KEY: LazyLock<String> = LazyLock::new(|| crate::plugins::token()[..32].to_string());
static SHARES: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

/// WebView2 runs a window's scripts in its frames too, so the page's address is looked at first.
pub fn page_script() -> String {
    format!(r#"if (window === window.top && location.origin === "{PAGE}") window.GLINT_FILES = "asset.{}";"#, *KEY)
}

#[derive(Debug, PartialEq)]
enum Place {
    Drive,
    Share(String),
    Other,
}

fn place(path: &str) -> Place {
    let path = path.replace('/', "\\");
    if matches!(path.as_bytes(), [letter, b':', b'\\', ..] if letter.is_ascii_alphabetic()) {
        return Place::Drive;
    }
    let mut parts = path.strip_prefix(r"\\").unwrap_or_default().split('\\');
    match (parts.next(), parts.next()) {
        (Some(server), Some(share)) if !matches!(server, "" | "?" | ".") && !share.is_empty() => Place::Share(format!(r"\\{server}\{share}").to_lowercase()),
        _ => Place::Other,
    }
}

/// The player chose this file, so the network share it is on (if it is on one) may be read.
pub fn chosen(path: &str) {
    if let Place::Share(root) = place(path) {
        SHARES.lock().unwrap().insert(root);
    }
}

/// `text` is JSON, where a path's backslashes are doubled, and doubled again in a text inside a text.
fn names_share(text: &str, root: &str) -> bool {
    let mut flat = String::with_capacity(text.len());
    for c in text.chars().map(|c| if c == '/' { '\\' } else { c }) {
        if c != '\\' || !flat.ends_with('\\') {
            flat.push(c);
        }
    }
    let start = format!("\"{}", &root[1..]);
    flat.to_lowercase().split(&start).skip(1).any(|rest| rest.starts_with(['\\', '"']))
}

/// The settings, the library and the projects name every folder and file the player uses.
fn is_own_share(root: &str, data: &Path) -> bool {
    if SHARES.lock().unwrap().contains(root) {
        return true;
    }
    let own = place(&data.to_string_lossy()) == Place::Share(root.into())
        || [data.to_path_buf(), data.join("projects")]
            .iter()
            .filter_map(|dir| fs::read_dir(dir).ok())
            .flatten()
            .flatten()
            .map(|entry| entry.path())
            .filter(|file| file.to_string_lossy().trim_end_matches(".bak").ends_with(".json"))
            .filter_map(|file| fs::read(file).ok())
            .any(|text| names_share(&String::from_utf8_lossy(&text), root));
    if own {
        SHARES.lock().unwrap().insert(root.into());
    }
    own
}

fn unescape(text: &str) -> String {
    let b = text.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = |at: usize| b.get(at).and_then(|c| (*c as char).to_digit(16));
        match (b[i], hex(i + 1), hex(i + 2)) {
            (b'%', Some(high), Some(low)) => {
                out.push((high * 16 + low) as u8);
                i += 3;
            }
            (c, ..) => {
                out.push(c);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn wanted(uri: &Uri, key: &str, own_share: impl Fn(&str) -> bool) -> Result<PathBuf, String> {
    if uri.host() != Some(&format!("{key}.localhost")) {
        return Err("a page that is not Glint's asked for a file of this PC".into());
    }
    let path = unescape(uri.path().strip_prefix('/').unwrap_or_default());
    match place(&path) {
        Place::Drive => Ok(path.into()),
        Place::Share(root) if own_share(&root) => Ok(path.into()),
        Place::Share(root) => Err(format!("a file on {root}, which is in none of the player's folders, clips and projects")),
        Place::Other => Err("a file that is not on a drive".into()),
    }
}

/// First and last byte. A `Range` with more than one part is refused: no element of a page sends one.
fn range(text: &str, len: u64) -> Option<(u64, u64)> {
    let (first, last) = text.strip_prefix("bytes=")?.trim().split_once('-')?;
    let (first, last) = (first.trim(), last.trim());
    let end = len.checked_sub(1)?;
    let (first, last) = match (first.is_empty(), last.is_empty()) {
        (true, _) => (len - last.parse::<u64>().ok()?.min(len), end),
        (false, true) => (first.parse().ok()?, end),
        (false, false) => (first.parse().ok()?, last.parse::<u64>().ok()?.min(end)),
    };
    (first <= last).then(|| (first, last.min(first + MOST_AT_ONCE - 1)))
}

fn read(path: &Path, request: &Request<Vec<u8>>) -> io::Result<Response<Vec<u8>>> {
    let mut file = File::open(path)?;
    let len = file.metadata()?.len();
    let mut start = Vec::new();
    (&mut file).take(8192).read_to_end(&mut start)?;
    let reply = Response::builder().header(header::ACCESS_CONTROL_ALLOW_ORIGIN, PAGE).header(header::CONTENT_TYPE, MimeType::parse(&start, &path.to_string_lossy()));

    let part = request.headers().get(header::RANGE).and_then(|v| v.to_str().ok()).map(|text| range(text, len));
    let (reply, first, count) = match part {
        None => (reply, 0, len),
        Some(Some((first, last))) => {
            let reply = reply
                .status(StatusCode::PARTIAL_CONTENT)
                .header(header::ACCEPT_RANGES, "bytes")
                .header(header::ACCESS_CONTROL_EXPOSE_HEADERS, "content-range")
                .header(header::CONTENT_RANGE, format!("bytes {first}-{last}/{len}"));
            (reply, first, last + 1 - first)
        }
        Some(None) => (reply.status(StatusCode::RANGE_NOT_SATISFIABLE).header(header::CONTENT_RANGE, format!("bytes */{len}")), 0, 0),
    };
    let mut body = Vec::new();
    if request.method() != Method::HEAD {
        file.seek(SeekFrom::Start(first))?;
        body.reserve_exact(count as usize);
        file.take(count).read_to_end(&mut body)?;
    }
    reply.header(header::CONTENT_LENGTH, count).body(body).map_err(io::Error::other)
}

pub fn respond(request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let status = match wanted(request.uri(), &KEY, |root| is_own_share(root, &crate::util::data_dir())) {
        Ok(path) => match read(&path, request) {
            Ok(reply) => return reply,
            Err(e) if e.kind() == io::ErrorKind::NotFound => StatusCode::NOT_FOUND,
            Err(e) if e.kind() == io::ErrorKind::PermissionDenied => StatusCode::FORBIDDEN,
            Err(_) => StatusCode::INTERNAL_SERVER_ERROR,
        },
        Err(why) => {
            static SAID: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());
            if SAID.lock().unwrap().insert(why.clone()) {
                crate::util::log(&format!("window: refused: {why}"));
            }
            StatusCode::FORBIDDEN
        }
    };
    let mut reply = Response::new(Vec::new());
    *reply.status_mut() = status;
    reply.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, header::HeaderValue::from_static(PAGE));
    reply
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "0123456789abcdef0123456789abcdef";

    fn ask(host: &str, path: &str) -> Result<PathBuf, String> {
        let escaped: String = path.bytes().map(|b| if b.is_ascii_alphanumeric() { (b as char).to_string() } else { format!("%{b:02X}") }).collect();
        wanted(&format!("asset://{host}/{escaped}").parse().unwrap(), KEY, |root| root == r"\\nas\clips")
    }

    #[test]
    fn only_an_address_with_the_key_gets_a_file() {
        let own = format!("{KEY}.localhost");
        assert_eq!(ask(&own, r"C:\Vidéos\100% a.mp4"), Ok(r"C:\Vidéos\100% a.mp4".into()));
        for host in ["localhost", KEY, "0.localhost", &format!("{KEY}.localhost.example.com"), &format!("x.{KEY}.localhost"), &format!("{KEY}@localhost")] {
            assert!(ask(host, r"C:\a.mp4").is_err(), "{host}");
        }
    }

    #[test]
    fn a_share_is_read_only_when_it_is_the_players() {
        let own = format!("{KEY}.localhost");
        for path in [r"C:\a.mp4", "d:/a.mp4", r"\\nas\clips\a.mp4", r"\\NAS\Clips\Game\a.mp4", "//nas/clips/a.mp4"] {
            assert_eq!(ask(&own, path), Ok(path.into()));
        }
        for path in [r"\\evil\share\a", "//evil/share/a", r"\/evil\share/a", r"\\nas\other\a", r"\\nas\clips2\a", r"\\nas", r"\\?\C:\a.mp4", r"\\?\UNC\evil\share\a", r"\\.\pipe\a", "//./pipe/a", "//?/C:/a", r"\??\UNC\evil\share\a", r"\a", "a.mp4", "C:a.mp4", "", r"\\\evil\share"] {
            assert!(ask(&own, path).is_err(), "{path}");
        }
    }

    #[test]
    fn the_players_data_names_the_players_shares() {
        let has = |text: &str| names_share(text, r"\\nas\clips");
        assert!(has(r#"{"clips_dir":"\\\\NAS\\Clips"}"#));
        assert!(has(r#"[{"path":"\\\\nas\\clips\\Game\\a.mp4"}]"#));
        assert!(has(r#"{"clips_dir":"//nas/clips/"}"#));
        assert!(has(r#"{"state":"{\"path\":\"\\\\\\\\nas\\\\clips\\\\a.mp4\"}"}"#));
        assert!(!has(r#"{"path":"\\\\nas\\clips2\\a.mp4"}"#));
        assert!(!has(r#"{"path":"C:\\nas\\clips\\a.mp4"}"#));
        assert!(!has(r#"{"path":"\\\\evil\\nas\\clips\\a.mp4"}"#));
    }

    #[test]
    fn a_share_named_in_a_project_is_the_players_and_stays_so() {
        let data = std::env::temp_dir().join(format!("glint-assets-{}", std::process::id()));
        fs::create_dir_all(data.join("projects")).unwrap();
        let root = r"\\projects-nas\media";
        assert!(!is_own_share(root, &data));
        fs::write(data.join("projects").join("a.state.json"), r#"{"src":"\\\\projects-nas\\media\\song.mp3"}"#).unwrap();
        assert!(is_own_share(root, &data));
        fs::remove_dir_all(&data).unwrap();
        assert!(is_own_share(root, &data));
        assert!(!is_own_share(r"\\picked-nas\music", &data));
        chosen(r"\\Picked-NAS\Music\song.mp3");
        assert!(is_own_share(r"\\picked-nas\music", &data));
        assert!(is_own_share(r"\\home\users$", Path::new(r"\\Home\users$\v\AppData\Roaming\Glint")));
    }
}
