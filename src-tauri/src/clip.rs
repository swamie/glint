use crate::audio::Pcm;
use crate::library::{self, ClipMeta};
use crate::recorder::Snapshot;
use crate::settings::Settings;
use crate::tracks::{self, Heard, Kind, Source, Track};
use crate::util;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;

pub struct Capture {
    pub snap: Snapshot,
    pub desk: Option<Pcm>,
    pub mic: Option<Pcm>,
    pub game: Option<Pcm>,
    /// Windows said that the game plays on another output than the one `desk` is recorded from.
    pub game_other_output: bool,
    pub game_who: Vec<(String, u32)>,
    pub apps: Vec<crate::appaudio::AppPcm>,
    /// Every other program, when separate tracks are on; or why there is none.
    pub rest: Option<Result<Pcm, String>>,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
}

fn write_pcm(path: &Path, pcm: &Pcm) -> std::io::Result<()> {
    // i16 -> little-endian bytes; x86/ARM Windows are little-endian already.
    let bytes = unsafe { std::slice::from_raw_parts(pcm.data.as_ptr() as *const u8, pcm.data.len() * 2) };
    fs::write(path, bytes)
}

pub(crate) fn reserve_path(dir: &Path, base: &str, ext: &str) -> PathBuf {
    loop {
        let p = util::unique_path(dir, base, ext);
        match fs::OpenOptions::new().write(true).create_new(true).open(&p) {
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            _ => return p,
        }
    }
}

pub fn write(s: &Settings, cap: Capture, game: &str) -> Result<ClipMeta, String> {
    write_as(s, cap, game, true)
}

pub fn write_quick(s: &Settings, mut cap: Capture, game: &str, game_only: bool) -> Result<ClipMeta, String> {
    if game_only {
        cap.desk = None;
    }
    write_as(s, cap, game, false)
}

pub fn write_game(s: &Settings, mut cap: Capture, game: &str) -> Result<ClipMeta, String> {
    cap.desk = None;
    write_as(s, cap, game, true)
}

fn source_of(kind: Kind) -> Source {
    Source::new(kind, "")
}

/// Every sound of the clip that was captured in its time, with what `tracks` has to know of it.
fn sounds(cap: &mut Capture) -> Vec<(Source, Vec<(String, u32)>, Pcm)> {
    let source = |kind, title: &str, other_output| Source { other_output, ..Source::new(kind, title) };
    let mut out = Vec::new();
    out.extend(cap.desk.take().map(|p| (source(Kind::Desktop, "", false), Vec::new(), p)));
    out.extend(cap.mic.take().map(|p| (source(Kind::Mic, "", false), Vec::new(), p)));
    out.extend(cap.game.take().map(|p| (source(Kind::Game, "", cap.game_other_output), std::mem::take(&mut cap.game_who), p)));
    out.extend(cap.apps.drain(..).map(|a| (source(Kind::App(a.id), &a.name, a.other_output), a.who, a.pcm)));
    out.retain(|(_, _, p)| !p.data.is_empty());
    out
}

fn write_as(s: &Settings, mut cap: Capture, game: &str, thumb: bool) -> Result<ClipMeta, String> {
    let ffmpeg = util::find_exe(&s.ffmpeg_path, "ffmpeg").ok_or("ffmpeg.exe was not found")?;
    if let Some(mic) = cap.mic.as_mut().filter(|m| s.mic_denoise && !m.data.is_empty()) {
        let started = std::time::Instant::now();
        crate::denoise::process(mic);
        util::log(&format!("mic noise suppression: {:.1}s of audio in {} ms", mic.data.len() as f64 / 2.0 / mic.rate.max(1) as f64, started.elapsed().as_millis()));
    }
    let (split, rest) = (cap.rest.is_some(), cap.rest.take());
    let mut sounds = sounds(&mut cap);
    let loud = |p: &Pcm| peak_db(p).is_some_and(|db| db > tracks::SILENT_DB);
    let (mut apart, mut why) = (false, "no program with a track of its own was heard".to_string());
    match rest {
        Some(Ok(mut rest)) if sounds.iter().any(|(x, _, p)| matches!(x.kind, Kind::Game | Kind::App(_)) && loud(p)) => {
            if let Some(desk) = sounds.iter().position(|x| x.0.kind == Kind::Desktop) {
                let parts: Vec<&Pcm> = sounds.iter().filter(|x| matches!(x.0.kind, Kind::Game | Kind::App(_))).map(|x| &x.2).collect();
                let filled = crate::split::fill(&sounds[desk].2, &parts, &mut rest);
                why = format!("{filled:.1} s of Other are from Desktop");
                sounds.push((source_of(Kind::Rest), Vec::new(), rest));
                apart = true;
            }
        }
        Some(Err(e)) => why = e,
        _ => {}
    }
    let sources: Vec<Source> = sounds.iter().map(|(x, _, _)| x.clone()).collect();
    let mut layout = tracks::layout(&sources, true);
    if split {
        let out = tracks::never_heard(&sources, &layout, &sounds.iter().map(|x| loud(&x.2)).collect::<Vec<_>>(), apart);
        layout.retain(|t| !out.contains(&t.title));
        util::log(&format!("clip audio: {} ({why})", if apart { "every program on a track of its own" } else { "Desktop is kept as it is" }));
    }
    let in_desktop = if apart { Vec::new() } else { tracks::in_desktop(&sources, &layout) };
    let heard: Vec<Heard> = sounds.iter().map(|(_, who, p)| Heard { who: who.clone(), peak: peak_db(p) }).collect();
    let mix = layout.iter().find(|t| t.title == tracks::MIX).map(|t| tracks::mix_db(peak_together(&t.parts.iter().map(|&i| &sounds[i].2).collect::<Vec<_>>())));
    util::log(&format!("clip audio: {}{}", tracks::note(&sources, &heard, &layout, mix), trouble_note()));
    let folder = if s.game_folders { util::game_folder(game) } else { String::new() };
    let dir = if folder.is_empty() { PathBuf::from(&s.clips_dir) } else { PathBuf::from(&s.clips_dir).join(&folder) };
    fs::create_dir_all(&dir).map_err(|e| format!("Cannot create clips folder: {e}"))?;
    let title = crate::naming::clip_title(&s.clip_name, game, cap.snap.duration);
    let id = util::new_id();
    let tmp = util::tmp_dir();

    let mut inputs: Vec<(PathBuf, u32)> = Vec::new();
    let cleanup = |inputs: &[(PathBuf, u32)]| {
        for (f, _) in inputs {
            let _ = fs::remove_file(f);
        }
    };
    for (i, (_, _, pcm)) in sounds.iter().enumerate() {
        let f = tmp.join(format!("{id}_{i}.pcm"));
        let wrote = write_pcm(&f, pcm);
        inputs.push((f, pcm.rate));
        if let Err(e) = wrote {
            cleanup(&inputs);
            return Err(format!("Cannot write temp audio: {e}"));
        }
    }
    drop(sounds);
    let ext = s.clip_ext();
    let reserved = reserve_path(&dir, &title, ext);
    let out = crate::cfa::stage(&reserved);
    let staged = out != reserved;

    let mut cmd = util::hidden_cmd(&ffmpeg);
    // A still screen leaves long gaps between video timestamps. Keep them: by default
    // ffmpeg closes gaps over 10 s in MPEG-TS input, which would pull video ahead of audio.
    cmd.args(["-hide_banner", "-loglevel", "error", "-y", "-dts_delta_threshold", "1000000", "-f", "mpegts", "-i", "pipe:0"]);
    for (f, rate) in &inputs {
        cmd.args(["-f", "s16le", "-ar", &rate.to_string(), "-ac", "2", "-i"]).arg(f);
    }
    map_tracks(&mut cmd, &layout);
    if cap.snap.lead > 0.0 {
        // The pictures from before the clip's start take one tick each, so the last of them is on screen when it begins.
        let ts = |t: &str| format!("max(N\\,{t}-START{t}-{:.6}/TB)", cap.snap.lead);
        cmd.arg("-bsf:v").arg(format!("setts=pts='{}':dts='{}'", ts("PTS"), ts("DTS")));
    }
    cmd.args(["-c:v", "copy", "-c:a", "aac", "-aac_coder", "fast", "-b:a", "160k", "-ar", "48000", "-ac", "2"]).args(format_args(ext));
    cmd.arg("-metadata").arg(format!("title={title}"));
    cmd.arg(&out);

    let mut child = match cmd.stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::piped()).spawn() {
        Ok(c) => {
            crate::util::track_child(&c);
            c
        }
        Err(e) => {
            cleanup(&inputs);
            let _ = fs::remove_file(&out);
            let _ = fs::remove_file(&reserved);
            return Err(format!("Could not start ffmpeg: {e}"));
        }
    };
    // What ffmpeg says is read while the video is written to it. Read only afterwards, an ffmpeg
    // with a lot to say (a damaged stretch of the buffer gives a line per packet) filled its
    // output pipe and stopped, while Glint waited for it to take more video: the clip never ended.
    let said = child.stderr.take().map(|mut e| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = std::io::Read::read_to_end(&mut e, &mut buf);
            buf
        })
    });
    if let Some(mut stdin) = child.stdin.take() {
        let mut scratch = Vec::new();
        if stdin.write_all(&cap.snap.header).is_ok() {
            let mut data = Vec::new();
            let lost: Vec<_> = cap
                .snap
                .gops
                .iter()
                .zip(&cap.snap.moves)
                .filter_map(|(g, by)| {
                    data.clear();
                    let read = g.write_using(&mut data, &mut scratch);
                    // A read that failed half-way leaves part of a packet, whose time cannot be moved.
                    data.truncate(data.len() / 188 * 188);
                    crate::longrec::shift_ts(&mut data, g.pts, *by);
                    stdin.write_all(&data).and(read).err()
                })
                .collect();
            if let Some(e) = lost.first() {
                util::log(&format!("clip: {} of {} seconds of picture could not be read from the buffer ({e})", lost.len(), cap.snap.gops.len()));
            }
        }
    }
    let result = child.wait();
    let stderr = said.and_then(|h| h.join().ok()).unwrap_or_default();
    cleanup(&inputs);
    let status = result.map_err(|e| format!("ffmpeg failed: {e}"))?;
    if !status.success() || !out.is_file() {
        let _ = fs::remove_file(&out);
        let _ = fs::remove_file(&reserved);
        let err = crate::recend::reason(format!("ffmpeg could not write the clip: {}", util::last_lines(&stderr, 2)), &String::from_utf8_lossy(&stderr));
        return Err(if staged { err } else { crate::cfa::explain(err, &reserved) });
    }
    let (out, folder) = match crate::cfa::land(&out, &reserved) {
        Ok(()) => (reserved, folder),
        Err(_) => (crate::cfa::keep(&out, &util::sanitize_filename(&title), ext)?, String::new()),
    };

    let duration = cap.snap.duration;
    Ok(ClipMeta {
        thumb: if thumb { library::make_thumb(&ffmpeg, &out, &id, library::thumb_at(duration)) } else { String::new() },
        id,
        path: out.to_string_lossy().into_owned(),
        title,
        game: game.to_string(),
        created: util::unix_ms(),
        duration,
        size: fs::metadata(&out).map(|m| m.len()).unwrap_or(0),
        width: cap.width,
        height: cap.height,
        fps: cap.fps,
        favorite: false,
        kind: "clip".into(),
        audio_tracks: layout.len() as u32,
        folder,
        joins: Vec::new(),
        join_names: Vec::new(),
        draft: false,
        cloud_only: false,
        moved_out: false,
        made: Vec::new(),
        in_desktop,
        also: Vec::new(),
        moving: false,
        away: false,
    })
}

/// AAC begins one packet before 0. An MP4 hides that packet, but an MKV would begin with it, and ffmpeg
/// counts every cut from a file's beginning: a picture too early. The first packet of Opus holds sound from after 0 too.
pub(crate) fn format_args(ext: &str) -> &'static [&'static str] {
    match ext {
        "mkv" => &["-bsf:a", r"noise=drop=lte(pts+d\,0)", "-f", "matroska"],
        _ => &["-movflags", "+faststart"],
    }
}

/// The arguments that make `layout` out of the inputs after the picture, one per source.
fn map_tracks(cmd: &mut std::process::Command, layout: &[Track]) {
    let mut maps: Vec<String> = Vec::new();
    for t in layout {
        match t.parts.as_slice() {
            [one] => maps.push(format!("{}:a", one + 1)),
            parts => {
                let ins: String = parts.iter().map(|i| format!("[{}:a]", i + 1)).collect();
                cmd.arg("-filter_complex").arg(format!("{ins}amix=inputs={}:duration=longest:normalize=0,{}[mix]", parts.len(), tracks::LIMITER));
                maps.push("[mix]".into());
            }
        }
    }
    cmd.args(["-map", "0:v:0"]);
    for m in &maps {
        cmd.arg("-map").arg(m);
    }
    cmd.args(name_args(&layout.iter().map(|t| t.title.clone()).collect::<Vec<_>>()));
}

/// A track's name in both places where an ffmpeg may look for it (`own_titles`).
pub(crate) fn title_args(i: usize, title: &str) -> [String; 4] {
    [format!("-metadata:s:a:{i}"), format!("title={title}"), format!("-metadata:s:a:{i}"), format!("handler_name={title}")]
}

/// The names of a file's sound tracks. The first one is the track that players start with.
pub(crate) fn name_args(titles: &[String]) -> Vec<String> {
    let mut args = Vec::new();
    for (i, t) in titles.iter().enumerate() {
        if !t.is_empty() {
            args.extend(title_args(i, t));
        }
        if titles.len() > 1 {
            args.extend([format!("-disposition:a:{i}"), if i == 0 { "default" } else { "0" }.to_string()]);
        }
    }
    args
}

pub fn peak_db(p: &Pcm) -> Option<f64> {
    if p.data.is_empty() {
        return None;
    }
    let peak = p.data.iter().map(|s| s.unsigned_abs()).max().unwrap_or(0) as f64 / 32768.0;
    Some(tracks::db(peak))
}

/// The loudest moment of these sounds played at once.
fn peak_together(parts: &[&Pcm]) -> f64 {
    let rate = parts.iter().map(|p| p.rate).max().unwrap_or(1).max(1);
    let frames = parts.iter().map(|p| (p.data.len() / 2) as u64 * rate as u64 / p.rate.max(1) as u64).max().unwrap_or(0);
    let mut peak = 0;
    for i in 0..frames {
        for ch in 0..2 {
            let at = |p: &Pcm| if p.rate == rate { i } else { i * p.rate as u64 / rate as u64 };
            let sum: i32 = parts.iter().filter_map(|p| p.data.get(at(p) as usize * 2 + ch)).map(|v| *v as i32).sum();
            peak = peak.max(sum.abs());
        }
    }
    peak as f64 / 32768.0
}

pub(crate) fn trouble_note() -> String {
    crate::procaudio::trouble().map(|(program, why)| format!("; {program} could not be captured on its own: {why}")).unwrap_or_default()
}

/// ffprobe's `stream=index,...` lines, each stream once: in MPEG-TS it lists every stream under its program too.
pub fn streams_once(text: &str) -> Vec<&str> {
    let mut seen: Vec<&str> = Vec::new();
    let mut again = false;
    text.lines()
        .filter(|line| {
            if let Some(index) = line.strip_prefix("index=") {
                again = seen.contains(&index);
                seen.push(index);
            }
            !again
        })
        .collect()
}

pub(crate) const TITLE_TAGS: &str = "title,name,handler_name";

/// The names in each track's `TITLE_TAGS`. ffmpeg's MP4 reader gives a title back as the tag "name", and ffmpeg 8.0
/// not at all: there the handler's name has it. In a file that Glint did not make that one is no title.
pub(crate) fn own_titles(tags: &[[String; 3]]) -> Vec<String> {
    let titles: Vec<String> = tags.iter().map(|[title, name, _]| if title.is_empty() { name } else { title }.clone()).collect();
    let ours = tags.iter().any(|t| [tracks::MIX, "Desktop", "Microphone", "Game"].contains(&t[2].as_str()));
    if !ours || titles.iter().any(|t| !t.is_empty()) {
        return titles;
    }
    tags.iter().map(|t| if t[2] == "SoundHandler" { String::new() } else { t[2].clone() }).collect()
}

/// The names in ffprobe's `stream=index:stream_tags=` + `TITLE_TAGS`, as `default=nw=1` writes them.
pub(crate) fn titles_in(text: &str) -> Vec<String> {
    let mut tags: Vec<[String; 3]> = Vec::new();
    for line in streams_once(text) {
        if line.starts_with("index=") {
            tags.push(Default::default());
        } else if let (Some(last), Some((key, v))) = (tags.last_mut(), line.strip_prefix("TAG:").and_then(|t| t.split_once('='))) {
            if let Some(at) = TITLE_TAGS.split(',').position(|k| k == key) {
                last[at] = v.trim().to_string();
            }
        }
    }
    own_titles(&tags)
}

pub fn audio_titles(ffmpeg: &Path, file: &Path) -> Vec<String> {
    let Some(ffprobe) = library::ffprobe_for(ffmpeg) else { return Vec::new() };
    let Ok(out) = util::hidden_cmd(&ffprobe)
        .args(["-v", "error", "-select_streams", "a", "-show_entries", &format!("stream=index:stream_tags={TITLE_TAGS}"), "-of", "default=nw=1"])
        .arg(file)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
    else {
        return Vec::new();
    };
    titles_in(&String::from_utf8_lossy(&out.stdout))
}

pub fn restore_titles(ffmpeg: &Path, src: &Path, out: &Path) {
    let want = audio_titles(ffmpeg, src);
    if want.iter().all(String::is_empty) {
        return;
    }
    let have = audio_titles(ffmpeg, out);
    if have == want || have.len() != want.len() {
        return;
    }
    let ext = out.extension().map(|e| e.to_string_lossy().into_owned()).unwrap_or_else(|| "mp4".into());
    let tmp = out.with_extension(format!("titles.{ext}"));
    let mut cmd = util::hidden_cmd(ffmpeg);
    cmd.args(["-hide_banner", "-loglevel", "error", "-y", "-i"]).arg(out).args(["-map", "0", "-c", "copy"]);
    for (i, t) in want.iter().enumerate().filter(|(_, t)| !t.is_empty()) {
        cmd.args(title_args(i, t));
    }
    if ext.eq_ignore_ascii_case("mp4") || ext.eq_ignore_ascii_case("mov") {
        cmd.args(["-movflags", "+faststart"]);
    }
    let ok = cmd.arg(&tmp).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok_and(|s| s.success());
    let got = audio_titles(ffmpeg, &tmp);
    // ffprobe 8.0 does not give the names of an MP4's tracks.
    let named = got == want || got.len() == want.len() && got.iter().all(String::is_empty);
    if ok && named && fs::rename(&tmp, out).is_ok() {
        return;
    }
    let _ = fs::remove_file(&tmp);
}

/// Blur's frames reach its encoder through a pipe that carries no color tags, so its file names none.
pub fn restore_color_tags(ffmpeg: &Path, src: &Path, out: &Path) {
    let Some(args) = color_tag_args(&video_tags(ffmpeg, src), &video_tags(ffmpeg, out)) else { return };
    let ext = out.extension().map(|e| e.to_string_lossy().into_owned()).unwrap_or_else(|| "mp4".into());
    let tmp = out.with_extension(format!("tags.{ext}"));
    let mut cmd = util::hidden_cmd(ffmpeg);
    cmd.args(["-hide_banner", "-loglevel", "error", "-y", "-i"]).arg(out).args(["-map", "0", "-c", "copy", "-bsf:v", &args]);
    if ext.eq_ignore_ascii_case("mp4") || ext.eq_ignore_ascii_case("mov") {
        cmd.args(["-movflags", "+faststart"]);
    }
    let ok = cmd.arg(&tmp).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok_and(|s| s.success());
    let (want, got) = (video_tags(ffmpeg, src), video_tags(ffmpeg, &tmp));
    if ok && got.get("color_space").is_some() && got.get("color_space") == want.get("color_space") && fs::metadata(&tmp).is_ok_and(|m| m.len() > 0) && util::flush_file(&tmp).is_ok() && fs::rename(&tmp, out).is_ok() {
        util::log(&format!("blur: the render is tagged with the clip's colors ({args})"));
        return;
    }
    let _ = fs::remove_file(&tmp);
}

fn video_tags(ffmpeg: &Path, file: &Path) -> std::collections::HashMap<String, String> {
    let mut m = std::collections::HashMap::new();
    let Some(ffprobe) = library::ffprobe_for(ffmpeg) else { return m };
    let Ok(out) = util::hidden_cmd(&ffprobe)
        .args(["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name,color_space,color_primaries,color_transfer", "-of", "default=nw=1"])
        .arg(file)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
    else {
        return m;
    };
    for line in String::from_utf8_lossy(&out.stdout).lines() {
        if let Some((k, v)) = line.split_once('=') {
            if !v.is_empty() && v != "unknown" && v != "N/A" {
                m.insert(k.to_string(), v.to_string());
            }
        }
    }
    m
}

fn color_tag_args(src: &std::collections::HashMap<String, String>, out: &std::collections::HashMap<String, String>) -> Option<String> {
    if out.contains_key("color_space") {
        return None;
    }
    let bsf = match out.get("codec_name").map(String::as_str) {
        Some("h264") => "h264_metadata",
        Some("hevc") => "hevc_metadata",
        _ => return None,
    };
    let matrix = match src.get("color_space").map(String::as_str) {
        Some("bt709") => 1,
        Some("bt470bg") => 5,
        Some("smpte170m") => 6,
        _ => return None,
    };
    let primaries = match src.get("color_primaries").map(String::as_str) {
        Some("bt709") => 1,
        Some("bt470bg") => 5,
        Some("smpte170m") => 6,
        _ => 2,
    };
    let transfer = match src.get("color_transfer").map(String::as_str) {
        Some("bt709") => 1,
        Some("bt470m") => 4,
        Some("bt470bg") => 5,
        Some("smpte170m") => 6,
        Some("iec61966-2-1") => 13,
        _ => 2,
    };
    Some(format!("{bsf}=colour_primaries={primaries}:transfer_characteristics={transfer}:matrix_coefficients={matrix}:video_full_range_flag=0"))
}

pub const MIN_TRIM: f64 = 0.5;

pub const TRIM_EARLY_MAX: f64 = 0.05;

/// ffmpeg's MP4 reader moves the first frame it shows to 0, which is the first frame AFTER an edit-list cut,
/// so the frame on screen at `start` is re-timed to the cut.
fn trim_start(ffmpeg: &Path, file: &Path, start: f64) -> (String, Option<String>) {
    let ss = format!("{start:.6}");
    let bsf = match crate::editor::frames_on_screen(ffmpeg, file, &[start]).first().copied().flatten() {
        Some(f) if f >= 0.0 && f < start - 0.0005 => {
            let rel = f - start;
            Some(format!("setts=pts='if(between(PTS*TB\\,{:.6}\\,{:.6})\\,0\\,PTS)'", rel - 0.001, (rel + 0.001).min(0.0)))
        }
        _ => None,
    };
    (ss, bsf)
}

pub fn output_dir(s: &Settings, src: &ClipMeta) -> (PathBuf, String) {
    let clips = PathBuf::from(&s.clips_dir);
    if src.draft {
        let d = clips.join(&src.folder);
        return if !src.folder.is_empty() && d.is_dir() { (d, src.folder.clone()) } else { (clips, String::new()) };
    }
    (Path::new(&src.path).parent().map(Path::to_path_buf).unwrap_or(clips), src.folder.clone())
}

pub fn trim(s: &Settings, src: &ClipMeta, start: f64, end: f64, include_mic: bool) -> Result<ClipMeta, String> {
    let ffmpeg = util::find_exe(&s.ffmpeg_path, "ffmpeg").ok_or("ffmpeg.exe was not found")?;
    if end - start < MIN_TRIM {
        return Err("The selection is too short".into());
    }
    let src_path = PathBuf::from(&src.path);
    let (dir, folder) = output_dir(s, src);
    let duration = if src.duration > 0.0 { src.duration } else { library::probe(&ffmpeg, &src_path, false).map(|p| p.duration).unwrap_or(0.0) };
    let whole_draft = src.draft && include_mic && start <= 0.002 && duration > 0.0 && end >= duration - 0.002;
    let title = if whole_draft { src.title.clone() } else { crate::naming::derived_title(&src.title, crate::naming::TAG_TRIMMED) };
    let out = reserve_path(&dir, &util::sanitize_filename(&title), "mp4");
    let (ss, bsf) = trim_start(&ffmpeg, &src_path, start);
    let mut cmd = util::hidden_cmd(&ffmpeg);
    cmd.args(["-hide_banner", "-loglevel", "error", "-y", "-ss", &ss, "-to", &format!("{end:.3}"), "-i"]).arg(&src_path);
    if let Some(b) = &bsf {
        cmd.args(["-bsf:v", b]);
    }
    let names = audio_titles(&ffmpeg, &src_path);
    let titled = names.iter().any(|n| n == "Mix" || n == "Microphone");
    let kept: Vec<usize> = if !include_mic && titled {
        let keep: Vec<usize> = (0..names.len()).filter(|&i| names[i] != "Mix" && names[i] != "Microphone").collect();
        cmd.args(["-map", "0:v:0"]);
        for (o, i) in keep.iter().enumerate() {
            cmd.arg("-map").arg(format!("0:a:{i}")).arg(format!("-disposition:a:{o}")).arg(if o == 0 { "default" } else { "0" });
        }
        keep
    } else if !include_mic && src.audio_tracks >= 3 {
        cmd.args(["-map", "0:v:0", "-map", "0:a:1", "-disposition:a:0", "default"]);
        if src.audio_tracks >= 4 {
            cmd.args(["-map", "0:a:3", "-disposition:a:1", "0"]);
            vec![1, 3]
        } else {
            vec![1]
        }
    } else {
        // An MP4 holds no timecode, data or subtitle track of another file as it is.
        cmd.args(["-map", "0:v", "-map", "0:a?"]);
        (0..names.len()).collect()
    };
    for (o, i) in kept.iter().enumerate() {
        if let Some(n) = names.get(*i).filter(|n| !n.is_empty()) {
            cmd.args(title_args(o, n));
        }
    }
    cmd.args(["-c", "copy", "-movflags", "+faststart"]).arg(&out);
    let output = cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped()).output().map_err(|e| {
        let _ = fs::remove_file(&out);
        format!("Could not start ffmpeg: {e}")
    })?;
    if !output.status.success() || !fs::metadata(&out).is_ok_and(|m| m.len() > 0) {
        let _ = fs::remove_file(&out);
        if crate::ffrun::disk_full(&String::from_utf8_lossy(&output.stderr)) {
            return Err(crate::ffrun::DISK_FULL.into());
        }
        return Err(crate::cfa::explain(format!("Trim failed: {}", util::last_lines(&output.stderr, 2)), &out));
    }
    let mut meta = library::register(&ffmpeg, &out, &title, &src.game, if whole_draft { "joined" } else { "trim" });
    meta.fps = src.fps;
    meta.folder = folder;
    meta.in_desktop = src.in_desktop.iter().filter(|t| kept.iter().any(|i| names.get(*i) == Some(*t))).cloned().collect();
    meta.made = library::made_from(src, if !whole_draft && end - start < duration - 0.05 { &["trim"] } else { &[] });
    if whole_draft {
        meta.joins = src.joins.clone();
        meta.join_names = src.join_names.clone();
    }
    Ok(meta)
}

#[cfg(test)]
mod stream_list_tests {
    use super::{streams_once, titles_in};

    #[test]
    fn a_tracks_name_is_read_with_every_ffmpeg() {
        let read = |tracks: &[&str]| titles_in(&tracks.iter().enumerate().map(|(i, t)| format!("index={}\n{t}\n", i + 1)).collect::<String>());
        let names = ["Mix", "Microphone", "Game", "My = app"];
        for tags in ["TAG:title=X\nTAG:handler_name=SoundHandler", "TAG:handler_name=old\nTAG:name=X", "TAG:language=und\nTAG:handler_name=X"] {
            let tracks = names.map(|n| tags.replace('X', n));
            assert_eq!(read(&tracks.each_ref().map(String::as_str)), names);
        }
        assert_eq!(read(&["TAG:handler_name=Mix", "TAG:handler_name=SoundHandler"]), ["Mix", ""]);
        assert_eq!(read(&["TAG:handler_name=Core Media Audio", ""]), ["", ""]);
        assert_eq!(read(&["TAG:title=\nTAG:name=Desktop", "TAG:handler_name=Game"]), ["Desktop", ""]);
    }

    #[test]
    fn a_stream_listed_under_its_program_too_counts_once() {
        let ts = "index=1\nTAG:title=Mix\nindex=2\nTAG:title=Game\nindex=1\nTAG:title=Mix\nindex=2\nTAG:title=Game\n";
        assert_eq!(streams_once(ts), ["index=1", "TAG:title=Mix", "index=2", "TAG:title=Game"]);
        let mp4 = "index=1\nchannels=2\nindex=12\nchannels=1\n";
        assert_eq!(streams_once(mp4), mp4.lines().collect::<Vec<_>>());
    }
}

#[cfg(test)]
mod color_tag_tests {
    use super::color_tag_args;
    use std::collections::HashMap;

    fn tags(v: &[(&str, &str)]) -> HashMap<String, String> {
        v.iter().map(|(k, x)| (k.to_string(), x.to_string())).collect()
    }

    #[test]
    fn blur_render_gets_the_clips_tags() {
        let rec = tags(&[("codec_name", "h264"), ("color_space", "bt470bg"), ("color_primaries", "bt709"), ("color_transfer", "iec61966-2-1")]);
        let bare = tags(&[("codec_name", "h264")]);
        assert_eq!(color_tag_args(&rec, &bare).as_deref(), Some("h264_metadata=colour_primaries=1:transfer_characteristics=13:matrix_coefficients=5:video_full_range_flag=0"));
        assert_eq!(color_tag_args(&rec, &tags(&[("codec_name", "hevc")])).as_deref(), Some("hevc_metadata=colour_primaries=1:transfer_characteristics=13:matrix_coefficients=5:video_full_range_flag=0"));
        assert_eq!(color_tag_args(&tags(&[("color_space", "bt709")]), &bare).as_deref(), Some("h264_metadata=colour_primaries=2:transfer_characteristics=2:matrix_coefficients=1:video_full_range_flag=0"));
        assert_eq!(color_tag_args(&rec, &tags(&[("codec_name", "h264"), ("color_space", "bt709")])), None);
        assert_eq!(color_tag_args(&bare, &bare), None);
        assert_eq!(color_tag_args(&rec, &tags(&[("codec_name", "av1")])), None);
    }
}

#[cfg(test)]
mod format_tests {
    use super::*;
    use crate::editor::{ExportOpts, Range};
    use crate::expout::Output;
    use std::sync::atomic::AtomicBool;

    const SECS: f64 = 6.0;
    const LEAD: f64 = 0.5;
    const BEEP: f64 = 3.0;
    const NEVER: AtomicBool = AtomicBool::new(false);

    struct Bench {
        ffmpeg: PathBuf,
        dir: PathBuf,
        video: Vec<u8>,
    }

    impl Bench {
        /// Each picture says its number in ten blocks along the top, black for 0 and white for 1.
        fn new() -> Option<Bench> {
            let ffmpeg = util::find_exe("", "ffmpeg")?;
            let dir = std::env::temp_dir().join(format!("glint-clip-format-{}", util::new_id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            let bits: Vec<String> = (0..10).map(|b| format!("drawbox=x={}:y=0:w=32:h=40:color=white:t=fill:enable='mod(floor(n/{}),2)'", b * 32, 1 << b)).collect();
            let out = util::hidden_cmd(&ffmpeg)
                .args(["-v", "error", "-f", "lavfi", "-i", &format!("color=black:s=320x180:r=60:d={}", SECS + LEAD), "-vf", &bits.join(",")])
                .args(["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-bf", "0", "-g", "60", "-f", "mpegts", "-"])
                .output()
                .unwrap();
            assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
            Some(Bench { ffmpeg, dir, video: out.stdout })
        }

        fn settings(&self, format: &str) -> Settings {
            Settings { clips_dir: self.dir.to_string_lossy().into_owned(), clip_format: format.into(), encoder: "x264".into(), ffmpeg_path: self.ffmpeg.to_string_lossy().into_owned(), ..Default::default() }
        }

        fn clip(&self, format: &str) -> ClipMeta {
            let beep = |hz: f64| {
                let sound = |n: usize| if (BEEP..BEEP + 0.1).contains(&(n as f64 / 48_000.0)) { ((n as f64 * hz * std::f64::consts::TAU / 48_000.0).sin() * 9_000.0) as i16 } else { 0 };
                Pcm { rate: 48_000, data: (0..(SECS * 48_000.0) as usize).flat_map(|n| [sound(n); 2]).collect() }
            };
            let snap = Snapshot { header: self.video.clone(), gops: Vec::new(), segments: vec![(0.0, SECS)], duration: SECS, lead: LEAD, moves: Vec::new() };
            let apps = vec![crate::appaudio::AppPcm { id: "discord".into(), other_output: false, who: Vec::new(), name: "Discord".into(), pcm: beep(900.0) }];
            let cap = Capture { snap, desk: Some(beep(500.0)), mic: Some(beep(700.0)), game: None, game_other_output: false, game_who: Vec::new(), apps, rest: None, width: 320, height: 180, fps: 60 };
            write_quick(&self.settings(format), cap, "Format", false).unwrap()
        }

        fn run(&self, exe: &Path, args: &[&str]) -> Vec<u8> {
            let out = util::hidden_cmd(exe).args(["-v", "error"]).args(args).output().unwrap();
            assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
            out.stdout
        }

        fn picture(&self, file: &str, at: f64) -> u32 {
            let pixels = self.run(&self.ffmpeg, &["-ss", &format!("{at:.3}"), "-i", file, "-frames:v", "1", "-vf", "scale=320:180", "-f", "rawvideo", "-pix_fmt", "gray", "-"]);
            (0..10).filter(|b| pixels[20 * 320 + b * 32 + 16] > 128).map(|b| 1 << b).sum()
        }

        fn beep(&self, file: &str, track: usize) -> f64 {
            let sound = self.run(&self.ffmpeg, &["-i", file, "-map", &format!("0:a:{track}"), "-af", "aresample=async=1:first_pts=0", "-ac", "1", "-ar", "48000", "-f", "s16le", "-"]);
            sound.chunks_exact(2).position(|s| i16::from_le_bytes([s[0], s[1]]).unsigned_abs() > 1_500).map_or(-1.0, |n| n as f64 / 48_000.0)
        }

        fn starts(&self, file: &str) -> Vec<f64> {
            let said = self.run(&library::ffprobe_for(&self.ffmpeg).unwrap(), &["-show_entries", "stream=start_time:format=start_time", "-of", "default=nw=1:nk=1", file]);
            String::from_utf8_lossy(&said).lines().map(|l| l.trim().parse().unwrap()).collect()
        }

        fn secs(&self, file: &str) -> f64 {
            library::probe(&self.ffmpeg, Path::new(file), false).unwrap().duration
        }

        /// ffprobe 8.0 does not give the names of an MP4's tracks, so there they are looked for in the file.
        fn has_names(&self, file: &str, names: &[&str]) -> bool {
            let read = audio_titles(&self.ffmpeg, Path::new(file));
            let bytes = fs::read(file).unwrap();
            read == names || read.len() == names.len() && read.iter().all(String::is_empty) && names.iter().all(|n| bytes.windows(n.len()).any(|w| w == n.as_bytes()))
        }
    }

    impl Drop for Bench {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    #[test]
    fn an_mkv_clip_works_wherever_an_mp4_clip_does() {
        let Some(t) = Bench::new() else { return println!("skipped: no ffmpeg on PATH") };
        const NAMES: [&str; 4] = ["Mix", "Desktop", "Microphone", "Discord"];
        let clips = ["mp4", "mkv"].map(|format| (format, t.clip(format)));
        let reads_mp4_names = audio_titles(&t.ffmpeg, Path::new(&clips[0].1.path)) == NAMES;
        for (format, clip) in &clips {
            let named = |file: &str| t.has_names(file, &NAMES) || (*format == "mp4" && !reads_mp4_names);
            let (s, file) = (t.settings(format), clip.path.as_str());
            let first = fs::read(file).unwrap();
            assert!(file.ends_with(&format!(".{format}")) && (first[4..8] == *b"ftyp") == (*format == "mp4"), "{file}");
            assert!(t.has_names(file, &NAMES) && clip.audio_tracks == 4, "{format}: {:?}", audio_titles(&t.ffmpeg, Path::new(file)));
            assert!((t.secs(file) - SECS).abs() < 0.03, "{format}: {} s", t.secs(file));
            assert_eq!(t.starts(file), [0.0; 6], "{format}: cuts are counted from the first of these");
            assert_eq!([0.5, 1.0, 5.0].map(|at| t.picture(file, at)), [60, 90, 330], "{format}");
            for track in 0..4 {
                assert!((t.beep(file, track) - BEEP).abs() < 0.004, "{format}, track {track}: {}", t.beep(file, track));
            }
            let retimed = crate::blur::sync_issue(&library::ffprobe_for(&t.ffmpeg).unwrap(), Path::new(file));
            assert!(!retimed.as_ref().is_some_and(|why| why.contains("after the audio")), "{format}: an extra encode before Blur, {retimed:?}");

            let cut = trim(&s, clip, 1.37, 4.2, true).unwrap();
            assert!(named(&cut.path), "{format}: {}", cut.path);
            assert!((t.secs(&cut.path) - 2.83).abs() < 0.04 && (t.beep(&cut.path, 0) - (BEEP - 1.37)).abs() < 0.004, "{format}: {} s, beep {}", t.secs(&cut.path), t.beep(&cut.path, 0));
            assert_eq!(t.picture(&cut.path, 0.0), 112, "{format}");

            for (out, ending) in [(Output::default(), ".mp4"), (Output { format: "mkv".into(), ..Default::default() }, ".mkv")] {
                let segments = [(0.5, 1.5), (2.5, 4.5)].map(|(start, end)| Range { start, end, ..Default::default() }).to_vec();
                let made = crate::editor::export(&s, clip, &ExportOpts { segments, out, ..Default::default() }, &mut |_| {}).unwrap();
                assert!(made.path.ends_with(ending) && named(&made.path), "{format} to {}", made.path);
                assert!((t.secs(&made.path) - 3.0).abs() < 0.04, "{format} to {ending}: {} s", t.secs(&made.path));
                assert_eq!(t.starts(&made.path), [0.0; 6], "{format} to {ending}");
            }

            let small = crate::compress::compress(&t.ffmpeg, Path::new(file), 10, &format!("format-{format}"), "ultrafast", &NEVER, &mut |_| {}).unwrap();
            let larger = t.dir.join(format!("{format} larger.mp4"));
            crate::upscale::run(&t.ffmpeg, Path::new(file), &larger, &crate::upscale::UpscaleOpts { height: 360, encoder: "x264".into(), ..Default::default() }, &NEVER, &mut |_| {}).unwrap();
            let sent = t.dir.join(format!("{format} sent.mp4"));
            let args = crate::share::prepare_args(Path::new(file), &sent, "h264", "yuv420p", "aac", 60, false);
            t.run(&t.ffmpeg, &args.iter().map(String::as_str).collect::<Vec<_>>());
            assert!(named(&larger.to_string_lossy()), "{format}: {:?}", audio_titles(&t.ffmpeg, &larger));
            for made in [&small.file, &larger, &sent] {
                let made = made.to_string_lossy();
                assert!((t.picture(&made, 1.0).abs_diff(90)) <= 1 && (t.beep(&made, 0) - BEEP).abs() < 0.03 && (t.secs(&made) - SECS).abs() < 0.05, "{made}: picture {}, beep {}, {} s", t.picture(&made, 1.0), t.beep(&made, 0), t.secs(&made));
            }
            let _ = fs::remove_file(&small.file);
        }

        let cut_off = t.dir.join("cut off.mkv");
        fs::write(&cut_off, t.run(&t.ffmpeg, &["-i", &clips[1].1.path, "-map", "0", "-c", "copy", "-f", "matroska", "-"])).unwrap();
        assert!((t.secs(&cut_off.to_string_lossy()) - SECS).abs() < 0.05, "an MKV that ffmpeg did not finish has no length of its own: {} s", t.secs(&cut_off.to_string_lossy()));

        let ffprobe = library::ffprobe_for(&t.ffmpeg).unwrap();
        for (a, b) in [(1, 1), (0, 1), (1, 0)] {
            let pair = [&clips[a], &clips[b]];
            let srcs = crate::join::probe_all(&ffprobe, &pair.map(|(format, clip)| (Path::new(&clip.path), *format)), &NEVER).unwrap();
            let out = t.dir.join(format!("joined {a}{b}.mp4"));
            let done = crate::join::join(&t.ffmpeg, &srcs, &[60, 60], false, &out, "joined", "x264", &NEVER, &mut |_| {}).unwrap();
            let file = out.to_string_lossy();
            assert!((a, b) != (1, 1) && !reads_mp4_names || t.has_names(&file, &NAMES), "{a}{b}: {:?}", audio_titles(&t.ffmpeg, &out));
            assert!((t.secs(&file) - 2.0 * SECS).abs() < 0.1, "{a}{b}: {} s", t.secs(&file));
            assert!(t.picture(&file, done.starts[1] + 1.0).abs_diff(90) <= 1, "{a}{b}: {}", t.picture(&file, done.starts[1] + 1.0));
        }
    }

    #[test]
    fn an_mkv_keeps_every_sound_from_0_on() {
        let Some(t) = Bench::new() else { return println!("skipped: no ffmpeg on PATH") };
        let first = |file: &Path| t.starts(&file.to_string_lossy())[0];
        for (codec, at) in [("aac", 0.0..=0.0), ("libopus", -0.02..=0.0), ("libmp3lame", -0.03..=0.0)] {
            let (made, copy) = (t.dir.join(format!("{codec}.mkv")), t.dir.join(format!("{codec} copy.mkv")));
            let mp4 = t.dir.join(format!("{codec}.mp4"));
            let sound = ["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2", "-c:a", codec];
            t.run(&t.ffmpeg, &[&sound[..], &[&*mp4.to_string_lossy()]].concat());
            t.run(&t.ffmpeg, &[&sound[..], format_args("mkv"), &[&*made.to_string_lossy()]].concat());
            t.run(&t.ffmpeg, &[&["-i", &*mp4.to_string_lossy(), "-c", "copy"][..], format_args("mkv"), &[&*copy.to_string_lossy()]].concat());
            assert!(at.contains(&first(&made)), "{codec} begins at {}", first(&made));
            assert!(first(&copy) <= 0.0, "a copy of {codec} begins at {}", first(&copy));
        }

        let segments = [(0.5, 1.5), (2.5, 4.5)].map(|(start, end)| Range { start, end, ..Default::default() }).to_vec();
        let out = Output { format: "mkv".into(), audio: "opus".into(), ..Default::default() };
        let made = crate::editor::export(&t.settings("mp4"), &t.clip("mp4"), &ExportOpts { segments, out, ..Default::default() }, &mut |_| {}).unwrap();
        assert!(t.starts(&made.path)[1..5].iter().all(|at| *at <= 0.0), "{:?}", t.starts(&made.path));
    }

    #[test]
    fn track_names_come_back_in_an_mp4_that_ffprobe_cannot_name() {
        let Some(t) = Bench::new() else { return println!("skipped: no ffmpeg on PATH") };
        let clip = t.clip("mkv");
        let bare = t.dir.join("bare.mp4");
        let file = bare.to_string_lossy();
        t.run(&t.ffmpeg, &["-i", &clip.path, "-map", "0", "-c", "copy", "-map_metadata", "-1", "-map_metadata:s:a", "-1", &file]);
        const NAMES: [&str; 4] = ["Mix", "Desktop", "Microphone", "Discord"];
        assert!(!t.has_names(&file, &NAMES));
        restore_titles(&t.ffmpeg, Path::new(&clip.path), &bare);
        assert!(t.has_names(&file, &NAMES), "{:?}", audio_titles(&t.ffmpeg, &bare));
    }
}
