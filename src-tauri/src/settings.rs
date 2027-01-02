use crate::util;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::PathBuf;
#[cfg(not(windows))]
use std::path::Path;
use std::sync::Mutex;
use std::time::Instant;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(default)]
pub struct AppSource {
    pub id: String,
    pub name: String,
    pub exe: String,
    pub on: bool,
    pub gain_db: f32,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct Keybind {
    pub id: String,
    pub ctrl: bool,
    pub shift: bool,
    pub alt: bool,
    pub win: bool,
    pub key: String,
    pub action: String,
    pub seconds: u32,
    pub monitor: i32,
    pub monitor_id: String,
    pub hold_action: String,
    pub hold_seconds: u32,
}

impl Keybind {
    pub fn held(&self) -> Option<Keybind> {
        let can = !self.hold_action.is_empty() && !self.action.starts_with("plugin:");
        can.then(|| Keybind { action: self.hold_action.clone(), seconds: self.hold_seconds, hold_action: String::new(), ..self.clone() })
    }

    pub fn longest_clip(&self) -> Option<u32> {
        let held = self.held();
        [Some(self), held.as_ref()].into_iter().flatten().filter(|k| k.action == "clip").map(|k| k.seconds).max()
    }
}

pub const LOST_MONITOR: i32 = 999;

impl Default for Keybind {
    fn default() -> Self {
        Keybind { id: util::new_id(), ctrl: false, shift: false, alt: false, win: false, key: String::new(), action: "clip".into(), seconds: 30, monitor: -1, monitor_id: String::new(), hold_action: String::new(), hold_seconds: 60 }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
/// One field per setting in blur v2's `.blur-config.cfg`, in the file's own
/// order, with blur's defaults. Left out: `preview` (Glint has no preview
/// window), `detailed filenames` (Glint names the output) and the GUI-only keys.
pub struct BlurSettings {
    pub blur: bool,
    pub amount: f32,
    pub output_fps: u32,
    /// equal | gaussian_sym | vegas | pyramid | gaussian | ascending | descending
    /// | gaussian_reverse, or custom weights such as "1, 2, 3, 2, 1".
    pub weighting: String,
    pub gamma: f32,
    pub interpolate: bool,
    /// A multiplier ("5x") or a frame rate ("480").
    pub interpolated_fps: String,
    /// "svp" | "rife"
    pub interpolation_method: String,
    pub cap_interpolation: bool,
    pub pre_interpolate: bool,
    pub pre_interpolated_fps: String,
    pub deduplicate: bool,
    /// "svp" | "rife" | "old"
    pub deduplicate_method: String,
    /// "h264" | "h265" | "av1" | "vp9"
    pub encode_preset: String,
    pub quality: u32,
    pub copy_dates: bool,
    pub gpu_decoding: bool,
    pub gpu_interpolation: bool,
    pub gpu_encoding: bool,
    /// "nvidia" | "amd" | "intel"
    pub gpu_type: String,
    /// -1 = let blur benchmark and choose.
    pub rife_gpu: i32,
    pub timescale: bool,
    pub input_timescale: f32,
    pub output_timescale: f32,
    pub adjust_audio_pitch: bool,
    pub filters: bool,
    pub brightness: f32,
    pub saturation: f32,
    pub contrast: f32,
    // - advanced (the fields below are written only when this is on)
    pub advanced: bool,
    /// -1 = unlimited.
    pub deduplicate_range: i32,
    pub deduplicate_threshold: f64,
    pub container: String,
    pub ffmpeg_filters: String,
    pub debug: bool,
    pub gaussian_std_dev: f32,
    pub gaussian_mean: f32,
    pub gaussian_bound: String,
    pub svp_preset: String,
    pub svp_algorithm: i32,
    pub block_size: i32,
    pub mask_area: i32,
    pub rife_model: String,
}

impl Default for BlurSettings {
    fn default() -> Self {
        BlurSettings {
            blur: true,
            amount: 1.0,
            output_fps: 60,
            weighting: "equal".into(),
            gamma: 1.0,
            interpolate: true,
            interpolated_fps: "5x".into(),
            interpolation_method: "svp".into(),
            cap_interpolation: true,
            pre_interpolate: false,
            pre_interpolated_fps: "360".into(),
            deduplicate: true,
            deduplicate_method: "svp".into(),
            encode_preset: "h264".into(),
            quality: 16,
            copy_dates: false,
            gpu_decoding: true,
            gpu_interpolation: true,
            gpu_encoding: true,
            gpu_type: "nvidia".into(),
            rife_gpu: -1,
            timescale: false,
            input_timescale: 1.0,
            output_timescale: 1.0,
            adjust_audio_pitch: false,
            filters: false,
            brightness: 1.0,
            saturation: 1.0,
            contrast: 1.0,
            advanced: false,
            deduplicate_range: 2,
            deduplicate_threshold: 0.001,
            container: "mp4".into(),
            ffmpeg_filters: String::new(),
            debug: false,
            gaussian_std_dev: 1.0,
            gaussian_mean: 2.0,
            gaussian_bound: "[0,2]".into(),
            svp_preset: "weak".into(),
            svp_algorithm: 13,
            block_size: 8,
            mask_area: 0,
            rife_model: "rife-v4.26_ensembleFalse".into(),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct ColorPreset {
    pub name: String,
    pub brightness: f32,
    pub contrast: f32,
    pub saturation: f32,
    pub gamma: f32,
    pub sharpness: f32,
    pub temperature: f32,
    pub glow: f32,
}

impl Default for ColorPreset {
    fn default() -> Self {
        ColorPreset { name: String::new(), brightness: 1.0, contrast: 1.0, saturation: 1.0, gamma: 1.0, sharpness: 0.0, temperature: 0.0, glow: 0.0 }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct ThemePreset {
    pub id: String,
    pub name: String,
    pub base: String,
    pub colors: std::collections::BTreeMap<String, String>,
    pub css: String,
    pub tokens: std::collections::BTreeMap<String, String>,
    #[serde(rename = "v")]
    pub schema_version: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(default)]
pub struct UnsavedThemeEdits {
    pub colors: std::collections::BTreeMap<String, String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub css: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base: Option<String>,
}

impl Default for ThemePreset {
    fn default() -> Self {
        ThemePreset { id: String::new(), name: String::new(), base: "glint".into(), colors: Default::default(), css: String::new(), tokens: Default::default(), schema_version: 0 }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(default)]
pub struct CanvasPreset {
    pub id: String,
    pub name: String,
    pub canvas: crate::editor::Canvas,
}

/// Why the settings are only the defaults although settings.json is there. They are not saved over it.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq)]
pub enum Unread {
    #[default]
    No,
    /// What the user then saves in the window takes its place.
    Damaged,
    /// Another program holds it, and it is read again (`Core::read_held`).
    Held,
}

impl Unread {
    fn is_no(&self) -> bool {
        *self == Unread::No
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct Settings {
    /// Never in the file. The window gets it and sends it back with what was made from the defaults.
    #[serde(skip_serializing_if = "Unread::is_no")]
    pub unread: Unread,
    pub clips_dir: String,
    pub game_folders: bool,
    pub clip_name: Vec<crate::naming::NameBlock>,
    pub screenshot_format: String,
    pub clip_format: String,
    pub record_format: String,
    pub record_folder: String,
    pub record_tracks: bool,
    pub rec_button: bool,
    pub screenshot_screen: String,
    pub shot_button: bool,
    pub shot_preview: bool,
    pub clip_details: bool,
    pub card_ext: bool,
    pub css_corners: bool,
    pub monitor: u32,
    pub monitor_id: String,
    pub height: u32,
    pub aspect: String,
    pub fps: u32,
    pub monitor_fps: std::collections::BTreeMap<String, u32>,
    pub monitor_height: std::collections::BTreeMap<String, u32>,
    pub quality: String,
    pub chroma444: bool,
    pub bitrate: u32,
    pub encoder: String,
    pub hw_decode: String,
    pub export_priority: String,
    pub method: String,
    pub buffer: String,
    pub buffer_ram_secs: u32,
    pub buffer_dir: String,
    pub cursor: bool,
    pub capture_light: bool,
    pub clip_press: String,
    pub clip_hold_ms: u32,
    pub gpu_window: bool,
    pub gpu_window_set: bool,
    pub desktop_audio: bool,
    pub mic: bool,
    pub mic_denoise: bool,
    pub mic_mono: bool,
    pub split_audio: bool,
    pub game_audio: bool,
    pub game_desktop_audio: bool,
    pub desktop_gain_db: f32,
    pub mic_gain_db: f32,
    pub game_gain_db: f32,
    pub discord_audio: bool,
    pub discord_gain_db: f32,
    pub app_sources: Vec<AppSource>,
    pub desktop_device: String,
    pub mic_device: String,
    pub capture_mode: String,
    pub game_auto: bool,
    pub game_pick: String,
    pub game_pick_path: String,
    pub game_exes: Vec<String>,
    pub not_game_exes: Vec<String>,
    pub record_on_start: bool,
    pub sound: bool,
    pub sound_name: String,
    pub sound_volume: u32,
    pub sound_file: String,
    pub sound_start: f32,
    pub sound_end: f32,
    pub rec_sound: bool,
    pub shot_sound_name: String,
    pub shot_sound_volume: u32,
    pub shot_sound_file: String,
    pub shot_sound_start: f32,
    pub shot_sound_end: f32,
    pub theme: String,
    pub custom_css: String,
    pub icon_theme: bool,
    pub icon_accent: String,
    pub icon_accent_2: String,
    pub theme_colors: std::collections::BTreeMap<String, String>,
    pub theme_presets: Vec<ThemePreset>,
    pub theme_order: Vec<String>,
    pub theme_preset: String,
    pub theme_edits: std::collections::BTreeMap<String, UnsavedThemeEdits>,
    pub backdrop: String,
    pub folder_colors: std::collections::BTreeMap<String, String>,
    pub folder_icons: std::collections::BTreeMap<String, String>,
    pub card_tags: Vec<String>,
    pub nav_opacity: u32,
    pub update_check: bool,
    pub update_auto: bool,
    pub update_early: bool,
    pub plugins_auto: bool,
    pub polls: bool,
    pub language: String,
    pub blur_parallel: u32,
    pub ui_zoom: u32,
    pub renders_button: String,
    pub color_presets: Vec<ColorPreset>,
    pub show_empty_main: bool,
    pub editor_keys: std::collections::BTreeMap<String, Vec<String>>,
    pub compress_mb: u32,
    pub compress: crate::compress::CompressSettings,
    pub share: crate::share::ShareSettings,
    pub gif: crate::gif::GifOpts,
    pub upscale: crate::upscale::UpscaleOpts,
    pub rules: Vec<crate::rules::Rule>,
    pub rules_after_export: String,
    pub canvas_presets: Vec<CanvasPreset>,
    pub ui_sounds: bool,
    pub ui_sounds_hover: bool,
    pub ui_sounds_volume: u32,
    pub ui_sounds_preset: String,
    pub autostart: bool,
    pub close_to_tray: bool,
    pub game_tray: bool,
    pub ffmpeg_path: String,
    pub blur_path: String,
    pub keybinds: Vec<Keybind>,
    pub blur: BlurSettings,
    pub plugins: serde_json::Map<String, serde_json::Value>,
}

impl Default for Settings {
    fn default() -> Self {
        #[cfg(windows)]
        let videos = PathBuf::from(std::env::var_os("USERPROFILE").unwrap_or_default()).join("Videos").join("Glint");
        #[cfg(not(windows))]
        let videos = crate::plat::user_dir("VIDEOS").join("Glint");
        Settings {
            unread: Unread::No,
            clips_dir: videos.to_string_lossy().into_owned(),
            game_folders: false,
            clip_name: crate::naming::default_blocks(),
            screenshot_format: "png".into(),
            clip_format: "mp4".into(),
            record_format: "mp4".into(),
            record_folder: "Recordings".into(),
            record_tracks: true,
            rec_button: false,
            screenshot_screen: "mouse".into(),
            shot_button: true,
            shot_preview: true,
            clip_details: true,
            card_ext: true,
            css_corners: false,
            monitor: 0,
            monitor_id: String::new(),
            height: 0,
            aspect: "auto".into(),
            fps: 60,
            monitor_fps: Default::default(),
            monitor_height: Default::default(),
            quality: "high".into(),
            chroma444: false,
            bitrate: 0,
            encoder: "auto".into(),
            hw_decode: "off".into(),
            export_priority: "low".into(),
            method: "auto".into(),
            buffer: "mixed".into(),
            buffer_ram_secs: 30,
            buffer_dir: String::new(),
            cursor: true,
            capture_light: false,
            clip_press: "single".into(),
            clip_hold_ms: 500,
            gpu_window: false,
            gpu_window_set: false,
            desktop_audio: true,
            mic: true,
            mic_denoise: false,
            mic_mono: false,
            split_audio: true,
            game_audio: false,
            desktop_device: String::new(),
            mic_device: String::new(),
            capture_mode: "desktop".into(),
            game_auto: true,
            game_pick: String::new(),
            game_pick_path: String::new(),
            game_exes: Vec::new(),
            not_game_exes: Vec::new(),
            record_on_start: true,
            sound: true,
            sound_name: "chirp".into(),
            sound_volume: 40,
            sound_file: String::new(),
            sound_start: 0.0,
            game_desktop_audio: false,
            desktop_gain_db: 0.0,
            mic_gain_db: 0.0,
            game_gain_db: 0.0,
            discord_audio: false,
            discord_gain_db: 0.0,
            app_sources: Vec::new(),
            sound_end: 0.0,
            rec_sound: true,
            shot_sound_name: "same".into(),
            shot_sound_volume: 40,
            shot_sound_file: String::new(),
            shot_sound_start: 0.0,
            shot_sound_end: 0.0,
            theme: "glint".into(),
            custom_css: String::new(),
            icon_theme: false,
            icon_accent: String::new(),
            icon_accent_2: String::new(),
            theme_colors: Default::default(),
            theme_presets: Vec::new(),
            theme_order: Vec::new(),
            theme_preset: String::new(),
            theme_edits: Default::default(),
            backdrop: String::new(),
            folder_colors: Default::default(),
            folder_icons: Default::default(),
            card_tags: Vec::new(),
            nav_opacity: 60,
            update_check: true,
            update_auto: true,
            update_early: false,
            plugins_auto: true,
            polls: true,
            language: "en".into(),
            blur_parallel: 2,
            ui_zoom: 100,
            renders_button: "auto".into(),
            color_presets: Vec::new(),
            show_empty_main: false,
            editor_keys: Default::default(),
            compress_mb: 10,
            compress: Default::default(),
            share: Default::default(),
            gif: Default::default(),
            upscale: Default::default(),
            rules: Vec::new(),
            rules_after_export: String::new(),
            canvas_presets: Vec::new(),
            ui_sounds: false,
            ui_sounds_hover: false,
            ui_sounds_volume: 50,
            ui_sounds_preset: "soft".into(),
            autostart: false,
            close_to_tray: true,
            game_tray: false,
            ffmpeg_path: String::new(),
            blur_path: String::new(),
            keybinds: vec![Keybind { id: "kb-30s".into(), key: "F8".into(), seconds: 30, ..Default::default() }],
            blur: BlurSettings::default(),
            plugins: serde_json::Map::new(),
        }
    }
}

fn own(map: &std::collections::BTreeMap<String, u32>, id: &str) -> Option<u32> {
    if id.is_empty() {
        return None;
    }
    map.iter().find(|(k, _)| k.eq_ignore_ascii_case(id)).map(|(_, v)| *v)
}

static SAVE_FAILED_AT: Mutex<Option<Instant>> = Mutex::new(None);
const SAVE_AGAIN_SECS: u64 = 30;

fn salvage(file: &std::path::Path) -> Option<Settings> {
    let Ok(Value::Object(kept)) = serde_json::from_slice(&std::fs::read(file).ok()?) else { return None };
    let mut all = serde_json::to_value(Settings::default()).ok()?;
    let mut dropped = Vec::new();
    put_fitting(&mut all, "", kept, &mut dropped);
    util::log(&format!("settings: {} has values that do not fit, these are as new: {}", file.display(), dropped.join(", ")));
    serde_json::from_value(all).ok()
}

fn put_fitting(all: &mut Value, path: &str, keys: serde_json::Map<String, Value>, dropped: &mut Vec<String>) {
    for (key, value) in keys {
        let Some(Value::Object(at)) = all.pointer_mut(path) else { return };
        let was = at.insert(key.clone(), value.clone());
        if serde_json::from_value::<Settings>(all.clone()).is_ok() {
            continue;
        }
        let inside = format!("{path}/{}", key.replace('~', "~0").replace('/', "~1"));
        let nested = matches!(was, Some(Value::Object(_)));
        if let Some(Value::Object(at)) = all.pointer_mut(path) {
            match was {
                Some(was) => at.insert(key, was),
                None => at.remove(&key),
            };
        }
        match value {
            Value::Object(keys) if nested => put_fitting(all, &inside, keys, dropped),
            _ => dropped.push(inside),
        }
    }
}

impl Settings {
    fn file() -> PathBuf {
        util::data_dir().join("settings.json")
    }

    pub fn load() -> Self {
        let file = Self::file();
        // Without settings.json the user wants Glint as new, whatever the backup says.
        let (read, unread) = match file.exists().then(|| util::read_pair::<Self>(&file)) {
            None => (None, Unread::No),
            Some(Ok(None)) => match [file.clone(), util::beside(&file, ".bak")].iter().find_map(|f| salvage(f)) {
                Some(s) => (Some(s), Unread::No),
                None => (None, Unread::Damaged),
            },
            Some(Ok(read)) => (read.map(|(s, _, _)| s), Unread::No),
            Some(Err(util::Held)) => (None, Unread::Held),
        };
        let mut s = read.unwrap_or_default();
        s.unread = unread;
        #[cfg(not(windows))]
        if !s.clips_dir.is_empty() && !Path::new(&s.clips_dir).is_absolute() {
            s.clips_dir = crate::plat::home().join(&s.clips_dir).to_string_lossy().into_owned();
        }
        #[cfg(not(windows))]
        {
            s.game_pick = crate::games::exe_key(&s.game_pick);
            for list in [&mut s.game_exes, &mut s.not_game_exes] {
                let mut named: Vec<String> = Vec::new();
                for key in list.iter().map(|e| crate::games::exe_key(e)).filter(|k| !k.is_empty()) {
                    if !named.contains(&key) {
                        named.push(key);
                    }
                }
                *list = named;
            }
        }
        s
    }

    pub fn held() -> bool {
        util::pair_held(&Self::file())
    }

    pub fn save(&self) {
        if self.unread != Unread::No {
            return;
        }
        if let Ok(t) = serde_json::to_string_pretty(self) {
            let saved = util::write_pair(&Self::file(), &t);
            *SAVE_FAILED_AT.lock().unwrap_or_else(|e| e.into_inner()) = (!saved).then(Instant::now);
        }
    }

    pub fn is_due() -> bool {
        SAVE_FAILED_AT.lock().unwrap_or_else(|e| e.into_inner()).is_some()
    }

    pub fn save_due(&self, closing: bool) {
        let tried = *SAVE_FAILED_AT.lock().unwrap_or_else(|e| e.into_inner());
        if tried.is_some_and(|at| closing || at.elapsed().as_secs() >= SAVE_AGAIN_SECS) {
            self.save();
        }
    }

    pub fn clip_ext(&self) -> &'static str {
        if self.clip_format == "mkv" { "mkv" } else { "mp4" }
    }

    pub fn fps_on(&self, id: &str) -> u32 {
        own(&self.monitor_fps, id).unwrap_or(self.fps)
    }

    pub fn height_on(&self, id: &str) -> u32 {
        own(&self.monitor_height, id).unwrap_or(self.height)
    }

    pub fn follow_monitors(&mut self, ids: &[String]) -> (bool, Vec<String>) {
        let at = |id: &str| ids.iter().position(|i| i.eq_ignore_ascii_case(id));
        let (mut keep, mut notes) = (false, Vec::new());
        if self.monitor_id.is_empty() {
            let m = if (self.monitor as usize) < ids.len() { self.monitor } else { 0 };
            if let Some(id) = ids.get(m as usize) {
                self.monitor_id = id.clone();
                keep = true;
            }
        } else {
            match at(&self.monitor_id) {
                Some(i) if i as u32 != self.monitor => {
                    notes.push(format!("the capture monitor is now monitor {i} (was {}): Windows renumbered the monitors", self.monitor));
                    self.monitor = i as u32;
                    keep = true;
                }
                Some(_) => {}
                None if self.monitor != 0 => {
                    notes.push(format!("the capture monitor (was {}) is not connected: the main monitor is used until it is back", self.monitor));
                    self.monitor = 0;
                    keep = true;
                }
                None => {}
            }
        }
        for k in &mut self.keybinds {
            if k.monitor < 0 {
                continue;
            }
            if k.monitor_id.is_empty() {
                if let Some(id) = ids.get(k.monitor as usize) {
                    k.monitor_id = id.clone();
                    keep = true;
                }
                continue;
            }
            match at(&k.monitor_id) {
                Some(i) if i as i32 != k.monitor => {
                    notes.push(format!("keybind {}: its monitor is now monitor {i} (was {})", k.key, k.monitor));
                    k.monitor = i as i32;
                    keep = true;
                }
                Some(_) => {}
                None if k.monitor != LOST_MONITOR => {
                    notes.push(format!("keybind {}: its monitor (was {}) is not connected", k.key, k.monitor));
                    k.monitor = LOST_MONITOR;
                    keep = true;
                }
                None => {}
            }
        }
        (keep, notes)
    }

    pub fn name_monitors(&mut self, old: &Settings, ids: &[String]) {
        if self.monitor != old.monitor || self.monitor_id.is_empty() {
            self.monitor_id = ids.get(self.monitor as usize).cloned().unwrap_or_default();
        }
        for k in &mut self.keybinds {
            let before = old.keybinds.iter().find(|o| o.id == k.id);
            if k.monitor < 0 {
                k.monitor_id.clear();
            } else if before.is_none_or(|o| o.monitor != k.monitor) || k.monitor_id.is_empty() {
                k.monitor_id = ids.get(k.monitor as usize).cloned().unwrap_or_default();
            }
        }
    }

    pub fn max_clip_secs(&self) -> u32 {
        self.keybinds
            .iter()
            .filter_map(Keybind::longest_clip)
            .max()
            .unwrap_or(30)
            .clamp(5, 3600)
    }

    /// A library folder was renamed (`to` = Some) or deleted (None): its color follows it or
    /// goes. Names match ignoring letter case, as folder names do on Windows. True if it had one.
    /// Its icon (`folder_icons`) does the same.
    pub fn carry_folder_color(&mut self, from: &str, to: Option<&str>) -> bool {
        let icon = carry_key(&mut self.folder_icons, from, to);
        carry_key(&mut self.folder_colors, from, to) || icon
    }

    pub fn default_clip_secs(&self) -> u32 {
        self.keybinds
            .iter()
            .filter(|k| k.action == "clip")
            .map(|k| k.seconds)
            .min()
            .unwrap_or(30)
    }
}

fn carry_key(map: &mut std::collections::BTreeMap<String, String>, from: &str, to: Option<&str>) -> bool {
    let Some(key) = map.keys().find(|k| k.to_lowercase() == from.to_lowercase()).cloned() else { return false };
    let v = map.remove(&key).unwrap_or_default();
    if let Some(to) = to {
        map.insert(to.to_string(), v);
    }
    true
}

#[cfg(test)]
mod tests {
    #[test]
    fn clip_details_are_on_for_everyone_who_had_the_old_default() {
        let old: super::Settings = serde_json::from_str(r#"{"viewer_details": false}"#).unwrap();
        assert!(old.clip_details);
    }

    #[test]
    fn clips_are_mp4_until_mkv_is_chosen() {
        let ext = |json: &str| serde_json::from_str::<super::Settings>(json).unwrap().clip_ext();
        assert_eq!(ext(r#"{"record_format": "mkv"}"#), "mp4", "settings from before the choice, and recordings have their own");
        assert_eq!(ext(r#"{"clip_format": "mkv"}"#), "mkv");
        for odd in ["", "MKV ", "avi", "../x"] {
            assert_eq!(super::Settings { clip_format: odd.into(), ..Default::default() }.clip_ext(), "mp4", "{odd:?}");
        }
        assert!(serde_json::to_string(&super::Settings::default()).unwrap().contains(r#""clip_format":"mp4""#));
    }

    #[test]
    fn a_new_clip_format_leaves_the_capture_and_its_buffer_alone() {
        let old = super::Settings::default();
        let new = super::Settings { clip_format: "mkv".into(), ..old.clone() };
        assert!(crate::core::capture_cfgs(&old) == crate::core::capture_cfgs(&new));
        assert!(!crate::capmode::marks_changed(&old, &new));
    }

    #[test]
    fn keybinds_of_2_7_1_load_unchanged_and_it_can_read_the_new_ones() {
        #[derive(serde::Deserialize, Debug, PartialEq)]
        #[serde(default)]
        struct Old {
            id: String,
            key: String,
            action: String,
            seconds: u32,
            monitor: i32,
        }
        impl Default for Old {
            fn default() -> Self {
                Old { id: "new".into(), key: String::new(), action: "clip".into(), seconds: 30, monitor: -1 }
            }
        }
        let old = r#"{"id":"kb-30s","ctrl":false,"shift":true,"alt":false,"win":false,"key":"F9","action":"clip","seconds":45,"monitor":1,"monitor_id":"B"}"#;
        let mut k: super::Keybind = serde_json::from_str(old).unwrap();
        assert_eq!((k.id.as_str(), k.shift, k.key.as_str(), k.seconds, k.monitor), ("kb-30s", true, "F9", 45, 1));
        assert!(k.held().is_none());
        k.hold_action = "record".into();
        let back: Old = serde_json::from_str(&serde_json::to_string(&k).unwrap()).unwrap();
        assert_eq!(back, Old { id: "kb-30s".into(), key: "F9".into(), action: "clip".into(), seconds: 45, monitor: 1 });
    }

    #[test]
    fn the_buffer_is_long_enough_for_a_clip_on_hold() {
        let mut s = super::Settings::default();
        assert_eq!(s.max_clip_secs(), 30);
        s.keybinds[0].hold_action = "clip".into();
        s.keybinds[0].hold_seconds = 300;
        assert_eq!((s.max_clip_secs(), s.default_clip_secs()), (300, 30));
        assert_eq!(crate::core::capture_plan(&s, 1), [(0, 300)]);
        s.keybinds[0].action = "plugin:stream:ptt".into();
        assert!(s.keybinds[0].held().is_none(), "a key that talks while it is down has no second action");
    }

    #[test]
    fn theme_presets_and_unsaved_changes_survive_a_restart() {
        let old: super::Settings = serde_json::from_str(r##"{"theme_presets": [{"id": "tp-1", "name": "Mine", "base": "nord", "colors": {"accent": "#ff0000"}, "css": "a{}"}]}"##).unwrap();
        assert_eq!((old.theme_presets[0].schema_version, old.theme_presets[0].tokens.len(), old.theme_edits.len()), (0, 0, 0));
        let text = r##"{"theme_presets": [{"id": "tp-1", "name": "Mine", "v": 2, "base": "nord", "colors": {}, "css": "a{}", "tokens": {"bg": "#ffffff", "panel": "transparent"}}], "theme_edits": {"glint": {"colors": {"bg": "#101010"}}, "p:tp-1": {"colors": {}, "css": ""}, "nord": {"colors": {}, "base": "b1.solid.101010.ff0000.70.40.135"}}}"##;
        let new: super::Settings = serde_json::from_str(text).unwrap();
        let back = serde_json::to_value(serde_json::from_str::<super::Settings>(&serde_json::to_string(&new).unwrap()).unwrap()).unwrap();
        let want: serde_json::Value = serde_json::from_str(text).unwrap();
        assert_eq!((&back["theme_presets"], &back["theme_edits"]), (&want["theme_presets"], &want["theme_edits"]));
    }

    #[test]
    fn one_value_that_does_not_fit_resets_only_itself() {
        let file = std::env::temp_dir().join(format!("glint-salvage-{}.json", crate::util::new_id()));
        let text = r#"{"clips_dir": "D:\\Clips", "ui_zoom": "big", "from_a_newer_glint": {"a": 1}, "blur": {"quality": "16", "amount": 2.5, "gamma": null}, "keybinds": [{"id": "k", "key": "F9", "seconds": 45}]}"#;
        std::fs::write(&file, text).unwrap();
        let s = super::salvage(&file).unwrap();
        let new = super::Settings::default();
        assert_eq!((s.clips_dir.as_str(), s.ui_zoom, s.blur.amount), ("D:\\Clips", new.ui_zoom, 2.5));
        assert_eq!((s.blur.quality, s.blur.gamma), (new.blur.quality, new.blur.gamma));
        assert_eq!((s.keybinds.len(), s.keybinds[0].seconds), (1, 45));
        for bad in ["", "\0\0\0", "[1]", r#"{"clips_dir": "D:"#] {
            std::fs::write(&file, bad).unwrap();
            assert!(super::salvage(&file).is_none());
        }
        let _ = std::fs::remove_file(&file);
    }

    #[test]
    fn a_keybind_keeps_its_monitor_while_that_is_off() {
        let ids = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let key = super::Keybind { key: "F9".into(), monitor: 1, monitor_id: "B".into(), ..Default::default() };
        let mut now = super::Settings { monitor_id: "A".into(), keybinds: vec![key], ..Default::default() };
        let (keep, notes) = now.follow_monitors(&ids(&["A", "C"]));
        assert_eq!((keep, notes.len(), now.keybinds[0].monitor), (true, 1, super::LOST_MONITOR));
        assert_eq!(now.follow_monitors(&ids(&["A", "C"])), (false, vec![]));
        let mut sent = super::Settings { ui_zoom: 130, ..now.clone() };
        sent.name_monitors(&now, &ids(&["A", "C"]));
        sent.follow_monitors(&ids(&["A", "B", "C"]));
        assert_eq!((sent.keybinds[0].monitor, sent.keybinds[0].monitor_id.as_str()), (1, "B"));
    }
}
