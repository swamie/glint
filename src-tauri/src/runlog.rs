pub fn encoders(args: &[String]) -> String {
    let mut found: Vec<&str> = Vec::new();
    for pair in args.windows(2) {
        if (pair[0] == "-c:v" || pair[0].starts_with("-c:v:") || pair[0].starts_with("-codec:v")) && pair[1] != "copy" && !found.contains(&pair[1].as_str()) {
            found.push(&pair[1]);
        }
    }
    let on_card = |e: &str| ["_nvenc", "_amf", "_qsv"].iter().any(|v| e.ends_with(v));
    let has = |word: &str| args.iter().any(|a| a.contains(word));
    let how = if found.is_empty() {
        return "no encoder".into();
    } else if !found.iter().any(|e| on_card(e)) {
        "on the CPU"
    } else if (has("gfxcapture") || has("ddagrab")) && !has("hwdownload") {
        "frames from the card"
    } else {
        "frames through memory"
    };
    format!("{}, {how}", found.join(" and "))
}

#[derive(Clone, Debug, Default)]
pub struct End {
    pub secs: f64,
    pub frames: u64,
    pub exit: String,
    pub encoder: String,
    pub method: String,
    pub error: String,
    pub wanted: &'static str,
}

impl End {
    pub fn line(&self) -> String {
        let why = if !self.wanted.is_empty() {
            self.wanted.to_string()
        } else {
            format!("exit {}: {}", self.exit, if self.error.is_empty() { "ffmpeg gave no reason" } else { &self.error })
        };
        format!("ended after {:.1} s with {} frames ({}, {}): {why}", self.secs, self.frames, self.encoder, self.method)
    }

    fn cause(&self) -> String {
        let error: Vec<&str> = self.error.split_whitespace().filter(|w| !w.trim_end_matches(']').chars().all(|c| c.is_ascii_hexdigit())).collect();
        let had = if self.frames == 0 { "none" } else { "some" };
        [self.wanted, &self.exit, &self.encoder, &self.method, had, &error.join(" ")].join("|")
    }
}

const LONG_RUN: f64 = 60.0;

#[derive(Default)]
pub struct Ends {
    cause: String,
    more: u32,
}

impl Ends {
    pub fn note(&mut self, end: &End) -> Vec<String> {
        let cause = end.cause();
        if cause == self.cause && (!end.wanted.is_empty() || end.secs < LONG_RUN) {
            self.more += 1;
            let round = [10, 100, 1000, 10_000].contains(&self.more);
            return if round { vec![format!("ended the same way {} more times", self.more)] } else { Vec::new() };
        }
        let mut out = Vec::new();
        if self.more > 0 {
            out.push(format!("ended the same way {} more time{} before this", self.more, if self.more == 1 { "" } else { "s" }));
        }
        *self = Ends { cause, more: 0 };
        out.push(end.line());
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(line: &str) -> Vec<String> {
        line.split(' ').map(String::from).collect()
    }

    #[test]
    fn the_encoder_that_really_runs_is_named() {
        for (line, wanted) in [
            ("-filter_complex gfxcapture=monitor_idx=0[v] -map [v] -c:v h264_amf -g 30", "h264_amf, frames from the card"),
            ("-filter_complex ddagrab=output_idx=0,hwdownload,format=bgra[v] -map [v] -c:v h264_qsv", "h264_qsv, frames through memory"),
            ("-filter_complex color=c=black,realtime,format=nv12[v] -map [v] -c:v:0 h264_nvenc", "h264_nvenc, frames through memory"),
            ("-filter_complex ddagrab,hwdownload[v] -c:v libx264", "libx264, on the CPU"),
            ("-filter_complex gfxcapture,split[a][b] -map [a] -c:v:0 h264_amf -map [b] -c:v:1 av1_amf", "h264_amf and av1_amf, frames from the card"),
            ("-i pipe:0 -c:v copy", "no encoder"),
        ] {
            assert_eq!(encoders(&args(line)), wanted, "{line}");
        }
    }

    fn failed(at: &str) -> End {
        End { secs: 0.4, frames: 0, exit: "0xFFFFFFEA".into(), encoder: "h264_amf, frames from the card".into(), method: "wgc".into(), error: format!("[h264_amf @ {at}] AMF failed to initialise"), wanted: "" }
    }

    #[test]
    fn one_line_says_how_a_run_ended() {
        assert_eq!(failed("00000214d005c5c0").line(), "ended after 0.4 s with 0 frames (h264_amf, frames from the card, wgc): exit 0xFFFFFFEA: [h264_amf @ 00000214d005c5c0] AMF failed to initialise");
        assert!(End { error: String::new(), ..failed("0") }.line().ends_with("ffmpeg gave no reason"));
        assert!(End { wanted: "Glint stopped it", ..failed("0") }.line().ends_with("wgc): Glint stopped it"));
    }

    #[test]
    fn the_same_end_is_counted_and_another_one_is_told() {
        let mut ends = Ends::default();
        assert_eq!(ends.note(&failed("00000214d005c5c0")).len(), 1);
        for i in 1..10 {
            assert!(ends.note(&failed(&format!("0000021{i}"))).is_empty(), "{i}");
        }
        assert_eq!(ends.note(&failed("1")), ["ended the same way 10 more times"]);
        assert!(ends.note(&failed("1")).is_empty());
        let other = End { method: "dda".into(), ..failed("2") };
        assert_eq!(ends.note(&other), ["ended the same way 11 more times before this".to_string(), other.line()]);
        assert_eq!(ends.note(&End { secs: 900.0, ..other.clone() }).len(), 1, "a run that lasted is always told");
        assert_eq!(ends.note(&End { frames: 9, ..other }).len(), 1);
    }

    #[test]
    fn a_game_that_goes_to_the_back_and_front_does_not_fill_the_log() {
        let mut ends = Ends::default();
        let away = End { secs: 300.0, frames: 9000, wanted: "the game is not in front", ..failed("0") };
        assert_eq!((0..30).map(|_| ends.note(&away).len()).sum::<usize>(), 2);
    }
}
