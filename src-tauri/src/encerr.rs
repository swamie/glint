/// ffmpeg's closing lines, which only say that something earlier failed.
pub fn generic(text: &str) -> bool {
    const GENERIC: [&str; 10] = [
        "Nothing was written into output file",
        "Conversion failed",
        "Terminating thread with return code",
        "Task finished with error code",
        "Error sending frames to consumers",
        "Could not open encoder before EOF",
        "Error while filtering",
        "Error opening output files",
        "Error while processing the decoded data",
        "exiting with exit code",
    ];
    GENERIC.iter().any(|g| text.contains(g))
}

fn tag(text: &str) -> &str {
    let Some(rest) = text.strip_prefix('[') else { return "" };
    rest.split([' ', ']']).next().unwrap_or("")
}

/// ffmpeg's own streams and files (`out#0`, `vost#0:0/…`, `vf#0:0`, `fc#0`): their lines repeat what
/// a component said before them.
fn plumbing(tag: &str) -> bool {
    tag.contains('#')
}

pub fn telling(lines: &[String]) -> String {
    if let Some(l) = lines.iter().find(|l| known(l)) {
        return l.clone();
    }
    if let Some(l) = lines.iter().find(|l| !generic(l) && !tag(l).is_empty() && !plumbing(tag(l))) {
        return l.clone();
    }
    if let Some(l) = lines.iter().find(|l| !generic(l)) {
        return l.clone();
    }
    lines.last().cloned().unwrap_or_default()
}

/// ffmpeg 9 asks for NVENC 13.1, which came with NVIDIA driver 610; the drivers for GeForce GTX 900 and 10
/// cards end before that.
pub const OUR_NVENC: (u32, u32) = (13, 0);
const OUR_DRIVER: &str = "570";
const NEXT_DRIVER: &str = "610";
/// The last NVENC that the drivers for GeForce GTX 600 and 700 cards have.
const KEPLER_NVENC: (u32, u32) = (11, 1);

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Fetch {
    ByItself,
    ByHand,
    Never,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum NvencFix {
    OurFfmpeg,
    Driver,
    Nothing,
}

fn number_after(text: &str, label: &str) -> Option<(u32, u32)> {
    let word = text.split_once(label)?.1.split_whitespace().next()?;
    let (major, minor) = word.split_once('.')?;
    Some((major.parse().ok()?, minor.trim_end_matches(|c: char| !c.is_ascii_digit()).parse().ok()?))
}

pub fn nvenc_versions(text: &str) -> Option<((u32, u32), (u32, u32))> {
    let t = text.to_lowercase();
    let t = t.split_once("required nvenc api version")?.1;
    Some((number_after(t, "required:")?, number_after(t, "found:")?))
}

pub fn nvenc_fix(text: &str, fetch: Fetch) -> NvencFix {
    match nvenc_versions(text) {
        Some((need, has)) if need > has => match fetch {
            Fetch::Never if need > OUR_NVENC => NvencFix::Nothing,
            _ if has < OUR_NVENC => NvencFix::Driver,
            _ => NvencFix::OurFfmpeg,
        },
        _ => NvencFix::Nothing,
    }
}

pub const NOTE: &str = "{card} could not start: {why}. Glint records with {using} instead.";
const FITS_BY_ITSELF: &str = "this ffmpeg needs a newer NVIDIA driver than this PC has. Glint installs an ffmpeg that fits by itself while no game, recording or export is running";
const FITS_BY_HAND: &str = "this ffmpeg needs a newer NVIDIA driver than this PC has. Install ffmpeg again under Settings → Components to get one that fits";
const FITS_NEVER: &str = "this ffmpeg needs NVIDIA driver {n} or newer, which GeForce GTX 900 and 10 cards do not get";
const OLD_DRIVER: &str = "the NVIDIA driver is too old. Update it to version {n} or newer (the NVIDIA app or nvidia.com), then restart Glint";
const OLD_CARD: &str = "the NVIDIA driver is too old: version {n} or newer is needed. GeForce GTX 600 and most GTX 700 cards do not get it. For any other card, update the driver (the NVIDIA app or nvidia.com), then restart Glint";
const NVIDIA_LIBRARY: &str = "the NVIDIA driver's encoder library could not be loaded. Reinstall the NVIDIA driver (clean install), then restart Glint";
const NO_NVIDIA: &str = "ffmpeg found no NVIDIA card that can encode. Check that the monitor cable is in the NVIDIA card and the driver is installed";
const TOO_MANY: &str = "the NVIDIA card refused another encoding session (too many recordings or streams at once, for example OBS, Discord or the NVIDIA overlay). Close one and restart Glint";
const REFUSED: &str = "the NVIDIA card refused to start an encoding session. Update the NVIDIA driver, then restart Glint";
const NO_H264: &str = "this NVIDIA card cannot encode H.264";
const NO_AMF: &str = "the AMD driver's encoder (AMF) could not be loaded. Update the AMD driver, then restart Glint";
const NO_QSV: &str = "the Intel graphics may be turned off in the BIOS, or its driver is missing";

const NO_REASON: &str = "ffmpeg gave no reason";

fn old_driver(text: &str, fetch: Fetch) -> (&'static str, &'static str) {
    let versions = nvenc_versions(text);
    match nvenc_fix(text, fetch) {
        NvencFix::OurFfmpeg => (if fetch == Fetch::ByItself { FITS_BY_ITSELF } else { FITS_BY_HAND }, ""),
        NvencFix::Nothing if versions.is_some() => (FITS_NEVER, NEXT_DRIVER),
        _ if versions.is_some_and(|(_, has)| has <= KEPLER_NVENC) => (OLD_CARD, OUR_DRIVER),
        _ => (OLD_DRIVER, OUR_DRIVER),
    }
}

fn meaning(text: &str, fetch: Fetch) -> Option<(&'static str, &'static str)> {
    let t = text.to_lowercase();
    if t.contains("driver does not support the required nvenc api version") || t.contains("minimum required nvidia driver for nvenc") {
        return Some(old_driver(text, fetch));
    }
    let plain = if t.contains("cannot load nvencodeapi") || t.contains("cannot load nvcuda") || t.contains("cannot load libnvidia-encode") {
        NVIDIA_LIBRARY
    } else if t.contains("no capable devices found") || t.contains("no nvenc capable devices found") {
        NO_NVIDIA
    } else if t.contains("openencodesessionex failed") {
        if t.contains("out of memory") || t.contains("incompatible client key") || t.contains("(10)") { TOO_MANY } else { REFUSED }
    } else if t.contains("codec not supported") && t.contains("nvenc") {
        NO_H264
    } else if t.contains("dll amfrt64.dll failed to open") || (t.contains("amf failed to initialise") || t.contains("amf failed to initialize")) && !t.contains("on the given") {
        NO_AMF
    } else if t.contains("h264_qsv") && (t.contains("error initializing an internal mfx session") || t.contains("error creating a mfx session") || t.contains("unsupported")) {
        NO_QSV
    } else {
        return None;
    };
    Some((plain, ""))
}

fn known(text: &str) -> bool {
    meaning(text, Fetch::Never).is_some()
}

pub fn reason(lang: &str, text: &str, fetch: Fetch) -> Option<String> {
    meaning(text, fetch).map(|(why, n)| crate::lang::tr(lang, why).replace("{n}", n))
}

pub fn note(lang: &str, card: &str, text: &str, fetch: Fetch, using: &str) -> String {
    let using = crate::lang::tr(lang, using);
    let why = reason(lang, text, fetch).unwrap_or_else(|| if text.is_empty() { crate::lang::tr(lang, NO_REASON).to_string() } else { text.to_string() });
    crate::lang::tr(lang, NOTE).replace("{card}", card).replace("{using}", using).replace("{why}", &why)
}

/// The card's sessions are all taken, for now.
pub fn too_many(text: &str) -> bool {
    matches!(meaning(text, Fetch::Never), Some((TOO_MANY, _)))
}

pub fn unusable(text: &str) -> bool {
    known(text) && !text.to_lowercase().contains("openencodesessionex")
}

pub struct Failure<'a> {
    pub encoder: &'a str,
    pub lines: &'a [String],
    pub capture_alone: Option<bool>,
    pub through_memory: bool,
    pub locked: bool,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Step {
    SameEncoder,
    ThroughMemory,
    Cpu,
}

fn names_capture(line: &str) -> bool {
    line.contains("gfxcapture") || line.contains("ddagrab")
}

/// Desktop Duplication will not work from this process: Windows runs it on the other of two graphics cards. A locked
/// screen or a permission prompt ("access denied") passes by itself.
pub fn duplication_refused(lines: &[String]) -> bool {
    lines.iter().map(|l| l.to_lowercase()).any(|l| l.contains("ddagrab") && (l.contains("selected output not supported") || l.contains("failed to enumerate dxgi output")))
}

/// An encoder opens at the first picture, so an error that names it means that the capture works.
/// AMF and Quick Sync also fail earlier, in ffmpeg's device and mapping parts.
fn names_encoder(encoder: &str, line: &str) -> bool {
    let words: &[&str] = match encoder {
        "nvenc" => &["_nvenc"],
        "amf" => &["amf"],
        "qsv" => &["qsv", "mfx", "hwmap"],
        _ => &[],
    };
    line.contains("vost#") || line.contains("encoder") || words.iter().any(|w| line.contains(w))
}

pub fn unclear(encoder: &str, lines: &[String]) -> bool {
    let line = telling(lines);
    let low = line.to_lowercase();
    encoder != "x264" && (line.is_empty() || generic(&line) || !(names_capture(&low) || names_encoder(encoder, &low)))
}

pub fn next_step(f: &Failure) -> Step {
    let line = telling(f.lines).to_lowercase();
    let encoder_failed = if unclear(f.encoder, f.lines) { f.capture_alone == Some(true) && !f.locked } else { !names_capture(&line) };
    if f.encoder == "x264" || !encoder_failed {
        return Step::SameEncoder;
    }
    if f.through_memory || unusable(&line) { Step::Cpu } else { Step::ThroughMemory }
}

/// The NVIDIA driver version as NVIDIA writes it ("560.94") out of the one Windows keeps
/// ("32.0.15.6094"): the last five digits of the last two parts. Other vendors' as given.
pub fn nvidia_version(windows: &str) -> Option<String> {
    let parts: Vec<&str> = windows.split('.').collect();
    if parts.len() != 4 || !parts.iter().all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit())) {
        return None;
    }
    let digits = format!("{}{:0>4}", parts[2], parts[3]);
    if digits.len() < 5 {
        return None;
    }
    let last = &digits[digits.len() - 5..];
    Some(format!("{}.{}", &last[..3], &last[3..]))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lines(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    const PC_LINES: [&str; 9] = [
        "[h264_nvenc @ 000001] Driver does not support the required nvenc API version. Required: 13.1 Found: 12.2",
        "[h264_nvenc @ 000001] The minimum required Nvidia driver for nvenc is 610.00 or newer",
        "[vost#0:0/h264_nvenc @ 000002] Error while opening encoder - maybe incorrect parameters such as bit_rate, rate, width or height.",
        "[vf#0:0 @ 000003] Error sending frames to consumers: Function not implemented",
        "[vf#0:0 @ 000003] Task finished with error code: -40 (Function not implemented)",
        "[vf#0:0 @ 000003] Terminating thread with return code -40 (Function not implemented)",
        "[vost#0:0/h264_nvenc @ 000002] Could not open encoder before EOF",
        "[vost#0:0/h264_nvenc @ 000002] Task finished with error code: -22 (Invalid argument)",
        "[out#0/mpegts @ 0000016123cd4b00] Nothing was written into output file, because at least one of its streams received no packets.",
    ];

    #[test]
    fn picks_the_driver_line_not_the_closing_one() {
        let l = lines(&PC_LINES);
        let t = telling(&l);
        assert!(t.contains("Driver does not support"), "{t}");
        assert!(t.contains("h264_nvenc"), "the step-down needs the encoder's name: {t}");
    }

    const DRIVER_551: &str = "[h264_nvenc @ 0000020da3a00880] Driver does not support the required nvenc API version. Required: 13.1 Found: 12.2";
    const DRIVER_582: &str = "[h264_nvenc @ 00000214d005c5c0] Driver does not support the required nvenc API version. Required: 13.1 Found: 13.0";

    fn why(text: &str, fetch: Fetch) -> String {
        reason("en", text, fetch).unwrap()
    }

    #[test]
    fn an_old_driver_has_to_be_updated_whoever_installed_ffmpeg() {
        for fetch in [Fetch::ByItself, Fetch::ByHand] {
            assert_eq!(nvenc_fix(DRIVER_551, fetch), NvencFix::Driver);
            let r = why(DRIVER_551, fetch);
            assert!(r.contains("Update it to version 570 or newer"), "{r}");
        }
        let joined = lines(&PC_LINES).join("\n");
        assert_eq!(nvenc_fix(&joined, Fetch::ByItself), NvencFix::Driver);
        assert!(why(&joined, Fetch::ByItself).contains("570"), "ffmpeg 9's own 610 is not what Glint's ffmpeg needs");
        assert!(unusable(&joined));
    }

    #[test]
    fn a_driver_that_fits_our_ffmpeg_is_never_told_to_update() {
        for (fetch, says) in [(Fetch::ByItself, "installs an ffmpeg that fits by itself"), (Fetch::ByHand, "Install ffmpeg again under Settings")] {
            assert_eq!(nvenc_fix(DRIVER_582, fetch), NvencFix::OurFfmpeg);
            let r = why(DRIVER_582, fetch);
            assert!(r.contains(says) && !r.to_lowercase().contains("update"), "{r}");
        }
    }

    #[test]
    fn where_ffmpeg_cannot_change_the_text_says_which_driver_it_needs() {
        for line in [DRIVER_551, DRIVER_582] {
            assert_eq!(nvenc_fix(line, Fetch::Never), NvencFix::Nothing);
            let r = why(line, Fetch::Never);
            assert!(r.contains("610") && r.contains("GTX 900 and 10 cards do not get") && !r.to_lowercase().contains("update"), "{r}");
        }
        let packed = "[h264_nvenc @ 01] Driver does not support the required nvenc API version. Required: 13.0 Found: 12.2";
        assert_eq!(nvenc_fix(packed, Fetch::Never), NvencFix::Driver);
        assert!(why(packed, Fetch::Never).contains("570"));
    }

    #[test]
    fn cards_that_never_get_the_driver_are_named() {
        let r = why("[h264_nvenc @ 01] Driver does not support the required nvenc API version. Required: 13.1 Found: 11.1", Fetch::ByItself);
        assert!(r.contains("570") && r.contains("GTX 600 and most GTX 700 cards do not get it"), "{r}");
    }

    #[test]
    fn other_errors_do_not_ask_for_another_ffmpeg() {
        for text in [
            "",
            "[h264_nvenc @ 01] OpenEncodeSessionEx failed: incompatible client key (21): (no details)",
            "[h264_nvenc @ 01] Cannot load nvEncodeAPI64.dll",
            "[h264_nvenc @ 01] Driver does not support the required nvenc API version. Required: 13.0 Found: 13.0",
            "[h264_nvenc @ 01] Driver does not support the required nvenc API version. Required: ? Found:",
            "[AMF @ 000001b4bb974e00] DLL amfrt64.dll failed to open",
            "[h264_qsv @ 000001d77412a040] Error creating a MFX session: -9.",
            "Required: 13.1 Found: 13.0",
        ] {
            assert_eq!(nvenc_fix(text, Fetch::ByItself), NvencFix::Nothing, "{text}");
        }
    }

    #[test]
    fn the_note_is_whole_in_every_language() {
        let en = note("en", "NVIDIA NVENC", DRIVER_582, Fetch::ByItself, "x264 on the CPU");
        assert_eq!(en, "NVIDIA NVENC could not start: this ffmpeg needs a newer NVIDIA driver than this PC has. Glint installs an ffmpeg that fits by itself while no game, recording or export is running. Glint records with x264 on the CPU instead.");
        let texts = [FITS_BY_ITSELF, FITS_BY_HAND, FITS_NEVER, OLD_DRIVER, OLD_CARD, NVIDIA_LIBRARY, NO_NVIDIA, TOO_MANY, REFUSED, NO_H264, NO_AMF, NO_QSV, NO_REASON, NOTE, "x264 on the CPU"];
        for lang in ["ko", "el"] {
            for text in texts {
                let to = crate::lang::tr(lang, text);
                assert_ne!(to, text, "{lang}");
                for mark in ["{n}", "{card}", "{why}", "{using}"] {
                    assert_eq!(to.contains(mark), text.contains(mark), "{lang} {mark}: {to}");
                }
            }
            let n = note(lang, "NVIDIA NVENC", DRIVER_551, Fetch::ByItself, "x264 on the CPU");
            assert!(n.contains("NVIDIA NVENC") && n.contains("570") && !n.contains('{'), "{n}");
        }
        assert!(note("en", "AMD AMF", "", Fetch::Never, "x264 on the CPU").starts_with("AMD AMF could not start: ffmpeg gave no reason. "));
        assert!(note("en", "AMD AMF", "[h264_amf @ 01] encoder->Init() failed with error 18", Fetch::Never, "x264 on the CPU").contains("Init() failed with error 18"));
    }

    #[test]
    fn a_component_line_beats_plumbing() {
        let l = lines(&[
            "[ddagrab @ 0001] Failed to create D3D11 device",
            "[vf#0:0 @ 0002] Error sending frames to consumers: Invalid argument",
            "[out#0/mpegts @ 0003] Nothing was written into output file, because at least one of its streams received no packets.",
        ]);
        assert_eq!(telling(&l), l[0]);
        assert!(!known(&l[0]));
    }

    #[test]
    fn only_closing_lines_keep_the_last() {
        let l = lines(&["[out#0/mpegts @ 0003] Nothing was written into output file, because at least one of its streams received no packets."]);
        assert_eq!(telling(&l), l[0]);
        assert_eq!(telling(&[]), "");
    }

    #[test]
    fn busy_card_is_not_unusable() {
        let t = "[h264_nvenc @ 01] OpenEncodeSessionEx failed: incompatible client key (21): (no details)";
        assert!(why(t, Fetch::ByItself).contains("refused another encoding session"));
        assert!(!unusable(t));
    }

    const ENDING: [&str; 3] = [
        "[fc#0 @ 0x5c92628efc80] Task finished with error code: -22 (Invalid argument)",
        "[vost#0:0/h264_X @ 0x5c92628f28c0] [enc:h264_X @ 0x5c92628f2e00] Could not open encoder before EOF",
        "[out#0/mpegts @ 0x5c92628f0ec0] Nothing was written into output file, because at least one of its streams received no packets.",
    ];
    const OPENING: &str = "[vost#0:0/h264_X @ 1] [enc:h264_X @ 2] Error while opening encoder - maybe incorrect parameters such as bit_rate, rate, width or height.";

    fn failed(encoder: &str, first: &[&str], through_memory: bool, capture_alone: Option<bool>, locked: bool) -> (bool, Step) {
        let l: Vec<String> = first.iter().chain(&ENDING).map(|s| s.replace("h264_X", &format!("h264_{encoder}"))).collect();
        (unclear(encoder, &l), next_step(&Failure { encoder, lines: &l, capture_alone, through_memory, locked }))
    }

    #[test]
    fn errors_that_name_the_encoder_need_no_test_of_the_capture() {
        use Step::{Cpu, ThroughMemory};
        let table: [(&str, &[&str], Step); 15] = [
            ("amf", &["[AVHWDeviceContext @ 1] AMF via D3D11 is not supported on the given device.", "[h264_amf @ 1] Failed to create derived AMF device context: No such device", OPENING], ThroughMemory),
            ("amf", &["[AVHWDeviceContext @ 1] AMF failed to initialise on the given D3D11 device: 4.", "[h264_amf @ 1] Failed to create derived AMF device context: No such device", OPENING], ThroughMemory),
            ("amf", &["[h264_amf @ 1] encoder->Init() failed with error 18", OPENING], ThroughMemory),
            ("amf", &["[AVHWDeviceContext @ 1] DLL amfrt64.dll failed to open", "[h264_amf @ 1] Failed to create derived AMF device context: Unknown error occurred", OPENING], Cpu),
            ("amf", &["[AMF @ 000001b4bb974e00] DLL amfrt64.dll failed to open", OPENING], Cpu),
            ("qsv", &["[AVHWDeviceContext @ 1] Error creating a MFX session: -9.", "[Parsed_hwmap_2 @ 1] Failed to created derived device context: -1313558101.", "[fc#0 @ 1] Error configuring filter graph: Invalid argument"], ThroughMemory),
            ("qsv", &["[Parsed_hwmap_2 @ 1] Failed to created derived device context: -1313558101.", "[fc#0 @ 1] Error configuring filter graph: Invalid argument"], ThroughMemory),
            ("qsv", &["[Parsed_hwmap_2 @ 0x78cf2c0029c0] Mapping requires a hardware context (a device, or frames on input).", "[Parsed_hwmap_2 @ 0x78cf2c0029c0] Failed to configure output pad on Parsed_hwmap_2", "[fc#0 @ 0x5c92628efc80] Error configuring filter graph: Invalid argument"], ThroughMemory),
            ("qsv", &["[h264_qsv @ 0x5c004545d640] Error creating a MFX session: -9.", OPENING], Cpu),
            ("qsv", &["[h264_qsv @ 1] Error initializing an internal MFX session: unsupported (-3)", OPENING], Cpu),
            ("nvenc", &[DRIVER_551, OPENING], Cpu),
            ("nvenc", &[DRIVER_582, OPENING], Cpu),
            ("nvenc", &["[h264_nvenc @ 01] Cannot load nvEncodeAPI64.dll", OPENING], Cpu),
            ("nvenc", &["[h264_nvenc @ 01] OpenEncodeSessionEx failed: incompatible client key (21): (no details)", OPENING], ThroughMemory),
            ("nvenc", &[OPENING], ThroughMemory),
        ];
        for (encoder, first, step) in table {
            for alone in [None, Some(true), Some(false)] {
                assert_eq!(failed(encoder, first, false, alone, false), (false, step), "{encoder} {}", first[0]);
                assert_eq!(failed(encoder, first, true, alone, false), (false, Cpu), "through memory: {encoder} {}", first[0]);
            }
        }
    }

    #[test]
    fn an_error_nobody_knows_is_decided_by_the_capture_alone() {
        let unknown: [&[&str]; 5] = [
            &[],
            &["[AVHWDeviceContext @ 1] Something a later ffmpeg says"],
            &["[AVHWDeviceContext @ 1] Failed to create Direct3D device (887a0004)"],
            &["[fc#0 @ 1] Error configuring filter graph: Invalid argument"],
            &["Error : Generic error in an external library"],
        ];
        for encoder in ["amf", "qsv", "nvenc"] {
            for first in unknown {
                let step = |memory, alone| failed(encoder, first, memory, alone, false);
                assert_eq!(step(false, Some(true)), (true, Step::ThroughMemory), "{encoder} {first:?}");
                assert_eq!(step(true, Some(true)), (true, Step::Cpu), "{encoder} {first:?}");
                assert_eq!(step(false, Some(false)), (true, Step::SameEncoder), "{encoder} {first:?}");
                assert_eq!(step(true, None), (true, Step::SameEncoder), "{encoder} {first:?}");
            }
        }
        let silent = Failure { encoder: "amf", lines: &[], capture_alone: Some(true), through_memory: false, locked: false };
        assert_eq!((unclear("amf", &[]), next_step(&silent)), (true, Step::ThroughMemory), "ffmpeg died without a word");
    }

    #[test]
    fn a_locked_or_sleeping_screen_never_leads_to_the_cpu() {
        let screen: [&[&str]; 4] = [
            &["[Parsed_ddagrab_0 @ 000001cc97c1ad80] Desktop duplication access denied", "[fc#0 @ 1] Error configuring filter graph: Permission denied"],
            &["[Parsed_ddagrab_0 @ 1] AcquireNextFrame failed: 887a0026"],
            &["[ddagrab @ 0001] Failed to create D3D11 device"],
            &["[Parsed_gfxcapture_0 @ 1] Failed to create capture item"],
        ];
        for encoder in ["nvenc", "amf", "qsv", "x264"] {
            for memory in [false, true] {
                for locked in [false, true] {
                    for first in screen {
                        for alone in [None, Some(true), Some(false)] {
                            assert_eq!(failed(encoder, first, memory, alone, locked), (false, Step::SameEncoder), "{encoder} {first:?}");
                        }
                    }
                }
                for alone in [None, Some(true), Some(false)] {
                    assert_eq!(failed(encoder, &[], memory, alone, true).1, Step::SameEncoder, "locked, and unlocked before the test: {encoder}");
                }
                assert_eq!(failed(encoder, &[], memory, Some(false), false).1, Step::SameEncoder, "asleep: {encoder}");
            }
        }
    }

    #[test]
    fn a_card_that_refuses_the_duplication_is_told_from_a_locked_screen() {
        let refused = |l: &str| duplication_refused(&[l.to_string(), "[fc#0 @ 1] Error configuring filter graph: Function not implemented".into()]);
        assert!(refused("[Parsed_ddagrab_0 @ 000001cc97c1ad80] Selected output not supported") && refused("[Parsed_ddagrab_0 @ 1] Failed to enumerate DXGI output 1"));
        assert!(!refused("[Parsed_ddagrab_0 @ 1] Desktop duplication access denied") && !refused("[Parsed_ddagrab_0 @ 1] AcquireNextFrame failed: 887a0026"));
        assert!(!refused("[Parsed_ddagrab_0 @ 1] Too many open duplication sessions") && !refused("[h264_amf @ 1] Selected output not supported") && !duplication_refused(&[]));
    }

    #[test]
    fn x264_has_nothing_to_step_down_to() {
        for alone in [None, Some(true), Some(false)] {
            assert_eq!(failed("x264", &["[libx264 @ 1] malloc of size 9 failed", OPENING], false, alone, false), (false, Step::SameEncoder));
        }
    }

    #[test]
    fn intel_graphics_that_are_off_get_their_reason() {
        let n = note("en", "Intel Quick Sync", "[h264_qsv @ 000001d77412a040] Error creating a MFX session: -9.", Fetch::Never, "x264 on the CPU");
        assert_eq!(n, "Intel Quick Sync could not start: the Intel graphics may be turned off in the BIOS, or its driver is missing. Glint records with x264 on the CPU instead.");
    }

    #[test]
    fn nvidia_versions() {
        assert_eq!(nvidia_version("32.0.15.6094").as_deref(), Some("560.94"));
        assert_eq!(nvidia_version("32.0.16.1062").as_deref(), Some("610.62"));
        assert_eq!(nvidia_version("31.0.15.3623").as_deref(), Some("536.23"));
        assert_eq!(nvidia_version("garbage"), None);
    }
}
