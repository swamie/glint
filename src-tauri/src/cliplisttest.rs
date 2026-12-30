//! What must never lose a clip, its name or its star. Part of `--folders-test`.
use crate::core::Core;
use crate::library::{self, ClipMeta, Library};
use crate::util;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime};

const DAY: u64 = 86_400;

/// Another program has the file open. `share` is what others may still do with it: 0 nothing, 1 read, 3 read and write.
#[cfg(windows)]
fn hold(f: &Path, share: u32) -> Option<fs::File> {
    use std::os::windows::fs::OpenOptionsExt;
    fs::OpenOptions::new().read(true).share_mode(share).open(f).ok()
}

/// Sets when a file was last written and when it came to its folder, in seconds before now.
pub fn aged(p: &Path, written: u64, arrived: u64) -> bool {
    let ago = |secs| SystemTime::now() - Duration::from_secs(secs);
    let times = fs::FileTimes::new().set_modified(ago(written));
    #[cfg(windows)]
    let times = std::os::windows::fs::FileTimesExt::set_created(times, ago(arrived));
    #[cfg(not(windows))]
    let _ = arrived;
    fs::File::options().write(true).open(p).and_then(|f| f.set_times(times)).is_ok()
}

struct Place<'a> {
    core: &'a Arc<Core>,
    root: PathBuf,
    beside: PathBuf,
    video: PathBuf,
}

impl Place<'_> {
    fn list(&self) -> PathBuf {
        util::data_dir().join("library.json")
    }

    fn backup(&self) -> PathBuf {
        util::beside(&self.list(), ".bak")
    }

    fn mark(&self) -> PathBuf {
        util::data_dir().join("library.searched")
    }

    fn empty(&self) {
        for dir in [&self.root, &self.beside] {
            let _ = fs::remove_dir_all(dir);
            let _ = fs::create_dir_all(dir);
        }
        for f in [self.list(), self.backup(), self.mark(), util::beside(&self.list(), ".ahead"), util::data_dir().join("library.since.json")] {
            let _ = fs::remove_file(f);
        }
        *self.core.lib.lock().unwrap() = Library::default();
    }

    fn start(&self) {
        let mut lib = Library::start(&self.root);
        lib.save_due(true);
        *self.core.lib.lock().unwrap() = lib;
    }

    fn put(&self, id: &str, at: &Path, body: &str) -> ClipMeta {
        let _ = fs::create_dir_all(at.parent().unwrap_or(&self.root));
        let _ = fs::write(at, body);
        ClipMeta { id: id.into(), path: at.to_string_lossy().into_owned(), title: format!("Title {id}"), game: "Overwatch".into(), favorite: true, size: body.len() as u64, kind: "clip".into(), created: util::unix_ms(), ..Default::default() }
    }

    fn add(&self, clip: &ClipMeta) {
        self.core.lib.lock().unwrap().add(clip.clone());
    }

    fn get(&self, id: &str) -> Option<ClipMeta> {
        self.core.lib.lock().unwrap().get(id)
    }

    /// Listed as it was: here, with its name and star.
    fn whole(&self, id: &str, at: &Path) -> bool {
        self.get(id).is_some_and(|c| c.title == format!("Title {id}") && c.favorite && Path::new(&c.path) == at)
    }

    fn lists(&self, p: &Path) -> bool {
        self.core.lib.lock().unwrap().lists(&p.to_string_lossy())
    }

    fn write_lists(&self, clips: &[ClipMeta]) {
        let text = serde_json::to_string(clips).unwrap_or_default();
        let _ = fs::write(self.list(), &text);
        let _ = fs::write(self.backup(), &text);
    }
}

fn read(file: &Path) -> Vec<ClipMeta> {
    fs::read(file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn has(file: &Path, id: &str) -> bool {
    read(file).iter().any(|c| c.id == id)
}

pub fn run(core: &Arc<Core>, video: &Path, check: &mut dyn FnMut(&str, bool)) {
    let copy = util::data_dir().join("list-test.mp4");
    let _ = fs::copy(video, &copy);
    let p = Place { core, root: util::data_dir().join("list test"), beside: util::data_dir().join("beside the clips"), video: copy };
    let before = core.settings();
    core.settings.lock().unwrap().clips_dir = p.root.to_string_lossy().into_owned();
    core.settings.lock().unwrap().game_folders = false;
    saving(&p, check);
    matching(&p, check);
    moving(&p, check);
    searching(&p, check);
    others(&p, check);
    p.empty();
    *core.settings.lock().unwrap() = before;
}

fn saving(p: &Place, check: &mut dyn FnMut(&str, bool)) {
    p.empty();
    p.add(&p.put("a", &p.root.join("a.mp4"), "a"));
    let zeros = vec![0u8; 300];
    let _ = fs::write(p.list(), &zeros);
    let lib = Library::load(&p.root);
    check("list: a start that may not be the only one writes nothing", lib.get("a").is_some() && fs::read(p.list()).ok() == Some(zeros));
    p.start();
    check("list: the start that stays puts the damaged list right", has(&p.list(), "a") && has(&p.backup(), "a"));

    let early = {
        let _batch = library::batch(&p.core.lib);
        p.add(&p.put("b", &p.root.join("b.mp4"), "bb"));
        let early = has(&p.list(), "b");
        p.core.lib.lock().unwrap().save_due(true);
        early
    };
    check("list: a clip saved in the middle of a long import or move is on the disk", !early && has(&p.list(), "b"));

    let old: Vec<ClipMeta> = read(&p.list()).into_iter().filter(|c| c.id == "a").collect();
    let old = serde_json::to_string(&old).unwrap_or_default();
    let _ = fs::write(p.backup(), &old);
    let stale = aged(&p.backup(), 60, 60);
    p.start();
    check("list: a backup that misses the newest clips is brought up to date at the start", stale && p.whole("b", &p.root.join("b.mp4")) && fs::read(p.list()).ok() == fs::read(p.backup()).ok());
    let _ = fs::write(p.list(), &old);
    let stale = aged(&p.list(), 60, 60);
    p.start();
    check("list: an older list that the user puts back is used", stale && p.whole("a", &p.root.join("a.mp4")) && p.get("b").is_none() && !has(&p.list(), "b"));
    #[cfg(windows)]
    held(p, check);

    p.empty();
    let many: Vec<ClipMeta> = (0..1500).map(|n| ClipMeta { id: format!("m{n}"), path: p.root.join(format!("m{n}.mp4")).to_string_lossy().into_owned(), title: format!("Title m{n}"), favorite: true, size: 2, created: util::unix_ms(), ..Default::default() }).collect();
    p.write_lists(&many);
    p.start();
    let none = p.core.lib.lock().unwrap().clips.is_empty();
    let kept = read(&p.list()).len();
    let _ = fs::write(p.root.join("m3.mp4"), "xx");
    p.start();
    check("list: 1500 clips whose files are gone for a while are all remembered", none && kept == 1500 && p.whole("m3", &p.root.join("m3.mp4")));

    p.empty();
    let ids: std::collections::HashSet<String> = (0..5000).map(|_| util::new_id()).collect();
    check("list: no two ids are the same", ids.len() == 5000);
}

#[cfg(windows)]
fn held(p: &Place, check: &mut dyn FnMut(&str, bool)) {
    let at = |name: &str| p.root.join(name);
    p.empty();
    p.add(&p.put("a", &at("a.mp4"), "a"));
    let reader = hold(&p.list(), 1);
    p.add(&p.put("b", &at("b.mp4"), "bb"));
    let only_there = !has(&p.list(), "b") && has(&p.backup(), "b");
    drop(reader);
    p.start();
    check("list: when only the backup could be saved last, the backup is used", only_there && p.whole("b", &at("b.mp4")) && has(&p.list(), "b"));

    for both in [true, false] {
        p.empty();
        p.add(&p.put("a", &at("a.mp4"), "a"));
        if !both {
            let _ = fs::remove_file(p.backup());
        }
        let before = fs::read(p.list()).ok();
        let holders = (hold(&p.list(), 0), hold(&p.backup(), 0));
        p.start();
        p.add(&p.put("new", &at("new.mp4"), "made meanwhile"));
        p.core.find_unlisted();
        p.core.read_held();
        p.core.lib.lock().unwrap().save_due(true);
        let waits = p.core.lib.lock().unwrap().unread && p.core.lib.lock().unwrap().search.is_some() && p.get("a").is_none();
        let made = holders.0.is_some() && holders.1.is_some() == both;
        drop(holders);
        let kept = fs::read(p.list()).ok() == before && p.backup().exists() == both;
        p.core.read_held();
        let back = p.whole("a", &at("a.mp4")) && p.whole("new", &at("new.mp4"));
        check(&format!("list: one that another program holds at the start is read later, not saved over ({both})"), made && waits && kept && back && ["a", "new"].iter().all(|id| has(&p.list(), id) && has(&p.backup(), id)));
    }

    p.empty();
    p.add(&p.put("a", &at("a.mp4"), "a"));
    let holders = (hold(&p.list(), 0), hold(&p.backup(), 0));
    p.start();
    std::thread::sleep(Duration::from_millis(50));
    let _ = fs::copy(&p.video, at("being saved.mp4"));
    let _ = aged(&at("being saved.mp4"), 0, 0);
    std::thread::sleep(Duration::from_millis(50));
    drop(holders);
    p.core.read_held();
    p.core.find_unlisted();
    check("list: a clip that is just being saved when the list can be read is not listed twice", p.whole("a", &at("a.mp4")) && !p.lists(&at("being saved.mp4")) && p.core.lib.lock().unwrap().search.is_none());

    p.empty();
    p.add(&p.put("a", &at("a.mp4"), "a"));
    let holders = (hold(&p.list(), 0), hold(&p.backup(), 0));
    p.start();
    let _ = fs::remove_file(at("a.mp4"));
    p.add(&p.put("new", &at("a.mp4"), "made meanwhile"));
    drop(holders);
    p.core.read_held();
    let old = p.core.lib.lock().unwrap().all_mut().any(|c| c.id == "a" && c.size == 1 && c.away);
    check("list: a new clip with the file name of one that is gone keeps its own name and star", old && p.whole("new", &at("a.mp4")));

    let since = util::data_dir().join("library.since.json");
    for both in [true, false] {
        p.empty();
        p.add(&p.put("a", &at("a.mp4"), "a"));
        let holders = (hold(&p.list(), 0), hold(&p.backup(), 0));
        p.start();
        p.add(&p.put("new", &at("new.mp4"), "made meanwhile"));
        let holders = Some(holders).filter(|_| both);
        let holder = hold(&since, 0);
        p.start();
        p.add(&p.put("newer", &at("newer.mp4"), "made after that"));
        p.core.read_held();
        p.core.find_unlisted();
        p.core.rescan();
        p.core.lib.lock().unwrap().save_due(true);
        let waits = holder.is_some() && p.core.lib.lock().unwrap().unread;
        drop(holder);
        p.core.lib.lock().unwrap().save_due(true);
        p.start();
        drop(holders);
        p.core.read_held();
        let back = [("a", "a.mp4"), ("new", "new.mp4"), ("newer", "newer.mp4")].iter().all(|(id, name)| p.whole(id, &at(name)) && has(&p.list(), id));
        let n = p.core.lib.lock().unwrap().all_mut().count();
        check(&format!("list: clips made while it was held also wait for their own file ({both}, {waits}, {back}, {n})"), waits && back && n == 3 && !since.exists());
    }

    p.empty();
    p.add(&p.put("a", &at("a.mp4"), "a"));
    let holders = (hold(&p.list(), 0), hold(&p.backup(), 0));
    p.start();
    p.add(&p.put("new", &at("new.mp4"), "made meanwhile"));
    p.add(&p.put("binned", &at("binned.mp4"), "deleted meanwhile"));
    let _ = fs::remove_file(at("binned.mp4"));
    p.core.lib.lock().unwrap().remove("binned");
    p.core.rescan();
    p.start();
    let still = p.get("new").is_some_and(|c| c.favorite) && p.core.lib.lock().unwrap().clips.len() == 1;
    drop(holders);
    p.start();
    let back = p.whole("a", &at("a.mp4")) && p.whole("new", &at("new.mp4")) && p.core.lib.lock().unwrap().all_mut().count() == 2;
    p.core.lib.lock().unwrap().save_now();
    check(&format!("list: clips made while it was held keep name and star when Glint ends before it is free ({still}, {back})"), still && back && has(&p.list(), "a") && has(&p.list(), "new") && !since.exists());

    p.empty();
    p.add(&p.put("a", &at("a.mp4"), "a"));
    let old = fs::read(p.backup()).unwrap_or_default();
    p.add(&p.put("b", &at("b.mp4"), "bb"));
    let stale = fs::write(p.backup(), old).is_ok() && aged(&p.backup(), 60, 60);
    let holder = hold(&p.list(), 0);
    p.start();
    let waits = p.core.lib.lock().unwrap().unread;
    drop(holder);
    p.core.read_held();
    check("list: a backup that misses the newest clip is not used while the list is held", stale && waits && p.whole("a", &at("a.mp4")) && p.whole("b", &at("b.mp4")));

    p.empty();
    p.add(&p.put("a", &at("a.mp4"), "a"));
    let denied = util::hidden_cmd(Path::new("icacls.exe")).arg(p.list()).args(["/deny", "*S-1-1-0:(RD)"]).stdout(std::process::Stdio::null()).status().is_ok_and(|s| s.success());
    let unreadable = denied && fs::read(p.list()).is_err();
    p.start();
    let renamed = p.core.rename_clip("a", "Title a");
    check(&format!("list: one that can never be read again stops no rename ({renamed:?})"), unreadable && renamed.is_ok() && at("Title a.mp4").is_file() && has(&p.list(), "a") && has(&p.backup(), "a"));
    let _ = fs::remove_file(util::beside(&p.list(), ".bad"));
}

fn matching(p: &Place, check: &mut dyn FnMut(&str, bool)) {
    #[cfg(windows)]
    let far = ('D'..='Z').rev().map(|l| format!("{l}:\\")).find(|d| !Path::new(d).exists()).map(|d| PathBuf::from(d).join("Clips").join("far.mp4"));
    #[cfg(not(windows))]
    let far = Some(PathBuf::from("/run/media/glint-test/not-plugged-in/Clips/far.mp4"));
    if let Some(far) = far {
        p.empty();
        let half = p.root.join("half way.mp4");
        let clip = p.put("far", &half, "far");
        p.write_lists(&[ClipMeta { path: far.to_string_lossy().into_owned(), also: vec![clip.path.clone()], ..clip }]);
        p.start();
        check("list: a clip on a drive that is away is not taken for its own copy", p.whole("far", &far));

        p.empty();
        let from = p.root.join("moved.mp4");
        for id in ["cut off", "ended"] {
            p.add(&p.put(id, &p.root.join(format!("{id}.mp4")), id));
        }
        let moves = ["cut off", "ended"].map(|id| (id, vec![far.as_path()]));
        let noted = p.core.lib.lock().unwrap().note_moves(&moves).is_ok();
        p.core.lib.lock().unwrap().update("ended", |c| c.moved_to(&from));
        for name in ["cut off.mp4", "ended.mp4"] {
            let _ = fs::remove_file(p.root.join(name));
        }
        p.start();
        check("list: a clip whose move to another drive was cut off stays while that drive is away", noted && p.whole("cut off", &p.root.join("cut off.mp4")));
        check("list: after a move that ended, the other drive does not matter", p.get("ended").is_none());
    }

    p.empty();
    let old = |id: &str| ClipMeta { created: 1000, ..p.put(id, &p.root.join(format!("{id}.mp4")), id) };
    p.write_lists(&[old("one"), old("two")]);
    let _ = fs::write(p.mark(), "5000");
    let elsewhere = p.beside.join("other drive");
    let made = fs::rename(&p.root, &elsewhere).is_ok() && fs::create_dir_all(&p.root).is_ok();
    let here = |id: &str| p.whole(id, &p.root.join(format!("{id}.mp4")));
    p.write_lists(&[old("one"), old("two")].map(|c| {
        let _ = fs::remove_file(&c.path);
        c
    }));
    p.start();
    p.add(&p.put("new", &p.root.join("new.mp4"), "new"));
    let at_start = here("one") && here("two") && here("new");
    p.core.find_unlisted();
    p.core.rescan();
    let later = here("one") && here("two") && here("new");
    let due = fs::read_to_string(p.mark()).is_ok_and(|t| t.trim() == "5000");
    let back = fs::remove_dir_all(&p.root).is_ok() && fs::rename(&elsewhere, &p.root).is_ok();
    p.start();
    p.core.find_unlisted();
    let noted = fs::read_to_string(p.mark()).is_ok_and(|t| t.trim() != "5000");
    check(&format!("list: a new folder with the name of the clips folder hides no clip of the real one ({at_start}, {later}, {due}, {noted})"), made && at_start && later && due && back && here("one") && here("two") && noted);
    let _ = fs::remove_file(p.root.join("two.mp4"));
    p.core.rescan();
    check("list: a clip whose file is deleted there is still set aside", here("one") && p.get("two").is_none());

    p.empty();
    let _ = fs::write(p.mark(), "5000");
    p.start();
    p.core.find_unlisted();
    let still = fs::read_to_string(p.mark()).is_ok_and(|t| t.trim().parse::<u64>().is_ok_and(|at| at <= 5000));
    check("list: a clips folder with no listed clip in it does not end the search for lost ones", still);

    p.empty();
    let id = util::new_id();
    p.write_lists(&[ClipMeta { created: 1000, ..p.put(&id, &p.root.join("import.mp4"), "import") }]);
    let _ = fs::remove_file(p.root.join("import.mp4"));
    p.start();
    check("list: an import whose file was deleted is set aside, however old its original is", p.get(&id).is_none());

    p.empty();
    let (from, to) = (p.root.join("from.mp4"), p.root.join("to.mp4"));
    let gone = p.put("gone", &to, "deleted by the user");
    let moved = ClipMeta { path: from.to_string_lossy().into_owned(), also: vec![to.to_string_lossy().into_owned()], ..p.put("moved", &to, "its new name") };
    p.write_lists(&[gone.clone(), moved]);
    p.start();
    let kept = read(&p.list()).iter().any(|c| c.id == "gone" && c.away && c.size == gone.size);
    check("list: a clip whose file is gone does not get the video that a cut-off rename left there", p.whole("moved", &to) && p.get("gone").is_none() && kept);

    p.empty();
    p.add(&p.put("a", &p.root.join("a.mp4"), "a"));
    p.start();
    let b = p.put("b", &p.root.join("b.mp4"), "b");
    p.write_lists(&[p.get("a").unwrap_or_default(), b]);
    p.core.lib.lock().unwrap().start_again(&p.root);
    check("list: what the last Glint saved while it was closing is read", p.whole("a", &p.root.join("a.mp4")) && p.whole("b", &p.root.join("b.mp4")));

    p.empty();
    let (inside, outside) = (p.root.join("back.mp4"), p.beside.join("back.mp4"));
    let clip = p.put("u", &inside, "undone");
    p.write_lists(&[ClipMeta { path: outside.to_string_lossy().into_owned(), also: vec![clip.path.clone()], ..clip }]);
    let elsewhere = p.beside.join("not connected");
    let gone = fs::rename(&p.root, &elsewhere).is_ok();
    p.start();
    let kept = p.whole("u", &outside);
    let returned = fs::rename(&elsewhere, &p.root).is_ok();
    p.core.rescan();
    check("list: a move that a power cut took back does not hide the clip while the clips folder is away", gone && kept && returned && p.whole("u", &inside));

    p.empty();
    let (inside, outside) = (p.root.join("in.mp4"), p.beside.join("out.mp4"));
    let clip = ClipMeta { kind: "import".into(), ..p.put("i", &outside, "import") };
    p.write_lists(&[ClipMeta { path: inside.to_string_lossy().into_owned(), also: vec![clip.path.clone()], ..clip }]);
    p.start();
    check("list: an imported copy found outside the clips folder is still Glint's own", p.whole("i", &outside) && p.get("i").is_some_and(|c| c.moved_out));

    p.empty();
    let at = p.root.join("Ace.mp4");
    let (gone, here) = (p.put("gone", &at, "the first one"), p.put("here", &at, "another"));
    p.write_lists(&[gone, here]);
    p.start();
    let disk = read(&p.list());
    check("list: of two clips with one path, the one whose file it is stays", p.whole("here", &at) && p.get("gone").is_none() && disk.iter().any(|c| c.id == "gone" && c.away && c.size == 13));

    p.empty();
    let found = p.put("found", &at, "same file");
    p.add(&found);
    p.add(&ClipMeta { id: "saved".into(), favorite: false, ..found });
    let lib = p.core.lib.lock().unwrap().clips.clone();
    check("list: a clip that the start search listed first is not listed twice, and keeps its star", lib.len() == 1 && lib[0].id == "saved" && lib[0].favorite);

    p.empty();
    let deep = p.root.join("One").join("Two").join("Deep.mp4");
    let clip = p.put("deep", &deep, "deep down");
    p.write_lists(&[ClipMeta { path: p.root.join("Deep.mp4").to_string_lossy().into_owned(), ..clip }]);
    p.start();
    check("list: a file moved by hand into a folder in a folder is found", p.whole("deep", &deep));

    p.empty();
    let (own, hidden) = (p.beside.join("Known.mp4"), p.beside.join("Known.hidden"));
    let _ = fs::copy(&p.video, &own);
    let size = fs::metadata(&own).map_or(0, |m| m.len());
    p.add(&ClipMeta { kind: "import".into(), size, ..p.put("known", &p.beside.join("x"), "") });
    p.core.lib.lock().unwrap().update("known", |c| c.path = own.to_string_lossy().into_owned());
    let _ = fs::rename(&own, &hidden);
    p.core.rescan();
    let away = p.get("known").is_none();
    let _ = fs::rename(&hidden, &own);
    let again = crate::import::import_files(p.core, vec![own.to_string_lossy().into_owned()], false, "", "");
    check("list: a file that was away and is imported again is the clip it was", away && again.is_ok_and(|d| d.len() == 1 && d[0].known) && p.whole("known", &own));

    p.empty();
    let one = p.put("one", &at, "one file");
    p.write_lists(&[one.clone(), ClipMeta { id: "two".into(), title: "Title two".into(), ..one }]);
    p.start();
    let binned = p.core.bin_clip("one");
    check("list: deleting a clip leaves a file that another clip has", binned.is_ok() && p.get("one").is_none() && p.whole("two", &at) && at.is_file());
}

fn moving(p: &Place, check: &mut dyn FnMut(&str, bool)) {
    use crate::naming::{BulkOpts, NameBlock};
    p.empty();
    let at = p.root.join("Folder").join("m.mp4");
    p.add(&ClipMeta { folder: "Folder".into(), ..p.put("m", &at, "m") });
    let ids = vec!["m".to_string()];
    let named = BulkOpts { blocks: vec![NameBlock::text("play"), NameBlock::of("number")], start: 1, pad: 1 };
    p.core.settings.lock().unwrap().game_folders = true;
    let held = library::moving();
    let refused = std::thread::scope(|s| {
        let tries = [
            s.spawn(|| p.core.rename_clip("m", "New").err()),
            s.spawn(|| p.core.move_clips(&ids, "").err()),
            s.spawn(|| p.core.rename_folder("Folder", "Other").err()),
            s.spawn(|| p.core.delete_folder("Folder").err()),
            s.spawn(|| p.core.bin_clip("m").err()),
            s.spawn(|| p.core.set_game(&ids, "Fortnite").err()),
            s.spawn(|| crate::naming::apply(p.core, &ids, &named).err()),
        ];
        tries.map(|t| t.join().ok().flatten())
    });
    check(&format!("move: while clips are moved, nothing else moves, renames or deletes ({refused:?})"), held.is_ok() && refused.iter().all(|e| e.as_deref() == Some(library::STILL_MOVING)) && p.whole("m", &at) && at.is_file() && p.get("m").is_some_and(|c| c.game == "Overwatch"));
    let by_hand = p.root.join("Folder").join("By hand.mp4");
    let long_enough = vec![7u8; 100_000];
    let _ = fs::write(&at, &long_enough);
    p.core.lib.lock().unwrap().update("m", |c| c.size = 100_000);
    let _ = fs::rename(&at, &by_hand);
    let refused = p.core.rescan();
    let none_new = !p.core.lib.lock().unwrap().lists(&by_hand.to_string_lossy());
    drop(held);
    let looked = p.core.rescan();
    check("move: a rescan in the middle of a move does not take a renamed file for a new clip", refused == Some(library::STILL_MOVING) && none_new && looked.is_none() && p.get("m").is_some_and(|c| c.favorite && c.game == "Overwatch" && Path::new(&c.path) == by_hand));
    p.core.settings.lock().unwrap().game_folders = false;
    check("move: after that it works again", p.core.rename_clip("m", "New").is_ok() && p.root.join("Folder").join("New.mp4").is_file());

    p.empty();
    let many: Vec<ClipMeta> = (0..600).map(|n| p.put(&format!("n{n}"), &p.root.join(format!("old {n}.mp4")), &format!("body {n}"))).collect();
    p.write_lists(&many);
    p.start();
    let ids: Vec<String> = many.iter().map(|c| c.id.clone()).collect();
    let done = crate::naming::apply(p.core, &ids, &named);
    let right = (0..600).filter(|n| p.get(&format!("n{n}")).is_some_and(|c| c.title == format!("play {}", n + 1) && fs::read_to_string(&c.path).is_ok_and(|b| b == format!("body {n}")))).count();
    check(&format!("move: 600 clips renamed at once each keep their own video ({right})"), done.as_ref().is_ok_and(|d| d.renamed == 600 && d.failed.is_empty()) && right == 600);

    #[cfg(windows)]
    {
        p.empty();
        let bodies = ["first", "the second", "and the third"];
        for (n, body) in bodies.iter().enumerate() {
            p.add(&p.put(&format!("s{n}"), &p.root.join(format!("play {}.mp4", n + 1)), body));
        }
        let ids: Vec<String> = (0..3).map(|n| format!("s{n}")).collect();
        let open = hold(&p.root.join("play 3.mp4"), 3);
        let done = crate::naming::apply(p.core, &ids, &BulkOpts { start: 2, ..named });
        let made = open.is_some() && done.as_ref().is_ok_and(|d| d.failed.len() == 1);
        drop(open);
        let own = || (0..3).filter(|&n| p.get(&format!("s{n}")).is_some_and(|c| c.size == bodies[n].len() as u64 && fs::read_to_string(&c.path).is_ok_and(|b| b == bodies[n]))).count();
        let at_once = own();
        p.start();
        check(&format!("move: clips that take each other's names keep their own videos when one of them is open ({at_once}, {})", own()), made && at_once == 3 && own() == 3);
    }

    p.empty();
    let clip = p.put("old", &p.beside.join("Kept.mp4"), "kept by Glint 2.5");
    p.add(&clip);
    let _ = fs::write(p.beside.join("Not listed.mp4"), "x");
    let to = p.root.join("New place");
    p.core.move_kept(&p.beside, &to);
    check("move: the clips of Glint's old folder move to the one that stays when Glint is removed", p.whole("old", &to.join("Kept.mp4")) && to.join("Kept.mp4").is_file() && to.join("Not listed.mp4").is_file() && !p.beside.exists());
    let _ = fs::create_dir_all(&p.beside);
    p.core.move_kept(&p.root, &p.beside);
    p.core.move_kept(&to, &p.beside);
    let glint = util::data_dir();
    let inside = [glint.clone(), glint.join("tmp").join("stage")].iter().all(|d| crate::cfa::goes_with_glint(&d.to_string_lossy()));
    check("move: a folder in Glint's data folders is known as one", inside && !crate::cfa::goes_with_glint(&std::env::temp_dir().to_string_lossy()));
    check("move: they stay when the user made that folder the clips folder, or one in it", p.whole("old", &to.join("Kept.mp4")) && to.join("Kept.mp4").is_file() && fs::read_dir(&p.beside).is_ok_and(|mut d| d.next().is_none()));

    p.empty();
    let at = p.root.join("changed.mp4");
    p.add(&p.put("c", &at, "as it was"));
    let _ = fs::write(&at, "changed by an editor");
    let to = p.root.join("moved.mp4");
    let noted = p.core.lib.lock().unwrap().note_moves(&[("c", vec![to.as_path()])]);
    let _ = fs::rename(&at, &to);
    p.start();
    check("move: a file that another program changed is found after a crash in its move", noted.is_ok() && p.whole("c", &to));
}

fn searching(p: &Place, check: &mut dyn FnMut(&str, bool)) {
    let place = |at: &Path, written: u64, arrived: u64| {
        let _ = fs::create_dir_all(at.parent().unwrap_or(&p.root));
        fs::copy(&p.video, at).is_ok() && aged(at, written, arrived)
    };
    p.empty();
    p.add(&p.put("a", &p.root.join("a.mp4"), "a"));
    let lost = p.root.join("Lost.mp4");
    let made = place(&lost, 3 * DAY, 3 * DAY) && [p.list(), p.backup()].iter().all(|f| aged(f, 5 * DAY, 5 * DAY));
    let _ = fs::remove_file(p.mark());
    p.start();
    p.core.lib.lock().unwrap().save_now();
    p.start();
    p.core.find_unlisted();
    check("search: a crash at the first start of this version does not end the search for lost clips", made && p.lists(&lost));

    p.empty();
    let _ = fs::create_dir_all(p.root.join("Fortnite"));
    p.add(&ClipMeta { kind: "import".into(), folder: "Fortnite".into(), ..p.put("out", &p.beside.join("out.mp4"), "outside") });
    let hidden = util::data_dir().join("list test away");
    let made = place(&lost, 0, 0) && fs::rename(&p.root, &hidden).is_ok();
    p.start();
    let early = p.core.find_unlisted();
    let waits = p.core.lib.lock().unwrap().search.is_some() && p.get("out").is_some_and(|c| c.folder == "Fortnite");
    let back = fs::rename(&hidden, &p.root).is_ok();
    let found = p.core.find_unlisted();
    check("search: it waits for a clips folder that is away, and clears no folder meanwhile", made && early == 0 && waits && back && found > 0 && p.lists(&lost) && p.get("out").is_some_and(|c| c.folder == "Fortnite") && p.core.lib.lock().unwrap().search.is_none());

    p.empty();
    let (was, now) = (p.root.join("Before.mp4"), p.root.join("Renamed by hand.mp4"));
    let gone = p.root.join("Gone.mp4");
    let made = place(&was, 0, 0) && place(&gone, 0, 0);
    let grow = |at: &Path, by: usize| fs::OpenOptions::new().append(true).open(at).and_then(|mut f| std::io::Write::write_all(&mut f, &vec![0; by])).is_ok();
    let made = made && grow(&gone, 9) && grow(&was, 70_000);
    for (id, at) in [("was", &was), ("gone", &gone)] {
        p.add(&ClipMeta { size: fs::metadata(at).map_or(0, |m| m.len()), ..p.put(id, &p.root.join("x"), "") });
        p.core.lib.lock().unwrap().update(id, |c| c.path = at.to_string_lossy().into_owned());
    }
    let away = util::data_dir().join("Gone for a while.mp4");
    let made = made && fs::rename(&gone, &away).is_ok();
    p.start();
    let set_aside = p.get("gone").is_none();
    let made = made && fs::rename(&p.root, &hidden).is_ok();
    p.start();
    let made = made && fs::rename(&hidden, &p.root).is_ok() && fs::rename(&was, &now).is_ok() && fs::rename(&away, &gone).is_ok();
    p.core.find_unlisted();
    let kept = |id: &str, at: &Path| p.get(id).is_some_and(|c| c.favorite && c.game == "Overwatch" && Path::new(&c.path) == at);
    let listed = p.core.lib.lock().unwrap().clips.iter().filter(|c| crate::core::in_clips_dir(&p.root, &c.path)).count();
    check("search: a clips folder that comes later brings renamed and returned files back to their own clips", made && set_aside && kept("was", &now) && kept("gone", &gone) && listed == 2);

    p.empty();
    p.add(&p.put("a", &p.root.join("a.mp4"), "a"));
    let cut = p.root.join("Cut off.mp4");
    let body = fs::read(&p.video).unwrap_or_default();
    let writer = fs::File::create(&cut).and_then(|mut f| std::io::Write::write_all(&mut f, &body).map(|_| f));
    p.start();
    let note = fs::read_dir(&p.root).ok().and_then(|d| d.flatten().find(|e| e.path() == cut)).and_then(|e| e.metadata().ok()).map(|m| m.len());
    p.core.find_unlisted();
    check(&format!("search: a recording that was never closed is found (its folder says {note:?} bytes)"), writer.is_ok() && p.lists(&cut));
    drop(writer);

    p.empty();
    p.add(&p.put("a", &p.root.join("a.mp4"), "a"));
    let (copied, stranger) = (p.root.join("Copied here.mp4"), p.root.join("Stranger.mp4"));
    let made = place(&copied, 30 * DAY, 0) && place(&stranger, 30 * DAY, 30 * DAY);
    let twin = p.root.join("Backup of clips").join("Listed.mp4");
    let listed = p.root.join("Listed.mp4");
    let made = made && place(&twin, 0, 0) && place(&listed, 0, 0);
    p.add(&ClipMeta { size: fs::metadata(&listed).map_or(0, |m| m.len()), ..p.put("l", &p.root.join("l"), "") });
    p.core.lib.lock().unwrap().update("l", |c| c.path = listed.to_string_lossy().into_owned());
    let kept = crate::cfa::kept_dir().join("Kept long ago.mp4");
    let made = made && place(&kept, 30 * DAY, 30 * DAY);
    let on_its_way = p.root.join("On its way.mp4");
    let made = made && place(&on_its_way, 0, 0);
    let noted = p.core.lib.lock().unwrap().note_moves(&[("l", vec![on_its_way.as_path()])]);
    let (part, lone) = (util::part_beside(&listed), util::part_beside(&p.root.join("Not there.mp4")));
    let made = made && place(&part, 0, 5) && place(&lone, 0, 5) && aged(&part, 5, 5) && aged(&lone, 5, 5);
    #[cfg(windows)]
    let linked = {
        let to = p.beside.join("linked");
        let _ = fs::create_dir_all(&to);
        let link = p.root.join("Link");
        let _ = util::hidden_cmd(Path::new("cmd.exe")).args(["/c", "mklink", "/J"]).arg(&link).arg(&to).stdout(std::process::Stdio::null()).status();
        let at = link.join("In a linked folder.mp4");
        place(&at, 0, 0).then_some(at)
    };
    p.start();
    p.core.find_unlisted();
    check("search: a lost clip that keeps the date of its original is found, an older stranger is not", made && p.lists(&copied) && !p.lists(&stranger));
    check("search: a copy of the clips folder does not list its clips twice", p.lists(&listed) && !p.lists(&twin));
    check("search: whatever is in Glint's own folder is listed, as Glint's", p.lists(&kept) && p.core.lib.lock().unwrap().clips.iter().any(|c| Path::new(&c.path) == kept && !c.is_theirs(&p.root)));
    check("search: a file that a clip is moved to is not listed as another clip", noted.is_ok() && !p.lists(&on_its_way));
    check("search: half a copy goes only while the whole clip is there", !part.exists() && lone.exists());
    #[cfg(windows)]
    check("search: a folder that is a link to another one is a folder", linked.as_ref().is_some_and(|at| p.lists(at)) && p.core.folders().contains(&"Link".to_string()));
    #[cfg(windows)]
    {
        let over_link = linked.unwrap_or_default();
        let real = p.beside.join("linked").join("In a linked folder.mp4");
        let id = |at: &Path| p.core.lib.lock().unwrap().clips.iter().find(|c| Path::new(&c.path) == at).map(|c| c.id.clone()).unwrap_or_default();
        let found = id(&over_link);
        p.core.lib.lock().unwrap().update(&found, |c| c.path = real.to_string_lossy().into_owned());
        p.core.rescan();
        check("search: a rescan does not list a clip again that can also be reached over a link", p.lists(&real) && !p.lists(&over_link));
        let first = p.get(&id(&real)).unwrap_or_default();
        p.add(&ClipMeta { id: "over the link".into(), path: over_link.to_string_lossy().into_owned(), ..first });
        let binned = p.core.bin_clip("over the link");
        check("search: deleting such a second entry leaves the file", binned.is_ok() && p.lists(&real) && real.is_file());
    }
    let _ = fs::remove_file(&kept);
    #[cfg(windows)]
    let _ = fs::remove_dir(p.root.join("Link"));

    p.empty();
    let stage = util::tmp_dir().join("stage");
    let at = p.root.join("Placed.mp4");
    let made = place(&at, 0, 0) && place(&stage.join("abc-Placed.mp4"), 5, 5);
    p.add(&ClipMeta { size: fs::metadata(&at).map_or(0, |m| m.len()), ..p.put("placed", &p.root.join("x"), "") });
    p.core.lib.lock().unwrap().update("placed", |c| c.path = at.to_string_lossy().into_owned());
    let half = stage.join("abd-Half.mp4");
    let made = made && fs::write(&half, "not a video").is_ok() && aged(&half, 3600, 3600);
    p.start();
    p.core.find_unlisted();
    check("search: a finished clip that also got to its folder is not listed twice", made && !stage.join("abc-Placed.mp4").exists() && !crate::cfa::kept_dir().join("Placed.mp4").exists());
    check("search: an unfinished one stays for a day", half.is_file());
    let _ = fs::remove_file(&half);

    p.empty();
    let render = |id: &str| p.root.join(format!(".glint-blur-{id}.mp4"));
    let (cut, color, now) = (render("19ab3f77c1200"), render("19ab3f77c1200.color"), render("19ab3f77c1300"));
    let theirs = p.root.join(".glint-blur-mine.mp4");
    let made = [&cut, &color, &theirs].iter().all(|at| place(at, 0, 5) && aged(at, 5, 5));
    p.start();
    let made = made && place(&now, 0, 0);
    p.core.find_unlisted();
    p.core.rescan();
    check("search: what an earlier Blur render left is removed, one of this run is not", made && !cut.exists() && !color.exists() && now.is_file());
    check("search: an unfinished Blur render is never listed", !p.lists(&cut) && !p.lists(&color) && !p.lists(&now) && p.lists(&theirs));
}

fn others(p: &Place, check: &mut dyn FnMut(&str, bool)) {
    use crate::settings::{Settings, Unread};
    p.empty();
    let file = util::data_dir().join("settings.json");
    let backup = util::beside(&file, ".bak");
    let mine = p.core.settings();
    mine.save();
    let _ = fs::write(&file, vec![0u8; 500]);
    let read = Settings::load();
    check("settings: a damaged file loses no setting", read.clips_dir == mine.clips_dir && read.unread == Unread::No);
    if let Ok(mut all) = serde_json::to_value(&mine) {
        all["blur"]["quality"] = "16".into();
        let _ = (fs::write(&file, all.to_string()), fs::write(&backup, all.to_string()));
    }
    let read = Settings::load();
    check("settings: one value that does not fit loses no other setting", read.unread == Unread::No && read.clips_dir == mine.clips_dir && read.keybinds == mine.keybinds);
    let _ = (fs::write(&file, vec![0u8; 500]), fs::write(&backup, vec![0u8; 500]));
    let read = Settings::load();
    read.save();
    check("settings: defaults are not saved over files that could not be read", read.unread == Unread::Damaged && read.clips_dir == Settings::default().clips_dir && fs::read(&file).ok() == Some(vec![0u8; 500]));
    let _ = fs::remove_file(&file);
    mine.save();
    let _ = fs::remove_file(&file);
    let read = Settings::load();
    check("settings: without the file Glint is as new", read.unread == Unread::No && read.clips_dir == Settings::default().clips_dir);
    mine.save();
    let changed = Settings { ui_zoom: 125, ..mine.clone() };
    let blockers = [&file, &backup].map(|f| util::beside(f, ".tmp"));
    blockers.iter().for_each(|b| drop(fs::create_dir_all(b)));
    changed.save();
    let refused = Settings::is_due() && Settings::load().ui_zoom == mine.ui_zoom;
    blockers.iter().for_each(|b| drop(fs::remove_dir_all(b)));
    changed.save_due(false);
    let waits = Settings::load().ui_zoom == mine.ui_zoom;
    changed.save_due(true);
    check("settings: a save that failed is made up for", refused && waits && !Settings::is_due() && Settings::load().ui_zoom == 125);
    mine.save();
    #[cfg(windows)]
    if mine.autostart == Settings::default().autostart {
        let saved = fs::read(&file).ok();
        let holders = (hold(&file, 0), hold(&backup, 0));
        *p.core.settings.lock().unwrap() = Settings::load();
        let seen = p.core.settings();
        p.core.apply_settings(Settings { ui_zoom: 120, ..seen.clone() });
        let waits = seen.unread == Unread::Held && p.core.settings().unread == Unread::Held;
        let made = holders.0.is_some() && holders.1.is_some();
        drop(holders);
        let kept = fs::read(&file).ok() == saved;
        p.core.apply_settings(Settings { ui_zoom: 130, ..seen });
        let now = p.core.settings();
        let _ = (fs::write(&file, vec![0u8; 500]), fs::write(&backup, vec![0u8; 500]));
        *p.core.settings.lock().unwrap() = Settings::load();
        let seen = p.core.settings();
        for zoom in [110, 140] {
            p.core.apply_settings(Settings { ui_zoom: zoom, ..seen.clone() });
        }
        check("settings: after a damaged file every change is kept, not only the first", seen.unread == Unread::Damaged && p.core.settings().ui_zoom == 140 && Settings::load().ui_zoom == 140);
        p.core.apply_settings(Settings { unread: Unread::No, ..mine.clone() });
        check("settings: what was made from the defaults never replaces settings that were only held", made && waits && kept && now.unread == Unread::No && now.clips_dir == mine.clips_dir && now.ui_zoom == mine.ui_zoom && fs::read(&file).ok() == saved);
    }

    #[cfg(windows)]
    {
        use crate::games::{Game, Games};
        let games = util::data_dir().join("games.json");
        let saved = fs::read(&games).ok();
        let _ = fs::write(&games, serde_json::to_string(&[Game { name: "Celeste".into(), custom_icon: true, ..Default::default() }]).unwrap_or_default());
        let holder = hold(&games, 0);
        let mut list = Games::load();
        list.note("Hades", "");
        list.read_again();
        let made = holder.is_some();
        drop(holder);
        list.note("Terraria", "");
        let kept = Games::load().list.len() == 1;
        list.read_again();
        let names: Vec<String> = Games::load().list.into_iter().map(|g| g.name).collect();
        check(&format!("games: a list that was held keeps the icons the user picked ({names:?})"), made && kept && names == ["Celeste", "Hades", "Terraria"]);
        let _ = match saved {
            Some(text) => fs::write(&games, text),
            None => fs::remove_file(&games),
        };
    }

    let links = util::data_dir().join("links-test.json");
    let one = r#"{"clip":{"id":"x","url":"u","base":"b","created":1,"size":2}}"#;
    let none = crate::share::load_links(&links).is_some_and(|m| m.is_empty());
    let saved = util::write_pair(&links, one);
    let _ = fs::write(&links, "{");
    let damaged = crate::share::load_links(&links).is_some_and(|m| m.contains_key("clip"));
    check("share: a damaged file loses no link", none && saved && damaged);
    #[cfg(windows)]
    {
        let held = (hold(&links, 0), hold(&util::beside(&links, ".bak"), 0));
        check("share: links that cannot be read now are not taken for none", held.0.is_some() && held.1.is_some() && crate::share::load_links(&links).is_none());
    }
    for f in [&links, &util::beside(&links, ".bak"), &util::beside(&links, ".bad")] {
        let _ = fs::remove_file(f);
    }

    let png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    let shot = p.root.join("Shot.png");
    p.add(&ClipMeta { kind: crate::screenshot::KIND.into(), ..p.put("shot", &shot, "the original") });
    let blocker = util::beside(&p.list(), ".tmp");
    let _ = fs::create_dir_all(&blocker);
    let png = crate::screenshot::Edited::File(crate::screenshot::b64_decode(png).unwrap_or_default());
    let refused = crate::screenshot::save_edit(p.core, "shot", &png, true, "");
    let _ = fs::remove_dir_all(&blocker);
    let left = fs::read_dir(&p.root).map_or(0, |d| d.flatten().count());
    check("screenshot: the original stays when the edit cannot be saved in the list", refused.is_err_and(|e| e == library::NOT_SAVED) && p.whole("shot", &shot) && fs::read(&shot).ok().as_deref() == Some(&b"the original"[..]) && left == 1);

    let Some(ffmpeg) = util::find_exe(&p.core.settings().ffmpeg_path, "ffmpeg") else { return };
    let at = p.root.join("Recordings").join("Recording.mp4");
    let _ = fs::create_dir_all(at.parent().unwrap_or(&p.root));
    let _ = fs::copy(&p.video, &at);
    let settled = || {
        let until = std::time::Instant::now() + std::time::Duration::from_secs(40);
        while crate::longrec::at_work() && std::time::Instant::now() < until {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    };
    crate::session::set_ending(true);
    crate::longrec::list(p.core, &ffmpeg, &at, "Recordings", "Overwatch", 1.0, &[0.2, 0.5]);
    crate::session::set_ending(false);
    let id = p.core.lib.lock().unwrap().clips.iter().find(|c| Path::new(&c.path) == at).map(|c| c.id.clone()).unwrap_or_default();
    check("recording: one that ends with Windows is listed with its game", has(&p.list(), &id) && p.get(&id).is_some_and(|c| c.game == "Overwatch" && c.folder == "Recordings"));
    crate::longrec::finish_owed(p.core);
    let chapters = |at: &Path| library::ffprobe_for(&ffmpeg).and_then(|f| util::hidden_cmd(&f).args(["-v", "error", "-show_entries", "chapter=id", "-of", "csv=p=0"]).arg(at).output().ok()).map_or(0, |o| String::from_utf8_lossy(&o.stdout).lines().filter(|l| !l.trim().is_empty()).count());
    // An MP4 has one more, from 0 to the first marker.
    let size = |at: &Path| fs::metadata(at).map_or(0, |m| m.len());
    let owed = util::data_dir().join("recordings.json");
    let n = chapters(&at);
    check(&format!("recording: the next start adds its markers and picture size ({n})"), n == 3 && p.get(&id).is_some_and(|c| c.width > 0 && c.size == size(&at)) && !owed.exists());

    let entry = |at: &Path| p.core.lib.lock().unwrap().clips.iter().find(|c| Path::new(&c.path) == at).cloned();
    let named = at.with_file_name("Overwatch Recording 2026-12-22 10-11-12.mp4");
    let elsewhere = p.root.join("My stuff").join("Overwatch Recording 2026-12-22 10-11-13.mp4");
    for (file, folder) in [(&named, "Recordings"), (&elsewhere, "My stuff")] {
        let _ = fs::create_dir_all(file.parent().unwrap_or(&p.root));
        let _ = fs::copy(&p.video, file);
        crate::longrec::keep_markers(file.to_string_lossy().into_owned(), "Overwatch".into(), || Some(Vec::new()));
        let until = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while !owed.exists() && std::time::Instant::now() < until {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        crate::longrec::list(p.core, &ffmpeg, file, folder, "Overwatch", 1.0, &[]);
    }
    settled();
    let games = [&named, &elsewhere].map(|at| entry(at).unwrap_or_default().game);
    check(&format!("recording: it gets the game that was played, not one from its file name ({games:?})"), games.iter().all(|g| g == "Overwatch") && !owed.exists());

    let second = at.with_file_name("Recording 2.mp4");
    let _ = fs::copy(&p.video, &second);
    crate::longrec::list(p.core, &ffmpeg, &second, "Recordings", "", 1.0, &[0.2, 0.5]);
    let at_once = entry(&second).is_some();
    settled();
    let n = chapters(&second);
    check(&format!("recording: one with markers is listed at once, and then whole ({at_once}, {n})"), at_once && n == 3 && entry(&second).is_some_and(|c| c.width > 0 && c.size == size(&second)) && !owed.exists());
    #[cfg(windows)]
    {
        let third = at.with_file_name("Recording 3.mp4");
        let _ = fs::copy(&p.video, &third);
        let players = [hold(&third, 3), hold(&second, 3)];
        crate::longrec::keep_markers(second.to_string_lossy().into_owned(), String::new(), || Some(vec![0.2, 0.5]));
        crate::longrec::keep_markers(third.to_string_lossy().into_owned(), String::new(), || Some(Vec::new()));
        let noted = || fs::read_to_string(&owed).is_ok_and(|t| t.contains("Recording 2.mp4") && t.contains("Recording 3.mp4"));
        let until = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while !noted() && std::time::Instant::now() < until {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        let core = p.core.clone();
        let start = std::thread::spawn(move || crate::longrec::finish_owed(&core));
        std::thread::sleep(std::time::Duration::from_millis(300));
        crate::longrec::list(p.core, &ffmpeg, &third, "Recordings", "", 1.0, &[0.3]);
        settled();
        let _ = start.join();
        check("recording: the start does not drop the markers of one that ended meanwhile", noted());
        let there = entry(&third).is_some() && has(&p.list(), &entry(&third).unwrap_or_default().id) && owed.exists();
        drop(players);
        crate::longrec::finish_owed(p.core);
        let n = chapters(&third);
        check(&format!("recording: markers that cannot be written now are kept for the next start ({n})"), there && n == 2 && entry(&third).is_some_and(|c| c.size == size(&third)) && !owed.exists());

        let unread = at.with_file_name("Unread.mp4");
        let _ = fs::copy(&p.video, &unread);
        let busy = hold(&unread, 0);
        crate::longrec::list(p.core, &ffmpeg, &unread, "Recordings", "Overwatch", 60.0, &[]);
        settled();
        let there = entry(&unread).is_some_and(|c| c.game == "Overwatch");
        drop(busy);
        crate::longrec::finish_owed(p.core);
        check("recording: one without markers that cannot be read when it ends is listed too", there && entry(&unread).is_some_and(|c| c.game == "Overwatch" && c.width > 0) && !owed.exists());

        use std::os::windows::fs::OpenOptionsExt;
        let long = at.with_file_name("Recording 4.mp4");
        let made = util::hidden_cmd(&ffmpeg).args(["-v", "error", "-y", "-stream_loop", "4000", "-i"]).arg(&p.video).args(["-map", "0", "-c", "copy", "-movflags", "+frag_keyframe+empty_moov+default_base_moof"]).arg(&long).status().is_ok_and(|s| s.success());
        crate::longrec::list(p.core, &ffmpeg, &long, "Recordings", "", 1.0, &[]);
        settled();
        let id = entry(&long).unwrap_or_default().id;
        let until = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while crate::import::thumb_pending(&id) && std::time::Instant::now() < until {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        crate::longrec::list(p.core, &ffmpeg, &long, "Recordings", "", 1.0, &[0.2, 0.5]);
        while !crate::longrec::copying(&id) && std::time::Instant::now() < until {
            std::thread::sleep(std::time::Duration::from_millis(1));
        }
        // Until ffmpeg has the file open.
        while crate::longrec::copying(&id) && fs::File::options().read(true).access_mode(0x10000 | 0x80000000).open(&long).is_ok() {
            std::thread::sleep(std::time::Duration::from_millis(1));
        }
        let during = crate::longrec::copying(&id);
        let renamed = p.core.rename_clip(&id, "Named while it was copied");
        settled();
        let now = long.with_file_name("Named while it was copied.mp4");
        let n = chapters(&now);
        check(&format!("recording: it can be renamed while its markers are added, and still gets them ({} MB, {during}, {n}, {:?})", size(&now) / 1_000_000, renamed.as_ref().err()), made && during && renamed.is_ok() && n == 3 && !long.exists() && entry(&now).is_some_and(|c| c.id == id && c.size == size(&now)) && !owed.exists());
        let binned = p.core.bin_clip(&id);
        check("recording: it can be deleted after that", binned.is_ok() && !now.exists());
    }

    p.empty();
    let _ = fs::create_dir_all(at.parent().unwrap_or(&p.root));
    let _ = fs::write(&at, "no video can be read here");
    crate::longrec::list(p.core, &ffmpeg, &at, "Recordings", "Overwatch", 1.0, &[0.2, 0.5]);
    settled();
    let kept = entry(&at).is_some_and(|c| c.game == "Overwatch") && owed.exists();
    let hidden = p.beside.join("Recording.mp4");
    let _ = (fs::remove_file(&at), fs::copy(&p.video, &hidden));
    let id = entry(&at).unwrap_or_default().id;
    p.core.lib.lock().unwrap().update(&id, |c| c.size = size(&hidden));
    p.start();
    crate::longrec::finish_owed(p.core);
    let waits = entry(&at).is_none() && owed.exists();
    let _ = fs::rename(&hidden, &at);
    p.start();
    crate::longrec::finish_owed(p.core);
    let n = chapters(&at);
    check(&format!("recording: markers wait for a file that cannot be read, or is away at the start ({kept}, {waits}, {n})"), kept && waits && n == 3 && entry(&at).is_some_and(|c| c.width > 0 && c.game == "Overwatch") && !owed.exists());

    p.empty();
    p.add(&p.put("first", &p.root.join("first.mp4"), "x"));
    let _ = fs::write(p.mark(), (util::unix_ms() - 60_000).to_string());
    let _ = fs::create_dir_all(at.parent().unwrap_or(&p.root));
    let _ = fs::copy(&p.video, &at);
    crate::longrec::keep_markers(at.to_string_lossy().into_owned(), "Overwatch".into(), || Some(vec![0.2, 0.5]));
    let until = std::time::Instant::now() + std::time::Duration::from_secs(10);
    while !owed.exists() && std::time::Instant::now() < until {
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    let early = {
        crate::longrec::finish_owed(p.core);
        owed.exists()
    };
    p.start();
    let found = p.core.find_unlisted();
    crate::longrec::finish_owed(p.core);
    let n = chapters(&at);
    check(&format!("recording: after a crash it has the markers and the game that were known ({early}, {found}, {n})"), early && found > 0 && n == 3 && entry(&at).is_some_and(|c| c.game == "Overwatch") && !owed.exists());

    #[cfg(windows)]
    for (mine, want) in [(None, "Overwatch"), (Some("Celeste"), "Celeste")] {
        p.empty();
        p.add(&p.put("first", &p.root.join("first.mp4"), "x"));
        let _ = fs::write(p.mark(), (util::unix_ms() - 60_000).to_string());
        let _ = fs::create_dir_all(at.parent().unwrap_or(&p.root));
        let _ = fs::copy(&p.video, &at);
        crate::longrec::keep_markers(at.to_string_lossy().into_owned(), "Overwatch".into(), || Some(vec![0.2, 0.5]));
        let until = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while !owed.exists() && std::time::Instant::now() < until {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        p.start();
        p.core.find_unlisted();
        let id = entry(&at).unwrap_or_default().id;
        let player = hold(&at, 3);
        crate::longrec::finish_owed(p.core);
        drop(player);
        let waits = owed.exists();
        if let Some(game) = mine {
            p.core.lib.lock().unwrap().update(&id, |c| c.game = game.into());
        }
        let renamed = p.core.rename_clip(&id, "Best round").is_ok();
        p.start();
        crate::longrec::finish_owed(p.core);
        let clip = p.get(&id).unwrap_or_default();
        let n = chapters(Path::new(&clip.path));
        check(&format!("recording: one found after a crash can be renamed before its markers are in ({waits}, {renamed}, {n}, {})", clip.game), waits && renamed && n == 3 && clip.game == want && clip.title == "Best round" && !owed.exists());
    }

    p.empty();
    let _ = fs::create_dir_all(at.parent().unwrap_or(&p.root));
    let _ = fs::copy(&p.video, &at);
    crate::session::set_ending(true);
    crate::longrec::list(p.core, &ffmpeg, &at, "Recordings", "Overwatch", 1.0, &[0.2, 0.5]);
    crate::session::set_ending(false);
    let waits = owed.exists();
    let id = entry(&at).unwrap_or_default().id;
    p.core.lib.lock().unwrap().remove(&id);
    p.add(&ClipMeta { id: "cut".into(), path: at.to_string_lossy().into_owned(), game: "Mine".into(), size: size(&at), kind: "edit".into(), ..Default::default() });
    crate::longrec::finish_owed(p.core);
    let n = chapters(&at);
    check(&format!("recording: an edit that replaced it does not get its markers or game ({waits}, {n})"), waits && n == 0 && p.get("cut").is_some_and(|c| c.game == "Mine") && !owed.exists());
}
