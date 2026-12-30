use crate::core::Core;
use crate::library::{self, ClipMeta};
use crate::settings::Settings;
use crate::util;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

pub const KIND: &str = "shot";
pub const EXTS: &[&str] = &["png", "jpg", "jpeg", "webp"];
const LIMIT: Duration = Duration::from_secs(30);

pub fn is_shot_path(path: &Path) -> bool {
    path.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).is_some_and(|e| EXTS.contains(&e.as_str()))
}

pub fn ext(format: &str) -> &'static str {
    match format.trim().to_ascii_lowercase().as_str() {
        "jpg" | "jpeg" => "jpg",
        _ => "png",
    }
}

/// ffmpeg's output options for one picture in format `ext`. PNG: 8-bit RGB, lossless. JPG: quality 2 of
/// 31 (about 95 %), full-range colour without chroma halving, so text in a game's interface stays sharp.
fn encode_args(ext: &str) -> Vec<&'static str> {
    if ext == "jpg" {
        vec!["-c:v", "mjpeg", "-q:v", "2", "-pix_fmt", "yuvj444p"]
    } else {
        vec!["-c:v", "png", "-pix_fmt", "rgb24", "-compression_level", "1"]
    }
}

fn run(ffmpeg: &Path, input: &[String], out: &Path, ext: &str) -> Result<(), String> {
    let mut pick = vec!["-an", "-sn", "-dn", "-map", "0:v:0"];
    if ext == "jpg" {
        // Whoever opens a JPG takes it for BT.601, and ffmpeg would leave a BT.709 video as it is.
        pick.extend(["-vf", "scale=out_color_matrix=bt601:out_range=pc"]);
    }
    run_with(ffmpeg, input, &pick, out, ext, LIMIT)
}

fn run_with(ffmpeg: &Path, input: &[String], pick: &[&str], out: &Path, ext: &str, limit: Duration) -> Result<(), String> {
    let _ = fs::remove_file(out);
    let mut cmd = util::hidden_cmd(ffmpeg);
    cmd.args(["-hide_banner", "-loglevel", "error", "-y"]).args(input).args(pick);
    // `-update 1`: one file that each picture replaces, so the last one decoded is the one kept.
    cmd.args(encode_args(ext)).args(["-f", "image2", "-update", "1"]).arg(library::long_path(out));
    let ran = library::run_limited(&mut cmd, limit);
    if ran.timed_out {
        return Err("ffmpeg took too long to make the picture".into());
    }
    if let Some(e) = ran.start_error {
        return Err(format!("ffmpeg did not start: {e}"));
    }
    match fs::metadata(out) {
        Ok(m) if m.len() > 0 && ran.code == Some(0) => Ok(()),
        _ => Err(format!("ffmpeg made no picture: {}", util::last_lines(&ran.stderr, 2))),
    }
}

pub fn last_picture(ffmpeg: &Path, ts: &Path, out: &Path, ext: &str) -> Result<(), String> {
    let file = library::long_path(ts).to_string_lossy().into_owned();
    let quick = ["-sseof", "-0.1", "-f", "mpegts", "-i", &file].map(String::from);
    if run(ffmpeg, &quick, out, ext).is_ok() {
        return Ok(());
    }
    let whole = ["-f", "mpegts", "-i", &file].map(String::from);
    run(ffmpeg, &whole, out, ext)
}

pub fn picture_at(ffmpeg: &Path, video: &Path, at: f64, out: &Path, ext: &str) -> Result<(), String> {
    let file = library::long_path(video).to_string_lossy().into_owned();
    let at = if at.is_finite() { at.max(0.0) } else { 0.0 };
    let exact = ["-ss".to_string(), format!("{at:.3}"), "-i".into(), file.clone(), "-frames:v".into(), "1".into()];
    if run(ffmpeg, &exact, out, ext).is_ok() {
        return Ok(());
    }
    let end = ["-sseof", "-0.25", "-i", &file].map(String::from);
    run(ffmpeg, &end, out, ext)
}

pub fn moment_text(at: f64) -> String {
    let s = if at.is_finite() { at.max(0.0).floor() as u64 } else { 0 };
    if s >= 3600 {
        format!("{}-{:02}-{:02}", s / 3600, s / 60 % 60, s % 60)
    } else {
        format!("{}-{:02}", s / 60, s % 60)
    }
}

fn dir_for(s: &Settings, game: &str) -> PathBuf {
    let folder = if s.game_folders { util::game_folder(game) } else { String::new() };
    if folder.is_empty() { PathBuf::from(&s.clips_dir) } else { PathBuf::from(&s.clips_dir).join(folder) }
}

fn keep(core: &Core, s: &Settings, ffmpeg: &Path, made: &Path, title: &str, game: &str, ext: &str) -> Result<ClipMeta, String> {
    let dir = dir_for(s, game);
    fs::create_dir_all(&dir).map_err(|e| crate::cfa::explain(format!("Cannot create the clips folder: {e}"), &dir))?;
    let base = util::sanitize_filename(title);
    let reserved = crate::clip::reserve_path(&dir, &base, ext);
    let staged = crate::cfa::stage(&reserved);
    let moved = if staged == reserved {
        fs::rename(made, &reserved).or_else(|_| fs::copy(made, &reserved).map(|_| ()))
    } else {
        fs::rename(made, &staged).or_else(|_| fs::copy(made, &staged).map(|_| ()))
    };
    let _ = fs::remove_file(made);
    if let Err(e) = moved {
        let _ = fs::remove_file(&reserved);
        return Err(crate::cfa::explain(format!("The screenshot could not be saved: {e}"), &reserved));
    }
    let file = if staged == reserved {
        reserved
    } else {
        match crate::cfa::land(&staged, &reserved) {
            Ok(()) => reserved,
            Err(_) => {
                let _ = fs::remove_file(&reserved);
                crate::cfa::keep(&staged, &base, ext)?
            }
        }
    };
    Ok(add_to_library(core, ffmpeg, &PathBuf::from(&s.clips_dir), &file, title, game))
}

pub(crate) fn add_to_library(core: &Core, ffmpeg: &Path, clips_dir: &Path, file: &Path, title: &str, game: &str) -> ClipMeta {
    let mut meta = library::register(ffmpeg, file, title, game, KIND);
    meta.audio_tracks = 0;
    meta.duration = 0.0;
    meta.fps = 0;
    let p = file.to_string_lossy();
    meta.folder = if crate::core::in_clips_dir(clips_dir, &p) { crate::core::folder_of(clips_dir, &p) } else { String::new() };
    core.lib.lock().unwrap().add(meta.clone());
    core.emit("clips-changed", meta.id.clone());
    meta
}

fn work(name: &str, ext: &str) -> PathBuf {
    util::tmp_dir().join(format!("shot-{}-{name}.{ext}", util::new_id()))
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Target {
    Clip,
    Monitor(u32),
    All,
}

pub const ALL_MONITORS: i32 = -2;

pub fn target(setting: &str, monitor: i32, count: usize, mouse: Option<u32>, from_key: bool) -> Target {
    if monitor >= 0 && (monitor as usize) < count {
        return Target::Monitor(monitor as u32);
    }
    let all = if count > 1 { Target::All } else { Target::Clip };
    if monitor == ALL_MONITORS {
        return all;
    }
    match setting.trim() {
        "clip" => Target::Clip,
        "all" => all,
        _ => match mouse {
            Some(m) if from_key && (m as usize) < count => Target::Monitor(m),
            _ => Target::Clip,
        },
    }
}

pub fn monitor_at(rects: &[(i32, i32, u32, u32)], x: i32, y: i32) -> Option<usize> {
    let dist = |&(rx, ry, w, h): &(i32, i32, u32, u32)| {
        let dx = if x < rx { rx - x } else if x >= rx + w as i32 { x - (rx + w as i32 - 1) } else { 0 };
        let dy = if y < ry { ry - y } else if y >= ry + h as i32 { y - (ry + h as i32 - 1) } else { 0 };
        dx as i64 * dx as i64 + dy as i64 * dy as i64
    };
    rects.iter().enumerate().min_by_key(|(_, r)| dist(r)).map(|(i, _)| i)
}

enum Miss {
    Unavailable(String),
    Failed(String),
}

/// Clips smaller than the screen would make a small screenshot. The screen itself comes a little later and costs the
/// graphics card something, so whatever is played keeps the moment of the key press. Another shape was chosen on purpose.
fn screen_is_better(clip: (u32, u32), screen: (u32, u32), playing: bool) -> bool {
    let same_shape = (clip.0 as f64 * screen.1 as f64 / (clip.1 as f64 * screen.0 as f64) - 1.0).abs() < 0.01;
    clip.0 < screen.0 && clip.1 < screen.1 && same_shape && !playing
}

fn playing(core: &Core) -> bool {
    core.game_running().is_some() || crate::win::foreground().is_some_and(|f| f.fullscreen && !crate::shotpop::is_desktop(&f.class))
}

fn buffer_picture(core: &Core, s: &Settings, ffmpeg: &Path, mon: u32, primary: bool, ext: &str) -> Result<PathBuf, Miss> {
    if !core.rec.is_running() {
        return Err(Miss::Unavailable("Clipping is paused".into()));
    }
    let game_shot = crate::capmode::game_mode(s) && primary;
    if game_shot && !core.rec.game_capturing() {
        return Err(Miss::Unavailable("No game is running".into()));
    }
    let snapped = if game_shot { core.rec.snapshot_game(0.05) } else { core.rec.snapshot(0.05, if primary { None } else { Some(mon) }) };
    let (snap, _, _, cfg) = snapped.map_err(Miss::Unavailable)?;
    let ts = work("buffer", "ts");
    let wrote = fs::File::create(&ts).and_then(|mut f| {
        f.write_all(&snap.header)?;
        snap.gops.iter().try_for_each(|g| g.write_to(&mut f))?;
        f.flush()
    });
    let out = work("picture", ext);
    // The buffer is taken first: if the screen fails, the picture is still from the key press.
    let screen = crate::win::monitors().iter().find(|m| m.index == mon).map_or((0, 0), |m| (m.width, m.height));
    if !cfg.game && screen_is_better((cfg.width, cfg.height), screen, playing(core)) {
        let started = std::time::Instant::now();
        match grab_within(ffmpeg, mon, &out, ext, QUICK_LIMIT) {
            Ok(()) => {
                util::log(&format!("screenshot: the clips are {}x{}, so monitor {} itself was taken, in {} ms", cfg.width, cfg.height, mon + 1, started.elapsed().as_millis()));
                let _ = fs::remove_file(&ts);
                return Ok(out);
            }
            Err(e) => util::log(&format!("screenshot: monitor {} itself could not be taken, so the buffer is used: {e}", mon + 1)),
        }
    }
    let made = wrote.map_err(|e| format!("The buffer could not be read: {e}")).and_then(|_| last_picture(ffmpeg, &ts, &out, ext));
    let _ = fs::remove_file(&ts);
    match made {
        Ok(()) => Ok(out),
        Err(e) => {
            let _ = fs::remove_file(&out);
            Err(Miss::Failed(e))
        }
    }
}

const GRAB_LIMIT: Duration = Duration::from_secs(10);
/// When the buffer has a picture anyway.
const QUICK_LIMIT: Duration = Duration::from_secs(3);

pub fn grab_args(monitor: u32, method: &str, no_border: bool, src: Option<&crate::win::MonitorSource>) -> Vec<String> {
    let filter = if method == "wgc" {
        format!("gfxcapture=monitor_idx={monitor}:max_framerate=30:capture_cursor=0{},hwdownload,format=bgra", if no_border { ":display_border=0" } else { "" })
    } else {
        format!("ddagrab=output_idx={monitor}:framerate=30:draw_mouse=0,hwdownload,format=bgra")
    };
    crate::recorder::retarget(vec!["-filter_complex".into(), filter], monitor, src)
}

pub fn grab_monitor(ffmpeg: &Path, monitor: u32, out: &Path, ext: &str) -> Result<(), String> {
    grab_within(ffmpeg, monitor, out, ext, GRAB_LIMIT)
}

fn grab_within(ffmpeg: &Path, monitor: u32, out: &Path, ext: &str, limit: Duration) -> Result<(), String> {
    if cfg!(not(windows)) {
        let _ = (ffmpeg, monitor, out, ext, limit);
        return Err("Screenshots of a screen that is not being clipped work on Windows only".into());
    }
    let method = crate::recorder::resolve_method(ffmpeg, "auto");
    let method = if method == "wgc" { "wgc" } else { "dda" };
    let (_, no_border) = crate::recorder::gfx_caps(ffmpeg);
    let input = grab_args(monitor, method, no_border, crate::win::monitor_source(monitor).as_ref());
    // Graphics Capture hands over the screen at once and then only when it changes: the first picture.
    // Desktop Duplication repeats the screen at its rate: the second, never a blank first one.
    let frames = if method == "wgc" { "1" } else { "2" };
    crate::pvrun::make_room_for(&input);
    run_with(ffmpeg, &input, &["-frames:v", frames], out, ext, limit)
}

pub fn stitch(ffmpeg: &Path, parts: &[(PathBuf, i32, i32)], out: &Path, ext: &str) -> Result<(), String> {
    let sized: Vec<(&PathBuf, i32, i32, i32, i32)> = parts
        .iter()
        .filter_map(|(p, x, y)| library::probe(ffmpeg, p, false).filter(|q| q.width > 0 && q.height > 0).map(|q| (p, *x, *y, q.width as i32, q.height as i32)))
        .collect();
    if sized.is_empty() {
        return Err("No screen could be taken".into());
    }
    let (x0, y0) = (sized.iter().map(|s| s.1).min().unwrap_or(0), sized.iter().map(|s| s.2).min().unwrap_or(0));
    let (x1, y1) = (sized.iter().map(|s| s.1 + s.3).max().unwrap_or(0), sized.iter().map(|s| s.2 + s.4).max().unwrap_or(0));
    let mut input = Vec::new();
    for (p, ..) in &sized {
        input.push("-i".to_string());
        input.push(library::long_path(p).to_string_lossy().into_owned());
    }
    let mut graph = format!("color=c=black:s={}x{}:r=1:d=1,format=rgb24[c0]", x1 - x0, y1 - y0);
    for (i, (_, x, y, ..)) in sized.iter().enumerate() {
        graph += &format!(";[c{i}][{i}:v]overlay={}:{}:format=rgb[c{}]", x - x0, y - y0, i + 1);
    }
    input.push("-filter_complex".into());
    input.push(graph);
    let last = format!("[c{}]", sized.len());
    run_with(ffmpeg, &input, &["-map", &last, "-frames:v", "1"], out, ext, LIMIT)
}

fn grab_all(ffmpeg: &Path, mons: &[crate::win::Monitor], ext: &str) -> Result<PathBuf, String> {
    let jobs: Vec<_> = mons
        .iter()
        .map(|m| {
            let (ffmpeg, idx, x, y) = (ffmpeg.to_path_buf(), m.index, m.x, m.y);
            std::thread::spawn(move || {
                let out = work(&format!("screen{idx}"), "png");
                match grab_monitor(&ffmpeg, idx, &out, "png") {
                    Ok(()) => Some((out, x, y)),
                    Err(e) => {
                        util::log(&format!("screenshot: monitor {} could not be taken: {e}", idx + 1));
                        let _ = fs::remove_file(&out);
                        None
                    }
                }
            })
        })
        .collect();
    let parts: Vec<(PathBuf, i32, i32)> = jobs.into_iter().filter_map(|j| j.join().ok().flatten()).collect();
    let out = work("all", ext);
    let made = stitch(ffmpeg, &parts, &out, ext);
    for (p, ..) in &parts {
        let _ = fs::remove_file(p);
    }
    match made {
        Ok(()) => Ok(out),
        Err(e) => {
            let _ = fs::remove_file(&out);
            Err(e)
        }
    }
}

fn one_monitor(core: &Core, s: &Settings, ffmpeg: &Path, mon: u32, cap: u32, ext: &str) -> Result<(PathBuf, String), String> {
    let primary = mon == cap;
    let game = if primary { core.game_now() } else { "Desktop".to_string() };
    match buffer_picture(core, s, ffmpeg, mon, primary, ext) {
        Ok(p) => Ok((p, game)),
        Err(Miss::Failed(e)) => Err(e),
        Err(Miss::Unavailable(why)) => {
            util::log(&format!("screenshot: no buffer of monitor {} ({why}): the screen itself", mon + 1));
            let out = work("screen", ext);
            match grab_monitor(ffmpeg, mon, &out, ext) {
                Ok(()) => Ok((out, if primary && crate::capmode::game_mode(s) { "Desktop".to_string() } else { game })),
                Err(e) => {
                    let _ = fs::remove_file(&out);
                    util::log(&format!("screenshot: the screen could not be taken either: {e}"));
                    Err(why)
                }
            }
        }
    }
}

pub fn take(core: &Arc<Core>, monitor: i32, from_key: bool) -> Result<ClipMeta, String> {
    let s = core.settings();
    let mons = crate::win::monitors();
    let count = mons.len().max(1);
    let cap = crate::core::capture_monitor(&s, count);
    let rects: Vec<_> = mons.iter().map(|m| (m.x, m.y, m.width, m.height)).collect();
    let mouse = crate::win::cursor_pos().and_then(|(x, y)| monitor_at(&rects, x, y)).map(|i| mons[i].index);
    let tgt = target(&s.screenshot_screen, monitor, count, mouse, from_key);
    let Some(ffmpeg) = util::find_exe(&s.ffmpeg_path, "ffmpeg") else {
        core.toast("Screenshot failed", "ffmpeg.exe was not found");
        return Err("ffmpeg.exe was not found".into());
    };
    let ext = ext(&s.screenshot_format);
    let started = std::time::Instant::now();
    let made = match tgt {
        Target::Clip => one_monitor(core, &s, &ffmpeg, cap, cap, ext),
        Target::Monitor(m) => one_monitor(core, &s, &ffmpeg, m, cap, ext),
        Target::All => grab_all(&ffmpeg, &mons, ext).map(|p| (p, "Desktop".to_string())),
    };
    let (out, game) = match made {
        Ok(v) => v,
        Err(e) => {
            util::log(&format!("screenshot ({tgt:?}): failed: {e}"));
            core.toast(if e == "Clipping is paused" || e == "No game is running" { e.as_str() } else { "Screenshot failed" }, &e);
            return Err(e);
        }
    };
    crate::sound::play_for(&s, crate::sound::Which::Shot);
    let title = crate::naming::clip_title(&s.clip_name, &game, 0.0);
    match keep(core, &s, &ffmpeg, &out, &title, &game, ext) {
        Ok(meta) => {
            util::log(&format!("screenshot ({tgt:?}, mouse on {mouse:?}): {}x{}, {} bytes in {} ms -> {}", meta.width, meta.height, meta.size, started.elapsed().as_millis(), meta.path));
            if crate::cfa::is_kept(&meta.path) {
                core.toast("Screenshot saved", crate::cfa::KEPT);
                core.emit("cfa-blocked", ());
            } else {
                core.toast("Screenshot saved", &game);
            }
            Ok(meta)
        }
        Err(e) => {
            util::log(&format!("screenshot: could not be saved: {e}"));
            core.toast("Screenshot failed", &e);
            if e.contains(crate::cfa::BLOCKED) {
                core.emit("cfa-blocked", ());
            }
            Err(e)
        }
    }
}

pub fn b64_decode(text: &str) -> Result<Vec<u8>, String> {
    let body = text.find(";base64,").map(|i| &text[i + 8..]).unwrap_or(text);
    let mut out = Vec::with_capacity(body.len() * 3 / 4);
    let (mut acc, mut bits) = (0u32, 0u32);
    for c in body.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            b'=' | b' ' | b'\n' | b'\r' | b'\t' => continue,
            _ => return Err("The edited picture did not arrive whole".into()),
        };
        acc = (acc << 6) | v as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
        }
    }
    Ok(out)
}

pub fn picture_ext(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        Some("png")
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("jpg")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Some("webp")
    } else {
        None
    }
}

pub fn edited_title(title: &str) -> String {
    let base = title.trim();
    let base = base.strip_suffix("(edited)").map(str::trim_end).unwrap_or(base);
    format!("{} (edited)", if base.is_empty() { "Screenshot" } else { base })
}

const NOT_WHOLE: &str = "The edited picture did not arrive whole";

/// What the editor sends: the pixels, or a file the page has made of them.
pub enum Edited {
    Pixels { width: u32, height: u32, rgba: Vec<u8> },
    File(Vec<u8>),
}

impl Edited {
    pub fn pixels(width: u32, height: u32, rgba: Vec<u8>) -> Result<Self, String> {
        let want = (width as usize).checked_mul(height as usize).and_then(|n| n.checked_mul(4));
        if width == 0 || height == 0 || want != Some(rgba.len()) {
            return Err(NOT_WHOLE.into());
        }
        Ok(Self::Pixels { width, height, rgba })
    }

    /// The bytes of the file.
    pub fn file(&self) -> Result<std::borrow::Cow<'_, [u8]>, String> {
        match self {
            Self::File(bytes) => Ok(bytes.into()),
            Self::Pixels { width, height, rgba } => png_file(*width, *height, rgba).map(Into::into),
        }
    }

    fn see_through(&self) -> bool {
        matches!(self, Self::Pixels { rgba, .. } if !solid(rgba))
    }

    /// The clipboard's own picture format, which has no transparency.
    fn bmp(&self) -> Option<Vec<u8>> {
        let Self::Pixels { width, height, rgba } = self else { return None };
        let row = (*width as usize * 3).next_multiple_of(4);
        let size = 54 + row * *height as usize;
        let mut out = Vec::with_capacity(size);
        out.extend(b"BM");
        out.extend(u32::try_from(size).ok()?.to_le_bytes());
        out.extend([0, 0, 0, 0, 54, 0, 0, 0, 40, 0, 0, 0]);
        out.extend(i32::try_from(*width).ok()?.to_le_bytes());
        out.extend(i32::try_from(*height).ok()?.to_le_bytes());
        out.extend([1, 0, 24, 0]);
        out.resize(54, 0);
        for line in rgba.chunks_exact(*width as usize * 4).rev() {
            let start = out.len();
            out.extend(line.chunks_exact(4).flat_map(|p| {
                let on_white = |c: u8| ((c as u32 * p[3] as u32 + 255 * (255 - p[3] as u32) + 127) / 255) as u8;
                [on_white(p[2]), on_white(p[1]), on_white(p[0])]
            }));
            out.resize(start + row, 0);
        }
        Some(out)
    }
}

fn solid(rgba: &[u8]) -> bool {
    rgba.chunks_exact(4).all(|p| p[3] == 255)
}

/// Without the see-through part when every pixel is solid: a quarter less to write, and what a screenshot was before.
fn png_file(width: u32, height: u32, rgba: &[u8]) -> Result<Vec<u8>, String> {
    let solid = solid(rgba);
    let rgb: Vec<u8>;
    let data = if solid {
        rgb = rgba.chunks_exact(4).flat_map(|p| [p[0], p[1], p[2]]).collect();
        &rgb[..]
    } else {
        rgba
    };
    let mut out = Vec::with_capacity(data.len() / 2);
    let mut png = png::Encoder::new(&mut out, width, height);
    png.set_color(if solid { png::ColorType::Rgb } else { png::ColorType::Rgba });
    png.set_depth(png::BitDepth::Eight);
    png.set_compression(png::Compression::Fast);
    png.set_filter(png::FilterType::Sub);
    png.set_adaptive_filter(png::AdaptiveFilterType::Adaptive);
    let made = png.write_header().and_then(|mut w| w.write_image_data(data).and_then(|()| w.finish()));
    made.map_err(|e| format!("The picture could not be made: {e}"))?;
    Ok(out)
}

/// A pasted picture that was edited: a new screenshot, there is none it was made from.
fn save_pasted(core: &Core, id: &str, edit: &Edited, layers: &str) -> Result<ClipMeta, String> {
    let bytes = edit.file()?;
    let ext = picture_ext(&bytes).ok_or(NOT_WHOLE)?;
    let s = core.settings();
    let ffmpeg = util::find_exe(&s.ffmpeg_path, "ffmpeg").ok_or("ffmpeg.exe was not found")?;
    let made = work("pasted", ext);
    fs::write(&made, &bytes).and_then(|()| util::flush_file(&made)).map_err(|e| format!("The picture could not be saved: {e}"))?;
    let meta = keep(core, &s, &ffmpeg, &made, PASTED_TITLE, "Imported", ext)?;
    hand_over(core, id, layers, &meta.id, &bytes);
    Ok(meta)
}

/// The new picture is in the list and gets the layers. Only when both are saved the draft goes.
fn hand_over(core: &Core, from: &str, layers: &str, to: &str, file: &[u8]) {
    let listed = core.lib.lock().unwrap().save_now();
    if !layers.is_empty() && keep_layers(layers, to, file).is_ok() && listed {
        crate::shotstore::drop_draft(from, Some(layers));
    }
}

fn keep_layers(draft: &str, to: &str, file: &[u8]) -> Result<(), String> {
    crate::shotstore::saved(draft, to, file).inspect_err(|e| util::log(&format!("screenshot edit: the layers of {to} could not be kept: {e}")))
}

const PASTED_TITLE: &str = "Pasted picture";

/// `layers`: the draft the picture was made from, which becomes its own. "" for a picture without layers.
pub fn save_edit(core: &Core, id: &str, edit: &Edited, replace: bool, layers: &str) -> Result<ClipMeta, String> {
    if id.starts_with(crate::shotstore::PASTED) {
        return save_pasted(core, id, edit, layers);
    }
    let src = core.lib.lock().unwrap().get_saved(id)?;
    if !library::is_shot(&src) {
        return Err("Only screenshots can be edited here".into());
    }
    let bytes = edit.file()?;
    let ext = picture_ext(&bytes).ok_or(NOT_WHOLE)?;
    let s = core.settings();
    let ffmpeg = util::find_exe(&s.ffmpeg_path, "ffmpeg").ok_or("ffmpeg.exe was not found")?;
    let orig = PathBuf::from(&src.path);
    let dir = orig.parent().map(Path::to_path_buf).unwrap_or_else(|| PathBuf::from(&s.clips_dir));
    let made = library::made_from(&src, &["edit"]);
    let title = edited_title(&src.title);
    let file = crate::clip::reserve_path(&dir, &util::sanitize_filename(&title), ext);
    if let Err(e) = fs::write(&file, &bytes).and_then(|_| util::flush_file(&file)) {
        let _ = fs::remove_file(&file);
        return Err(crate::cfa::explain(format!("The picture could not be saved: {e}"), &file));
    }
    let title = if replace { src.title.clone() } else { title };
    let mut meta = library::register(&ffmpeg, &file, &title, &src.game, KIND);
    meta.audio_tracks = 0;
    meta.duration = 0.0;
    meta.fps = 0;
    meta.made = made;
    meta.folder = src.folder.clone();
    let p = file.to_string_lossy();
    if crate::core::in_clips_dir(Path::new(&s.clips_dir), &p) {
        meta.folder = crate::core::folder_of(Path::new(&s.clips_dir), &p);
    }
    if replace {
        meta.created = src.created;
        meta.favorite = src.favorite;
        meta = put_in_place(core, &src, meta, layers, &bytes)?;
    } else {
        core.lib.lock().unwrap().add(meta.clone());
        hand_over(core, id, layers, &meta.id, &bytes);
    }
    core.emit("clips-changed", meta.id.clone());
    util::log(&format!("screenshot edit of {} -> {} ({})", src.path, meta.path, if replace { "replaced" } else { "new copy" }));
    Ok(meta)
}

/// The edit and its layers are saved before the original goes to the Recycle Bin, which takes along all that was kept for
/// it. The edit takes its name last.
fn put_in_place(core: &Core, src: &ClipMeta, edit: ClipMeta, layers: &str, bytes: &[u8]) -> Result<ClipMeta, String> {
    let file = PathBuf::from(&edit.path);
    let saved = {
        let mut lib = core.lib.lock().unwrap();
        lib.add(edit.clone());
        lib.save_now()
    };
    let kept = if !saved { Err(library::NOT_SAVED.into()) } else if layers.is_empty() { Ok(()) } else { keep_layers(layers, &edit.id, bytes) };
    if let Err(e) = kept.and_then(|()| core.bin_clip(&src.id)) {
        crate::shotstore::forget(&edit.id);
        core.lib.lock().unwrap().remove(&edit.id);
        library::remove_thumb(&edit.thumb);
        let _ = fs::remove_file(&file);
        return Err(e);
    }
    let ext = file.extension().unwrap_or_default();
    let orig = Path::new(&src.path);
    let to = if orig.extension().is_some_and(|e| same_ending(e, &ext.to_string_lossy())) { orig.to_path_buf() } else { orig.with_extension(ext) };
    let Ok(_moving) = library::moving() else { return Ok(edit) };
    let noted = core.lib.lock().unwrap().note_moves(&[(edit.id.as_str(), vec![to.as_path()])]);
    if noted.is_err() || util::rename_new(&file, &to).is_err() {
        return Ok(edit);
    }
    Ok(core.lib.lock().unwrap().update(&edit.id, |c| c.moved_to(&to)).unwrap_or(edit))
}

/// "Save as": the player picks the place. `None` when they close the dialog.
pub fn save_edit_as(core: &Core, id: &str, edit: &Edited) -> Result<Option<String>, String> {
    let src = core.lib.lock().unwrap().get(id);
    if src.is_none() && !id.starts_with(crate::shotstore::PASTED) {
        return Err("Clip not found".into());
    }
    let bytes = edit.file()?;
    let ext = picture_ext(&bytes).ok_or(NOT_WHOLE)?;
    let dir = src.as_ref().and_then(|c| Path::new(&c.path).parent().map(Path::to_path_buf)).unwrap_or_else(|| PathBuf::from(core.settings().clips_dir));
    let title = src.map_or_else(|| PASTED_TITLE.to_string(), |c| edited_title(&c.title));
    let name = format!("{}.{ext}", util::sanitize_filename(&title));
    let Some(file) = rfd::FileDialog::new().set_directory(dir).set_file_name(name).add_filter(ext.to_uppercase(), &[ext]).save_file() else { return Ok(None) };
    util::write_atomic(&file, &bytes).map_err(|e| crate::cfa::explain(format!("The picture could not be saved: {e}"), &file))?;
    Ok(Some(library::file_name(&file)))
}

pub fn copy_edit(core: &Core, edit: &Edited, title: &str) -> Result<(), String> {
    let bytes = edit.file()?;
    let ext = picture_ext(&bytes).ok_or(NOT_WHOLE)?;
    let dir = util::tmp_dir().join("shot-copy");
    // Only the newest copy is kept: a chat reads the file when it is pasted.
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).map_err(|e| format!("Could not copy: {e}"))?;
    let file = dir.join(format!("{}.{ext}", util::sanitize_filename(&edited_title(title))));
    fs::write(&file, &bytes).map_err(|e| format!("Could not copy: {e}"))?;
    let file = file.to_string_lossy();
    match edit.bmp() {
        Some(bmp) if std::env::var_os("GLINT_NO_CLIPBOARD").is_none() => set_clipboard(Some(&bmp), edit.see_through().then_some(&bytes), &file),
        _ => copy_to_clipboard(util::find_exe(&core.settings().ffmpeg_path, "ffmpeg").as_deref(), &file),
    }
}

fn same_ending(e: &std::ffi::OsStr, want: &str) -> bool {
    let e = e.to_string_lossy().to_ascii_lowercase();
    e == want || (want == "jpg" && e == "jpeg")
}

pub fn at_moment(core: &Core, id: &str, at: f64, path: Option<String>) -> Result<ClipMeta, String> {
    let meta = core.lib.lock().unwrap().get(id);
    if let Some(m) = &meta {
        library::refuse_gif(m)?;
    }
    let path = path.filter(|p| !p.trim().is_empty());
    let file = match (&path, &meta) {
        (Some(p), _) => p.clone(),
        (None, Some(m)) => m.path.clone(),
        (None, None) => return Err("Clip not found".into()),
    };
    let video = PathBuf::from(&file);
    if !video.is_file() {
        return Err("The clip file no longer exists".into());
    }
    if !library::is_video_path(&video) {
        return Err(if library::is_gif_path(&video) { library::NOT_FOR_GIF } else { library::NOT_FOR_SHOT }.into());
    }
    let s = core.settings();
    let ffmpeg = util::find_exe(&s.ffmpeg_path, "ffmpeg").ok_or("ffmpeg.exe was not found")?;
    let ext = ext(&s.screenshot_format);
    let out = work("moment", ext);
    if let Err(e) = picture_at(&ffmpeg, &video, at, &out, ext) {
        let _ = fs::remove_file(&out);
        util::log(&format!("screenshot at {at:.3} s of {}: failed: {e}", video.display()));
        return Err(e);
    }
    let game = meta.as_ref().map(|m| m.game.trim().to_string()).filter(|g| !g.is_empty()).unwrap_or_else(|| "Imported".to_string());
    let own = meta.as_ref().is_some_and(|m| Path::new(&m.path) == video.as_path());
    let name = match &meta {
        Some(m) if own => m.title.clone(),
        _ => video.file_stem().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "Screenshot".into()),
    };
    let title = format!("{name} {}", moment_text(at));
    let made = keep(core, &s, &ffmpeg, &out, &title, &game, ext)?;
    util::log(&format!("screenshot at {at:.3} s of {} -> {}", video.display(), made.path));
    Ok(made)
}

pub fn copy_to_clipboard(ffmpeg: Option<&Path>, path: &str) -> Result<(), String> {
    if std::env::var_os("GLINT_NO_CLIPBOARD").is_some() {
        return Ok(());
    }
    let bmp = ffmpeg.and_then(|f| bmp_bytes(f, Path::new(path)));
    set_clipboard(bmp.as_deref(), None, path)
}

pub fn bmp_bytes(ffmpeg: &Path, file: &Path) -> Option<Vec<u8>> {
    let mut cmd = util::hidden_cmd(ffmpeg);
    cmd.args(["-hide_banner", "-loglevel", "error", "-i"]).arg(library::long_path(file)).args(["-frames:v", "1", "-c:v", "bmp", "-pix_fmt", "bgr24", "-f", "image2pipe", "pipe:1"]);
    let ran = library::run_limited(&mut cmd, LIMIT);
    (ran.code == Some(0) && ran.stdout.len() > 54 && ran.stdout.starts_with(b"BM")).then_some(ran.stdout)
}

/// `png`: a picture with see-through parts. The bitmap has none, and many programs take the format named "PNG" first.
#[cfg(windows)]
fn set_clipboard(bmp: Option<&[u8]>, png: Option<&[u8]>, path: &str) -> Result<(), String> {
    use clipboard_win::{raw, Clipboard};
    let _clip = Clipboard::new_attempts(10).map_err(|e| format!("Clipboard is busy: {e}"))?;
    raw::empty().map_err(|e| format!("Could not copy: {e}"))?;
    let pic = bmp.map(|b| raw::set_bitmap(b));
    let list = raw::set_file_list(&[path]);
    if let Some((png, format)) = png.zip(raw::register_format("PNG")) {
        if let Err(e) = raw::set_without_clear(format.get(), png) {
            util::log(&format!("screenshot: copied without its see-through parts: {e}"));
        }
    }
    match (pic, list) {
        (_, Ok(())) | (Some(Ok(())), _) => Ok(()),
        (_, Err(e)) => Err(format!("Could not copy: {e}")),
    }
}

#[cfg(not(windows))]
fn set_clipboard(_bmp: Option<&[u8]>, _png: Option<&[u8]>, path: &str) -> Result<(), String> {
    crate::app::files_to_clipboard(&[path])
}

struct Report {
    path: PathBuf,
    failed: u32,
}

impl Report {
    fn line(&mut self, text: &str) {
        if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(&self.path) {
            let _ = writeln!(f, "{text}");
        }
    }
    fn check(&mut self, name: &str, ok: bool, detail: &str) {
        if !ok {
            self.failed += 1;
        }
        let tag = if ok { "PASS" } else { "FAIL" };
        if detail.is_empty() {
            self.line(&format!("{tag} {name}"));
        } else {
            self.line(&format!("{tag} {name}: {detail}"));
        }
    }
}

pub fn self_test(report_path: &str) {
    let mut r = Report { path: PathBuf::from(report_path), failed: 0 };
    let _ = fs::remove_file(&r.path);
    if std::env::var_os("GLINT_DATA_DIR").is_none() {
        r.check("refused", false, "set GLINT_DATA_DIR so the real library and settings are never touched");
        return;
    }
    std::env::set_var("GLINT_NO_CLIPBOARD", "1");
    run_self_test(&mut r);
    let failed = r.failed;
    r.line(&format!("DONE failed={failed}"));
}

fn middle_rgb(ffmpeg: &Path, file: &Path) -> Option<(u8, u8, u8)> {
    let mut cmd = util::hidden_cmd(ffmpeg);
    cmd.args(["-hide_banner", "-loglevel", "error", "-i"]).arg(file).args(["-frames:v", "1", "-vf", "crop=2:2:iw/2:ih/2,scale=1:1", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"]);
    let ran = library::run_limited(&mut cmd, LIMIT);
    (ran.stdout.len() == 3).then(|| (ran.stdout[0], ran.stdout[1], ran.stdout[2]))
}

fn close(a: (u8, u8, u8), b: (u8, u8, u8)) -> bool {
    let d = |x: u8, y: u8| (x as i32 - y as i32).abs();
    d(a.0, b.0) < 40 && d(a.1, b.1) < 40 && d(a.2, b.2) < 40
}

fn run_self_test(r: &mut Report) {
    r.check("format: png by default and for anything unknown", ext("png") == "png" && ext("") == "png" && ext("bmp") == "png", "");
    r.check("format: jpg for jpg and jpeg", ext("jpg") == "jpg" && ext("JPEG") == "jpg", "");
    r.check("shot files: png, jpg, jpeg, webp in any case, not mp4 or gif", is_shot_path(Path::new("a.PNG")) && is_shot_path(Path::new("b.jpeg")) && is_shot_path(Path::new("e.webp")) && !is_shot_path(Path::new("c.mp4")) && !is_shot_path(Path::new("d.gif")), "");
    r.check("moment names", moment_text(65.7) == "1-05" && moment_text(0.0) == "0-00" && moment_text(3723.0) == "1-02-03" && moment_text(f64::NAN) == "0-00", &moment_text(65.7));
    let Some(ffmpeg) = util::find_exe("", "ffmpeg") else {
        r.check("ffmpeg found", false, "the rest needs ffmpeg");
        return;
    };
    let dir = util::tmp_dir().join(format!("shot-test-{}", util::new_id()));
    let _ = fs::create_dir_all(&dir);

    let ts = dir.join("buffer.ts");
    let mp4 = dir.join("clip.mp4");
    let src = "color=c=red:s=320x180:r=30:d=1[a];color=c=blue:s=320x180:r=30:d=1[b];[a][b]concat=n=2:v=1:a=0";
    for (out, fmt) in [(&ts, "mpegts"), (&mp4, "mp4")] {
        let ok = util::hidden_cmd(&ffmpeg)
            .args(["-hide_banner", "-loglevel", "error", "-y", "-filter_complex", src, "-c:v", "libx264", "-g", "30", "-pix_fmt", "yuv420p", "-f", fmt])
            .arg(out)
            .status()
            .is_ok_and(|s| s.success());
        r.check(&format!("test footage made ({fmt})"), ok, "");
    }
    const RED: (u8, u8, u8) = (255, 0, 0);
    const BLUE: (u8, u8, u8) = (0, 0, 255);

    for e in ["png", "jpg"] {
        let out = dir.join(format!("last.{e}"));
        let res = last_picture(&ffmpeg, &ts, &out, e);
        let rgb = middle_rgb(&ffmpeg, &out);
        r.check(&format!("buffer: the last picture, as {e}"), res.is_ok() && rgb.is_some_and(|c| close(c, BLUE)), &format!("{res:?} {rgb:?}"));
        let p = library::probe(&ffmpeg, &out, false).unwrap_or_default();
        r.check(&format!("buffer: full size ({e})"), p.width == 320 && p.height == 180, &format!("{}x{}", p.width, p.height));
    }
    let head = fs::read(&dir.join("last.png")).unwrap_or_default();
    r.check("png is a PNG file", head.starts_with(&[0x89, b'P', b'N', b'G']), "");
    let head = fs::read(&dir.join("last.jpg")).unwrap_or_default();
    r.check("jpg is a JPEG file", head.starts_with(&[0xFF, 0xD8]), "");
    let short = dir.join("short.ts");
    let _ = util::hidden_cmd(&ffmpeg)
        .args(["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=green:s=160x90:r=30:d=0.1", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-f", "mpegts"])
        .arg(&short)
        .status();
    let out = dir.join("short.png");
    let res = last_picture(&ffmpeg, &short, &out, "png");
    r.check("buffer: a very short run still gives a picture", res.is_ok() && middle_rgb(&ffmpeg, &out).is_some_and(|c| c.1 > 80 && c.0 < 60 && c.2 < 60), &format!("{res:?}"));
    let res = last_picture(&ffmpeg, &dir.join("missing.ts"), &dir.join("none.png"), "png");
    r.check("buffer: no file is an error, not a picture", res.is_err() && !dir.join("none.png").exists(), "");

    let (hd, hd_clip) = (dir.join("hd.ts"), dir.join("hd.mp4"));
    for f in [&hd, &hd_clip] {
        let _ = util::hidden_cmd(&ffmpeg)
            .args(["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=0x00B050:s=320x180:r=30:d=1,format=rgb24", "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p", "-c:v", "libx264", "-qp", "1", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"])
            .arg(f)
            .status();
    }
    for e in ["png", "jpg"] {
        let (last, at) = (dir.join(format!("hd-last.{e}")), dir.join(format!("hd-at.{e}")));
        let res = (last_picture(&ffmpeg, &hd, &last, e), picture_at(&ffmpeg, &hd_clip, 0.3, &at, e));
        let seen = [middle_rgb(&ffmpeg, &last), middle_rgb(&ffmpeg, &at)];
        let true_green = |c: (u8, u8, u8)| c.0 < 5 && c.1.abs_diff(176) < 5 && c.2.abs_diff(80) < 5;
        r.check(&format!("HD colors (BT.709) stay as they were, as {e}"), seen.iter().all(|c| c.is_some_and(true_green)), &format!("{res:?} {seen:?}"));
    }

    for (at, want, name) in [(0.4, RED, "a moment in the red second"), (1.5, BLUE, "a moment in the blue second"), (99.0, BLUE, "past the end: the last picture")] {
        let out = dir.join("moment.png");
        let res = picture_at(&ffmpeg, &mp4, at, &out, "png");
        let rgb = middle_rgb(&ffmpeg, &out);
        r.check(&format!("clip: {name}"), res.is_ok() && rgb.is_some_and(|c| close(c, want)), &format!("{res:?} {rgb:?}"));
    }

    let core = Core::new();
    let root = dir.join("clips");
    {
        let mut s = core.settings.lock().unwrap();
        s.clips_dir = root.to_string_lossy().into_owned();
        s.game_folders = true;
        s.screenshot_format = "jpg".into();
        s.ffmpeg_path = ffmpeg.to_string_lossy().into_owned();
    }
    let _ = fs::create_dir_all(root.join("Test Game"));
    let clip_path = root.join("Test Game").join("My clip.mp4");
    let _ = fs::copy(&mp4, &clip_path);
    let clip = library::register(&ffmpeg, &clip_path, "My clip", "Test Game", "clip");
    let clip_id = clip.id.clone();
    core.lib.lock().unwrap().add(clip);
    let before = core.lib.lock().unwrap().clips.len();
    let shot = at_moment(&core, &clip_id, 1.5, None);
    match &shot {
        Ok(m) => {
            let p = PathBuf::from(&m.path);
            r.check("moment: saved in the clip's game folder as \"<clip> <m-ss>.jpg\"", p.parent() == Some(root.join("Test Game").as_path()) && p.file_name().is_some_and(|n| n == "My clip 0-01.jpg"), &m.path);
            r.check("moment: one library entry of kind \"shot\", the clip's game and folder, no sound, no length", core.lib.lock().unwrap().clips.len() == before + 1 && m.kind == KIND && m.game == "Test Game" && m.folder == "Test Game" && m.audio_tracks == 0 && m.duration == 0.0, &format!("{m:?}"));
            r.check("moment: its size is the clip's", m.width == 320 && m.height == 180, &format!("{}x{}", m.width, m.height));
            r.check("moment: the blue picture", middle_rgb(&ffmpeg, &p).is_some_and(|c| close(c, BLUE)), "");
            r.check("a screenshot is refused for video jobs", library::refuse_gif(m).is_err(), "");
            r.check("a screenshot is refused for another screenshot", at_moment(&core, &m.id, 0.0, None).is_err(), "");
            let again = at_moment(&core, &clip_id, 1.6, None);
            r.check("moment: the same second again gets its own file", again.as_ref().is_ok_and(|a| a.path != m.path && a.path.ends_with("My clip 0-01 (2).jpg")), &format!("{:?}", again.as_ref().map(|a| a.path.clone())));
            r.check("copy: refused nothing with the clipboard off", copy_to_clipboard(Some(&ffmpeg), &m.path).is_ok(), "");
            r.check("copy: the picture as a BMP", bmp_bytes(&ffmpeg, &p).is_some_and(|b| b.starts_with(b"BM") && b.len() > 320 * 180 * 3), "");
        }
        Err(e) => r.check("moment: saved", false, e),
    }
    let other = dir.join("Other clip.mp4");
    let _ = fs::copy(&mp4, &other);
    let res = at_moment(&core, &clip_id, 0.2, Some(other.to_string_lossy().into_owned()));
    r.check("moment of another file: named after that file, red", res.as_ref().is_ok_and(|m| m.path.ends_with("Other clip 0-00.jpg") && middle_rgb(&ffmpeg, Path::new(&m.path)).is_some_and(|c| close(c, RED))), &format!("{res:?}"));
    r.check("moment: an unknown clip without a file is refused", at_moment(&core, "nope", 0.0, None).is_err(), "");
    let res = at_moment(&core, "nope", 1.2, Some(other.to_string_lossy().into_owned()));
    r.check("moment of a file the library does not list: filed as Imported", res.as_ref().is_ok_and(|m| m.game == "Imported" && m.kind == KIND && m.path.ends_with("Other clip 0-01.jpg")), &format!("{res:?}"));
    r.check("moment of a picture file is refused", at_moment(&core, &clip_id, 0.0, Some(dir.join("last.png").to_string_lossy().into_owned())).is_err(), "");
    let stray = root.join("Test Game").join("old shot.png");
    let _ = fs::copy(dir.join("last.png"), &stray);
    core.rescan();
    let lib = core.lib.lock().unwrap().clips.clone();
    r.check("rescan: screenshots stay kind \"shot\"", lib.iter().filter(|c| c.path.ends_with(".jpg")).all(|c| c.kind == KIND), "");
    let found = lib.iter().find(|c| Path::new(&c.path) == stray.as_path());
    r.check("rescan: a picture in a library folder is added as a screenshot", found.is_some_and(|c| c.kind == KIND && c.folder == "Test Game" && c.duration == 0.0), &format!("{found:?}"));
    r.check("rescan: the clip keeps its kind", lib.iter().any(|c| c.id == clip_id && c.kind == "clip"), "");

    r.check("source: the screen itself only when the clips are smaller than it", screen_is_better((1920, 1080), (2560, 1440), false) && screen_is_better((1280, 720), (1366, 768), false) && !screen_is_better((2560, 1440), (2560, 1440), false) && !screen_is_better((1920, 1080), (2560, 1440), true) && !screen_is_better((1920, 1080), (1440, 1080), false) && !screen_is_better((1440, 1080), (2560, 1440), false) && !screen_is_better((1920, 1080), (0, 0), false), "");
    r.check("target: a key takes the monitor the mouse is on", target("mouse", -1, 2, Some(1), true) == Target::Monitor(1), "");
    r.check("target: the top bar's button takes what the Clip button saves", target("mouse", -1, 2, Some(1), false) == Target::Clip, "");
    r.check("target: no mouse position: what the Clip button saves", target("mouse", -1, 2, None, true) == Target::Clip && target("", -1, 2, None, true) == Target::Clip, "");
    r.check("target: a keybind's own monitor wins over the setting", target("all", 0, 2, Some(1), true) == Target::Monitor(0) && target("clip", 1, 2, None, false) == Target::Monitor(1), "");
    r.check("target: a monitor that is gone is not taken", target("clip", 3, 2, None, true) == Target::Clip && target("mouse", -1, 2, Some(5), true) == Target::Clip, "");
    r.check("target: all monitors, from the setting or the menu", target("all", -1, 3, Some(0), true) == Target::All && target("mouse", ALL_MONITORS, 2, None, false) == Target::All, "");
    r.check("target: all monitors with one monitor is that monitor", target("all", -1, 1, None, true) == Target::Clip && target("mouse", ALL_MONITORS, 1, None, false) == Target::Clip, "");
    r.check("target: \"clip\" never follows the mouse", target("clip", -1, 2, Some(1), true) == Target::Clip, "");
    let rects = [(0, 0, 2560, 1440), (-1920, 360, 1920, 1080)];
    r.check("mouse: on the main screen", monitor_at(&rects, 100, 100) == Some(0) && monitor_at(&rects, 2559, 1439) == Some(0), "");
    r.check("mouse: on the left screen (negative x)", monitor_at(&rects, -5, 400) == Some(1) && monitor_at(&rects, -1920, 1439) == Some(1), "");
    r.check("mouse: in the gap above the left screen: the nearest", monitor_at(&rects, -100, 300) == Some(1) && monitor_at(&rects, -100, 10) == Some(0) && monitor_at(&rects, 10, -50) == Some(0), "");
    r.check("mouse: no screens", monitor_at(&[], 0, 0).is_none(), "");
    let src = crate::win::MonitorSource { name: "DISPLAY2".into(), hmonitor: 0x10001, dxgi_output: Some(1), dxgi_adapter: Some(1), turned: 0 };
    let w = grab_args(0, "wgc", true, Some(&src));
    r.check("grab: Graphics Capture by handle, no pointer, no border, one CPU picture", w.len() == 2 && w[1].starts_with("gfxcapture=hmonitor=65537:") && w[1].contains("capture_cursor=0") && w[1].contains("display_border=0") && w[1].ends_with(",hwdownload,format=bgra"), &format!("{w:?}"));
    let d = grab_args(0, "dda", false, Some(&src));
    r.check("grab: Desktop Duplication by output, on its own graphics card", d.iter().any(|a| a.starts_with("ddagrab=output_idx=1:") && a.contains("draw_mouse=0")) && d.iter().any(|a| a == "d3d11va=glintdda:1"), &format!("{d:?}"));
    r.check("grab: without a source the number stays", grab_args(2, "wgc", false, None)[1].starts_with("gfxcapture=monitor_idx=2:") && !grab_args(2, "wgc", false, None)[1].contains("display_border"), "");
    if cfg!(not(windows)) {
        r.check("grab: refused on Linux (parked)", grab_monitor(&ffmpeg, 0, &dir.join("g.png"), "png").is_err(), "");
    }

    let red = dir.join("m0.png");
    let blue = dir.join("m1.png");
    for (f, c, size) in [(&red, "red", "320x180"), (&blue, "blue", "160x90")] {
        let _ = util::hidden_cmd(&ffmpeg).args(["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", &format!("color=c={c}:s={size}:d=1"), "-frames:v", "1"]).arg(f).status();
    }
    for e in ["png", "jpg"] {
        let out = dir.join(format!("all.{e}"));
        let res = stitch(&ffmpeg, &[(red.clone(), 0, 0), (blue.clone(), -160, 45)], &out, e);
        let p = library::probe(&ffmpeg, &out, false).unwrap_or_default();
        r.check(&format!("all monitors: one picture as wide as both ({e})"), res.is_ok() && p.width == 480 && p.height == 180, &format!("{res:?} {}x{}", p.width, p.height));
        let at = |x: u32, y: u32| -> Option<(u8, u8, u8)> {
            let mut cmd = util::hidden_cmd(&ffmpeg);
            cmd.args(["-hide_banner", "-loglevel", "error", "-i"]).arg(&out).args(["-frames:v", "1", "-vf", &format!("crop=1:1:{x}:{y}"), "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"]);
            let ran = library::run_limited(&mut cmd, LIMIT);
            (ran.stdout.len() == 3).then(|| (ran.stdout[0], ran.stdout[1], ran.stdout[2]))
        };
        let (l, m, gap) = (at(80, 90), at(400, 90), at(80, 10));
        r.check(&format!("all monitors: each screen where Windows has it, black between ({e})"), l.is_some_and(|c| close(c, BLUE)) && m.is_some_and(|c| close(c, RED)) && gap.is_some_and(|c| close(c, (0, 0, 0))), &format!("{l:?} {m:?} {gap:?}"));
    }
    r.check("all monitors: nothing to put together is an error", stitch(&ffmpeg, &[(dir.join("missing.png"), 0, 0)], &dir.join("none.png"), "png").is_err(), "");

    r.check("base64: plain, padded, with a data: head", b64_decode("aGVsbG8=").ok().as_deref() == Some(&b"hello"[..]) && b64_decode("data:image/png;base64,aGk").ok().as_deref() == Some(&b"hi"[..]) && b64_decode("").is_ok_and(|v| v.is_empty()), "");
    r.check("base64: anything else is refused", b64_decode("a*b").is_err(), "");
    r.check("base64: round trip of every byte", { let all: Vec<u8> = (0..=255u8).collect(); b64_decode(&crate::musicnames::base64(&all)).ok() == Some(all) }, "");
    r.check("edited picture: PNG or JPG only", picture_ext(&[0x89, b'P', b'N', b'G', 0]) == Some("png") && picture_ext(&[0xFF, 0xD8, 0xFF, 0xE0]) == Some("jpg") && picture_ext(b"GIF89a").is_none(), "");
    {
        let noise = |n: usize| (n as u32).wrapping_mul(2_654_435_761).to_le_bytes()[2];
        let (w, h) = (37u32, 11u32);
        let solid: Vec<u8> = (0..(w * h * 4) as usize).map(|i| if i % 4 == 3 { 255 } else { noise(i) }).collect();
        let clear: Vec<u8> = (0..(w * h * 4) as usize).map(noise).collect();
        let read = |file: &[u8]| -> Option<(png::ColorType, Vec<u8>)> {
            let mut from = png::Decoder::new(file).read_info().ok()?;
            let mut out = vec![0; from.output_buffer_size()];
            let info = from.next_frame(&mut out).ok()?;
            out.truncate(info.buffer_size());
            Some((info.color_type, out))
        };
        let file = |rgba: &[u8]| Edited::pixels(w, h, rgba.to_vec()).and_then(|e| e.file().map(|f| f.into_owned())).unwrap_or_default();
        let rgb: Vec<u8> = solid.chunks_exact(4).flat_map(|p| [p[0], p[1], p[2]]).collect();
        let made = file(&solid);
        r.check("edit: every pixel of a solid picture is kept, without a see-through part", read(&made) == Some((png::ColorType::Rgb, rgb)), "");
        r.check("copy: only a see-through picture is also offered as a PNG", Edited::pixels(w, h, clear.clone()).is_ok_and(|e| e.see_through()) && !Edited::pixels(w, h, solid.clone()).is_ok_and(|e| e.see_through()), "");
        r.check("edit: a see-through picture keeps that", read(&file(&clear)) == Some((png::ColorType::Rgba, clear.clone())), "");
        let chunk = |name: &[u8]| made.windows(4).any(|x| x == name);
        r.check("edit: nothing but the picture is in the file", !chunk(b"tEXt") && !chunk(b"iTXt") && !chunk(b"zTXt") && !chunk(b"eXIf") && !chunk(b"tIME"), "");
        r.check("edit: pixels that are missing are refused", Edited::pixels(w, h, solid[4..].to_vec()).is_err() && Edited::pixels(0, 0, Vec::new()).is_err() && Edited::pixels(u32::MAX, u32::MAX, Vec::new()).is_err(), "");
        let bmp = Edited::pixels(1, 2, vec![10, 20, 30, 255, 200, 100, 0, 0]).ok().and_then(|e| e.bmp()).unwrap_or_default();
        r.check("copy: blue first, last row first, see-through on white", bmp.len() == 62 && bmp[54..57] == [255, 255, 255] && bmp[58..61] == [30, 20, 10], &format!("{bmp:?}"));
    }
    r.check("edited title: once, however often it is edited", edited_title("Overwatch 1") == "Overwatch 1 (edited)" && edited_title("Overwatch 1 (edited)") == "Overwatch 1 (edited)" && edited_title(" ") == "Screenshot (edited)", "");
    let shot = core.lib.lock().unwrap().clips.iter().find(|c| c.kind == KIND && c.path.ends_with("My clip 0-01.jpg")).cloned();
    match shot {
        Some(orig) => {
            let png = Edited::File(fs::read(&blue).unwrap_or_default());
            let before = core.lib.lock().unwrap().clips.len();
            let copy = save_edit(&core, &orig.id, &png, false, "");
            r.check("edit: Save makes \"<title> (edited)\" beside the original, tagged edit", copy.as_ref().is_ok_and(|m| m.path.ends_with("My clip 0-01 (edited).png") && Path::new(&m.path).parent() == Path::new(&orig.path).parent() && m.kind == KIND && m.made == vec!["edit".to_string()] && m.title == "My clip 0-01 (edited)" && m.game == "Test Game" && m.folder == "Test Game" && m.width == 160 && m.height == 90), &format!("{copy:?}"));
            r.check("edit: the original stays as it was", Path::new(&orig.path).is_file() && core.lib.lock().unwrap().clips.len() == before + 1 && core.lib.lock().unwrap().get(&orig.id).is_some(), "");
            if let Ok(c) = &copy {
                let again = save_edit(&core, &c.id, &png, false, "");
                r.check("edit: editing the edited copy again is not \"(edited) (edited)\"", again.as_ref().is_ok_and(|m| m.title == "My clip 0-01 (edited)" && m.path.ends_with("My clip 0-01 (edited) (2).png")), &format!("{again:?}"));
            }
            let at = Path::new(&orig.path);
            let draft = crate::shotstore::draft(&orig.id, "", at, b"{\"doc\":1}").unwrap_or_default();
            let flat = save_edit(&core, &orig.id, &png, false, "");
            let waits = crate::shotstore::open(&orig.id, at).is_ok_and(|k| k.is_some_and(|k| k.draft));
            r.check("edit: a picture without layers leaves the draft alone", waits && flat.is_ok_and(|m| !crate::shotstore::has_edit(&m.id)), "");
            let layered = save_edit(&core, &orig.id, &png, false, &draft);
            let gone = crate::shotstore::open(&orig.id, at).is_ok_and(|k| k.is_none());
            r.check("edit: a saved copy takes the layers along, and the draft goes", gone && layered.is_ok_and(|m| crate::shotstore::open(&m.id, Path::new(&m.path)).is_ok_and(|k| k.is_some_and(|k| !k.draft && !k.changed && k.doc == "{\"doc\":1}"))), &draft);
            r.check("edit: a picture that did not arrive whole is refused", save_edit(&core, &orig.id, &Edited::File(b"hello".to_vec()), false, "").is_err(), "");
            r.check("edit: a clip is not a screenshot", save_edit(&core, &clip_id, &png, false, "").is_err(), "");
            r.check("copy: the edited picture, clipboard off", copy_edit(&core, &png, "My clip").is_ok() && util::tmp_dir().join("shot-copy").join("My clip (edited).png").is_file(), "");
            // Replace: the trash crate needs a desktop's Recycle Bin, which a test container may not have.
            if std::env::var_os("GLINT_TEST_TRASH").is_some() || cfg!(windows) {
                let n = core.lib.lock().unwrap().clips.len();
                let rep = save_edit(&core, &orig.id, &png, true, "");
                r.check("edit: Replace puts the new picture in place of the original, same entry", rep.as_ref().is_ok_and(|m| m.path.ends_with("My clip 0-01.png") && m.title == orig.title && m.created == orig.created && m.made == vec!["edit".to_string()] && m.width == 160) && core.lib.lock().unwrap().clips.len() == n && core.lib.lock().unwrap().get(&orig.id).is_none() && !Path::new(&orig.path).exists(), &format!("{rep:?}"));
            }
        }
        None => r.check("edit: a screenshot to edit", false, "none in the library"),
    }
    let _ = fs::remove_dir_all(&dir);
}
