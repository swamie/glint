use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::time::{Duration, Instant};

pub struct Report {
    pub path: PathBuf,
    pub passed: u32,
    pub failed: u32,
}

impl Report {
    pub fn new(path: impl Into<PathBuf>) -> Self {
        Report { path: path.into(), passed: 0, failed: 0 }
    }

    pub fn line(&self, text: &str) {
        if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(&self.path) {
            let _ = writeln!(f, "{text}");
        }
    }

    pub fn check(&mut self, name: &str, ok: bool, detail: impl AsRef<str>) {
        if ok {
            self.passed += 1;
        } else {
            self.failed += 1;
        }
        let tag = if ok { "PASS" } else { "FAIL" };
        let detail = detail.as_ref();
        if detail.is_empty() {
            self.line(&format!("{tag} {name}"));
        } else {
            self.line(&format!("{tag} {name} - {detail}"));
        }
    }
}

pub fn wait_until(secs: f64, poll_ms: u64, mut cond: impl FnMut() -> bool) -> bool {
    let until = Instant::now() + Duration::from_secs_f64(secs);
    while Instant::now() < until {
        if cond() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(poll_ms));
    }
    cond()
}
