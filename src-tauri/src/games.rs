use crate::gamedetect::{denied, HELPER_WORDS};
use crate::util;
use crate::win;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

pub const DESKTOP: &str = "Desktop";

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Game {
    pub name: String,
    pub exe: String,
    pub icon: String,
    pub custom_icon: bool,
}

const KNOWN: &[(&str, &str)] = &[
    ("valorant-win64-shipping", "Valorant"),
    ("valorant", "Valorant"),
    ("fortniteclient-win64-shipping", "Fortnite"),
    ("robloxplayerbeta", "Roblox"),
    ("osu!", "osu!"),
    ("league of legends", "League of Legends"),
    ("cs2", "Counter-Strike 2"),
    ("r5apex", "Apex Legends"),
    ("r5apex_dx12", "Apex Legends"),
    ("overwatch", "Overwatch"),
    ("deadlock", "Deadlock"),
    ("project8", "Deadlock"),
    ("albion-online", "Albion Online"),
    ("gta5", "Grand Theft Auto V"),
    ("gta5_enhanced", "Grand Theft Auto V"),
    ("rocketleague", "Rocket League"),
    ("rainbowsix", "Rainbow Six Siege"),
    ("rainbowsix_vulkan", "Rainbow Six Siege"),
    ("eldenring", "Elden Ring"),
    ("minecraft.windows", "Minecraft"),
    ("dota2", "Dota 2"),
    ("destiny2", "Destiny 2"),
    ("cod", "Call of Duty"),
    ("tslgame", "PUBG"),
    ("rustclient", "Rust"),
    ("escapefromtarkov", "Escape from Tarkov"),
    ("helldivers2", "Helldivers 2"),
    ("marvel-win64-shipping", "Marvel Rivals"),
    ("discovery", "THE FINALS"),
    ("pioneergame", "ARC Raiders"),
    ("genshinimpact", "Genshin Impact"),
    ("starrail", "Honkai: Star Rail"),
    ("zenlesszonezero", "Zenless Zone Zero"),
    ("wow", "World of Warcraft"),
    ("hearthstone", "Hearthstone"),
    ("ffxiv_dx11", "Final Fantasy XIV"),
    ("warframe.x64", "Warframe"),
    ("pathofexile", "Path of Exile"),
    ("pathofexile_x64", "Path of Exile"),
    ("pathofexilesteam", "Path of Exile"),
];

/// Names that mean "no game", wherever they come from: other clippers file their desktop
/// captures under these, and NVIDIA names a clip after whatever app was in front.
const NOT_GAME_NAMES: &[&str] = &[
    "desktop", "screen recording", "screen capture", "screen", "desktop recording", "base profile", "windows", "explorer", "windows explorer",
    "file explorer", "expressvpn", "nordvpn", "proton vpn", "protonvpn", "surfshark", "google chrome", "chrome", "microsoft edge", "edge", "firefox",
    "mozilla firefox", "opera", "opera gx", "brave", "discord", "spotify", "steam", "epic games launcher", "battle.net", "riot client", "ea app",
    "ubisoft connect", "xbox", "medal", "medal.tv", "obs studio", "obs", "nvidia app", "geforce experience", "nvidia geforce experience",
    "visual studio code", "notepad", "task manager", "settings", "photos", "vlc media player", "vlc", "minecraft launcher", "lunar client launcher",
];

/// One game, several names: the name on the left (lower case) is filed under the name on the right.
/// Minecraft's many faces come first: imports from other clippers name it after the client or after Java.
const ALIASES: &[(&str, &str)] = &[
    ("minecraft java edition", "Minecraft"), ("minecraft: java edition", "Minecraft"), ("minecraft java", "Minecraft"), ("minecraft bedrock", "Minecraft"),
    ("minecraft for windows", "Minecraft"), ("minecraft windows 10 edition", "Minecraft"), ("lunar client", "Minecraft"), ("lunarclient", "Minecraft"),
    ("badlion client", "Minecraft"), ("badlion minecraft client", "Minecraft"), ("feather client", "Minecraft"), ("labymod", "Minecraft"),
    ("javaw", "Minecraft"), ("java", "Minecraft"), ("java(tm) platform se binary", "Minecraft"), ("openjdk platform binary", "Minecraft"),
    ("overwatch 2", "Overwatch"), ("overwatch®", "Overwatch"), ("valorant", "Valorant"), ("cs2", "Counter-Strike 2"), ("counter-strike 2", "Counter-Strike 2"),
    ("counter strike 2", "Counter-Strike 2"), ("league of legends (tm) client", "League of Legends"), ("lol", "League of Legends"),
    ("tom clancy's rainbow six siege", "Rainbow Six Siege"), ("rainbow six siege x", "Rainbow Six Siege"), ("gta v", "Grand Theft Auto V"),
    ("gta 5", "Grand Theft Auto V"), ("grand theft auto v enhanced", "Grand Theft Auto V"), ("fortnite", "Fortnite"), ("roblox", "Roblox"),
    ("apex legends", "Apex Legends"), ("playerunknown's battlegrounds", "PUBG"), ("pubg: battlegrounds", "PUBG"), ("the finals", "THE FINALS"),
    ("rocket league", "Rocket League"), ("osu!lazer", "osu!"), ("osu", "osu!"), ("risk of rain 2", "Risk of Rain 2"), ("deadlock", "Deadlock"),
];

pub fn canonical(name: &str) -> String {
    let trimmed = name.trim();
    let lower = trimmed.to_lowercase();
    if lower.starts_with("minecraft") && !["dungeons", "legends", "story mode", "launcher"].iter().any(|k| lower.contains(k)) {
        return "Minecraft".into();
    }
    if (lower.starts_with("lunar client") || lower.starts_with("badlion")) && !lower.contains("launcher") {
        return "Minecraft".into();
    }
    if let Some((_, to)) = ALIASES.iter().find(|(from, _)| *from == lower) {
        return to.to_string();
    }
    if trimmed.is_empty() || NOT_GAME_NAMES.contains(&lower.as_str()) {
        return DESKTOP.into();
    }
    trimmed.to_string()
}

/// `canonical` for a name made from a program or a folder, which can be a program that is no game.
pub fn found_name(name: &str) -> String {
    let name = canonical(name);
    if denied(&name.to_lowercase()).is_some() { DESKTOP.into() } else { name }
}

const EDITION_WORDS: &[&str] = &[
    "standard", "deluxe", "gold", "ultimate", "definitive", "complete", "goty", "special", "premium", "collectors", "anniversary", "digital", "enhanced",
    "legendary", "year", "launch", "founders", "champions", "cross", "gen", "pc", "windows", "steam",
];

pub fn name_key(name: &str) -> String {
    let lower = name.to_lowercase().replace("(tm)", " ").replace("(r)", " ").replace('&', " and ");
    let mut clean = String::with_capacity(lower.len());
    for c in lower.chars() {
        match c {
            '\'' | '\u{2019}' | '\u{2018}' | '`' | '\u{2122}' | '\u{00ae}' | '\u{00a9}' => {}
            c if c.is_alphanumeric() => clean.push(c),
            _ => clean.push(' '),
        }
    }
    let mut words: Vec<&str> = clean.split_whitespace().collect();
    if words.len() > 2 && words[0] == "tom" && words[1] == "clancys" {
        words.drain(..2);
    }
    loop {
        let n = words.len();
        if n > 1 && words[n - 1] == "edition" {
            words.pop();
            while words.len() > 1 && EDITION_WORDS.contains(words.last().unwrap()) {
                words.pop();
            }
            if words.len() > 3 && words[words.len() - 3..] == ["game", "of", "the"] {
                words.truncate(words.len() - 3);
            }
        } else if n > 1 && words[n - 1] == "goty" {
            words.pop();
        } else {
            break;
        }
    }
    words.join(" ")
}

pub fn same_game(a: &str, b: &str) -> bool {
    let (ka, kb) = (name_key(a), name_key(b));
    if ka.is_empty() || kb.is_empty() {
        return false;
    }
    ka == kb || name_key(&canonical(a)) == name_key(&canonical(b))
}

pub fn known_exe_name(stem: &str) -> Option<&'static str> {
    KNOWN.iter().find(|(exe, _)| *exe == stem).map(|(_, name)| *name)
}

const MC_TITLES: &[&str] = &["minecraft", "lunar client", "badlion", "feather client", "labymod", "forge", "fabric", "optifine", "hypixel"];
const MC_PATHS: &[&str] = &[
    "\\.minecraft\\", "\\minecraft\\", "\\minecraft launcher\\", "\\.lunarclient\\", "\\lunarclient\\", "\\badlion client\\", "\\.feather\\", "\\feather\\",
    "\\prismlauncher\\", "\\multimc\\", "\\curseforge\\", "\\modrinthapp\\", "\\com.modrinth.theseus\\", "\\gdlauncher", "\\atlauncher\\", "\\.tlauncher\\",
    "\\microsoft.4297127d64ec6_", "\\labymod",
];

/// A program other than the game itself whose icon stands for Minecraft: the Java
/// runtime it runs in only has Java's coffee cup.
fn minecraft_icon_source() -> Option<String> {
    let env = |k: &str| std::env::var(k).unwrap_or_default();
    let (pf86, pf, local) = (env("ProgramFiles(x86)"), env("ProgramFiles"), env("LOCALAPPDATA"));
    [
        format!(r"{pf86}\Minecraft Launcher\MinecraftLauncher.exe"),
        format!(r"{pf}\Minecraft Launcher\MinecraftLauncher.exe"),
        r"C:\XboxGames\Minecraft Launcher\Content\Minecraft.exe".to_string(),
        format!(r"{local}\Programs\lunarclient\Lunar Client.exe"),
        format!(r"{local}\Programs\Badlion Client\Badlion Client.exe"),
        format!(r"{local}\Programs\feather\Feather Launcher.exe"),
        format!(r"{local}\Programs\PrismLauncher\prismlauncher.exe"),
    ]
    .into_iter()
    .find(|p| Path::new(p).is_file())
}

const GAME_DIRS: &[&str] = &[
    "\\steamapps\\common\\", "\\epic games\\", "\\riot games\\", "\\xboxgames\\", "\\ubisoft game launcher\\games\\", "\\origin games\\",
    "\\ea games\\", "\\gog galaxy\\games\\", "\\gog games\\", "\\roblox\\versions\\", "\\games\\",
];

const GENERIC_NAMES: &[&str] = &["unreal engine", "unity", "java", "openjdk", "bootstrap", "launcher", "electron", "game", "application"];

/// Linux: what Steam keeps beside the games in steamapps/common that is not a game: Proton itself, the
/// Steam Linux Runtime (pressure-vessel) and Wine's own programs.
const LINUX_TOOL_DIRS: &[&str] = &["\\steamapps\\common\\proton", "\\steamapps\\common\\steamlinuxruntime", "\\steamapps\\common\\steamworks shared\\"];
const LINUX_TOOL_NAMES: &[&str] = &["wineserver", "wine", "wine64", "wine-preloader", "wine64-preloader", "reaper", "pressure-vessel-wrap", "pressure-vessel-adverb", "steam-runtime-launcher-service", "srt-bwrap", "bwrap"];
pub(crate) fn linux_tool(lower: &str, stem: &str) -> bool {
    LINUX_TOOL_DIRS.iter().any(|d| lower.contains(d)) || LINUX_TOOL_NAMES.contains(&stem)
}

pub fn game_among(paths: &[String], seen: &[Game]) -> Option<String> {
    for p in paths {
        let lower = low_path(p);
        let stem = stem_of(&lower);
        if stem.is_empty() || denied(&stem).is_some() {
            continue;
        }
        if stem == "javaw" || stem == "java" {
            if MC_PATHS.iter().any(|d| lower.contains(d)) {
                return Some("Minecraft".into());
            }
            continue;
        }
        if let Some((_, name)) = KNOWN.iter().find(|(exe, _)| *exe == stem) {
            return Some(name.to_string());
        }
        if let Some(g) = seen.iter().find(|g| !g.exe.is_empty() && g.name != DESKTOP && low_path(&g.exe) == lower) {
            return Some(g.name.clone());
        }
        if GAME_DIRS.iter().any(|d| lower.contains(d)) && !lower.contains("\\launcher\\") && !HELPER_WORDS.iter().any(|w| stem.contains(w)) && !linux_tool(&lower, &stem) {
            return Some(Some(stem_of(p)).filter(|s| !s.is_empty()).unwrap_or(stem));
        }
    }
    None
}

fn display_name(exe: &str) -> String {
    let turned = exe.replace('/', "\\");
    let exe = turned.as_str();
    let lower = exe.to_lowercase();
    if let Some(at) = lower.find("\\steamapps\\common\\") {
        let rest = &exe[at + "\\steamapps\\common\\".len()..];
        if let Some(folder) = rest.split('\\').next().filter(|f| !f.is_empty() && rest.contains('\\')) {
            return folder.replace('_', " ");
        }
    }
    if let Some(name) = product_of(exe) {
        let l = name.to_lowercase();
        if !GENERIC_NAMES.iter().any(|g| l == *g || l.starts_with(&format!("{g} "))) {
            return name;
        }
    }
    Some(stem_of(exe)).filter(|s| !s.is_empty()).unwrap_or_else(|| DESKTOP.to_string())
}

fn product_of(exe: &str) -> Option<String> {
    type Seen = (String, std::time::SystemTime, u64, Option<String>);
    static LAST: std::sync::Mutex<Option<Seen>> = std::sync::Mutex::new(None);
    let Some((at, len)) = fs::metadata(exe).ok().and_then(|m| Some((m.modified().ok()?, m.len()))) else {
        return win::exe_product(exe);
    };
    if let Some((p, t, l, name)) = LAST.lock().unwrap().as_ref() {
        if p == exe && *t == at && *l == len {
            return name.clone();
        }
    }
    let name = win::exe_product(exe);
    *LAST.lock().unwrap() = Some((exe.to_string(), at, len, name.clone()));
    name
}

pub fn exe_key(path: &str) -> String {
    // Either slash ends the folders: a Proton game's path reaches here the Windows way (`norm`), and on Linux
    // `Path` takes a backslash for a letter of the name.
    path.trim_end_matches(['/', '\\']).rsplit(['/', '\\']).next().unwrap_or("").to_lowercase()
}

pub struct Marks<'a> {
    pub auto: bool,
    pub pick: &'a str,
    pub games: &'a [String],
    pub not_games: &'a [String],
    pub seen: &'a [Game],
}

impl Marks<'_> {
    pub fn none() -> Marks<'static> {
        Marks { auto: true, pick: "", games: &[], not_games: &[], seen: &[] }
    }
}

pub const SCORE_PICK: i64 = 1000;
pub const SCORE_MARKED: i64 = 500;
pub const SCORE_KNOWN: i64 = 300;
pub const SCORE_SEEN: i64 = 200;
pub const SCORE_STORE: i64 = 150;
pub const SCORE_FULLSCREEN: i64 = 80;

const MIN_W: u32 = 320;
const MIN_H: u32 = 200;

pub(crate) fn low_path(p: &str) -> String {
    p.to_lowercase().replace('/', "\\")
}

fn stem_of(path: &str) -> String {
    let name = path.rsplit(['\\', '/']).next().unwrap_or("");
    name.rsplit_once('.').filter(|(a, _)| !a.is_empty()).map_or(name, |(a, _)| a).to_string()
}

/// Minecraft (Java) runs inside javaw.exe, which is also every other Java program. Any one of these gives
/// it away: its window title (the game's or a client's), the window class its graphics library creates,
/// or the folder the Java runtime sits in (a launcher's own).
pub(crate) fn minecraft_signs(w: &win::WinInfo) -> bool {
    let lower = low_path(&w.exe);
    let title = w.title.to_lowercase();
    let class = w.class.to_lowercase();
    MC_TITLES.iter().any(|k| title.contains(k)) || class == "glfw30" || class == "lwjgl" || MC_PATHS.iter().any(|p| lower.contains(p))
}

fn is_minecraft(w: &win::WinInfo) -> bool {
    minecraft_signs(w) || w.fullscreen
}

/// Its product name is one of a program that is no game, whatever its file is called.
pub(crate) fn named_as_app(exe: &str) -> bool {
    found_name(&display_name(exe)) == DESKTOP
}

pub fn rate(w: &win::WinInfo, m: &Marks) -> Option<i64> {
    let key = exe_key(&w.exe);
    let lower = low_path(&w.exe);
    let stem = stem_of(&lower);
    if key.is_empty() || w.cloaked || m.not_games.iter().any(|n| *n == key) {
        return None;
    }
    if !m.pick.is_empty() && m.pick == key {
        return Some(SCORE_PICK);
    }
    if !m.auto {
        return None;
    }
    if !w.minimized && (w.width < MIN_W || w.height < MIN_H) {
        return None;
    }
    if m.games.iter().any(|g| *g == key) {
        return Some(SCORE_MARKED);
    }
    if denied(&stem).is_some() {
        return None;
    }
    if stem == "javaw" || stem == "java" {
        return is_minecraft(w).then_some(SCORE_KNOWN);
    }
    if KNOWN.iter().any(|(exe, _)| *exe == stem) {
        return Some(SCORE_KNOWN);
    }
    if m.seen.iter().any(|g| !g.exe.is_empty() && g.name != DESKTOP && low_path(&g.exe) == lower) {
        return Some(SCORE_SEEN);
    }
    if lower.contains("\\launcher\\") || HELPER_WORDS.iter().any(|h| stem.contains(h)) || linux_tool(&lower, &stem) {
        return None;
    }
    if GAME_DIRS.iter().any(|d| lower.contains(d)) {
        return Some(SCORE_STORE);
    }
    w.fullscreen.then_some(SCORE_FULLSCREEN)
}

pub fn name_for(w: &win::WinInfo, seen: &[Game]) -> String {
    let lower = low_path(&w.exe);
    let stem = stem_of(&lower);
    if let Some((_, name)) = KNOWN.iter().find(|(exe, _)| *exe == stem) {
        return name.to_string();
    }
    if (stem == "javaw" || stem == "java") && is_minecraft(w) {
        return "Minecraft".into();
    }
    if let Some(g) = seen.iter().find(|g| !g.exe.is_empty() && g.name != DESKTOP && low_path(&g.exe) == lower) {
        return g.name.clone();
    }
    let name = found_name(&display_name(&w.exe));
    if name == DESKTOP {
        Path::new(&w.exe).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "Game".into())
    } else {
        name
    }
}

pub fn icons_dir() -> PathBuf {
    let d = util::data_dir().join("icons");
    let _ = fs::create_dir_all(&d);
    d
}

pub struct Games {
    pub list: Vec<Game>,
    /// Another program held games.json at the start: nothing is saved over it until it was read.
    pub unread: bool,
}

impl Games {
    fn file() -> PathBuf {
        util::data_dir().join("games.json")
    }

    pub fn load() -> Self {
        let read = util::read_kept(&Self::file());
        Games { unread: read.is_err(), list: read.ok().flatten().unwrap_or_default() }
    }

    pub fn read_again(&mut self) {
        if !self.unread || util::pair_held(&Self::file()) {
            return;
        }
        let read = Self::load();
        if read.unread {
            return;
        }
        for g in std::mem::replace(self, read).list {
            match self.list.iter_mut().find(|have| have.name.eq_ignore_ascii_case(&g.name)) {
                None => self.list.push(g),
                Some(have) => {
                    if !g.exe.is_empty() {
                        have.exe = g.exe;
                    }
                    if g.custom_icon {
                        (have.icon, have.custom_icon) = (g.icon, true);
                    }
                }
            }
        }
        self.save();
    }

    fn save(&self) {
        if self.unread {
            return;
        }
        if let Ok(t) = serde_json::to_string_pretty(&self.list) {
            let _ = util::write_atomic(&Self::file(), t);
        }
    }

    pub fn note(&mut self, name: &str, exe: &str) -> bool {
        let mut changed = false;
        let at = match self.list.iter().position(|g| g.name.eq_ignore_ascii_case(name)) {
            Some(i) => i,
            None => {
                self.list.push(Game { name: name.to_string(), ..Default::default() });
                changed = true;
                self.list.len() - 1
            }
        };
        let g = &mut self.list[at];
        if !exe.is_empty() && g.exe != exe {
            g.exe = exe.to_string();
            changed = true;
        }
        if !g.custom_icon && (!exe.is_empty() || g.name == "Minecraft") && (g.icon.is_empty() || !Path::new(&g.icon).is_file()) {
            let java = matches!(stem_of(&exe.to_lowercase()).as_str(), "javaw" | "java");
            let icon_exe = if g.name == "Minecraft" && (exe.is_empty() || java) { minecraft_icon_source().unwrap_or_default() } else { exe.to_string() };
            if !icon_exe.is_empty() {
                if let Some(icon) = save_exe_icon(name, &icon_exe) {
                    g.icon = icon;
                    changed = true;
                }
            }
        }
        if changed {
            self.save();
        }
        changed
    }

    pub fn tidy(&mut self, used: &[String]) -> bool {
        let before = self.list.len();
        self.list.retain(|g| canonical(&g.name) == g.name && (g.custom_icon || !g.exe.is_empty() || used.iter().any(|u| u.eq_ignore_ascii_case(&g.name))));
        let changed = self.list.len() != before;
        if changed {
            self.save();
        }
        changed
    }

    pub fn missing_icons(&self) -> Vec<Game> {
        self.list.iter().filter(|g| !g.custom_icon && g.name != DESKTOP && g.name != "Imported" && (g.icon.is_empty() || !Path::new(&g.icon).is_file())).cloned().collect()
    }

    pub fn set_found_icon(&mut self, name: &str, icon: &str, again: bool) -> bool {
        let Some(g) = self.list.iter_mut().find(|g| g.name.eq_ignore_ascii_case(name)) else { return false };
        if !again && (g.custom_icon || (!g.icon.is_empty() && Path::new(&g.icon).is_file())) {
            return false;
        }
        if !g.icon.is_empty() && g.icon != icon && Path::new(&g.icon).starts_with(icons_dir()) {
            let _ = fs::remove_file(&g.icon);
        }
        g.icon = icon.to_string();
        g.custom_icon = false;
        self.save();
        true
    }

    pub fn set_icon(&mut self, name: &str, image: &Path) -> Result<Game, String> {
        let ext = image.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
        if !["png", "jpg", "jpeg", "webp", "ico", "bmp", "gif"].contains(&ext.as_str()) {
            return Err("Pick a PNG, JPG, WEBP, ICO, BMP or GIF image".into());
        }
        let to = icons_dir().join(format!("{}-custom-{}.{ext}", util::sanitize_filename(name), util::new_id()));
        fs::copy(image, &to).map_err(|e| format!("Could not copy the image: {e}"))?;
        let at = match self.list.iter().position(|g| g.name.eq_ignore_ascii_case(name)) {
            Some(i) => i,
            None => {
                self.list.push(Game { name: name.to_string(), ..Default::default() });
                self.list.len() - 1
            }
        };
        let g = &mut self.list[at];
        if g.custom_icon {
            let _ = fs::remove_file(&g.icon);
        }
        g.icon = to.to_string_lossy().into_owned();
        g.custom_icon = true;
        let out = g.clone();
        self.save();
        Ok(out)
    }
}

fn save_exe_icon(name: &str, exe: &str) -> Option<String> {
    const SIZE: u32 = 64;
    let rgba = win::exe_icon_rgba(exe, SIZE)?;
    let path = icons_dir().join(format!("{}.png", util::sanitize_filename(name)));
    let file = fs::File::create(&path).ok()?;
    let mut enc = png::Encoder::new(std::io::BufWriter::new(file), SIZE, SIZE);
    enc.set_color(png::ColorType::Rgba);
    enc.set_depth(png::BitDepth::Eight);
    enc.write_header().ok()?.write_image_data(&rgba).ok()?;
    Some(path.to_string_lossy().into_owned())
}
