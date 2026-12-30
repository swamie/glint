//! How ffmpeg is asked for the pictures of a screen or a window so that they come evenly and upright.

/// Graphics Capture for `fps` pictures a second from a screen of `hz`, at every `divisor`th refresh.
///
/// It only hands out frames on display refreshes, so asking it for 60 on a 280 Hz panel yields ~54 uneven
/// frames, and on 144 Hz 48. So it is asked for more (`divisor`), and `thin` drops what is too much.
pub struct Refreshes {
    hz: u32,
    fps: u32,
    divisor: u32,
    limit: (u64, u64),
}

impl Refreshes {
    pub fn new(hz: u32, fps: u32, divisor: u32) -> Refreshes {
        let fps = fps.max(1);
        let hz = hz.max(fps);
        let divisor = divisor.max(1);
        // The limit is set 5 % above the rate wanted from the display (hz / divisor), never
        // exactly on it: frames arrive on refreshes with a little jitter, and a limit of
        // exactly one refresh interval throws away every frame that comes a hair early
        // (a 280 fps capture then lands well under 280). Frames only ever arrive on a
        // refresh, so the headroom cannot add any. Measured on an ~80 fps screen: a
        // limit of 280 delivered 4 % fewer frames than limits of 294 or 1000.
        Refreshes { hz, fps, divisor, limit: (hz as u64 * 21, divisor as u64 * 20) }
    }

    /// For `max_framerate`.
    pub fn limit(&self) -> String {
        format!("{}/{}", self.limit.0, self.limit.1)
    }

    /// A drop-only selector that keeps a running target time and takes the frame nearest to it: the average rate is
    /// exact. On a 120 or 240 Hz screen the target falls on a frame, so "the first one after it" would be that one or
    /// the next, as the jitter has it.
    ///
    /// It then names the frame's place among the `fps` of a second: 13.9 and 20.8 ms after the one before it is when it
    /// was on the screen, but it is seen for a sixtieth of a second.
    ///
    /// It must never duplicate. Graphics Capture sends nothing while the picture is still, and a
    /// duplicating resampler (`fps=`) would answer a minute of stillness with thousands of frames in
    /// one burst, and hold the last change back until the next one.
    pub fn thin(&self) -> String {
        let (f, k, twice) = (self.fps, self.divisor, self.hz * 2);
        if f < self.hz { format!(",select='if(gte(t+{k}/{twice},ld(0)),st(0,max(ld(0),t-1/{f})+1/{f})*0+1,0)',setpts='st(0,if(N,max(ld(0)+1,round(T*{f})),round(T*{f})))/({f}*TB)'") } else { String::new() }
    }

    /// Without this ffmpeg rounds the times to the rate the chain names, which is 5 % and more off: 13.2, 19.8 and
    /// 26.5 ms between pictures that are 16.7 apart.
    pub const CLOCK: [&'static str; 2] = ["-enc_time_base", "1/90000"];

    /// How much more than `fps` the chain says it gives. Encoders spend bits per frame at that rate, so a bitrate
    /// has to be multiplied by this. Measured: 50 Mbps asked at 140 -> 60 fps gave 23 Mbps.
    pub fn over(&self) -> f64 {
        (self.limit.0 as f64 / self.limit.1 as f64 / self.fps as f64).max(1.0)
    }
}

/// The feeder's bitrates ("-b:v {kbps@256:6000}k", "-maxrate:v:0 40000k") times `over`.
pub fn spend(mut args: Vec<String>, over: f64) -> Vec<String> {
    let rate = |a: &str| ["-b", "-maxrate", "-bufsize"].iter().any(|o| a == *o || a.strip_prefix(o).is_some_and(|rest| rest.starts_with(":v")));
    for i in 1..args.len() {
        if !rate(&args[i - 1]) {
            continue;
        }
        let digits = |c: char| c.is_ascii_digit();
        let after = args[i].rfind(':').map_or(0, |n| n + 1);
        let Some(from) = args[i][after..].find(digits).map(|n| after + n) else { continue };
        let to = args[i][from..].find(|c| !digits(c)).map_or(args[i].len(), |n| from + n);
        if let Ok(n) = args[i][from..to].parse::<f64>() {
            let more = ((n * over).round() as u64).to_string();
            args[i].replace_range(from..to, &more);
        }
    }
    args
}

/// Desktop Duplication for `fps` pictures a second, of a still screen too.
///
/// ffmpeg's `ddagrab` sleeps between two pictures, and Windows ends a sleep on a clock of 15.6 ms: 60 a second came in
/// steps of 15.6 and 31 ms, and 144 were 90. Asked for more pictures than the screen has it never gets to sleep and
/// wakes with each new one. 660 is the most it can be asked for: above 666 its wait for a picture is under a
/// millisecond, which it takes as "do not wait". On faster screens it sleeps now and then.
///
/// It then copies each picture the screen shows. `light`, for a card that has no time to spare: only `fps` of them, by the old clock.
pub fn duplication(output: u32, fps: u32, cursor: bool, light: bool) -> String {
    let (fps, cursor) = (fps.max(1), cursor as u8);
    if light {
        return format!("ddagrab=output_idx={output}:framerate={fps}:draw_mouse={cursor}");
    }
    // `fps` makes up for every picture that did not come. After a stall those are dropped, as long as they are three
    // and more places behind the clock: a PC that cannot keep up would have more to make up for each time. The least
    // it was ever behind is "on time", and creeps up in case the clock was set.
    let fresh = format!("select='st(1,time(0)-t);st(0,if(eq(n,0),ld(1),min(ld(0)+0.003,ld(1))));lt(ld(1)-ld(0),3/{fps})'");
    format!("ddagrab=output_idx={output}:framerate=660:draw_mouse={cursor},fps={fps},{fresh}{THINNED}")
}

/// Where `duplication` ends: what the picture goes through after it runs once for each picture that is kept.
const THINNED: &str = ",null";
const DOWNLOAD: &str = ",hwdownload,format=bgra";

/// Desktop Duplication gives the picture of a turned monitor as the panel has it, lying on its side: `chain` with the
/// picture turned back by `degrees`, before anything looks at its size. That takes the way through the memory.
pub fn upright(chain: &str, degrees: u32) -> String {
    let turn = match degrees {
        90 => ",transpose=clock",
        180 => ",hflip,vflip",
        270 => ",transpose=cclock",
        _ => return chain.into(),
    };
    if chain.contains(DOWNLOAD) {
        return chain.replacen(DOWNLOAD, &format!("{DOWNLOAD}{turn}"), 1);
    }
    let from = chain.find("ddagrab=").unwrap_or(0);
    let end = match chain.find(THINNED) {
        Some(n) => n + THINNED.len(),
        None => chain[from..].find(',').map_or(chain.len(), |n| from + n),
    };
    let (capture, rest) = chain.split_at(end);
    format!("{capture}{DOWNLOAD}{turn},scale=out_color_matrix=bt709:out_range=tv,format=nv12{}", rest.replacen(",hwmap=derive_device=qsv,format=qsv", "", 1))
}

/// Every how many refreshes Graphics Capture is asked for a picture. The fewest pictures that are as even as all of them:
/// twice the target and more where that is a multiple of it (120 of a 240 Hz screen for 60), else every refresh. Measured
/// at 280 Hz for 60: 140 are 3.2 ms from even on average, 280 are 1.6. `light`: just enough, for a card without time to spare.
pub fn divisor(hz: u32, fps: u32, light: bool) -> u32 {
    let hz = hz.max(fps).max(1);
    let last = |need: u32, fits: &dyn Fn(u32) -> bool| (1..=hz).take_while(|k| hz / k >= need).filter(|k| fits(*k)).last().unwrap_or(1);
    if light {
        return last(fps, &|_| true);
    }
    // 239 stands for 239.76, which is as good as 240.
    last(fps * 2 - fps / 50, &|k| {
        let times = hz as f64 / k as f64 / fps as f64;
        (times - times.round()).abs() < 0.01 * times
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// When the pictures came, in ms: 20 s of a screen that changes at every refresh, with a little jitter, behind
    /// Windows' limit and with ffmpeg's selector as it is written in the chain.
    fn shown(hz: u32, limit: f64, thin: &str) -> Vec<f64> {
        let (mut last, mut seed, mut came) = (-1.0f64, 7u32, Vec::<f64>::new());
        for n in 0..hz * 20 {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            let t = n as f64 / hz as f64 + (seed >> 16) as f64 / 65536.0 * 0.00006;
            if t - last >= 1.0 / limit {
                last = t;
                came.push(t);
            }
        }
        let first = came[0];
        came.iter_mut().for_each(|t| *t -= first);
        let Some(rest) = thin.strip_prefix(",select='if(gte(t+") else { return came.iter().map(|t| t * 1000.0).collect() };
        let (early, rest) = rest.split_once(",ld(0)),st(0,max(ld(0),t-1/").unwrap();
        let (k, twice) = early.split_once('/').unwrap();
        let (early, step) = (k.parse::<f64>().unwrap() / twice.parse::<f64>().unwrap(), 1.0 / rest.split_once(')').unwrap().0.parse::<f64>().unwrap());
        let mut due = 0.0f64;
        came.retain(|t| {
            let take = t + early >= due;
            if take {
                due = due.max(t - step) + step;
            }
            take
        });
        came.iter().map(|t| t * 1000.0).collect()
    }


    /// Pictures a second, and how far the steps are from even ones: on average and at most.
    fn even(hz: u32, fps: u32) -> (f64, f64, f64) {
        let r = Refreshes::new(hz, fps, divisor(hz, fps, false));
        let (n, d) = r.limit;
        let at = shown(hz, n as f64 / d as f64, &r.thin());
        let off: Vec<f64> = at.windows(2).map(|w| (w[1] - w[0] - 1000.0 / fps.min(hz) as f64).abs()).collect();
        (at.len() as f64 / 20.0, off.iter().sum::<f64>() / off.len() as f64, off.iter().cloned().fold(0.0, f64::max))
    }

    #[test]
    fn a_window_gives_its_rate_on_every_screen() {
        for hz in [60, 75, 120, 144, 165, 240, 280, 360] {
            for fps in [30, 60, 120, 144] {
                let (rate, _, most) = even(hz, fps);
                let want = fps.min(hz) as f64;
                assert!((rate - want).abs() < want * 0.01, "{fps} on {hz} Hz: {rate}");
                let capture = divisor(hz, fps, false) as f64 * 1000.0 / hz as f64;
                assert!(most <= capture + 0.2, "{fps} on {hz} Hz: {most} ms from even");
            }
        }
        // As it was: the same rate asked of Windows itself.
        let was = |hz: u32, fps: f64| shown(hz, fps, "").len() as f64 / 20.0;
        assert!(was(144, 60.0) < 49.0 && was(144, 120.0) < 73.0 && was(165, 60.0) < 56.0);
    }

    #[test]
    fn a_screen_whose_rate_divides_has_even_steps() {
        for (hz, fps) in [(120, 60), (240, 60), (360, 60), (240, 120), (360, 120), (120, 30), (60, 30)] {
            let (_, mean, most) = even(hz, fps);
            assert!(mean < 0.1 && most < 0.2, "{fps} on {hz} Hz: {mean} ms on average, {most} at most");
        }
    }

    /// The steps in ms between the pictures of a file, from a chain that gives those of a `hz` screen as Graphics Capture does.
    fn encoded(hz: u32, fps: u32) -> Option<Vec<f64>> {
        let (k, r) = (divisor(hz, fps, false), Refreshes::new(hz, fps, divisor(hz, fps, false)));
        let file = std::env::temp_dir().join(format!("glint-pace-{}-{hz}-{fps}.ts", std::process::id()));
        let graph = format!("color=s=16x16:r={}:d=5,settb=1/1000000,setpts='N*1000000*{k}/{hz}+20*random(0)'{}", r.limit(), r.thin());
        let done = std::process::Command::new("ffmpeg").args(["-v", "error", "-y", "-f", "lavfi", "-i", &graph]).args(Refreshes::CLOCK).args(["-c:v", "libx264", "-bf", "0", "-f", "mpegts"]).arg(&file).status().ok()?;
        assert!(done.success(), "{graph}");
        let out = std::process::Command::new("ffprobe").args(["-v", "error", "-select_streams", "v", "-show_entries", "packet=pts_time", "-of", "csv=p=0"]).arg(&file).output().ok()?;
        let _ = std::fs::remove_file(&file);
        let at: Vec<f64> = String::from_utf8_lossy(&out.stdout).lines().filter_map(|l| l.trim_end_matches(',').parse().ok()).collect();
        Some(at.windows(2).map(|w| (w[1] - w[0]) * 1000.0).collect())
    }

    #[test]
    fn a_file_has_even_steps() {
        for (hz, fps) in [(144, 60), (280, 60), (240, 60), (165, 120), (120, 120), (75, 60)] {
            let Some(steps) = encoded(hz, fps) else { return eprintln!("no ffmpeg here") };
            assert!(steps.len() as u32 > fps * 49 / 10, "{fps} on {hz} Hz: {} pictures", steps.len());
            assert!(steps.iter().all(|s| (s - 1000.0 / fps as f64).abs() < 0.1), "{fps} on {hz} Hz: {steps:?}");
        }
    }

    #[test]
    fn bitrates_make_up_for_the_rate_the_chain_names() {
        let r = Refreshes::new(144, 60, 1);
        assert_eq!((r.limit().as_str(), (r.over() * 1000.0).round()), ("3024/20", 2520.0));
        let args = |s: &str| s.split(' ').map(str::to_string).collect::<Vec<_>>();
        assert_eq!(spend(args("-b:v:0 {kbps@256:6000}k -b:v:1 {kbps@257:3000}k"), 1.05), args("-b:v:0 {kbps@256:6300}k -b:v:1 {kbps@257:3150}k"));
        let was = "-map [v] -c:v h264_nvenc -bf 0 -b:v {kbps:6000}k -maxrate:v:0 40000k -bufsize:v {kbps:12000}k -cq:v:0 20 -b:v:0 0 -bsf:v setts=pts=3 -g 120";
        assert_eq!(spend(args(was), r.over()), args("-map [v] -c:v h264_nvenc -bf 0 -b:v {kbps:15120}k -maxrate:v:0 100800k -bufsize:v {kbps:30240}k -cq:v:0 20 -b:v:0 0 -bsf:v setts=pts=3 -g 120"));
        assert_eq!(spend(args(was), 1.0), args(was));
    }

    #[test]
    fn a_turned_monitor_stands_upright() {
        let up = |c: &str, d| upright(&format!("ddagrab=output_idx=1:framerate=60:draw_mouse=1{c}"), d).replacen("ddagrab=output_idx=1:framerate=60:draw_mouse=1", "D", 1);
        assert_eq!(up(",hwdownload,format=bgra,scale=1080:1920:flags=bilinear,format=nv12", 90), "D,hwdownload,format=bgra,transpose=clock,scale=1080:1920:flags=bilinear,format=nv12");
        assert_eq!(up("", 270), "D,hwdownload,format=bgra,transpose=cclock,scale=out_color_matrix=bt709:out_range=tv,format=nv12");
        assert_eq!(up(",hwmap=derive_device=qsv,format=qsv,settb=1/90000[v]", 180), "D,hwdownload,format=bgra,hflip,vflip,scale=out_color_matrix=bt709:out_range=tv,format=nv12,settb=1/90000[v]");
        assert_eq!(up(",settb=1/90000", 0), "D,settb=1/90000");
        // Not each of the 660, only the ones that are kept.
        let fast = duplication(1, 60, true, false);
        assert_eq!(upright(&format!("{fast},settb=1/90000"), 90), format!("{fast},hwdownload,format=bgra,transpose=clock,scale=out_color_matrix=bt709:out_range=tv,format=nv12,settb=1/90000"));
    }

    /// OBS turns the picture clockwise by the degrees Windows names (duplicator-monitor-capture.c).
    #[test]
    fn a_quarter_turn_goes_the_way_obs_turns_it() {
        let corner = |degrees| {
            // As the panel has it: 32 wide and 16 high, white in its lower left corner.
            let chain = upright("color=c=black:s=32x16:d=0.1,drawbox=x=0:y=12:w=4:h=4:c=white:t=fill,hwdownload,format=bgra", degrees).replace("hwdownload,", "");
            let out = std::process::Command::new("ffmpeg").args(["-v", "error", "-f", "lavfi", "-i", &format!("{chain},format=gray"), "-frames:v", "1", "-f", "rawvideo", "-"]).output().ok()?;
            let (w, h) = if degrees % 180 == 90 { (16, 32) } else { (32, 16) };
            assert_eq!(out.stdout.len(), w * h, "{chain}: {}", String::from_utf8_lossy(&out.stderr));
            let at = out.stdout.iter().position(|v| *v > 128).unwrap();
            Some((at % w < w / 2, at / w < h / 2))
        };
        let Some(quarter) = corner(90) else { return eprintln!("no ffmpeg here") };
        // Left and top, as (x, y) -> (height - y, x) puts it.
        assert_eq!((quarter, corner(180), corner(270)), ((true, true), Some((false, true)), Some((false, false))));
    }

    #[test]
    fn no_more_pictures_are_asked_for_than_help() {
        let k = |hz, fps| divisor(hz, fps, false);
        assert_eq!([k(240, 60), k(239, 60), k(360, 60), k(480, 60), k(480, 120), k(540, 60)], [2, 2, 3, 4, 2, 3], "a multiple is even as it is");
        assert_eq!([k(280, 60), k(144, 60), k(165, 60), k(60, 60), k(75, 60), k(280, 120), k(360, 144), k(30, 60)], [1; 8]);
        assert_eq!([divisor(280, 60, true), divisor(240, 60, true), divisor(144, 60, true), divisor(144, 144, true)], [4, 4, 2, 1]);
    }

    /// The places of a chain's pictures among the 60 of a second.
    fn places(chain: &str) -> Option<Vec<i64>> {
        let out = std::process::Command::new("ffmpeg").args(["-v", "error", "-nostdin", "-f", "lavfi", "-i", chain, "-fps_mode", "passthrough", "-f", "framecrc", "-"]).output().ok()?;
        assert!(out.status.success(), "{chain}: {}", String::from_utf8_lossy(&out.stderr));
        let text = String::from_utf8_lossy(&out.stdout).into_owned();
        Some(text.lines().filter(|l| !l.starts_with('#')).filter_map(|l| l.split(',').nth(2)?.trim().parse().ok()).collect())
    }

    #[test]
    fn a_stall_is_not_made_up_for() {
        let behind = |chain: &str| chain.split_once(',').unwrap().1.to_string();
        // Two seconds of 100 Hz, and three without a picture in between.
        let graph = format!("color=s=16x16:r=100:d=2,settb=1/1000000,setpts='PTS+gte(N,100)*3/TB',realtime=limit=9,{}", behind(&duplication(0, 60, true, false)));
        let Some(all) = places(&graph) else { return eprintln!("no ffmpeg here") };
        assert!((115..170).contains(&all.len()), "{} pictures", all.len());
        assert!(all.iter().filter(|n| **n < 60).count() > 57 && *all.last().unwrap() >= 298, "{all:?}");
    }
}
