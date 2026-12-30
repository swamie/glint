//! What a stream or recording does when the graphics card's encoder fails: the same encoder with the pictures through
//! the memory, then the one on the processor, as the clip recorder does. The card is tried again later.
use crate::encerr::{self, Failure, Step};
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// One encoder of a feed's arguments, and what does the same on the processor.
#[derive(Deserialize, Serialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct OnCpu {
    /// "nvenc", "amf" or "qsv".
    pub encoder: String,
    pub from: Vec<String>,
    pub to: Vec<String>,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
}

const CARDS: [&str; 3] = ["nvenc", "amf", "qsv"];
const AGAIN: Duration = Duration::from_secs(60);

/// What this run of Glint learned, by encoder and picture size: the next stream does not fail first.
static KNOWN: Mutex<Vec<(String, u32, u32, Step)>> = Mutex::new(Vec::new());

fn known() -> std::sync::MutexGuard<'static, Vec<(String, u32, u32, Step)>> {
    KNOWN.lock().unwrap_or_else(|e| e.into_inner())
}

struct Fall {
    encoder: String,
    again: Instant,
}

#[derive(Default)]
pub struct Ways {
    memory: Vec<String>,
    cpu: Vec<Fall>,
    /// How often each went over to the processor or failed its test there.
    tries: Vec<String>,
    /// These gave pictures in this run.
    worked: Vec<String>,
}

pub struct Failed<'a> {
    pub args: &'a [String],
    pub lines: &'a [String],
    pub in_memory: bool,
    pub fails: usize,
    pub capture_alone: Option<bool>,
    pub locked: bool,
}

/// The graphics cards' encoders in an ffmpeg's arguments.
fn card_encoders(args: &[String]) -> impl Iterator<Item = &'static str> + '_ {
    CARDS.into_iter().filter(|e| args.windows(2).any(|w| w[0].starts_with("-c:v") && w[1].ends_with(&format!("_{e}"))))
}

fn blamed(args: &[String], lines: &[String]) -> Option<&'static str> {
    let said = encerr::telling(lines).to_lowercase();
    card_encoders(args).find(|e| said.contains(e)).or_else(|| card_encoders(args).next())
}

/// Only a look at the capture alone can tell whether the encoder is at fault.
pub fn unclear(args: &[String], lines: &[String]) -> bool {
    blamed(args, lines).is_some_and(|e| encerr::unclear(e, lines))
}

pub fn swap(feed: Vec<String>, all: &[OnCpu], wanted: impl Fn(&str) -> bool) -> Vec<String> {
    all.iter().filter(|s| !s.from.is_empty() && wanted(&s.encoder)).fold(feed, |mut feed, s| {
        if let Some(at) = feed.windows(s.from.len()).position(|w| w == s.from) {
            feed.splice(at..at + s.from.len(), s.to.iter().cloned());
        }
        feed
    })
}

/// The encoder's own arguments on two black pictures of its size.
pub fn test(s: &OnCpu) -> Vec<String> {
    let first = |a: &String| match a.split_once(":v:") {
        Some((option, _)) if option.starts_with('-') => format!("{option}:v:0"),
        _ => super::rate::fill(a, Default::default()),
    };
    let src = format!("color=c=black:s={}x{}:r={},format=nv12", s.width, s.height, s.fps);
    let head = ["-hide_banner", "-loglevel", "error", "-nostdin", "-f", "lavfi", "-i", &src, "-frames:v", "2"].map(String::from);
    head.into_iter().chain(s.from.iter().map(first)).chain(["-f", "null", "-"].map(String::from)).collect()
}

impl Ways {
    pub fn new(all: &[OnCpu]) -> Ways {
        let mut ways = Ways::default();
        for (encoder, width, height, step) in known().iter() {
            if !all.iter().any(|s| (&s.encoder, s.width, s.height) == (encoder, *width, *height)) {
                continue;
            }
            match step {
                Step::Cpu => ways.fall(encoder),
                _ => ways.memory.push(encoder.clone()),
            }
        }
        ways
    }

    fn fall(&mut self, encoder: &str) {
        let tries = self.tries.iter().filter(|t| *t == encoder).count().min(6) as u32;
        self.tries.push(encoder.into());
        self.cpu.retain(|f| f.encoder != encoder);
        self.cpu.push(Fall { encoder: encoder.into(), again: Instant::now() + AGAIN * (1 << tries) });
    }

    pub fn on_cpu(&self, encoder: &str) -> bool {
        self.cpu.iter().any(|f| f.encoder == encoder)
    }

    pub fn through_memory(&self, encoder: &str) -> bool {
        self.memory.iter().any(|e| e == encoder)
    }

    /// The first encoder that the processor stands in for.
    pub fn fell(&self) -> &str {
        self.cpu.first().map_or("", |f| &f.encoder)
    }

    pub fn worked(&mut self, args: &[String]) {
        for e in card_encoders(args) {
            if !self.worked.iter().any(|w| w == e) {
                self.worked.push(e.into());
            }
        }
    }

    /// What to do now that an ffmpeg failed. None: the encoder is not at fault, or may only need another try.
    pub fn failed(&mut self, f: &Failed, all: &[OnCpu]) -> Option<(&'static str, Step)> {
        let encoder = blamed(f.args, f.lines)?;
        let worked = self.worked.iter().any(|w| w == encoder);
        let too_many = encerr::too_many(&encerr::telling(f.lines));
        // A driver that starts anew comes back, and the ffmpeg before this one may have held the card's last session.
        let patience = if worked { 3 } else if too_many { 2 } else { 1 };
        if f.fails < patience {
            return None;
        }
        let through_memory = f.in_memory || too_many || self.through_memory(encoder);
        let step = encerr::next_step(&Failure { encoder, lines: f.lines, capture_alone: f.capture_alone, through_memory, locked: f.locked });
        match step {
            Step::SameEncoder => return None,
            // The processor has nothing to offer for it, or that did not help: the plain dark picture comes next.
            Step::Cpu if self.on_cpu(encoder) || !all.iter().any(|s| s.encoder == encoder && !s.from.is_empty()) => return None,
            Step::ThroughMemory => self.memory.push(encoder.into()),
            Step::Cpu => self.fall(encoder),
        }
        if !worked && !too_many {
            let mut known = known();
            for s in all.iter().filter(|s| s.encoder == encoder) {
                known.retain(|(e, w, h, _)| (e, w, h) != (&s.encoder, &s.width, &s.height));
                known.push((s.encoder.clone(), s.width, s.height, step));
            }
        }
        Some((encoder, step))
    }

    /// An encoder whose card should be tested now, in place of the processor.
    pub fn due(&mut self, now: Instant, has_test: impl Fn(&str) -> bool) -> Option<String> {
        let f = self.cpu.iter_mut().find(|f| f.again <= now && has_test(&f.encoder))?;
        f.again = now + Duration::from_secs(3600);
        Some(f.encoder.clone())
    }

    pub fn tested(&mut self, encoder: &str, works: bool) {
        if works {
            self.cpu.retain(|f| f.encoder != encoder);
            known().retain(|(e, ..)| e != encoder);
        } else {
            self.fall(encoder);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sv(text: &str) -> Vec<String> {
        text.split(' ').map(String::from).collect()
    }
    fn one(encoder: &str, sfx: &str, width: u32) -> OnCpu {
        OnCpu { encoder: encoder.into(), from: sv(&format!("-c{sfx} h264_{encoder} -b{sfx} {{kbps:6000}}k")), to: sv(&format!("-c{sfx} libx264 -b{sfx} {{kbps:6000}}k")), width, height: 1080, fps: 60 }
    }
    fn fail<'a>(args: &'a [String], lines: &'a [String], fails: usize) -> Failed<'a> {
        Failed { args, lines, in_memory: false, fails, capture_alone: None, locked: false }
    }
    fn feed(all: &[OnCpu]) -> Vec<String> {
        sv("-filter_complex x -map [v]").into_iter().chain(all.iter().flat_map(|s| s.from.clone())).chain(sv("-g 120 pipe:1")).collect()
    }
    const OTHER_CARD: &str = "[h264_nvenc @ 01] OpenEncodeSessionEx failed: unsupported device (2): (no details)";
    const NO_NVENC: &str = "[h264_nvenc @ 01] No capable devices found";
    const FULL: &str = "[h264_nvenc @ 01] OpenEncodeSessionEx failed: incompatible client key (21): (no details)";

    #[test]
    fn a_card_that_cannot_take_the_capture_gets_it_through_the_memory_and_then_the_processor_does_it() {
        let all = [one("nvenc", ":v", 1111)];
        let (mut ways, args, said) = (Ways::new(&all), feed(&all), [OTHER_CARD.to_string()]);
        assert_eq!(ways.failed(&fail(&args, &said, 1), &all), Some(("nvenc", Step::ThroughMemory)));
        assert!(ways.through_memory("nvenc") && !ways.on_cpu("nvenc"));
        assert_eq!(swap(args.clone(), &all, |e| ways.on_cpu(e)), args);
        assert!(Ways::new(&all).through_memory("nvenc"), "the next stream knows it");
        assert_eq!(ways.failed(&fail(&args, &said, 2), &all), Some(("nvenc", Step::Cpu)));
        let now = swap(args.clone(), &all, |e| ways.on_cpu(e));
        assert_eq!(now, sv("-filter_complex x -map [v] -c:v libx264 -b:v {kbps:6000}k -g 120 pipe:1"));
        assert_eq!((ways.fell(), card_encoders(&now).count()), ("nvenc", 0));
        assert_eq!(ways.failed(&fail(&now, &["x".into()], 3), &all), None, "the processor's own failure is not the card's");
        assert!(Ways::new(&all).on_cpu("nvenc") && !Ways::new(&[one("nvenc", ":v", 1112)]).on_cpu("nvenc"), "another size may work");
        ways.tested("nvenc", true);
        assert!(!ways.on_cpu("nvenc") && !Ways::new(&all).on_cpu("nvenc"));
    }

    #[test]
    fn a_card_without_the_encoder_goes_to_the_processor_at_once() {
        let all = [one("nvenc", ":v", 1200)];
        assert_eq!(Ways::default().failed(&fail(&feed(&all), &[NO_NVENC.into()], 1), &all), Some(("nvenc", Step::Cpu)));
    }

    #[test]
    fn a_plugin_that_names_no_encoder_for_the_processor_gets_the_dark_picture() {
        let all = [one("nvenc", ":v", 1250)];
        let (mut ways, args) = (Ways::default(), feed(&all));
        for fails in 1..5 {
            assert_eq!(ways.failed(&fail(&args, &[NO_NVENC.into()], fails), &[]), None);
        }
        assert!(!ways.on_cpu("nvenc"));
        assert_eq!(ways.failed(&fail(&args, &[NO_NVENC.into()], 1), &all), Some(("nvenc", Step::Cpu)));
        assert_eq!(ways.failed(&fail(&args, &[NO_NVENC.into()], 1), &all), None, "it is on the processor already");
    }

    #[test]
    fn only_the_encoder_that_failed_is_replaced() {
        let all = [one("nvenc", ":v:0", 1300), one("amf", ":v:1", 1300)];
        let (mut ways, args) = (Ways::default(), feed(&all));
        let said = ["[vost#0:1/h264_amf @ 02] Error while opening encoder".to_string()];
        assert_eq!(ways.failed(&Failed { in_memory: true, ..fail(&args, &said, 1) }, &all), Some(("amf", Step::Cpu)));
        let now = swap(args, &all, |e| ways.on_cpu(e)).join(" ");
        assert!(now.contains("-c:v:0 h264_nvenc") && now.contains("-c:v:1 libx264"), "{now}");
    }

    #[test]
    fn what_may_pass_gets_another_try() {
        let all = [one("nvenc", ":v", 1400)];
        let (mut ways, args) = (Ways::default(), feed(&all));
        assert_eq!(ways.failed(&fail(&args, &[FULL.into()], 1), &all), None, "the ffmpeg before it may have held the last session");
        assert_eq!(ways.failed(&fail(&args, &[FULL.into()], 2), &all), Some(("nvenc", Step::Cpu)));
        assert!(!Ways::new(&all).on_cpu("nvenc"), "another program had the sessions, which says nothing about the next stream");
        let mut ways = Ways::default();
        ways.worked(&args);
        assert_eq!(ways.failed(&fail(&args, &[OTHER_CARD.into()], 2), &all), None, "the driver starts anew");
        assert_eq!(ways.failed(&fail(&args, &[OTHER_CARD.into()], 3), &all), Some(("nvenc", Step::ThroughMemory)));
    }

    #[test]
    fn a_failed_capture_is_not_blamed_on_the_encoder() {
        let all = [one("nvenc", ":v", 1500)];
        let (mut ways, args) = (Ways::default(), feed(&all));
        for said in ["[Parsed_ddagrab_0 @ 01] AcquireNextFrame failed: 887a0026", "[Parsed_gfxcapture_0 @ 01] Failed to create the capture item"] {
            assert!(!unclear(&args, &[said.into()]));
            assert_eq!(ways.failed(&fail(&args, &[said.into()], 5), &all), None);
        }
        assert!(unclear(&args, &[]));
        assert_eq!(ways.failed(&fail(&args, &[], 5), &all), None);
        assert_eq!(ways.failed(&Failed { capture_alone: Some(true), locked: true, ..fail(&args, &[], 5) }, &all), None);
        assert_eq!(ways.failed(&Failed { capture_alone: Some(true), ..fail(&args, &[], 5) }, &all), Some(("nvenc", Step::ThroughMemory)));
    }

    #[test]
    fn the_card_is_tested_again_and_each_time_later() {
        let all = [one("nvenc", ":v:1", 1600)];
        let mut ways = Ways::default();
        ways.fall("nvenc");
        let wait = |ways: &Ways| (ways.cpu[0].again - Instant::now()).as_secs() + 1;
        assert_eq!((wait(&ways), ways.due(Instant::now(), |_| true)), (60, None));
        assert_eq!(ways.due(Instant::now() + AGAIN, |e| e == "amf"), None, "nothing uses it now, and it is tested as soon as something does");
        assert_eq!(ways.due(Instant::now() + AGAIN, |_| true).as_deref(), Some("nvenc"));
        assert_eq!(ways.due(Instant::now() + AGAIN, |_| true), None, "one test at a time");
        ways.tested("nvenc", false);
        assert_eq!(wait(&ways), 120);
        assert!(test(&all[0]).join(" ").contains("s=1600x1080:r=60,format=nv12 -frames:v 2 -c:v:0 h264_nvenc -b:v:0 6000k -f null -"), "{:?}", test(&all[0]));
    }
}
