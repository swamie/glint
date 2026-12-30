//! What the screenshot editor keeps, in Glint's own folder: watermarks, templates, and the edits with their originals.
//!
//! An edit is `<kind>-<clip>-<original>`: a "draft" until it is saved, then the "edit" of the saved picture. The page
//! holds the name of the one it works on. A second draft of the same picture ends in `n2`, so that neither writes over the other.
//! Its original lies beside it as `orig-<original>`, once, however many edits are made from it. `made-<clip>-<file>` says
//! what file was saved from an edit, so that a change by another program is noticed.
use crate::util;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

const MOST: usize = 64 << 20;
/// A grainy 8K screenshot has 70 MB.
const MOST_ORIGINAL: usize = 256 << 20;

fn dir() -> PathBuf {
    util::data_dir().join("shot-editor")
}

/// `<kind>-<id>`: never a path.
fn place(name: &str) -> Result<PathBuf, String> {
    let plain = name.len() <= 80 && name.contains('-') && !name.starts_with('-') && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    if plain { Ok(dir().join(name)) } else { Err("That is not a name of the screenshot editor".into()) }
}

pub fn put(name: &str, bytes: &[u8]) -> Result<(), String> {
    let file = place(name)?;
    if bytes.is_empty() || bytes.len() > if name.starts_with("orig-") { MOST_ORIGINAL } else { MOST } {
        return Err("The picture is too large".into());
    }
    fs::create_dir_all(dir()).and_then(|()| util::write_atomic(&file, bytes)).map_err(|e| format!("The picture could not be saved: {e}"))
}

pub fn get(name: &str) -> Result<Vec<u8>, String> {
    fs::read(place(name)?).map_err(|e| format!("The picture could not be read: {e}"))
}

/// The oldest first.
pub fn list(kind: &str) -> Vec<String> {
    let start = format!("{kind}-");
    let mut found: Vec<_> = fs::read_dir(dir())
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.file_name().into_string().ok()?)))
        .filter(|(_, name)| name.starts_with(&start) && place(name).is_ok())
        .collect();
    found.sort();
    found.into_iter().map(|(_, name)| name).collect()
}

pub fn delete(name: &str) -> Result<(), String> {
    match fs::remove_file(place(name)?) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(format!("The picture could not be deleted: {e}")),
        _ => Ok(()),
    }
}

static BUSY: Mutex<()> = Mutex::new(());
fn alone() -> MutexGuard<'static, ()> {
    BUSY.lock().unwrap_or_else(|e| e.into_inner())
}

/// Pictures that were pasted have no clip. Their drafts go by a name that starts like this.
pub const PASTED: &str = "paste";
/// The draft of a pasted picture that nothing was done to.
const NO_LAYERS: &[u8] = b"{}";

fn parts(name: &str) -> Option<(&str, &str)> {
    let (_, rest) = name.split_once('-')?;
    let (clip, mark) = rest.rsplit_once('-')?;
    Some((clip, mark.split_once('n').map_or(mark, |(mark, _)| mark)))
}

fn named(kind: &str, clip: &str) -> Vec<String> {
    list(kind).into_iter().filter(|n| parts(n).is_some_and(|(c, _)| c == clip)).collect()
}

/// Without its original an edit cannot be opened, so it counts as gone.
fn find(kind: &str, clip: &str) -> Option<String> {
    named(kind, clip).into_iter().rfind(|n| parts(n).is_some_and(|(_, mark)| has_original(mark)))
}

/// The same file gives the same name, so it is kept once.
fn fingerprint(bytes: &[u8]) -> String {
    let hash = bytes.iter().fold(0x6c62_272e_07bb_0142_62b8_2175_6295_c58d_u128, |h, b| (h ^ u128::from(*b)).wrapping_mul(0x0000_0000_0100_0000_0000_0000_0000_013b));
    format!("{hash:032x}")
}

fn keep_original(bytes: &[u8]) -> Result<String, String> {
    let mark = fingerprint(bytes);
    let name = format!("orig-{mark}");
    // A crash can have left half of it.
    if !fs::metadata(place(&name)?).is_ok_and(|m| m.len() == bytes.len() as u64) {
        put(&name, bytes)?;
    }
    Ok(mark)
}

/// One that is there and cannot be looked at now is not gone.
fn has_original(mark: &str) -> bool {
    place(&format!("orig-{mark}")).is_ok_and(|p| p.try_exists().unwrap_or(true))
}

/// Saves an edit that goes on, and answers with the name of its draft. `from` is the draft or edit that the page has open,
/// or "" when it started from the picture file: that file is then kept as the original, whatever else there is of `clip`.
pub fn draft(clip: &str, from: &str, picture: &Path, doc: &[u8]) -> Result<String, String> {
    let _one = alone();
    if doc.len() > MOST {
        return Err("The pictures in it take more than 64 MB".into());
    }
    let name = if from.is_empty() {
        named("draft", clip).iter().filter(|n| parts(n).is_none_or(|(_, mark)| !has_original(mark))).for_each(|broken| drop(delete(broken)));
        free_draft(clip, &keep_original(&fs::read(picture).map_err(|e| format!("The picture could not be read: {e}"))?)?)?
    } else {
        let (_, mark) = parts(from).filter(|(c, mark)| *c == clip && has_original(mark)).ok_or("The original of this edit is gone")?;
        if from.starts_with("draft-") { from.to_string() } else { free_draft(clip, mark)? }
    };
    put(&name, doc)?;
    Ok(name)
}

fn free_draft(clip: &str, mark: &str) -> Result<String, String> {
    let first = format!("draft-{clip}-{mark}");
    let mut names = std::iter::once(first.clone()).chain((2..100).map(|n| format!("{first}n{n}")));
    names.find(|n| place(n).is_ok_and(|p| matches!(p.try_exists(), Ok(false)))).ok_or_else(|| "There are too many drafts of this picture".into())
}

/// A picture without a file of its own. The answer is the name its draft goes by.
pub fn pasted(bytes: &[u8]) -> Result<String, String> {
    let _one = alone();
    let mark = keep_original(bytes)?;
    let clip = format!("{PASTED}{}", util::new_id());
    put(&format!("draft-{clip}-{mark}"), NO_LAYERS)?;
    Ok(clip)
}

pub struct Kept {
    pub draft: bool,
    pub name: String,
    pub doc: String,
    /// Another program has changed the saved picture since. Not known of edits that 2.7.7 or older saved.
    pub changed: bool,
}

/// The newest draft of a screenshot, or else the edit it was saved from. An error when there is one that cannot be read.
pub fn open(clip: &str, picture: &Path) -> Result<Option<Kept>, String> {
    let _one = alone();
    let Some(name) = find("draft", clip).or_else(|| find("edit", clip)) else { return Ok(None) };
    let doc = String::from_utf8(get(&name)?).map_err(|e| format!("The picture could not be read: {e}"))?;
    let draft = name.starts_with("draft-");
    let made = if draft { None } else { named("made", clip).pop() };
    let changed = made.as_deref().and_then(parts).is_some_and(|(_, mark)| fs::read(picture).is_ok_and(|now| fingerprint(&now) != mark));
    Ok(Some(Kept { draft, name, doc, changed }))
}

/// The original of a draft or an edit.
pub fn original(name: &str) -> Result<Vec<u8>, String> {
    get(&format!("orig-{}", parts(name).map(|(_, mark)| mark).unwrap_or_default()))
}

/// The clips with an edit that was never saved.
pub fn drafts() -> Vec<String> {
    list("draft").iter().filter_map(|n| parts(n)).filter(|(_, mark)| has_original(mark)).map(|(clip, _)| clip.to_string()).collect()
}

/// The picture made from `draft` is in the library as `to`, with the bytes `file`, and gets its layers. The draft stays
/// until `drop_draft`, so that a crash in between loses nothing.
pub fn saved(draft: &str, to: &str, file: &[u8]) -> Result<(), String> {
    let _one = alone();
    let (_, mark) = parts(draft).filter(|(_, mark)| draft.starts_with("draft-") && has_original(mark)).ok_or("The original of this edit is gone")?;
    let doc = get(draft)?;
    if doc == NO_LAYERS {
        return Ok(());
    }
    put(&format!("edit-{to}-{mark}"), &doc)?;
    let _ = put(&format!("made-{to}-{}", fingerprint(file)), b"1");
    Ok(())
}

pub fn has_edit(clip: &str) -> bool {
    find("edit", clip).is_some()
}

/// Without a name the newest one goes, which is the one that `open` gives.
pub fn drop_draft(clip: &str, name: Option<&str>) {
    let _one = alone();
    let had = match name {
        Some(name) => named("draft", clip).into_iter().find(|n| n == name),
        None => find("draft", clip),
    };
    if had.is_some_and(|name| delete(&name).is_ok()) {
        drop_loose();
    }
}

/// The screenshot is gone, and everything that was kept for it goes too.
pub fn forget(clip: &str) {
    let _one = alone();
    let had = ["draft", "edit", "made"].map(|kind| named(kind, clip)).concat();
    if had.iter().filter(|name| delete(name).is_ok()).count() > 0 {
        drop_loose();
    }
}

/// Drops what belongs to screenshots that are no longer in the library. `clips` is asked after the list was made: a
/// screenshot is in the library before its edit is here.
pub fn sweep(clips: impl FnOnce() -> Option<HashSet<String>>) {
    let _one = alone();
    let had: Vec<String> = ["draft", "edit", "made"].iter().flat_map(|kind| list(kind)).collect();
    let Some(clips) = clips() else { return };
    for name in had {
        if parts(&name).is_none_or(|(clip, _)| !clip.starts_with(PASTED) && !clips.contains(clip)) {
            let _ = delete(&name);
        }
    }
    drop_loose();
}

fn drop_loose() {
    let used: HashSet<String> = ["draft", "edit"].iter().flat_map(|kind| list(kind)).filter_map(|n| parts(&n).map(|(_, mark)| mark.to_string())).collect();
    for name in list("orig") {
        if name.split_once('-').is_none_or(|(_, mark)| !used.contains(mark)) {
            let _ = delete(&name);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn doc(clip: &str) -> Option<(bool, String)> {
        open(clip, Path::new("")).unwrap().map(|k| (k.draft, k.doc))
    }
    fn first(clip: &str) -> Vec<u8> {
        original(&open(clip, Path::new("")).unwrap().unwrap().name).unwrap()
    }
    fn save(draft: &str, from: &str, to: &str) {
        saved(draft, to, b"finished").unwrap();
        drop_draft(from, Some(draft));
    }

    #[test]
    fn an_edit_keeps_its_original_until_the_last_one_goes() {
        let picture = std::env::temp_dir().join(format!("glint-shotstore-{}.png", util::new_id()));
        fs::write(&picture, b"the picture").unwrap();
        let (a, b, c) = (&format!("a{}", util::new_id()), &format!("b{}", util::new_id()), &format!("c{}", util::new_id()));
        let one = draft(a, "", &picture, b"one").unwrap();
        fs::write(&picture, b"changed since").unwrap();
        assert_eq!(draft(a, &one, &picture, b"two").unwrap(), one);
        assert_eq!(doc(a), Some((true, "two".into())));
        assert_eq!(first(a), b"the picture");
        assert!(drafts().contains(a));

        saved(&one, b, b"finished").unwrap();
        assert_eq!((doc(a), doc(b)), (Some((true, "two".into())), Some((false, "two".into()))));
        forget(b);
        assert_eq!((doc(a), doc(b)), (Some((true, "two".into())), None));
        save(&one, a, b);
        assert_eq!((doc(a), doc(b)), (None, Some((false, "two".into()))));

        // An edit of the edit still starts from the first picture, and does not touch the one before.
        let three = draft(b, &open(b, &picture).unwrap().unwrap().name, &picture, b"three").unwrap();
        assert_eq!((doc(b), first(b)), (Some((true, "three".into())), b"the picture".to_vec()));
        save(&three, b, c);
        assert_eq!((doc(b), doc(c)), (Some((false, "two".into())), Some((false, "three".into()))));

        forget(b);
        assert_eq!((doc(b), first(c)), (None, b"the picture".to_vec()));
        let mark = format!("orig-{}", fingerprint(b"the picture"));
        assert!(get(&mark).is_ok());
        forget(c);
        assert!(get(&mark).is_err());

        // An original that is gone is not relied on again.
        fs::write(&picture, b"second").unwrap();
        save(&draft(b, "", &picture, b"five").unwrap(), b, c);
        let lost = open(c, &picture).unwrap().unwrap().name;
        delete(&format!("orig-{}", fingerprint(b"second"))).unwrap();
        assert_eq!(doc(c), None);
        assert!(draft(c, &lost, &picture, b"six").is_err());
        draft(c, "", &picture, b"six").unwrap();
        assert_eq!((doc(c), first(c)), (Some((true, "six".into())), b"second".to_vec()));
        delete(&format!("orig-{}", fingerprint(b"second"))).unwrap();
        assert!(doc(c).is_none() && !drafts().contains(c));
        fs::write(&picture, b"third").unwrap();
        draft(c, "", &picture, b"seven").unwrap();
        assert_eq!((doc(c), named("draft", c).len()), (Some((true, "seven".into())), 1));
        forget(c);
        assert!(named("draft", c).is_empty() && named("edit", c).is_empty());

        let bare = pasted(b"nothing drawn").unwrap();
        save(&open(&bare, &picture).unwrap().unwrap().name, &bare, c);
        assert!(doc(c).is_none() && doc(&bare).is_none() && !has_original(&fingerprint(b"nothing drawn")));

        let paste = pasted(b"from the clipboard").unwrap();
        assert_eq!((doc(&paste), first(&paste)), (Some((true, "{}".into())), b"from the clipboard".to_vec()));
        draft(a, "", &picture, b"four").unwrap();
        sweep(|| None);
        assert!(doc(a).is_some());
        sweep(|| Some(["draft", "edit"].iter().flat_map(|kind| list(kind)).filter_map(|n| parts(&n).map(|(clip, _)| clip.to_string())).filter(|clip| clip != a).collect()));
        assert_eq!(doc(a), None);
        assert!(doc(&paste).is_some());
        drop_draft(&paste, None);
        assert!(doc(&paste).is_none() && get(&format!("orig-{}", fingerprint(b"from the clipboard"))).is_err());
        let _ = fs::remove_file(&picture);
    }

    #[test]
    fn an_edit_that_could_not_be_opened_is_neither_written_over_nor_mixed_with_the_next() {
        let picture = std::env::temp_dir().join(format!("glint-shotstore-{}.png", util::new_id()));
        fs::write(&picture, b"a name is seen").unwrap();
        let (a, b) = (&format!("a{}", util::new_id()), &format!("b{}", util::new_id()));
        save(&draft(a, "", &picture, b"a hide box").unwrap(), a, b);
        fs::write(&picture, b"the name is hidden").unwrap();
        let arrow = draft(b, "", &picture, b"an arrow").unwrap();
        assert_eq!((doc(b), first(b)), (Some((true, "an arrow".into())), b"the name is hidden".to_vec()));
        drop_draft(b, Some(&arrow));
        assert_eq!((doc(b), first(b)), (Some((false, "a hide box".into())), b"a name is seen".to_vec()));

        // The same with a draft, which has the same original as the next one.
        let old = draft(a, "", &picture, b"much work").unwrap();
        let new = draft(a, "", &picture, b"a little").unwrap();
        assert!(old != new && place(&new).is_ok());
        assert_eq!((get(&old).unwrap(), doc(a)), (b"much work".to_vec(), Some((true, "a little".into()))));
        assert_eq!(draft(a, &new, &picture, b"a little more").unwrap(), new);
        drop_draft(a, None);
        assert_eq!((doc(a), first(a)), (Some((true, "much work".into())), b"the name is hidden".to_vec()));
        drop_draft(a, Some("draft-other-1"));
        assert!(doc(a).is_some());

        fs::write(place(&old).unwrap(), [0xff, 0xfe]).unwrap();
        assert!(open(a, &picture).is_err());
        forget(a);
        forget(b);
        assert!(open(a, &picture).unwrap().is_none() && open(b, &picture).unwrap().is_none());
        let _ = fs::remove_file(&picture);
    }

    #[test]
    fn a_saved_picture_that_another_program_changed_is_noticed() {
        let picture = std::env::temp_dir().join(format!("glint-shotstore-{}.png", util::new_id()));
        fs::write(&picture, b"before").unwrap();
        let (a, b) = (&format!("a{}", util::new_id()), &format!("b{}", util::new_id()));
        save(&draft(a, "", &picture, b"a box").unwrap(), a, b);
        let changed = |file: &[u8]| {
            fs::write(&picture, file).unwrap();
            open(b, &picture).unwrap().unwrap().changed
        };
        assert!(!changed(b"finished") && changed(b"painted over") && !changed(b"finished"));
        fs::remove_file(&picture).unwrap();
        assert!(!open(b, &picture).unwrap().unwrap().changed);

        // As 2.7.7 saved it.
        for made in named("made", b) {
            delete(&made).unwrap();
        }
        assert!(!changed(b"painted over"));
        save(&draft(a, "", &picture, b"a box").unwrap(), a, b);
        assert!(changed(b"painted again"));
        draft(b, "", &picture, b"on the changed picture").unwrap();
        assert!(!open(b, &picture).unwrap().unwrap().changed && first(b) == b"painted again");
        forget(b);
        assert!(named("made", b).is_empty());
        let _ = fs::remove_file(&picture);
    }

    #[test]
    fn a_large_original_is_kept_and_half_of_one_is_written_again() {
        let picture = std::env::temp_dir().join(format!("glint-shotstore-{}.png", util::new_id()));
        let a = &format!("a{}", util::new_id());
        let large = vec![7u8; 70 << 20];
        fs::write(&picture, &large).unwrap();
        fs::create_dir_all(dir()).unwrap();
        fs::write(place(&format!("orig-{}", fingerprint(&large))).unwrap(), b"half").unwrap();
        let name = draft(a, "", &picture, b"one").unwrap();
        assert!(first(a) == large);
        assert!(draft(a, &name, &picture, &large).is_err());
        assert_eq!(doc(a), Some((true, "one".into())));
        forget(a);
        let _ = fs::remove_file(&picture);
    }

    #[test]
    fn keeps_lists_and_deletes_by_kind_and_never_leaves_its_folder() {
        for bad in ["", "mark", "../mark-1", "mark-1/2", "mark-1.png", "-mark", "Mark-1", "mark-\\1", "c:mark-1"] {
            assert!(place(bad).is_err(), "{bad}");
        }
        let (one, two, other) = ("mark-test1", "mark-test2", "look-test1");
        for (name, bytes) in [(one, b"1"), (two, b"2"), (other, b"3")] {
            put(name, bytes).unwrap();
        }
        let marks = list("mark");
        assert!(marks.contains(&one.to_string()) && marks.contains(&two.to_string()) && !marks.contains(&other.to_string()));
        assert_eq!(get(two).unwrap(), b"2");
        for name in [one, two, other] {
            delete(name).unwrap();
            delete(name).unwrap();
        }
        assert!(get(one).is_err() && !list("mark").contains(&one.to_string()));
    }
}
