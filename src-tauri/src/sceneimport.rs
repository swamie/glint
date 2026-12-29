//! Reads scenes made in other programs: a Streamlabs .overlay file (a ZIP with a config.json and its pictures and
//! videos) and an OBS scene collection (one JSON file). The page turns what is in them into Glint's own scenes.
use crate::util;
use serde_json::{json, Value};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

const MOST_JSON: u64 = 32 << 20;
const MOST_FILES: usize = 3000;
const MOST_DIR: u64 = 16 << 20;
const MOST_BYTES: u64 = 3 << 30;
const MEDIA: [&str; 11] = ["png", "jpg", "jpeg", "gif", "webp", "bmp", "webm", "mp4", "mov", "mkv", "avi"];

struct Entry {
    name: String,
    packed: u64,
    size: u64,
    method: u16,
    at: u64,
}

fn u16_at(b: &[u8], at: usize) -> Option<u64> {
    Some(u16::from_le_bytes(b.get(at..at + 2)?.try_into().ok()?) as u64)
}
fn u32_at(b: &[u8], at: usize) -> Option<u64> {
    Some(u32::from_le_bytes(b.get(at..at + 4)?.try_into().ok()?) as u64)
}

/// What the ZIP's directory lists. It stands at the end of the file, before a comment of up to 64 KB.
fn entries(f: &mut File) -> Result<Vec<Entry>, String> {
    let broken = || "The file is damaged or not a ZIP".to_string();
    let len = f.metadata().map_err(|e| e.to_string())?.len();
    let tail = len.min(65_557);
    let mut end = vec![0; tail as usize];
    f.seek(SeekFrom::Start(len - tail)).and_then(|_| f.read_exact(&mut end)).map_err(|e| e.to_string())?;
    let e = end.windows(4).rposition(|w| w == b"PK\x05\x06").ok_or_else(broken)?;
    let (count, size, start) = (u16_at(&end, e + 10).ok_or_else(broken)?, u32_at(&end, e + 12).ok_or_else(broken)?, u32_at(&end, e + 16).ok_or_else(broken)?);
    if size > MOST_DIR || start + size > len || count as usize > MOST_FILES {
        return Err(broken());
    }
    let mut dir = vec![0; size as usize];
    f.seek(SeekFrom::Start(start)).and_then(|_| f.read_exact(&mut dir)).map_err(|e| e.to_string())?;
    let (mut at, mut all) = (0, Vec::new());
    for _ in 0..count {
        let one = (|| {
            if dir.get(at..at + 4)? != b"PK\x01\x02" {
                return None;
            }
            let (name, extra, comment) = (u16_at(&dir, at + 28)? as usize, u16_at(&dir, at + 30)? as usize, u16_at(&dir, at + 32)? as usize);
            let e = Entry { name: String::from_utf8_lossy(dir.get(at + 46..at + 46 + name)?).into_owned(), method: u16_at(&dir, at + 10)? as u16, packed: u32_at(&dir, at + 20)?, size: u32_at(&dir, at + 24)?, at: u32_at(&dir, at + 42)? };
            at += 46 + name + extra + comment;
            Some(e)
        })();
        all.push(one.ok_or_else(broken)?);
    }
    Ok(all)
}

/// Unpacks one entry, never more than it says it holds.
fn unpack(f: &mut File, e: &Entry, to: &mut dyn std::io::Write) -> Result<(), String> {
    let mut head = [0; 30];
    f.seek(SeekFrom::Start(e.at)).and_then(|_| f.read_exact(&mut head)).map_err(|e| e.to_string())?;
    if head[..4] != *b"PK\x03\x04" {
        return Err("The file is damaged".into());
    }
    let skip = u16_at(&head, 26).unwrap_or(0) + u16_at(&head, 28).unwrap_or(0);
    f.seek(SeekFrom::Current(skip as i64)).map_err(|e| e.to_string())?;
    let packed = f.take(e.packed);
    let mut from: Box<dyn Read + '_> = match e.method {
        0 => Box::new(packed),
        8 => Box::new(flate2::read::DeflateDecoder::new(packed)),
        _ => return Err("It is packed in a way Glint cannot read".into()),
    };
    let wrote = std::io::copy(&mut from.by_ref().take(e.size + 1), to).map_err(|e| e.to_string())?;
    if wrote == e.size { Ok(()) } else { Err("The file is damaged".into()) }
}

/// "12.png", or "7/first.png" for a set of pictures. Never a way out of the folder.
fn media_name(name: &str) -> Option<String> {
    let parts: Vec<&str> = name.split('/').collect();
    let fine = |p: &&str| !p.is_empty() && *p != "." && *p != ".." && !p.contains(['\\', ':', '\0']);
    if parts.len() > 2 || !parts.iter().all(fine) {
        return None;
    }
    let ext = Path::new(parts.last()?).extension()?.to_str()?.to_ascii_lowercase();
    MEDIA.contains(&ext.as_str()).then_some(ext)
}

fn read_overlay(path: &Path, dir: &Path, id: &str) -> Result<(Value, Value), String> {
    let mut f = File::open(path).map_err(|e| e.to_string())?;
    let all = entries(&mut f)?;
    let config = all.iter().find(|e| e.name == "config.json").filter(|e| e.size <= MOST_JSON).ok_or("There is no Streamlabs theme in this file")?;
    let mut text = Vec::new();
    unpack(&mut f, config, &mut text)?;
    let config: Value = serde_json::from_slice(&text).map_err(|_| "The theme's config.json could not be read")?;
    let media: Vec<(&Entry, String)> = all.iter().filter_map(|e| Some((e, media_name(&e.name)?))).collect();
    if media.iter().map(|(e, _)| e.size).sum::<u64>() > MOST_BYTES {
        return Err("The theme is larger than 3 GB".into());
    }
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let mut files = serde_json::Map::new();
    for (n, (e, ext)) in media.iter().enumerate() {
        let to = dir.join(format!("theme-{id}-{n}.{ext}"));
        let done = File::create(&to).map_err(|e| e.to_string()).and_then(|mut out| unpack(&mut f, e, &mut out));
        match done {
            Ok(()) => {
                files.insert(e.name.clone(), json!(to.to_string_lossy()));
            }
            Err(why) => {
                let _ = std::fs::remove_file(&to);
                util::log(&format!("scene import: a file of the theme could not be unpacked: {why}"));
            }
        }
    }
    Ok((config, Value::Object(files)))
}

pub fn read(path: &Path, dir: &Path, id: &str) -> Result<Value, String> {
    let name = path.file_stem().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let mut start = [0; 2];
    File::open(path).and_then(|mut f| f.read_exact(&mut start)).map_err(|e| e.to_string())?;
    if start == *b"PK" {
        let (config, files) = read_overlay(path, dir, id)?;
        return Ok(json!({ "kind": "overlay", "name": name, "config": config, "files": files }));
    }
    if std::fs::metadata(path).map_err(|e| e.to_string())?.len() > MOST_JSON {
        return Err("The file is too large for a scene collection".into());
    }
    let text = std::fs::read(path).map_err(|e| e.to_string())?;
    let config: Value = serde_json::from_slice(text.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(&text)).map_err(|_| "This is not a scene collection".to_string())?;
    if !config["sources"].is_array() {
        return Err("This is not an OBS scene collection".into());
    }
    let mut files = serde_json::Map::new();
    local_files(&config, &mut files);
    Ok(json!({ "kind": "obs", "name": config["name"].as_str().unwrap_or(&name), "config": config, "files": files }))
}

/// Every path a collection names that is on this PC. A collection holds no files itself. One on a network share
/// is not looked for: Windows would sign in to whatever server the collection names.
fn local_files(v: &Value, out: &mut serde_json::Map<String, Value>) {
    match v {
        Value::Object(o) => o.values().for_each(|v| local_files(v, out)),
        Value::Array(a) => a.iter().for_each(|v| local_files(v, out)),
        Value::String(s) if s.len() < 1000 && media_name(s.rsplit(['/', '\\']).next().unwrap_or("")).is_some() => {
            let p = PathBuf::from(s);
            let share = s.len() > 1 && s.bytes().take(2).all(|b| b == b'/' || b == b'\\');
            if !share && p.is_absolute() && p.is_file() {
                out.insert(s.clone(), json!(s));
            }
        }
        _ => {}
    }
}

#[tauri::command(async)]
pub fn scene_import(path: String) -> Result<Value, String> {
    read(Path::new(&path), &util::data_dir().join("plugin-files").join("recording"), &util::new_id())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    /// A ZIP as other programs write it: `packed` with deflate, else stored.
    fn zip(files: &[(&str, &[u8])], packed: bool) -> Vec<u8> {
        let (mut out, mut dir) = (Vec::new(), Vec::new());
        for (name, data) in files {
            let body = if packed {
                let mut e = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
                e.write_all(data).unwrap();
                e.finish().unwrap()
            } else {
                data.to_vec()
            };
            let mid = |b: &mut Vec<u8>| {
                b.extend((if packed { 8u16 } else { 0 }).to_le_bytes());
                b.extend([0; 8]);
                b.extend((body.len() as u32).to_le_bytes());
                b.extend((data.len() as u32).to_le_bytes());
                b.extend((name.len() as u16).to_le_bytes());
            };
            dir.extend(b"PK\x01\x02\x14\0\x14\0\0\0");
            mid(&mut dir);
            dir.extend([0; 12]);
            dir.extend((out.len() as u32).to_le_bytes());
            dir.extend(name.as_bytes());
            out.extend(b"PK\x03\x04\x14\0\0\0");
            mid(&mut out);
            out.extend([0; 2]);
            out.extend(name.as_bytes());
            out.extend(&body);
        }
        let at = out.len() as u32;
        out.extend(&dir);
        out.extend(b"PK\x05\x06\0\0\0\0");
        out.extend([files.len() as u16, files.len() as u16].iter().flat_map(|n| n.to_le_bytes()));
        out.extend((dir.len() as u32).to_le_bytes());
        out.extend(at.to_le_bytes());
        out.extend(b"\x05\0hello");
        out
    }
    fn folder(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("glint-import-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn a_theme_gives_its_config_and_its_media_and_nothing_leaves_the_folder() {
        let picture = vec![7u8; 100_000];
        for packed in [true, false] {
            let d = folder(if packed { "packed" } else { "stored" });
            let theme = d.join("My theme.overlay");
            std::fs::write(&theme, zip(&[("config.json", br#"{"nodeType":"RootNode"}"#), ("1.png", &picture), ("7/a.PNG", b"x"), ("../out.png", b"no"), ("C:\\w.png", b"no"), ("run.exe", b"no"), ("a/b/c.png", b"no")], packed)).unwrap();
            let v = read(&theme, &d.join("kept"), "t").unwrap();
            assert_eq!((v["kind"].as_str(), v["name"].as_str(), v["config"]["nodeType"].as_str()), (Some("overlay"), Some("My theme"), Some("RootNode")));
            let files = v["files"].as_object().unwrap();
            assert_eq!(files.keys().collect::<Vec<_>>(), ["1.png", "7/a.PNG"]);
            assert_eq!(std::fs::read(files["1.png"].as_str().unwrap()).unwrap(), picture);
            assert_eq!(std::fs::read_dir(d.join("kept")).unwrap().count(), 2);
            assert!(!d.join("out.png").exists());
            std::fs::remove_dir_all(d).unwrap();
        }
    }

    #[test]
    fn one_that_unpacks_to_more_than_it_says_is_refused() {
        let d = folder("bomb");
        let mut z = zip(&[("config.json", b"{}"), ("1.png", &[0; 50_000])], true);
        let at = z.windows(4).rposition(|w| w == 50_000u32.to_le_bytes()).unwrap();
        z[at..at + 4].copy_from_slice(&10u32.to_le_bytes());
        std::fs::write(d.join("a.overlay"), z).unwrap();
        let v = read(&d.join("a.overlay"), &d.join("kept"), "t").unwrap();
        assert!(v["files"].as_object().unwrap().is_empty() && std::fs::read_dir(d.join("kept")).unwrap().count() == 0);
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn a_directory_that_is_too_large_is_not_read() {
        let d = folder("dir");
        let mut z = zip(&[("config.json", b"{}")], false);
        let (end, size) = (z.len() - 27, z.len() - 27 + 12);
        let tail = z.split_off(end);
        z.resize(z.len() + MOST_DIR as usize, 0);
        z.extend(tail);
        let at = size + MOST_DIR as usize;
        let was = u32_at(&z, at).unwrap() as u32;
        z[at..at + 4].copy_from_slice(&(was + MOST_DIR as u32).to_le_bytes());
        std::fs::write(d.join("a.overlay"), z).unwrap();
        assert!(read(&d.join("a.overlay"), &d.join("kept"), "t").is_err());
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn a_collection_says_which_of_its_files_are_here() {
        let d = folder("obs");
        let here = d.join("logo.png");
        std::fs::write(&here, b"x").unwrap();
        let there = d.join("gone.mp4");
        let c = json!({ "name": "Mine", "sources": [{ "settings": { "file": here, "local_file": there, "share": format!("/{}", here.display()), "text": "a.png" } }] });
        std::fs::write(d.join("c.json"), format!("\u{feff}{c}")).unwrap();
        let v = read(&d.join("c.json"), &d, "t").unwrap();
        assert_eq!((v["kind"].as_str(), v["name"].as_str()), (Some("obs"), Some("Mine")));
        assert_eq!(v["files"].as_object().unwrap().keys().collect::<Vec<_>>(), [here.to_str().unwrap()]);
        for (name, text) in [("a.json", "{}"), ("b.json", "nothing"), ("c.zip", "PK")] {
            std::fs::write(d.join(name), text).unwrap();
            assert!(read(&d.join(name), &d, "t").is_err(), "{name}");
        }
        std::fs::remove_dir_all(d).unwrap();
    }
}
