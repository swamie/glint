//! What the screenshot editor keeps, in Glint's own folder: watermarks, templates, and the edits with their originals.
//!
//! An edit is `<kind>-<clip>-<original>`: a "draft" until it is saved, then the "edit" of the saved picture.
//! Its original lies beside it as `orig-<original>`, once, however many edits are made from it.
use crate::util;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

const MOST: usize = 64 << 20;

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
    if bytes.is_empty() || bytes.len() > MOST {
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
    rest.rsplit_once('-')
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
    if !place(&name)?.is_file() {
        put(&name, bytes)?;
    }
    Ok(mark)
}

fn has_original(mark: &str) -> bool {
    place(&format!("orig-{mark}")).is_ok_and(|p| p.is_file())
}

/// Saves an edit that goes on. The first time, the picture it is made from is kept too.
pub fn draft(clip: &str, picture: &Path, doc: &[u8]) -> Result<(), String> {
    let _one = alone();
    let name = match find("draft", clip) {
        Some(had) => had,
        None => {
            named("draft", clip).iter().for_each(|broken| drop(delete(broken)));
            // The edit of an edit goes on from the first original.
            let first = find("edit", clip).and_then(|edit| parts(&edit).map(|(_, mark)| mark.to_string()));
            let mark = match first {
                Some(mark) => mark,
                None => keep_original(&fs::read(picture).map_err(|e| format!("The picture could not be read: {e}"))?)?,
            };
            format!("draft-{clip}-{mark}")
        }
    };
    put(&name, doc)
}

/// A picture without a file of its own. The answer is the name its draft goes by.
pub fn pasted(bytes: &[u8]) -> Result<String, String> {
    let _one = alone();
    let mark = keep_original(bytes)?;
    let clip = format!("{PASTED}{}", util::new_id());
    put(&format!("draft-{clip}-{mark}"), NO_LAYERS)?;
    Ok(clip)
}

/// The draft of a screenshot, or else the edit it was saved from: whether it is a draft, and the document.
pub fn open(clip: &str) -> Option<(bool, String)> {
    let _one = alone();
    let (is_draft, name) = find("draft", clip).map(|n| (true, n)).or_else(|| find("edit", clip).map(|n| (false, n)))?;
    Some((is_draft, String::from_utf8(get(&name).ok()?).ok()?))
}

pub fn original(clip: &str) -> Result<Vec<u8>, String> {
    let name = find("draft", clip).or_else(|| find("edit", clip)).ok_or("There is no edit of this picture")?;
    get(&format!("orig-{}", parts(&name).map(|(_, mark)| mark).unwrap_or_default()))
}

/// The clips with an edit that was never saved.
pub fn drafts() -> Vec<String> {
    list("draft").iter().filter_map(|n| parts(n)).filter(|(_, mark)| has_original(mark)).map(|(clip, _)| clip.to_string()).collect()
}

/// The draft of `from` becomes the edit of the picture that was saved from it.
pub fn saved(from: &str, to: &str) -> Result<(), String> {
    let _one = alone();
    let Some(name) = find("draft", from) else { return Ok(()) };
    if get(&name)? == NO_LAYERS {
        delete(&name)?;
        drop_loose();
        return Ok(());
    }
    let (_, mark) = parts(&name).ok_or("That is not a draft")?;
    pass_on(&name, &format!("edit-{to}-{mark}"))
}

/// Written anew instead of renamed: a scanner that still reads the new file stops a rename, but not this.
fn pass_on(from: &str, to: &str) -> Result<(), String> {
    put(to, &get(from)?)?;
    let _ = delete(from);
    Ok(())
}

/// The picture was not saved after all.
pub fn not_saved(from: &str, to: &str) {
    let _one = alone();
    let Some(name) = find("edit", to) else { return };
    let Some((_, mark)) = parts(&name) else { return };
    if let Err(e) = pass_on(&name, &format!("draft-{from}-{mark}")) {
        util::log(&format!("screenshot edit: the draft of {from} could not be put back: {e}"));
    }
}

pub fn drop_draft(clip: &str) {
    let _one = alone();
    let had = named("draft", clip);
    if had.iter().filter(|name| delete(name).is_ok()).count() > 0 {
        drop_loose();
    }
}

/// The screenshot is gone, and everything that was kept for it goes too.
pub fn forget(clip: &str) {
    let _one = alone();
    let had = [named("draft", clip), named("edit", clip)].concat();
    if had.iter().filter(|name| delete(name).is_ok()).count() > 0 {
        drop_loose();
    }
}

/// Drops what belongs to screenshots that are no longer in the library.
pub fn sweep(clips: &HashSet<String>) {
    let _one = alone();
    for name in ["draft", "edit"].iter().flat_map(|kind| list(kind)) {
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

    #[test]
    fn an_edit_keeps_its_original_until_the_last_one_goes() {
        let picture = std::env::temp_dir().join(format!("glint-shotstore-{}.png", util::new_id()));
        fs::write(&picture, b"the picture").unwrap();
        let (a, b, c) = (&format!("a{}", util::new_id()), &format!("b{}", util::new_id()), &format!("c{}", util::new_id()));
        draft(a, &picture, b"one").unwrap();
        fs::write(&picture, b"changed since").unwrap();
        draft(a, &picture, b"two").unwrap();
        assert_eq!(open(a), Some((true, "two".into())));
        assert_eq!(original(a).unwrap(), b"the picture");
        assert!(drafts().contains(a));

        saved(a, b).unwrap();
        assert_eq!((open(a), open(b)), (None, Some((false, "two".into()))));
        not_saved(a, b);
        assert_eq!((open(a), open(b)), (Some((true, "two".into())), None));
        saved(a, b).unwrap();

        // An edit of the edit still starts from the first picture, and does not touch the one before.
        draft(b, &picture, b"three").unwrap();
        assert_eq!((open(b), original(b).unwrap()), (Some((true, "three".into())), b"the picture".to_vec()));
        saved(b, c).unwrap();
        assert_eq!((open(b), open(c)), (Some((false, "two".into())), Some((false, "three".into()))));

        forget(b);
        assert_eq!((open(b), original(c).unwrap()), (None, b"the picture".to_vec()));
        let mark = format!("orig-{}", fingerprint(b"the picture"));
        assert!(get(&mark).is_ok());
        forget(c);
        assert!(get(&mark).is_err());

        // An original that is gone is not relied on again.
        fs::write(&picture, b"second").unwrap();
        draft(b, &picture, b"five").unwrap();
        saved(b, c).unwrap();
        delete(&format!("orig-{}", fingerprint(b"second"))).unwrap();
        assert_eq!(open(c), None);
        draft(c, &picture, b"six").unwrap();
        assert_eq!((open(c), original(c).unwrap()), (Some((true, "six".into())), b"second".to_vec()));
        delete(&format!("orig-{}", fingerprint(b"second"))).unwrap();
        assert!(open(c).is_none() && !drafts().contains(c));
        fs::write(&picture, b"third").unwrap();
        draft(c, &picture, b"seven").unwrap();
        assert_eq!((open(c), named("draft", c).len()), (Some((true, "seven".into())), 1));
        forget(c);
        assert!(named("draft", c).is_empty() && named("edit", c).is_empty());

        let bare = pasted(b"nothing drawn").unwrap();
        saved(&bare, c).unwrap();
        assert!(open(c).is_none() && open(&bare).is_none() && !has_original(&fingerprint(b"nothing drawn")));

        let paste = pasted(b"from the clipboard").unwrap();
        assert_eq!((open(&paste), original(&paste).unwrap()), (Some((true, "{}".into())), b"from the clipboard".to_vec()));
        draft(a, &picture, b"four").unwrap();
        sweep(&HashSet::new());
        assert_eq!(open(a), None);
        assert!(open(&paste).is_some());
        drop_draft(&paste);
        assert!(open(&paste).is_none() && get(&format!("orig-{}", fingerprint(b"from the clipboard"))).is_err());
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
