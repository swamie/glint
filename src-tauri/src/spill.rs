use crate::util;
use std::fs::{self, File};
use std::io;
#[cfg(unix)]
use std::os::unix::fs::FileExt;
#[cfg(windows)]
use std::os::windows::fs::FileExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::OnceLock;

pub struct Seg {
    path: PathBuf,
    file: Option<File>,
}

impl Seg {
    pub fn create(dir: &Path, tag: &str) -> io::Result<Seg> {
        static SEQ: AtomicU32 = AtomicU32::new(0);
        fs::create_dir_all(dir)?;
        let path = dir.join(format!("glint-{}-{}-{}.buf", std::process::id(), tag, SEQ.fetch_add(1, Ordering::Relaxed)));
        let file = fs::OpenOptions::new().read(true).write(true).create(true).truncate(true).open(&path)?;
        Ok(Seg { path, file: Some(file) })
    }

    pub fn write_at(&self, mut data: &[u8], mut off: u64) -> io::Result<()> {
        let file = self.file.as_ref().ok_or(io::ErrorKind::NotFound)?;
        while !data.is_empty() {
            #[cfg(windows)]
            let n = file.seek_write(data, off)?;
            #[cfg(unix)]
            let n = file.write_at(data, off)?;
            if n == 0 {
                return Err(io::ErrorKind::WriteZero.into());
            }
            data = &data[n..];
            off += n as u64;
        }
        Ok(())
    }

    pub fn read_at(&self, mut buf: &mut [u8], mut off: u64) -> io::Result<()> {
        let file = self.file.as_ref().ok_or(io::ErrorKind::NotFound)?;
        while !buf.is_empty() {
            #[cfg(windows)]
            let n = file.seek_read(buf, off)?;
            #[cfg(unix)]
            let n = file.read_at(buf, off)?;
            if n == 0 {
                return Err(io::ErrorKind::UnexpectedEof.into());
            }
            buf = &mut buf[n..];
            off += n as u64;
        }
        Ok(())
    }
}

impl Drop for Seg {
    fn drop(&mut self) {
        self.file.take();
        let path = std::mem::take(&mut self.path);
        match deleter() {
            Some(tx) => {
                if let Err(e) = tx.send(Job::Delete(path)) {
                    if let Job::Delete(p) = e.0 {
                        let _ = fs::remove_file(p);
                    }
                }
            }
            None => {
                let _ = fs::remove_file(path);
            }
        }
    }
}

enum Job {
    Delete(PathBuf),
    Sync(Sender<()>),
}

fn deleter() -> Option<&'static Sender<Job>> {
    DELETER
        .get_or_init(|| {
            let (tx, rx) = mpsc::channel::<Job>();
            std::thread::Builder::new()
                .name("buf-delete".into())
                .spawn(move || {
                    for job in rx {
                        match job {
                            Job::Delete(p) => {
                                let _ = fs::remove_file(p);
                            }
                            Job::Sync(done) => {
                                let _ = done.send(());
                            }
                        }
                    }
                })
                .ok()
                .map(|_| tx)
        })
        .as_ref()
}

static DELETER: OnceLock<Option<Sender<Job>>> = OnceLock::new();

pub fn drain(max: std::time::Duration) {
    let Some(Some(tx)) = DELETER.get() else { return };
    let (done, wait) = mpsc::channel::<()>();
    if tx.send(Job::Sync(done)).is_ok() {
        let _ = wait.recv_timeout(max);
    }
}

pub fn dir(custom: &str) -> PathBuf {
    if !custom.trim().is_empty() {
        return PathBuf::from(custom.trim());
    }
    if cfg!(test) || std::env::var_os("GLINT_DATA_DIR").is_some() {
        return util::data_dir().join("buffer");
    }
    #[cfg(windows)]
    if let Some(home) = crate::store::home() {
        return home.join("buffer");
    }
    match std::env::var_os("LOCALAPPDATA") {
        Some(d) => PathBuf::from(d).join("Glint").join("buffer"),
        None => util::data_dir().join("buffer"),
    }
}

pub fn window(mode: &str, ram_secs: f64, max_secs: f64) -> Option<f64> {
    match mode {
        "ram" => None,
        "disk" => Some(0.0),
        _ if max_secs <= ram_secs + 15.0 => None,
        _ => Some(ram_secs.max(5.0)),
    }
}

pub fn clean(dir: &Path) {
    let name_of = |p: &str| p.rsplit(['\\', '/']).next().unwrap_or("").to_lowercase();
    let own = crate::win::exe_of(std::process::id()).map(|p| name_of(&p));
    // Windows gives the number of an ended Glint to other programs.
    let in_use = |pid: u32| crate::win::process_alive(pid) && crate::win::exe_of(pid).is_none_or(|p| own.is_none() || Some(name_of(&p)) == own);
    let Ok(entries) = fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let Some(rest) = name.strip_prefix("glint-").filter(|_| name.ends_with(".buf")) else { continue };
        let pid: u32 = rest.split('-').next().and_then(|p| p.parse().ok()).unwrap_or(0);
        if pid != std::process::id() && !in_use(pid) {
            let _ = fs::remove_file(e.path());
        }
    }
}

#[cfg(windows)]
pub fn free_space(dir: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    // The folder may not exist yet: ask about its nearest existing parent.
    let mut p = dir.to_path_buf();
    while !p.exists() {
        if !p.pop() {
            return None;
        }
    }
    let wide: Vec<u16> = p.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    let mut free = 0u64;
    unsafe { GetDiskFreeSpaceExW(PCWSTR(wide.as_ptr()), Some(&mut free), None, None).ok()? };
    Some(free)
}

#[cfg(not(windows))]
pub fn free_space(dir: &Path) -> Option<u64> {
    let mut p = dir.to_path_buf();
    while !p.exists() {
        if !p.pop() {
            return None;
        }
    }
    crate::plat::free_space(&p)
}
