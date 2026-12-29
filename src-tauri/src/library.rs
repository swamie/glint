use crate::util;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct ClipMeta {
    pub id: String,
    pub path: String,
    pub title: String,
    pub game: String,
    pub created: u64,
    pub duration: f64,
    pub size: u64,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub favorite: bool,
    pub kind: String,
    pub thumb: String,
    pub audio_tracks: u32,
    pub folder: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub joins: Vec<f64>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub join_names: Vec<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub draft: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub cloud_only: bool,
    /// An imported copy that Glint moved out of the clips folder.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub moved_out: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub made: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub in_desktop: Vec<String>,
    /// Other places the file can be in after a crash or a power cut: where it was being moved to, and where it was before.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub also: Vec<String>,
    /// The last place in `also` is one that the file was being moved to, and that move has not ended.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub moving: bool,
    /// The file is missing. The clip is not shown, and comes back when the file does.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub away: bool,
}

pub const MADE: [&str; 3] = ["trim", "edit", "blur"];

impl ClipMeta {
    pub fn made_tags(&self) -> Vec<String> {
        if !self.made.is_empty() {
            return self.made.clone();
        }
        if MADE.contains(&self.kind.as_str()) { vec![self.kind.clone()] } else { Vec::new() }
    }

    /// The file belongs to the program that recorded it: Glint lists it but does not rename or move it.
    pub fn is_theirs(&self, clips_dir: &Path) -> bool {
        self.kind == "import" && !self.moved_out && !crate::core::in_clips_dir(clips_dir, &self.path)
    }

    fn note_place(&mut self, place: String) {
        self.also.retain(|p| *p != place);
        self.also.push(place);
        let extra = self.also.len().saturating_sub(MAX_PLACES);
        self.also.drain(..extra);
    }

    pub fn moved_to(&mut self, to: &Path) {
        let old = std::mem::replace(&mut self.path, to.to_string_lossy().into_owned());
        if old != self.path {
            self.note_place(old);
        }
        self.moving = false;
    }

    /// When Glint listed the clip. `created` is the date of the original when it was imported.
    fn listed(&self) -> u64 {
        u64::from_str_radix(&self.id, 16).map_or(0, |id| id >> 8).max(self.created)
    }

    fn is_at(&self, place: &str) -> bool {
        fs::metadata(place).is_ok_and(|m| m.is_file() && m.len() > 0 && (self.size == 0 || m.len() == self.size))
    }

    /// Finds the file again when a crash or a power cut came in the middle of a move.
    /// `taken` are the files (`path_key`) that other clips have.
    fn locate(&mut self, taken: &std::collections::HashSet<String>, drives: &mut std::collections::HashMap<PathBuf, bool>) -> bool {
        // On a drive that is not connected the original can still be there.
        if self.cloud_only || self.also.is_empty() || self.is_at(&self.path) || drive_offline(&self.path, drives) {
            return false;
        }
        let Some(place) = self.also.iter().rev().find(|p| self.is_at(p) && !taken.contains(&util::path_key(Path::new(p)))).cloned() else { return false };
        util::log(&format!("library: clip {} found where a move left it: {place}", self.id));
        self.moved_to(Path::new(&place));
        true
    }
}

const MAX_PLACES: usize = 8;
/// A save that failed, or that waits for a batch, is made after this long.
const SAVE_AGAIN_SECS: u64 = 30;
/// Clocks of network drives differ, and a clock can be set back or to another time zone.
const SEARCH_MARGIN_MS: u64 = 86_400_000;

pub const NOT_SAVED: &str = "The clip list could not be saved. Is the disk full?";
pub const UNREAD: &str = "Another program has Glint's clip list open. Try again in a moment";
pub const STILL_MOVING: &str = "Glint is still moving clips. Try again when that has finished";

static MOVING: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Held while clip files are moved, renamed or deleted, so two moves never plan the same file or
/// place, and an update does not restart Glint in the middle.
pub struct Moving(#[allow(dead_code)] std::sync::MutexGuard<'static, ()>, #[allow(dead_code)] crate::update::Working);

/// Waits a moment for the move that is running. A long one is an error, not a window that hangs.
pub fn moving() -> Result<Moving, String> {
    let until = std::time::Instant::now() + std::time::Duration::from_secs(2);
    loop {
        match MOVING.try_lock() {
            Ok(g) => return Ok(Moving(g, crate::update::working())),
            Err(std::sync::TryLockError::Poisoned(p)) => return Ok(Moving(p.into_inner(), crate::update::working())),
            Err(_) if std::time::Instant::now() >= until => return Err(STILL_MOVING.into()),
            Err(_) => std::thread::sleep(std::time::Duration::from_millis(20)),
        }
    }
}

pub fn made_from(src: &ClipMeta, add: &[&str]) -> Vec<String> {
    let have = src.made_tags();
    MADE.iter().filter(|m| have.iter().any(|h| h == *m) || add.contains(m)).map(|m| m.to_string()).collect()
}

#[derive(Default)]
pub struct Library {
    pub clips: Vec<ClipMeta>,
    away: Vec<ClipMeta>,
    hold: u32,
    dirty: bool,
    tried: Option<std::time::Instant>,
    /// Where the search has to begin (`library.searched`), to be saved before library.json: its own
    /// date tells that only until it is saved again.
    owed: Option<u64>,
    /// The search of the clips folder that this start still owes: files written from .0 to .1 (unix ms).
    pub search: Option<(u64, u64)>,
    /// Another program held library.json at the start. Until it could be read (`take_over`), these are
    /// only the clips made since, and nothing is saved over it.
    pub unread: bool,
    /// There is a `library.since.json` whose clips are not in library.json yet.
    since: bool,
    /// Another program held `library.since.json` at the start, so its clips are not in here yet.
    since_held: bool,
    /// The clips folder is a new one that has the place of the one with the clips (`Library::replaced`).
    replaced: bool,
    seen: Seen,
}

/// Date and size of the files that the list was read from.
type Seen = [Option<(std::time::SystemTime, u64)>; 3];

pub struct Batch<'a>(&'a std::sync::Mutex<Library>);

pub fn batch(lib: &std::sync::Mutex<Library>) -> Batch<'_> {
    lib.lock().unwrap_or_else(|e| e.into_inner()).hold += 1;
    Batch(lib)
}

impl Drop for Batch<'_> {
    fn drop(&mut self) {
        let mut l = self.0.lock().unwrap_or_else(|e| e.into_inner());
        l.hold = l.hold.saturating_sub(1);
        if l.hold == 0 && l.dirty {
            l.save();
        }
    }
}

pub fn mount_root(path: &str) -> Option<PathBuf> {
    #[cfg(windows)]
    {
        let p = path.strip_prefix(r"\\?\UNC\").map(|r| format!(r"\\{r}")).unwrap_or_else(|| path.strip_prefix(r"\\?\").unwrap_or(path).to_string()).replace('/', "\\");
        let b = p.as_bytes();
        if b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && b[2] == b'\\' {
            return Some(PathBuf::from(&p[..3]));
        }
        let rest = p.strip_prefix(r"\\")?;
        let mut it = rest.split('\\').filter(|x| !x.is_empty());
        let (server, share) = (it.next()?, it.next()?);
        Some(PathBuf::from(format!(r"\\{server}\{share}")))
    }
    #[cfg(not(windows))]
    {
        let parts: Vec<&str> = path.split('/').filter(|x| !x.is_empty()).collect();
        let n = match parts.as_slice() {
            ["run", "media", _, _, ..] => 4,
            ["media", _, _, ..] => 3,
            ["mnt", _, ..] => 2,
            _ => return None,
        };
        Some(PathBuf::from(format!("/{}", parts[..n].join("/"))))
    }
}

pub fn drive_offline(path: &str, seen: &mut std::collections::HashMap<PathBuf, bool>) -> bool {
    let Some(root) = mount_root(path) else { return false };
    if let Some(off) = seen.get(&root) {
        return *off;
    }
    // Not there at all, or (Linux) the empty folder a mount leaves behind.
    let off = match fs::read_dir(&root) {
        Err(_) => true,
        Ok(mut rd) => cfg!(not(windows)) && rd.next().is_none(),
    };
    if off {
        util::log(&format!("library: {} is not there right now; its clips are kept as they are", root.display()));
    }
    seen.insert(root, off);
    off
}

/// The clip's file was deleted. A folder that is missing as a whole was more likely moved, or is
/// not connected yet, so its clips stay, unless it was a folder inside the clips folder.
pub fn deleted(c: &ClipMeta, clips_dir: &Path, drives: &mut std::collections::HashMap<PathBuf, bool>) -> bool {
    let path = Path::new(&c.path);
    let gone = match fs::metadata(path) {
        Ok(m) => !m.is_file(),
        Err(e) => e.kind() == std::io::ErrorKind::NotFound,
    };
    let folder_there = || path.parent().map_or(true, Path::is_dir) || (crate::core::in_clips_dir(clips_dir, &c.path) && clips_dir.is_dir());
    // A power cut can take a move back, so the file can be in the clips folder that is not there now.
    let looked = || clips_dir.is_dir() || !c.also.iter().any(|p| crate::core::in_clips_dir(clips_dir, p));
    !c.cloud_only && gone && !drive_offline(&c.path, drives) && folder_there() && looked() && !(c.moving && c.also.iter().any(|p| drive_offline(p, drives)))
}

fn unix_time(at: std::io::Result<std::time::SystemTime>) -> Option<u64> {
    at.ok()?.duration_since(std::time::UNIX_EPOCH).ok().map(|d| d.as_millis() as u64)
}

pub fn modified_ms(m: &fs::Metadata) -> Option<u64> {
    unix_time(m.modified())
}

/// When the file came to be in its folder: a copy keeps the modified time of its original.
pub fn arrived_ms(m: &fs::Metadata) -> Option<u64> {
    modified_ms(m).max(unix_time(m.created()))
}

/// Below this many bytes, two different files can well have the same size.
const RELINK_BY_SIZE: u64 = 64 * 1024;
/// `relink` runs while the window waits, so it does not walk through a whole drive.
const RELINK_DEPTH: usize = 4;
const RELINK_DIRS: usize = 2000;

/// Finds the files of clips that were moved, or whose folder was renamed, outside Glint, so a clip
/// keeps its name, game and favourite. A file is taken when one unlisted file in the clips folder
/// has the clip's file name and size, or else (it was renamed) when its size fits no other.
pub fn relink(clips: &mut [ClipMeta], clips_dir: &Path) -> usize {
    let mut drives = std::collections::HashMap::new();
    let mut lost: Vec<usize> = (0..clips.len())
        .filter(|&i| {
            let c = &clips[i];
            let there = if c.away { c.is_at(&c.path) } else { Path::new(&c.path).is_file() };
            !c.draft && !c.cloud_only && c.size > 0 && !there && !drive_offline(&c.path, &mut drives)
        })
        .collect();
    if lost.is_empty() || clips_dir.as_os_str().is_empty() {
        return 0;
    }
    let listed: std::collections::HashSet<String> = clips.iter().map(|c| util::path_key(Path::new(&c.path))).collect();
    let mut free: std::collections::HashMap<u64, Vec<PathBuf>> = std::collections::HashMap::new();
    let mut dirs = vec![(clips_dir.to_path_buf(), 0)];
    let mut at = 0;
    while at < dirs.len() {
        let (dir, depth) = dirs[at].clone();
        for e in fs::read_dir(&dir).into_iter().flatten().flatten() {
            let Ok(md) = e.metadata() else { continue };
            if md.is_dir() {
                if depth < RELINK_DEPTH && dirs.len() < RELINK_DIRS && !e.file_name().to_string_lossy().starts_with('.') {
                    dirs.push((e.path(), depth + 1));
                }
            } else if md.is_file() && !listed.contains(&util::path_key(&e.path())) {
                free.entry(md.len()).or_default().push(e.path());
            }
        }
        at += 1;
    }
    let mut found = 0;
    for by_name in [true, false] {
        let mut left = Vec::new();
        let mut sizes: std::collections::HashMap<u64, usize> = std::collections::HashMap::new();
        lost.iter().for_each(|&k| *sizes.entry(clips[k].size).or_default() += 1);
        for &i in &lost {
            let size = clips[i].size;
            let old = PathBuf::from(&clips[i].path);
            let twins = sizes.get(&size).copied().unwrap_or_default();
            let same = free.entry(size).or_default();
            let away = clips[i].away;
            let fits = |p: &PathBuf| {
                if by_name {
                    p.file_name().map(|n| n.to_ascii_lowercase()) == old.file_name().map(|n| n.to_ascii_lowercase())
                } else {
                    !away && size >= RELINK_BY_SIZE && twins == 1 && p.extension().map(|n| n.to_ascii_lowercase()) == old.extension().map(|n| n.to_ascii_lowercase())
                }
            };
            let hits: Vec<usize> = (0..same.len()).filter(|&k| fits(&same[k])).collect();
            if hits.len() != 1 {
                left.push(i);
                continue;
            }
            let path = same.swap_remove(hits[0]);
            let c = &mut clips[i];
            if !by_name {
                c.title = path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| c.title.clone());
            }
            c.folder = crate::core::folder_of(clips_dir, &path.to_string_lossy());
            c.moved_to(&path);
            util::log(&format!("library: clip {} found again: {} -> {}", c.id, old.display(), c.path));
            found += 1;
        }
        lost = left;
    }
    found
}

impl Library {
    fn file() -> PathBuf {
        util::data_dir().join("library.json")
    }

    fn searched_file() -> PathBuf {
        util::data_dir().join("library.searched")
    }

    /// The clips made while library.json could not be read, should Glint end before it can.
    fn since_file() -> PathBuf {
        util::data_dir().join("library.since.json")
    }

    pub fn start(clips_dir: &Path) -> Self {
        let seen = Self::on_disk();
        let lib = match util::read_kept(&Self::since_file()) {
            Ok(since) => Self::read(clips_dir, since.unwrap_or_default()),
            // The search would list its clips again, without their names.
            Err(util::Held) => Library { unread: true, since_held: true, dirty: true, search: Some((0, util::unix_ms())), ..Default::default() },
        };
        Library { seen, ..lib }
    }

    fn on_disk() -> Seen {
        let file = Self::file();
        [util::beside(&file, ".bak"), file, Self::since_file()].map(|p| fs::metadata(p).ok().and_then(|m| Some((m.modified().ok()?, m.len()))))
    }

    /// Reads the list again when a Glint that was still closing at `start` has saved since.
    pub fn start_again(&mut self, clips_dir: &Path) {
        if self.seen != Self::on_disk() {
            util::log("library: read again, the last Glint has saved it since");
            *self = Self::start(clips_dir);
            self.retag_games();
        }
    }

    pub fn load(clips_dir: &Path) -> Self {
        Self::read(clips_dir, Vec::new())
    }

    fn read(clips_dir: &Path, since: Vec<ClipMeta>) -> Self {
        let file = Self::file();
        let now = util::unix_ms();
        let (read, unread) = match util::read_pair::<Vec<ClipMeta>>(&file) {
            Ok(read) => (read, false),
            Err(util::Held) => (None, true),
        };
        let mark: Option<u64> = match fs::read_to_string(Self::searched_file()) {
            Ok(t) => Some(t.trim().parse().unwrap_or(0)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(_) => Some(0),
        };
        let had_list = mark.is_some() || file.exists() || util::beside(&file, ".bak").exists();
        let from = match &read {
            // A clock that was ahead at the last start leaves a mark in the future.
            Some((_, from, _)) => [mark, fs::metadata(from).ok().and_then(|m| modified_ms(&m))].into_iter().flatten().fold(now, u64::min),
            None if had_list => 0,
            None => now,
        };
        let paired = read.as_ref().map_or(!had_list, |(_, _, paired)| *paired);
        let owed = (had_list && mark.map_or(true, |at| from < at)).then_some(from);
        let mut lib = Library { clips: read.map(|(clips, _, _)| clips).unwrap_or_default(), search: Some((from.saturating_sub(SEARCH_MARGIN_MS), now)), owed, unread, since: !since.is_empty(), ..Default::default() };
        lib.take_in(since);
        // Not saved here: a second Glint also comes this far before it finds the first one, whose list can be newer.
        lib.dirty = lib.refresh(clips_dir) || !paired || lib.since;
        lib
    }

    pub fn held() -> bool {
        util::pair_held(&Self::file()) || util::pair_held(&Self::since_file())
    }

    /// Reads the list that could not be read at the start, and adds the clips that were made since.
    pub fn take_over(&mut self, clips_dir: &Path) -> bool {
        if !self.read_since() {
            return false;
        }
        let mut list = Self::read(clips_dir, self.clips.iter().chain(&self.away).cloned().collect());
        if list.unread {
            return false;
        }
        list.hold = self.hold + 1;
        list.retag_games();
        list.hold = self.hold;
        list.since = self.since;
        // Whoever writes a file while Glint runs also lists it.
        if let (Some((_, to)), Some((_, started))) = (&mut list.search, self.search) {
            *to = started;
        }
        *self = list;
        self.save();
        true
    }

    fn read_since(&mut self) -> bool {
        if !self.since_held {
            return true;
        }
        if util::pair_held(&Self::since_file()) {
            return false;
        }
        let Ok(clips) = util::read_kept(&Self::since_file()) else { return false };
        self.since_held = false;
        self.since = true;
        self.take_in(clips.unwrap_or_default());
        true
    }

    fn take_in(&mut self, clips: Vec<ClipMeta>) {
        self.hold += 1;
        for c in clips {
            // An older clip whose file is gone can have the same path.
            let listed = self.clips.iter().any(|have| have.size > 0 && have.path.eq_ignore_ascii_case(&c.path) && have.is_at(&have.path));
            if !listed && !self.clips.iter().chain(&self.away).any(|have| have.id == c.id) {
                self.add(c);
            }
        }
        self.hold -= 1;
    }

    /// Finds the files of clips that were moved, sets the clips aside whose file is missing and
    /// takes back the ones whose file returned. True when that changed the list.
    pub fn refresh(&mut self, clips_dir: &Path) -> bool {
        self.clips.append(&mut self.away);
        let mut changed = false;
        let mut drives = std::collections::HashMap::new();
        let key = |c: &ClipMeta| util::path_key(Path::new(&c.path));
        let taken: std::collections::HashSet<String> = self.clips.iter().filter(|c| c.is_at(&c.path)).map(key).collect();
        // Files that are the ones of a clip for sure: another clip with that path has lost its own.
        let mut sure: std::collections::HashSet<String> = self.clips.iter().filter(|c| c.size > 0 && !c.cloud_only && c.is_at(&c.path)).map(key).collect();
        for c in &mut self.clips {
            let ours = !c.is_theirs(clips_dir);
            if c.locate(&taken, &mut drives) {
                c.moved_out = ours && c.kind == "import" && !crate::core::in_clips_dir(clips_dir, &c.path);
                changed = true;
                if c.size > 0 {
                    sure.insert(key(c));
                }
            } else if c.moving && c.is_at(&c.path) {
                c.moving = false;
                changed = true;
            }
        }
        let mut stale = std::collections::HashSet::new();
        for c in &mut self.clips {
            if let Some(size) = fs::metadata(&c.path).ok().filter(|m| m.is_file() && m.len() > 0 && !c.away && !c.cloud_only && m.len() != c.size).map(|m| m.len()) {
                if c.size > 0 && sure.contains(&key(c)) {
                    stale.insert(c.id.clone());
                } else {
                    // Another program changed the file: with its old size it would not be known again.
                    c.size = size;
                    changed = true;
                }
            }
            if c.cloud_only && c.size > 0 && c.is_at(&c.path) {
                c.cloud_only = false;
                changed = true;
            }
        }
        changed |= relink(&mut self.clips, clips_dir) > 0;
        let unseen = Self::replaced(&self.clips, clips_dir);
        self.replaced = !unseen.is_empty();
        for mut c in std::mem::take(&mut self.clips) {
            let missing = if c.away { !c.is_at(&c.path) || self.lists(&c.path) } else { stale.contains(&c.id) || (!unseen.contains(&c.id) && deleted(&c, clips_dir, &mut drives)) };
            if missing != c.away {
                util::log(&format!("library: clip {} (\"{}\") {}: {}", c.id, c.title, if missing { "set aside, its file is missing" } else { "is back, its file returned" }, c.path));
                c.away = missing;
                changed = true;
            }
            if !missing {
                self.clips.push(c);
            } else if !c.draft {
                self.away.push(c);
            }
        }
        changed
    }

    /// The clips that were in the clips folder before the one that is there now was made, when it has
    /// none of them. That is not the folder they were in: Glint makes a new one when it is away, or
    /// another drive has its letter.
    fn replaced(clips: &[ClipMeta], clips_dir: &Path) -> std::collections::HashSet<String> {
        let Some(made) = fs::metadata(clips_dir).ok().and_then(|m| unix_time(m.created())) else { return Default::default() };
        let here = |p: &String| crate::core::in_clips_dir(clips_dir, p);
        let older = || clips.iter().filter(|c| !c.away && !c.cloud_only && c.listed() < made);
        if older().any(|c| here(&c.path) && c.is_at(&c.path)) {
            return Default::default();
        }
        older().filter(|c| (here(&c.path) || c.also.iter().any(here)) && !c.is_at(&c.path)).map(|c| c.id.clone()).collect()
    }

    /// Lists the clips again that were set aside and whose file is back, when `wanted` asks for the path.
    pub fn take_back(&mut self, wanted: impl Fn(&str) -> bool) {
        let mut drives = std::collections::HashMap::new();
        let (back, away): (Vec<ClipMeta>, Vec<ClipMeta>) = std::mem::take(&mut self.away).into_iter().partition(|c| wanted(&c.path) && !drive_offline(&c.path, &mut drives) && c.is_at(&c.path) && !self.lists(&c.path));
        self.away = away;
        if !back.is_empty() {
            self.clips.extend(back.into_iter().map(|c| ClipMeta { away: false, ..c }));
            self.save();
        }
    }

    pub fn lists(&self, path: &str) -> bool {
        self.clips.iter().any(|c| c.path.eq_ignore_ascii_case(path))
    }

    /// The file at this path is a clip's own: it was moved there, and the entry does not say so yet.
    pub fn being_moved(&self, path: &str) -> bool {
        self.clips.iter().chain(&self.away).any(|c| c.also.iter().any(|p| p.eq_ignore_ascii_case(path)) && c.is_at(path))
    }

    /// What a crash left of a file that Glint was writing (`util::part_beside`), while the whole clip is still there.
    pub fn left_over(&self, part: &Path) -> bool {
        let Some(whole) = util::part_of(part).map(|p| p.to_string_lossy().into_owned()) else { return false };
        self.clips.iter().any(|c| (c.path.eq_ignore_ascii_case(&whole) || c.also.iter().any(|p| p.eq_ignore_ascii_case(&whole))) && c.is_at(&c.path))
    }

    /// Another clip has the same file, so the file has to stay when this clip goes.
    pub fn shares_file(&self, id: &str) -> bool {
        let Some(path) = self.clips.iter().find(|c| c.id == id).map(|c| Path::new(&c.path)) else { return false };
        let name = file_name(path);
        self.clips.iter().map(|c| (c, Path::new(&c.path))).any(|(c, p)| c.id != id && !c.cloud_only && file_name(p).eq_ignore_ascii_case(&name) && util::same_file(p, path))
    }

    /// Sets the clips aside whose file is gone and whose path this clip now has.
    pub fn claim(&mut self, id: &str) {
        let Some((path, size)) = self.clips.iter().find(|c| c.id == id && !c.cloud_only && c.size > 0).map(|c| (c.path.clone(), c.size)) else { return };
        // A file that was just moved away from there is not lost: its entry is about to say so.
        let stale = |c: &ClipMeta| c.id != id && !c.cloud_only && c.size > 0 && c.size != size && c.path.eq_ignore_ascii_case(&path) && !c.also.iter().any(|p| c.is_at(p));
        while let Some(i) = self.clips.iter().position(stale) {
            let c = self.clips.remove(i);
            self.away.push(ClipMeta { away: true, ..c });
            self.save();
        }
    }

    /// Every clip, also the ones that were set aside.
    pub fn all_mut(&mut self) -> impl Iterator<Item = &mut ClipMeta> {
        self.clips.iter_mut().chain(&mut self.away)
    }

    pub fn save(&mut self) {
        self.dirty = true;
        if self.hold == 0 {
            self.save_now();
        }
    }

    /// Writes the list to library.json and to its backup. False when either failed: the list is
    /// then still due (`save_due`).
    pub fn save_now(&mut self) -> bool {
        self.dirty = true;
        self.tried = Some(std::time::Instant::now());
        if self.unread {
            if self.read_since() {
                let all: Vec<&ClipMeta> = self.clips.iter().chain(&self.away).collect();
                if let Ok(text) = serde_json::to_string(&all) {
                    self.since = util::write_atomic(&Self::since_file(), text).is_ok() || self.since;
                }
            }
            return false;
        }
        if let Some(at) = self.owed {
            if util::write_atomic(&Self::searched_file(), at.to_string()).is_err() {
                return false;
            }
            self.owed = None;
        }
        let all: Vec<&ClipMeta> = self.clips.iter().chain(&self.away).collect();
        if let Ok(text) = serde_json::to_string(&all) {
            self.dirty = !util::write_pair(&Self::file(), &text);
        }
        if self.since && !self.dirty {
            self.since = fs::remove_file(Self::since_file()).is_err();
        }
        !self.dirty
    }

    /// Makes a save that failed, or that a batch still holds back: a long one can end with Glint.
    pub fn save_due(&mut self, closing: bool) {
        if self.dirty && (closing || self.tried.map_or(true, |at| at.elapsed().as_secs() >= SAVE_AGAIN_SECS)) {
            self.save_now();
        }
    }

    /// The clips folder was searched for everything written before `at`, and what was found is saved.
    pub fn note_searched(&mut self, at: u64, clips_dir: &Path) {
        // Without a clip in it, this can be another folder than the one that lost clips are in.
        let ours = !self.replaced && self.clips.iter().any(|c| crate::core::in_clips_dir(clips_dir, &c.path) && c.is_at(&c.path));
        if ours && !self.dirty && util::write_atomic(&Self::searched_file(), at.to_string()).is_ok() {
            self.owed = None;
        }
    }

    /// To be called before files are moved or renamed: library.json then names every place each file
    /// can end up in. When that cannot be saved, nothing may be moved.
    pub fn note_moves(&mut self, moves: &[(&str, Vec<&Path>)]) -> Result<(), String> {
        crate::longrec::let_go(&moves.iter().map(|(id, _)| *id).collect::<Vec<_>>());
        for (id, places) in moves {
            if let Some(c) = self.clips.iter_mut().find(|c| c.id == *id) {
                // Another program can have changed the file: with its old size it would not be known again.
                if let Some(m) = fs::metadata(&c.path).ok().filter(|m| m.is_file() && m.len() > 0 && !c.cloud_only) {
                    c.size = m.len();
                }
                places.iter().for_each(|p| c.note_place(p.to_string_lossy().into_owned()));
                c.moving = true;
            }
        }
        if self.save_now() {
            Ok(())
        } else {
            Err(NOT_SAVED.into())
        }
    }

    pub fn add(&mut self, mut meta: ClipMeta) {
        self.clips.retain(|c| c.id != meta.id);
        // The search of the clips folder can have listed the same file a moment before.
        let twin = |c: &ClipMeta| !c.draft && !meta.draft && !c.cloud_only && meta.size > 0 && c.size == meta.size && c.path.eq_ignore_ascii_case(&meta.path);
        let mut starred = false;
        while let Some(i) = self.clips.iter().position(twin) {
            let c = self.clips.remove(i);
            starred |= c.favorite;
            if c.thumb != meta.thumb {
                remove_thumb(&c.thumb);
            }
        }
        meta.favorite |= starred;
        let id = meta.id.clone();
        self.clips.push(meta);
        self.save();
        self.claim(&id);
    }

    pub fn get(&self, id: &str) -> Option<ClipMeta> {
        self.clips.iter().find(|c| c.id == id).cloned()
    }

    pub fn visible(&self) -> Vec<ClipMeta> {
        self.clips.iter().filter(|c| !c.draft).cloned().collect()
    }

    pub fn get_saved(&self, id: &str) -> Result<ClipMeta, String> {
        match self.get(id) {
            Some(c) if c.draft => Err(DRAFT_ERR.into()),
            Some(c) => Ok(c),
            None => Err("Clip not found".into()),
        }
    }

    pub fn all_ids(&self) -> std::collections::HashSet<String> {
        self.clips.iter().chain(&self.away).map(|c| c.id.clone()).collect()
    }

    pub fn remove(&mut self, id: &str) -> Option<ClipMeta> {
        let list = if self.clips.iter().any(|c| c.id == id) { &mut self.clips } else { &mut self.away };
        let pos = list.iter().position(|c| c.id == id)?;
        let meta = list.remove(pos);
        self.save();
        Some(meta)
    }

    pub fn retag_games(&mut self) -> usize {
        let mut n = 0;
        for c in &mut self.clips {
            let to = crate::games::canonical(&c.game);
            if to != c.game {
                c.game = to;
                n += 1;
            }
        }
        self.dirty |= n > 0;
        n
    }

    pub fn update(&mut self, id: &str, f: impl FnOnce(&mut ClipMeta)) -> Option<ClipMeta> {
        let c = self.clips.iter_mut().find(|c| c.id == id)?;
        f(c);
        let out = c.clone();
        self.save();
        Some(out)
    }
}

pub fn thumbs_dir() -> PathBuf {
    let d = util::data_dir().join("thumbs");
    let _ = fs::create_dir_all(&d);
    d
}

pub fn ffprobe_for(ffmpeg: &Path) -> Option<PathBuf> {
    let sibling = ffmpeg.with_file_name(format!("ffprobe{}", std::env::consts::EXE_SUFFIX));
    if sibling.is_file() {
        return Some(sibling);
    }
    util::find_exe("", "ffprobe")
}

#[derive(Default, Debug, Clone, Serialize)]
pub struct Probe {
    pub duration: f64,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    /// The rate where the picture moves: `fps` is an average, low in a clip that records nothing while the screen is still.
    pub full_fps: u32,
    pub frames: u64,
    pub video_streams: u32,
    pub audio_streams: u32,
    pub vcodec: String,
}

pub const VIDEO_EXTS: &[&str] = &["mp4", "m4v", "mkv", "mov", "webm", "avi", "flv", "ts", "m2ts", "mts", "wmv", "3gp"];

pub fn is_gif_path(path: &Path) -> bool {
    path.extension().is_some_and(|e| e.eq_ignore_ascii_case("gif"))
}

pub fn is_gif(meta: &ClipMeta) -> bool {
    meta.kind == "gif" || is_gif_path(Path::new(&meta.path))
}

pub const NOT_FOR_GIF: &str = "That is a GIF, not a video clip. Only clips can be rendered, compressed, upscaled, edited or shared as a link.";

pub const NOT_FOR_SHOT: &str = "That is a screenshot, not a video clip. Only clips can be rendered, compressed, upscaled, edited or shared as a link.";

pub fn is_shot(meta: &ClipMeta) -> bool {
    meta.kind == crate::screenshot::KIND || crate::screenshot::is_shot_path(Path::new(&meta.path))
}

pub fn refuse_gif(meta: &ClipMeta) -> Result<(), String> {
    if is_gif(meta) {
        Err(NOT_FOR_GIF.into())
    } else if is_shot(meta) {
        Err(NOT_FOR_SHOT.into())
    } else {
        Ok(())
    }
}

pub fn is_video_path(path: &Path) -> bool {
    path.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).is_some_and(|e| VIDEO_EXTS.contains(&e.as_str()))
}

pub fn probe(ffmpeg: &Path, file: &Path, count_frames: bool) -> Option<Probe> {
    type Key = (PathBuf, bool, u64, Option<std::time::SystemTime>);
    static SEEN: std::sync::Mutex<Vec<(Key, Probe, std::time::Instant)>> = std::sync::Mutex::new(Vec::new());
    let key: Option<Key> = fs::metadata(file).ok().map(|m| (file.to_path_buf(), count_frames, m.len(), m.modified().ok()));
    if let Some(key) = &key {
        let mut seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
        seen.retain(|(_, _, at)| at.elapsed() < std::time::Duration::from_secs(30));
        if let Some((_, p, _)) = seen.iter().find(|(k, _, _)| k == key) {
            return Some(p.clone());
        }
    }
    let p = probe_now(ffmpeg, file, count_frames)?;
    if let Some(key) = key.filter(|k| fs::metadata(file).ok().is_some_and(|m| m.len() == k.2 && m.modified().ok() == k.3) && p.duration > 0.0) {
        let mut seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
        if seen.len() >= 64 {
            seen.remove(0);
        }
        seen.push((key, p.clone(), std::time::Instant::now()));
    }
    Some(p)
}

fn probe_now(ffmpeg: &Path, file: &Path, count_frames: bool) -> Option<Probe> {
    let ffprobe = ffprobe_for(ffmpeg)?;
    let mut cmd = util::hidden_cmd(&ffprobe);
    cmd.args(["-v", "error"]);
    if count_frames {
        cmd.arg("-count_packets");
    }
    cmd.args(["-show_entries", "stream=codec_type,codec_name,width,height,avg_frame_rate,r_frame_rate,duration,nb_read_packets:stream_disposition=attached_pic:stream_tags=rotate:stream_side_data=rotation:format=duration", "-of", "json"]);
    cmd.arg(long_path(file));
    let out = run_limited(&mut cmd, PROBE_TIMEOUT);
    if out.start_error.is_some() {
        return None;
    }
    if out.timed_out {
        util::log(&format!("probe: {} did not answer within {} s", file_name(file), PROBE_TIMEOUT.as_secs()));
        return None;
    }
    let j: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap_or_default();
    let mut p = parse_probe(&j);
    if p.video_streams > 0 && file.extension().is_some_and(|e| e.eq_ignore_ascii_case("mkv")) {
        if p.duration <= 0.0 {
            p.duration = last_picture(&ffprobe, file);
        }
        // An MKV may name no rate. ffprobe then guesses two from times in whole milliseconds, 288 and 167 for 144.
        let named = |st: &serde_json::Value| st["avg_frame_rate"] == st["r_frame_rate"] && rate(&st["avg_frame_rate"]).is_some();
        if !j["streams"].as_array().is_some_and(|l| l.iter().any(named)) {
            p.fps = moving_fps(ffmpeg, file, p.duration).unwrap_or(p.fps);
            p.full_fps = p.full_fps.max(p.fps);
        }
    }
    Some(p)
}

/// ffmpeg writes an MKV's length when it ends, so one that a crash or a power cut ended has none.
fn last_picture(ffprobe: &Path, file: &Path) -> f64 {
    let mut cmd = util::hidden_cmd(ffprobe);
    cmd.args(["-v", "error", "-select_streams", "V:0", "-show_entries", "packet=pts_time", "-of", "csv=p=0"]).arg(long_path(file));
    let out = run_limited(&mut cmd, PROBE_TIMEOUT);
    String::from_utf8_lossy(&out.stdout).lines().filter_map(|l| l.trim().trim_end_matches(',').parse::<f64>().ok()).fold(0.0, f64::max)
}

/// The rate a clip's pictures really come at, counted in its busiest second. ffprobe's `r_frame_rate` is the screen's
/// refresh rate for a 60 fps recording of a 240 Hz screen.
pub fn moving_fps(ffmpeg: &Path, file: &Path, duration: f64) -> Option<u32> {
    let mut cmd = util::hidden_cmd(&ffprobe_for(ffmpeg)?);
    let parts = [0.0, 0.45, 0.85].map(|at| format!("{:.2}%+6", duration * at)).join(",");
    cmd.args(["-v", "error", "-select_streams", "V:0", "-read_intervals", &parts, "-show_entries", "packet=pts_time", "-of", "csv=p=0"]).arg(long_path(file));
    let out = run_limited(&mut cmd, PROBE_TIMEOUT);
    busiest_rate(String::from_utf8_lossy(&out.stdout).lines().filter_map(|l| l.trim().trim_end_matches(',').parse().ok()).collect())
}

pub(crate) fn busiest_rate(mut times: Vec<f64>) -> Option<u32> {
    times.sort_by(f64::total_cmp);
    times.dedup_by(|a, b| (*a - *b).abs() < 1e-4);
    let (mut first, mut most) = (0, 0.0f64);
    for last in 0..times.len() {
        while times[last] - times[first] >= 1.0 {
            most = most.max((last - first) as f64 / (times[last] - times[first]));
            first += 1;
        }
    }
    let usual = [24, 25, 30, 48, 50, 60, 72, 75, 90, 100, 120, 144, 165, 180, 200, 240];
    usual.into_iter().find(|r| most > 0.0 && *r as f64 >= most * 0.985)
}

#[cfg(test)]
mod busiest_rate_tests {
    use super::busiest_rate;

    #[test]
    fn a_60_fps_recording_of_a_fast_screen_is_60() {
        for hz in [120.0, 144.0, 165.0, 240.0, 280.0] {
            let mut next = 0.0;
            let taken: Vec<f64> = (0..(hz * 4.0) as u32).map(|n| n as f64 / hz).filter(|t| { let take = *t + 1e-9 >= next; if take { next += 1.0 / 60.0 } take }).collect();
            assert_eq!(busiest_rate(taken), Some(60), "{hz} Hz");
        }
    }

    #[test]
    fn still_stretches_do_not_lower_it() {
        let mut t: Vec<f64> = (0..240).map(|n| n as f64 / 60.0).collect();
        t.extend([5.0, 9.0, 14.0]);
        t.extend((0..240).map(|n| n as f64 / 60.0));
        assert_eq!(busiest_rate(t), Some(60));
        assert_eq!(busiest_rate((0..1000).map(|n| n as f64 / 240.0).collect()), Some(240));
        for fps in [24, 25, 30, 48, 50, 60, 120, 144] {
            assert_eq!(busiest_rate((0..fps * 3).map(|n| n as f64 / fps as f64).collect()), Some(fps));
        }
        assert_eq!(busiest_rate((0..90).map(|n| n as f64 * 1001.0 / 30000.0).collect()), Some(30));
        assert_eq!(busiest_rate(vec![0.0, 0.1]), None);
        assert_eq!(busiest_rate(Vec::new()), None);
    }
}

fn json_num(v: &serde_json::Value) -> Option<f64> {
    v.as_f64().or_else(|| v.as_str().and_then(|s| s.trim().parse::<f64>().ok())).filter(|x| x.is_finite())
}

fn rate(v: &serde_json::Value) -> Option<f64> {
    let (n, d) = v.as_str()?.split_once('/')?;
    let (n, d) = (n.trim().parse::<f64>().ok()?, d.trim().parse::<f64>().ok()?);
    // 1..480: a rate past that is a container's time base (some MKV, TS files), not frames a second.
    (d > 0.0).then(|| n / d).filter(|r| *r >= 0.5 && *r <= 480.0)
}

/// ffprobe's stream is stored a quarter turn from how it plays (a phone's upright video).
pub fn on_its_side(stream: &serde_json::Value) -> bool {
    let side = stream["side_data_list"].as_array().and_then(|l| l.iter().find_map(|d| json_num(&d["rotation"])));
    let turn = side.or_else(|| json_num(&stream["tags"]["rotate"])).unwrap_or(0.0);
    ((turn / 90.0).round() as i64).rem_euclid(2) == 1
}

/// `probe_now`'s ffprobe JSON as a `Probe`. The picture's size is the size it is SHOWN at: a stream turned by
/// 90 or 270 degrees has its width and height swapped (players and ffmpeg's own filters turn it upright).
pub fn parse_probe(j: &serde_json::Value) -> Probe {
    let num = json_num;
    let mut p = Probe::default();
    let mut stream_len = 0.0f64;
    for st in j["streams"].as_array().map(|a| a.as_slice()).unwrap_or(&[]) {
        match st["codec_type"].as_str() {
            Some("video") => {
                // A cover picture or thumbnail inside the file (MP4 / MKV art): a still, not the video.
                if st["disposition"]["attached_pic"].as_i64() == Some(1) {
                    continue;
                }
                p.video_streams += 1;
                if p.video_streams > 1 {
                    continue;
                }
                let (w, h) = (st["width"].as_u64().unwrap_or(0) as u32, st["height"].as_u64().unwrap_or(0) as u32);
                (p.width, p.height) = if on_its_side(st) { (h, w) } else { (w, h) };
                p.fps = rate(&st["avg_frame_rate"]).or_else(|| rate(&st["r_frame_rate"])).map(|r| r.round() as u32).unwrap_or(0);
                p.full_fps = rate(&st["r_frame_rate"]).map_or(0, |r| r.round() as u32).max(p.fps);
                p.frames = num(&st["nb_read_packets"]).map(|x| x as u64).unwrap_or(0);
                p.vcodec = st["codec_name"].as_str().unwrap_or("").to_string();
                stream_len = stream_len.max(num(&st["duration"]).unwrap_or(0.0));
            }
            Some("audio") => {
                p.audio_streams += 1;
                stream_len = stream_len.max(num(&st["duration"]).unwrap_or(0.0));
            }
            _ => {}
        }
    }
    p.duration = num(&j["format"]["duration"]).filter(|d| *d > 0.0).unwrap_or(stream_len);
    p
}

/// The thumbnail filter: first turn non-square pixels square (an anamorphic or
/// "stretched" import stores 1440x1080 with a 4:3 sample aspect, which a JPEG
/// cannot carry, so a plain `scale=480:-2` came out squashed), then fit the
/// whole frame inside 640x640 without cropping. Rotation is applied by ffmpeg.
pub const THUMB_VF: &str = "scale=w='trunc(iw*sar/2)*2':h=ih,setsar=1,scale=640:640:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1";

pub fn thumb_at(duration: f64) -> f64 {
    if duration.is_finite() && duration > 0.0 { duration * 0.5 } else { 0.0 }
}

pub fn make_thumb(ffmpeg: &Path, video: &Path, id: &str, at: f64) -> String {
    make_thumb_why(ffmpeg, video, id, at).0
}

static THUMB_LOGGED: std::sync::Mutex<Option<std::collections::HashSet<String>>> = std::sync::Mutex::new(None);

pub fn make_thumb_why(ffmpeg: &Path, video: &Path, id: &str, at: f64) -> (String, String) {
    let t = make_thumb_full(ffmpeg, video, id, at);
    if t.path.is_empty() {
        let first = THUMB_LOGGED.lock().map(|mut g| g.get_or_insert_with(Default::default).insert(id.split("-r").next().unwrap_or(id).to_string())).unwrap_or(true);
        if first {
            util::log(&format!("thumbnail: none for clip {id} ({}): {}", file_name(video), t.log_line()));
        }
    }
    (t.path, t.error)
}

pub const PROBE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);
pub const THUMB_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);

#[derive(Debug, Default)]
pub struct Ran {
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub code: Option<i32>,
    pub timed_out: bool,
    pub start_error: Option<String>,
}

pub fn run_limited(cmd: &mut std::process::Command, limit: std::time::Duration) -> Ran {
    use std::io::Read;
    let mut child = match cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn() {
        Ok(c) => c,
        Err(e) => return Ran { start_error: Some(e.to_string()), ..Default::default() },
    };
    let mut so = child.stdout.take();
    let mut se = child.stderr.take();
    let t_out = std::thread::spawn(move || { let mut b = Vec::new(); if let Some(s) = so.as_mut() { let _ = s.read_to_end(&mut b); } b });
    let t_err = std::thread::spawn(move || { let mut b = Vec::new(); if let Some(s) = se.as_mut() { let _ = s.read_to_end(&mut b); } b });
    let until = std::time::Instant::now() + limit;
    let mut timed_out = false;
    let mut nap = 1u64;
    let code = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st.code(),
            Ok(None) if std::time::Instant::now() >= until => {
                let _ = child.kill();
                let _ = child.wait();
                timed_out = true;
                break None;
            }
            Ok(None) => {
                std::thread::sleep(std::time::Duration::from_millis(nap));
                nap = (nap * 2).min(15);
            }
            Err(_) => break None,
        }
    };
    Ran { stdout: t_out.join().unwrap_or_default(), stderr: t_err.join().unwrap_or_default(), code, timed_out, start_error: None }
}

/// A path ffmpeg can open even when it is longer than Windows' old 260-character limit: such a path is given in
/// the `\\?\` form (ffmpeg opens files with the wide Windows calls, which take it). Short paths stay as they are.
pub fn long_path(p: &Path) -> PathBuf {
    let s = p.to_string_lossy();
    if s.len() < 240 || s.starts_with(r"\\?\") || !p.is_absolute() {
        return p.to_path_buf();
    }
    match s.strip_prefix(r"\\") {
        Some(unc) => PathBuf::from(format!(r"\\?\UNC\{unc}")),
        None => PathBuf::from(format!(r"\\?\{}", s.replace('/', "\\"))),
    }
}

pub fn file_name(p: &Path) -> String {
    p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

#[derive(Debug, Default, Clone)]
pub struct Thumb {
    pub path: String,
    pub error: String,
    pub said: String,
    pub exit: Option<i32>,
    pub timed_out: bool,
    pub attempt: usize,
    pub hw: bool,
}

impl Thumb {
    pub fn log_line(&self) -> String {
        if self.timed_out {
            return format!("timed out after {} s", THUMB_TIMEOUT.as_secs());
        }
        let more = if self.said.is_empty() || self.said == self.error { String::new() } else { format!(" (all it said: {})", self.said) };
        match self.exit {
            Some(c) => format!("ffmpeg exit {c}: {}{more}", self.error),
            None => format!("{}{more}", self.error),
        }
    }
}

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;

pub fn make_thumb_full(ffmpeg: &Path, video: &Path, id: &str, at: f64) -> Thumb {
    #[cfg(not(windows))]
    use crate::plat::CommandExt;
    #[cfg(windows)]
    use std::os::windows::process::CommandExt;
    let dir = thumbs_dir();
    if !dir.is_dir() {
        return Thumb { error: format!("the thumbnails folder could not be made ({})", dir.display()), ..Default::default() };
    }
    let out = dir.join(format!("{id}.jpg"));
    let at = if at.is_finite() && at > 0.0 { at } else { 0.0 };
    let input = long_path(video);
    let plain_vf = "scale=640:640:force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuvj420p";
    let mut lenient: Vec<String> = ["-err_detect", "ignore_err", "-fflags", "+genpts+discardcorrupt"].iter().map(|x| x.to_string()).collect();
    let ext = video.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    if ["mp4", "m4v", "mov", "3gp"].contains(&ext.as_str()) {
        lenient.extend(["-ignore_editlist".to_string(), "1".to_string()]);
    }
    let ss = |t: f64| vec!["-ss".to_string(), format!("{t:.3}")];
    let none = || vec!["-hwaccel".to_string(), "none".to_string()];
    let cat = |a: Vec<String>, b: Vec<String>| a.into_iter().chain(b).collect::<Vec<String>>();
    let mut tries: Vec<(Vec<String>, &str, &[&str], bool)> = Vec::new();
    // AV1 (the NVIDIA app records AV1 at level 23) is decoded by the graphics card first. The ffmpeg build Glint
    // installs (gyan.dev essentials 9) has no dav1d, and its libaom refuses level 23 on every packet, so software
    // decoding never gives a picture; the card does it in well under a second.
    let av1 = probe(ffmpeg, video, false).is_some_and(|p| p.vcodec == "av1");
    if av1 {
        let hw: &[&str] = if cfg!(windows) { &["d3d11va", "dxva2", "auto"] } else { &["auto"] };
        for h in hw {
            tries.push((cat(vec!["-hwaccel".into(), h.to_string(), "-c:v".into(), "av1".into()], ss(at)), THUMB_VF, &[], false));
        }
    }
    tries.push((cat(none(), ss(at)), THUMB_VF, &[], false));
    if at > 0.0 {
        tries.push((none(), THUMB_VF, &[], true));
    }
    tries.push((cat(none(), vec!["-skip_frame".into(), "nokey".into()]), THUMB_VF, &[], false));
    tries.push((none(), plain_vf, &["-strict", "unofficial"], false));
    tries.push((cat(none(), lenient), plain_vf, &["-strict", "unofficial"], false));
    let mut last = Thumb::default();
    let mut said: Vec<String> = Vec::new();
    let mut software = 0usize;
    for (pre, vf, extra, zero) in tries.iter() {
        let hw = !pre.iter().any(|a| a == "none");
        if !hw {
            software += 1;
            if !zero && software == 2 && at <= 0.0 {
                software += 1;
            }
        }
        let mut cmd = util::hidden_cmd(ffmpeg);
        cmd.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);
        cmd.args(["-hide_banner", "-loglevel", "error", "-nostdin"]).args(pre).arg("-i").arg(&input);
        cmd.args(["-map", "0:V:0", "-frames:v", "1", "-vf", vf]).args(*extra).args(["-c:v", "mjpeg", "-q:v", "5", "-f", "image2pipe", "pipe:1"]);
        let ran = run_limited(&mut cmd, THUMB_TIMEOUT);
        if let Some(e) = ran.start_error {
            return Thumb { error: format!("ffmpeg could not be started ({e})"), ..Default::default() };
        }
        let jpeg = ran.stdout.len() > 100 && ran.stdout.starts_with(&[0xFF, 0xD8]);
        if jpeg {
            let part = out.with_extension("part");
            let saved = fs::write(&part, &ran.stdout).and_then(|_| fs::rename(&part, &out));
            return match saved {
                Ok(()) => Thumb { path: out.to_string_lossy().into_owned(), attempt: if hw { 0 } else { software }, hw, exit: ran.code, ..Default::default() },
                Err(e) => {
                    let _ = fs::remove_file(&part);
                    Thumb { error: format!("the picture could not be saved in the thumbnails folder ({e})"), exit: ran.code, ..Default::default() }
                }
            };
        }
        said.push(String::from_utf8_lossy(&ran.stderr).into_owned());
        let shown = [input.to_string_lossy().into_owned(), video.to_string_lossy().into_owned()];
        let tidy = |l: String| shown.iter().filter(|p| !p.is_empty()).fold(l, |l, p| l.replace(p.as_str(), "the file"));
        let line = tidy(ff_reason(&said.join("\n")));
        let mut all: Vec<String> = Vec::new();
        for l in said.iter().flat_map(|x| x.lines()).map(ff_untag).filter(|l| !l.is_empty()).map(tidy) {
            if !all.contains(&l) {
                all.push(l);
            }
        }
        let all: String = all.iter().take(12).cloned().collect::<Vec<_>>().join(" | ").chars().take(1500).collect();
        last = Thumb { error: if line.is_empty() { "no picture came out".into() } else { line }, said: all, exit: ran.code, timed_out: ran.timed_out, ..Default::default() };
        if ran.timed_out {
            break;
        }
        if !hw && av1_refused(said.last().map(String::as_str).unwrap_or("")) {
            last.error = AV1_NO_DECODER.into();
            break;
        }
    }
    last
}

pub const AV1_NO_DECODER: &str = "the AV1 video could not be decoded: the graphics card could not, and this ffmpeg has no software AV1 decoder that reads it";

/// True when ffmpeg's software AV1 decoder (libaom) refused the stream itself, not one damaged frame: the NVIDIA
/// app's level 23 ("Value 23 of seq_level_idx[0] is not yet defined"), or AV1 with no decoder at all.
pub fn av1_refused(stderr: &str) -> bool {
    let s = stderr.to_ascii_lowercase();
    s.contains("seq_level_idx") || (s.contains("libaom") && s.contains("bitstream not supported")) || s.contains("doesn't support hardware accelerated av1 decoding")
}

const FF_GENERIC: &[&str] = &[
    "nothing was written into output file",
    "conversion failed",
    "error opening output file",
    "error opening output files",
    "error while filtering",
    "error while processing the decoded data",
    "task finished with error code",
    "terminating thread with return code",
    "exiting normally",
    "received signal",
];

/// One ffmpeg log line without its `[mov,mp4 @ 0000021194...]` tags, so the same error from many files reads the
/// same (the address in the tag is new in every run).
pub fn ff_untag(line: &str) -> String {
    let mut s = line.trim();
    while s.starts_with('[') {
        match s.find(']') {
            Some(i) => s = s[i + 1..].trim_start(),
            None => break,
        }
    }
    s.trim().trim_end_matches('.').to_string()
}

pub fn ff_reason(stderr: &str) -> String {
    let lines: Vec<String> = stderr.lines().map(ff_untag).filter(|l| !l.is_empty()).collect();
    let generic = |l: &str| {
        let l = l.to_ascii_lowercase();
        FF_GENERIC.iter().any(|g| l.contains(g)) || l.starts_with("last message repeated")
    };
    lines.iter().find(|l| !generic(l)).or(lines.last()).cloned().unwrap_or_default()
}

pub fn register(ffmpeg: &Path, file: &Path, title: &str, game: &str, kind: &str) -> ClipMeta {
    register_id(ffmpeg, file, util::new_id(), title, game, kind)
}

pub fn register_id(ffmpeg: &Path, file: &Path, id: String, title: &str, game: &str, kind: &str) -> ClipMeta {
    let p = probe(ffmpeg, file, false).unwrap_or_default();
    ClipMeta {
        thumb: make_thumb(ffmpeg, file, &id, thumb_at(p.duration)),
        id,
        path: file.to_string_lossy().into_owned(),
        title: title.to_string(),
        game: game.to_string(),
        created: util::unix_ms(),
        duration: p.duration,
        size: fs::metadata(file).map(|m| m.len()).unwrap_or(0),
        width: p.width,
        height: p.height,
        fps: p.fps,
        favorite: false,
        kind: kind.to_string(),
        audio_tracks: p.audio_streams,
        folder: String::new(),
        joins: Vec::new(),
        join_names: Vec::new(),
        draft: false,
        cloud_only: false,
        moved_out: false,
        made: Vec::new(),
        in_desktop: Vec::new(),
        also: Vec::new(),
        moving: false,
        away: false,
    }
}

pub const DRAFTS: &str = ".drafts";

pub const DRAFT_ERR: &str = "This clip is not saved yet. Export it from the editor first";

pub fn drafts_dir(clips_dir: &Path) -> PathBuf {
    let d = clips_dir.join(DRAFTS);
    if !d.is_dir() {
        let _ = fs::create_dir_all(&d);
        #[cfg(windows)]
        use windows::Win32::Storage::FileSystem::{GetFileAttributesW, SetFileAttributesW, FILE_ATTRIBUTE_HIDDEN, FILE_FLAGS_AND_ATTRIBUTES};
        #[cfg(windows)]
        let name = windows::core::HSTRING::from(d.as_os_str());
        #[cfg(windows)]
        unsafe {
            let now = GetFileAttributesW(&name);
            if now != u32::MAX {
                let _ = SetFileAttributesW(&name, FILE_FLAGS_AND_ATTRIBUTES(now | FILE_ATTRIBUTE_HIDDEN.0));
            }
        }
    }
    d
}

pub fn in_drafts_dir(file: &Path) -> bool {
    file.parent().and_then(|p| p.file_name()).is_some_and(|n| n.to_string_lossy().eq_ignore_ascii_case(DRAFTS))
}

pub fn remove_draft_files(meta: &ClipMeta) {
    let file = Path::new(&meta.path);
    if in_drafts_dir(file) {
        let _ = fs::remove_file(file);
    }
    remove_thumb(&meta.thumb);
}

pub fn remove_thumb(thumb: &str) {
    let t = Path::new(thumb);
    let ours = t.parent().is_some_and(|p| p.to_string_lossy().to_lowercase() == thumbs_dir().to_string_lossy().to_lowercase());
    if !thumb.is_empty() && ours {
        let _ = fs::remove_file(t);
    }
}

pub fn sweep_drafts(lib: &mut Library, clips_dir: &Path, keep: &[String]) -> usize {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if !clips_dir.as_os_str().is_empty() {
        dirs.push(clips_dir.join(DRAFTS));
    }
    let kept: Vec<String> = lib.clips.iter().filter(|c| c.draft && keep.contains(&c.id)).map(|c| c.path.to_lowercase()).collect();
    // A project whose draft is not in the library (library.json could not be read) keeps its files, found by name.
    let unlisted: Vec<&String> = keep.iter().filter(|id| !lib.clips.iter().any(|c| c.id == **id)).collect();
    for c in lib.clips.iter().filter(|c| c.draft && keep.contains(&c.id)) {
        if let Some(dir) = Path::new(&c.path).parent().filter(|_| in_drafts_dir(Path::new(&c.path))) {
            if !dirs.iter().any(|x| x.to_string_lossy().to_lowercase() == dir.to_string_lossy().to_lowercase()) {
                dirs.push(dir.to_path_buf());
            }
        }
    }
    let drafts: Vec<ClipMeta> = lib.clips.iter().filter(|c| c.draft && !keep.contains(&c.id)).cloned().collect();
    for d in &drafts {
        let p = Path::new(&d.path);
        if in_drafts_dir(p) {
            if let Some(dir) = p.parent() {
                if !dirs.iter().any(|x| x.to_string_lossy().to_lowercase() == dir.to_string_lossy().to_lowercase()) {
                    dirs.push(dir.to_path_buf());
                }
            }
        }
        remove_thumb(&d.thumb);
    }
    if !drafts.is_empty() {
        lib.clips.retain(|c| !c.draft || keep.contains(&c.id));
        lib.save();
    }
    let mut n = 0;
    for dir in &dirs {
        #[cfg(not(windows))]
        use crate::plat::MetadataExt;
        #[cfg(windows)]
        use std::os::windows::fs::MetadataExt;
        const REPARSE: u32 = 0x400;
        let Ok(rd) = fs::read_dir(dir) else { continue };
        for e in rd.flatten() {
            let Ok(md) = fs::symlink_metadata(e.path()) else { continue };
            let stem = e.path().file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
            let owner = stem.split('-').next().unwrap_or_default();
            if kept.contains(&e.path().to_string_lossy().to_lowercase()) || unlisted.iter().any(|id| id.as_str() == owner) {
                continue;
            }
            if md.is_file() && md.file_attributes() & REPARSE == 0 && fs::remove_file(e.path()).is_ok() {
                n += 1;
            }
        }
        let _ = fs::remove_dir(dir);
    }
    if n > 0 || !drafts.is_empty() {
        util::log(&format!("drafts: {} entries and {n} files removed at start", drafts.len()));
    }
    n
}
