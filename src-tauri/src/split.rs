//! Separate tracks beside a recorded Desktop: the game, Discord and the added programs each on their own, and
//! everything else on Other. Desktop itself then goes only into the Mix, so no sound is in two tracks.
use crate::audio::Pcm;
use crate::procaudio::{GameAudio, RestTap, RingCfg};
use crate::settings::Settings;
use std::sync::{Arc, OnceLock};

fn global() -> &'static (GameAudio, Arc<RestTap>) {
    static G: OnceLock<(GameAudio, Arc<RestTap>)> = OnceLock::new();
    G.get_or_init(|| {
        let tap = Arc::new(RestTap::default());
        (GameAudio::new_rest(tap.clone()), tap)
    })
}

/// Turned on, possible here, and there is a Desktop to take apart.
pub fn on(s: &Settings) -> bool {
    let desktop = if crate::capmode::game_mode(s) { s.game_desktop_audio } else { s.desktop_audio };
    s.split_audio && desktop && possible()
}

pub fn possible() -> bool {
    cfg!(windows) && crate::procaudio::supported()
}

pub fn sync(s: &Settings, game: Option<u32>, cfg: Option<RingCfg>) {
    let (audio, tap) = global();
    match cfg.filter(|_| on(s)) {
        Some(cfg) => {
            tap.set(game, crate::appaudio::wanted(s).into_iter().map(|w| w.exes).collect());
            audio.sync(Some(0), cfg);
        }
        None if audio.status() != "off" => audio.off(),
        None => {}
    }
}

/// Measures how far each program's sound is behind Desktop, where that is not known yet. `desk`: Desktop in `segs`.
pub fn align(desk: &Pcm, segs: &[(f64, f64)]) {
    crate::procaudio::global().align(desk, segs);
    crate::appaudio::align(desk, segs);
    global().0.align(desk, segs);
}

/// Is there one that was not measured yet?
pub fn unaligned() -> bool {
    global().0.unaligned() || crate::procaudio::global().unaligned() || crate::appaudio::unaligned()
}

/// The most that any of them is behind.
pub fn lag() -> f64 {
    global().0.lag().max(crate::procaudio::global().lag()).max(crate::appaudio::lag())
}

pub fn bytes() -> (usize, usize) {
    global().0.bytes()
}

/// How long programs could not be captured on their own since Glint started.
pub fn lost_so_far() -> f64 {
    global().0.lost_so_far() + crate::procaudio::global().lost_so_far() + crate::appaudio::lost_so_far()
}

/// So little was lost in `secs` that the tracks still tell the whole of it. The Mix has it in any case.
pub fn whole(lost: f64, secs: f64) -> bool {
    lost <= (secs * 0.05).max(3.0)
}

/// The sound of everything else in a clip, or why there is none that can be used.
pub fn for_clip(segs: &[(f64, f64)]) -> Result<Pcm, String> {
    let audio = &global().0;
    let secs: f64 = segs.iter().map(|s| s.1 - s.0).sum();
    let listened = audio.listened_secs(segs);
    if listened < secs - 1.5 {
        return Err(format!("the other programs were listened to for {listened:.0} of {secs:.0} s"));
    }
    let lost = audio.lost_secs(segs) + crate::procaudio::global().lost_secs(segs) + crate::appaudio::lost_secs(segs);
    if !whole(lost, secs) {
        return Err(format!("a program could not be captured on its own for {:.0} of {secs:.0} s", lost.min(secs)));
    }
    audio.plan(segs).map(|p| p.read()).ok_or_else(|| "nothing of the other programs".into())
}

/// The same for a stretch of a recording.
pub fn part(segs: &[(f64, f64)]) -> Option<Pcm> {
    global().0.plan(segs).map(|p| p.read())
}

/// The steps in which the sounds are compared, and how many around one have to be silent too: a program's own
/// sound arrives up to 60 ms after the same sound in Desktop.
const STEP: f64 = 0.05;
const AROUND: usize = 3;
/// Against Desktop, this little is nothing (-34 dB).
const NOTHING: f64 = 0.02;
/// Desktop below this is silent itself (-75 dB).
const QUIET: f64 = 6.0;

fn levels(p: &Pcm, steps: usize) -> Vec<f64> {
    let n = ((p.rate as f64 * STEP) as usize).max(1) * 2;
    let of = |c: &[i16]| (c.iter().map(|v| (*v as f64).powi(2)).sum::<f64>() / c.len().max(1) as f64).sqrt();
    let mut out: Vec<f64> = p.data.chunks(n).map(of).collect();
    out.resize(steps, 0.0);
    out
}

/// Puts into `rest` what only Desktop has: Windows' own sounds, which belong to no program, and the first moment of
/// a program. Only where every part is silent, so that nothing gets into two tracks. Returns the seconds of it.
pub fn fill(desk: &Pcm, parts: &[&Pcm], rest: &mut Pcm) -> f64 {
    if desk.rate == 0 || rest.rate == 0 {
        return 0.0;
    }
    let steps = (desk.data.len() as f64 / 2.0 / desk.rate as f64 / STEP).ceil() as usize;
    let desk_at = levels(desk, steps);
    let mut heard = levels(rest, steps);
    for p in parts {
        heard.iter_mut().zip(levels(p, steps)).for_each(|(a, b)| *a += b);
    }
    let alone = |i: usize| desk_at[i] > QUIET && (i.saturating_sub(AROUND)..(i + AROUND + 1).min(steps)).all(|k| heard[k] < (desk_at[i] * NOTHING).max(1.0));
    let take: Vec<bool> = (0..steps).map(alone).collect();
    let frames = rest.data.len() / 2;
    let (mut done, mut gain) = (0usize, 0f64);
    let fade = 1.0 / (rest.rate as f64 * 0.005);
    for f in 0..frames {
        let t = f as f64 / rest.rate as f64;
        let on = take.get((t / STEP) as usize).copied().unwrap_or(false);
        gain = if on { (gain + fade).min(1.0) } else { (gain - fade).max(0.0) };
        if gain <= 0.0 {
            continue;
        }
        let x = t * desk.rate as f64;
        let (i, w) = (x as usize, x.fract());
        for side in 0..2 {
            let at = |k: usize| desk.data.get(k * 2 + side).copied().unwrap_or(0) as f64;
            let v = &mut rest.data[f * 2 + side];
            *v = (*v as f64 + (at(i) * (1.0 - w) + at(i + 1) * w) * gain).clamp(-32768.0, 32767.0) as i16;
        }
        done += 1;
    }
    done as f64 / rest.rate as f64
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `loud`: from when to when it sounds.
    fn pcm(rate: u32, secs: f64, amp: f64, loud: &[(f64, f64)]) -> Pcm {
        let data = (0..(secs * rate as f64) as usize).flat_map(|i| {
            let t = i as f64 / rate as f64;
            let v = if loud.iter().any(|l| t >= l.0 && t < l.1) { ((t * 440.0 * std::f64::consts::TAU).sin() * amp) as i16 } else { 0 };
            [v, v]
        });
        Pcm { data: data.collect(), rate }
    }

    fn level(p: &Pcm, a: f64, b: f64) -> i32 {
        let i = |t: f64| (t * p.rate as f64) as usize * 2;
        p.data[i(a)..i(b)].iter().map(|v| (*v as i32).abs()).max().unwrap_or(0)
    }

    #[test]
    fn a_sound_of_no_program_comes_from_desktop() {
        for rate in [44_100, 48_000, 96_000] {
            let desk = pcm(rate, 4.0, 8000.0, &[(0.5, 1.5), (2.5, 3.0)]);
            let game = pcm(48_000, 4.0, 8000.0, &[(0.55, 1.55)]);
            let mut rest = pcm(48_000, 4.0, 0.0, &[]);
            let secs = fill(&desk, &[&game], &mut rest);
            assert!((0.4..0.6).contains(&secs), "{rate}: {secs}");
            assert_eq!(level(&rest, 0.0, 2.3), 0, "{rate}: the game's sound stays out, also its first 50 ms");
            assert!((7000..8100).contains(&level(&rest, 2.6, 2.9)), "{rate}");
        }
    }

    #[test]
    fn nothing_is_added_beside_a_part_that_sounds_or_to_a_rest_that_does() {
        let desk = pcm(48_000, 3.0, 8000.0, &[(0.0, 3.0)]);
        let soft = pcm(48_000, 3.0, 400.0, &[(0.0, 3.0)]);
        let mut rest = pcm(48_000, 3.0, 0.0, &[]);
        assert_eq!(fill(&desk, &[&soft], &mut rest), 0.0);
        let mut rest = soft;
        let before = rest.data.clone();
        assert_eq!(fill(&desk, &[], &mut rest), 0.0);
        assert!(rest.data == before);
    }

    #[test]
    fn silence_and_shorter_sounds_are_taken_as_they_are() {
        let none = Pcm { data: Vec::new(), rate: 48_000 };
        let mut rest = pcm(48_000, 1.0, 0.0, &[]);
        assert_eq!(fill(&none, &[&none], &mut rest), 0.0);
        assert_eq!(fill(&pcm(48_000, 1.0, 3.0, &[(0.0, 1.0)]), &[], &mut rest), 0.0, "a silent Desktop");
        let long = pcm(48_000, 2.0, 5000.0, &[(0.0, 2.0)]);
        assert!(fill(&long, &[&none], &mut rest) > 0.9);
    }

    #[test]
    fn a_little_lost_is_not_the_end_of_it() {
        assert!(whole(2.0, 15.0) && whole(6.0, 120.0) && whole(60.0, 3600.0));
        assert!(!whole(4.0, 15.0) && !whole(8.0, 120.0));
    }

    #[test]
    fn it_needs_a_desktop() {
        let s = |split_audio, desktop_audio| Settings { split_audio, desktop_audio, ..Settings::default() };
        assert_eq!(on(&s(true, true)), possible());
        assert!(!on(&s(false, true)) && !on(&s(true, false)));
        let game = Settings { capture_mode: "game".into(), ..Settings::default() };
        assert!(!on(&game), "game mode without Desktop has nothing to take apart");
        assert_eq!(on(&Settings { game_desktop_audio: true, ..game }), possible());
    }

    #[test]
    fn a_settings_file_from_before_has_it_on() {
        let old: Settings = serde_json::from_str(r#"{"desktop_audio":true,"game_audio":false}"#).unwrap();
        assert!(old.split_audio && !old.game_audio);
    }
}
