use crate::games::{self, Game};
use crate::win::{Foreground, WinInfo};
use serde::Serialize;
use std::path::{Path, PathBuf};

pub const DENY: &[(&str, &[&str])] = &[
    ("launcher", &[
        "steam", "steamwebhelper", "steamservice", "epicgameslauncher", "epicwebhelper", "battle.net", "battle.net launcher", "riot client", "riotclientservices", "riotclientux",
        "riotclientuxrender", "leagueclient", "leagueclientux", "leagueclientuxrender", "eadesktop", "eabackgroundservice", "origin", "upc", "ubisoftconnect",
        "uplaywebcore", "galaxyclient", "galaxyclient helper", "playnite.desktopapp", "playnite.fullscreenapp", "xboxpcapp", "xboxapp", "gamingservices",
        "minecraftlauncher", "minecraft launcher", "lunar client", "badlion client", "feather launcher", "prismlauncher", "multimc", "curseforge", "modrinth app",
        "atlauncher", "gdlauncher", "tlauncher", "overwolf", "itch", "rockstarservice", "socialclubhelper", "launcher", "amazon games ui", "heroic",
    ]),
    ("browser", &["chrome", "msedge", "firefox", "opera", "opera_gx", "brave", "vivaldi", "arc", "zen", "iexplore", "msedgewebview2", "librewolf", "waterfox", "chromium", "thorium"]),
    ("chat", &["discord", "discordptb", "discordcanary", "discorddevelopment", "vesktop", "legcord", "armcord", "slack", "teams", "ms-teams", "zoom", "telegram", "whatsapp", "signal", "skype", "guilded", "teamspeak", "ts3client_win64", "mumble"]),
    ("capture", &[
        "obs64", "obs32", "obs", "medal", "medalencoder", "glint", "glint-setup", "kite", "nvidia app", "nvidia share", "geforce experience", "streamlabs obs",
        "streamlabs desktop", "sharex", "lightshot", "bandicam", "fraps", "xsplit.core", "outplayed", "snippingtool", "screenclippinghost",
    ]),
    ("overlay", &[
        "gamebar", "gamebarftserver", "gamebarpresencewriter", "xboxgamebarwidgets", "nvcontainer", "nvidia overlay", "amdrsserv", "radeonsoftware", "rtss",
        "msiafterburner", "losslessscaling", "borderlessgaming", "wallpaper32", "wallpaper64", "wallpaperservice32", "wallpaperui", "lively", "rainmeter", "steamvr", "steamtours", "vrserver", "vrmonitor",
        "vrcompositor", "oculusclient", "crosshairx", "soundpad", "fpsvr", "displayfusion",
    ]),
    ("player", &["vlc", "mpv", "mpc-hc64", "mpc-hc", "mpc-be64", "wmplayer", "video.ui", "microsoft.media.player", "potplayermini64", "potplayermini", "photos", "spotify", "spotifast", "itunes", "foobar2000", "musicbee", "plex", "stremio"]),
    ("editor", &[
        "unrealeditor", "ue4editor", "code", "devenv", "rider64", "idea64", "notepad", "notepad++", "sublime_text", "blender", "photoshop", "premiere pro", "afterfx", "resolve", "winword",
        "excel", "powerpnt", "outlook", "acrobat", "onenote", "obsidian", "notion", "figma", "krita", "audacity", "capcut", "vegas",
    ]),
    ("tool", &[
        "windowsterminal", "powershell", "pwsh", "cmd", "conhost", "claude", "taskmgr", "mmc", "regedit", "7zfm", "winrar", "qbittorrent", "everything",
        "expressvpn", "expressvpn.vpn.ui", "nordvpn", "protonvpn", "surfshark", "mullvad vpn", "wireguard", "openvpn-gui", "anydesk", "teamviewer",
        "rustdesk", "parsecd", "moonlight", "processhacker", "systeminformer", "hwinfo64", "cpuz", "gpu-z",
    ]),
    ("shell", &[
        "explorer", "searchhost", "searchapp", "shellexperiencehost", "startmenuexperiencehost", "applicationframehost", "lockapp", "textinputhost", "dwm",
        "widgets", "phoneexperiencehost", "systemsettings",
    ]),
];

pub fn denied(stem: &str) -> Option<&'static str> {
    DENY.iter().find(|(_, list)| list.contains(&stem)).map(|(kind, _)| *kind)
}

pub(crate) const HELPER_WORDS: &[&str] = &["helper", "crashhandler", "crashreport", "crashpad", "crashsender", "crashdump", "launcher", "updater", "service", "overlay", "installer", "setup", "redist", "anticheat", "easyanticheat", "battleye", "report", "bootstrap"];

/// Anti-cheat wrappers start the game as another file: "Game_BE.exe", "Game_EAC.exe".
const AC_SUFFIXES: &[&str] = &["_eac_eos", "_eac", "_be", "_eos", "-eac", "_battleye", "_protected"];

/// A program's file name without its ending, in lower case. Either slash ends the folders: on Linux a
/// path reaches here both ways (a running program's own, and a saved pick's the Windows way), and
/// `Path` there takes a backslash for a letter of the name.
fn stem_of(path: &str) -> String {
    let lower = path.to_lowercase();
    let name = lower.rsplit(['\\', '/']).next().unwrap_or("");
    name.rsplit_once('.').filter(|(a, _)| !a.is_empty()).map_or(name, |(a, _)| a).to_string()
}

pub fn family(stem: &str) -> String {
    let s = stem.to_lowercase();
    let s = s.trim_end_matches(".exe");
    for suf in AC_SUFFIXES {
        if let Some(base) = s.strip_suffix(suf) {
            if !base.is_empty() {
                return base.to_string();
            }
        }
    }
    s.to_string()
}

fn norm_dir(p: &str) -> String {
    let mut d = p.trim().replace('/', "\\").to_lowercase();
    while d.ends_with('\\') {
        d.pop();
    }
    if d.is_empty() {
        return d;
    }
    d.push('\\');
    d
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Install {
    pub store: &'static str,
    pub name: String,
    pub dir: String,
}

#[derive(Clone, Debug, Default)]
pub struct Library {
    pub installs: Vec<Install>,
}

impl Library {
    pub fn find(&self, exe: &str) -> Option<&Install> {
        let lower = exe.replace('/', "\\").to_lowercase();
        self.installs.iter().filter(|i| i.dir.len() > 3 && lower.starts_with(&i.dir)).max_by_key(|i| i.dir.len())
    }

    fn push(&mut self, store: &'static str, name: &str, dir: &str) {
        let dir = norm_dir(dir);
        let name = name.trim();
        if dir.len() <= 3 || name.is_empty() || dir.ends_with("\\steamapps\\common\\") || self.installs.iter().any(|i| i.dir == dir) {
            return;
        }
        self.installs.push(Install { store, name: name.to_string(), dir });
    }
}

fn vdf_tokens(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '"' => {
                let mut s = String::new();
                while let Some(c) = chars.next() {
                    match c {
                        '\\' => {
                            if let Some(n) = chars.next() {
                                s.push(match n { 'n' => '\n', 't' => '\t', other => other });
                            }
                        }
                        '"' => break,
                        other => s.push(other),
                    }
                }
                out.push(s);
            }
            '{' | '}' => out.push(c.to_string()),
            '/' if chars.peek() == Some(&'/') => {
                for c in chars.by_ref() {
                    if c == '\n' {
                        break;
                    }
                }
            }
            _ => {}
        }
    }
    out
}

pub fn vdf_pairs(text: &str) -> Vec<(String, String)> {
    let toks = vdf_tokens(text);
    let mut out = Vec::new();
    let mut i = 0;
    while i + 1 < toks.len() {
        let (k, v) = (&toks[i], &toks[i + 1]);
        if k != "{" && k != "}" && v != "{" && v != "}" {
            out.push((k.to_lowercase(), v.clone()));
            i += 2;
        } else {
            i += 1;
        }
    }
    out
}

/// The library folders a `libraryfolders.vdf` lists: `"path"` entries (new format) or numbered
/// entries holding a path (old format).
pub fn steam_library_paths(vdf: &str) -> Vec<String> {
    vdf_pairs(vdf)
        .into_iter()
        .filter(|(k, v)| k == "path" || (k.chars().all(|c| c.is_ascii_digit()) && v.contains(":\\")))
        .map(|(_, v)| v)
        .collect()
}

pub fn steam_manifest(acf: &str) -> Option<(String, String, String)> {
    let pairs = vdf_pairs(acf);
    let get = |k: &str| pairs.iter().find(|(key, _)| key == k).map(|(_, v)| v.clone());
    let dir = get("installdir").filter(|d| !d.trim().is_empty())?;
    Some((get("name").unwrap_or_else(|| dir.clone()), dir, get("appid").unwrap_or_default()))
}

/// Steam apps that are no games (Steamworks redistributables, SteamVR, Wallpaper Engine, the Proton runtime,
/// Lossless Scaling and Borderless Gaming: tools sold on Steam).
const STEAM_NOT_GAMES: &[&str] = &["228980", "250820", "431960", "1070560", "1391110", "1628350", "1493710", "993090", "388080"];

pub fn steam_installs(root: &Path) -> Vec<Install> {
    let mut lib = Library::default();
    let mut folders: Vec<PathBuf> = vec![root.to_path_buf()];
    for vdf in [root.join("steamapps").join("libraryfolders.vdf"), root.join("config").join("libraryfolders.vdf")] {
        if let Ok(text) = std::fs::read_to_string(&vdf) {
            for p in steam_library_paths(&text) {
                let p = PathBuf::from(p);
                if !folders.iter().any(|f| norm_dir(&f.to_string_lossy()) == norm_dir(&p.to_string_lossy())) {
                    folders.push(p);
                }
            }
        }
    }
    for f in folders {
        let apps = f.join("steamapps");
        let Ok(rd) = std::fs::read_dir(&apps) else { continue };
        for e in rd.flatten() {
            let n = e.file_name().to_string_lossy().to_lowercase();
            if !(n.starts_with("appmanifest_") && n.ends_with(".acf")) {
                continue;
            }
            let Some((name, dir, appid)) = std::fs::read_to_string(e.path()).ok().as_deref().and_then(steam_manifest) else { continue };
            if STEAM_NOT_GAMES.contains(&appid.as_str()) {
                continue;
            }
            lib.push("steam", &name, &apps.join("common").join(&dir).to_string_lossy());
        }
    }
    lib.installs
}

pub fn epic_installs(dir: &Path) -> Vec<Install> {
    let mut lib = Library::default();
    let Ok(rd) = std::fs::read_dir(dir) else { return lib.installs };
    for e in rd.flatten() {
        if !e.file_name().to_string_lossy().to_lowercase().ends_with(".item") {
            continue;
        }
        let Some(v) = std::fs::read_to_string(e.path()).ok().and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok()) else { continue };
        let s = |k: &str| v.get(k).and_then(|x| x.as_str()).unwrap_or_default().to_string();
        if let Some(cats) = v.get("AppCategories").and_then(|c| c.as_array()) {
            if !cats.iter().any(|c| c.as_str().is_some_and(|c| c.eq_ignore_ascii_case("games"))) {
                continue;
            }
        }
        if v.get("bIsIncompleteInstall").and_then(|b| b.as_bool()) == Some(true) {
            continue;
        }
        let loc = s("InstallLocation");
        let name = if s("DisplayName").is_empty() { Path::new(&loc).file_name().map(|f| f.to_string_lossy().into_owned()).unwrap_or_default() } else { s("DisplayName") };
        lib.push("epic", &name, &loc);
    }
    lib.installs
}

pub fn riot_installs(json: &str) -> Vec<Install> {
    let mut lib = Library::default();
    let Ok(v) = serde_json::from_str::<serde_json::Value>(json) else { return lib.installs };
    if let Some(map) = v.get("associated_client").and_then(|m| m.as_object()) {
        for dir in map.keys() {
            let d = dir.replace('/', "\\");
            let parts: Vec<&str> = d.split('\\').filter(|p| !p.is_empty()).collect();
            let name = parts.iter().position(|p| p.eq_ignore_ascii_case("riot games")).and_then(|i| parts.get(i + 1)).or(parts.iter().rev().find(|p| !p.eq_ignore_ascii_case("live"))).copied().unwrap_or_default();
            lib.push("riot", name, &d);
        }
    }
    lib.installs
}

/// The folder names a drive's `.GamingRoot` file names (the Xbox app's games folder): "RGBX",
/// four bytes, then zero-terminated UTF-16 paths relative to the drive.
pub fn gaming_root_folders(bytes: &[u8]) -> Vec<String> {
    if bytes.len() < 10 || &bytes[..4] != b"RGBX" {
        return Vec::new();
    }
    let units: Vec<u16> = bytes[8..].chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
    units.split(|u| *u == 0).map(String::from_utf16_lossy).map(|s| s.trim().trim_start_matches('\\').to_string()).filter(|s| !s.is_empty() && !s.contains(':')).collect()
}

pub fn xbox_installs(root: &Path) -> Vec<Install> {
    let mut lib = Library::default();
    let Ok(bytes) = std::fs::read(root.join(".GamingRoot")) else { return lib.installs };
    for folder in gaming_root_folders(&bytes) {
        let Ok(rd) = std::fs::read_dir(root.join(&folder)) else { continue };
        for e in rd.flatten().filter(|e| e.path().is_dir()) {
            let name = e.file_name().to_string_lossy().into_owned();
            // The Xbox app keeps its saves folder and launchers (Minecraft Launcher) there too: no games.
            let lower = name.to_lowercase();
            if lower == "gamesave" || lower.contains("launcher") {
                continue;
            }
            lib.push("xbox", &name, &e.path().to_string_lossy());
        }
    }
    lib.installs
}

pub fn uninstall_installs(entries: &[(String, String, String)], publisher: &str, store: &'static str, skip: &[&str]) -> Vec<Install> {
    let mut lib = Library::default();
    for (p, name, loc) in entries {
        if p.trim().eq_ignore_ascii_case(publisher) && !loc.trim().is_empty() && !skip.iter().any(|s| name.trim().eq_ignore_ascii_case(s)) {
            lib.push(store, name, loc);
        }
    }
    lib.installs
}

pub const LIB_MAX_AGE_SECS: u64 = 300;
pub const LIB_MIN_SECS: u64 = 30;

struct LibCache {
    lib: Library,
    at: Option<std::time::Instant>,
    busy: bool,
    asked: bool,
    scans: u64,
}

static LIB: std::sync::Mutex<LibCache> = std::sync::Mutex::new(LibCache { lib: Library { installs: Vec::new() }, at: None, busy: false, asked: false, scans: 0 });

pub fn library() -> Library {
    use std::time::Duration;
    let mut c = LIB.lock().unwrap();
    let age = c.at.map(|t| t.elapsed());
    let stale = age.map_or(true, |a| a >= Duration::from_secs(LIB_MAX_AGE_SECS) || (c.asked && a >= Duration::from_secs(LIB_MIN_SECS)));
    if stale && !c.busy {
        c.busy = true;
        c.asked = false;
        std::thread::Builder::new()
            .name("game-library".into())
            .spawn(|| {
                let lib = scan();
                let mut c = LIB.lock().unwrap();
                c.lib = lib;
                c.at = Some(std::time::Instant::now());
                c.busy = false;
                c.scans += 1;
            })
            .ok();
    }
    c.lib.clone()
}

pub fn library_scans() -> u64 {
    LIB.lock().unwrap().scans
}

pub fn library_hint(front_exe: &str, lib: &Library) {
    let lower = games::low_path(front_exe);
    if lower.is_empty() || lib.find(&lower).is_some() || denied(&stem_of(&lower)).is_some() || lower.contains("\\windows\\") {
        return;
    }
    static ASKED: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());
    let mut seen = ASKED.lock().unwrap_or_else(|e| e.into_inner());
    if seen.contains(&lower) {
        return;
    }
    if seen.len() >= 64 {
        seen.clear();
    }
    seen.push(lower);
    LIB.lock().unwrap().asked = true;
}

/// Fixed local drives only (never network, removable or optical: those can stall or wake a disk).
#[cfg(windows)]
pub(crate) fn fixed_drives() -> Vec<PathBuf> {
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::GetDriveTypeW;
    (b'C'..=b'Z')
        .filter_map(|d| {
            let root = format!("{}:\\", d as char);
            let w: Vec<u16> = root.encode_utf16().chain(Some(0)).collect();
            (unsafe { GetDriveTypeW(PCWSTR(w.as_ptr())) } == 3).then(|| PathBuf::from(root))
        })
        .collect()
}

/// Linux: Steam (its own folder and the Flatpak's and Snap's), and the Epic and GOG games the
/// Heroic launcher installed. Battle.net, the EA app, Ubisoft Connect and Riot run inside a Wine
/// prefix here and keep no list Glint can read; their games are still found by their window.
#[cfg(not(windows))]
pub fn scan() -> Library {
    let home = crate::plat::home();
    let mut lib = Library::default();
    let steam_roots = [".local/share/Steam", ".steam/steam", ".steam/root", ".var/app/com.valvesoftware.Steam/.local/share/Steam", ".var/app/com.valvesoftware.Steam/data/Steam", "snap/steam/common/.local/share/Steam"];
    for root in steam_roots {
        let root = home.join(root);
        let Ok(root) = std::fs::canonicalize(&root) else { continue };
        for i in steam_installs(&root) {
            lib.push(i.store, &i.name, &i.dir);
        }
    }
    for cfg in [".config/heroic", ".var/app/com.heroicgameslauncher.hgl/config/heroic"] {
        let cfg = home.join(cfg);
        if let Some(v) = std::fs::read_to_string(cfg.join("legendaryConfig/legendary/installed.json")).ok().and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok()) {
            for g in v.as_object().into_iter().flat_map(|o| o.values()) {
                lib.push("epic", g["title"].as_str().unwrap_or(""), g["install_path"].as_str().unwrap_or(""));
            }
        }
        if let Some(v) = std::fs::read_to_string(cfg.join("gog_store/installed.json")).ok().and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok()) {
            for g in v["installed"].as_array().into_iter().flatten() {
                let dir = g["install_path"].as_str().unwrap_or("");
                let name = Path::new(dir.trim_end_matches('/')).file_name().map(|f| f.to_string_lossy().into_owned()).unwrap_or_default();
                lib.push("gog", &name, dir);
            }
        }
    }
    lib
}

#[cfg(windows)]
pub fn scan() -> Library {
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
    use winreg::RegKey;
    let env = |k: &str| std::env::var(k).unwrap_or_default();
    let mut lib = Library::default();
    let add = |v: Vec<Install>, lib: &mut Library| {
        for i in v {
            lib.push(i.store, &i.name, &i.dir);
        }
    };
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let steam = hkcu.open_subkey(r"Software\Valve\Steam").and_then(|k| k.get_value::<String, _>("SteamPath")).map(PathBuf::from).unwrap_or_else(|_| PathBuf::from(format!(r"{}\Steam", env("ProgramFiles(x86)"))));
    add(steam_installs(&steam), &mut lib);
    let pd = env("ProgramData");
    add(epic_installs(&Path::new(&pd).join(r"Epic\EpicGamesLauncher\Data\Manifests")), &mut lib);
    if let Ok(t) = std::fs::read_to_string(Path::new(&pd).join(r"Riot Games\RiotClientInstalls.json")) {
        add(riot_installs(&t), &mut lib);
    }
    for root in fixed_drives() {
        if root.join(".GamingRoot").is_file() {
            add(xbox_installs(&root), &mut lib);
        }
    }
    // GOG and Ubisoft keep one key per installed game.
    if let Ok(gog) = hklm.open_subkey(r"SOFTWARE\WOW6432Node\GOG.com\Games") {
        for k in gog.enum_keys().flatten().filter_map(|n| gog.open_subkey(n).ok()) {
            let (name, path) = (k.get_value::<String, _>("gameName").unwrap_or_default(), k.get_value::<String, _>("path").unwrap_or_default());
            lib.push("gog", &name, &path);
        }
    }
    if let Ok(ubi) = hklm.open_subkey(r"SOFTWARE\WOW6432Node\Ubisoft\Launcher\Installs") {
        for k in ubi.enum_keys().flatten().filter_map(|n| ubi.open_subkey(n).ok()) {
            let dir = k.get_value::<String, _>("InstallDir").unwrap_or_default();
            let name = Path::new(dir.trim_end_matches(['/', '\\'])).file_name().map(|f| f.to_string_lossy().into_owned()).unwrap_or_default();
            lib.push("ubisoft", &name, &dir);
        }
    }
    // Blizzard (Battle.net) and EA app games register ordinary uninstall entries.
    let mut entries: Vec<(String, String, String)> = Vec::new();
    for path in [r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall", r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"] {
        if let Ok(un) = hklm.open_subkey(path) {
            for k in un.enum_keys().flatten().filter_map(|n| un.open_subkey(n).ok()) {
                let g = |v: &str| k.get_value::<String, _>(v).unwrap_or_default();
                let p = g("Publisher");
                if p.eq_ignore_ascii_case("Blizzard Entertainment") || p.eq_ignore_ascii_case("Electronic Arts") {
                    entries.push((p, g("DisplayName"), g("InstallLocation")));
                }
            }
        }
    }
    add(uninstall_installs(&entries, "Blizzard Entertainment", "blizzard", &["Battle.net"]), &mut lib);
    add(uninstall_installs(&entries, "Electronic Arts", "ea", &["EA app", "Origin"]), &mut lib);
    lib
}

const GAME_DIRS: &[&str] = &[
    "\\steamapps\\common\\", "\\epic games\\", "\\riot games\\", "\\xboxgames\\", "\\modifiablewindowsapps\\", "\\ubisoft game launcher\\games\\",
    "\\origin games\\", "\\ea games\\", "\\gog galaxy\\games\\", "\\gog games\\", "\\roblox\\versions\\", "\\games\\",
];

/// The folders of `STEAM_NOT_GAMES`: the library leaves them out, and the folder rule has to know them too.
const STEAM_TOOL_DIRS: &[&str] = &["steamworks shared", "steamvr", "wallpaper_engine", "lossless scaling", "borderless gaming"];

fn steam_tool(lower: &str) -> bool {
    lower.split_once("\\steamapps\\common\\").and_then(|(_, rest)| rest.split('\\').next()).is_some_and(|dir| STEAM_TOOL_DIRS.contains(&dir))
}

/// Window classes of browsers and Electron apps: filling the screen, theirs is a video or a page.
const APP_CLASSES: &[&str] = &["Chrome_WidgetWin_0", "Chrome_WidgetWin_1", "MozillaWindowClass"];

fn no_game(w: &WinInfo) -> bool {
    use std::collections::HashMap;
    use std::sync::Mutex;
    static KNOWN: Mutex<Option<HashMap<String, bool>>> = Mutex::new(None);
    if APP_CLASSES.contains(&w.class.as_str()) || steam_tool(&games::low_path(&w.exe)) {
        return true;
    }
    let mut known = KNOWN.lock().unwrap_or_else(|e| e.into_inner());
    *known.get_or_insert_with(HashMap::new).entry(w.exe.to_lowercase()).or_insert_with(|| games::named_as_app(&w.exe))
}

/// `desktop`: the game is wanted for its sound and name, not to film it, so it is held harder than in
/// GAME mode, where a wrong window is seen and a right one that is refused shows nothing.
/// `apps`: programs with a track of their own, without ".exe".
#[derive(Clone, Copy)]
pub struct Prefs<'a> {
    pub desktop: bool,
    pub apps: &'a [String],
    pub auto: bool,
    pub pick: &'a str,
    pub pick_path: &'a str,
    pub games: &'a [String],
    pub not_games: &'a [String],
    pub seen: &'a [Game],
}

impl Prefs<'_> {
    pub fn none() -> Prefs<'static> {
        Prefs { desktop: false, apps: &[], auto: true, pick: "", pick_path: "", games: &[], not_games: &[], seen: &[] }
    }
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Ev {
    pub code: String,
    pub points: i64,
}

fn ev(code: &str, points: i64) -> Ev {
    Ev { code: code.into(), points }
}

/// Evidence that names a game, against a window that only looks like one.
pub fn strong(ev: &[Ev]) -> bool {
    ev.iter().any(|x| ["pick", "handoff", "marked", "known", "minecraft", "folder"].contains(&x.code.as_str()) || x.code.starts_with("library:"))
}

pub const GAME_MIN: i64 = 80;
const MIN_W: u32 = 320;
const MIN_H: u32 = 200;
pub const FRONT_SECS: f64 = 10.0;

fn launcher_store(stem: &str) -> Option<&'static str> {
    Some(match stem {
        "steam" | "steamwebhelper" => "steam",
        "epicgameslauncher" => "epic",
        "riotclientservices" | "riotclientux" | "riotclientuxrender" => "riot",
        "battle.net" | "battle.net launcher" => "blizzard",
        "eadesktop" | "origin" => "ea",
        "upc" | "ubisoftconnect" => "ubisoft",
        "galaxyclient" => "gog",
        "xboxpcapp" | "xboxapp" => "xbox",
        _ => return None,
    })
}

fn launcherish(exe: &str) -> bool {
    let stem = stem_of(exe);
    denied(&stem) == Some("launcher") || stem.contains("launcher") || games::low_path(exe).contains("\\launcher\\")
}

pub fn pick_root(pick_path: &str, lib: &Library) -> Option<String> {
    if pick_path.trim().is_empty() {
        return None;
    }
    if let Some(i) = lib.find(pick_path) {
        return Some(i.dir.clone());
    }
    // The path the Windows way, cut at its backslashes by hand: `Path` on Linux knows no backslash.
    let low = games::low_path(pick_path);
    let up = |d: &str| d.rsplit_once('\\').map(|(a, _)| a.to_string());
    let mut dir = up(low.trim_end_matches('\\'))?;
    for _ in 0..3 {
        let name = dir.rsplit('\\').next().unwrap_or("");
        if ["launcher", "bin", "binaries", "win64", "win32", "x64", "x86", "live", "_retail_", "game", "client"].contains(&name) {
            match up(&dir) {
                Some(p) if p.contains('\\') => dir = p,
                _ => break,
            }
        } else {
            break;
        }
    }
    let d = norm_dir(&dir);
    if ["downloads\\", "desktop\\", "documents\\"].iter().any(|s| d.ends_with(&format!("\\{s}"))) {
        return None;
    }
    if d.starts_with('\\') {
        let shared = ["\\usr\\", "\\bin\\", "\\sbin\\", "\\lib", "\\app\\", "\\snap\\", "\\nix\\", "\\run\\", "\\var\\lib\\"].iter().any(|s| d.starts_with(s));
        let depth = d.matches('\\').count() - 1;
        let home = (d.starts_with("\\home\\") && depth <= 2) || (d.starts_with("\\var\\home\\") && depth <= 3);
        if shared || home || depth < 2 || d.ends_with("\\bin\\") {
            return None;
        }
    }
    (d.len() > 3 && !["program files\\", "program files (x86)\\", "games\\"].iter().any(|s| d.ends_with(&format!(":\\{s}")))).then_some(d)
}

pub fn is_pick(w: &WinInfo, p: &Prefs) -> bool {
    if p.pick.is_empty() && p.pick_path.is_empty() {
        return false;
    }
    let key = games::exe_key(&w.exe);
    let lower = games::low_path(&w.exe);
    (!p.pick_path.is_empty() && lower == games::low_path(p.pick_path)) || (!p.pick.is_empty() && key == p.pick) || (!p.pick.is_empty() && family(&stem_of(&w.exe)) == family(&stem_of(p.pick)))
}

fn is_app(key: &str, p: &Prefs) -> bool {
    p.apps.iter().any(|a| a == key.strip_suffix(".exe").unwrap_or(key))
}

pub fn evidence(w: &WinInfo, p: &Prefs, lib: &Library, front_long: bool) -> Option<Vec<Ev>> {
    let key = games::exe_key(&w.exe);
    if key.is_empty() || p.not_games.iter().any(|n| *n == key) {
        return None;
    }
    if is_pick(w, p) {
        return Some(vec![ev("pick", 1000)]);
    }
    let lower = games::low_path(&w.exe);
    let stem = stem_of(&w.exe);
    let big = w.minimized || (w.width >= MIN_W && w.height >= MIN_H);
    let pick_stem = stem_of(if p.pick_path.is_empty() { p.pick } else { p.pick_path });
    let handoff = !pick_stem.is_empty() && big && denied(&stem).is_none() && !HELPER_WORDS.iter().any(|h| stem.contains(h)) && {
        let by_root = pick_root(p.pick_path, lib).is_some_and(|r| lower.starts_with(&r));
        let by_store = launcher_store(&pick_stem).is_some_and(|s| lib.find(&w.exe).is_some_and(|i| i.store == s));
        by_root || by_store
    };
    let app = is_app(&key, p);
    if handoff {
        return Some(vec![ev("handoff", 950)]);
    }
    if !p.auto || !big {
        return None;
    }
    if p.games.iter().any(|g| *g == key) {
        return Some(vec![ev("marked", 500)]);
    }
    if denied(&stem).is_some() || lower.contains("\\launcher\\") || HELPER_WORDS.iter().any(|h| stem.contains(h)) {
        return None;
    }
    // A maximized window covers the monitor too where the taskbar hides itself.
    let full = w.fullscreen && !(p.desktop && w.maximized && w.caption);
    let mut out = Vec::new();
    if stem == "javaw" || stem == "java" {
        if games::minecraft_signs(w) {
            out.push(ev("minecraft", 300));
        } else if full {
            out.push(ev("java", 300));
        } else {
            return None;
        }
    } else if games::known_exe_name(&stem).is_some() {
        out.push(ev("known", 300));
    }
    if let Some(i) = lib.find(&w.exe) {
        out.push(Ev { code: format!("library:{}", i.store), points: 260 });
    }
    if p.seen.iter().any(|g| !g.exe.is_empty() && g.name != games::DESKTOP && games::low_path(&g.exe) == lower) {
        out.push(ev("seen", if p.desktop { 40 } else { 200 }));
    }
    let folder = || GAME_DIRS.iter().any(|d| lower.contains(d)) && !games::linux_tool(&lower, &stem) && !(p.desktop && steam_tool(&lower));
    if (out.is_empty() || (p.desktop && !strong(&out))) && folder() {
        out.push(ev("folder", 150));
    }
    if full {
        out.push(ev("fullscreen", 60));
    }
    if w.popup && !w.caption && !w.minimized && w.width >= 640 && w.height >= 480 {
        out.push(ev("gamewindow", 30));
    }
    if front_long && (full || w.popup) {
        out.push(ev("front", 30));
    }
    (!app || strong(&out)).then_some(out)
}

pub fn points(e: &[Ev]) -> i64 {
    e.iter().map(|x| x.points).sum()
}

#[derive(Clone, Debug)]
pub struct Env {
    pub window_capture: bool,
    pub dda: bool,
    pub d3d_fullscreen: bool,
    pub now: f64,
}

pub const HOLD_SECS: f64 = 4.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub enum Source {
    Window,
    /// The game's monitor by Desktop Duplication (exclusive fullscreen, which window capture cannot see).
    MonitorDda,
    Monitor,
    Park,
    Wait,
}

#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct Why {
    pub code: String,
    pub game: String,
    pub monitor: u32,
    pub evidence: Vec<String>,
    pub detail: String,
    pub excluded: bool,
}

pub fn detail_text(detail: &str) -> &'static str {
    match detail {
        "setting_dda" => "the capture method is set to Desktop Duplication, which records whole monitors",
        "border" => "Windows' \"Screenshot borders\" setting does not let apps hide the yellow border, so capture method Auto uses Desktop Duplication",
        "windows10" => "Windows 10 cannot hide the capture border, so capture method Auto uses Desktop Duplication",
        "no_gfxcapture" => "this ffmpeg has no window capture (gfxcapture, ffmpeg 8 or newer)",
        "no_ffmpeg" => "no ffmpeg was found",
        "no_picture" => "its capture ran 12 s without one frame",
        "refused" => "ffmpeg could not capture the window, twice in a row",
        _ => "",
    }
}

impl Why {
    pub fn line(&self) -> String {
        let d = detail_text(&self.detail);
        let detail = if d.is_empty() { String::new() } else { format!(": {d}") };
        let ex = if self.excluded { "; its window asks Windows to be left out of screen capture (display affinity), so the picture may be black or show what is behind it" } else { "" };
        format!("{}{detail}{ex}", self.line_plain())
    }

    fn line_plain(&self) -> String {
        let g = if self.game.is_empty() { "the game" } else { &self.game };
        let ev = if self.evidence.is_empty() { String::new() } else { format!(" [{}]", self.evidence.join(", ")) };
        let m = self.monitor + 1;
        let text = match self.code.as_str() {
            "window" => format!("recording {g}'s window"),
            "minimized" => format!("{g} is minimized; its window capture keeps the last picture"),
            "exclusive" => format!("{g} runs in exclusive fullscreen; recording its monitor {m} by Desktop Duplication instead"),
            "window_failed" => format!("{g}'s window gave no picture; recording its monitor {m} instead"),
            "no_window_capture" => format!("window capture is not available on this PC; recording {g}'s monitor {m}"),
            "hidden" => format!("{g}'s window is hidden (another desktop or suspended); paused"),
            "paused_away" => format!("{g} is not in front; its monitor is not recorded meanwhile"),
            "waiting_window" => format!("waiting for {g}'s window"),
            "waiting_pick" => format!("waiting for {g} (your pick)"),
            "auto_off" => "automatic detection is off and no game is picked; waiting".to_string(),
            "desktop" => "desktop mode".to_string(),
            _ => "waiting for a game".to_string(),
        };
        format!("{text}{ev}")
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Cand {
    pub index: usize,
    pub exe: String,
    pub name: String,
    pub evidence: Vec<String>,
    pub score: i64,
}

#[derive(Clone, Debug, Default)]
pub struct Memory {
    pub target: Option<(u64, u32, String, String)>,
    pub source: Option<Source>,
    pub code: String,
    pub pending_target: Option<(u64, f64)>,
    pub pending_source: Option<(u64, Source, String, f64)>,
    pub front: Option<(u32, f64)>,
    pub failed: Vec<u64>,
    pub failed_shape: Vec<(u64, u32, u32, bool)>,
    pub exclusive: Vec<u64>,
    /// The target was once more than a window that looks like a game.
    pub strong: bool,
    /// The pick the target was chosen under.
    pub for_pick: String,
}

pub struct Decision {
    pub window: Option<usize>,
    pub source: Source,
    pub why: Why,
    pub candidates: Vec<Cand>,
    pub strong: bool,
}

pub fn decide(wins: &[WinInfo], lib: &Library, p: &Prefs, env: &Env, mem: &mut Memory, alive: &dyn Fn(u32) -> bool) -> Decision {
    let now = env.now;
    let fg = wins.iter().find(|w| w.foreground).map(|w| w.pid);
    mem.front = match (fg, mem.front) {
        (Some(pid), Some((was, since))) if pid == was => Some((pid, since)),
        (Some(pid), _) => Some((pid, now)),
        (None, _) => None,
    };
    let front_long = |w: &WinInfo| w.foreground && mem.front.is_some_and(|(pid, since)| pid == w.pid && now - since >= FRONT_SECS);
    mem.failed.retain(|h| wins.iter().any(|w| w.hwnd == *h));
    for h in mem.failed.clone() {
        let Some(w) = wins.iter().find(|w| w.hwnd == h && !w.minimized && w.width > 0) else { continue };
        let now_shape = (w.width, w.height, w.fullscreen);
        match mem.failed_shape.iter().find(|s| s.0 == h) {
            None => mem.failed_shape.push((h, now_shape.0, now_shape.1, now_shape.2)),
            Some(s) if (s.1, s.2, s.3) != now_shape => {
                mem.failed.retain(|x| *x != h);
                mem.exclusive.retain(|x| *x != h);
            }
            _ => {}
        }
    }
    mem.failed_shape.retain(|s| mem.failed.contains(&s.0));
    mem.exclusive.retain(|h| wins.iter().any(|w| w.hwnd == *h && (w.fullscreen || w.minimized) && !(w.foreground && !w.minimized && !env.d3d_fullscreen)));

    // In desktop capture a pick rules while its game runs. One that was forgotten must not keep every other game out.
    let set = !p.pick.is_empty() || !p.pick_path.is_empty();
    let runs = |t: &(u64, u32, String, String)| mem.for_pick == format!("{}|{}", p.pick, p.pick_path) && alive(t.1);
    let there = || wins.iter().any(|w| evidence(w, p, lib, false).is_some_and(|e| e.iter().any(|x| x.code == "pick" || x.code == "handoff")));
    let open = p.desktop && p.auto && set && !mem.target.as_ref().is_some_and(runs) && !there();
    let p = &if open { Prefs { pick: "", pick_path: "", ..*p } } else { *p };
    let was_strong = mem.strong;
    let picked = !p.pick.is_empty() || !p.pick_path.is_empty();
    let pick_key = format!("{}|{}", p.pick, p.pick_path);
    let same_pick = p.desktop && mem.for_pick == pick_key;
    let mine = |t: &(u64, u32, String, String)| !p.not_games.contains(&t.2) && (!is_app(&t.2, p) || was_strong) && (!picked || same_pick || is_pick(&WinInfo { exe: t.2.clone(), ..Default::default() }, p)) && (p.auto || picked);
    let held = mem.target.clone().filter(|t| p.desktop && alive(t.1) && mine(t));
    let is_held = |w: &WinInfo| held.as_ref().is_some_and(|t| t.1 == w.pid);
    let front_rank = if p.desktop && !picked { 2000 } else { 200 };

    let cur_pid = mem.target.as_ref().map(|t| t.1);
    let mut scored: Vec<(usize, Vec<Ev>, i64)> = Vec::new();
    for (i, w) in wins.iter().enumerate() {
        let Some(e) = evidence(w, p, lib, front_long(w)) else { continue };
        let base = points(&e);
        let user = e.iter().any(|x| ["pick", "handoff", "marked"].contains(&x.code.as_str()));
        if base < GAME_MIN && !user {
            continue;
        }
        if p.desktop && !is_held(w) && (w.cloaked || (!strong(&e) && no_game(w))) {
            continue;
        }
        let launcher_pick = e.iter().any(|x| x.code == "pick") && launcherish(&w.exe);
        let rank = base - if launcher_pick { 200 } else { 0 } + if w.foreground { front_rank } else { 0 } + if cur_pid == Some(w.pid) { 100 } else { 0 } - if w.minimized { 100 } else { 0 } - if w.cloaked { 300 } else { 0 };
        scored.push((i, e, rank));
    }
    scored.sort_by(|a, b| {
        let area = |i: usize| wins[i].width as u64 * wins[i].height as u64;
        b.2.cmp(&a.2).then(area(b.0).cmp(&area(a.0)))
    });
    let mut candidates: Vec<Cand> = Vec::new();
    for (i, e, rank) in &scored {
        let w = &wins[*i];
        let exe = games::exe_key(&w.exe);
        if candidates.iter().any(|c| c.exe == exe) {
            continue;
        }
        candidates.push(Cand { index: *i, exe, name: name_of(w, p.seen, lib), evidence: e.iter().map(|x| x.code.clone()).collect(), score: *rank });
    }

    let held_strong = held.is_some() && (mem.strong || scored.iter().any(|(i, e, _)| is_held(&wins[*i]) && strong(e)));
    let any_strong = held_strong || scored.iter().any(|(_, e, _)| strong(e));
    let held_shows = wins.iter().any(is_held);
    let may_be = |w: &WinInfo, e: &[Ev]| {
        if picked {
            return e.iter().any(|x| x.code == "pick" || x.code == "handoff");
        }
        if !p.desktop {
            return true;
        }
        if held_strong {
            let restarted = !held_shows && held.as_ref().is_some_and(|t| t.2 == games::exe_key(&w.exe));
            return is_held(w) || (strong(e) && (w.foreground || restarted));
        }
        strong(e) || (!any_strong && (w.foreground || !held_shows || is_held(w)))
    };
    let pool: Vec<&(usize, Vec<Ev>, i64)> = scored.iter().filter(|(i, e, _)| may_be(&wins[*i], e)).collect();
    let best = pool.first().map(|(i, _, _)| *i);

    let cur_idx = mem.target.as_ref().and_then(|t| wins.iter().position(|w| w.hwnd == t.0));
    let cur_in_pool = cur_idx.is_some_and(|ci| pool.iter().any(|(i, _, _)| *i == ci));
    let mut chosen = best;
    if let (Some(b), Some(t)) = (best, mem.target.clone()) {
        let w = &wins[b];
        if w.hwnd != t.0 {
            let recreated = cur_idx.is_none() && w.pid == t.1;
            let to_pick = picked && pool.first().is_some_and(|(_, e, _)| e.iter().any(|x| x.code == "pick")) && games::exe_key(&w.exe) != t.2;
            if !(recreated || to_pick || (cur_idx.is_none() && !alive(t.1))) && (cur_in_pool || cur_idx.is_none() || held.is_some()) {
                match mem.pending_target {
                    Some((h, since)) if h == w.hwnd && now - since >= HOLD_SECS => mem.pending_target = None,
                    Some((h, _)) if h == w.hwnd => chosen = cur_idx,
                    _ => {
                        mem.pending_target = Some((w.hwnd, now));
                        chosen = cur_idx;
                    }
                }
            } else {
                mem.pending_target = None;
            }
        } else {
            mem.pending_target = None;
        }
    }

    if p.desktop && best.is_none() {
        mem.pending_target = None;
    }

    let Some(i) = chosen else {
        if let Some(t) = mem.target.clone() {
            if alive(t.1) && mine(&t) {
                mem.strong = held_strong;
                mem.source = Some(Source::Park);
                mem.code = "waiting_window".into();
                return Decision { window: None, source: Source::Park, why: Why { code: "waiting_window".into(), game: t.3.clone(), ..Default::default() }, candidates, strong: false };
            }
        }
        mem.target = None;
        mem.strong = false;
        mem.source = Some(Source::Wait);
        mem.pending_target = None;
        mem.pending_source = None;
        let why = if picked {
            let name = p.seen.iter().find(|g| games::exe_key(&g.exe) == p.pick).map(|g| g.name.clone()).unwrap_or_else(|| stem_of(if p.pick.is_empty() { p.pick_path } else { p.pick }));
            Why { code: "waiting_pick".into(), game: name, ..Default::default() }
        } else if !p.auto {
            Why { code: "auto_off".into(), ..Default::default() }
        } else {
            Why { code: "waiting".into(), ..Default::default() }
        };
        mem.code = why.code.clone();
        return Decision { window: None, source: Source::Wait, why, candidates, strong: false };
    };

    let w = &wins[i];
    let name = candidates.iter().find(|c| c.index == i || c.exe == games::exe_key(&w.exe)).map(|c| c.name.clone()).unwrap_or_else(|| name_of(w, p.seen, lib));
    let found: &[Ev] = scored.iter().find(|(j, _, _)| *j == i).map_or(&[], |(_, e, _)| e);
    let evidence: Vec<String> = found.iter().map(|x| x.code.clone()).collect();
    let strong = strong(found);
    mem.strong = strong || (held_strong && is_held(w) && held.as_ref().is_some_and(|t| t.2 == games::exe_key(&w.exe)));
    mem.for_pick = pick_key;
    let new_target = mem.target.as_ref().map(|t| t.0) != Some(w.hwnd);
    mem.target = Some((w.hwnd, w.pid, games::exe_key(&w.exe), name.clone()));

    if w.foreground && w.fullscreen && env.d3d_fullscreen && !mem.exclusive.contains(&w.hwnd) {
        mem.exclusive.push(w.hwnd);
    }
    if mem.failed.contains(&w.hwnd) && w.fullscreen && !mem.exclusive.contains(&w.hwnd) {
        mem.exclusive.push(w.hwnd);
    }
    let monitor_src = |why: &str, src: Source| (src, why.to_string());
    let (want, code) = if w.cloaked {
        monitor_src("hidden", Source::Park)
    } else if !env.window_capture || mem.exclusive.contains(&w.hwnd) || mem.failed.contains(&w.hwnd) {
        let (src, code) = if mem.exclusive.contains(&w.hwnd) {
            (Source::MonitorDda, "exclusive")
        } else if !env.window_capture {
            (if env.dda { Source::MonitorDda } else { Source::Monitor }, "no_window_capture")
        } else {
            (Source::Monitor, "window_failed")
        };
        if w.minimized || !w.foreground {
            (Source::Park, if w.minimized { "minimized".to_string() } else { "paused_away".to_string() })
        } else {
            (src, code.to_string())
        }
    } else if w.minimized {
        (Source::Window, "minimized".to_string())
    } else {
        (Source::Window, "window".to_string())
    };

    let mut source = want;
    let mut code = code;
    let window_broken = mem.source == Some(Source::Window) && mem.failed.contains(&w.hwnd);
    match mem.source.filter(|_| !new_target && !window_broken) {
        Some(prev) if prev != want && want != Source::Park && prev != Source::Wait => {
            let held = match &mem.pending_source {
                Some((h, s, _, since)) if *h == w.hwnd && *s == want => now - since >= HOLD_SECS,
                _ => {
                    mem.pending_source = Some((w.hwnd, want, code.clone(), now));
                    false
                }
            };
            if held {
                mem.pending_source = None;
            } else {
                source = prev;
                if !mem.code.is_empty() {
                    code = mem.code.clone();
                }
            }
        }
        _ => mem.pending_source = None,
    }
    mem.source = Some(source);
    mem.code = code.clone();
    let monitor = w.monitor;
    Decision { window: Some(i), source, why: Why { code, game: name, monitor, evidence, detail: String::new(), excluded: w.excluded }, candidates, strong }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Rules {
    pub auto: bool,
    pub pick: String,
    pub pick_path: String,
    pub games: Vec<String>,
    pub not_games: Vec<String>,
    pub apps: Vec<String>,
}

/// `sure`: found now, on evidence that is enough to remember the program as a game.
#[derive(Clone, Debug, PartialEq)]
pub struct Found {
    pub name: String,
    pub pid: u32,
    pub exe: String,
    pub sure: bool,
    /// The rules that matched, for the log.
    pub why: Vec<String>,
}

pub struct Seen {
    pub wins: Vec<WinInfo>,
    pub lib: Library,
    pub games: Vec<Game>,
}

/// A process start time of 0 is one that Windows would not tell.
pub fn same_start(a: u64, b: u64) -> bool {
    a == 0 || b == 0 || a == b
}

/// The longest time without a look at every window while the one in front stays the same.
const LOOK_SECS: f64 = 10.0;

/// The game while the desktop is captured, from one look to the next.
#[derive(Default)]
pub struct Follow {
    mem: Memory,
    game: Option<Found>,
    started: u64,
    looked: Option<(f64, Rules, Option<Foreground>, u64)>,
}

impl Follow {
    /// `start_of`: when a process started, None once it ended. `see` lists every window, which costs the
    /// most here: it is only asked when something that could change the answer did.
    pub fn look(&mut self, rules: &Rules, front: Option<Foreground>, scans: u64, now: f64, start_of: &dyn Fn(u32) -> Option<u64>, see: &mut dyn FnMut() -> Seen) -> Option<Found> {
        let front = front.map(|f| if matches!(stem_of(&f.exe).as_str(), "java" | "javaw") { f } else { Foreground { title: String::new(), ..f } });
        let started = self.started;
        let alive = |pid: u32| start_of(pid).is_some_and(|s| same_start(s, started));
        let settled = match &self.game {
            Some(g) => alive(g.pid),
            None => !front.as_ref().is_some_and(|f| f.fullscreen),
        };
        let same = self.looked.as_ref().is_some_and(|(at, r, f, n)| now - at < LOOK_SECS && r == rules && *f == front && *n == scans);
        if settled && same && self.mem.pending_target.is_none() {
            return self.game.clone().map(|g| Found { sure: false, ..g });
        }
        let seen = see();
        let prefs = Prefs { desktop: true, apps: &rules.apps, auto: rules.auto, pick: &rules.pick, pick_path: &rules.pick_path, games: &rules.games, not_games: &rules.not_games, seen: &seen.games };
        let env = Env { window_capture: true, dda: false, d3d_fullscreen: false, now };
        let d = decide(&seen.wins, &seen.lib, &prefs, &env, &mut self.mem, &alive);
        self.looked = Some((now, rules.clone(), front, scans));
        let next = match (d.window, &self.mem.target) {
            (Some(i), _) => Some(Found { name: d.why.game.clone(), pid: seen.wins[i].pid, exe: seen.wins[i].exe.clone(), sure: d.strong, why: d.why.evidence.clone() }),
            (None, Some(_)) => self.game.clone().map(|g| Found { sure: false, ..g }),
            (None, None) => None,
        };
        let kept = matches!((&self.game, &next), (Some(a), Some(b)) if a.pid == b.pid && a.exe == b.exe) && settled;
        if !kept {
            self.started = next.as_ref().and_then(|g| start_of(g.pid)).unwrap_or(0);
        }
        self.game = next.clone();
        next
    }
}

pub fn name_of(w: &WinInfo, seen: &[Game], lib: &Library) -> String {
    let stem = stem_of(&w.exe);
    if games::known_exe_name(&stem).is_some() || stem == "javaw" || stem == "java" || seen.iter().any(|g| !g.exe.is_empty() && g.exe.eq_ignore_ascii_case(&w.exe)) {
        return games::name_for(w, seen);
    }
    if let Some(i) = lib.find(&w.exe) {
        let n = games::found_name(&i.name);
        if n != games::DESKTOP {
            return n;
        }
    }
    use std::collections::HashMap;
    use std::sync::Mutex;
    static NAMES: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);
    let key = w.exe.to_lowercase();
    if let Some(n) = NAMES.lock().unwrap().as_ref().and_then(|m| m.get(&key).cloned()) {
        return n;
    }
    let n = games::name_for(w, seen);
    NAMES.lock().unwrap().get_or_insert_with(HashMap::new).insert(key, n.clone());
    n
}

pub fn self_test(check: &mut dyn FnMut(&str, bool, String), dir: &Path) {
    test_library(check, dir);
    test_scenarios(check);
    test_debounce(check);
    test_desktop(check);
    test_follow(check);
}

fn w(hwnd: u64, pid: u32, exe: &str) -> WinInfo {
    WinInfo { hwnd, pid, exe: exe.into(), width: 1920, height: 1080, caption: true, ..Default::default() }
}

fn env(now: f64) -> Env {
    Env { window_capture: true, dda: false, d3d_fullscreen: false, now }
}

fn test_library(check: &mut dyn FnMut(&str, bool, String), dir: &Path) {
    let _ = std::fs::remove_dir_all(dir);
    let steam = dir.join("Steam");
    let other = dir.join("D_drive").join("SteamLibrary");
    let _ = std::fs::create_dir_all(steam.join("steamapps"));
    let _ = std::fs::create_dir_all(other.join("steamapps"));
    let vdf = format!(
        "\"libraryfolders\"\n{{\n\t\"0\"\n\t{{\n\t\t\"path\"\t\t\"{}\"\n\t\t\"apps\" {{ \"570\" \"1\" }}\n\t}}\n\t\"1\"\n\t{{\n\t\t\"path\"\t\t\"{}\"\n\t}}\n}}\n",
        steam.to_string_lossy().replace('\\', "\\\\"),
        other.to_string_lossy().replace('\\', "\\\\")
    );
    let _ = std::fs::write(steam.join("steamapps").join("libraryfolders.vdf"), vdf);
    let _ = std::fs::write(steam.join("steamapps").join("appmanifest_570.acf"), "\"AppState\"\n{\n\t\"appid\"\t\t\"570\"\n\t\"name\"\t\t\"Dota 2\"\n\t\"installdir\"\t\t\"dota 2 beta\"\n}\n");
    let _ = std::fs::write(other.join("steamapps").join("appmanifest_1145360.acf"), "\"AppState\" { \"appid\" \"1145360\" \"name\" \"Hades\" \"installdir\" \"Hades\" }");
    let _ = std::fs::write(other.join("steamapps").join("appmanifest_228980.acf"), "\"AppState\" { \"appid\" \"228980\" \"name\" \"Steamworks Common Redistributables\" \"installdir\" \"Steamworks Shared\" }");
    let _ = std::fs::write(other.join("steamapps").join("appmanifest_99.acf"), "\"AppState\" { \"appid\" \"99\" \"name\" \"Broken");
    let _ = std::fs::write(other.join("steamapps").join("appmanifest_98.acf"), [0xffu8, 0xfe, 0x00, 0x01]);
    let st = steam_installs(&steam);
    let names: Vec<&str> = st.iter().map(|i| i.name.as_str()).collect();
    check("library: Steam lists its own folder and a library on another drive", names.contains(&"Dota 2") && names.contains(&"Hades"), format!("{names:?}"));
    check("library: Steam's redistributables and broken manifests are left out", st.len() == 2, format!("{} installs", st.len()));
    let hades = st.iter().find(|i| i.name == "Hades");
    check("library: an install's folder is steamapps\\common\\<installdir>", hades.is_some_and(|i| i.dir.ends_with("\\steamlibrary\\steamapps\\common\\hades\\")), format!("{:?}", hades.map(|i| &i.dir)));
    check("library: the old libraryfolders format (numbered paths) is read too", steam_library_paths("\"LibraryFolders\" { \"TimeNextStatsReport\" \"1\" \"1\" \"E:\\\\Games\\\\Steam\" }") == ["E:\\Games\\Steam"], String::new());
    check("library: a missing Steam folder gives nothing, no error", steam_installs(&dir.join("nope")).is_empty(), String::new());

    let epic = dir.join("Manifests");
    let _ = std::fs::create_dir_all(&epic);
    let item = |name: &str, loc: &str, cats: &str| format!("{{\"DisplayName\":\"{name}\",\"InstallLocation\":\"{}\",\"AppCategories\":[{cats}],\"LaunchExecutable\":\"x.exe\"}}", loc.replace('\\', "\\\\"));
    let _ = std::fs::write(epic.join("A.item"), item("Fortnite", r"C:\Program Files\Epic Games\Fortnite", "\"public\",\"games\",\"applications\""));
    let _ = std::fs::write(epic.join("B.item"), item("Unreal Engine", r"C:\Program Files\Epic Games\UE_5.4", "\"public\",\"engines\""));
    let _ = std::fs::write(epic.join("C.item"), "{ not json");
    let _ = std::fs::write(epic.join("D.item"), item("Rocket League", r"D:\Epic\rocketleague", "\"games\""));
    let ep = epic_installs(&epic);
    let names: Vec<&str> = ep.iter().map(|i| i.name.as_str()).collect();
    check("library: Epic games from the .item manifests; the engine and a broken file are left out", names.len() == 2 && names.contains(&"Fortnite") && names.contains(&"Rocket League"), format!("{names:?}"));

    let riot = riot_installs(r#"{"associated_client":{"C:/Riot Games/VALORANT/live/":"C:/Riot Games/Riot Client/RiotClientServices.exe","D:/Riot Games/League of Legends/":"x"},"rc_default":"x"}"#);
    check("library: Riot's installs, named after their folder", riot.len() == 2 && riot[0].name == "VALORANT" && riot[0].dir == "c:\\riot games\\valorant\\live\\" && riot[1].name == "League of Legends", format!("{riot:?}"));
    check("library: a broken Riot file gives nothing", riot_installs("{").is_empty(), String::new());

    let drive = dir.join("X");
    let _ = std::fs::create_dir_all(drive.join("XboxGames").join("Halo Infinite").join("Content"));
    let _ = std::fs::create_dir_all(drive.join("XboxGames").join("GameSave"));
    let _ = std::fs::create_dir_all(drive.join("XboxGames").join("Minecraft Launcher").join("Content"));
    let mut root = b"RGBX".to_vec();
    root.extend_from_slice(&1u32.to_le_bytes());
    for u in "XboxGames".encode_utf16().chain(Some(0)) {
        root.extend_from_slice(&u.to_le_bytes());
    }
    let _ = std::fs::write(drive.join(".GamingRoot"), &root);
    let xb = xbox_installs(&drive);
    check("library: Xbox / Game Pass games from the drive's .GamingRoot (its saves folder and launchers left out)", xb.len() == 1 && xb[0].name == "Halo Infinite" && xb[0].store == "xbox", format!("{xb:?}"));
    check("library: a .GamingRoot that is not one is ignored", gaming_root_folders(b"hello world!").is_empty(), String::new());
    let un = vec![("Blizzard Entertainment".to_string(), "Overwatch".to_string(), r"C:\Program Files (x86)\Overwatch".to_string()), ("Blizzard Entertainment".into(), "Battle.net".into(), r"C:\Program Files (x86)\Battle.net".into()), ("Valve".into(), "x".into(), r"C:\x".into())];
    let bz = uninstall_installs(&un, "Blizzard Entertainment", "blizzard", &["Battle.net"]);
    check("library: Blizzard games from uninstall entries, not Battle.net itself", bz.len() == 1 && bz[0].name == "Overwatch", format!("{bz:?}"));

    let lib = Library { installs: [st, ep].concat() };
    let exe = format!(r"{}\steamapps\common\Hades\x64\Hades.exe", other.to_string_lossy());
    check("library: an exe inside an install is found, with the install's name", lib.find(&exe).is_some_and(|i| i.name == "Hades" && i.store == "steam"), String::new());
    check("library: an exe outside every install is not", lib.find(r"C:\Tools\emu.exe").is_none(), String::new());
    let _ = std::fs::remove_dir_all(dir);
}

fn test_scenarios(check: &mut dyn FnMut(&str, bool, String)) {
    let lib = Library {
        installs: vec![
            Install { store: "steam", name: "Hades".into(), dir: r"d:\steamlibrary\steamapps\common\hades\".into() },
            Install { store: "epic", name: "Fortnite".into(), dir: r"c:\program files\epic games\fortnite\".into() },
            Install { store: "steam", name: "Some Indie".into(), dir: r"e:\games\indie\".into() },
        ],
    };
    let alive = |_: u32| true;
    let dead = |_: u32| false;
    let run = |wins: &[WinInfo], p: &Prefs, e: &Env, mem: &mut Memory| decide(wins, &lib, p, e, mem, &alive);
    let chrome = WinInfo { fullscreen: true, foreground: true, popup: true, caption: false, ..w(1, 10, r"C:\Program Files\Google\Chrome\Application\chrome.exe") };
    let emu = w(2, 11, r"C:\Tools\MyEmu\emu.exe");
    let pick_emu = Prefs { pick: "emu.exe", pick_path: r"c:\tools\myemu\emu.exe", ..Prefs::none() };

    let mut m = Memory::default();
    let d = run(&[chrome.clone(), emu.clone()], &pick_emu, &env(0.0), &mut m);
    check("scenario: the pick wins over a fullscreen browser in front", d.window == Some(1) && d.source == Source::Window && d.why.code == "window" && d.why.evidence == ["pick"], format!("{:?} {:?}", d.window, d.why));
    let old = Prefs { pick: "emu.exe", ..Prefs::none() };
    check("scenario: a 0.1.40 pick (file name only) still finds its program", run(&[emu.clone()], &old, &env(0.0), &mut Memory::default()).window == Some(0), String::new());
    let moved = w(3, 12, r"C:\Tools\MyEmu-2.1\emu.exe");
    check("scenario: the pick follows its program after an update moved it (same file name)", run(&[moved], &pick_emu, &env(0.0), &mut Memory::default()).window == Some(0), String::new());
    let be = w(4, 13, r"D:\Games\Shooter\Shooter_BE.exe");
    let pick_shooter = Prefs { pick: "shooter.exe", pick_path: r"d:\games\shooter\shooter.exe", ..Prefs::none() };
    check("scenario: the pick finds the game started as its anti-cheat twin (Shooter_BE.exe)", run(&[be.clone()], &pick_shooter, &env(0.0), &mut Memory::default()).window == Some(0), String::new());
    check("scenario: family() folds anti-cheat suffixes", family("FortniteClient-Win64-Shipping_EAC_EOS") == "fortniteclient-win64-shipping" && family("game_be.exe") == "game" && family("rust") == "rust", String::new());
    let launcher = WinInfo { width: 1000, height: 640, ..w(5, 14, r"E:\Games\Indie\Launcher\IndieLauncher.exe") };
    let game = WinInfo { popup: true, caption: false, fullscreen: true, ..w(6, 15, r"E:\Games\Indie\Bin\Indie.exe") };
    let pick_l = Prefs { pick: "indielauncher.exe", pick_path: r"e:\games\indie\launcher\indielauncher.exe", ..Prefs::none() };
    let mut m = Memory::default();
    let d = run(&[launcher.clone()], &pick_l, &env(0.0), &mut m);
    check("scenario: a picked launcher is recorded while it is all there is", d.window == Some(0), format!("{:?}", d.why));
    let d = run(&[launcher.clone(), game.clone()], &pick_l, &env(2.0), &mut m);
    let held = d.window == Some(0);
    let d = run(&[launcher.clone(), game.clone()], &pick_l, &env(6.5), &mut m);
    check("scenario: the game started from the picked launcher's folder takes over (after the hold)", held && d.window == Some(1) && d.why.evidence == ["handoff"], format!("{:?} {:?}", d.window, d.why));
    let steam_ui = WinInfo { width: 1200, height: 800, ..w(7, 16, r"C:\Program Files (x86)\Steam\steam.exe") };
    let hades = WinInfo { foreground: true, ..w(8, 17, r"D:\SteamLibrary\steamapps\common\Hades\x64\Hades.exe") };
    let pick_steam = Prefs { pick: "steam.exe", pick_path: r"c:\program files (x86)\steam\steam.exe", ..Prefs::none() };
    let d = run(&[steam_ui.clone(), hades.clone()], &pick_steam, &env(0.0), &mut Memory::default());
    check("scenario: Steam picked: the Steam game it started is recorded, not Steam's window", d.window == Some(1) && d.why.game == "Hades", format!("{:?} {:?}", d.window, d.why));
    let epic_launch = WinInfo { width: 900, height: 600, ..w(9, 18, r"C:\Program Files\Epic Games\Fortnite\FortniteGame\Binaries\Win64\FortniteLauncher.exe") };
    let fort = WinInfo { fullscreen: true, popup: true, caption: false, ..w(10, 19, r"C:\Program Files\Epic Games\Fortnite\FortniteGame\Binaries\Win64\FortniteClient-Win64-Shipping.exe") };
    let d = run(&[epic_launch.clone(), fort.clone()], &Prefs::none(), &env(0.0), &mut Memory::default());
    check("scenario: the game's window wins over the launcher of the same install", d.window == Some(1) && d.why.game == "Fortnite", format!("{:?} {:?}", d.window, d.why));
    check("scenario: a launcher alone is not a game", run(&[epic_launch.clone()], &Prefs::none(), &env(0.0), &mut Memory::default()).window.is_none(), String::new());
    let indie = w(11, 20, r"E:\Games\Indie\Bin\Indie.exe");
    let d = run(&[indie.clone()], &Prefs::none(), &env(0.0), &mut Memory::default());
    check("scenario: an exe inside a Steam install is a game with the install's name", d.window == Some(0) && d.why.game == "Some Indie" && d.why.evidence.contains(&"library:steam".to_string()), format!("{:?}", d.why));
    let valo = WinInfo { foreground: true, ..w(20, 30, r"C:\Riot Games\VALORANT\live\VALORANT.exe") };
    let mut m = Memory::default();
    let _ = run(&[valo.clone()], &Prefs::none(), &env(0.0), &mut m);
    let gone = run(&[], &Prefs::none(), &env(2.0), &mut m);
    check("scenario: its window gone while it runs: paused, waiting for its window, never the desktop", gone.window.is_none() && gone.source == Source::Park && gone.why.code == "waiting_window" && gone.why.game == "Valorant", format!("{:?} {:?}", gone.source, gone.why));
    let again = WinInfo { hwnd: 21, ..valo.clone() };
    let d = run(&[again.clone()], &Prefs::none(), &env(3.0), &mut m);
    check("scenario: the game's re-created window (new handle) is captured at once", d.window == Some(0) && d.source == Source::Window && m.target.as_ref().is_some_and(|t| t.0 == 21), format!("{:?}", d.why));
    let ended = decide(&[], &lib, &Prefs::none(), &env(5.0), &mut m, &dead);
    check("scenario: its process ended: no game, waiting", ended.source == Source::Wait && ended.why.code == "waiting", format!("{:?}", ended.why));
    let mut m = Memory::default();
    let _ = run(&[valo.clone()], &Prefs::none(), &env(0.0), &mut m);
    let mini = WinInfo { minimized: true, foreground: false, width: 0, height: 0, ..valo.clone() };
    let d = run(&[mini.clone()], &Prefs::none(), &env(2.0), &mut m);
    check("scenario: minimized (window capture): kept, it says minimized", d.window == Some(0) && d.source == Source::Window && d.why.code == "minimized", format!("{:?} {:?}", d.source, d.why));
    let uwp = WinInfo { cloaked: true, hosted: true, ..w(30, 40, r"C:\Program Files\WindowsApps\Microsoft.MinecraftUWP_1.21\Minecraft.Windows.exe") };
    let mut m = Memory::default();
    let d = run(&[WinInfo { cloaked: false, ..uwp.clone() }], &Prefs::none(), &env(0.0), &mut m);
    let shown = d.window == Some(0) && d.source == Source::Window;
    let d = run(&[uwp.clone()], &Prefs::none(), &env(2.0), &mut m);
    check("scenario: a store app's window (its own exe, not ApplicationFrameHost) is found; cloaked it pauses and says so", shown && d.source == Source::Park && d.why.code == "hidden", format!("{:?} {:?}", d.source, d.why));
    let frame = WinInfo { foreground: true, fullscreen: true, ..w(31, 41, r"C:\Windows\System32\ApplicationFrameHost.exe") };
    check("scenario: ApplicationFrameHost itself is never a game", run(&[frame], &Prefs::none(), &env(0.0), &mut Memory::default()).window.is_none(), String::new());
    let second = WinInfo { monitor: 1, fullscreen: true, foreground: true, ..valo.clone() };
    let d = run(&[second.clone()], &Prefs::none(), &Env { d3d_fullscreen: true, ..env(0.0) }, &mut Memory::default());
    check("scenario: exclusive fullscreen on monitor 2: its monitor 2 by Desktop Duplication", d.source == Source::MonitorDda && d.why.code == "exclusive" && d.why.monitor == 1, format!("{:?} {:?}", d.source, d.why));
    check("scenario: the log line says so", d.why.line().contains("exclusive fullscreen") && d.why.line().contains("monitor 2"), d.why.line());
    let fs = WinInfo { fullscreen: true, foreground: true, ..valo.clone() };
    let mut m = Memory::default();
    let d0 = run(&[fs.clone()], &Prefs::none(), &env(0.0), &mut m);
    m.failed.push(fs.hwnd);
    let d1 = run(&[fs.clone()], &Prefs::none(), &env(14.0), &mut m);
    let d2 = run(&[fs.clone()], &Prefs::none(), &env(18.5), &mut m);
    check("scenario: a fullscreen window whose capture gave no picture becomes exclusive: Desktop Duplication, at once", d0.source == Source::Window && d1.source == Source::MonitorDda && d2.source == Source::MonitorDda && d2.why.code == "exclusive", format!("{:?} {:?} {:?}", d0.source, d1.source, d2.source));
    let windowed = WinInfo { foreground: true, width: 1600, height: 900, ..valo.clone() };
    let mut m = Memory { failed: vec![windowed.hwnd], ..Default::default() };
    let d = run(&[windowed.clone()], &Prefs::none(), &env(0.0), &mut m);
    check("scenario: window capture refused on a windowed game: its monitor by the configured method, said so", d.source == Source::Monitor && d.why.code == "window_failed", format!("{:?} {:?}", d.source, d.why));
    let away = WinInfo { foreground: false, ..windowed.clone() };
    let d = run(&[away.clone()], &Prefs::none(), &env(1.0), &mut m);
    check("scenario: ... and paused at once when the game leaves the front (the desktop is never recorded)", d.source == Source::Park && d.why.code == "paused_away", format!("{:?} {:?}", d.source, d.why));
    let d = run(&[fs.clone()], &Prefs::none(), &Env { window_capture: false, dda: true, ..env(0.0) }, &mut Memory::default());
    check("scenario: no window capture here: the game's monitor by Desktop Duplication, said so", d.source == Source::MonitorDda && d.why.code == "no_window_capture", format!("{:?} {:?}", d.source, d.why));
    let ex = WinInfo { excluded: true, ..valo.clone() };
    let d = run(&[ex.clone()], &Prefs::none(), &env(0.0), &mut Memory::default());
    check("scenario: a game whose window asks to be left out of capture: recorded like any other, and said so (never an empty buffer)", d.source == Source::Window && d.why.code == "window" && d.why.excluded && d.why.line().contains("display affinity"), format!("{:?} {:?}", d.source, d.why));
    let ex_fs = WinInfo { fullscreen: true, foreground: true, ..ex.clone() };
    let d = run(&[ex_fs], &Prefs::none(), &Env { d3d_fullscreen: true, ..env(0.0) }, &mut Memory::default());
    check("scenario: ... in exclusive fullscreen: its monitor by Desktop Duplication, as for any exclusive game", d.source == Source::MonitorDda && d.why.code == "exclusive" && d.why.excluded, format!("{:?} {:?}", d.source, d.why));
    let denied_wins = [
        WinInfo { fullscreen: true, foreground: true, ..w(40, 50, r"C:\Users\me\AppData\Local\Discord\app-1.0\Discord.exe") },
        WinInfo { fullscreen: true, ..w(41, 51, r"C:\Program Files\obs-studio\bin\64bit\obs64.exe") },
        WinInfo { fullscreen: true, ..w(42, 52, r"C:\Windows\explorer.exe") },
        WinInfo { fullscreen: true, ..w(43, 53, r"D:\SteamLibrary\steamapps\common\wallpaper_engine\bin\wallpaperui.exe") },
        WinInfo { fullscreen: true, ..w(48, 58, r"D:\SteamLibrary\steamapps\common\CrosshairX\CrosshairX.exe") },
        WinInfo { fullscreen: true, ..w(44, 54, r"C:\Users\me\AppData\Local\Programs\Spotifast\spotifast.exe") },
        WinInfo { fullscreen: true, ..w(45, 55, r"C:\Program Files\VideoLAN\VLC\vlc.exe") },
        WinInfo { fullscreen: true, ..w(46, 56, r"C:\Program Files\Glint\glint.exe") },
        WinInfo { fullscreen: true, ..w(47, 57, r"C:\Windows\System32\GameBar.exe") },
    ];
    check("scenario: launchers, chat, capture tools, shell, wallpaper, players, Glint and the Game Bar are never games", run(&denied_wins, &Prefs::none(), &env(0.0), &mut Memory::default()).window.is_none(), String::new());
    check("scenario: every deny group is in one table", ["launcher", "browser", "chat", "capture", "overlay", "player", "editor", "tool", "shell"].iter().all(|k| DENY.iter().any(|(g, _)| g == k)) && denied("discord") == Some("chat") && denied("hades").is_none(), String::new());
    let never = ["valorant.exe".to_string()];
    let d = run(&[fs.clone()], &Prefs { not_games: &never, ..Prefs::none() }, &env(0.0), &mut Memory::default());
    check("scenario: \"never treat this as a game\" holds even fullscreen in front", d.window.is_none(), String::new());
    let unknown = WinInfo { fullscreen: true, popup: true, caption: false, ..w(50, 60, r"C:\Indie\Thing\thing.exe") };
    check("scenario: an unknown fullscreen game-like window counts (fullscreen + swap-chain window)", run(&[unknown.clone()], &Prefs::none(), &env(0.0), &mut Memory::default()).window == Some(0), String::new());
    let app = WinInfo { fullscreen: true, ..w(51, 61, r"C:\Apps\Reader\reader.exe") };
    let mut m = Memory::default();
    let a = run(&[app.clone()], &Prefs::none(), &env(0.0), &mut m).window;
    let front = WinInfo { foreground: true, ..app.clone() };
    let b = run(&[front.clone()], &Prefs::none(), &env(1.0), &mut m).window;
    let c = run(&[front.clone()], &Prefs::none(), &env(12.0), &mut m).window;
    check("scenario: a captioned app filling the screen is a game only after FRONT_SECS in front", a.is_none() && b.is_none() && c == Some(0), format!("{a:?} {b:?} {c:?}"));
    let d = run(&[fs.clone()], &Prefs { auto: false, ..Prefs::none() }, &env(0.0), &mut Memory::default());
    check("scenario: detection off and nothing picked: waiting, said so", d.source == Source::Wait && d.why.code == "auto_off", format!("{:?}", d.why));
    let d = run(&[fs.clone()], &pick_emu, &env(0.0), &mut Memory::default());
    check("scenario: the pick is not running: waiting for it, never another game", d.window.is_none() && d.why.code == "waiting_pick" && d.why.game == "emu", format!("{:?}", d.why));
    let splash = WinInfo { width: 480, height: 270, popup: true, caption: false, ..w(60, 70, r"C:\Tools\MyEmu\emu.exe") };
    let main = WinInfo { hwnd: 61, width: 1920, height: 1080, ..splash.clone() };
    let mut m = Memory::default();
    let _ = run(&[splash.clone()], &pick_emu, &env(0.0), &mut m);
    let d = run(&[main.clone()], &pick_emu, &env(2.0), &mut m);
    check("scenario: the picked program's splash, then its real window: the capture moves to the real window", d.window == Some(0) && m.target.as_ref().is_some_and(|t| t.0 == 61), String::new());
    let terr_lib = Library { installs: vec![Install { store: "steam", name: "Terraria".into(), dir: r"c:\program files (x86)\steam\steamapps\common\terraria\".into() }] };
    let tw = |wd: u32, ht: u32, full: bool, fg: bool| WinInfo { hwnd: 0x20b24, pid: 18516, exe: r"C:\Program Files (x86)\Steam\steamapps\common\Terraria\Terraria.exe".into(), class: "WindowsForms10.Window.8.app.0.141b42a_r6_ad1".into(), width: wd, height: ht, fullscreen: full, foreground: fg, caption: false, popup: false, ..Default::default() };
    let looks: [(f64, WinInfo, bool); 7] = [
        (799.0, tw(1920, 1200, true, true), false),
        (803.2, tw(1920, 1200, true, true), true),
        (805.3, tw(1280, 800, true, true), true),
        (807.4, tw(1280, 800, false, true), false),
        (809.5, tw(1280, 800, false, true), false),
        (811.5, tw(1280, 800, false, true), false),
        (825.7, tw(1280, 800, false, false), false),
    ];
    let mut m = Memory::default();
    let mut seen = Vec::new();
    for (t, win, d3d) in &looks {
        let d = decide(std::slice::from_ref(win), &terr_lib, &Prefs::none(), &Env { d3d_fullscreen: *d3d, ..env(*t) }, &mut m, &alive);
        seen.push((d.source, d.why.code.clone()));
    }
    check("laptop: a mode switch that only flashed D3D fullscreen leaves the game's window recorded, never its monitor", seen.iter().all(|(s, c)| *s == Source::Window && c == "window") && m.exclusive.is_empty(), format!("{seen:?}"));
    let mut m = Memory::default();
    let ex = tw(1920, 1200, true, true);
    let _ = decide(std::slice::from_ref(&ex), &terr_lib, &Prefs::none(), &Env { d3d_fullscreen: true, ..env(0.0) }, &mut m, &alive);
    let d1 = decide(std::slice::from_ref(&ex), &terr_lib, &Prefs::none(), &Env { d3d_fullscreen: true, ..env(4.5) }, &mut m, &alive);
    let away = WinInfo { minimized: true, foreground: false, fullscreen: false, width: 0, height: 0, ..ex.clone() };
    let d2 = decide(std::slice::from_ref(&away), &terr_lib, &Prefs::none(), &env(6.0), &mut m, &alive);
    let _ = decide(std::slice::from_ref(&ex), &terr_lib, &Prefs::none(), &Env { d3d_fullscreen: true, ..env(8.0) }, &mut m, &alive);
    let d3 = decide(std::slice::from_ref(&ex), &terr_lib, &Prefs::none(), &Env { d3d_fullscreen: true, ..env(12.5) }, &mut m, &alive);
    check("laptop: real exclusive fullscreen: its monitor by Desktop Duplication, paused while minimized, back on return (after the hold)", d1.source == Source::MonitorDda && d2.source == Source::Park && d2.why.code == "minimized" && m.exclusive.contains(&ex.hwnd) && d3.source == Source::MonitorDda && d3.why.code == "exclusive", format!("{:?} {:?} {:?} {:?}", d1.source, d2.why.code, d3.source, d3.why.code));
    let windowed = tw(1600, 900, false, true);
    let w1 = decide(std::slice::from_ref(&windowed), &terr_lib, &Prefs::none(), &env(14.0), &mut m, &alive);
    let w2 = decide(std::slice::from_ref(&windowed), &terr_lib, &Prefs::none(), &env(18.5), &mut m, &alive);
    check("laptop: an exclusive game switched back to a window is recorded by its window again", m.exclusive.is_empty() && w2.source == Source::Window && w2.why.code == "window", format!("{:?} {:?}", w1.source, w2.source));
    let mut m = Memory::default();
    let _ = decide(std::slice::from_ref(&ex), &terr_lib, &Prefs::none(), &Env { d3d_fullscreen: true, ..env(0.0) }, &mut m, &alive);
    let _ = decide(std::slice::from_ref(&ex), &terr_lib, &Prefs::none(), &Env { d3d_fullscreen: true, ..env(4.5) }, &mut m, &alive);
    let maxed = WinInfo { caption: true, ..tw(1920, 1170, true, true) };
    let g1 = decide(std::slice::from_ref(&maxed), &terr_lib, &Prefs::none(), &env(6.5), &mut m, &alive);
    let g2 = decide(std::slice::from_ref(&maxed), &terr_lib, &Prefs::none(), &env(11.0), &mut m, &alive);
    check("laptop: exclusive, then \"Go Windowed\" to a maximized window: no longer exclusive, its window recorded (after the hold)", g1.source == Source::MonitorDda && g2.source == Source::Window && g2.why.code == "window" && m.exclusive.is_empty(), format!("{:?} {:?}", g1.source, g2.source));

    let tml_lib = Library { installs: vec![Install { store: "steam", name: "tModLoader".into(), dir: r"c:\program files (x86)\steam\steamapps\common\tmodloader\".into() }] };
    let tml = |wd: u32, ht: u32, full: bool| WinInfo { hwnd: 0x17045a, pid: 17312, exe: r"C:\Program Files (x86)\Steam\steamapps\common\tModLoader\dotnet\dotnet.exe".into(), class: "SDL_app".into(), width: wd, height: ht, fullscreen: full, foreground: true, caption: !full, popup: full, ..Default::default() };
    let mut m = Memory { failed: vec![0x17045a], ..Default::default() };
    let f1 = decide(&[tml(800, 720, false)], &tml_lib, &Prefs::none(), &env(0.0), &mut m, &alive);
    let f2 = decide(&[tml(800, 720, false)], &tml_lib, &Prefs::none(), &env(2.0), &mut m, &alive);
    let kept = m.failed.contains(&0x17045a);
    let g1 = decide(&[tml(1920, 1200, true)], &tml_lib, &Prefs::none(), &env(4.0), &mut m, &alive);
    let g2 = decide(&[tml(1920, 1200, true)], &tml_lib, &Prefs::none(), &env(8.5), &mut m, &alive);
    check("laptop: a failed window gets another chance once it changes mode (its window again, not its monitor for life)", f1.why.code == "window_failed" && f2.source == Source::Monitor && kept && m.failed.is_empty() && m.exclusive.is_empty() && g1.source != Source::Window && g2.source == Source::Window && g2.why.code == "window", format!("{:?} {:?} {:?} {:?}", f1.source, f2.source, g1.source, g2.source));
    let mut m = Memory::default();
    let _ = decide(&[tml(800, 720, false)], &tml_lib, &Prefs::none(), &env(0.0), &mut m, &alive);
    m.failed.push(0x17045a);
    let now_fg = decide(&[tml(800, 720, false)], &tml_lib, &Prefs::none(), &env(2.0), &mut m, &alive);
    let mut m2 = Memory::default();
    let _ = decide(&[tml(800, 720, false)], &tml_lib, &Prefs::none(), &env(0.0), &mut m2, &alive);
    m2.failed.push(0x17045a);
    let away = WinInfo { foreground: false, ..tml(800, 720, false) };
    let now_bg = decide(std::slice::from_ref(&away), &tml_lib, &Prefs::none(), &env(2.0), &mut m2, &alive);
    check("laptop: a failed window capture is left at once, its reason with it (its monitor in front, paused away)", now_fg.source == Source::Monitor && now_fg.why.code == "window_failed" && now_bg.source == Source::Park && now_bg.why.code == "paused_away", format!("{:?} {} / {:?} {}", now_fg.source, now_fg.why.code, now_bg.source, now_bg.why.code));
    let other_dotnet = WinInfo { exe: r"C:\Program Files\dotnet\dotnet.exe".into(), class: "HwndWrapper".into(), ..w(0x5150, 77, r"C:\Program Files\dotnet\dotnet.exe") };
    check("laptop: tModLoader's dotnet.exe is a game by its install; another dotnet.exe is not", decide(&[tml(800, 720, false)], &tml_lib, &Prefs::none(), &env(0.0), &mut Memory::default(), &alive).why.game == "tModLoader" && decide(std::slice::from_ref(&other_dotnet), &tml_lib, &Prefs::none(), &env(0.0), &mut Memory::default(), &alive).window.is_none(), String::new());

    let d = run(&[chrome.clone(), indie.clone(), fs.clone()], &Prefs::none(), &env(0.0), &mut Memory::default());
    check("scenario: the menu's candidates are the games with their evidence, best first, the browser left out", d.candidates.len() == 2 && d.candidates[0].exe == "valorant.exe" && d.candidates[0].evidence.contains(&"known".to_string()) && d.candidates.iter().all(|c| c.exe != "chrome.exe"), format!("{:?}", d.candidates.iter().map(|c| (&c.exe, &c.evidence)).collect::<Vec<_>>()));
}

fn test_debounce(check: &mut dyn FnMut(&str, bool, String)) {
    let lib = Library::default();
    let alive = |_: u32| true;
    let a = WinInfo { foreground: true, ..w(100, 1, r"C:\Riot Games\VALORANT\live\VALORANT.exe") };
    let b = w(200, 2, r"D:\SteamLibrary\steamapps\common\Counter-Strike Global Offensive\game\bin\win64\cs2.exe");
    let fg = |x: &WinInfo, on: bool| WinInfo { foreground: on, ..x.clone() };
    let mut m = Memory::default();
    let mut flips = 0;
    let mut last = None;
    for k in 0..20 {
        let front_a = k % 2 == 0;
        let d = decide(&[fg(&a, front_a), fg(&b, !front_a)], &lib, &Prefs::none(), &env(k as f64), &mut m, &alive);
        let t = d.window.map(|i| [100u64, 200][i]);
        if last.is_some() && t != last {
            flips += 1;
        }
        last = t;
    }
    check("debounce: alt-tab between two games every second never moves the capture", flips == 0 && last == Some(100), format!("{flips} flips"));
    let mut m = Memory::default();
    let _ = decide(&[fg(&a, true), fg(&b, false)], &lib, &Prefs::none(), &env(0.0), &mut m, &alive);
    let t1 = decide(&[fg(&a, false), fg(&b, true)], &lib, &Prefs::none(), &env(2.0), &mut m, &alive).window;
    let t2 = decide(&[fg(&a, false), fg(&b, true)], &lib, &Prefs::none(), &env(2.0 + HOLD_SECS - 0.1), &mut m, &alive).window;
    let t3 = decide(&[fg(&a, false), fg(&b, true)], &lib, &Prefs::none(), &env(2.0 + HOLD_SECS), &mut m, &alive).window;
    check("debounce: another game played in front takes over only after it held HOLD_SECS (fake clock)", t1 == Some(0) && t2 == Some(0) && t3 == Some(1), format!("{t1:?} {t2:?} {t3:?}"));
    let mut m = Memory { failed: vec![100], ..Default::default() };
    let win_a = WinInfo { width: 1600, height: 900, ..a.clone() };
    let mut sources = Vec::new();
    for k in 0..10 {
        let d = decide(&[fg(&win_a, k % 2 == 0)], &lib, &Prefs::none(), &env(k as f64), &mut m, &alive);
        sources.push(d.source);
    }
    let restarts = sources.windows(2).filter(|p| p[0] != p[1]).count();
    check("debounce: a monitor source alt-tabbed every second pauses once and does not restart every second", sources[0] == Source::Monitor && restarts == 1 && sources[1..].iter().all(|s| *s == Source::Park), format!("{sources:?}"));
    let mut later = Vec::new();
    for k in 10..16 {
        later.push(decide(&[fg(&win_a, true)], &lib, &Prefs::none(), &env(k as f64), &mut m, &alive).source);
    }
    check("debounce: back in front for good: the monitor capture resumes after the hold", later[0] == Source::Park && later.last() == Some(&Source::Monitor), format!("{later:?}"));
    let mut m = Memory::default();
    let _ = decide(&[fg(&a, true), fg(&b, false)], &lib, &Prefs::none(), &env(0.0), &mut m, &alive);
    let p = Prefs { pick: "cs2.exe", ..Prefs::none() };
    let d = decide(&[fg(&a, true), fg(&b, false)], &lib, &p, &env(0.5), &mut m, &alive);
    check("debounce: a new pick is followed at once", d.window == Some(1) && d.why.evidence == ["pick"], format!("{:?}", d.why));
}

fn test_desktop(check: &mut dyn FnMut(&str, bool, String)) {
    let lib = Library { installs: vec![Install { store: "steam", name: "Hades".into(), dir: r"d:\steamlibrary\steamapps\common\hades\".into() }] };
    let alive = |_: u32| true;
    let base = Prefs { desktop: true, ..Prefs::none() };
    let at = |x: &WinInfo, front: bool| WinInfo { foreground: front, ..x.clone() };
    let full = |hwnd: u64, pid: u32, exe: &str| WinInfo { fullscreen: true, popup: true, caption: false, ..w(hwnd, pid, exe) };
    // One list of windows every 2 s; which process is the game after each.
    let play_as = |looks: &[&[WinInfo]], p: &Prefs, m: &mut Memory, from: f64, alive: &dyn Fn(u32) -> bool| -> Vec<Option<u32>> {
        looks
            .iter()
            .enumerate()
            .map(|(k, wins)| {
                decide(wins, &lib, p, &env(from + 2.0 * k as f64), m, alive);
                m.target.as_ref().map(|t| t.1)
            })
            .collect()
    };
    let play = |looks: &[&[WinInfo]], p: &Prefs| play_as(looks, p, &mut Memory::default(), 0.0, &alive);
    let still = |wins: &[WinInfo], looks: usize, p: &Prefs| play(&vec![wins; looks], p);
    let hades = full(1, 10, r"D:\SteamLibrary\steamapps\common\Hades\x64\Hades.exe");
    let away = WinInfo { minimized: true, fullscreen: false, width: 0, height: 0, ..hades.clone() };
    let cs2 = w(2, 20, r"D:\SteamLibrary\steamapps\common\Counter-Strike Global Offensive\game\bin\win64\cs2.exe");
    let video = full(3, 30, r"C:\Apps\Movies\movies.exe");
    let forked = WinInfo { class: "Chrome_WidgetWin_1".into(), ..full(4, 40, r"C:\Apps\Forked\forked.exe") };
    let chat = at(&w(5, 50, r"C:\Users\me\AppData\Local\Discord\app-1.0\Discord.exe"), true);
    let indie = full(6, 60, r"C:\Indie\Thing\thing.exe");
    let (ten, sixty) = (Some(10), Some(60));

    let in_video: &[WinInfo] = &[at(&video, true), away.clone()];
    let got = play(&[&[at(&hades, true)], in_video, in_video, in_video, in_video, in_video, in_video, in_video, &[at(&hades, true), at(&video, false)]], &base);
    check("desktop: alt-tab from a game to a fullscreen video app never moves the game", got == [ten; 9], format!("{got:?}"));
    let got = play(&[&[at(&video, true), at(&hades, false)]], &base);
    check("desktop: a fullscreen video app in front of a game at the first look: the game, not the app", got == [ten], format!("{got:?}"));
    let got = play(&[&[at(&video, true)], &[at(&video, true), at(&hades, false)], &[at(&video, true), at(&hades, false)], &[at(&video, true), at(&hades, false)]], &base);
    check("desktop: a game found later takes over from a window that only looks like one, also from behind it", got == [Some(30), Some(30), Some(30), ten], format!("{got:?}"));
    let got = play(&[&[at(&hades, true)], &[at(&video, true)], &[at(&video, true)], &[at(&video, true)], &[at(&video, true)]], &base);
    check("desktop: the game's window is gone but it runs: a fullscreen app does not take its place", got == [ten; 5], format!("{got:?}"));

    let got = still(&[at(&forked, true)], 8, &base);
    check("desktop: an unlisted Chromium browser filling the screen is never the game", got == [None; 8], format!("{got:?}"));
    let got = still(&[at(&WinInfo { class: "MozillaWindowClass".into(), ..forked.clone() }, true)], 8, &base);
    check("desktop: nor is an unlisted Firefox one", got == [None; 8], format!("{got:?}"));
    let named = at(&full(7, 70, r"C:\Apps\Screen Recording.exe"), true);
    check("desktop: nor a program whose name is one of no game", still(&[named], 8, &base) == [None; 8], String::new());
    let maxed = at(&WinInfo { fullscreen: true, maximized: true, ..w(8, 80, r"C:\Apps\Reader\reader.exe") }, true);
    check("desktop: a maximized window over an auto-hide taskbar is not fullscreen, however long it is in front", still(&[maxed.clone()], 10, &base) == [None; 10], String::new());
    let java = WinInfo { fullscreen: true, maximized: true, ..at(&w(9, 90, r"C:\Program Files\Java\bin\javaw.exe"), true) };
    check("desktop: nor does it make a Java tool Minecraft", still(&[java.clone()], 8, &base) == [None; 8], String::new());

    let launcher = at(&full(11, 110, r"D:\Games\Shooter\ShooterLauncher.exe"), true);
    let in_dir = at(&full(12, 120, r"D:\Games\Shooter\Launcher\ui.exe"), true);
    let tool = at(&full(13, 130, r"D:\SteamLibrary\steamapps\common\Lossless Scaling\Scaling2.exe"), false);
    let shooter = at(&w(14, 140, r"D:\Games\Shooter\Shooter.exe"), false);
    let got = play(&[&[launcher.clone(), tool.clone()], &[in_dir.clone(), tool.clone()], &[launcher.clone(), shooter.clone()]], &base);
    check("desktop: a launcher in a game folder is not the game, the game beside it is", got == [None, None, Some(140)], format!("{got:?}"));
    let e = evidence(&WinInfo { fullscreen: false, popup: false, ..tool.clone() }, &base, &lib, false).unwrap_or_default();
    check("desktop: a tool sold on Steam is no game by its folder", !strong(&e), format!("{e:?}"));

    let both = |front: u32| [at(&hades, front == 10), at(&cs2, front == 20)];
    let (h, c) = (both(10), both(20));
    let talk = [chat.clone(), at(&hades, false), at(&cs2, false)];
    let got = play(&[&h, &h, &c, &c, &c, &talk, &talk, &talk, &talk, &h, &h, &h], &base);
    check("desktop: two games: the one in front, after the hold; in the chat the last one stays", got == [10, 10, 10, 10, 20, 20, 20, 20, 20, 20, 20, 10].map(Some), format!("{got:?}"));
    let quiet = [chat.clone(), away.clone(), at(&cs2, false)];
    let got = play(&[&h, &quiet, &quiet, &quiet, &quiet], &base);
    check("desktop: ... also when it is minimized meanwhile and the other one is not", got == [ten; 5], format!("{got:?}"));

    // The points alone would keep the first one for ever: 300 + 260 + 60 + 30 against 150.
    let dota_lib = Library { installs: vec![Install { store: "steam", name: "Dota 2".into(), dir: r"d:\steamlibrary\steamapps\common\dota 2 beta\".into() }] };
    let dota = full(16, 160, r"D:\SteamLibrary\steamapps\common\dota 2 beta\game\bin\win64\dota2.exe");
    let mut m = Memory::default();
    let mut got = Vec::new();
    for k in 0..5 {
        decide(&[at(&dota, k == 0), at(&shooter, k > 0)], &dota_lib, &base, &env(2.0 * k as f64), &mut m, &alive);
        got.push(m.target.as_ref().map(|t| t.1));
    }
    check("desktop: a famous game left borderless behind gives way to a less known one in front, after the hold", got == [160, 160, 160, 140, 140].map(Some), format!("{got:?}"));
    let false_entry = [Game { name: "Movies".into(), exe: video.exe.clone(), ..Default::default() }];
    let got = play(&[&[at(&hades, true)], in_video, in_video, in_video, in_video, in_video, in_video, in_video, in_video], &Prefs { seen: &false_entry, ..base });
    check("desktop: a minimized game stays the game under a fullscreen app of an old games list", got == [ten; 9], format!("{got:?}"));
    let got = play(&[&[at(&hades, true)], &[chat.clone(), at(&cs2, false)], &[chat.clone(), at(&cs2, false)], &[chat.clone(), at(&cs2, false)], &[at(&cs2, true)], &[at(&cs2, true)], &[at(&cs2, true)]], &base);
    check("desktop: a game without a window that still runs gives way to another one only when that is in front", got == [ten, ten, ten, ten, ten, ten, Some(20)], format!("{got:?}"));

    let gone = |pid: u32| move |p: u32| p != pid;
    let mut m = Memory::default();
    let _ = play_as(&[&[at(&hades, true)]], &base, &mut m, 0.0, &alive);
    let again = at(&WinInfo { hwnd: 101, pid: 11, ..hades.clone() }, true);
    let got = play_as(&[&[again.clone()]], &base, &mut m, 2.0, &gone(10));
    check("desktop: the game restarted with a new process: followed at once", got == [Some(11)], format!("{got:?}"));
    let got = play(&[&[at(&hades, true)], &[again.clone()], &[again.clone()], &[again.clone()]], &base);
    check("desktop: the game started itself anew and the first process still runs: followed after the hold", got == [ten, ten, ten, Some(11)], format!("{got:?}"));
    let mut m = Memory::default();
    let _ = play_as(&[&[at(&hades, true)]], &base, &mut m, 0.0, &alive);
    let reused = at(&WinInfo { hwnd: 102, pid: 10, ..w(0, 0, r"C:\Apps\Reader\reader.exe") }, true);
    let got = play_as(&[&[reused.clone()]], &base, &mut m, 2.0, &gone(10));
    check("desktop: its number given to another program after it ended: no game", got == [None] && !m.strong, format!("{got:?}"));
    let mut m = Memory::default();
    let _ = play_as(&[&[at(&hades, true)]], &base, &mut m, 0.0, &alive);
    let _ = play_as(&[&[at(&WinInfo { pid: 10, ..indie.clone() }, true)]], &base, &mut m, 2.0, &gone(10));
    check("desktop: ... or to one that looks like a game: a weak target, not a strong one", !m.strong && m.target.as_ref().is_some_and(|t| t.2 == "thing.exe"), format!("{:?}", m.target));

    let small = WinInfo { minimized: true, fullscreen: false, width: 0, height: 0, ..indie.clone() };
    let got = play(&[&[at(&indie, true)], &[chat.clone(), small.clone()], &[chat.clone(), small.clone()], &[at(&indie, true)]], &base);
    check("desktop: an unknown game that fills the screen is the game while nothing better runs, and stays while minimized", got == [sixty; 4], format!("{got:?}"));
    let d = decide(&[at(&indie, true)], &lib, &base, &env(0.0), &mut Memory::default(), &alive);
    let known = decide(&[at(&hades, true)], &lib, &base, &env(0.0), &mut Memory::default(), &alive);
    check("desktop: only a game on strong evidence is one to remember", !d.strong && known.strong, String::new());

    let old = |exe: &str| [Game { name: "Old".into(), exe: exe.into(), ..Default::default() }];
    let seen = old(&video.exe);
    let p = Prefs { seen: &seen, ..base };
    let windowed = WinInfo { fullscreen: false, popup: false, caption: true, ..at(&video, true) };
    let got = play(&[&[windowed.clone()], &[windowed.clone()], &[at(&hades, false), at(&video, true)], &[at(&hades, false), at(&video, true)]], &p);
    check("desktop: a program that got into the games list by mistake is no game in a window, and never one over a game", got == [None, None, ten, ten], format!("{got:?}"));
    let folder_game = [Game { name: "Shooter".into(), exe: shooter.exe.clone(), ..Default::default() }];
    let d = decide(&[at(&shooter, true)], &lib, &Prefs { seen: &folder_game, ..base }, &env(0.0), &mut Memory::default(), &alive);
    check("desktop: a game known by its folder stays one after it was seen", d.strong && d.why.evidence.contains(&"folder".to_string()), format!("{:?}", d.why.evidence));

    let pick = Prefs { pick: "thing.exe", pick_path: r"c:\indie\thing\thing.exe", ..base };
    let got = still(&[at(&hades, true), at(&indie, false)], 5, &pick);
    check("desktop: the pick is the game with another game in front", got == [sixty; 5], format!("{got:?}"));
    let got = still(&[at(&hades, true)], 5, &pick);
    check("desktop: the pick does not run: the game that does is found", got == [ten; 5], format!("{got:?}"));
    let got = still(&[at(&hades, true)], 5, &Prefs { auto: false, ..pick });
    check("desktop: ... but none when only the pick was wanted", got == [None; 5], format!("{got:?}"));
    let got = play(&[&[at(&hades, true)], &[at(&hades, true)], &[at(&hades, true), at(&indie, false)]], &pick);
    check("desktop: the pick takes over as soon as it runs", got == [ten, ten, sixty], format!("{got:?}"));
    let mut m = Memory::default();
    let _ = play_as(&[&[at(&hades, true), at(&indie, false)]], &base, &mut m, 0.0, &alive);
    let got = play_as(&[&[at(&hades, true), at(&indie, false)]], &pick, &mut m, 2.0, &alive);
    check("desktop: a new pick is followed at once", got == [sixty], format!("{got:?}"));
    let store = Prefs { pick: "steam.exe", pick_path: r"c:\program files (x86)\steam\steam.exe", ..base };
    let got = play(&[&[at(&hades, true)], &[], &[at(&hades, true)]], &store);
    check("desktop: a game started from a picked launcher stays while its window is made anew", got == [ten; 3], format!("{got:?}"));

    let marked = ["reader.exe".to_string(), "forked.exe".to_string()];
    let p = Prefs { games: &marked, ..base };
    let reader = w(8, 80, r"C:\Apps\Reader\reader.exe");
    let got = play(&[&[at(&reader, true)], &[at(&reader, true)]], &p);
    check("desktop: a program marked as a game is one, windowed too", got == [Some(80); 2] && play(&[&[at(&forked, true)]], &p) == [Some(40)], format!("{got:?}"));
    let never = ["hades.exe".to_string()];
    let mut m = Memory::default();
    let _ = play_as(&[&[at(&hades, true)]], &base, &mut m, 0.0, &alive);
    let got = play_as(&[&[at(&hades, true)]], &Prefs { not_games: &never, ..base }, &mut m, 2.0, &alive);
    check("desktop: \"never treat this as a game\" ends it at once", got == [None], format!("{got:?}"));

    let apps = ["hades".to_string(), "thing".to_string()];
    let own = Prefs { apps: &apps, ..base };
    let got = still(&[at(&indie, true)], 8, &own);
    check("desktop: a program with a track of its own is no game for filling the screen", got == [None; 8], format!("{got:?}"));
    let got = still(&[at(&hades, true)], 5, &own);
    check("desktop: ... but a real game stays the game", got == [ten; 5], format!("{got:?}"));
    let got = play(&[&[at(&hades, false), at(&indie, true)]], &Prefs { pick: "thing.exe", ..own });
    let by_mark = play(&[&[at(&hades, true)]], &Prefs { games: &never, ..own });
    check("desktop: ... unless it was picked or marked", got == [sixty] && by_mark == [ten], format!("{got:?} {by_mark:?}"));

    let mut m = Memory::default();
    let first = play_as(&[&[at(&indie, true)], &[at(&indie, true)], &[at(&indie, true)], &[at(&indie, true)], &[at(&indie, true)], &[at(&indie, true)], &[at(&indie, true)]], &base, &mut m, 0.0, &alive);
    let got = play_as(&[&[at(&indie, true)]], &own, &mut m, 14.0, &alive);
    check("desktop: ... and a guess stops being the game once it is added as a source", first[6] == sixty && got == [None], format!("{first:?} {got:?}"));

    let hidden = WinInfo { cloaked: true, ..hades.clone() };
    let got = play(&[&[hidden.clone()], &[at(&hades, true)], &[hidden.clone()]], &base);
    check("desktop: a hidden window starts no game, and ends none", got == [None, ten, ten], format!("{got:?}"));
    let uwp = at(&WinInfo { hosted: true, class: "ApplicationFrameWindow".into(), ..w(15, 150, r"C:\Program Files\WindowsApps\Microsoft.MinecraftUWP_1.21\Minecraft.Windows.exe") }, true);
    check("desktop: a store game is found by its own program", play(&[&[uwp]], &base) == [Some(150)], String::new());
}

fn test_follow(check: &mut dyn FnMut(&str, bool, String)) {
    use std::cell::{Cell, RefCell};
    let looks = Cell::new(0);
    let table: RefCell<Vec<(u32, u64)>> = RefCell::new(vec![(10, 500), (30, 600)]);
    let wins: RefCell<Vec<WinInfo>> = RefCell::new(Vec::new());
    let start_of = |pid: u32| table.borrow().iter().find(|(p, _)| *p == pid).map(|(_, s)| *s);
    let mut see = || {
        looks.set(looks.get() + 1);
        Seen { wins: wins.borrow().clone(), lib: Library::default(), games: Vec::new() }
    };
    let front = |w: &WinInfo| Some(Foreground { pid: w.pid, exe: w.exe.clone(), title: w.title.clone(), class: w.class.clone(), fullscreen: w.fullscreen });
    let rules = Rules { auto: true, ..Default::default() };
    let valo = WinInfo { foreground: true, ..w(1, 10, r"C:\Riot Games\VALORANT\live\VALORANT.exe") };
    let chat = WinInfo { foreground: true, title: "one".into(), ..w(2, 30, r"C:\Apps\Discord\Discord.exe") };
    let behind = WinInfo { foreground: false, ..valo.clone() };

    let mut f = Follow::default();
    *wins.borrow_mut() = vec![chat.clone()];
    let idle: Vec<bool> = (0..5).map(|k| f.look(&rules, front(&WinInfo { title: format!("page {k}"), ..chat.clone() }), 1, 2.0 * k as f64, &start_of, &mut see).is_none()).collect();
    check("follow: with no game and the same window in front, the windows are listed once", idle == [true; 5] && looks.get() == 1, format!("{} looks", looks.get()));
    let _ = f.look(&rules, front(&chat), 1, LOOK_SECS, &start_of, &mut see);
    let _ = f.look(&rules, front(&chat), 2, LOOK_SECS + 2.0, &start_of, &mut see);
    check("follow: listed again after LOOK_SECS, and once the store libraries were read", looks.get() == 3, format!("{} looks", looks.get()));

    *wins.borrow_mut() = vec![valo.clone()];
    let g = f.look(&rules, front(&valo), 2, 14.0, &start_of, &mut see);
    check("follow: a game in front is found at the next look, with its program, and is one to remember", g == Some(Found { name: "Valorant".into(), pid: 10, exe: valo.exe.clone(), sure: true, why: vec!["known".into()] }), format!("{g:?}"));
    let before = looks.get();
    let g = f.look(&rules, front(&valo), 2, 16.0, &start_of, &mut see);
    check("follow: nothing changed: the same game, without a new list", g.as_ref().is_some_and(|g| g.pid == 10 && !g.sure) && looks.get() == before, format!("{g:?}"));
    *wins.borrow_mut() = vec![chat.clone(), behind];
    let g = f.look(&rules, front(&chat), 2, 18.0, &start_of, &mut see);
    check("follow: it stays with another program in front", g.as_ref().is_some_and(|g| g.pid == 10), format!("{g:?}"));
    let never = Rules { not_games: vec!["valorant.exe".into()], ..rules.clone() };
    let g = f.look(&never, front(&chat), 2, 20.0, &start_of, &mut see);
    let back = f.look(&rules, front(&chat), 2, 22.0, &start_of, &mut see);
    check("follow: a changed mark counts at once, both ways", g.is_none() && back.is_some_and(|g| g.pid == 10), format!("{g:?}"));

    table.borrow_mut()[0].1 = 900;
    *wins.borrow_mut() = vec![chat.clone(), w(3, 10, r"C:\Apps\Reader\reader.exe")];
    let g = f.look(&rules, front(&chat), 2, 24.0, &start_of, &mut see);
    check("follow: the game ended and its number went to another program: no game, though nothing else changed", g.is_none(), format!("{g:?}"));
    *wins.borrow_mut() = vec![valo.clone()];
    let _ = f.look(&rules, front(&valo), 2, 26.0, &start_of, &mut see);
    let again = (f.started, table.borrow_mut().remove(0)).0;
    wins.borrow_mut().clear();
    let g = f.look(&rules, None, 2, 28.0, &start_of, &mut see);
    check("follow: the start time is the new process's, and a game that ended is gone", again == 900 && g.is_none(), format!("{again} {g:?}"));
    check("follow: a start time Windows does not tell never ends a game", same_start(0, 5) && same_start(5, 0) && same_start(5, 5) && !same_start(5, 6), String::new());
}
