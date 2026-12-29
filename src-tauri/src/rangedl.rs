use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::Duration;

pub const PIECE_BYTES: u64 = 4 * 1024 * 1024;
pub const PARALLEL: usize = 4;
const PIECE_TIMEOUT: &str = "300";

/// The length of the whole file, read from the headers curl printed for a `Range: bytes=0-0`
/// request (every hop of a redirect prints its own block; the last one counts). None unless the
/// last answer is a 206 with a `Content-Range: bytes 0-0/<length>`.
pub fn total_from_headers(headers: &str) -> Option<u64> {
    let mut partial = false;
    let mut total = None;
    for line in headers.lines() {
        let line = line.trim();
        if line.starts_with("HTTP/") {
            partial = line.split_whitespace().nth(1) == Some("206");
            total = None;
        } else if let Some((name, value)) = line.split_once(':') {
            if name.trim().eq_ignore_ascii_case("content-range") {
                total = value.trim().strip_prefix("bytes").and_then(|v| v.rsplit_once('/')).and_then(|(_, n)| n.trim().parse::<u64>().ok());
            }
        }
    }
    total.filter(|n| partial && *n > 0)
}

pub fn pieces(total: u64) -> Vec<(u64, u64)> {
    (0..total.div_ceil(PIECE_BYTES)).map(|n| (n * PIECE_BYTES, ((n + 1) * PIECE_BYTES).min(total) - 1)).collect()
}

fn len(p: &Path) -> u64 {
    fs::metadata(p).map(|m| m.len()).unwrap_or(0)
}

pub fn fetch(curl: &(dyn Fn() -> Command + Sync), url: &str, dest: &Path, work: &Path, expect: u64, progress: &mut dyn FnMut(f32)) -> Result<u64, String> {
    let null = if cfg!(windows) { "NUL" } else { "/dev/null" };
    let out = curl().args(["--max-time", "20", "-r", "0-0", "-D", "-", "-o", null]).arg(url).stdout(Stdio::piped()).stderr(Stdio::null()).output().map_err(|e| format!("could not run curl: {e}"))?;
    if !out.status.success() {
        return Err("the server did not answer a range request".into());
    }
    let total = total_from_headers(&String::from_utf8_lossy(&out.stdout)).ok_or("the server does not serve byte ranges")?;
    if expect > 0 && total != expect {
        return Err(format!("the server reports {total} bytes, the release says {expect}"));
    }
    let plan = pieces(total);
    if plan.len() < 2 {
        return Err("the file is too small to split".into());
    }

    let part = |n: usize| -> PathBuf { work.join(format!("piece-{n}.part")) };
    let next = AtomicUsize::new(0);
    let stop = AtomicBool::new(false);
    let failed: Mutex<Option<String>> = Mutex::new(None);
    let get = |n: usize| -> Result<(), String> {
        let (from, to) = plan[n];
        let file = part(n);
        let mut why = String::new();
        for _ in 0..2 {
            let _ = fs::remove_file(&file);
            let mut child = curl()
                .args(["--max-time", PIECE_TIMEOUT, "-r", &format!("{from}-{to}"), "-o"])
                .arg(&file)
                .arg(url)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| format!("could not run curl: {e}"))?;
            let status = loop {
                match child.try_wait() {
                    Ok(Some(s)) => break s,
                    Ok(None) if stop.load(Ordering::SeqCst) => {
                        let _ = child.kill();
                        let _ = child.wait();
                        return Err("stopped".into());
                    }
                    Ok(None) => std::thread::sleep(Duration::from_millis(50)),
                    Err(e) => return Err(format!("piece {n}: {e}")),
                }
            };
            // A server that ignores the range sends the whole file: the length gives that away.
            let got = len(&file);
            if status.success() && got == to - from + 1 {
                return Ok(());
            }
            why = format!("piece {n} failed (curl {}, {got} of {} bytes)", status.code().unwrap_or(-1), to - from + 1);
        }
        Err(why)
    };
    std::thread::scope(|sc| {
        let handles: Vec<_> = (0..plan.len().min(PARALLEL))
            .map(|_| {
                sc.spawn(|| loop {
                    let n = next.fetch_add(1, Ordering::SeqCst);
                    if n >= plan.len() || stop.load(Ordering::SeqCst) {
                        return;
                    }
                    if let Err(e) = get(n) {
                        let mut f = failed.lock().unwrap_or_else(|e| e.into_inner());
                        if f.is_none() {
                            *f = Some(e);
                        }
                        stop.store(true, Ordering::SeqCst);
                        return;
                    }
                })
            })
            .collect();
        let mut best = 0u64;
        while !handles.iter().all(|h| h.is_finished()) {
            let have: u64 = (0..plan.len().min(next.load(Ordering::SeqCst))).map(|n| len(&part(n))).sum();
            if have > best {
                best = have;
                progress((best as f32 / total as f32).min(1.0));
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    });
    let clear = || {
        for n in 0..plan.len() {
            let _ = fs::remove_file(part(n));
        }
    };
    if let Some(e) = failed.into_inner().unwrap_or_else(|e| e.into_inner()) {
        clear();
        return Err(e);
    }

    let joined = (|| -> io::Result<u64> {
        let mut out = fs::File::create(dest)?;
        let mut written = 0;
        for n in 0..plan.len() {
            written += io::copy(&mut fs::File::open(part(n))?, &mut out)?;
        }
        out.sync_all()?;
        Ok(written)
    })();
    clear();
    match joined {
        Ok(n) if n == total => {
            progress(1.0);
            Ok(total)
        }
        Ok(n) => {
            let _ = fs::remove_file(dest);
            Err(format!("the joined file is {n} bytes, not {total}"))
        }
        Err(e) => {
            let _ = fs::remove_file(dest);
            Err(format!("could not join the pieces: {e}"))
        }
    }
}
