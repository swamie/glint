use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

pub struct File {
    pub name: &'static str,
    pub url: &'static str,
    pub size: u64,
    pub sha256: &'static str,
}

/// A newer ffmpeg can ask for an NVIDIA driver that GeForce GTX 900 and 10 cards never get: its README
/// names the ffnvcodec (nv-codec-headers) it is built with.
pub const FFMPEG_TAG: &str = "8.1.2";
pub const FFMPEG: File = File {
    name: "ffmpeg-8.1.2-full_build-shared.zip",
    url: "https://github.com/GyanD/codexffmpeg/releases/download/8.1.2/ffmpeg-8.1.2-full_build-shared.zip",
    size: 105_925_481,
    sha256: "274923c68904a9b76c73b908f57923dafba81155856cd742138515ded570d066",
};
pub const FFMPEG_FILES: [&str; 9] =
    ["avutil-60.dll", "swresample-6.dll", "swscale-9.dll", "avcodec-62.dll", "avformat-62.dll", "avfilter-11.dll", "avdevice-62.dll", "ffprobe.exe", "ffmpeg.exe"];

pub const BLUR_TAG: &str = "v2.23";
#[cfg(windows)]
pub const BLUR: File = File {
    name: "blur-Windows-Installer-x64.exe",
    url: "https://github.com/f0e/blur/releases/download/v2.23/blur-Windows-Installer-x64.exe",
    size: 124_877_949,
    sha256: "3b4482997dca89a84ae7e886b6cd6c3f42efb313f01b434cd9f533bcc9449e56",
};

pub fn is_aside(file: &str, name: &str) -> bool {
    let (file, name) = (file.to_lowercase(), name.to_lowercase());
    let rest = file.strip_prefix(&name).unwrap_or_default();
    [".old", ".new", ".prev", ".tmp"].iter().any(|w| rest.strip_prefix(w).is_some_and(|id| id.is_empty() || id.starts_with('.')))
}

pub fn find(dir: &Path, name: &str, depth: u32) -> Option<PathBuf> {
    for e in fs::read_dir(dir).ok()?.flatten() {
        let p = e.path();
        if p.is_file() && p.file_name().is_some_and(|n| n.eq_ignore_ascii_case(name)) {
            return Some(p);
        }
        if p.is_dir() && depth > 0 {
            if let Some(found) = find(&p, name, depth - 1) {
                return Some(found);
            }
        }
    }
    None
}

#[derive(Debug)]
pub enum Why {
    NoCurl(io::Error),
    Cancelled,
    Failed(String),
}

const TRIES_WITHOUT_PROGRESS: u32 = 3;
const PROGRESS: u64 = 1_000_000;
const PAUSE: Duration = if cfg!(test) { Duration::from_millis(20) } else { Duration::from_secs(3) };
const CURL_CANNOT_RESUME: [i32; 2] = [33, 36];

fn len(p: &Path) -> u64 {
    fs::metadata(p).map(|m| m.len()).unwrap_or(0)
}

pub fn fetch(curl: &dyn Fn() -> Command, url: &str, to: &Path, size: u64, cancelled: &dyn Fn() -> bool, progress: &mut dyn FnMut(u64)) -> Result<(), Why> {
    let mut failed = 0;
    let mut furthest = if size > 0 { len(to) } else { u64::MAX };
    loop {
        if size == 0 || len(to) > size {
            let _ = fs::remove_file(to);
        }
        let from = len(to);
        progress(from);
        if size > 0 && from == size {
            return Ok(());
        }
        let mut cmd = curl();
        cmd.args(["--speed-limit", "1024", "--speed-time", "60"]);
        if from > 0 {
            cmd.args(["-C", "-"]);
        }
        let mut child = cmd.arg("-o").arg(to).arg(url).stdout(Stdio::null()).stderr(Stdio::piped()).spawn().map_err(Why::NoCurl)?;
        let ended = loop {
            if cancelled() {
                break Err(Why::Cancelled);
            }
            match child.try_wait() {
                Ok(Some(s)) => break Ok(s),
                Ok(None) => std::thread::sleep(Duration::from_millis(150)),
                Err(e) => break Err(Why::Failed(e.to_string())),
            }
            progress(len(to));
        };
        let status = match ended {
            Ok(s) => s,
            Err(why) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = fs::remove_file(to);
                return Err(why);
            }
        };
        let got = len(to);
        if status.success() && got > 0 && (size == 0 || got == size) {
            progress(got);
            if cancelled() {
                let _ = fs::remove_file(to);
                return Err(Why::Cancelled);
            }
            return Ok(());
        }
        let mut said = String::new();
        if let Some(mut e) = child.stderr.take() {
            let _ = e.read_to_string(&mut said);
        }
        if status.code().is_some_and(|c| CURL_CANNOT_RESUME.contains(&c)) {
            let _ = fs::remove_file(to);
        }
        failed += 1;
        if got >= furthest.saturating_add(PROGRESS) {
            failed = 0;
            furthest = got;
        }
        if failed >= TRIES_WITHOUT_PROGRESS {
            let said = said.lines().last().unwrap_or_default().trim().trim_start_matches("curl: ");
            return Err(Why::Failed(if said.is_empty() { format!("{got} of {size} bytes") } else { said.chars().take(160).collect() }));
        }
        let until = std::time::Instant::now() + PAUSE;
        while std::time::Instant::now() < until {
            if cancelled() {
                let _ = fs::remove_file(to);
                return Err(Why::Cancelled);
            }
            std::thread::sleep(PAUSE / 20);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Arc;

    const SIZE: usize = 5_000_000;

    fn body() -> Vec<u8> {
        (0..SIZE as u32).map(|i| (i.wrapping_mul(2_654_435_761) >> 24) as u8).collect()
    }

    fn server(hang_up_after: Vec<usize>, ranges: bool) -> (String, Arc<AtomicU64>) {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/file", l.local_addr().unwrap());
        let sent = Arc::new(AtomicU64::new(0));
        let count = sent.clone();
        std::thread::spawn(move || {
            let mut hang_up_after = hang_up_after.into_iter();
            for mut s in l.incoming().flatten() {
                let mut from = 0;
                for line in BufReader::new(s.try_clone().unwrap()).lines().map_while(Result::ok).take_while(|l| !l.is_empty()) {
                    if let Some(r) = line.to_lowercase().strip_prefix("range: bytes=").filter(|_| ranges) {
                        from = r.trim_end_matches('-').parse().unwrap();
                    }
                }
                let body = body();
                let head = if from > 0 { format!("206 Partial Content\r\nContent-Range: bytes {from}-{}/{SIZE}", SIZE - 1) } else { "200 OK".into() };
                let _ = write!(s, "HTTP/1.1 {head}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", SIZE - from);
                let to = hang_up_after.next().map_or(SIZE, |n| (from + n).min(SIZE));
                let _ = s.write_all(&body[from..to]);
                count.fetch_add((to - from) as u64, Ordering::SeqCst);
            }
        });
        (url, sent)
    }

    fn curl() -> Command {
        let mut c = Command::new(if cfg!(windows) { "curl.exe" } else { "curl" });
        c.args(["-sS", "--fail"]);
        c
    }

    fn at(name: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("glint-downloads-{}-{name}", std::process::id()));
        let _ = fs::remove_file(&p);
        p
    }

    fn get(url: &str, to: &Path, size: u64) -> Result<(), Why> {
        fetch(&curl, url, to, size, &|| false, &mut |_| {})
    }

    #[test]
    fn a_dropped_connection_goes_on_from_what_is_there() {
        let (url, sent) = server(vec![2_000_000, 1_500_000], true);
        let to = at("drops");
        get(&url, &to, SIZE as u64).unwrap();
        assert!(fs::read(&to).unwrap() == body());
        assert_eq!(sent.load(Ordering::SeqCst), SIZE as u64, "no byte was sent twice");
        let _ = fs::remove_file(&to);
    }

    #[test]
    fn a_failed_download_goes_on_at_the_next_call() {
        let (url, sent) = server(vec![3_000_000, 0, 0, 0], true);
        let to = at("retry");
        assert!(matches!(get(&url, &to, SIZE as u64), Err(Why::Failed(_))));
        assert_eq!(len(&to), 3_000_000);
        get(&url, &to, SIZE as u64).unwrap();
        assert!(fs::read(&to).unwrap() == body());
        assert_eq!(sent.load(Ordering::SeqCst), SIZE as u64);
        get("http://127.0.0.1:9/", &to, SIZE as u64).expect("a complete file is not asked for again");
        let _ = fs::remove_file(&to);
    }

    #[test]
    fn a_server_without_ranges_sends_all_of_it_again() {
        let (url, _) = server(vec![2_000_000], false);
        let to = at("ranges");
        get(&url, &to, SIZE as u64).unwrap();
        assert!(fs::read(&to).unwrap() == body());
        let _ = fs::remove_file(&to);
    }

    #[test]
    fn a_connection_that_drops_at_the_same_place_is_given_up() {
        for (size, ranges, name) in [(0, true, "endless-unknown"), (SIZE as u64, false, "endless-ranges")] {
            let (url, sent) = server(vec![2_000_000; 40], ranges);
            let to = at(name);
            assert!(matches!(get(&url, &to, size), Err(Why::Failed(_))), "{name}");
            assert!(sent.load(Ordering::SeqCst) <= 14_000_000, "{name}: {}", sent.load(Ordering::SeqCst));
            let _ = fs::remove_file(&to);
        }
    }

    #[test]
    fn a_file_of_unknown_size_starts_again() {
        let (url, _) = server(vec![2_000_000], true);
        let to = at("unknown");
        fs::write(&to, b"left over").unwrap();
        get(&url, &to, 0).unwrap();
        assert!(fs::read(&to).unwrap() == body());
        let _ = fs::remove_file(&to);
    }

    #[test]
    fn cancel_leaves_nothing_behind() {
        let (url, _) = server(vec![2_000_000, 0], true);
        let to = at("cancel");
        let r = fetch(&curl, &url, &to, SIZE as u64, &|| len(&to) > 0, &mut |_| {});
        assert!(matches!(r, Err(Why::Cancelled)) && !to.exists());
    }

    #[test]
    fn nothing_there_fails_after_a_few_tries() {
        let to = at("nothing");
        assert!(matches!(get("http://127.0.0.1:9/", &to, 10), Err(Why::Failed(_))) && !to.exists());
        assert!(matches!(fetch(&|| Command::new("glint-no-such-program"), "http://127.0.0.1:9/", &to, 10, &|| false, &mut |_| {}), Err(Why::NoCurl(_))));
    }

    #[test]
    fn a_program_is_put_in_place_after_the_dlls_it_needs() {
        let first_program = FFMPEG_FILES.iter().position(|f| f.ends_with(".exe")).unwrap();
        assert!(FFMPEG_FILES[..first_program].iter().all(|f| f.ends_with(".dll")) && FFMPEG_FILES[first_program..] == ["ffprobe.exe", "ffmpeg.exe"]);
    }

    #[test]
    fn leftovers_of_a_swap_are_known_by_name() {
        for n in ["ffmpeg.exe.old", "FFmpeg.exe.old.1a2b", "ffmpeg.exe.new.1a2b", "ffmpeg.exe.prev", "ffmpeg.exe.tmp"] {
            assert!(is_aside(n, "ffmpeg.exe"), "{n}");
        }
        for n in ["ffmpeg.exe", "ffmpeg.exe.older", "ffmpeg.exe.txt", "my ffmpeg.exe.old"] {
            assert!(!is_aside(n, "ffmpeg.exe"), "{n}");
        }
    }
}
