//! Glint 2.7.1 and older note no trial when they install an update, so the new version starts one itself.
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

/// Every file of the release zip (release.ps1). A name missing here leaves its `.old` file behind.
pub const SHIPPED: [&str; 4] = ["Glint.exe", "WebView2Loader.dll", "GlintSetup.exe", "THIRD_PARTY_LICENSES.txt"];
/// Files of the zip that Glint runs without: an antivirus program that blocks one of these does not
/// stop the update.
pub const OPTIONAL: [&str; 2] = ["GlintSetup.exe", "THIRD_PARTY_LICENSES.txt"];
const PROGRAM: &str = "Glint.exe";
pub const STATE: &str = "update-trial.json";

const BAD_ENDS: u32 = 3;
const SETTLED_SECS: u64 = 60;
const HEALTHY_SECS: u64 = 5 * 60;
/// The clock is set a little now and then, and the time of the last boot is counted back from it.
const BOOT_SLACK_SECS: u64 = 10;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Swap,
    Trial,
    Undo,
    Undone,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Trial {
    pub from: String,
    pub to: String,
    pub phase: Phase,
    pub kept: BTreeMap<String, u64>,
    pub bad: u32,
    pub power_cut: bool,
    pub run: Option<Run>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct Run {
    pub pid: u32,
    pub boot: u64,
    pub ready: bool,
    pub settled: bool,
    pub crashed: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum End {
    Bad(&'static str),
    PowerCut,
    Stopped,
}

pub fn last_end(run: &Run, boot: u64) -> End {
    if run.crashed {
        End::Bad("it crashed")
    } else if run.boot.abs_diff(boot) > BOOT_SLACK_SECS {
        End::PowerCut
    } else if run.settled {
        End::Stopped
    } else if run.ready {
        End::Bad("it ended in its first minute, or while its window did not answer")
    } else {
        End::Bad("it ended before it was ready")
    }
}

#[derive(Clone, Debug, Default)]
pub struct Start {
    pub me: String,
    pub pid: u32,
    pub boot: u64,
    pub second_copy: bool,
    pub updated: bool,
    pub from: String,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Saved {
    Nothing,
    Damaged,
    Held,
    Is(Trial),
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Files {
    pub now: BTreeMap<String, u64>,
    pub old: BTreeMap<String, u64>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Plan {
    LeaveAlone,
    Over(Option<String>),
    FinishSwapBack(Trial),
    Watch(Trial),
    PutBack(Trial),
}

pub fn plan(saved: Saved, files: &Files, s: &Start) -> Plan {
    if s.second_copy {
        return Plan::LeaveAlone;
    }
    let run = Some(Run { pid: s.pid, boot: s.boot, ..Default::default() });
    match saved {
        Saved::Held => return Plan::LeaveAlone,
        Saved::Is(mut t) if t.to == s.me && t.phase != Phase::Undone => {
            if !can_undo(&t, files) {
                return Plan::Over(None);
            }
            if t.phase == Phase::Undo {
                return Plan::PutBack(t);
            }
            t.phase = Phase::Trial;
            match t.run.as_ref().map(|r| last_end(r, s.boot)) {
                Some(End::Bad(_)) => t.bad += 1,
                Some(End::PowerCut) if !t.power_cut => {
                    t.power_cut = true;
                    t.bad += 1;
                }
                _ => {}
            }
            if t.bad >= BAD_ENDS {
                t.run = None;
                return Plan::PutBack(t);
            }
            t.run = run;
            return Plan::Watch(t);
        }
        Saved::Is(t) if t.from == s.me && matches!(t.phase, Phase::Undo | Phase::Undone) => return Plan::Over(Some(t.to)),
        Saved::Is(t) if t.from == s.me && t.phase == Phase::Swap => return Plan::FinishSwapBack(t),
        _ => {}
    }
    if s.updated && files.old.contains_key(PROGRAM) {
        return Plan::Watch(Trial { from: s.from.clone(), to: s.me.clone(), phase: Phase::Trial, kept: files.old.clone(), bad: 0, power_cut: false, run });
    }
    Plan::Over(None)
}

fn can_undo(t: &Trial, files: &Files) -> bool {
    t.kept.get(PROGRAM).is_some_and(|size| *size > 0)
        && t.kept.iter().filter(|(name, _)| !OPTIONAL.contains(&name.as_str())).all(|(name, size)| {
            let back_already = t.phase == Phase::Undo && !files.old.contains_key(name) && files.now.get(name) == Some(size);
            files.old.get(name) == Some(size) || back_already
        })
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Page {
    NoWindow,
    Expected,
    Answers,
    Silent,
}

pub fn judge(run: &mut Run, up_secs: u64, page: Page) -> bool {
    let fine = matches!(page, Page::NoWindow | Page::Answers) || page == Page::Expected && up_secs >= SETTLED_SECS;
    run.ready |= fine;
    run.settled = fine && up_secs >= SETTLED_SECS;
    fine && up_secs >= HEALTHY_SECS
}

fn beside(dir: &Path, name: &str, suffix: &str) -> PathBuf {
    dir.join(format!("{name}.{suffix}"))
}

fn sizes(dir: &Path) -> Files {
    let of = |suffix: &str| {
        let size = |name: &str| fs::metadata(dir.join(format!("{name}{suffix}"))).ok().filter(|m| m.is_file()).map(|m| m.len());
        SHIPPED.iter().filter_map(|name| Some((name.to_string(), size(name)?))).collect()
    };
    Files { now: of(""), old: of(".old") }
}

pub fn read(dir: &Path) -> Saved {
    let file = dir.join(STATE);
    let mut got = fs::read(&file);
    for _ in 0..5 {
        if got.as_ref().map_or_else(|e| e.kind() == io::ErrorKind::NotFound, |_| true) {
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
        got = fs::read(&file);
    }
    match got {
        Ok(bytes) => serde_json::from_slice(&bytes).map_or(Saved::Damaged, Saved::Is),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Saved::Nothing,
        Err(_) => Saved::Held,
    }
}

pub fn run_of(dir: &Path) -> Option<u32> {
    match read(dir) {
        Saved::Is(t) => t.run.map(|r| r.pid),
        _ => None,
    }
}

fn write(dir: &Path, t: &Trial) -> io::Result<()> {
    let (file, tmp) = (dir.join(STATE), beside(dir, STATE, "tmp"));
    let mut out = fs::File::create(&tmp)?;
    io::Write::write_all(&mut out, &serde_json::to_vec_pretty(t)?)?;
    out.sync_all()?;
    drop(out);
    patiently(|| rename(&tmp, &file)).inspect_err(|_| {
        let _ = fs::remove_file(&tmp);
    })
}

fn forget(dir: &Path) {
    let _ = fs::remove_file(dir.join(STATE));
}

fn rename(from: impl AsRef<Path>, to: impl AsRef<Path>) -> io::Result<()> {
    #[cfg(test)]
    tests::power_can_go();
    fs::rename(from, to)
}

/// Tries for a while: an antivirus program that is still reading a new file keeps its name taken.
fn patiently(mut step: impl FnMut() -> io::Result<()>) -> io::Result<()> {
    let mut done = step();
    for _ in 0..if cfg!(windows) { 9 } else { 0 } {
        if done.is_ok() {
            break;
        }
        std::thread::sleep(Duration::from_millis(300));
        done = step();
    }
    done
}

static TURN: Mutex<()> = Mutex::new(());

#[derive(Default)]
pub struct Swapped {
    pairs: Vec<(PathBuf, PathBuf)>,
    before: Option<Trial>,
}

pub fn swap_in(files: &[PathBuf], dir: &Path, from: &str, to: &str) -> Result<Swapped, String> {
    let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
    let names = write_beside(files, dir)?;
    let there = sizes(dir);
    let before = match read(dir) {
        Saved::Is(t) if t.to == from && t.phase == Phase::Trial && can_undo(&t, &there) => Some(t),
        _ => None,
    };
    let trusted = before.is_some();
    let good = |name: &str| trusted && there.old.contains_key(name);
    let mut kept = BTreeMap::new();
    for (name, size) in &there.now {
        if good(name) {
            kept.insert(name.clone(), there.old[name]);
        } else if names.contains(name) {
            kept.insert(name.clone(), *size);
        }
    }
    let trial = Trial { from: before.as_ref().map_or(from, |t| &t.from).into(), to: to.into(), phase: Phase::Swap, kept, bad: 0, power_cut: false, run: None };
    if let Err(e) = write(dir, &trial) {
        crate::util::log(&format!("update: {STATE} could not be written: {e}"));
    }
    let mut done = Swapped { pairs: Vec::new(), before };
    for name in &names {
        let (target, new) = (dir.join(name), beside(dir, name, "new"));
        let aside = beside(dir, name, if good(name) { "prev" } else { "old" });
        let had = target.exists();
        let step = (|| {
            if had {
                let _ = fs::remove_file(&aside);
                rename(&target, &aside)?;
            }
            patiently(|| rename(&new, &target)).inspect_err(|_| {
                if had {
                    put_back(&[(target.clone(), aside.clone())]);
                }
            })
        })();
        match step {
            Ok(()) if had => done.pairs.push((target, aside)),
            Ok(()) => {}
            Err(e) if OPTIONAL.contains(&name.as_str()) => crate::util::log(&format!("update: goes on without the new {name}: {e}")),
            Err(e) => {
                take_back_now(dir, done);
                return Err(format!("Could not replace {name}: {e}"));
            }
        }
    }
    remove_all(dir, "new");
    Ok(done)
}

fn write_beside(files: &[PathBuf], dir: &Path) -> Result<Vec<String>, String> {
    let mut names = Vec::new();
    for src in files {
        let Some(name) = src.file_name().map(|n| n.to_string_lossy().into_owned()) else { continue };
        match copy_flushed(src, &beside(dir, &name, "new")) {
            Ok(()) => names.push(name),
            Err(e) if OPTIONAL.contains(&name.as_str()) => crate::util::log(&format!("update: goes on without the new {name}: {e}")),
            Err(e) => {
                remove_all(dir, "new");
                return Err(format!("Could not replace {name}: {e}"));
            }
        }
    }
    names.sort_by_key(|n| n == PROGRAM);
    Ok(names)
}

/// Like `fs::copy`, but the file is on the disk when it returns, so a power cut right after an
/// update does not leave a damaged Glint.exe.
fn copy_flushed(from: &Path, to: &Path) -> io::Result<()> {
    let (mut from, mut to) = (fs::File::open(from)?, fs::File::create(to)?);
    io::copy(&mut from, &mut to)?;
    to.sync_all()
}

fn put_back(pairs: &[(PathBuf, PathBuf)]) {
    for (target, aside) in pairs.iter().rev() {
        if let Err(e) = patiently(|| rename(aside, target)) {
            crate::util::log(&format!("update: could not put {} back: {e}", target.display()));
        }
    }
}

pub fn take_back(dir: &Path, swapped: Swapped) {
    let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
    take_back_now(dir, swapped);
}

fn take_back_now(dir: &Path, swapped: Swapped) {
    put_back(&swapped.pairs);
    remove_all(dir, "new");
    match &swapped.before {
        Some(t) if write(dir, t).is_ok() => {}
        _ => forget(dir),
    }
}

fn remove_all(dir: &Path, suffix: &str) {
    for name in SHIPPED {
        let _ = fs::remove_file(beside(dir, name, suffix));
    }
}

/// Removes the replaced files of the last update, or puts one back whose new file is gone (an
/// antivirus program took it). Any other `.old` file in the folder is the player's.
pub fn tidy(dir: &Path) {
    remove_all(dir, "new");
    remove_all(dir, "prev");
    for name in SHIPPED {
        let old = beside(dir, name, "old");
        if !old.is_file() {
            continue;
        }
        let target = dir.join(name);
        let _ = if target.exists() { fs::remove_file(&old) } else { rename(&old, &target) };
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum Started {
    Normal(Option<String>),
    Watched,
    LeftAlone,
    WentBack,
}

pub fn start(dir: &Path, s: &Start, skip: &mut dyn FnMut(Option<&str>), start_old: &mut dyn FnMut() -> io::Result<()>) -> Started {
    let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
    let saved = read(dir);
    let before = match &saved {
        Saved::Is(t) if t.to == s.me => t.run.clone(),
        Saved::Damaged => {
            crate::util::log(&format!("update: {STATE} is damaged, so nothing is undone because of it"));
            None
        }
        _ => None,
    };
    let note = |t: &Trial| {
        if let Some(End::Bad(why)) = before.as_ref().map(|r| last_end(r, s.boot)) {
            crate::util::log(&format!("update: the last run of Glint {} ended badly ({why}): {} of {BAD_ENDS} before the version before comes back", t.to, t.bad));
        }
    };
    match plan(saved, &sizes(dir), s) {
        Plan::LeaveAlone => Started::LeftAlone,
        Plan::Over(undone) => {
            forget(dir);
            Started::Normal(undone)
        }
        Plan::FinishSwapBack(t) => {
            crate::util::log(&format!("update: the change to Glint {} was cut off; Glint {} goes on", t.to, s.me));
            let _ = swap_back(dir, t.kept.iter().filter(|(name, _)| *name != PROGRAM));
            forget(dir);
            Started::Normal(None)
        }
        Plan::Watch(t) => {
            note(&t);
            remove_all(dir, "prev");
            remove_all(dir, "new");
            match write(dir, &t) {
                Ok(()) => Started::Watched,
                Err(e) => {
                    crate::util::log(&format!("update: {STATE} could not be written, so this start is not counted: {e}"));
                    Started::LeftAlone
                }
            }
        }
        Plan::PutBack(mut t) => {
            note(&t);
            skip(Some(&t.to));
            match go_back(dir, &mut t, start_old) {
                Ok(()) => {
                    crate::util::log(&format!("update: Glint {} ended badly {BAD_ENDS} times in a row right after the update, so {} is back and {} is not installed by itself again", t.to, named(&t.from), t.to));
                    Started::WentBack
                }
                Err(e) => {
                    crate::util::log(&format!("update: Glint {} ended badly {BAD_ENDS} times in a row, but the version before could not be put back: {e}", t.to));
                    skip(None);
                    let again = Trial { phase: Phase::Trial, bad: 0, run: Some(Run { pid: s.pid, boot: s.boot, ..Default::default() }), ..t };
                    if write(dir, &again).is_ok() { Started::Watched } else { Started::LeftAlone }
                }
            }
        }
    }
}

fn named(from: &str) -> String {
    if from.is_empty() { "the version before".into() } else { format!("Glint {from}") }
}

fn go_back(dir: &Path, t: &mut Trial, start_old: &mut dyn FnMut() -> io::Result<()>) -> Result<(), String> {
    t.phase = Phase::Undo;
    write(dir, t).map_err(|e| format!("{STATE}: {e}"))?;
    let moved = swap_back(dir, t.kept.iter())?;
    if let Err(e) = start_old() {
        swap_forth(dir, &moved);
        return Err(format!("it does not start: {e}"));
    }
    // Every Glint removes `<name>.old` when it starts, also one without this code.
    for name in &moved {
        let _ = rename(beside(dir, name, "prev"), beside(dir, name, "old"));
    }
    t.phase = Phase::Undone;
    if reads_this(&t.from) {
        let _ = write(dir, t);
    } else {
        forget(dir);
    }
    Ok(())
}

/// Glint 2.7.1 and older do not know the state file and would leave it there.
fn reads_this(version: &str) -> bool {
    let parts: Vec<u32> = version.split('.').map(|p| p.parse().unwrap_or(0)).collect();
    parts > vec![2, 7, 1]
}

fn swap_back<'a>(dir: &Path, kept: impl Iterator<Item = (&'a String, &'a u64)>) -> Result<Vec<String>, String> {
    let there = sizes(dir);
    let (mut names, back_already): (Vec<String>, Vec<String>) = kept.map(|(name, _)| name.clone()).partition(|name| there.old.contains_key(name));
    names.sort_by_key(|n| n == PROGRAM);
    let mut moved: Vec<String> = back_already.into_iter().filter(|name| beside(dir, name, "prev").is_file()).collect();
    for name in names {
        let (target, old, prev) = (dir.join(&name), beside(dir, &name, "old"), beside(dir, &name, "prev"));
        let step = (|| {
            if target.exists() {
                let _ = fs::remove_file(&prev);
                patiently(|| rename(&target, &prev))?;
            }
            patiently(|| rename(&old, &target)).inspect_err(|_| {
                let _ = rename(&prev, &target);
            })
        })();
        if let Err(e) = step {
            swap_forth(dir, &moved);
            return Err(format!("{name}: {e}"));
        }
        moved.push(name);
    }
    Ok(moved)
}

fn swap_forth(dir: &Path, moved: &[String]) {
    for name in moved.iter().rev() {
        let (target, prev) = (dir.join(name), beside(dir, name, "prev"));
        if prev.is_file() && patiently(|| rename(&target, beside(dir, name, "old"))).is_ok() {
            put_back(&[(target, prev)]);
        }
    }
}

fn with_run(dir: &Path, pid: u32, change: impl FnOnce(&mut Trial) -> bool) -> bool {
    let Saved::Is(mut t) = read(dir) else { return false };
    if t.phase != Phase::Trial || t.run.as_ref().is_none_or(|r| r.pid != pid) {
        return false;
    }
    let was = t.clone();
    if change(&mut t) {
        tidy(dir);
        forget(dir);
        return true;
    }
    if t != was {
        let _ = write(dir, &t);
    }
    false
}

pub fn look(dir: &Path, pid: u32, up_secs: u64, page: Page) -> bool {
    let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
    let over = with_run(dir, pid, |t| t.run.as_mut().is_some_and(|r| judge(r, up_secs, page)));
    if over {
        crate::util::log("update: the new version runs well; the files of the version before are removed");
    }
    over || !matches!(read(dir), Saved::Is(_) | Saved::Held)
}

pub fn closed(dir: &Path, pid: u32, by_windows: bool) {
    let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
    with_run(dir, pid, |t| t.run.take().is_some_and(|r| r.ready) && !by_windows);
}

// The dying thread may hold the lock, so this must not wait for it.
pub fn crashed(dir: &Path, pid: u32) {
    let Ok(_turn) = TURN.try_lock() else { return };
    with_run(dir, pid, |t| {
        if let Some(r) = t.run.as_mut() {
            r.crashed = true;
        }
        false
    });
}

pub mod check {
    use super::*;

    pub(super) const NAMES: [&str; 2] = [PROGRAM, "WebView2Loader.dll"];

    pub(super) struct Pc {
        pub(super) dir: PathBuf,
        boot: u64,
        pid: u32,
        skipped: Option<String>,
        offered: Option<String>,
        old_starts: bool,
    }

    impl Pc {
        pub(super) fn new(root: &Path, name: &str, version: &str) -> Self {
            let dir = root.join(name);
            let _ = fs::remove_dir_all(&dir);
            let _ = fs::create_dir_all(&dir);
            for file in NAMES {
                let _ = fs::write(dir.join(file), Self::content(version));
            }
            Pc { dir, boot: 1000, pid: 100, skipped: None, offered: None, old_starts: true }
        }

        fn content(version: &str) -> String {
            format!("{version}{}", "x".repeat(version.replace('.', "").parse().unwrap_or(0)))
        }

        pub(super) fn version_of(&self, name: &str) -> String {
            fs::read_to_string(self.dir.join(name)).unwrap_or_default().trim_end_matches('x').to_string()
        }

        pub(super) fn is(&self, version: &str) -> bool {
            NAMES.iter().all(|n| self.version_of(n) == version)
        }

        pub(super) fn only_program_files(&self) -> bool {
            fs::read_dir(&self.dir).is_ok_and(|d| d.flatten().all(|e| NAMES.contains(&e.file_name().to_string_lossy().as_ref())))
        }

        fn new_files(&self, version: &str) -> Vec<PathBuf> {
            let work = self.dir.with_extension("download");
            let _ = fs::create_dir_all(&work);
            NAMES.iter().map(|n| (work.join(n), fs::write(work.join(n), Self::content(version))).0).collect()
        }

        /// What Glint 2.7.1 and older do: rename and copy, no state file.
        fn update_the_old_way(&mut self, version: &str) {
            for src in self.new_files(version) {
                let target = self.dir.join(src.file_name().unwrap_or_default());
                let _ = fs::rename(&target, target.with_file_name(format!("{}.old", target.file_name().unwrap_or_default().to_string_lossy())));
                let _ = fs::copy(&src, &target);
            }
            self.offered = Some(version.into());
        }

        pub(super) fn update(&mut self, version: &str) -> Option<Swapped> {
            let from = self.version_of(PROGRAM);
            let done = swap_in(&self.new_files(version), &self.dir, &from, version).ok();
            self.offered = Some(version.into());
            done
        }

        fn facts(&self) -> Start {
            let me = self.version_of(PROGRAM);
            Start { updated: self.offered.as_deref() == Some(me.as_str()), me, pid: self.pid, boot: self.boot, second_copy: false, from: String::new() }
        }

        pub(super) fn start(&mut self) -> Started {
            self.pid += 1;
            let facts = self.facts();
            if !reads_this(&facts.me) {
                tidy(&self.dir);
                return Started::Normal(None);
            }
            let (mut skipped, starts) = (self.skipped.clone(), self.old_starts);
            let got = start(&self.dir, &facts, &mut |v| skipped = v.map(Into::into), &mut || if starts { Ok(()) } else { Err(io::Error::other("blocked")) });
            self.skipped = skipped;
            match got {
                Started::WentBack => {
                    self.start();
                }
                Started::Normal(_) => tidy(&self.dir),
                _ => {}
            }
            got
        }

        fn up(&self, secs: u64, page: Page) -> bool {
            look(&self.dir, self.pid, secs, page)
        }
        fn quit(&self) {
            closed(&self.dir, self.pid, false);
        }
        fn windows_ends(&mut self) {
            closed(&self.dir, self.pid, true);
            self.boot += 500;
        }
        fn power_cut(&mut self) {
            self.boot += 500;
        }
        pub(super) fn crash(&self) {
            crashed(&self.dir, self.pid);
        }
        fn killed(&self) {}
    }

    pub(super) fn updated(root: &Path, name: &str, old_way: bool) -> Pc {
        let mut pc = Pc::new(root, name, if old_way { "2.7.1" } else { "2.7.2" });
        if old_way {
            pc.update_the_old_way("2.8.0");
        } else {
            pc.update("2.8.0");
        }
        pc
    }

    pub fn cases(root: &Path) -> Vec<(&'static str, bool)> {
        let mut all: Vec<(&'static str, bool)> = Vec::new();
        let mut check = |name, ok| all.push((name, ok));

        for (old_way, name) in [(false, "three crashes right after the update bring the version before back"), (true, "the same when the version before is 2.7.1, which knows no trial")] {
            let mut pc = updated(root, "crashes", old_way);
            let mut kept = true;
            for _ in 0..3 {
                kept &= pc.start() == Started::Watched && pc.is("2.8.0");
                pc.crash();
            }
            let back = pc.start() == Started::WentBack;
            check(name, kept && back && pc.is(if old_way { "2.7.1" } else { "2.7.2" }) && pc.skipped.as_deref() == Some("2.8.0") && pc.only_program_files());
            check("  and it stays back at the next starts", pc.start() == Started::Normal(None) && pc.start() == Started::Normal(None) && pc.only_program_files());
        }
        check("a version killed while it starts counts like a crash", {
            let mut pc = updated(root, "antivirus", false);
            for _ in 0..3 {
                pc.start();
                pc.killed();
            }
            pc.start() == Started::WentBack && pc.is("2.7.2")
        });
        check("a window that never answers, ended three times by the player, counts too", {
            let mut pc = updated(root, "frozen", false);
            for _ in 0..3 {
                pc.start();
                pc.up(90, Page::Silent);
                pc.killed();
            }
            pc.start() == Started::WentBack
        });
        check("two crashes are not enough", {
            let mut pc = updated(root, "two", false);
            for _ in 0..2 {
                pc.start();
                pc.crash();
            }
            pc.start() == Started::Watched && pc.is("2.8.0")
        });
        check("a normal exit between crashes ends the trial and removes the old files", {
            let mut pc = updated(root, "exit", false);
            for _ in 0..2 {
                pc.start();
                pc.crash();
            }
            pc.start();
            pc.up(4, Page::NoWindow);
            pc.quit();
            let clean = pc.only_program_files();
            for _ in 0..4 {
                pc.start();
                pc.crash();
            }
            clean && pc.start() == Started::Normal(None) && pc.is("2.8.0")
        });
        check("an exit before the start was complete proves nothing and counts nothing", {
            let mut pc = updated(root, "early-exit", false);
            for _ in 0..6 {
                pc.start();
                pc.quit();
            }
            pc.start() == Started::Watched && pc.is("2.8.0") && !pc.only_program_files()
        });
        check("five good minutes end the trial and remove the old files", {
            let mut pc = updated(root, "healthy", false);
            pc.start();
            !pc.up(4, Page::Expected) && !pc.up(100, Page::Answers) && !pc.up(400, Page::Silent) && !pc.only_program_files() && pc.up(430, Page::Answers) && pc.only_program_files() && pc.is("2.8.0")
        });
        check("Windows shutting down or restarting never counts", {
            let mut pc = updated(root, "shutdown", false);
            for i in 0..8 {
                pc.start();
                if i > 3 {
                    pc.up(100, Page::NoWindow);
                }
                pc.windows_ends();
            }
            pc.start() == Started::Watched && pc.is("2.8.0") && !pc.only_program_files()
        });
        check("power cuts count once, however many there are", {
            let mut pc = updated(root, "power", false);
            for _ in 0..6 {
                pc.start();
                pc.power_cut();
            }
            let held = pc.start() == Started::Watched;
            pc.crash();
            held && pc.start() == Started::Watched && pc.is("2.8.0")
        });
        check("ended by the player after a good minute does not count", {
            let mut pc = updated(root, "player", false);
            for _ in 0..6 {
                pc.start();
                pc.up(70, Page::Answers);
                pc.killed();
            }
            pc.start() == Started::Watched && pc.is("2.8.0")
        });
        check("opening Glint again while it runs counts nothing", {
            let mut pc = updated(root, "second-copy", false);
            pc.start();
            let before = read(&pc.dir);
            let other = Start { second_copy: true, pid: 999, ..pc.facts() };
            let left = (0..5).all(|_| start(&pc.dir, &other, &mut |_| {}, &mut || Ok(())) == Started::LeftAlone);
            left && read(&pc.dir) == before
        });

        check("a power cut before Glint.exe was replaced leaves the whole old version", {
            let mut pc = Pc::new(root, "cut-early", "2.7.2");
            let files = pc.new_files("2.8.0");
            let _ = write_beside(&files, &pc.dir);
            let kept = sizes(&pc.dir).now;
            let _ = write(&pc.dir, &Trial { from: "2.7.2".into(), to: "2.8.0".into(), phase: Phase::Swap, kept, bad: 0, power_cut: false, run: None });
            let dll = pc.dir.join(NAMES[1]);
            let _ = fs::rename(&dll, beside(&pc.dir, NAMES[1], "old")).and_then(|_| fs::rename(beside(&pc.dir, NAMES[1], "new"), &dll));
            let mixed = !pc.is("2.7.2") && pc.version_of(PROGRAM) == "2.7.2";
            mixed && pc.start() == Started::Normal(None) && pc.is("2.7.2") && pc.only_program_files()
        });
        check("a power cut after Glint.exe was replaced starts the trial", {
            let mut pc = updated(root, "cut-late", false);
            pc.power_cut();
            pc.start() == Started::Watched && matches!(read(&pc.dir), Saved::Is(t) if t.bad == 0 && t.phase == Phase::Trial)
        });
        check("a power cut in the middle of the undo: the next start finishes it", {
            let mut pc = updated(root, "cut-undo", false);
            pc.start();
            if let Saved::Is(mut t) = read(&pc.dir) {
                (t.phase, t.run) = (Phase::Undo, None);
                let _ = write(&pc.dir, &t);
                let _ = swap_back(&pc.dir, t.kept.iter().filter(|(n, _)| *n != PROGRAM));
            }
            pc.power_cut();
            pc.start() == Started::WentBack && pc.is("2.7.2") && pc.only_program_files()
        });

        check("a second update during the trial keeps the last version that ran well", {
            let mut pc = updated(root, "second", false);
            pc.start();
            pc.up(210, Page::NoWindow);
            let done = pc.update("2.8.1").is_some();
            pc.quit();
            let mut watched = done && pc.is("2.8.1");
            for _ in 0..3 {
                watched &= pc.start() == Started::Watched;
                pc.crash();
            }
            watched && pc.start() == Started::WentBack && pc.is("2.7.2") && pc.skipped.as_deref() == Some("2.8.1") && pc.only_program_files()
        });
        check("a second update that is taken back leaves the first trial as it was", {
            let mut pc = updated(root, "second-back", false);
            pc.start();
            pc.up(210, Page::NoWindow);
            let before = read(&pc.dir);
            let done = pc.update("2.8.1");
            let swapped = pc.is("2.8.1");
            if let Some(done) = done {
                take_back(&pc.dir, done);
            }
            swapped && pc.is("2.8.0") && read(&pc.dir) == before && pc.up(400, Page::NoWindow) && pc.only_program_files()
        });
        check("an update that is taken back leaves nothing behind", {
            let mut pc = Pc::new(root, "back", "2.7.2");
            if let Some(done) = pc.update("2.8.0") {
                take_back(&pc.dir, done);
            }
            pc.is("2.7.2") && pc.only_program_files()
        });

        for (what, name) in [(PROGRAM, "without Glint.exe.old nothing is undone"), (NAMES[1], "without WebView2Loader.dll.old nothing is undone")] {
            check(name, {
                let mut pc = updated(root, "missing", false);
                for _ in 0..3 {
                    pc.start();
                    pc.crash();
                }
                let _ = fs::remove_file(beside(&pc.dir, what, "old"));
                pc.start() == Started::Normal(None) && pc.is("2.8.0") && pc.skipped.is_none()
            });
        }
        check("an .old file that is not the replaced one is not put back", {
            let mut pc = updated(root, "other-old", false);
            for _ in 0..3 {
                pc.start();
                pc.crash();
            }
            let _ = fs::write(beside(&pc.dir, PROGRAM, "old"), "something else");
            pc.start() == Started::Normal(None) && pc.is("2.8.0")
        });
        let states: [&[u8]; 6] = [b"", b"{", b"\0\0\0\0\0\0\0\0", b"[3]", br#"{"bad":3}"#, br#"{"from":"2.7.2","to":"2.8.0","phase":"undo","kept":{"Glint.exe":"many"},"bad":9,"power_cut":false}"#];
        check("a damaged state file never undoes anything", states.iter().all(|bytes| {
            let mut pc = updated(root, "damaged", false);
            for _ in 0..3 {
                pc.start();
                pc.crash();
            }
            let _ = fs::write(pc.dir.join(STATE), bytes);
            pc.start() == Started::Watched && pc.is("2.8.0") && pc.skipped.is_none()
        }));
        check("a version before that does not start is not put back", {
            let mut pc = updated(root, "old-blocked", false);
            pc.old_starts = false;
            for _ in 0..3 {
                pc.start();
                pc.crash();
            }
            pc.start() == Started::Watched && pc.is("2.8.0") && pc.skipped.is_none() && !pc.only_program_files()
        });
        check("GlintSetup.exe over an unfinished trial ends it", {
            let mut pc = updated(root, "setup", false);
            for _ in 0..3 {
                pc.start();
                pc.crash();
            }
            for name in NAMES {
                let _ = fs::write(pc.dir.join(name), Pc::content("2.8.0")).and_then(|_| fs::remove_file(beside(&pc.dir, name, "old")));
            }
            pc.start() == Started::Normal(None) && pc.is("2.8.0") && pc.only_program_files()
        });
        check("GlintSetup.exe can put an older version over an unfinished trial", {
            let mut pc = updated(root, "setup-down", false);
            pc.start();
            pc.crash();
            for name in NAMES {
                let _ = fs::rename(pc.dir.join(name), beside(&pc.dir, name, "old")).and_then(|_| fs::write(pc.dir.join(name), Pc::content("2.7.2")));
            }
            pc.start() == Started::Normal(None) && pc.is("2.7.2") && pc.only_program_files()
        });
        check("after an undo a higher version gets its own trial", {
            let mut pc = updated(root, "next", true);
            for _ in 0..3 {
                pc.start();
                pc.crash();
            }
            pc.start();
            pc.update_the_old_way("2.8.1");
            pc.start() == Started::Watched && pc.is("2.8.1") && matches!(read(&pc.dir), Saved::Is(t) if t.to == "2.8.1" && t.bad == 0)
        });
        let _ = fs::remove_dir_all(root);
        all
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("glint-trial-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn text(dir: &Path, name: &str) -> String {
        fs::read_to_string(dir.join(name)).unwrap_or_default()
    }

    #[test]
    fn the_story_of_an_update() {
        let failed: Vec<&str> = check::cases(&folder("cases")).into_iter().filter(|(_, ok)| !ok).map(|(name, _)| name).collect();
        assert!(failed.is_empty(), "{failed:#?}");
    }

    thread_local!(static RENAMES_LEFT: std::cell::Cell<Option<u32>> = const { std::cell::Cell::new(None) });

    pub fn power_can_go() {
        RENAMES_LEFT.with(|left| match left.get() {
            Some(0) => std::panic::panic_any("the power is gone"),
            Some(n) => left.set(Some(n - 1)),
            None => {}
        })
    }

    fn cut_after(n: u32, what: impl FnOnce()) -> bool {
        RENAMES_LEFT.with(|left| left.set(Some(n)));
        let cut = std::panic::catch_unwind(std::panic::AssertUnwindSafe(what)).is_err();
        RENAMES_LEFT.with(|left| left.set(None));
        cut
    }

    fn settles_whole(pc: &mut check::Pc, n: u32) -> String {
        let end = pc.version_of(PROGRAM);
        if end.is_empty() {
            let names: Vec<_> = fs::read_dir(&pc.dir).unwrap().flatten().map(|e| e.file_name().into_string().unwrap()).collect();
            assert!(names.contains(&"Glint.exe.old".into()), "cut {n}: {names:?}");
            return end;
        }
        pc.start();
        let end = pc.version_of(PROGRAM);
        assert!(pc.is(&end), "cut {n}: Glint.exe is {end}, the other file {}", pc.version_of(check::NAMES[1]));
        end
    }

    #[test]
    fn a_power_cut_at_any_moment_leaves_one_whole_version() {
        let root = folder("cuts");
        let mut ends = Vec::new();
        for n in 0.. {
            let mut pc = check::Pc::new(&root, "swap", "2.7.2");
            if !cut_after(n, || drop(pc.update("2.8.0"))) {
                break;
            }
            ends.push(settles_whole(&mut pc, n));
        }
        assert_eq!(ends, ["2.7.2", "2.7.2", "2.7.2", "2.7.2", ""], "the state, two renames for each file");
        let mut ends = Vec::new();
        for n in 0.. {
            let mut pc = check::updated(&root, "undo", false);
            for _ in 0..3 {
                pc.start();
                pc.crash();
            }
            if !cut_after(n, || drop(pc.start())) {
                break;
            }
            ends.push(settles_whole(&mut pc, n));
        }
        assert_eq!(ends[..4], ["2.7.2", "2.7.2", "2.7.2", "2.7.2"]);
        assert_eq!(ends.iter().filter(|e| e.is_empty()).count(), 1, "{ends:?}");
        assert!(ends.iter().all(|e| e.is_empty() || e == "2.7.2"), "{ends:?}");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn how_a_run_that_was_not_closed_ended() {
        let run = |ready, settled, crashed| Run { pid: 1, boot: 1000, ready, settled, crashed };
        let bad = |r: &Run, boot| matches!(last_end(r, boot), End::Bad(_));
        assert!(bad(&run(false, false, false), 1000), "gone before it was ready");
        assert!(bad(&run(true, false, false), 1003), "gone in its first minute");
        assert!(bad(&run(true, true, true), 1000), "a crash counts at any time");
        assert!(bad(&run(true, true, true), 9000), "a crash counts after a restart of the PC too");
        assert_eq!(last_end(&run(true, true, false), 1000), End::Stopped);
        assert_eq!(last_end(&run(false, false, false), 1200), End::PowerCut);
    }

    #[test]
    fn a_run_proves_itself_with_time_and_a_page_that_answers() {
        for (secs, page, want) in [
            (3, Page::Expected, (false, false, false)),
            (3, Page::NoWindow, (true, false, false)),
            (3, Page::Answers, (true, false, false)),
            (90, Page::Answers, (true, true, false)),
            (90, Page::Silent, (false, false, false)),
            (299, Page::NoWindow, (true, true, false)),
            (300, Page::NoWindow, (true, true, true)),
            (300, Page::Answers, (true, true, true)),
            (300, Page::Expected, (true, true, true)),
            (9000, Page::Silent, (false, false, false)),
        ] {
            let mut run = Run::default();
            let healthy = judge(&mut run, secs, page);
            assert_eq!((run.ready, run.settled, healthy), want, "{secs} s, {page:?}");
        }
        let mut frozen = Run { ready: true, settled: true, ..Default::default() };
        judge(&mut frozen, 120, Page::Silent);
        assert!(frozen.ready && !frozen.settled, "a page that freezes later takes the good minute away");
    }

    #[test]
    fn what_a_start_does() {
        let sizes = |v: &[(&str, u64)]| v.iter().map(|(n, s)| (n.to_string(), *s)).collect::<BTreeMap<_, _>>();
        let old = sizes(&[("Glint.exe", 10), ("WebView2Loader.dll", 5), ("GlintSetup.exe", 7)]);
        let files = Files { now: sizes(&[("Glint.exe", 11), ("WebView2Loader.dll", 5)]), old: old.clone() };
        let me = Start { me: "2.8.0".into(), pid: 7, boot: 1000, updated: true, from: "2.7.1".into(), second_copy: false };
        let trial = |phase, bad, run| Trial { from: "2.7.2".into(), to: "2.8.0".into(), phase, kept: old.clone(), bad, power_cut: false, run };
        let crashed = || Some(Run { pid: 3, boot: 1000, crashed: true, ..Default::default() });
        let bad_after = |p: Plan| match p {
            Plan::Watch(t) => Some(t.bad),
            _ => None,
        };
        let go = |saved: Saved| plan(saved, &files, &me);
        assert_eq!(bad_after(go(Saved::Nothing)), Some(0), "an update by a version that knows no trial");
        assert_eq!(bad_after(go(Saved::Damaged)), Some(0));
        assert_eq!(go(Saved::Held), Plan::LeaveAlone);
        assert_eq!(bad_after(go(Saved::Is(trial(Phase::Swap, 0, None)))), Some(0));
        assert_eq!(bad_after(go(Saved::Is(trial(Phase::Trial, 1, None)))), Some(1), "closed normally or by Windows");
        assert_eq!(bad_after(go(Saved::Is(trial(Phase::Trial, 1, crashed())))), Some(2));
        assert!(matches!(go(Saved::Is(trial(Phase::Trial, 2, crashed()))), Plan::PutBack(t) if t.bad == 3));
        assert!(matches!(go(Saved::Is(trial(Phase::Undo, 3, None))), Plan::PutBack(_)));
        assert_eq!(plan(Saved::Is(trial(Phase::Trial, 2, crashed())), &files, &Start { second_copy: true, ..me.clone() }), Plan::LeaveAlone);

        let without_setup = Files { old: sizes(&[("Glint.exe", 10), ("WebView2Loader.dll", 5)]), ..files.clone() };
        assert!(matches!(plan(Saved::Is(trial(Phase::Trial, 2, crashed())), &without_setup, &me), Plan::PutBack(_)), "a file that Glint runs without may be gone");
        let nothing_old = Files { old: BTreeMap::new(), ..files.clone() };
        assert_eq!(plan(Saved::Is(trial(Phase::Trial, 2, crashed())), &nothing_old, &me), Plan::Over(None));
        assert_eq!(plan(Saved::Nothing, &files, &Start { updated: false, ..me.clone() }), Plan::Over(None), "GlintSetup.exe leaves .old files behind when Glint runs");

        let before = Start { me: "2.7.2".into(), updated: true, ..me.clone() };
        assert_eq!(plan(Saved::Is(trial(Phase::Undone, 3, None)), &files, &before), Plan::Over(Some("2.8.0".into())), "the undone version is not the next one to go back to");
        assert_eq!(plan(Saved::Is(trial(Phase::Undo, 3, None)), &files, &before), Plan::Over(Some("2.8.0".into())));
        assert!(matches!(plan(Saved::Is(trial(Phase::Swap, 0, None)), &files, &before), Plan::FinishSwapBack(_)));
        assert_eq!(plan(Saved::Is(trial(Phase::Trial, 1, None)), &files, &Start { updated: false, ..before }), Plan::Over(None), "put back by GlintSetup.exe");
    }

    fn update_with(name: &str, missing: &str) -> (PathBuf, Vec<PathBuf>) {
        let dir = folder(name);
        fs::create_dir_all(dir.join("new")).unwrap();
        for file in SHIPPED {
            fs::write(dir.join(file), "old").unwrap();
            if file != missing {
                fs::write(dir.join("new").join(file), "new").unwrap();
            }
        }
        let files = SHIPPED.iter().map(|n| dir.join("new").join(n)).collect();
        (dir, files)
    }

    fn untouched(dir: &Path) -> bool {
        SHIPPED.iter().all(|n| text(dir, n) == "old" && ["old", "new", "prev"].iter().all(|x| !beside(dir, n, x).exists())) && !dir.join(STATE).exists()
    }

    #[test]
    fn a_blocked_installer_does_not_stop_the_update() {
        let (dir, files) = update_with("optional", "GlintSetup.exe");
        let swapped = swap_in(&files, &dir, "1.0.0", "2.0.0").unwrap();
        assert_eq!(["Glint.exe", "WebView2Loader.dll", "GlintSetup.exe", "Glint.exe.old"].map(|n| text(&dir, n)), ["new", "new", "old", "old"]);
        assert!(!dir.join("GlintSetup.exe.old").exists());
        take_back(&dir, swapped);
        assert!(untouched(&dir));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_blocked_program_file_puts_everything_back() {
        for missing in ["WebView2Loader.dll", "Glint.exe"] {
            let (dir, files) = update_with("needed", missing);
            assert!(swap_in(&files, &dir, "1.0.0", "2.0.0").is_err_and(|e| e.contains(missing)));
            assert!(untouched(&dir));
            let _ = fs::remove_dir_all(&dir);
        }
    }

    #[test]
    fn a_file_that_was_not_there_before_leaves_no_half_copy() {
        let (dir, files) = update_with("fresh", "GlintSetup.exe");
        fs::remove_file(dir.join("GlintSetup.exe")).unwrap();
        assert!(swap_in(&files, &dir, "1.0.0", "2.0.0").is_ok());
        assert!(!dir.join("GlintSetup.exe").exists() && !dir.join("GlintSetup.exe.new").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn cleanup_leaves_the_players_own_files() {
        let dir = folder("tidy");
        for name in ["Glint.exe", "Glint.exe.old", "config.old", "save.dat.old", "notes.new", "GlintSetup.exe.old"] {
            fs::write(dir.join(name), name).unwrap();
        }
        tidy(&dir);
        assert_eq!(text(&dir, "Glint.exe"), "Glint.exe");
        assert!(!dir.join("Glint.exe.old").exists());
        assert!(["config.old", "save.dat.old", "notes.new"].iter().all(|n| dir.join(n).exists()));
        assert_eq!(text(&dir, "GlintSetup.exe"), "GlintSetup.exe.old");
        assert!(!dir.join("GlintSetup.exe.old").exists());
        let _ = fs::remove_dir_all(&dir);
    }
}
