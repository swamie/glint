use crate::core::Core;
use crate::library;
use std::collections::HashMap;
use std::fs::File;
use std::hash::Hasher;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Arc;

const SAMPLE_BYTES: u64 = 1 << 20;

fn fill(file: &mut File, buf: &mut [u8]) -> std::io::Result<usize> {
    let mut got = 0;
    while got < buf.len() {
        match file.read(&mut buf[got..])? {
            0 => break,
            n => got += n,
        }
    }
    Ok(got)
}

fn sample_hash(path: &Path, len: u64) -> Option<u64> {
    let mut file = File::open(path).ok()?;
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    let mut buf = vec![0u8; SAMPLE_BYTES.min(len) as usize];
    let last = len.saturating_sub(SAMPLE_BYTES);
    for start in [0, last / 2, last] {
        file.seek(SeekFrom::Start(start)).ok()?;
        file.read_exact(&mut buf).ok()?;
        hasher.write(&buf);
    }
    Some(hasher.finish())
}

fn same_bytes(a: &Path, b: &Path) -> bool {
    let (Ok(mut a), Ok(mut b)) = (File::open(a), File::open(b)) else { return false };
    let (mut left, mut right) = (vec![0u8; SAMPLE_BYTES as usize], vec![0u8; SAMPLE_BYTES as usize]);
    loop {
        let (Ok(n), Ok(m)) = (fill(&mut a, &mut left), fill(&mut b, &mut right)) else { return false };
        if n != m || left[..n] != right[..m] {
            return false;
        }
        if n == 0 {
            return true;
        }
    }
}

pub fn exact_groups(files: Vec<(String, PathBuf)>) -> Vec<Vec<String>> {
    let mut by_size: HashMap<u64, Vec<(String, PathBuf)>> = HashMap::new();
    for (id, path) in files {
        match std::fs::metadata(&path) {
            Ok(meta) if meta.is_file() && meta.len() > 0 => by_size.entry(meta.len()).or_default().push((id, path)),
            _ => {}
        }
    }
    let mut groups = Vec::new();
    for (len, same_size) in by_size.into_iter().filter(|(_, files)| files.len() > 1) {
        let mut by_hash: HashMap<u64, Vec<(String, PathBuf)>> = HashMap::new();
        for (id, path) in same_size {
            if let Some(hash) = sample_hash(&path, len) {
                by_hash.entry(hash).or_default().push((id, path));
            }
        }
        for alike in by_hash.into_values().filter(|files| files.len() > 1) {
            let mut copies: Vec<Vec<(String, PathBuf)>> = Vec::new();
            for (id, path) in alike {
                match copies.iter_mut().find(|group| same_bytes(&group[0].1, &path)) {
                    Some(group) => group.push((id, path)),
                    None => copies.push(vec![(id, path)]),
                }
            }
            groups.extend(copies.into_iter().filter(|group| group.len() > 1).map(|group| group.into_iter().map(|(id, _)| id).collect()));
        }
    }
    groups
}

#[tauri::command(async)]
pub fn find_duplicates(core: tauri::State<'_, Arc<Core>>) -> Vec<Vec<String>> {
    let files = core.lib.lock().unwrap().visible().into_iter().filter(|clip| !clip.cloud_only).map(|clip| (clip.id, library::long_path(Path::new(&clip.path)))).collect();
    exact_groups(files)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_files_with_the_same_bytes_are_grouped() {
        let dir = std::env::temp_dir().join(format!("glint-dupes-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let write = |name: &str, bytes: &[u8]| {
            let path = dir.join(name);
            std::fs::write(&path, bytes).unwrap();
            (name.to_string(), path)
        };
        let mut long = vec![7u8; 3 * SAMPLE_BYTES as usize + 123];
        let a = write("a", &long);
        let b = write("b", &long);
        long[SAMPLE_BYTES as usize + 5] = 8;
        let differs_between_samples = write("c", &long);
        let small = write("d", b"clip");
        let small_copy = write("e", b"clip");
        let same_size = write("f", b"clap");
        let missing = ("g".to_string(), dir.join("gone"));
        let mut groups = exact_groups(vec![a, b, differs_between_samples, small, small_copy, same_size, missing]);
        for group in &mut groups {
            group.sort();
        }
        groups.sort();
        assert_eq!(groups, vec![vec!["a".to_string(), "b".to_string()], vec!["d".to_string(), "e".to_string()]]);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
