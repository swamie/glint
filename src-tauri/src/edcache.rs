use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Condvar, Mutex};
use std::time::UNIX_EPOCH;

pub const SLOTS: usize = 2;
pub const LIGHT_SLOTS: usize = 4;

static RUNNING: Mutex<usize> = Mutex::new(0);
static RUNNING_LIGHT: Mutex<usize> = Mutex::new(0);
static FREED: Condvar = Condvar::new();
static GEN: AtomicU64 = AtomicU64::new(0);

pub struct Slot(&'static Mutex<usize>);

impl Drop for Slot {
    fn drop(&mut self) {
        if let Ok(mut n) = self.0.lock() {
            *n = n.saturating_sub(1);
        }
        FREED.notify_all();
    }
}

fn take(pool: &'static Mutex<usize>, max: usize) -> Result<Slot, String> {
    let gen = GEN.load(Ordering::SeqCst);
    let mut n = pool.lock().map_err(|_| "Cancelled".to_string())?;
    while *n >= max {
        if GEN.load(Ordering::SeqCst) != gen {
            return Err("Cancelled".into());
        }
        n = FREED.wait_timeout(n, std::time::Duration::from_millis(200)).map_err(|_| "Cancelled".to_string())?.0;
    }
    if GEN.load(Ordering::SeqCst) != gen {
        return Err("Cancelled".into());
    }
    *n += 1;
    Ok(Slot(pool))
}

pub fn slot() -> Result<Slot, String> {
    take(&RUNNING, SLOTS)
}

pub fn slot_light() -> Result<Slot, String> {
    take(&RUNNING_LIGHT, LIGHT_SLOTS)
}

pub fn cancel() {
    GEN.fetch_add(1, Ordering::SeqCst);
    FREED.notify_all();
}

pub fn running() -> usize {
    RUNNING.lock().map(|n| *n).unwrap_or(0)
}

type Titles = Vec<Option<String>>;
static TITLES: Mutex<Option<HashMap<String, (u64, u64, Titles)>>> = Mutex::new(None);
const TITLES_MAX: usize = 2000;

fn stamp(p: &Path) -> Option<(u64, u64)> {
    let m = std::fs::metadata(p).ok()?;
    let t = m.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_millis() as u64;
    Some((m.len(), t))
}

pub fn titles(file: &Path, read: impl FnOnce() -> Result<Titles, String>) -> Result<Titles, String> {
    let key = file.to_string_lossy().to_lowercase();
    let st = stamp(file);
    if let (Some((size, t)), Ok(g)) = (st, TITLES.lock()) {
        if let Some((s2, t2, v)) = g.as_ref().and_then(|m| m.get(&key)) {
            if *s2 == size && *t2 == t {
                return Ok(v.clone());
            }
        }
    }
    let v = read()?;
    if let (Some((size, t)), Ok(mut g)) = (st, TITLES.lock()) {
        let m = g.get_or_insert_with(HashMap::new);
        if m.len() >= TITLES_MAX {
            m.clear();
        }
        m.insert(key, (size, t, v.clone()));
    }
    Ok(v)
}

pub fn checks(dir: &Path) -> Vec<(String, bool, String)> {
    let mut out = Vec::new();
    let f = dir.join("edcache-titles.bin");
    let _ = std::fs::write(&f, b"one");
    let mut reads = 0;
    let a = titles(&f, || { reads += 1; Ok(vec![Some("Mix".into())]) });
    let b = titles(&f, || { reads += 1; Ok(vec![Some("Other".into())]) });
    out.push(("edcache: titles read once, then remembered (hit)".into(), reads == 1 && a == b, format!("{reads} reads")));
    std::thread::sleep(std::time::Duration::from_millis(20));
    let _ = std::fs::write(&f, b"changed: longer");
    let c = titles(&f, || { reads += 1; Ok(vec![Some("New".into())]) });
    out.push(("edcache: a changed file is read again (miss)".into(), reads == 2 && c == Ok(vec![Some("New".to_string())]), format!("{reads} reads")));
    let e = titles(&dir.join("edcache-none.bin"), || Err("nope".into()));
    out.push(("edcache: an error is passed on, not remembered".into(), e.is_err(), String::new()));
    let _ = std::fs::remove_file(&f);
    let held: Vec<Slot> = (0..SLOTS).filter_map(|_| slot().ok()).collect();
    out.push(("edcache: SLOTS slots can be held at once".into(), held.len() == SLOTS && running() >= SLOTS, format!("{}", running())));
    let waiter = std::thread::spawn(slot);
    std::thread::sleep(std::time::Duration::from_millis(150));
    let still = !waiter.is_finished();
    cancel();
    let res = waiter.join().map(|r| r.err()).unwrap_or(None);
    out.push(("edcache: one more waits, and gives up when cancelled".into(), still && res.as_deref() == Some("Cancelled"), format!("{still} {res:?}")));
    drop(held);
    let again = slot();
    out.push(("edcache: a slot is free again once given back".into(), again.is_ok(), String::new()));
    out
}
