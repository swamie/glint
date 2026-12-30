//! Turns the fragmented MP4 that a recording is written as into an ordinary one, in its place. The pictures and the
//! sound stay where they are: a full index is written after them, and the old header becomes the start of one `mdat`.
//!
//! ffmpeg can do that too (`+hybrid_fragmented`), but 8.0 writes the new header before the index. A drive that is full
//! or a power cut in between leaves a file that nothing opens. Here the index is on the disk before the header changes,
//! and until then the file stays the recording it was.
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::Path;
use std::sync::Mutex;

/// Read at once for each piece of a recording: its index is smaller, and the one after it is far away.
const READ: usize = 64 << 10;
const CHAPTER_CLOCK: u32 = 1000;

type Kind = [u8; 4];

fn be32(b: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(b.get(at..at + 4)?.try_into().ok()?))
}

fn be64(b: &[u8], at: usize) -> Option<u64> {
    Some(u64::from_be_bytes(b.get(at..at + 8)?.try_into().ok()?))
}

/// A box's kind, the length of its head and its whole length.
fn head(b: &[u8]) -> Option<(Kind, u64, u64)> {
    let (len, kind) = (be32(b, 0)?, b.get(4..8)?.try_into().ok()?);
    match len {
        1 => be64(b, 8).filter(|n| *n >= 16).map(|n| (kind, 16, n)),
        n => (n >= 8).then_some((kind, 8, n as u64)),
    }
}

/// The boxes in `b`, each with what is in it.
fn boxes(b: &[u8]) -> Vec<(Kind, &[u8])> {
    let mut out = Vec::new();
    let mut at = 0;
    while let Some((kind, skip, len)) = head(&b[at..]) {
        let Some(body) = b.get(at + skip as usize..at + len as usize) else { break };
        out.push((kind, body));
        at += len as usize;
    }
    out
}

fn child<'a>(b: &'a [u8], kind: &Kind) -> Option<&'a [u8]> {
    boxes(b).into_iter().find(|(k, _)| k == kind).map(|(_, body)| body)
}

fn boxed(kind: &Kind, parts: &[&[u8]]) -> Vec<u8> {
    let len = 8 + parts.iter().map(|p| p.len()).sum::<usize>();
    let mut out = Vec::with_capacity(len);
    out.extend((len as u32).to_be_bytes());
    out.extend(kind);
    parts.iter().for_each(|p| out.extend(*p));
    out
}

/// A box that is a version, flags, a count and as many entries.
fn table<const N: usize>(kind: &Kind, version: u8, entries: impl ExactSizeIterator<Item = [u32; N]>) -> Vec<u8> {
    let mut body = vec![version, 0, 0, 0];
    body.extend((entries.len() as u32).to_be_bytes());
    entries.flatten().for_each(|v| body.extend(v.to_be_bytes()));
    boxed(kind, &[&body])
}

/// How many times in a row something has the same value.
#[derive(Default)]
struct Runs(Vec<(u32, u32)>);

impl Runs {
    fn push(&mut self, value: u32) {
        match self.0.last_mut() {
            Some((n, v)) if *v == value => *n += 1,
            _ => self.0.push((1, value)),
        }
    }
}

#[derive(Default)]
struct Index {
    sizes: Vec<u32>,
    /// From each sample to the next, and how much later it is shown.
    steps: Runs,
    later: Runs,
    keys: Vec<u32>,
    /// Where each run of samples begins, and how many it has.
    chunks: Vec<(u64, u32)>,
    first: Option<u64>,
    last: (u64, u32),
}

impl Index {
    fn push(&mut self, at: u64, long: u32, size: u32, later: u32, key: bool) {
        if self.first.is_none() {
            self.first = Some(at);
        } else {
            let at = at.max(self.last.0);
            self.steps.push((at - self.last.0) as u32);
        }
        self.last = (at.max(self.last.0), long);
        self.sizes.push(size);
        self.later.push(later);
        if key {
            self.keys.push(self.sizes.len() as u32);
        }
    }
    fn long(&self) -> u64 {
        self.last.0 + self.last.1 as u64 - self.first.unwrap_or(0)
    }
}

struct Track<'a> {
    id: u32,
    trak: &'a [u8],
    video: bool,
    name: String,
    clock: u32,
    /// What `trex` says of a sample that nothing else is said of: its length, size and flags.
    usual: [u32; 3],
    index: Index,
}

fn tracks(moov: &[u8]) -> Option<Vec<Track<'_>>> {
    let mvex = child(moov, b"mvex")?;
    let mut out = Vec::new();
    for (_, trak) in boxes(moov).into_iter().filter(|(k, _)| k == b"trak") {
        let (tkhd, mdia) = (child(trak, b"tkhd")?, child(trak, b"mdia")?);
        let (mdhd, hdlr) = (child(mdia, b"mdhd")?, child(mdia, b"hdlr")?);
        let id = be32(tkhd, if tkhd[0] == 1 { 20 } else { 12 })?;
        let trex = boxes(mvex).into_iter().find(|(k, b)| k == b"trex" && be32(b, 4) == Some(id))?.1;
        let name = hdlr.get(24..)?.split(|b| *b == 0).next().unwrap_or_default();
        out.push(Track {
            id,
            trak,
            video: hdlr.get(8..12)? == b"vide",
            name: String::from_utf8_lossy(name).into_owned(),
            clock: be32(mdhd, if mdhd[0] == 1 { 20 } else { 12 }).filter(|c| *c > 0)?,
            usual: [be32(trex, 12)?, be32(trex, 16)?, be32(trex, 20)?],
            index: Index::default(),
        });
    }
    Some(out)
}

/// Takes what the index of one piece (`moof`, which begins at `start`) says of its samples, as far as the file has them.
fn take_piece(moof: &[u8], start: u64, file_len: u64, tracks: &mut [Track]) -> Option<()> {
    for (_, traf) in boxes(moof).into_iter().filter(|(k, _)| k == b"traf") {
        let tfhd = child(traf, b"tfhd")?;
        let (flags, id) = (be32(tfhd, 0)?, be32(tfhd, 4)?);
        let track = tracks.iter_mut().find(|t| t.id == id)?;
        let mut at = 8;
        let mut field = |bit: u32, len: usize| {
            let there = flags & bit != 0;
            at += if there { len } else { 0 };
            there.then_some(at - len)
        };
        let base = match field(0x1, 8) {
            Some(at) => be64(tfhd, at)?,
            None if flags & 0x20000 != 0 => start,
            None => return None,
        };
        field(0x2, 4);
        let mut usual = track.usual;
        for (value, bit) in usual.iter_mut().zip([0x8, 0x10, 0x20]) {
            if let Some(at) = field(bit, 4) {
                *value = be32(tfhd, at)?;
            }
        }
        let tfdt = child(traf, b"tfdt")?;
        let mut time = if tfdt[0] == 1 { be64(tfdt, 4)? } else { be32(tfdt, 4)? as u64 };
        let mut from = base;
        for (_, trun) in boxes(traf).into_iter().filter(|(k, _)| k == b"trun") {
            let (flags, count) = (be32(trun, 0)?, be32(trun, 4)?);
            let mut at = 8;
            let mut next = |bit: u32| -> Option<Option<u32>> {
                if flags & bit == 0 {
                    return Some(None);
                }
                at += 4;
                be32(trun, at - 4).map(Some)
            };
            if let Some(off) = next(0x1)? {
                from = base.checked_add_signed(off as i32 as i64)?;
            }
            let first = next(0x4)?;
            let chunk = from;
            let mut whole = 0;
            for i in 0..count {
                let long = next(0x100)?.unwrap_or(usual[0]);
                let size = next(0x200)?.unwrap_or(usual[1]);
                let kind = next(0x400)?.or(first.filter(|_| i == 0)).unwrap_or(usual[2]);
                let later = next(0x800)?.unwrap_or(0);
                if from + size as u64 <= file_len && whole == i {
                    track.index.push(time, long, size, later, kind & 0x10000 == 0);
                    whole += 1;
                }
                from += size as u64;
                time += long as u64;
            }
            if whole > 0 {
                track.index.chunks.push((chunk, whole));
            }
        }
    }
    Some(())
}

/// `time` of a clock that counts `from` in a second, on one that counts `to`.
fn on_clock(time: u64, from: u32, to: u32) -> u64 {
    (time * to as u64 + from as u64 / 2) / from as u64
}

fn write_be(b: &mut [u8], at: usize, value: u64, wide: bool) -> Option<()> {
    if wide {
        b.get_mut(at..at + 8)?.copy_from_slice(&value.to_be_bytes());
    } else {
        b.get_mut(at..at + 4)?.copy_from_slice(&u32::try_from(value).ok()?.to_be_bytes());
    }
    Some(())
}

/// The box `mvhd` or `mdhd` with its length in it.
fn with_length(kind: &Kind, body: &[u8], long: u64) -> Option<Vec<u8>> {
    let mut b = body.to_vec();
    if b[0] == 0 && long > u32::MAX as u64 {
        let wide = |at: usize| [vec![0; 4], body[at..at + 4].to_vec()].concat();
        b = [&[1u8], &body[1..4], &wide(4), &wide(8), &body[12..16], &[0; 8], &body[20..]].concat();
    }
    let wide = b[0] == 1;
    write_be(&mut b, if wide { 24 } else { 16 }, long, wide)?;
    Some(boxed(kind, &[&b]))
}

fn sample_table(track: &Index, stsd: &[u8], video: bool) -> Vec<u8> {
    let mut steps = Runs(track.steps.0.clone());
    steps.push(track.last.1);
    let mut out = vec![boxed(b"stsd", &[stsd]), table(b"stts", 0, steps.0.iter().map(|(n, v)| [*n, *v]))];
    if video && track.keys.len() < track.sizes.len() {
        out.push(table(b"stss", 0, track.keys.iter().map(|k| [*k])));
    }
    if track.later.0.iter().any(|(_, v)| *v != 0) {
        out.push(table(b"ctts", track.later.0.iter().any(|(_, v)| *v > i32::MAX as u32) as u8, track.later.0.iter().map(|(n, v)| [*n, *v])));
    }
    let mut runs: Vec<[u32; 3]> = Vec::new();
    for (i, (_, n)) in track.chunks.iter().enumerate() {
        if runs.last().is_none_or(|r| r[1] != *n) {
            runs.push([i as u32 + 1, *n, 1]);
        }
    }
    out.push(table(b"stsc", 0, runs.into_iter()));
    let sizes: Vec<u8> = [0, 0, track.sizes.len() as u32].iter().chain(&track.sizes).flat_map(|v| v.to_be_bytes()).collect();
    out.push(boxed(b"stsz", &[&sizes]));
    out.push(if track.chunks.last().is_some_and(|c| c.0 > u32::MAX as u64) {
        table(b"co64", 0, track.chunks.iter().map(|(at, _)| [(at >> 32) as u32, *at as u32]))
    } else {
        table(b"stco", 0, track.chunks.iter().map(|(at, _)| [*at as u32]))
    });
    boxed(b"stbl", &[&out.concat()])
}

/// The track's box with all its samples in it, and where it ends on the movie's clock.
fn whole_track(track: &Track, movie_clock: u32, on: bool, chapters: Option<u32>) -> Option<(Vec<u8>, u64)> {
    let index = &track.index;
    let later = index.later.0.first().map_or(0, |(_, v)| (*v as i32).max(0) as u32);
    let begins = on_clock(index.first? + later as u64, track.clock, movie_clock);
    let long = on_clock(index.long(), track.clock, movie_clock).max(1);
    let mut edits = Vec::new();
    if begins > 0 {
        edits.push([u32::try_from(begins).ok()?, u32::MAX, 1 << 16]);
    }
    edits.push([u32::try_from(long).ok()?, later, 1 << 16]);
    let mut out = Vec::new();
    for (kind, body) in boxes(track.trak) {
        match &kind {
            b"tkhd" => {
                let (mut b, wide) = (body.to_vec(), body[0] == 1);
                write_be(&mut b, if wide { 28 } else { 20 }, begins + long, wide)?;
                b[3] |= on as u8;
                out.push(boxed(&kind, &[&b]));
                out.push(boxed(b"edts", &[&table(b"elst", 0, edits.iter().copied())]));
                out.extend(chapters.map(|id| boxed(b"tref", &[&boxed(b"chap", &[&id.to_be_bytes()])])));
            }
            b"mdia" => {
                let mut mdia = Vec::new();
                for (kind, body) in boxes(body) {
                    mdia.push(match &kind {
                        b"mdhd" => with_length(&kind, body, index.long())?,
                        b"minf" => {
                            let table = sample_table(index, child(child(body, b"stbl")?, b"stsd")?, track.video);
                            let parts: Vec<Vec<u8>> = boxes(body).iter().map(|(k, b)| if k == b"stbl" { table.clone() } else { boxed(k, &[b]) }).collect();
                            boxed(&kind, &[&parts.concat()])
                        }
                        _ => boxed(&kind, &[body]),
                    });
                }
                out.push(boxed(&kind, &[&mdia.concat()]));
            }
            b"edts" | b"tref" => {}
            _ => out.push(boxed(&kind, &[body])),
        }
    }
    Some((boxed(b"trak", &[&out.concat()]), begins + long))
}

/// The markers as chapters: when each begins, in milliseconds, and its name. The first chapter of an MP4 is shown from
/// 0 on, whatever it says itself, so there has to be one before the first marker.
pub fn chapters(markers: &[f64], needs_one_at_0: bool) -> Vec<(u32, String)> {
    let mut at: Vec<u32> = markers.iter().map(|t| (t.max(0.0) * 1000.0) as u32).collect();
    at.sort();
    let start = (needs_one_at_0 && at.first().is_some_and(|t| *t > 0)).then(|| (0, "Start".to_string()));
    start.into_iter().chain(at.iter().enumerate().map(|(i, t)| (*t, format!("Marker {}", i + 1)))).collect()
}

/// What the names of the chapters are in the file: text of a length, in UTF-8.
fn chapter_texts(chapters: &[(u32, String)]) -> Vec<Vec<u8>> {
    chapters.iter().map(|(_, name)| [&(name.len() as u16).to_be_bytes(), name.as_bytes(), b"\0\0\0\x0cencd\0\0\x01\0"].concat()).collect()
}

/// QuickTime's track of chapters. Some programs read this one, and others the list in `chpl`.
fn chapter_track(id: u32, chapters: &[(u32, String)], texts_at: u64, movie_clock: u32, movie_long: u64) -> Option<Vec<u8>> {
    let end = u32::try_from(movie_long * CHAPTER_CLOCK as u64 / movie_clock as u64).ok()?;
    let mut index = Index::default();
    for (i, text) in chapter_texts(chapters).iter().enumerate() {
        let next = chapters.get(i + 1).map_or(end, |c| c.0);
        index.push(chapters[i].0 as u64, next.saturating_sub(chapters[i].0).max(1), text.len() as u32, 0, true);
    }
    index.chunks.push((texts_at, chapters.len() as u32));
    let one = 0x1_0000u32.to_be_bytes();
    let matrix = [&one[..], &[0; 12], &one, &[0; 12], &0x4000_0000u32.to_be_bytes()].concat();
    let tkhd = boxed(b"tkhd", &[&[0; 12], &id.to_be_bytes(), &[0; 4], &(movie_long as u32).to_be_bytes(), &[0; 16], &matrix, &[0; 8]]);
    let mdhd = boxed(b"mdhd", &[&[0; 12], &CHAPTER_CLOCK.to_be_bytes(), &(index.long() as u32).to_be_bytes(), &0x55c4_0000u32.to_be_bytes()]);
    let hdlr = boxed(b"hdlr", &[&[0; 8], b"text", &[0; 12], b"Chapters\0"]);
    let gmin = boxed(b"gmin", &[&[0, 0, 0, 0, 0, 0x40, 0x80, 0, 0x80, 0, 0x80, 0, 0, 0, 0, 0]]);
    let gmhd = boxed(b"gmhd", &[&gmin, &boxed(b"text", &[&matrix])]);
    let dinf = boxed(b"dinf", &[&boxed(b"dref", &[&[0; 4], &1u32.to_be_bytes(), &boxed(b"url ", &[&[0, 0, 0, 1]])])]);
    // How the text would look: QuickTime's plain sample description, with nothing chosen.
    let text = boxed(b"text", &[&[0; 6], &1u16.to_be_bytes(), &1u32.to_be_bytes(), &[0; 39]]);
    let stbl = sample_table(&index, &[&[0; 4][..], &1u32.to_be_bytes(), &text].concat(), false);
    let mdia = boxed(b"mdia", &[&mdhd, &hdlr, &boxed(b"minf", &[&gmhd, &dinf, &stbl])]);
    Some(boxed(b"trak", &[&tkhd, &mdia]))
}

fn chapter_list(chapters: &[(u32, String)]) -> Vec<u8> {
    let some = &chapters[..chapters.len().min(255)];
    let mut body = vec![1, 0, 0, 0, 0, 0, 0, 0, some.len() as u8];
    for (at, name) in some {
        body.extend((*at as u64 * 10_000).to_be_bytes());
        body.push(name.len() as u8);
        body.extend(name.as_bytes());
    }
    boxed(b"chpl", &[&body])
}

fn whole_index(moov: &[u8], tracks: &[Track], left_out: &[String], chapters: &[(u32, String)], texts_at: u64) -> Option<Vec<u8>> {
    let mvhd = child(moov, b"mvhd")?;
    let clock = be32(mvhd, if mvhd[0] == 1 { 20 } else { 12 }).filter(|c| *c > 0)?;
    let kept: Vec<&Track> = tracks.iter().filter(|t| t.index.first.is_some() && (t.video || !left_out.contains(&t.name))).collect();
    let spare = tracks.iter().map(|t| t.id).max()? + 1;
    // Players start with the sound track that is on.
    let first_sound = kept.iter().find(|t| !t.video).map(|t| t.id);
    let (mut traks, mut long) = (Vec::new(), 0);
    for t in &kept {
        let (trak, end) = whole_track(t, clock, t.video || Some(t.id) == first_sound, (!chapters.is_empty()).then_some(spare))?;
        traks.push(trak);
        long = long.max(end);
    }
    if !chapters.is_empty() {
        traks.push(chapter_track(spare, chapters, texts_at, clock, long)?);
    }
    let mut mvhd = with_length(b"mvhd", mvhd, long)?;
    let next_id = mvhd.len() - 4;
    write_be(&mut mvhd, next_id, spare as u64 + 1, false)?;
    let listed = if chapters.is_empty() { Vec::new() } else { chapter_list(chapters) };
    let udta = [child(moov, b"udta").unwrap_or_default(), &listed].concat();
    let others: Vec<Vec<u8>> = boxes(moov).iter().filter(|(k, _)| ![b"mvhd", b"trak", b"mvex", b"udta"].contains(&k)).map(|(k, b)| boxed(k, &[b])).collect();
    Some(boxed(b"moov", &[&mvhd, &traks.concat(), &others.concat(), &boxed(b"udta", &[&udta])]))
}

/// As much of the file from `at` on as there is, up to `len`.
fn read_at(f: &mut File, at: u64, len: usize) -> io::Result<Vec<u8>> {
    let mut out = Vec::new();
    f.seek(SeekFrom::Start(at))?;
    Read::by_ref(f).take(len as u64).read_to_end(&mut out)?;
    Ok(out)
}

/// A box that is read into memory, from its beginning.
fn read_box(f: &mut File, at: u64, len: u64, file_len: u64) -> io::Result<Option<Vec<u8>>> {
    if at + len > file_len || len > 256 << 20 {
        return Ok(None);
    }
    read_at(f, at, len as usize).map(Some)
}

/// Makes a fragmented MP4 an ordinary one, with the markers as chapters and without the tracks named in `left_out`, and
/// gives the names of those it had. Their silence stays in the file as unused bytes. None when it is no fragmented MP4.
/// With an error, or cut off anywhere, the file is the recording it was and can be given again.
pub fn finish(file: &Path, markers: &[f64], left_out: &[String], stop: &dyn Fn() -> bool) -> io::Result<Option<Vec<String>>> {
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
    let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    let mut f = File::options().read(true).write(true).open(file)?;
    match finish_in(&mut f, markers, left_out, stop, &mut |_| Ok(())) {
        Err(e) if e.kind() == io::ErrorKind::InvalidData => {
            crate::util::log(&format!("recording: {} stays as it was written: {e}", file.display()));
            Ok(None)
        }
        done => done,
    }
}

/// `step` is asked before each change of the file, and tests cut it off there.
fn finish_in(f: &mut File, markers: &[f64], left_out: &[String], stop: &dyn Fn() -> bool, step: &mut dyn FnMut(&str) -> io::Result<()>) -> io::Result<Option<Vec<String>>> {
    let odd = |what: &str| io::Error::new(io::ErrorKind::InvalidData, format!("{what} is not as Glint knows it"));
    let len = f.metadata()?.len();
    let start = read_at(f, 0, READ)?;
    let Some((_, _, header_at)) = head(&start).filter(|h| &h.0 == b"ftyp" && h.2 < 256) else { return Ok(None) };
    let Some((_, _, moov_len)) = start.get(header_at as usize..).and_then(head).filter(|h| &h.0 == b"moov") else { return Ok(None) };
    let Some(moov) = read_box(f, header_at, moov_len, len)? else { return Ok(None) };
    let moov = &moov[8..];
    if child(moov, b"mvex").is_none() {
        return Ok(None);
    }
    let mut tracks = tracks(moov).ok_or_else(|| odd("its header"))?;
    let mut at = header_at + moov_len;
    let mut end = at;
    loop {
        if stop() {
            return Err(io::Error::other(crate::ffrun::CANCELLED));
        }
        let mut piece = read_at(f, at, READ)?;
        let Some((_, skip, moof_len)) = head(&piece).filter(|h| &h.0 == b"moof") else { break };
        if moof_len > piece.len() as u64 {
            match read_box(f, at, moof_len, len)? {
                Some(all) => piece = all,
                None => break,
            }
        }
        let data_at = at + moof_len;
        let data = piece.get(moof_len as usize..moof_len as usize + 16).map(<[u8]>::to_vec).map_or_else(|| read_at(f, data_at, 16), Ok)?;
        let Some((_, _, data_len)) = head(&data).filter(|h| &h.0 == b"mdat") else { break };
        take_piece(&piece[skip as usize..moof_len as usize], at, len, &mut tracks).ok_or_else(|| odd("a piece of it"))?;
        at = data_at + data_len;
        end = at.min(len);
        if at >= len {
            break;
        }
    }
    if !tracks.iter().any(|t| t.video && t.index.first.is_some()) {
        return Err(odd("it has no picture"));
    }
    let chapters = chapters(markers, true);
    let texts = if chapters.is_empty() { Vec::new() } else { boxed(b"mdat", &[&chapter_texts(&chapters).concat()]) };
    let index = whole_index(moov, &tracks, left_out, &chapters, end + 8).ok_or_else(|| odd("its header"))?;
    let index_at = end + texts.len() as u64;

    let mut top = start[..header_at as usize].to_vec();
    for brand in top[8..].chunks_exact_mut(4) {
        match &*brand {
            b"iso5" => brand.copy_from_slice(b"isom"),
            b"iso6" => brand.copy_from_slice(b"iso2"),
            _ => {}
        }
    }
    let data = end - header_at;
    match u32::try_from(data) {
        Ok(n) => top.extend([&n.to_be_bytes()[..], b"mdat"].concat()),
        Err(_) => top.extend([&1u32.to_be_bytes()[..], b"mdat", &data.to_be_bytes()].concat()),
    }

    let wrote = (|| {
        step("index")?;
        f.seek(SeekFrom::Start(end))?;
        f.write_all(&texts)?;
        // Not to be read by anybody before all of it is there.
        f.write_all(&index[..4])?;
        f.write_all(b"free")?;
        f.write_all(&index[8..])?;
        f.set_len(index_at + index.len() as u64)?;
        f.sync_all()?;
        step("name")?;
        f.seek(SeekFrom::Start(index_at + 4))?;
        f.write_all(b"moov")?;
        f.sync_all()
    })();
    if let Err(e) = wrote {
        let _ = f.set_len(end);
        return Err(e);
    }
    // In the drive's first sector, which is written whole or not at all.
    step("header")?;
    f.seek(SeekFrom::Start(0))?;
    f.write_all(&top)?;
    f.sync_all()?;
    Ok(Some(tracks.into_iter().map(|t| t.name).filter(|n| left_out.contains(n)).collect()))
}

/// The parts of the app's own test of recordings that are about the file.
pub fn test(ffmpeg: &Path, dir: &Path, check: &mut dyn FnMut(&str, bool, String)) {
    let Some(ffprobe) = crate::library::ffprobe_for(ffmpeg) else { return check("mp4: ffprobe is there", false, String::new()) };
    let _ = std::fs::create_dir_all(dir);
    let path = |name: &str| dir.join(name);
    let names = ["Mix", "Microphone", "Game"].map(String::from);
    let (cut, source, made, one) = (path("cut.mp4"), path("source.mkv"), path("made.mp4"), path("one.mp4"));
    let run = |args: &[&str], to: &Path| {
        let out = crate::util::hidden_cmd(ffmpeg).args(["-v", "error", "-nostdin", "-y"]).args(args).arg(to).output();
        out.map_or_else(|e| e.to_string(), |o| String::from_utf8_lossy(&o.stderr).into_owned())
    };
    let text = |p: &Path| p.to_string_lossy().into_owned();
    // Pictures at uneven times and shown out of order, and one sound that begins late.
    let mut said = run(&["-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=8", "-f", "lavfi", "-i", "sine=f=440:d=8", "-f", "lavfi", "-i", "sine=f=900:d=8", "-f", "lavfi", "-i", "sine=f=1300:d=7", "-map", "0", "-map", "1", "-map", "2", "-map", "3",
        "-vf", "select='not(between(n,60,100))'", "-fps_mode", "vfr", "-filter:a:2", "asetpts=PTS+0.9/TB", "-c:v", "libx264", "-preset", "veryfast", "-bf", "2", "-g", "30", "-c:a", "aac", "-ac", "2"], &source);
    let whole = text(&source);
    let mut args: Vec<&str> = vec!["-i", &whole, "-map", "0", "-c", "copy", "-metadata", "title=A recording"];
    let named = crate::clip::name_args(&names);
    args.extend(named.iter().map(String::as_str));
    args.extend(["-movflags", "+frag_keyframe+empty_moov+default_base_moof"]);
    said += &run(&args, &made);
    let asked = |file: &Path, args: &[&str]| -> (Vec<String>, String) {
        let out = crate::util::hidden_cmd(&ffprobe).args(["-v", "warning", "-of", "csv=p=0"]).args(args).arg(file).output();
        out.map_or_else(|e| (Vec::new(), e.to_string()), |o| (String::from_utf8_lossy(&o.stdout).lines().map(|l| l.trim_end_matches(',').to_string()).collect(), String::from_utf8_lossy(&o.stderr).into_owned()))
    };
    // What each stream has: the times in ms, the sizes and the keyframes, in the order they are in the file.
    let packets = |file: &Path, streams: &[&str]| -> Vec<Vec<(i64, i64, String)>> {
        streams.iter().map(|x| asked(file, &["-select_streams", x, "-show_entries", "packet=pts_time,dts_time,size,flags"]).0.iter().filter_map(|l| {
            let f: Vec<&str> = l.split(',').collect();
            let ms = |i: usize| f.get(i)?.parse::<f64>().ok().map(|t| (t * 1000.0).round() as i64);
            Some((ms(0)?, ms(1)?, f[2..].join(" ")))
        }).collect()).collect()
    };
    let same = |a: &[Vec<(i64, i64, String)>], b: &[Vec<(i64, i64, String)>]| {
        a.len() == b.len() && a.iter().zip(b).all(|(a, b)| !a.is_empty() && a.len() == b.len() && a.iter().zip(b).all(|(x, y)| (x.0 - y.0).abs() < 2 && (x.1 - y.1).abs() < 2 && x.2 == y.2))
    };
    let all = ["v:0", "a:0", "a:1", "a:2"];
    let was = packets(&made, &all);
    let kinds = |file: &Path| -> Vec<String> {
        let b = std::fs::read(file).unwrap_or_default();
        boxes(&b).iter().map(|(k, _)| String::from_utf8_lossy(k).into_owned()).collect()
    };
    let finished = |from: &Path, markers: &[f64], out: &[String]| {
        let _ = std::fs::copy(from, &one);
        finish(&one, markers, out, &|| false).map_err(|e| e.to_string())
    };
    let hashes = |file: &Path, streams: &[&str]| -> Vec<String> {
        streams.iter().map(|x| {
            let out = crate::util::hidden_cmd(ffmpeg).args(["-v", "error", "-nostdin", "-i"]).arg(file).args(["-map", &format!("0:{x}"), "-f", "framemd5", "-"]).output();
            out.map_or(String::new(), |o| String::from_utf8_lossy(&o.stdout).lines().filter(|l| !l.starts_with('#')).filter_map(|l| l.rsplit(',').next()).collect::<String>() + &String::from_utf8_lossy(&o.stderr))
        }).collect()
    };

    let done = finished(&made, &[], &[]);
    let now = packets(&one, &all);
    check("mp4: a recording becomes an ordinary MP4", said.is_empty() && done == Ok(Some(Vec::new())) && kinds(&one) == ["ftyp", "mdat", "moov"], format!("{done:?}, {:?} {said}", kinds(&one)));
    check("mp4: every picture and sound is where it was", same(&was, &now), format!("{:?}", was.iter().zip(&now).map(|(a, b)| (a.len(), b.len(), a.first() == b.first(), a.iter().zip(b).filter(|(x, y)| x != y).count())).collect::<Vec<_>>()));
    check("mp4: it decodes to the same picture and sound", !was.is_empty() && hashes(&made, &all) == hashes(&one, &all), String::new());
    // ffmpeg 8.1 complains about each track with a name of more than eight letters, also in the files it makes itself.
    let ordinary = path("ordinary.mp4");
    let _ = run(&args[..args.len() - 2], &ordinary);
    let about = |warned: &str| warned.lines().map(|l| l.rsplit_once("] ").map_or(l, |(_, what)| what).trim().to_string()).collect::<Vec<_>>();
    let usual = about(&asked(&ordinary, &["-show_entries", "format=duration"]).1);
    let quiet = |warned: &str| about(warned).iter().all(|l| usual.contains(l));
    let titles = |file: &Path| asked(file, &["-select_streams", "a", "-show_entries", "stream_tags=handler_name"]).0;
    let (tags, warned) = asked(&one, &["-show_entries", "format=duration:format_tags=title"]);
    check("mp4: it keeps its names, and its length is in its header", titles(&one) == names && tags.iter().any(|t| t.starts_with("8.0") && t.ends_with("A recording")), format!("{:?} {tags:?}", titles(&one)));
    check("mp4: ffprobe says nothing about it that it does not say about ffmpeg's own", quiet(&warned), warned);
    let again = finish(&one, &[], &[], &|| false).map_err(|e| e.to_string());
    check("mp4: one that is finished already stays as it is", again == Ok(None) && same(&was, &packets(&one, &all)), format!("{again:?}"));

    let done = finished(&made, &[5.0, 3.0], &names[2..]);
    let (chapters, warned) = asked(&one, &["-show_entries", "chapter=start_time:chapter_tags=title"]);
    check("mp4: the markers are chapters at their own times", chapters == ["0.000000,Start", "3.000000,Marker 1", "5.000000,Marker 2"] && quiet(&warned), format!("{chapters:?} {:?}, usual {usual:?}", about(&warned)));
    check("mp4: a track that is left out is gone, and the others are whole", done == Ok(Some(names[2..].to_vec())) && titles(&one) == names[..2] && same(&was[..3], &packets(&one, &all[..3])), format!("{done:?} {:?}", titles(&one)));
    let on = asked(&one, &["-select_streams", "a", "-show_entries", "stream_disposition=default"]).0;
    let _ = finished(&made, &[], &names[..1]);
    let first_out = asked(&one, &["-select_streams", "a", "-show_entries", "stream_disposition=default"]).0;
    check("mp4: the first sound track is the one players start with", on == ["1", "0"] && first_out == ["1", "0"], format!("{on:?} {first_out:?}"));

    // The power went while it was recorded: the last piece, or its index, is only half there.
    let bytes = std::fs::read(&made).unwrap_or_default();
    let mut starts = Vec::new();
    let mut at = 0;
    while let Some((kind, _, len)) = bytes.get(at..).and_then(head) {
        starts.push((kind, at));
        at += len as usize;
    }
    let last = |kind: &Kind| starts.iter().rfind(|(k, _)| k == kind).map_or(0, |s| s.1);
    for (what, len) in [("in its last piece", last(b"mdat") + 9000), ("in an index", last(b"moof") + 40), ("between two pieces", last(b"moof"))] {
        let _ = std::fs::write(&cut, &bytes[..len]);
        let readable = packets(&cut, &all);
        let done = finished(&cut, &[], &[]);
        let now = packets(&one, &all);
        // ffmpeg 8 opens nothing of one that ends in an index.
        let kept = now.iter().all(|b| b.len() > 170) && readable.iter().zip(&now).all(|(a, b)| a.is_empty() || b.len() + 1 >= a.len() && same(&[a[..b.len().min(a.len())].to_vec()], &[b[..b.len().min(a.len())].to_vec()]));
        check(&format!("mp4: a recording cut off {what} is finished with all that could be played"), done == Ok(Some(Vec::new())) && kept && kinds(&one).ends_with(&["moov".to_string()]), format!("{done:?} {:?}", readable.iter().zip(&now).map(|(a, b)| (a.len(), b.len())).collect::<Vec<_>>()));
    }
    // Finishing it is cut off, or the drive is full, before each of its steps.
    for at in ["index", "name", "header"] {
        let _ = std::fs::copy(&made, &one);
        let mut left = Vec::new();
        let mut f = File::options().read(true).write(true).open(&one).unwrap();
        let full = finish_in(&mut f, &[3.0], &names[2..], &|| false, &mut |step| {
            if step == at {
                left = std::fs::read(&one)?;
                return Err(io::Error::from(io::ErrorKind::StorageFull));
            }
            Ok(())
        });
        drop(f);
        let after_full = same(&was, &packets(&one, &all));
        let _ = std::fs::write(&one, &left);
        let after_cut = same(&was, &packets(&one, &all));
        let done = finish(&one, &[3.0], &names[2..], &|| false).is_ok_and(|d| d.is_some()) && same(&was[..3], &packets(&one, &all[..3])) && kinds(&one).iter().filter(|k| *k == "moov").count() == 1;
        check(&format!("mp4: cut off before the {at} is written it is the recording it was, and is finished later"), full.is_err() && after_full && after_cut && done, format!("full {after_full}, cut {after_cut}, later {done}"));
    }
    let _ = std::fs::copy(&made, &one);
    let stopped = finish(&one, &[], &[], &|| true);
    check("mp4: finishing it can be stopped", stopped.is_err() && std::fs::read(&one).is_ok_and(|b| b == bytes), String::new());
    let _ = std::fs::remove_dir_all(dir);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_first_chapter_begins_at_0_where_players_show_it_there_anyway() {
        let names = |markers: &[f64], needs| chapters(markers, needs).into_iter().map(|(t, n)| format!("{t} {n}")).collect::<Vec<_>>();
        assert_eq!(names(&[5.0, 3.0], true), ["0 Start", "3000 Marker 1", "5000 Marker 2"]);
        assert_eq!(names(&[5.0, 3.0], false), ["3000 Marker 1", "5000 Marker 2"]);
        assert_eq!(names(&[0.0], true), ["0 Marker 1"]);
        assert!(names(&[], true).is_empty());
    }

    #[test]
    fn a_length_that_32_bits_cannot_hold_gets_64() {
        let mdhd = [&[0u8; 12][..], &90_000u32.to_be_bytes(), &[0; 4], &[0x55, 0xc4, 0, 0]].concat();
        let long = 20 * 3600 * 90_000;
        let out = with_length(b"mdhd", &mdhd, long).unwrap();
        let body = child(&out, b"mdhd").unwrap();
        assert_eq!((body.len(), body[0], be32(body, 20), be64(body, 24)), (36, 1, Some(90_000), Some(long)));
        assert_eq!(body[32..], [0x55, 0xc4, 0, 0]);
        assert_eq!(with_length(b"mdhd", &mdhd, 5).unwrap().len(), 32);
    }

    #[test]
    fn a_sample_that_overlaps_the_next_does_not_move_the_ones_after_it() {
        let mut i = Index::default();
        [(0, 50), (30, 10), (25, 10), (60, 7)].iter().for_each(|(at, long)| i.push(*at, *long, 1, 0, true));
        assert_eq!((i.steps.0, i.last), (vec![(1, 30), (1, 0), (1, 30)], (60, 7)));
    }
}
