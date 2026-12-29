use crate::editor::{self, AudioEdit, ExportOpts, GainRamp, GainRegion, Range, TrackVolume};
use crate::join;
use crate::library::{self, ClipMeta};
use crate::settings::Settings;
use crate::util;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};

#[derive(Clone, Debug, Default)]
pub struct Source {
    pub clip: String,
    pub title: String,
    pub path: String,
    pub duration: f64,
    pub start: f64,
    pub fps: u32,
    pub missing: bool,
}

#[derive(Clone, Debug, Default)]
pub struct Target {
    pub id: String,
    pub title: String,
    pub game: String,
    pub folder: String,
}

pub static JOINS_MADE: AtomicU32 = AtomicU32::new(0);

pub const TMP_PREFIX: &str = "projexport-";

pub(crate) struct TmpFile(pub PathBuf);

impl Drop for TmpFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
        if let (Some(dir), Some(name)) = (self.0.parent(), self.0.file_name()) {
            let _ = std::fs::remove_file(dir.join(format!(".{}.joining", name.to_string_lossy())));
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Piece {
    k: usize,
    a: f64,
    b: f64,
}

fn pieces(sources: &[Source], a: f64, b: f64) -> Vec<Piece> {
    let mut out = Vec::new();
    for (k, s) in sources.iter().enumerate() {
        let (lo, hi) = (a.max(s.start), b.min(s.start + s.duration));
        if hi - lo > 1e-4 {
            out.push(Piece { k, a: lo, b: hi });
        }
    }
    out
}

fn still_piece(sources: &[Source], t: f64) -> Option<Piece> {
    if !t.is_finite() {
        return None;
    }
    pieces(sources, t, t + 1e-3).into_iter().next().or_else(|| pieces(sources, t - 1e-3, t).into_iter().last())
}

fn used(sources: &[Source], opts: &ExportOpts) -> (Vec<usize>, Vec<Range>) {
    let total: f64 = sources.last().map(|s| s.start + s.duration).unwrap_or(0.0);
    let given: Vec<Range> = if opts.segments.is_empty() {
        let start = if opts.start.is_finite() { opts.start.clamp(0.0, total) } else { 0.0 };
        let end = if opts.end.is_finite() && opts.end > start { opts.end.min(total) } else { total };
        vec![Range { start, end, color: Some(opts.color.clone()), ..Default::default() }]
    } else {
        opts.segments.clone()
    };
    let mut segs: Vec<Range> = Vec::new();
    let mut ks: Vec<usize> = Vec::new();
    for g in given {
        if g.gap.is_finite() && g.gap > 0.0005 {
            if let Some(p) = g.still.and_then(|t| still_piece(sources, t)) {
                if !ks.contains(&p.k) {
                    ks.push(p.k);
                }
            }
            segs.push(g);
            continue;
        }
        for p in pieces(sources, g.start, g.end) {
            if !ks.contains(&p.k) {
                ks.push(p.k);
            }
            segs.push(Range { start: p.a, end: p.b, ..g.clone() });
        }
    }
    ks.sort_unstable();
    (ks, segs)
}

const ROOM_AROUND_USE_SECS: f64 = 0.5;

/// In MPEG-TS ffmpeg's seek lands somewhere near the asked time, at times after it.
pub(crate) fn seeks_exactly(path: &str) -> bool {
    !Path::new(path).extension().is_some_and(|e| ["ts", "m2ts", "mts"].iter().any(|x| e.eq_ignore_ascii_case(x)))
}

fn needed_parts(sources: &[Source], ks: &[usize], segs: &[Range]) -> Vec<join::Window> {
    let mut used_spans: Vec<Option<(f64, f64)>> = vec![None; ks.len()];
    for g in segs {
        let p = if g.gap.is_finite() && g.gap > 0.0005 {
            g.still.and_then(|t| still_piece(sources, t).map(|p| Piece { a: t.min(p.b), b: t.min(p.b), ..p }))
        } else {
            pieces(sources, g.start, g.end).into_iter().next()
        };
        let Some((p, i)) = p.and_then(|p| Some((p, ks.iter().position(|&k| k == p.k)?))) else { continue };
        let clip_start = sources[p.k].start;
        let (first, last) = used_spans[i].unwrap_or((f64::INFINITY, f64::NEG_INFINITY));
        used_spans[i] = Some((first.min(p.a - clip_start), last.max(p.b - clip_start)));
    }
    used_spans
        .into_iter()
        .zip(ks)
        .map(|(span, &k)| {
            let (first, last) = span?;
            let s = &sources[k];
            let fps = if s.fps > 0 { s.fps as f64 } else { 60.0 };
            let from = ((first - ROOM_AROUND_USE_SECS).max(0.0) * fps).floor() / fps;
            let to = (last + ROOM_AROUND_USE_SECS).min(s.duration);
            let saves_enough = to - from < s.duration * 0.9;
            (saves_enough && seeks_exactly(&s.path)).then_some((from, to))
        })
        .collect()
}

fn export_encodes_the_join(opts: &ExportOpts, segs: &[Range]) -> bool {
    let plain = editor::is_neutral(&opts.color) && segs.iter().all(|g| !g.blank && g.color.as_ref().is_none_or(editor::is_neutral));
    let one_run = segs.iter().all(|g| g.still.is_none()) && segs.windows(2).all(|w| (w[1].start - w[0].end).abs() <= 1e-3);
    let export_may_copy_it = plain && one_run && opts.audio.is_empty() && opts.overlays.is_empty() && opts.canvas.is_none() && opts.out.content_default();
    !export_may_copy_it
}

#[derive(Clone, Copy, Debug)]
struct ClipInJoin {
    k: usize,
    starts_at: f64,
    kept_from: f64,
    kept_to: f64,
}

impl ClipInJoin {
    fn new(k: usize, starts_at: f64, kept: join::Window) -> ClipInJoin {
        let (kept_from, kept_to) = kept.unwrap_or((0.0, f64::INFINITY));
        ClipInJoin { k, starts_at, kept_from, kept_to }
    }
}

struct Map<'a> {
    sources: &'a [Source],
    exported: Vec<ClipInJoin>,
}

impl Map<'_> {
    fn at(&self, k: usize, s: f64) -> Option<f64> {
        self.exported.iter().find(|c| c.k == k).map(|c| c.starts_at + (s - self.sources[k].start - c.kept_from))
    }
    fn end_of(&self, k: usize) -> f64 {
        let i = self.exported.iter().position(|c| c.k == k);
        i.and_then(|i| self.exported.get(i + 1)).map(|c| c.starts_at - 0.0005).unwrap_or(f64::INFINITY)
    }
    fn span(&self, a: f64, b: f64) -> Vec<(f64, f64, Piece)> {
        pieces(self.sources, a, b)
            .into_iter()
            .filter_map(|p| {
                let (clip, source_start) = (self.exported.iter().find(|c| c.k == p.k)?, self.sources[p.k].start);
                let kept = Piece { a: p.a.max(source_start + clip.kept_from), b: p.b.min(source_start + clip.kept_to), ..p };
                (kept.b - kept.a > 1e-4).then_some(())?;
                Some((self.at(p.k, kept.a)?, self.at(p.k, kept.b)?, kept))
            })
            .collect()
    }
}

type RowMap = Vec<Vec<(u32, Vec<(f64, f64)>)>>;

fn map_opts(opts: &ExportOpts, segs: Vec<Range>, map: &Map, rows: &RowMap) -> ExportOpts {
    let mut o = opts.clone();
    o.track_titles = Vec::new();
    o.track_map = Vec::new();
    o.track_over = Vec::new();
    o.start = 0.0;
    o.end = 0.0;
    o.segments = segs
        .into_iter()
        .filter_map(|g| {
            if g.gap.is_finite() && g.gap > 0.0005 {
                let still = g.still.and_then(|t| still_piece(map.sources, t).and_then(|p| map.at(p.k, t.min(p.b)).map(|x| x.min(map.end_of(p.k)))));
                return Some(Range { still, ..g });
            }
            let p = pieces(map.sources, g.start, g.end).into_iter().next()?;
            let end = map.at(p.k, p.b)?.min(map.end_of(p.k));
            Some(Range { start: map.at(p.k, p.a)?, end, ..g })
        })
        .collect();
    let track_to_file = |i: u32| -> Option<u32> { rows.get(i as usize).and_then(|v| v.first()).map(|x| x.0) };
    let regions = |rs: &[GainRegion]| -> Vec<GainRegion> { rs.iter().flat_map(|g| map.span(g.start, g.end).into_iter().map(move |(a, b, _)| GainRegion { start: a, end: b, gain: g.gain })).collect() };
    let fades = |fs: &[GainRamp]| -> Vec<GainRamp> {
        fs.iter()
            .flat_map(|g| {
                let len = (g.end - g.start).max(1e-9);
                let at = move |x: f64| g.from + (g.to - g.from) * (((x - g.start) / len).clamp(0.0, 1.0) as f32);
                map.span(g.start, g.end).into_iter().map(move |(a, b, p)| GainRamp { start: a, end: b, from: at(p.a), to: at(p.b) })
            })
            .collect()
    };
    let mut audio: Vec<AudioEdit> = Vec::new();
    for e in &opts.audio {
        match e.source.as_str() {
            "track" => {
                for (index, zeros) in rows.get(e.index as usize).cloned().unwrap_or_default() {
                    let mut rs: Vec<GainRegion> = zeros.iter().map(|&(a, b)| GainRegion { start: a, end: b, gain: 0.0 }).collect();
                    rs.extend(regions(&e.regions));
                    audio.push(AudioEdit { index, regions: rs, fades: fades(&e.fades), ..e.clone() });
                }
            }
            "file" if e.through => audio.push(e.clone()),
            "file" => {
                let len = if e.length > 0.0 { e.length } else { f64::INFINITY };
                let total = map.sources.last().map(|s| s.start + s.duration).unwrap_or(0.0);
                for (a, _b, p) in map.span(e.offset, (e.offset + len).min(total.max(e.offset))) {
                    let rs: Vec<GainRegion> = e.regions.iter().flat_map(|g| map.span(g.start.max(p.a), g.end.min(p.b)).into_iter().map(move |(x, y, _)| GainRegion { start: x, end: y, gain: g.gain })).collect();
                    audio.push(AudioEdit { offset: a, trim_start: e.trim_start + (p.a - e.offset), length: p.b - p.a, regions: rs, ..e.clone() });
                }
            }
            _ => audio.push(e.clone()),
        }
    }
    if audio.is_empty() && !opts.audio.is_empty() {
        o.tracks = vec![TrackVolume { index: 0, volume: 0.0 }];
    }
    o.audio = audio;
    if !opts.tracks.is_empty() {
        o.tracks = opts.tracks.iter().filter_map(|t| Some(TrackVolume { index: if t.volume <= 0.0 { t.index } else { track_to_file(t.index)? }, volume: t.volume })).collect();
    }
    o
}

fn role_rows(opts: &ExportOpts, map: &Map, used: &[(usize, (f64, f64))], file_track: &dyn Fn(usize, u32) -> Option<u32>) -> RowMap {
    let n_rows = opts.track_map.iter().map(|m| m.streams.len()).max().unwrap_or(0).max(opts.track_titles.len());
    let stream_of = |i: usize, row: usize| -> Option<u32> {
        let clip = &map.sources[i].clip;
        opts.track_map.iter().find(|m| &m.clip == clip)?.streams.get(row).copied().filter(|s| *s >= 0).map(|s| s as u32)
    };
    (0..n_rows)
        .map(|row| {
            let mut groups: Vec<(u32, Vec<usize>)> = Vec::new();
            for &(i, _) in used {
                let Some(jt) = stream_of(i, row).and_then(|s| file_track(i, s)) else { continue };
                match groups.iter_mut().find(|g| g.0 == jt) {
                    Some(g) => g.1.push(i),
                    None => groups.push((jt, vec![i])),
                }
            }
            let mut out: Vec<(u32, Vec<(f64, f64)>)> = groups.into_iter().map(|(jt, is)| (jt, used.iter().filter(|(i, _)| !is.contains(i)).map(|(_, span)| *span).collect())).collect();
            for v in opts.track_over.iter().filter(|v| v.row as usize == row && v.end > v.start) {
                for (a, b, p) in map.span(v.start, v.end) {
                    if let Some(own) = stream_of(p.k, row).and_then(|s| file_track(p.k, s)) {
                        if let Some(e) = out.iter_mut().find(|e| e.0 == own) {
                            e.1.push((a, b));
                        }
                    }
                    if let Some(jt) = file_track(p.k, v.stream) {
                        out.push((jt, vec![(-1.0e6, a), (b, 1.0e6)]));
                    }
                }
            }
            out
        })
        .collect()
}

fn track_titles(ffmpeg: &Path, files: &[&Source], cancel: &AtomicBool) -> Result<(Vec<join::Src>, join::Tracks), String> {
    let ffprobe = library::ffprobe_for(ffmpeg).ok_or("Could not read the clips (ffprobe.exe was not found)")?;
    let list: Vec<(&Path, &str)> = files.iter().map(|s| (Path::new(&s.path), s.title.as_str())).collect();
    let srcs = join::probe_all(&ffprobe, &list, cancel).map_err(|e| if e == join::CANCELLED { editor::CANCELLED.to_string() } else { e })?;
    let tracks = join::Tracks::of(&srcs);
    Ok((srcs, tracks))
}

pub fn export_cancellable(s: &Settings, target: &Target, sources: &[Source], opts: &ExportOpts, id: &str, send: editor::SendProgress) -> Result<ClipMeta, String> {
    let _deleted_even_when_refused = editor::OverlayFiles::of(opts);
    editor::ExportGuard::new(id, send)?.run(|g| {
        let mut progress = |stage: &str, pct: f32| g.progress(stage, pct, if stage == "join" { pct * 0.4 } else { 40.0 + pct * 0.6 });
        export_with(s, target, sources, opts, &g.flag, &mut progress)
    })
}

pub fn export(s: &Settings, target: &Target, sources: &[Source], opts: &ExportOpts, progress: &mut dyn FnMut(&str, f32)) -> Result<ClipMeta, String> {
    export_with(s, target, sources, opts, &AtomicBool::new(false), progress)
}

fn export_with(s: &Settings, target: &Target, sources: &[Source], opts: &ExportOpts, cancel: &AtomicBool, progress: &mut dyn FnMut(&str, f32)) -> Result<ClipMeta, String> {
    let ffmpeg = util::find_exe(&s.ffmpeg_path, "ffmpeg").ok_or("ffmpeg.exe was not found")?;
    if sources.is_empty() {
        return Err("The project has no clips".into());
    }
    let (ks, segs) = used(sources, opts);
    if ks.is_empty() {
        return Err("The selection is too short".into());
    }
    for &k in &ks {
        let src = &sources[k];
        if src.missing || !Path::new(&src.path).is_file() {
            util::log(&format!("export project {}: clip {} (\"{}\") is missing", target.id, src.clip, src.title));
            return Err(format!("The clip \"{}\" of this project is missing (deleted, or its file was moved), so the project cannot be exported", src.title));
        }
    }
    for e in opts.audio.iter().filter(|e| e.source == "file") {
        if Path::new(&e.path).is_file() {
            continue;
        }
        let same = |p: &str| !p.is_empty() && Path::new(p).to_string_lossy().to_lowercase() == Path::new(&e.path).to_string_lossy().to_lowercase();
        if let Some(src) = sources.iter().find(|x| same(&x.path)) {
            util::log(&format!("export project {}: the sound of clip {} (\"{}\") is missing", target.id, src.clip, src.title));
            return Err(format!("The clip \"{}\" of this project is missing (deleted, or its file was moved), so the project cannot be exported", src.title));
        }
    }
    let present: Vec<&Source> = sources.iter().filter(|x| !x.missing && Path::new(&x.path).is_file()).collect();
    let (present_srcs, project) = track_titles(&ffmpeg, &present, cancel)?;
    let meta_for = |path: &Path, fps: u32| -> ClipMeta {
        let p = library::probe(&ffmpeg, path, false).unwrap_or_default();
        ClipMeta {
            id: target.id.clone(),
            path: path.to_string_lossy().into_owned(),
            title: target.title.clone(),
            game: target.game.clone(),
            created: util::unix_ms(),
            duration: p.duration,
            width: p.width,
            height: p.height,
            fps: if fps > 0 { fps } else { p.fps },
            kind: "joined".into(),
            audio_tracks: p.audio_streams,
            folder: target.folder.clone(),
            draft: true,
            ..Default::default()
        }
    };

    if ks.len() == 1 {
        let k = ks[0];
        let src = &sources[k];
        let at = present.iter().position(|x| std::ptr::eq(*x, src)).unwrap_or(0);
        let rows: RowMap = if !opts.track_map.is_empty() {
            let map = Map { sources, exported: vec![ClipInJoin::new(k, 0.0, None)] };
            role_rows(opts, &map, &[(k, (0.0, f64::INFINITY))], &|_, s| Some(s))
        } else if opts.track_titles.is_empty() {
            (0..project.titles.len()).map(|t| project.feeds.get(at).and_then(|f| f.get(t)).copied().flatten().map(|x| vec![(x as u32, Vec::new())]).unwrap_or_default()).collect()
        } else {
            let shown = shown_tracks(&ffmpeg, Path::new(&src.path));
            opts.track_titles.iter().map(|t| shown.iter().find(|(_, n)| n == t).map(|(i, _)| vec![(*i as u32, Vec::new())]).unwrap_or_default()).collect()
        };
        let map = Map { sources, exported: vec![ClipInJoin::new(k, 0.0, None)] };
        let mapped = map_opts(opts, segs, &map, &rows);
        let meta = meta_for(Path::new(&src.path), src.fps);
        util::log(&format!("export project {}: one clip, \"{}\", exported from its own file", target.id, src.title));
        let mut mapped = mapped;
        fit_to_project(&ffmpeg, &mut mapped, sources, Path::new(&src.path));
        return editor::export(s, &meta, &mapped, &mut |p| progress("export", p));
    }

    let chosen: Vec<&Source> = ks.iter().map(|&k| &sources[k]).collect();
    let again: Option<Vec<join::Src>> = chosen.iter().map(|c| present.iter().position(|x| std::ptr::eq(*x, *c)).and_then(|i| present_srcs.get(i).cloned())).collect();
    let srcs = match again {
        Some(srcs) => srcs,
        None => track_titles(&ffmpeg, &chosen, cancel)?.0,
    };
    let fps: Vec<u32> = chosen.iter().map(|x| x.fps).collect();
    let tmp = util::tmp_dir();
    let _ = std::fs::create_dir_all(&tmp);
    let file = tmp.join(format!("{TMP_PREFIX}{}-{}.mp4", util::sanitize_filename(&target.id), util::new_id()));
    let _guard = TmpFile(file.clone());
    JOINS_MADE.fetch_add(1, Ordering::SeqCst);
    let started = std::time::Instant::now();
    let frame = project_size(&ffmpeg, sources).map(|(w, h)| (w.round() as u32, h.round() as u32));
    let done = join::join_windows(&ffmpeg, &srcs, &fps, &needed_parts(sources, &ks, &segs), export_encodes_the_join(opts, &segs), frame, &file, &target.title, &s.encoder, cancel, &mut |p| progress("join", p))
        .map_err(|e| if e == join::CANCELLED || cancel.load(Ordering::SeqCst) { editor::CANCELLED.to_string() } else if e == crate::ffrun::DISK_FULL { e } else { format!("Could not put the project's clips together for the export: {e}") })?;
    util::log(&format!("export project {}: {} clips joined in {} ms ({}), starts {:?}", target.id, chosen.len(), started.elapsed().as_millis(), done.mode.name(), done.starts));
    let file_titles = done.plan.tracks.titles.clone();
    let exported: Vec<ClipInJoin> = ks.iter().zip(&done.starts).zip(&done.kept).map(|((&k, &starts_at), &kept)| ClipInJoin::new(k, starts_at, kept)).collect();
    let rows: RowMap = if !opts.track_map.is_empty() {
        let feeds = &done.plan.tracks.feeds;
        let map = Map { sources, exported: exported.clone() };
        let used: Vec<(usize, (f64, f64))> = ks.iter().enumerate().map(|(j, &k)| (k, (done.starts[j], done.starts.get(j + 1).copied().unwrap_or(f64::INFINITY)))).collect();
        let n_file = file_titles.len();
        role_rows(opts, &map, &used, &|i, s| {
            let j = ks.iter().position(|&k| k == i)?;
            (0..n_file).find(|jt| feeds.get(j).and_then(|f| f.get(*jt)).copied().flatten() == Some(s as usize)).map(|jt| jt as u32)
        })
    } else if opts.track_titles.is_empty() {
        project.titles.iter().map(|t| file_titles.iter().position(|x| x == t).map(|x| vec![(x as u32, Vec::new())]).unwrap_or_default()).collect()
    } else {
        let feeds = &done.plan.tracks.feeds;
        let spans: Vec<(f64, f64)> = (0..chosen.len()).map(|j| (done.starts[j], done.starts.get(j + 1).copied().unwrap_or(f64::INFINITY))).collect();
        let shown: Vec<Vec<(usize, String)>> = chosen.iter().map(|x| shown_tracks(&ffmpeg, Path::new(&x.path))).collect();
        opts.track_titles
            .iter()
            .map(|t| {
                let mut groups: Vec<(u32, Vec<usize>)> = Vec::new();
                for (j, sh) in shown.iter().enumerate() {
                    let Some(&(stream, _)) = sh.iter().find(|(_, n)| n == t) else { continue };
                    let names = join::track_names(&srcs[j].a);
                    let on = |jt: &usize| feeds.get(j).and_then(|f| f.get(*jt)).copied().flatten() == Some(stream);
                    let jt = (0..file_titles.len()).filter(on).find(|jt| names.get(stream) == file_titles.get(*jt)).or_else(|| (0..file_titles.len()).find(on));
                    if let Some(jt) = jt {
                        match groups.iter_mut().find(|g| g.0 == jt as u32) {
                            Some(g) => g.1.push(j),
                            None => groups.push((jt as u32, vec![j])),
                        }
                    }
                }
                groups.into_iter().map(|(jt, js)| (jt, (0..chosen.len()).filter(|j| !js.contains(j)).map(|j| spans[j]).collect())).collect()
            })
            .collect()
    };
    let map = Map { sources, exported };
    let mapped = map_opts(opts, segs, &map, &rows);
    let fps_out = fps.iter().copied().max().unwrap_or(0);
    let meta = meta_for(&file, fps_out);
    let mut mapped = mapped;
    fit_to_project(&ffmpeg, &mut mapped, sources, &file);
    editor::export(s, &meta, &mapped, &mut |p| progress("export", p))
}

fn fit_to_project(ffmpeg: &Path, opts: &mut ExportOpts, sources: &[Source], file: &Path) {
    if opts.canvas.is_some() {
        return;
    }
    let size = |p: &Path| library::probe(ffmpeg, p, false).map(|q| (q.width as f64, q.height as f64)).filter(|(w, h)| *w > 0.0 && *h > 0.0);
    if let (Some(project), Some(file)) = (project_size(ffmpeg, sources), size(file)) {
        fit_inside(opts, project, file);
    }
}

fn fit_inside(opts: &mut ExportOpts, (pw, ph): (f64, f64), (fw, fh): (f64, f64)) {
    let turn = |(w, h): (f64, f64)| match &opts.rotation {
        Some(r) if !r.is_none() => {
            let (a, b) = r.size((w as u32, h as u32));
            (a as f64, b as f64)
        }
        _ => (w, h),
    };
    let ((pw, ph), (fw, fh)) = (turn((pw, ph)), turn((fw, fh)));
    if (pw - fw).abs() < 0.5 && (ph - fh).abs() < 0.5 {
        return;
    }
    let (pa, fa) = (pw / ph, fw / fh);
    let (w, h) = if fa > pa { (1.0, pa / fa) } else { (fa / pa, 1.0) };
    let piece = editor::CanvasPiece { sx: 0.0, sy: 0.0, sw: 1.0, sh: 1.0, x: (1.0 - w) / 2.0, y: (1.0 - h) / 2.0, w, h, r: 0.0 };
    let canvas = editor::Canvas { width: pw, height: ph, background: "black".into(), pieces: vec![piece] };
    for look in opts.overlays.iter_mut().filter_map(|o| o.media.as_mut()?.look.as_mut()).filter(|look| look.canvas.is_none()) {
        look.canvas = Some(canvas.clone());
    }
    opts.canvas = Some(canvas);
    util::log(&format!("export project: the file is {fw}x{fh}, the project {pw}x{ph}: fitted inside"));
}

fn project_size(ffmpeg: &Path, sources: &[Source]) -> Option<(f64, f64)> {
    let first = sources.iter().find(|x| !x.missing && Path::new(&x.path).is_file())?;
    library::probe(ffmpeg, Path::new(&first.path), false).map(|q| (q.width as f64, q.height as f64)).filter(|(w, h)| *w > 0.0 && *h > 0.0)
}

fn shown_tracks(ffmpeg: &Path, file: &Path) -> Vec<(usize, String)> {
    let titles = crate::clip::audio_titles(ffmpeg, file);
    let all: Vec<(usize, String)> = titles.iter().enumerate().map(|(i, t)| (i, if t.is_empty() { format!("Track {}", i + 1) } else { t.clone() })).collect();
    if all.len() > 1 && titles.iter().any(|t| t == "Mix") {
        all.into_iter().filter(|(_, t)| t != "Mix").collect()
    } else if all.len() == 3 {
        all.into_iter().filter(|(i, _)| *i != 0).collect()
    } else {
        all
    }
}

fn left_over(name: &str, dir: bool) -> bool {
    let starts = |list: &[&str]| list.iter().any(|p| name.starts_with(p));
    if dir {
        return starts(&["blur-", "deps-", "update-", "plugin-"]);
    }
    starts(&[TMP_PREFIX, "match-", "rule-", "compress-", "gif-", "join-", "graph-", "remux-", "share-", "shot-"]) || name.strip_prefix('.').is_some_and(|n| n.starts_with(TMP_PREFIX)) || name.ends_with(".pcm")
}

pub fn sweep_tmp() -> usize {
    let started = std::time::SystemTime::now() - std::time::Duration::from_secs_f64(util::now_secs());
    let mut n = 0;
    let Ok(rd) = std::fs::read_dir(util::tmp_dir()) else { return 0 };
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let old = e.metadata().and_then(|m| m.modified()).is_ok_and(|t| t < started);
        if !old {
            continue;
        }
        let dir = e.path().is_dir();
        if !left_over(&name, dir) {
            continue;
        }
        let gone = if dir { std::fs::remove_dir_all(e.path()).is_ok() } else { std::fs::remove_file(e.path()).is_ok() };
        if gone {
            n += 1;
        }
    }
    if n > 0 {
        util::log(&format!("startup: {n} temporary files of an earlier run removed"));
    }
    n
}

pub fn leftovers() -> Vec<PathBuf> {
    std::fs::read_dir(util::tmp_dir())
        .map(|d| d.flatten().map(|e| e.path()).filter(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with(TMP_PREFIX) || n.starts_with(&format!(".{TMP_PREFIX}")))).collect())
        .unwrap_or_default()
}

pub fn check_all(report_path: &str) {
    let core = crate::core::Core::new();
    let mut lines = Vec::new();
    for p in crate::projects::list(&core) {
        let v = crate::projects::open(&core, &p.id);
        let (is_virtual, editor) = match &v {
            Ok(v) => (v.get("virtual").and_then(|x| x.as_bool()) == Some(true), v.get("sources").and_then(|s| s.as_array()).cloned().unwrap_or_default()),
            Err(_) => (false, Vec::new()),
        };
        if !is_virtual {
            lines.push(format!("INFO {}: not a project of references ({} clips; it is exported from its own working file)", p.id, p.clips.len()));
            continue;
        }
        let editor_missing = editor.iter().filter(|s| s.get("missing").and_then(|x| x.as_bool()) == Some(true)).count();
        let editor_len: f64 = editor.iter().map(|s| s.get("duration").and_then(|x| x.as_f64()).unwrap_or(0.0)).sum();
        match sources_of(&core, &p.id) {
            Ok((_, ex)) => {
                let ex_missing = ex.iter().filter(|s| s.missing).count();
                let ex_len: f64 = ex.iter().map(|s| s.duration).sum();
                let same = ex.len() == editor.len() && (ex_len - editor_len).abs() < 0.001 && ex.iter().zip(&editor).all(|(e, s)| s.get("start").and_then(|x| x.as_f64()).is_some_and(|a| (a - e.start).abs() < 0.001));
                let ok = same && ex_missing == 0 && editor_missing == 0;
                lines.push(format!(
                    "{} {}: {} clips in the list; the editor opens {} sources ({:.1} s, {} missing); the export reads {} sources ({:.1} s, {} missing)",
                    if ok { "OK" } else if same { "MISSING" } else { "DIFFERENT" },
                    p.id,
                    p.clips.len(),
                    editor.len(),
                    editor_len,
                    editor_missing,
                    ex.len(),
                    ex_len,
                    ex_missing
                ));
            }
            Err(e) => lines.push(format!("ERROR {}: {e}", p.id)),
        }
    }
    if lines.is_empty() {
        lines.push("INFO no projects".into());
    }
    let _ = std::fs::write(report_path, lines.join("\n") + "\n");
}

pub fn sources_of(core: &crate::core::Core, id: &str) -> Result<(Target, Vec<Source>), String> {
    crate::projects::ensure_blanks(core, id);
    let v = crate::projects::open(core, id)?;
    let list = v.get("sources").and_then(|s| s.as_array()).cloned().unwrap_or_default();
    if v.get("virtual").and_then(|x| x.as_bool()) != Some(true) || list.is_empty() {
        return Err("This project has no clips that can be exported this way".into());
    }
    let text = |s: &serde_json::Value, k: &str| s.get(k).and_then(|x| x.as_str()).unwrap_or_default().to_string();
    let num = |s: &serde_json::Value, k: &str| s.get(k).and_then(|x| x.as_f64()).unwrap_or(0.0);
    let out: Vec<Source> = list
        .iter()
        .map(|s| {
            let path = text(s, "path");
            let missing = s.get("missing").and_then(|x| x.as_bool()).unwrap_or(false) || path.is_empty() || !Path::new(&path).is_file();
            Source { clip: text(s, "clip"), title: text(s, "title"), path, duration: num(s, "duration").max(0.0), start: num(s, "start").max(0.0), fps: num(s, "fps").max(0.0) as u32, missing }
        })
        .collect();
    let folder = {
        let lib = core.lib.lock().unwrap();
        out.iter().find_map(|s| lib.get(&s.clip).map(|m| m.folder.clone())).unwrap_or_default()
    };
    let game = Some(text(&v, "game")).filter(|g| !g.trim().is_empty()).unwrap_or_else(|| crate::games::DESKTOP.to_string());
    let target = Target { id: id.to_string(), title: text(&v, "title"), game, folder };
    Ok((target, out))
}

const TEST_CLIP_SECS: f64 = 10.0;
const BEEP_AT: f64 = 0.5;
const BEEP_SECS: f64 = 0.06;
const HZ_HIGHER_EACH_SECOND: u32 = 100;
const HZ_HIGHER_EACH_TRACK: u32 = 3000;

#[derive(Clone, Copy)]
struct TestPiece {
    clip_index: usize,
    clip_from: f64,
    secs: f64,
    speed: f64,
    frozen: bool,
}

fn play(clip_index: usize, clip_from: f64, secs: f64) -> TestPiece {
    TestPiece { clip_index, clip_from, secs, speed: 1.0, frozen: false }
}

fn freeze(clip_index: usize, clip_at: f64, secs: f64) -> TestPiece {
    TestPiece { frozen: true, ..play(clip_index, clip_at, secs) }
}

impl TestPiece {
    fn at_speed(self, speed: f64) -> TestPiece {
        TestPiece { speed, ..self }
    }

    fn secs_in_montage(&self) -> f64 {
        self.secs / self.speed
    }
}

fn piece_at(pieces: &[TestPiece], montage_secs: f64) -> Option<(&TestPiece, f64)> {
    let mut secs_into_piece = montage_secs;
    pieces.iter().find_map(|p| {
        if secs_into_piece < p.secs_in_montage() {
            return Some((p, secs_into_piece));
        }
        secs_into_piece -= p.secs_in_montage();
        None
    })
}

#[derive(Clone, Copy)]
struct TestClipSpec<'a> {
    file: &'a str,
    size: &'a str,
    fps: u32,
    tone_hz: u32,
    track_secs: &'a [f64],
    more_filters: &'a str,
    codec: &'a [&'a str],
}

struct TestFrame {
    at: f64,
    brightness: i32,
}

struct TestClip {
    src: Source,
    format: String,
    tone_hz: u32,
    secs_cut_off_the_start: f64,
    track_secs: Vec<f64>,
    stands_still: bool,
    frames: Vec<TestFrame>,
}

impl TestClip {
    fn frame_shown_at(&self, secs: f64) -> usize {
        self.frames.partition_point(|f| f.at <= secs).saturating_sub(1)
    }

    fn beeps_whole_in(&self, piece: &TestPiece, second: u32, track: usize) -> bool {
        let (begins, ends) = (second as f64 + BEEP_AT, second as f64 + BEEP_AT + BEEP_SECS);
        begins >= piece.clip_from && ends <= piece.clip_from + piece.secs && ends <= self.track_secs[track]
    }

    fn beep_hz(&self, second: u32, track: usize) -> f64 {
        (self.tone_hz + HZ_HIGHER_EACH_TRACK * track as u32) as f64 + HZ_HIGHER_EACH_SECOND as f64 * (second as f64 + self.secs_cut_off_the_start)
    }
}

fn expected_beeps(clips: &[&TestClip], pieces: &[TestPiece], track: usize) -> Vec<(f64, f64)> {
    let mut beeps = Vec::new();
    let mut piece_start = 0.0;
    for p in pieces {
        let clip = clips[p.clip_index];
        for second in (0..TEST_CLIP_SECS as u32).filter(|&second| !p.frozen && clip.beeps_whole_in(p, second, track)) {
            beeps.push((piece_start + second as f64 + BEEP_AT - p.clip_from, clip.beep_hz(second, track)));
        }
        piece_start += p.secs_in_montage();
    }
    beeps
}

struct MontageTest<'a> {
    settings: &'a Settings,
    ffmpeg: PathBuf,
    ffprobe: PathBuf,
    dir: &'a Path,
}

impl MontageTest<'_> {
    fn frame_brightness(&self, file: &Path) -> Vec<i32> {
        util::hidden_cmd(&self.ffmpeg)
            .args(["-hide_banner", "-loglevel", "error", "-nostdin", "-i"])
            .arg(file)
            .args(["-map", "0:v:0", "-vf", "extractplanes=y,crop=16:16:32:32", "-fps_mode", "passthrough", "-f", "rawvideo", "-"])
            .output()
            .map(|o| o.stdout.chunks_exact(256).map(|f| (f.iter().map(|&b| b as i32).sum::<i32>() + 128) / 256).collect())
            .unwrap_or_default()
    }

    fn frame_times(&self, file: &Path) -> Vec<f64> {
        let out = util::hidden_cmd(&self.ffprobe).args(["-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time,flags", "-of", "csv=p=0"]).arg(file).output();
        let not_discarded = |line: &&str| !line.contains('D');
        let mut times: Vec<f64> = out.map(|o| String::from_utf8_lossy(&o.stdout).lines().filter(not_discarded).filter_map(|l| l.split(',').next()?.trim().parse().ok()).collect()).unwrap_or_default();
        times.sort_by(f64::total_cmp);
        times
    }

    fn write_file(&self, set_up: impl FnOnce(&mut std::process::Command)) -> Result<(), String> {
        let mut ffmpeg = util::hidden_cmd(&self.ffmpeg);
        ffmpeg.args(["-hide_banner", "-loglevel", "error", "-nostdin", "-y"]);
        set_up(&mut ffmpeg);
        let out = ffmpeg.output().map_err(|e| e.to_string())?;
        if out.status.success() { Ok(()) } else { Err(util::last_lines(&out.stderr, 2)) }
    }

    fn read_clip(&self, spec: &TestClipSpec, file: &str, secs_cut_off_the_start: f64) -> TestClip {
        let path = self.dir.join(file);
        let left = |secs: &f64| secs - secs_cut_off_the_start;
        TestClip {
            src: Source { clip: file.into(), title: file.into(), path: path.to_string_lossy().into_owned(), duration: left(&TEST_CLIP_SECS), fps: spec.fps, ..Default::default() },
            format: format!("{} {} {:?}", spec.size, spec.fps, spec.codec),
            tone_hz: spec.tone_hz,
            secs_cut_off_the_start,
            track_secs: spec.track_secs.iter().map(left).collect(),
            stands_still: false,
            frames: self.frame_times(&path).into_iter().zip(self.frame_brightness(&path)).map(|(at, brightness)| TestFrame { at, brightness }).collect(),
        }
    }

    fn make_clip(&self, spec: TestClipSpec) -> Result<TestClip, String> {
        let TestClipSpec { file, size, fps, tone_hz, track_secs, more_filters, codec } = spec;
        let left_half_counts_frames = "geq=lum='if(lt(X,W/2),mod(N*3,200)+20,100)':cb=128:cr=128";
        let beep_ends = BEEP_AT + BEEP_SECS;
        self.write_file(|c| {
            c.args(["-f", "lavfi", "-i"]).arg(format!("color=c=gray:s={size}:r={fps}:d={TEST_CLIP_SECS},{left_half_counts_frames}{more_filters}"));
            for (t, secs) in track_secs.iter().enumerate() {
                let tone_hz = if track_secs.len() == 3 { tone_hz + HZ_HIGHER_EACH_TRACK * t as u32 } else { tone_hz };
                c.args(["-f", "lavfi", "-i"]).arg(format!("aevalsrc='if(between(mod(t,1),{BEEP_AT},{beep_ends}),0.6*sin(2*PI*({tone_hz}+{HZ_HIGHER_EACH_SECOND}*floor(t))*t),0)':s=48000:c=stereo:d={secs}"));
            }
            c.args(["-map", "0:v"]);
            for t in 0..track_secs.len() {
                let title = match track_secs.len() {
                    1 | 3 => ["Mix", "Desktop", "Microphone"][t].to_string(),
                    _ => format!("Track {}", t + 1),
                };
                c.arg("-map").arg(format!("{}:a", t + 1)).arg(format!("-metadata:s:a:{t}")).arg(format!("title={title}"));
            }
            c.args(["-c:v", "libx264", "-preset", "veryfast", "-crf", "10", "-g", &(fps * 2).to_string(), "-pix_fmt", "yuv420p", "-fps_mode", "vfr"]).args(codec);
            c.args(["-c:a", "aac", "-b:a", "160k"]).arg(self.dir.join(file));
        })?;
        Ok(self.read_clip(&spec, file, 0.0))
    }

    fn make_clip_trimmed_without_encoding(&self, trimmed_file: &str, spec: TestClipSpec) -> Result<TestClip, String> {
        self.make_clip(spec)?;
        self.write_file(|c| {
            c.args(["-ss", "3", "-i"]).arg(self.dir.join(spec.file)).args(["-map", "0", "-metadata:s:a:0", "title=Mix", "-c", "copy"]).arg(self.dir.join(trimmed_file));
        })?;
        Ok(self.read_clip(&spec, trimmed_file, 3.0))
    }

    fn export_logged(&self, clips: &[&TestClip], pieces: &[TestPiece]) -> (Result<ClipMeta, String>, String) {
        let mut project_end = 0.0;
        let sources: Vec<Source> = clips
            .iter()
            .enumerate()
            .map(|(i, clip)| {
                let start = project_end;
                project_end += clip.src.duration;
                Source { clip: format!("m{i}"), start, ..clip.src.clone() }
            })
            .collect();
        let segments: Vec<serde_json::Value> = pieces
            .iter()
            .map(|p| {
                let start = sources[p.clip_index].start + p.clip_from;
                if p.frozen { serde_json::json!({ "gap": p.secs, "still": start }) } else { serde_json::json!({ "start": start, "end": start + p.secs, "speed": p.speed }) }
            })
            .collect();
        let opts: ExportOpts = serde_json::from_value(serde_json::json!({ "start": 0, "end": 0, "speed": 1, "ordered": true, "segments": segments, "tracks": [], "audio": [] })).unwrap_or_default();
        let read_log = || std::fs::read_to_string(util::data_dir().join("glint.log")).unwrap_or_default();
        let logged_before = read_log().len();
        let done = export(self.settings, &Target { id: "montage".into(), title: "Montage".into(), ..Default::default() }, &sources, &opts, &mut |_, _| {});
        (done, read_log().get(logged_before..).unwrap_or_default().to_string())
    }

    fn check_montage(&self, name: &str, clips: &[&TestClip], pieces: &[TestPiece], heard_tracks: &[usize], check: &mut dyn FnMut(&str, bool, &str)) {
        let started = std::time::Instant::now();
        let (done, log) = self.export_logged(clips, pieces);
        let took = started.elapsed().as_secs_f64();
        let Ok(meta) = &done else { return check(&format!("montage, {name}: it exports"), false, &format!("{done:?}")) };
        let out = Path::new(&meta.path);
        let total: f64 = pieces.iter().map(TestPiece::secs_in_montage).sum();
        check(&format!("montage, {name}: it is {total:.2} s long"), (meta.duration - total).abs() < 0.06, &format!("{:.3} s, exported in {took:.1} s", meta.duration));
        self.check_frames(name, clips, pieces, out, check);
        for &track in heard_tracks {
            self.check_beeps(name, clips, pieces, out, track, check);
        }
        check_only_used_parts_encoded(name, clips, pieces, &log, check);
        let _ = std::fs::remove_file(out);
    }

    fn check_frames(&self, name: &str, clips: &[&TestClip], pieces: &[TestPiece], out: &Path, check: &mut dyn FnMut(&str, bool, &str)) {
        let (brightness, times) = (self.frame_brightness(out), self.frame_times(out));
        let mut wrong: Vec<String> = Vec::new();
        for (&got, &at) in brightness.iter().zip(&times) {
            let Some((p, secs_into_piece)) = piece_at(pieces, at - times[0] + 0.0005) else { continue };
            let clip = clips[p.clip_index];
            let clip_secs = if p.frozen { p.clip_from + 0.0005 } else { p.clip_from + secs_into_piece * p.speed };
            let expected = clip.frame_shown_at(clip_secs);
            let slack = usize::from(p.speed != 1.0 || p.frozen);
            let is_right = (expected.saturating_sub(slack)..=expected + slack).any(|n| clip.frames.get(n).is_some_and(|f| (f.brightness - got).abs() <= 1));
            if !is_right {
                wrong.push(format!("brightness {got} at {at:.3} s, not that of {} at {clip_secs:.3} s", clip.src.title));
            }
        }
        let fewest_frames = |p: &TestPiece| if p.frozen || clips[p.clip_index].stands_still { 1.0 } else { p.secs_in_montage() * 60.0 };
        let enough = brightness.len() as f64 >= pieces.iter().map(fewest_frames).sum::<f64>() * 0.95;
        check(
            &format!("montage, {name}: every frame is the right one of the right clip"),
            brightness.len() == times.len() && enough && wrong.is_empty(),
            &format!("{} of {} wrong: {:?}", wrong.len(), brightness.len(), wrong.iter().take(5).collect::<Vec<_>>()),
        );
    }

    fn check_beeps(&self, name: &str, clips: &[&TestClip], pieces: &[TestPiece], out: &Path, track: usize, check: &mut dyn FnMut(&str, bool, &str)) {
        let expected = expected_beeps(clips, pieces, track);
        let heard = join::beeps_f(&self.ffmpeg, &self.ffprobe, out, track);
        let off: Vec<_> = heard.iter().zip(&expected).filter(|((at, hz), (expected_at, expected_hz))| (at - expected_at).abs() > 0.03 || (hz - expected_hz).abs() > 60.0).take(4).collect();
        check(
            &format!("montage, {name}: every sound of track {} is at its place", track + 1),
            heard.len() == expected.len() && off.is_empty(),
            &format!("{} beeps, {} expected, off: {off:.2?}", heard.len(), expected.len()),
        );
    }
}

fn check_only_used_parts_encoded(name: &str, clips: &[&TestClip], pieces: &[TestPiece], log: &str, check: &mut dyn FnMut(&str, bool, &str)) {
    let matching = log.lines().find(|l| l.contains("join: matching")).unwrap_or_default();
    let encoded_secs = matching.split(" clips (").nth(1).and_then(|x| x.split(' ').next()).and_then(|x| x.parse::<f64>().ok()).unwrap_or(0.0);
    let needed_secs: f64 = pieces.iter().map(|p| if p.frozen { 0.0 } else { p.secs } + 2.0 * ROOM_AROUND_USE_SECS + 0.1).sum();
    let nothing_to_match = clips.iter().all(|c| c.format == clips[0].format);
    let first_try = !log.contains("encoding every clip instead") && !log.contains(" failed (");
    check(&format!("montage, {name}: only the used parts were encoded for the join, at the first try"), encoded_secs <= needed_secs && (encoded_secs == 0.0) == nothing_to_match && first_try, matching);
}

pub fn montage_checks(s: &Settings, dir: &Path, check: &mut dyn FnMut(&str, bool, &str)) {
    let Some(ffmpeg) = util::find_exe("", "ffmpeg") else { return check("montage: ffmpeg was found", false, "") };
    let Some(ffprobe) = library::ffprobe_for(&ffmpeg) else { return check("montage: ffprobe was found", false, "") };
    let _ = std::fs::create_dir_all(dir);
    let test = MontageTest { settings: s, ffmpeg, ffprobe, dir };

    let no_b_frames = ["-bf", "0", "-video_track_timescale", "90000"];
    let no_b_frames_15360 = ["-bf", "0", "-video_track_timescale", "15360"];
    let full_size = TestClipSpec { file: "", size: "640x360", fps: 60, tone_hz: 600, track_secs: &[TEST_CLIP_SECS], more_filters: "", codec: &no_b_frames };
    let half_size = TestClipSpec { size: "320x180", codec: &no_b_frames_15360, ..full_size };
    let fps_240 = TestClipSpec { size: "480x270", fps: 240, ..full_size };
    let made: Result<Vec<TestClip>, String> = std::thread::scope(|sc| {
        let jobs: Vec<Box<dyn Fn() -> Result<TestClip, String> + Send + '_>> = vec![
            Box::new(|| test.make_clip(TestClipSpec { file: "b-frames.mp4", tone_hz: 600, codec: &["-bf", "3", "-video_track_timescale", "15360"], ..full_size })),
            Box::new(|| test.make_clip(TestClipSpec { file: "half-size.mp4", tone_hz: 1200, ..half_size })),
            Box::new(|| test.make_clip(TestClipSpec { file: "no-b-frames.mp4", tone_hz: 2400, ..full_size })),
            Box::new(|| test.make_clip(TestClipSpec { file: "240-fps.mp4", tone_hz: 3600, codec: &["-bf", "2", "-video_track_timescale", "15360"], ..fps_240 })),
            Box::new(|| test.make_clip(TestClipSpec { file: "nine-tracks.mp4", tone_hz: 4800, track_secs: &[TEST_CLIP_SECS; 9], codec: &no_b_frames_15360, ..fps_240 })),
            Box::new(|| {
                let no_frames_from_3_to_5_5_and_from_8 = ",select='not(between(t,3.01,5.49))*lt(t,8.01)'";
                let clip = test.make_clip(TestClipSpec { file: "still-screen.mp4", tone_hz: 1200, more_filters: no_frames_from_3_to_5_5_and_from_8, ..half_size })?;
                Ok(TestClip { stands_still: true, ..clip })
            }),
            Box::new(|| {
                let untrimmed = TestClipSpec { file: "untrimmed-half-size.mp4", tone_hz: 3600, codec: &["-bf", "3", "-g", "600", "-video_track_timescale", "15360"], ..half_size };
                test.make_clip_trimmed_without_encoding("trimmed-half-size.mp4", untrimmed)
            }),
            Box::new(|| {
                let untrimmed = TestClipSpec { file: "untrimmed.mp4", tone_hz: 1200, codec: &["-bf", "3", "-g", "600", "-video_track_timescale", "90000"], ..full_size };
                test.make_clip_trimmed_without_encoding("trimmed.mp4", untrimmed)
            }),
            Box::new(|| test.make_clip(TestClipSpec { file: "three-tracks.mp4", tone_hz: 600, track_secs: &[TEST_CLIP_SECS; 3], codec: &no_b_frames_15360, ..full_size })),
            Box::new(|| test.make_clip(TestClipSpec { file: "short-track.mp4", tone_hz: 900, track_secs: &[TEST_CLIP_SECS, 3.0, TEST_CLIP_SECS], ..half_size })),
            Box::new(|| test.make_clip(TestClipSpec { file: "no-pixel-shape.mp4", tone_hz: 1200, more_filters: ",setsar=0", ..full_size })),
            Box::new(|| test.make_clip(TestClipSpec { file: "h265.mp4", tone_hz: 2400, codec: &["-c:v", "libx265", "-x265-params", "log-level=error:bframes=0:ctu=32", "-video_track_timescale", "90000"], ..full_size })),
            Box::new(|| test.make_clip(TestClipSpec { file: "h265-b-frames.mp4", tone_hz: 600, codec: &["-c:v", "libx265", "-x265-params", "log-level=error:bframes=3", "-video_track_timescale", "90000"], ..full_size })),
            Box::new(|| {
                let (few_frames_until_6, average_fps) = (",select='gt(t,5.99)+not(mod(n,20))'", 26);
                let codec = &["-c:v", "libx265", "-x265-params", "log-level=error:bframes=0", "-video_track_timescale", "90000"];
                let clip = test.make_clip(TestClipSpec { file: "h265-uneven.mp4", tone_hz: 3600, more_filters: few_frames_until_6, codec, ..half_size })?;
                Ok(TestClip { src: Source { fps: average_fps, ..clip.src }, ..clip })
            }),
            Box::new(|| test.make_clip(TestClipSpec { file: "open-gop.mp4", tone_hz: 3600, codec: &["-bf", "3", "-x264-params", "open-gop=1", "-video_track_timescale", "90000"], ..full_size })),
        ];
        let runs: Vec<_> = jobs.into_iter().map(|j| sc.spawn(j)).collect();
        runs.into_iter().map(|r| r.join().unwrap_or_else(|_| Err("a thread failed".into()))).collect()
    });
    let clips = match made {
        Ok(clips) => clips,
        Err(e) => return check("montage: the clips were made", false, &e),
    };
    let [b_frames, half_size, no_b_frames, fps_240, nine_tracks, still_screen, trimmed_half_size, trimmed, three_tracks, short_track, no_pixel_shape, h265, h265_b_frames, h265_uneven, open_gop] = clips.as_slice() else {
        return check("montage: the clips were made", false, &format!("{} clips", clips.len()));
    };

    let mut montage = |name: &str, clips: &[&TestClip], pieces: &[TestPiece], heard_tracks: &[usize]| test.check_montage(name, clips, pieces, heard_tracks, check);
    let frame = 1.0 / 60.0;
    montage("three clips", &[b_frames, half_size, no_b_frames], &[play(1, 2.25, 2.0), play(0, 7.75, 1.0), play(2, 5.25, 1.5), play(0, 3.25, 1.5)], &[0]);
    montage("240 fps with B-frames", &[b_frames, fps_240, half_size], &[play(1, 4.25, 1.0), play(0, 6.25, 1.0), play(1, 2.25, 0.5), play(2, 8.25, 1.0)], &[0]);
    montage(
        "speeds and freeze frames",
        &[b_frames, half_size, fps_240],
        &[play(1, 3.0, 2.0).at_speed(2.0), freeze(2, 6.5, 0.5), play(2, 4.0, 0.5).at_speed(0.5), freeze(1, 7.0, 0.5), play(0, 1.0, 1.0)],
        &[],
    );
    montage("a screen that stands still where the used part begins", &[b_frames, still_screen], &[play(1, 4.25, 2.0), play(0, 6.25, 1.0), play(1, 6.25, 0.5)], &[0]);
    montage("a screen that stands still for all of the used part, and at the end", &[b_frames, still_screen, b_frames], &[play(0, 1.25, 1.0), play(1, 9.25, 0.7), play(2, 6.25, 1.0)], &[0]);
    montage("a clip trimmed without encoding", &[b_frames, trimmed_half_size], &[play(1, 4.25, 1.0), play(0, 6.25, 1.0), play(1, 1.25, 1.0)], &[0]);
    montage("a trimmed clip that differs in nothing else", &[open_gop, trimmed], &[play(0, 6.25, 1.0), play(1, 4.25, 1.0), play(1, 1.25, 1.0)], &[0]);
    montage("a sound track that ends before the used part", &[three_tracks, short_track], &[play(0, 2.25, 1.0), play(1, 6.25, 1.0)], &[0, 1, 2]);
    montage("pixels said to be square, and nothing said", &[no_b_frames, no_pixel_shape], &[play(0, 2.25, 1.0), freeze(1, 3.0, 0.25), play(1, 6.25, 1.0), play(0, 7.25, 1.0)], &[0]);
    montage("H.265 clips with and without B-frames", &[h265, h265_b_frames], &[play(0, 2.25, 1.0), play(1, 4.25, 1.0)], &[0]);
    montage("an uneven H.265 clip where it moves", &[h265, h265_uneven], &[play(0, 2.25, 1.0), play(1, 7.25, 1.5)], &[0]);
    montage("a used part that begins one frame before a keyframe", &[no_b_frames, h265_b_frames], &[play(0, 2.25, 1.0), play(1, 4.0 - frame + ROOM_AROUND_USE_SECS, 1.0)], &[0]);
    montage("two clips end to end, nothing else changed", &[b_frames, half_size], &[play(0, 6.0, 4.0), play(1, 0.0, 4.0)], &[0]);
    montage("open groups of pictures after a clip without B-frames", &[no_b_frames, open_gop], &[play(0, 2.25, 1.0), play(1, 4.25, 1.0), play(1, 7.25, 1.0)], &[0]);
    montage(
        "cuts one frame before a keyframe and on a clip's last frame",
        &[half_size, b_frames, b_frames, b_frames],
        &[play(0, 1.25, 0.5), play(1, 4.0 - frame, 0.5), freeze(1, 10.0 - frame, 0.25), play(2, 6.0 - frame, 0.5), freeze(2, 10.0 - frame, 0.25), play(3, 1.0, 5.0)],
        &[],
    );
    let many: Vec<&TestClip> = [nine_tracks, b_frames, fps_240, half_size, no_b_frames].into_iter().cycle().take(52).collect();
    let pieces: Vec<TestPiece> = (0..52).map(|i| play(i, (i * 7 % 9) as f64 + 0.25, 0.5)).collect();
    montage("52 clips with 9 tracks", &many, &pieces, &[0]);
    let _ = std::fs::remove_dir_all(dir);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sources(lens: &[f64]) -> Vec<Source> {
        let mut at = 0.0;
        lens.iter()
            .enumerate()
            .map(|(i, &duration)| {
                let s = Source { clip: format!("c{i}"), duration, start: at, fps: 60, ..Default::default() };
                at += duration;
                s
            })
            .collect()
    }
    fn seg(start: f64, end: f64) -> Range {
        Range { start, end, ..Default::default() }
    }
    fn near(a: f64, b: f64) -> bool {
        (a - b).abs() < 1e-6
    }

    #[test]
    fn a_clip_of_another_shape_is_fitted_in_its_transitions_too() {
        let clip = editor::Overlay { media: Some(editor::MediaSrc { look: Some(Default::default()), ..Default::default() }), ..Default::default() };
        let mut opts = ExportOpts { overlays: vec![clip, Default::default()], ..Default::default() };
        fit_inside(&mut opts, (1920.0, 1080.0), (1080.0, 1920.0));
        let of = |o: &editor::Overlay| o.media.as_ref().and_then(|m| m.look.as_ref()).and_then(|l| l.canvas.clone());
        assert_eq!(opts.canvas.as_ref().map(|c| (c.width, c.height)), Some((1920.0, 1080.0)));
        assert_eq!(of(&opts.overlays[0]), opts.canvas);
        assert!(opts.overlays[1].media.is_none());
    }

    #[test]
    fn the_needed_part_holds_every_use_of_a_clip() {
        let s = sources(&[60.0, 60.0, 60.0]);
        let segs = [seg(70.0, 72.0), seg(10.0, 12.0), seg(80.0, 81.0), Range { gap: 1.0, still: Some(150.0), ..Default::default() }];
        assert_eq!(needed_parts(&s, &[0, 1, 2], &segs), [Some((9.5, 12.5)), Some((9.5, 21.5)), Some((29.5, 30.5))]);
    }

    #[test]
    fn a_join_that_may_become_the_export_itself_is_not_made_in_a_hurry() {
        let opts = ExportOpts::default();
        let run = [seg(5.0, 60.0), seg(60.0, 80.0)];
        assert!(!export_encodes_the_join(&opts, &run));
        assert!(export_encodes_the_join(&opts, &[seg(5.0, 50.0), seg(60.0, 80.0)]));
        let grade = editor::Color { contrast: 1.2, ..Default::default() };
        assert!(export_encodes_the_join(&ExportOpts { color: grade.clone(), ..Default::default() }, &run));
        assert!(export_encodes_the_join(&opts, &[seg(5.0, 60.0), Range { color: Some(grade), ..seg(60.0, 80.0) }]));
    }

    #[test]
    fn a_clip_ffmpeg_cannot_seek_in_exactly_is_not_cut() {
        let mut s = sources(&[60.0, 60.0]);
        s[1].path = "camera.MTS".into();
        assert_eq!(needed_parts(&s, &[0, 1], &[seg(10.0, 12.0), seg(70.0, 72.0)]), [Some((9.5, 12.5)), None]);
    }

    #[test]
    fn a_clip_used_almost_whole_is_not_cut() {
        let s = sources(&[10.0, 10.0]);
        assert_eq!(needed_parts(&s, &[0, 1], &[seg(0.2, 9.5), seg(10.0, 11.0)]), [None, Some((0.0, 1.5))]);
    }

    #[test]
    fn times_land_in_the_cut_file() {
        let s = sources(&[60.0, 60.0]);
        let map = Map { sources: &s, exported: vec![ClipInJoin::new(0, 0.02, Some((9.5, 12.5))), ClipInJoin::new(1, 3.1, None)] };
        assert!(near(map.at(0, 10.0).unwrap(), 0.52) && near(map.at(1, 61.0).unwrap(), 4.1));
        let whole = map.span(0.0, 120.0);
        assert_eq!(whole.len(), 2);
        assert!(near(whole[0].0, 0.02) && near(whole[0].1, 3.02) && near(whole[1].0, 3.1));
        assert!(map.span(20.0, 30.0).is_empty(), "a part that was cut away must not land in the next clip");
    }

    #[test]
    fn the_sweep_takes_only_what_a_job_left() {
        for folder in ["blur-1a", "deps-1a", "update-1a", "plugin-1a"] {
            assert!(left_over(folder, true) && !left_over(folder, false), "{folder}");
        }
        for file in ["projexport-1a.mp4", ".projexport-1a.txt", "graph-1a.txt", "share-1a.hdr", "share-dl-1a.mp4", "shot-1a-edit.png", "1a.pcm"] {
            assert!(left_over(file, false), "{file}");
        }
        for folder in ["shot-copy", "overlays", "stage", "edit-1a"] {
            assert!(!left_over(folder, true), "{folder}");
        }
        assert!(!left_over("My clip.mp4", false));
    }
}
