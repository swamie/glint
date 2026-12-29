use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

#[derive(Clone, Debug, Serialize)]
pub struct SysFont {
    pub family: String,
    pub path: String,
    pub index: u32,
    pub weight: u16,
    pub italic: bool,
}

#[derive(Clone, Debug, PartialEq)]
struct Face {
    family: String,
    weight: u16,
    italic: bool,
    index: u32,
}

static CACHE: Mutex<Option<Vec<SysFont>>> = Mutex::new(None);
const EXT: [&str; 4] = ["ttf", "otf", "ttc", "otc"];
const MAX_FILES: usize = 20_000;

pub fn list(fresh: bool) -> Vec<SysFont> {
    if !fresh {
        if let Some(v) = CACHE.lock().unwrap().as_ref() {
            return v.clone();
        }
    }
    let v = pick_faces(font_files().iter().flat_map(|p| read_faces(p).into_iter().map(move |f| (p.clone(), f))));
    *CACHE.lock().unwrap() = Some(v.clone());
    v
}

pub fn bytes(path: &str, index: u32) -> Result<Vec<u8>, String> {
    let known = CACHE.lock().unwrap().as_ref().map(|v| v.iter().any(|f| f.path == path && f.index == index)).unwrap_or(false);
    if !known && !list(false).iter().any(|f| f.path == path && f.index == index) {
        return Err("Not an installed font".into());
    }
    let data = std::fs::read(path).map_err(|e| format!("{path}: {e}"))?;
    if data.len() >= 4 && (&data[0..4] == b"ttcf") {
        return face_from_collection(&data, index).ok_or_else(|| "Unreadable font collection".to_string());
    }
    Ok(data)
}

fn pick_faces(all: impl Iterator<Item = (PathBuf, Face)>) -> Vec<SysFont> {
    let mut best: HashMap<String, SysFont> = HashMap::new();
    let score = |f: &SysFont| (f.italic as i32) * 10_000 + (f.weight as i32 - 700).abs() * 2 - (f.weight >= 700) as i32;
    for (path, f) in all {
        let fam = f.family.trim().to_string();
        if fam.is_empty() || fam.starts_with('.') || fam.chars().any(|c| c.is_control()) {
            continue;
        }
        let cand = SysFont { family: fam.clone(), path: path.to_string_lossy().into_owned(), index: f.index, weight: f.weight, italic: f.italic };
        let key = fam.to_lowercase();
        if best.get(&key).map(|cur| score(&cand) < score(cur)).unwrap_or(true) {
            best.insert(key, cand);
        }
    }
    let mut v: Vec<SysFont> = best.into_values().collect();
    v.sort_by(|a, b| a.family.to_lowercase().cmp(&b.family.to_lowercase()));
    v
}

fn font_files() -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut add = |p: PathBuf, out: &mut Vec<PathBuf>| {
        let ok = p.extension().and_then(|e| e.to_str()).map(|e| EXT.contains(&e.to_ascii_lowercase().as_str())).unwrap_or(false);
        if ok && out.len() < MAX_FILES && seen.insert(p.to_string_lossy().to_lowercase()) && p.is_file() {
            out.push(p);
        }
    };
    for p in listed_files() {
        add(p, &mut out);
    }
    for d in font_dirs() {
        walk(&d, 0, &mut |p| add(p, &mut out));
    }
    out
}

fn walk(dir: &Path, depth: u32, f: &mut dyn FnMut(PathBuf)) {
    if depth > 6 {
        return;
    }
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let p = e.path();
        match e.file_type() {
            Ok(t) if t.is_dir() => walk(&p, depth + 1, f),
            Ok(_) => f(p),
            Err(_) => {}
        }
    }
}

#[cfg(windows)]
fn font_dirs() -> Vec<PathBuf> {
    let mut v = vec![];
    let win = std::env::var_os("WINDIR").or_else(|| std::env::var_os("SystemRoot")).map(PathBuf::from).unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
    v.push(win.join("Fonts"));
    if let Some(l) = std::env::var_os("LOCALAPPDATA") {
        v.push(PathBuf::from(l).join(r"Microsoft\Windows\Fonts"));
    }
    v
}

/// The files the registry's Fonts keys name: a bare name is in %WINDIR%\Fonts, a full path anywhere
/// (fonts installed for one user, or by a font manager, live outside the Fonts folder).
#[cfg(windows)]
fn listed_files() -> Vec<PathBuf> {
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
    use winreg::RegKey;
    let dir = font_dirs().remove(0);
    let mut v = vec![];
    for hive in [HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER] {
        let Ok(k) = RegKey::predef(hive).open_subkey(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts") else { continue };
        for (_, val) in k.enum_values().flatten() {
            let s = val.to_string();
            let s = s.trim().trim_matches('"');
            if s.is_empty() {
                continue;
            }
            let p = PathBuf::from(s);
            v.push(if p.is_absolute() { p } else { dir.join(p) });
        }
    }
    v
}

#[cfg(not(windows))]
fn font_dirs() -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = vec!["/usr/share/fonts".into(), "/usr/local/share/fonts".into()];
    if let Some(h) = std::env::var_os("HOME").map(PathBuf::from) {
        v.push(h.join(".local/share/fonts"));
        v.push(h.join(".fonts"));
    }
    if let Some(x) = std::env::var_os("XDG_DATA_HOME") {
        v.push(PathBuf::from(x).join("fonts"));
    }
    for d in std::env::var("XDG_DATA_DIRS").unwrap_or_default().split(':').filter(|d| !d.is_empty()) {
        // Inside the AppImage these point into the image too: its own fonts are not the user's.
        if std::env::var_os("APPDIR").map(|a| d.starts_with(&*a.to_string_lossy())).unwrap_or(false) {
            continue;
        }
        v.push(PathBuf::from(d).join("fonts"));
    }
    v
}

/// What fontconfig knows (it also sees folders set in the user's fonts.conf). Nothing when it is missing.
#[cfg(not(windows))]
fn listed_files() -> Vec<PathBuf> {
    let mut c = std::process::Command::new("fc-list");
    c.args(["--format", "%{file}\n"]).stdin(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    crate::plat::clean_env(&mut c);
    match c.output() {
        Ok(o) if o.status.success() => String::from_utf8_lossy(&o.stdout).lines().map(str::trim).filter(|l| !l.is_empty()).map(PathBuf::from).collect(),
        _ => vec![],
    }
}

fn read_faces(path: &Path) -> Vec<Face> {
    let Ok(mut f) = File::open(path) else { return vec![] };
    let mut head = [0u8; 12];
    if f.read_exact(&mut head).is_err() {
        return vec![];
    }
    if &head[0..4] == b"ttcf" {
        let n = be32(&head, 8).min(64);
        let mut offs = vec![0u8; n as usize * 4];
        if f.read_exact(&mut offs).is_err() {
            return vec![];
        }
        return (0..n).filter_map(|i| read_face(&mut f, be32(&offs, i as usize * 4) as u64, i)).collect();
    }
    read_face(&mut f, 0, 0).into_iter().collect()
}

fn read_face<R: Read + Seek>(f: &mut R, at: u64, index: u32) -> Option<Face> {
    let mut head = [0u8; 12];
    f.seek(SeekFrom::Start(at)).ok()?;
    f.read_exact(&mut head).ok()?;
    let tag = be32(&head, 0);
    if tag != 0x0001_0000 && &head[0..4] != b"OTTO" && &head[0..4] != b"true" {
        return None;
    }
    let n = be16(&head, 4).min(256) as usize;
    let mut dir = vec![0u8; n * 16];
    f.read_exact(&mut dir).ok()?;
    let table = |name: &[u8; 4]| (0..n).map(|i| &dir[i * 16..i * 16 + 16]).find(|r| &r[0..4] == name).map(|r| (be32(r, 8) as u64, be32(r, 12) as usize));
    let (no, nl) = table(b"name")?;
    let name = read_at(f, no, nl.min(1 << 20))?;
    let family = name_string(&name, 16).or_else(|| name_string(&name, 1))?;
    let (mut weight, mut italic) = (400u16, false);
    if let Some((oo, ol)) = table(b"OS/2") {
        if let Some(os2) = read_at(f, oo, ol.min(128)) {
            if os2.len() >= 64 {
                weight = be16(&os2, 4).clamp(1, 1000);
                italic = be16(&os2, 62) & 1 != 0;
            }
        }
    }
    if let Some(sub) = name_string(&name, 17).or_else(|| name_string(&name, 2)) {
        let s = sub.to_lowercase();
        italic |= s.contains("italic") || s.contains("oblique");
    }
    Some(Face { family, weight, italic, index })
}

fn read_at<R: Read + Seek>(f: &mut R, at: u64, len: usize) -> Option<Vec<u8>> {
    f.seek(SeekFrom::Start(at)).ok()?;
    let mut b = vec![0u8; len];
    f.read_exact(&mut b).ok()?;
    Some(b)
}

fn name_string(t: &[u8], id: u16) -> Option<String> {
    if t.len() < 6 {
        return None;
    }
    let count = be16(t, 2) as usize;
    let store = be16(t, 4) as usize;
    let mut best: Option<(u32, String)> = None;
    for i in 0..count {
        let r = 6 + i * 12;
        if r + 12 > t.len() {
            break;
        }
        let (plat, enc, lang, nid, len, off) = (be16(t, r), be16(t, r + 2), be16(t, r + 4), be16(t, r + 6), be16(t, r + 8) as usize, be16(t, r + 10) as usize);
        if nid != id {
            continue;
        }
        let Some(raw) = t.get(store + off..store + off + len) else { continue };
        let (rank, s) = match plat {
            3 if enc == 1 || enc == 10 || enc == 0 => (if lang == 0x409 { 0 } else { 1 }, utf16be(raw)),
            0 => (2, utf16be(raw)),
            1 if enc == 0 => (3, raw.iter().map(|&b| b as char).collect()),
            _ => continue,
        };
        let s = s.trim().to_string();
        if !s.is_empty() && best.as_ref().map(|(r, _)| rank < *r).unwrap_or(true) {
            best = Some((rank, s));
        }
    }
    best.map(|(_, s)| s)
}

fn utf16be(b: &[u8]) -> String {
    let u: Vec<u16> = b.chunks_exact(2).map(|c| u16::from_be_bytes([c[0], c[1]])).collect();
    String::from_utf16_lossy(&u)
}

fn face_from_collection(d: &[u8], index: u32) -> Option<Vec<u8>> {
    let n = be32(d, 8);
    if index >= n || d.len() < 12 + n as usize * 4 {
        return None;
    }
    let at = be32(d, 12 + index as usize * 4) as usize;
    let head = d.get(at..at + 12)?;
    let count = be16(head, 4) as usize;
    let dir = d.get(at + 12..at + 12 + count * 16)?;
    let mut out = Vec::with_capacity(d.len().min(32 << 20));
    out.extend_from_slice(head);
    out.resize(12 + count * 16, 0);
    for i in 0..count {
        let r = &dir[i * 16..i * 16 + 16];
        let (off, len) = (be32(r, 8) as usize, be32(r, 12) as usize);
        let data = d.get(off..off + len)?;
        let new_off = out.len() as u32;
        let e = 12 + i * 16;
        out[e..e + 8].copy_from_slice(&r[0..8]); // tag and checksum
        out[e + 8..e + 12].copy_from_slice(&new_off.to_be_bytes());
        out[e + 12..e + 16].copy_from_slice(&(len as u32).to_be_bytes());
        out.extend_from_slice(data);
        while out.len() % 4 != 0 {
            out.push(0);
        }
    }
    Some(out)
}

fn be16(b: &[u8], i: usize) -> u16 {
    b.get(i..i + 2).map(|s| u16::from_be_bytes([s[0], s[1]])).unwrap_or(0)
}
fn be32(b: &[u8], i: usize) -> u32 {
    b.get(i..i + 4).map(|s| u32::from_be_bytes([s[0], s[1], s[2], s[3]])).unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn font(family: &str, sub: &str, weight: u16, italic: bool) -> Vec<u8> {
        let enc = |s: &str| s.encode_utf16().flat_map(|u| u.to_be_bytes()).collect::<Vec<u8>>();
        let (f, s) = (enc(family), enc(sub));
        let mut name = vec![];
        name.extend_from_slice(&0u16.to_be_bytes());
        name.extend_from_slice(&2u16.to_be_bytes());
        name.extend_from_slice(&(6u16 + 24).to_be_bytes());
        for (id, off, len) in [(1u16, 0usize, f.len()), (2, f.len(), s.len())] {
            for x in [3u16, 1, 0x409, id, len as u16, off as u16] {
                name.extend_from_slice(&x.to_be_bytes());
            }
        }
        name.extend_from_slice(&f);
        name.extend_from_slice(&s);
        let mut os2 = vec![0u8; 78];
        os2[4..6].copy_from_slice(&weight.to_be_bytes());
        if italic {
            os2[63] = 1;
        }
        let mut out = vec![0, 1, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0];
        let base = 12 + 32;
        for (tag, off, len) in [(b"OS/2", base, os2.len()), (b"name", base + os2.len(), name.len())] {
            out.extend_from_slice(tag);
            out.extend_from_slice(&[0; 4]);
            out.extend_from_slice(&(off as u32).to_be_bytes());
            out.extend_from_slice(&(len as u32).to_be_bytes());
        }
        out.extend_from_slice(&os2);
        out.extend_from_slice(&name);
        out
    }

    #[test]
    #[ignore]
    fn lists_this_computers_fonts() {
        let v = list(true);
        for f in &v {
            println!("{} | {} #{} | {} {}", f.family, f.path, f.index, f.weight, if f.italic { "italic" } else { "" });
        }
        assert!(!v.is_empty());
        let first = &v[0];
        let b = bytes(&first.path, first.index).unwrap();
        assert!(read_face(&mut std::io::Cursor::new(&b), 0, 0).is_some());
    }

    #[test]
    fn reads_family_weight_and_italic() {
        let d = font("Test Sans", "Bold Italic", 700, true);
        let f = read_face(&mut std::io::Cursor::new(&d), 0, 0).unwrap();
        assert_eq!(f, Face { family: "Test Sans".into(), weight: 700, italic: true, index: 0 });
        assert!(read_face(&mut std::io::Cursor::new(b"not a font at all"), 0, 0).is_none());
    }

    #[test]
    fn picks_the_upright_face_nearest_bold() {
        let f = |fam: &str, w: u16, it: bool, p: &str| (PathBuf::from(p), Face { family: fam.into(), weight: w, italic: it, index: 0 });
        let v = pick_faces(vec![f("B", 400, false, "b-reg"), f("B", 700, true, "b-bi"), f("B", 800, false, "b-xb"), f("a", 400, false, "a"), f(".Hidden", 400, false, "h"), f("", 400, false, "e")].into_iter());
        assert_eq!(v.iter().map(|x| (x.family.as_str(), x.path.as_str())).collect::<Vec<_>>(), vec![("a", "a"), ("B", "b-xb")]);
    }

    #[test]
    fn takes_a_face_out_of_a_collection() {
        let (a, b) = (font("One", "Regular", 400, false), font("Two", "Bold", 700, false));
        let shift = |d: &[u8], by: usize| {
            let mut d = d.to_vec();
            for i in 0..2 {
                let e = 12 + i * 16 + 8;
                let o = be32(&d, e) as usize + by;
                d[e..e + 4].copy_from_slice(&(o as u32).to_be_bytes());
            }
            d
        };
        let hdr = 12 + 8;
        let mut c = b"ttcf".to_vec();
        c.extend_from_slice(&[0, 1, 0, 0, 0, 0, 0, 2]);
        c.extend_from_slice(&(hdr as u32).to_be_bytes());
        c.extend_from_slice(&((hdr + a.len()) as u32).to_be_bytes());
        c.extend(shift(&a, hdr));
        c.extend(shift(&b, hdr + a.len()));
        let one = face_from_collection(&c, 1).unwrap();
        let f = read_face(&mut std::io::Cursor::new(&one), 0, 0).unwrap();
        assert_eq!((f.family.as_str(), f.weight), ("Two", 700));
        assert!(face_from_collection(&c, 2).is_none());
    }
}
