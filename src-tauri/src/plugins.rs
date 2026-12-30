//! `plugin.json`:
//!   { "id": "stream", "name": "Stream", "version": "0.1.0",
//!     "description": "...", "author": "Glint developers",
//!     "min_glint": "0.1.53",  // optional: the oldest Glint it works with
//!     "ui": "stream.js",      // optional: a script run in the main window (ui/plugins.js gives it `Glint.register`)
//!     "css": "stream.css",    // optional: a stylesheet for it
//!     "api": true,            // optional: the plugin's own program talks to Glint over the local API
//!     "actions": [            // optional: actions a keybind can carry ("plugin:<id>:<action id>")
//!       { "id": "toggle", "label": "Start / stop streaming",
//!         "process": "live",                    // optional: the keybind starts / stops this process (below)
//!         "started": "Stream started", "stopped": "Stream stopped",
//!         "hold": false } ] }                  // optional (2.3): the script also hears the key's release (push to talk)
//!   An action without a process is the script's (2.3): pressed while Glint's window is closed, the
//!   window opens hidden and the script gets the press once it has loaded (`plugin_take_actions`).
//!
//! The local API: a TCP port on 127.0.0.1, its number and a random token written to
//! `<data_dir>\plugins\api.json` ({ port, token, pid, version }). One JSON object per line. The
//! first line a client sends is { "token": "..." }; a wrong token closes the connection. Then each
//! line is a request { "id", "method", "params" } and each answer { "id", "result" } or
//! { "id", "error" }.
//!   - "glint.hello" is answered here: { version, window_open, ready }.
//!   - Every other method is handed to the main window as the event "plugin-rpc" { rid, method,
//!     params }; a plugin's script answers with the command `plugin_reply` (rid, ok, value). The
//!     window is opened first if it is closed. `params.timeout_ms` (1 s .. 1 h, default 2 min)
//!     limits the wait.
use crate::core::Core;
use crate::util;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, Runtime, State, Webview};

type St<'a> = State<'a, Arc<Core>>;

pub const REGISTRY: &str = "https://raw.githubusercontent.com/swamie/glint/main/plugins";
const LOCKED: &str = "https://clips.glintclip.com/plugin";

#[derive(Deserialize, Serialize, Default, Clone, Debug)]
#[serde(default)]
pub struct Action {
    pub id: String,
    pub label: String,
    /// A process of this plugin the action starts or stops ("" = the action is the script's business).
    pub process: String,
    /// The overlay's words when the action started / stopped its process.
    pub started: String,
    pub stopped: String,
    /// The script hears the key's release too (`{ up: true }`): push to talk (Glint 2.3).
    pub hold: bool,
    pub unlisted: bool,
}

#[derive(Deserialize, Serialize, Default, Clone, Debug)]
#[serde(default)]
pub struct Manifest {
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: String,
    pub author: String,
    pub min_glint: String,
    pub ui: String,
    pub css: String,
    pub api: bool,
    /// The web hosts its script may talk to and open in the browser ("api.twitch.tv"): nothing else is reachable through `plugin_http` and `plugin_open`.
    pub hosts: Vec<String>,
    pub actions: Vec<Action>,
    pub downloads: Vec<Download>,
}

#[derive(Deserialize, Serialize, Default, Clone, Debug)]
#[serde(default)]
pub struct Download {
    pub id: String,
    pub name: String,
    /// https only.
    pub url: String,
    pub sha256: String,
    pub size: u64,
    /// A zip, unpacked into the download's folder (the zip itself is not kept).
    pub unzip: bool,
    /// The file name of a program inside the unpacked folder that `plugin_proc_start` may run ("" = none).
    pub run: String,
    /// More programs of the same download (0.1.56): `plugin_proc_start` runs one when its `program` names it.
    pub run_also: Vec<String>,
    /// A .tar.bz2 only (0.1.56): the files to keep of it, each the end of its path inside the archive
    /// ("bin/onnxruntime.dll"). Empty = everything.
    pub only: Vec<String>,
}

#[derive(Clone, Debug)]
pub struct Plugin {
    pub dir: PathBuf,
    pub manifest: Manifest,
    pub enabled: bool,
    pub official: bool,
    pub builtin: bool,
}

impl Plugin {
    fn problem(&self) -> String {
        let need = &self.manifest.min_glint;
        if !need.is_empty() && crate::update::newer(need, env!("CARGO_PKG_VERSION")) {
            return crate::vername::known(need).map_or("Needs a newer Glint".into(), |name| format!("Needs Glint {name} or newer"));
        }
        String::new()
    }
    fn runs(&self) -> bool {
        self.enabled && self.problem().is_empty()
    }
}

const RECEIPT: &str = ".official.json";

const BUILTIN: &[(&str, &str, &str, &str)] = &[(
    "recording",
    include_str!("../../plugins/builtin/recording/plugin.json"),
    include_str!("../../plugins/builtin/recording/recording.js"),
    include_str!("../../plugins/builtin/recording/recording.css"),
)];

fn builtins() -> Vec<Plugin> {
    BUILTIN
        .iter()
        .filter_map(|(id, manifest, _, _)| {
            let mut manifest: Manifest = serde_json::from_str(manifest).map_err(|e| util::log(&format!("plugins: built-in {id} has an unreadable plugin.json: {e}"))).ok()?;
            manifest.id = id.to_string();
            Some(Plugin { dir: util::data_dir().join("plugin-files").join(id), manifest, enabled: true, official: true, builtin: true })
        })
        .collect()
}

pub fn is_builtin(id: &str) -> bool {
    BUILTIN.iter().any(|b| b.0 == id)
}

pub fn plugins_dir() -> PathBuf {
    util::data_dir().join("plugins")
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 40 && id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-') && !id.starts_with('-')
}

pub fn all() -> Vec<Plugin> {
    let Ok(rd) = fs::read_dir(plugins_dir()) else { return Vec::new() };
    let mut out: Vec<Plugin> = rd
        .flatten()
        .map(|e| e.path())
        .filter(|d| d.is_dir())
        .filter_map(|dir| {
            let text = fs::read_to_string(dir.join("plugin.json")).ok()?;
            let mut manifest: Manifest = match serde_json::from_str(&text) {
                Ok(m) => m,
                Err(e) => {
                    util::log(&format!("plugins: {} has an unreadable plugin.json: {e}", dir.display()));
                    return None;
                }
            };
            manifest.id = dir.file_name()?.to_string_lossy().into_owned();
            if manifest.name.is_empty() {
                manifest.name = manifest.id.clone();
            }
            if is_builtin(&manifest.id) {
                return None;
            }
            let enabled = !dir.join("disabled").exists();
            let official = dir.join(RECEIPT).is_file();
            Some(Plugin { dir, manifest, enabled, official, builtin: false })
        })
        .collect();
    out.sort_by(|a, b| a.dir.cmp(&b.dir));
    out
}

pub fn installed() -> Vec<Plugin> {
    builtins().into_iter().chain(all().into_iter().filter(Plugin::runs)).collect()
}

fn find(id: &str) -> Option<Plugin> {
    all().into_iter().find(|p| p.manifest.id == id)
}

static READY: AtomicBool = AtomicBool::new(false);
static LOADED: Mutex<Option<Vec<(String, String)>>> = Mutex::new(None);

pub fn on_page_load<R: Runtime>(webview: &Webview<R>, finished: bool) {
    if webview.label() == "main" && !finished {
        READY.store(false, Ordering::SeqCst);
        crate::plugstuck::page_gone();
        PAGE_BUSY.lock().unwrap().clear();
    }
}

fn read_inside(p: &Plugin, name: &str) -> Option<String> {
    if name.is_empty() {
        return None;
    }
    if p.builtin {
        let b = BUILTIN.iter().find(|b| b.0 == p.manifest.id)?;
        return Some(if name.ends_with(".css") { b.3 } else { b.2 }.to_string());
    }
    let path = p.dir.join(name);
    let inside = path.canonicalize().ok().zip(p.dir.canonicalize().ok()).is_some_and(|(f, d)| f.starts_with(d));
    if !inside {
        util::log(&format!("plugins: {} names a file that is not in its folder: {name}", p.manifest.id));
        return None;
    }
    fs::read_to_string(&path).ok()
}

fn stuck_key(id: &str, version: &str) -> (String, String) {
    (id.into(), if is_builtin(id) { format!("{version} in Glint {}", env!("CARGO_PKG_VERSION")) } else { version.into() })
}

fn boot_json(p: &Plugin, stuck_at: Option<u64>) -> Value {
    let m = &p.manifest;
    let file = |name: &str| if stuck_at.is_none() { read_inside(p, name).unwrap_or_default() } else { String::new() };
    let js = file(&m.ui);
    if stuck_at.is_some() {
        util::log(&format!("plugins: {} {} is left out: it froze the window", m.id, m.version));
    } else if !js.is_empty() {
        util::log(&format!("plugins: loading {} {}", m.id, m.version));
    }
    json!({ "id": m.id, "name": m.name, "version": m.version, "author": m.author, "js": js, "css": file(&m.css), "actions": m.actions, "builtin": p.builtin, "stuck_at": stuck_at })
}

#[tauri::command(async)]
pub fn plugins_boot() -> Vec<Value> {
    let list = installed();
    *LOADED.lock().unwrap() = Some(list.iter().filter(|p| !p.builtin).map(|p| (p.manifest.id.clone(), p.manifest.version.clone())).collect());
    let left_out = crate::plugstuck::left_out(&list.iter().map(|p| stuck_key(&p.manifest.id, &p.manifest.version)).collect::<Vec<_>>());
    list.iter().map(|p| boot_json(p, left_out.get(&p.manifest.id).map(|s| s.at))).collect()
}

#[tauri::command(async)]
pub fn plugin_loading(app: AppHandle, id: Option<String>, version: String) {
    crate::plugstuck::goes_on(&app, id.filter(|i| !i.is_empty()).map(|i| stuck_key(&i, &version)));
}

#[tauri::command(async)]
pub fn plugin_try_again(id: String) -> Result<Value, String> {
    let p = installed().into_iter().find(|p| p.manifest.id == id).ok_or("This plugin is not installed or is switched off")?;
    crate::plugstuck::forget(&id);
    Ok(boot_json(&p, None))
}

fn state_json() -> Value {
    let list = all();
    let now: Vec<(String, String)> = list.iter().filter(|p| p.runs()).map(|p| (p.manifest.id.clone(), p.manifest.version.clone())).collect();
    let loaded = LOADED.lock().unwrap().clone();
    let installed: Vec<Value> = list
        .iter()
        .map(|p| {
            let m = &p.manifest;
            json!({ "id": m.id, "name": m.name, "version": m.version, "description": m.description, "author": m.author, "enabled": p.enabled, "official": p.official, "problem": p.problem(), "actions": m.actions })
        })
        .collect();
    json!({ "installed": installed, "restart": loaded.is_some_and(|l| l != now), "glint": env!("CARGO_PKG_VERSION") })
}

#[tauri::command(async)]
pub fn plugins_state() -> Value {
    state_json()
}

#[derive(Deserialize, Serialize, Default, Clone, Debug)]
#[serde(default)]
struct FileRef {
    path: String,
    sha256: String,
    size: u64,
}

#[derive(Deserialize, Serialize, Default, Clone, Debug)]
#[serde(default)]
struct Listing {
    id: String,
    name: String,
    description: String,
    author: String,
    version: String,
    min_glint: String,
    icon: String,
    tag: String,
    locked: bool,
    files: Vec<FileRef>,
}

#[derive(Deserialize, Serialize, Default, Clone, Debug)]
#[serde(default)]
struct Index {
    schema: u32,
    plugins: Vec<Listing>,
    retired: Vec<String>,
}

fn market_cache() -> PathBuf {
    plugins_dir().join("market.json")
}

fn newest_index() -> PathBuf {
    plugins_dir().join("market.newest")
}

fn check_index(index: &[u8]) -> Result<(), String> {
    let rules = crate::signed::Rules::built_in();
    if !rules.on() {
        return Ok(());
    }
    let signature = crate::update::fetch_signature(&format!("{REGISTRY}/index.json{}", crate::signed::ENDING)).map_err(|why| format!("Could not reach the plugin list: {why}"))?;
    if signature.is_none() {
        util::log("plugins: the plugin list has no signature");
    }
    let newest = fs::read_to_string(newest_index()).unwrap_or_default();
    match rules.index(index, signature.as_deref(), &newest) {
        Ok(Some(keep)) => {
            let _ = fs::create_dir_all(plugins_dir());
            let _ = util::write_atomic(&newest_index(), keep);
            Ok(())
        }
        Ok(None) => Ok(()),
        Err(why) => {
            util::log(&format!("plugins: the plugin list is refused: {why}"));
            Err(crate::signed::E_INDEX.into())
        }
    }
}

fn fetch_index() -> Result<Index, String> {
    let out = crate::update::curl().args(["--max-time", "20"]).arg(format!("{REGISTRY}/index.json")).stderr(Stdio::piped()).output().map_err(|e| format!("Could not run curl.exe: {e}"))?;
    if !out.status.success() {
        return Err(format!("Could not reach the plugin list: {}", util::last_lines(&out.stderr, 1)));
    }
    check_index(&out.stdout)?;
    let index: Index = serde_json::from_slice(&out.stdout).map_err(|e| format!("The plugin list could not be read: {e}"))?;
    if index.schema > 1 {
        return Err("The plugin list is made for a newer Glint. Update Glint first.".into());
    }
    let _ = fs::create_dir_all(plugins_dir());
    let _ = fs::write(market_cache(), &out.stdout);
    Ok(index)
}

#[tauri::command(async)]
pub fn plugins_market() -> Value {
    let public = |i: &Index| -> Vec<Value> {
        i.plugins
            .iter()
            .filter(|l| valid_id(&l.id))
            .map(|l| json!({ "id": l.id, "name": l.name, "description": l.description, "author": l.author, "version": l.version, "min_glint": l.min_glint, "icon": l.icon, "tag": l.tag, "locked": l.locked,
                "size": l.files.iter().map(|f| f.size).sum::<u64>(), "too_new": !l.min_glint.is_empty() && crate::update::newer(&l.min_glint, env!("CARGO_PKG_VERSION")) }))
            .collect()
    };
    match fetch_index() {
        Ok(i) => json!({ "plugins": public(&i), "error": "", "cached": false }),
        Err(error) => {
            let old: Index = fs::read_to_string(market_cache()).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
            json!({ "plugins": public(&old), "error": error, "cached": true })
        }
    }
}

fn safe_rel(path: &str) -> bool {
    const ENDINGS: [&str; 8] = [".js", ".css", ".json", ".svg", ".png", ".md", ".txt", ".html"];
    let parts: Vec<&str> = path.split('/').collect();
    !path.is_empty()
        && path.len() <= 120
        && parts.len() <= 4
        && parts.iter().all(|s| !s.is_empty() && !s.starts_with('.') && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_')))
        && ENDINGS.iter().any(|e| path.ends_with(e))
}

fn kept_code(id: &str) -> String {
    let text = fs::read_to_string(plugins_dir().join(id).join(RECEIPT)).unwrap_or_default();
    serde_json::from_str::<Value>(&text).ok().and_then(|v| v["code"].as_str().map(str::to_string)).unwrap_or_default()
}

/// Download, check and install the official plugin `id` (also over an older copy of it, which
/// keeps being switched on or off as it was). Progress comes as "plugin-progress" { id, pct }.
/// A locked plugin needs its `code` (left out for an update: the one it was installed with is used).
#[tauri::command(async)]
pub fn plugin_install(app: AppHandle, id: String, code: Option<String>) -> Result<Value, String> {
    if !valid_id(&id) {
        return Err("That is not a plugin's name".into());
    }
    let progress = |pct: f32| {
        let _ = app.emit("plugin-progress", json!({ "id": id, "pct": pct }));
    };
    progress(2.0);
    let index = fetch_index()?;
    let listing = index.plugins.iter().find(|l| l.id == id).ok_or("This plugin is no longer in the marketplace")?;
    if !listing.min_glint.is_empty() && crate::update::newer(&listing.min_glint, env!("CARGO_PKG_VERSION")) {
        return Err("This plugin needs a newer Glint. Update Glint first.".into());
    }
    let code: String = code.unwrap_or_default().chars().filter(|c| !c.is_control()).take(80).collect::<String>().trim().to_string();
    let code = if listing.locked && code.is_empty() { kept_code(&id) } else { code };
    if listing.locked && code.is_empty() {
        return Err("This plugin needs a code.".into());
    }
    let total: u64 = listing.files.iter().map(|f| f.size).sum();
    if listing.files.is_empty() || listing.files.len() > 200 || total > 20_000_000 || !listing.files.iter().any(|f| f.path == "plugin.json") {
        return Err("The marketplace entry of this plugin is not valid".into());
    }
    if let Some(bad) = listing.files.iter().find(|f| !safe_rel(&f.path) || f.sha256.len() != 64 || f.size == 0) {
        return Err(format!("The marketplace entry of this plugin names a file Glint will not install: {}", bad.path));
    }

    let work = util::tmp_dir().join(format!("plugin-{}", util::new_id()));
    let fresh = work.join("new");
    fs::create_dir_all(&fresh).map_err(|e| format!("Cannot create a temporary folder: {e}"))?;
    let result = (|| -> Result<(), String> {
        let mut done = 0u64;
        for f in &listing.files {
            let dest = fresh.join(f.path.replace('/', std::path::MAIN_SEPARATOR_STR));
            if let Some(parent) = dest.parent() {
                fs::create_dir_all(parent).map_err(|e| format!("Cannot create a temporary folder: {e}"))?;
            }
            let url = if listing.locked { format!("{LOCKED}/{id}/{}", f.path) } else { format!("{REGISTRY}/official/{id}/{}", f.path) };
            let mut cmd = crate::update::curl();
            if listing.locked {
                cmd.arg("-H").arg(format!("X-Plugin-Code: {code}"));
            }
            let out = cmd.args(["--max-time", "120", "-o"]).arg(&dest).arg(&url).stderr(Stdio::piped()).output().map_err(|e| format!("Could not run curl.exe: {e}"))?;
            if !out.status.success() || !dest.is_file() {
                let why = util::last_lines(&out.stderr, 1);
                if listing.locked {
                    // curl --fail names the status: the server's own words are not read.
                    if why.contains("error: 403") {
                        return Err("That code is not right.".into());
                    }
                    if why.contains("error: 429") {
                        return Err("Too many wrong codes. Wait ten minutes and try again.".into());
                    }
                    if why.contains("error: 503") {
                        return Err("The server has no code for this plugin yet.".into());
                    }
                    if why.contains("error: 404") {
                        return Err("This plugin is not on the server yet.".into());
                    }
                }
                return Err(format!("Download failed: {why}"));
            }
            let size = fs::metadata(&dest).map(|m| m.len()).unwrap_or(0);
            let got = crate::update::sha256(&dest).ok_or("The download could not be checked (certutil.exe did not run), so it was not installed")?;
            if size != f.size || got != f.sha256.to_lowercase() {
                // The list and the files are published together, but a cache may hand out one before the other.
                return Err("The download does not match the marketplace's checksum, so it was not installed. If the plugin was just updated, try again in a few minutes.".into());
            }
            // The checksum read it from memory. A power cut soon after would leave a file of zeros.
            util::flush_file(&dest).map_err(|e| format!("Could not write the plugin's files: {e}"))?;
            done += f.size;
            progress(5.0 + 85.0 * done as f32 / total.max(1) as f32);
        }
        let manifest: Manifest = fs::read_to_string(fresh.join("plugin.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).ok_or("The plugin's plugin.json could not be read")?;
        if manifest.id != id || manifest.version != listing.version {
            return Err("The plugin's files do not match its marketplace entry".into());
        }
        let mut receipt = json!({ "version": listing.version, "installed": util::unix_ms(), "source": if listing.locked { LOCKED } else { REGISTRY }, "files": listing.files });
        if listing.locked {
            receipt["code"] = json!(code);
        }
        fs::write(fresh.join(RECEIPT), receipt.to_string()).and_then(|_| util::flush_file(&fresh.join(RECEIPT))).map_err(|e| format!("Could not write the plugin's files: {e}"))?;

        let target = plugins_dir().join(&id);
        let was_off = target.join("disabled").exists();
        proc_stop_all(Some(&id));
        fs::create_dir_all(plugins_dir()).map_err(|e| format!("Cannot create the plugins folder: {e}"))?;
        let old = work.join("old");
        if target.exists() {
            fs::rename(&target, &old).map_err(|e| format!("Could not replace the installed plugin: {e}"))?;
        }
        if let Err(e) = fs::rename(&fresh, &target) {
            if old.exists() {
                let _ = fs::rename(&old, &target);
            }
            return Err(format!("Could not put the plugin in place: {e}"));
        }
        if was_off {
            let _ = fs::write(target.join("disabled"), "");
        }
        Ok(())
    })();
    let _ = fs::remove_dir_all(&work);
    result?;
    progress(100.0);
    util::log(&format!("plugins: installed {id} {} from the marketplace", listing.version));
    Ok(state_json())
}

static PAGE_BUSY: Mutex<Vec<String>> = Mutex::new(Vec::new());

#[tauri::command]
pub fn plugin_busy_set(ids: Vec<String>) {
    *PAGE_BUSY.lock().unwrap() = ids.into_iter().filter(|i| valid_id(i)).take(50).collect();
}

fn busy_now(id: &str) -> bool {
    let prefix = format!("{id}/");
    crate::music::keep_open()
        || PAGE_BUSY.lock().unwrap().iter().any(|b| b == id)
        || procs().lock().unwrap().iter().any(|(k, p)| k.starts_with(&prefix) && p.running.load(Ordering::SeqCst))
}

fn auto_pick(listed: &[Listing], have: &[(String, String, bool)], glint: &str, busy: &dyn Fn(&str) -> bool, code_kept: &dyn Fn(&str) -> bool) -> (Vec<String>, Vec<String>) {
    let (mut go, mut wait) = (Vec::new(), Vec::new());
    for (id, version, official) in have {
        let Some(l) = listed.iter().find(|l| &l.id == id) else { continue };
        let fits = l.min_glint.is_empty() || !crate::update::newer(&l.min_glint, glint);
        if !*official || !fits || !crate::update::newer(&l.version, version) || (l.locked && !code_kept(id)) {
            continue;
        }
        if busy(id) {
            wait.push(id.clone());
        } else {
            go.push(id.clone());
        }
    }
    (go, wait)
}

pub fn auto_update(app: &AppHandle) -> (usize, usize) {
    let have: Vec<(String, String, bool)> = all().iter().map(|p| (p.manifest.id.clone(), p.manifest.version.clone(), p.official)).collect();
    if !have.iter().any(|h| h.2) {
        return (0, 0);
    }
    let index = match fetch_index() {
        Ok(i) => i,
        Err(e) => {
            util::log(&format!("plugins: update check failed: {e}"));
            return (0, 0);
        }
    };
    for (id, _, official) in &have {
        if *official && index.retired.contains(id) && !index.plugins.iter().any(|l| &l.id == id) && !busy_now(id) {
            match plugin_uninstall(id.clone()) {
                Ok(_) => {
                    util::log(&format!("plugins: {id} was taken out of the marketplace, so it was removed"));
                    let _ = app.emit("plugin-retired", json!({ "id": id }));
                }
                Err(e) => util::log(&format!("plugins: could not remove retired {id}: {e}")),
            }
        }
    }
    let (go, wait) = auto_pick(&index.plugins, &have, env!("CARGO_PKG_VERSION"), &busy_now, &|id| !kept_code(id).is_empty());
    let mut done = 0;
    for id in go {
        if busy_now(&id) {
            continue;
        }
        match plugin_install(app.clone(), id.clone(), None) {
            Ok(_) => {
                done += 1;
                let m = find(&id).map(|p| p.manifest).unwrap_or_default();
                util::log(&format!("plugins: {id} updated to {} by itself", m.version));
                let _ = app.emit("plugin-updated", json!({ "id": id, "name": m.name, "version": m.version }));
            }
            Err(e) => util::log(&format!("plugins: automatic update of {id} failed, the old copy stays: {e}")),
        }
    }
    if !wait.is_empty() {
        util::log(&format!("plugins: update of {} waits until it is not busy", wait.join(", ")));
    }
    (done, wait.len())
}

#[cfg(all(windows, feature = "store"))]
pub fn market_probe() -> Result<String, String> {
    let index = fetch_index()?;
    let l = index.plugins.iter().find(|l| !l.locked && l.files.iter().any(|f| f.path == "plugin.json")).ok_or("no plugin is listed")?;
    let f = l.files.iter().find(|f| f.path == "plugin.json").ok_or("no plugin.json")?;
    let to = util::tmp_dir().join("store-test.json");
    let out = crate::update::curl().args(["--max-time", "30", "-o"]).arg(&to).arg(format!("{REGISTRY}/official/{}/{}", l.id, f.path)).output().map_err(|e| e.to_string())?;
    let got = crate::update::sha256(&to).unwrap_or_default();
    let _ = fs::remove_file(&to);
    if out.status.success() && got == f.sha256.to_lowercase() { Ok(format!("{} {}", l.id, l.version)) } else { Err(format!("{}: {got}", l.id)) }
}

pub fn spawn_auto(app: AppHandle, core: Arc<Core>) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(45));
        let mut next = Instant::now();
        loop {
            if Instant::now() >= next {
                let mut every = Duration::from_secs(6 * 3600);
                if core.settings().plugins_auto && auto_update(&app).1 > 0 {
                    every = Duration::from_secs(300);
                }
                next = Instant::now() + every;
            }
            std::thread::sleep(Duration::from_secs(30));
        }
    });
}

#[tauri::command(async)]
pub fn plugins_auto_now(app: AppHandle) -> Value {
    auto_update(&app);
    state_json()
}

#[tauri::command(async)]
pub fn plugin_set_enabled(id: String, on: bool) -> Result<Value, String> {
    let p = find(&id).ok_or("This plugin is not installed")?;
    let flag = p.dir.join("disabled");
    if on {
        if flag.exists() {
            fs::remove_file(&flag).map_err(|e| format!("Could not switch the plugin on: {e}"))?;
        }
    } else {
        fs::write(&flag, "").map_err(|e| format!("Could not switch the plugin off: {e}"))?;
        proc_stop_all(Some(&id));
        crate::inputview::stop_for(&id);
    }
    util::log(&format!("plugins: {id} switched {}", if on { "on" } else { "off" }));
    Ok(state_json())
}

#[tauri::command(async)]
pub fn plugin_uninstall(id: String) -> Result<Value, String> {
    if !valid_id(&id) {
        return Err("That is not a plugin's name".into());
    }
    let p = find(&id).ok_or("This plugin is not installed")?;
    proc_stop_all(Some(&id));
    crate::inputview::stop_for(&id);
    fs::remove_dir_all(&p.dir).map_err(|e| format!("Could not remove the plugin: {e}"))?;
    let _ = fs::remove_dir_all(files_dir(&id).join("dl"));
    let _ = fs::remove_dir_all(work_dir(&id));
    util::log(&format!("plugins: removed {id}"));
    Ok(state_json())
}

pub fn camera_allowed(s: &crate::settings::Settings) -> bool {
    installed().iter().any(|p| s.plugins.get(&p.manifest.id).map(|v| v["camera_access"] == "allow").unwrap_or(false))
}

pub(crate) fn web_allowed(plugin: &str, url: &str) -> Result<Plugin, String> {
    let p = installed().into_iter().find(|p| p.manifest.id == plugin).ok_or("This plugin is not installed or is switched off")?;
    let rest = url.strip_prefix("https://").ok_or("Only https addresses can be reached")?;
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    if host.is_empty() || host.contains(['@', ':', '\\']) || url.chars().any(|c| c.is_control() || c == '"' || c == ' ') || !p.manifest.hosts.iter().any(|h| h.eq_ignore_ascii_case(host)) {
        return Err(format!("{} may not reach that address", p.manifest.name));
    }
    Ok(p)
}

fn curl_line(name: &str, value: &str) -> String {
    let v: String = value.chars().filter(|c| *c != '\r' && *c != '\n').collect();
    format!("{name} = \"{}\"\n", v.replace('\\', "\\\\").replace('"', "\\\""))
}

/// One web request for a plugin's script, to a host its manifest names: { status, body }.
/// Made by curl.exe, like Glint's own (update.rs). The address, headers and body go to curl on its
/// stdin, not as arguments, so a token in them is never on a command line; nothing of them is logged.
/// Redirects are not followed (they could lead off the list).
#[tauri::command(async)]
pub fn plugin_http(plugin: String, method: Option<String>, url: String, headers: Option<Vec<String>>, body: Option<String>) -> Result<Value, String> {
    web_allowed(&plugin, &url)?;
    let method = method.unwrap_or_else(|| "GET".into()).to_ascii_uppercase();
    if !["GET", "POST", "PUT", "PATCH", "DELETE"].contains(&method.as_str()) {
        return Err("That kind of request is not supported".into());
    }
    let mut config = curl_line("url", &url) + &curl_line("request", &method);
    for h in headers.unwrap_or_default().iter().take(20) {
        config += &curl_line("header", h);
    }
    if let Some(b) = &body {
        if b.len() > 256 * 1024 {
            return Err("That request is too large".into());
        }
        config += &curl_line("data-raw", b);
    }
    let mut child = util::hidden_cmd(std::path::Path::new("curl.exe"))
        .args(["-sS", "--max-time", "20", "--max-filesize", "2000000", "-H", "User-Agent: Glint", "-w", "\n%{http_code}", "-K", "-"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Could not start curl: {e}"))?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(config.as_bytes());
    }
    let out = child.wait_with_output().map_err(|e| format!("The request failed: {e}"))?;
    if !out.status.success() {
        return Err(format!("Could not reach the server: {}", util::last_lines(&out.stderr, 1)));
    }
    let text = String::from_utf8_lossy(&out.stdout).into_owned();
    let (body, status) = text.rsplit_once('\n').unwrap_or(("", text.as_str()));
    Ok(json!({ "status": status.trim().parse::<u16>().unwrap_or(0), "body": body }))
}

#[tauri::command(async)]
pub fn plugin_open(plugin: String, url: String) -> Result<(), String> {
    web_allowed(&plugin, &url)?;
    #[cfg(windows)]
    return util::hidden_cmd(std::path::Path::new("rundll32.exe")).args(["url.dll,FileProtocolHandler", &url]).spawn().map(|_| ()).map_err(|e| format!("Could not open the browser: {e}"));
    #[cfg(not(windows))]
    return crate::plat::open(&url).map_err(|e| format!("Could not open the browser: {e}"));
}


const KEEP_EXT: [&str; 14] = ["png", "jpg", "jpeg", "gif", "webp", "bmp", "cube", "3dl", "wav", "mp3", "ogg", "m4a", "flac", "opus"];
const KEEP_MAX: u64 = 64 * 1024 * 1024;

fn files_dir(id: &str) -> PathBuf {
    util::data_dir().join("plugin-files").join(id)
}

#[tauri::command(async)]
pub fn plugin_file_keep(plugin: String, path: String) -> Result<Value, String> {
    if !valid_id(&plugin) || !installed().iter().any(|p| p.manifest.id == plugin) {
        return Err("This plugin is not installed or is switched off".into());
    }
    let src = PathBuf::from(&path);
    let meta = fs::metadata(&src).map_err(|_| "That file could not be read")?;
    let ext = src.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    if !meta.is_file() || !KEEP_EXT.contains(&ext.as_str()) {
        return Err("Only pictures (PNG, JPEG, GIF, WebP or BMP), sounds (WAV, MP3, OGG, M4A, FLAC or Opus) and LUT files (.cube or .3dl) can be added".into());
    }
    if meta.len() == 0 || meta.len() > KEEP_MAX {
        return Err(format!("That file is too large (the limit is {} MB)", KEEP_MAX / 1024 / 1024));
    }
    let shown = src.file_name().and_then(|n| n.to_str()).unwrap_or("picture").to_string();
    let stem: String = src.file_stem().and_then(|n| n.to_str()).unwrap_or("picture").chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' }).take(40).collect();
    let dir = files_dir(&plugin);
    fs::create_dir_all(&dir).map_err(|e| format!("Could not keep the picture: {e}"))?;
    let dest = dir.join(format!("{:x}-{stem}.{ext}", util::unix_ms()));
    fs::copy(&src, &dest).map_err(|e| format!("Could not keep the picture: {e}"))?;
    Ok(json!({ "path": dest.to_string_lossy(), "name": shown, "size": meta.len() }))
}

#[tauri::command(async)]
pub fn plugin_file_drop(plugin: String, path: String) -> bool {
    if !valid_id(&plugin) {
        return false;
    }
    let p = PathBuf::from(&path);
    p.parent() == Some(files_dir(&plugin).as_path()) && p.is_file() && fs::remove_file(&p).is_ok()
}

const DL_MAX: u64 = 4 * 1024 * 1024 * 1024;
static DL_BUSY: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();

fn dl_busy() -> &'static Mutex<HashMap<String, Arc<AtomicBool>>> {
    DL_BUSY.get_or_init(|| Mutex::new(HashMap::new()))
}

fn dl_dir(plugin: &str, id: &str) -> PathBuf {
    files_dir(plugin).join("dl").join(id)
}

fn work_dir(plugin: &str) -> PathBuf {
    files_dir(plugin).join("work")
}

fn dl_file_name(d: &Download) -> String {
    let last = d.url.split(['?', '#']).next().unwrap_or("").rsplit('/').next().unwrap_or("");
    let name: String = last.chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_')).take(80).collect();
    if name.trim_matches('.').is_empty() { "download.bin".into() } else { name }
}

fn dl_valid(d: &Download) -> bool {
    valid_id(&d.id) && d.url.starts_with("https://") && d.sha256.len() == 64 && d.sha256.chars().all(|c| c.is_ascii_hexdigit()) && d.size > 0 && d.size <= DL_MAX
}

fn dl_installed(plugin: &str, d: &Download) -> bool {
    let dir = dl_dir(plugin, &d.id);
    let same = fs::read_to_string(dir.join(".ok")).is_ok_and(|t| t.trim() == d.sha256.to_lowercase());
    same && if d.unzip { dl_programs(d).all(|name| dl_program_named(plugin, d, name).is_some()) } else { dir.join(dl_file_name(d)).is_file() }
}

fn dl_path(plugin: &str, d: &Download) -> PathBuf {
    if d.unzip { dl_dir(plugin, &d.id) } else { dl_dir(plugin, &d.id).join(dl_file_name(d)) }
}

fn dl_programs(d: &Download) -> impl Iterator<Item = &str> {
    std::iter::once(d.run.as_str()).chain(d.run_also.iter().map(String::as_str)).filter(|n| !n.is_empty())
}

fn dl_program_named(plugin: &str, d: &Download, name: &str) -> Option<PathBuf> {
    fn search(dir: &std::path::Path, name: &str, depth: u32) -> Option<PathBuf> {
        let entries: Vec<PathBuf> = fs::read_dir(dir).ok()?.flatten().map(|e| e.path()).collect();
        if let Some(hit) = entries.iter().find(|p| p.is_file() && p.file_name().is_some_and(|n| n.to_string_lossy().eq_ignore_ascii_case(name))) {
            return Some(hit.clone());
        }
        if depth == 0 {
            return None;
        }
        entries.iter().filter(|p| p.is_dir()).find_map(|p| search(p, name, depth - 1))
    }
    if name.is_empty() || name.contains(['/', '\\']) || !dl_programs(d).any(|n| n.eq_ignore_ascii_case(name)) || !fs::read_to_string(dl_dir(plugin, &d.id).join(".ok")).is_ok_and(|t| t.trim() == d.sha256.to_lowercase()) {
        return None;
    }
    search(&dl_dir(plugin, &d.id), name, 3)
}

/// A folder's path for a program that reads its arguments as plain bytes (a downloaded tool, unlike
/// ffmpeg): one with letters outside ASCII (a user named "José" or "민수") becomes its short 8.3 form,
/// which such a program can open. The path itself when it is plain already or has no short form.
#[cfg(not(windows))]
fn plain_path(p: &std::path::Path) -> String {
    p.to_string_lossy().into_owned()
}

#[cfg(windows)]
fn plain_path(p: &std::path::Path) -> String {
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    let long = p.to_string_lossy().into_owned();
    if long.is_ascii() {
        return long;
    }
    let wide: Vec<u16> = p.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    let mut buf = vec![0u16; 1024];
    let n = unsafe { windows::Win32::Storage::FileSystem::GetShortPathNameW(windows::core::PCWSTR(wide.as_ptr()), Some(&mut buf)) } as usize;
    if n == 0 || n >= buf.len() {
        return long;
    }
    let short = std::ffi::OsString::from_wide(&buf[..n]).to_string_lossy().into_owned();
    if short.is_ascii() { short } else { long }
}

fn place_args(plugin: &str, manifest: &Manifest, args: &[String], plain: bool) -> Result<Vec<String>, String> {
    let show = |p: PathBuf| if plain { plain_path(&p) } else { p.to_string_lossy().into_owned() };
    let mut out = Vec::with_capacity(args.len());
    for a in args {
        let mut a = a.clone();
        if a.contains("{work}") {
            let w = work_dir(plugin);
            fs::create_dir_all(&w).map_err(|e| format!("Cannot create the plugin's work folder: {e}"))?;
            a = a.replace("{work}", &show(w));
        }
        for d in &manifest.downloads {
            let key = format!("{{dl:{}}}", d.id);
            if a.contains(&key) {
                if !dl_installed(plugin, d) {
                    return Err(format!("{} is not downloaded yet", if d.name.is_empty() { &d.id } else { &d.name }));
                }
                a = a.replace(&key, &show(dl_path(plugin, d)));
            }
        }
        out.push(a);
    }
    Ok(out)
}

fn dl_json(plugin: &str, d: &Download) -> Value {
    let key = proc_key(plugin, &d.id);
    json!({ "id": d.id, "name": if d.name.is_empty() { &d.id } else { &d.name }, "size": d.size, "installed": dl_installed(plugin, d), "busy": dl_busy().lock().unwrap().contains_key(&key) })
}

/// The downloads a plugin's manifest lists: [{ id, name, size, installed, busy }].
#[tauri::command(async)]
pub fn plugin_dl_state(plugin: String) -> Vec<Value> {
    find(&plugin).map(|p| p.manifest.downloads.iter().map(|d| dl_json(&plugin, d)).collect()).unwrap_or_default()
}

/// Fetch one of a plugin's downloads, check it against the manifest's size and SHA-256, and (a zip)
/// unpack it. Progress comes as "plugin-download" { plugin, id, phase: "download" | "check" |
/// "unpack" | "done" | "error", done, total, error }. Returns the downloads' state.
#[tauri::command(async)]
pub fn plugin_dl_get<R: Runtime>(app: AppHandle<R>, plugin: String, id: String) -> Result<Vec<Value>, String> {
    let p = installed().into_iter().find(|p| p.manifest.id == plugin).ok_or("This plugin is not installed or is switched off")?;
    let d = p.manifest.downloads.iter().find(|d| d.id == id).cloned().ok_or("The plugin has no such download")?;
    if !dl_valid(&d) {
        return Err("The plugin's download is not described properly (an https address, a size and a SHA-256 are needed)".into());
    }
    if dl_installed(&plugin, &d) {
        return Ok(plugin_dl_state(plugin));
    }
    let key = proc_key(&plugin, &id);
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut busy = dl_busy().lock().unwrap();
        if busy.contains_key(&key) {
            return Err("It is already being downloaded".into());
        }
        busy.insert(key.clone(), cancel.clone());
    }
    let emit = |phase: &str, done: u64, error: &str| {
        let _ = app.emit("plugin-download", json!({ "plugin": plugin, "id": id, "phase": phase, "done": done, "total": d.size, "error": error }));
    };
    let dir = dl_dir(&plugin, &id);
    let result = (|| -> Result<(), String> {
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).map_err(|e| format!("Cannot create the download's folder: {e}"))?;
        let file = dir.join(dl_file_name(&d));
        emit("download", 0, "");
        let mut child = crate::update::curl().arg("-o").arg(&file).arg(&d.url).stderr(Stdio::piped()).spawn().map_err(|e| format!("Could not run curl.exe: {e}"))?;
        util::track_child(&child);
        let status = loop {
            if cancel.load(Ordering::SeqCst) {
                let _ = child.kill();
                let _ = child.wait();
                return Err("Cancelled.".into());
            }
            match child.try_wait() {
                Ok(Some(s)) => break s,
                Ok(None) => {}
                Err(e) => return Err(format!("The download failed: {e}")),
            }
            let have = fs::metadata(&file).map(|m| m.len()).unwrap_or(0);
            if have > d.size {
                let _ = child.kill();
                let _ = child.wait();
                return Err("The download is larger than the plugin says, so it was not kept.".into());
            }
            emit("download", have, "");
            std::thread::sleep(Duration::from_millis(300));
        };
        if !status.success() || !file.is_file() {
            let mut why = String::new();
            if let Some(mut e) = child.stderr.take() {
                let _ = e.read_to_string(&mut why);
            }
            return Err(format!("The download failed. Check your internet connection and try again. ({})", util::last_lines(why.as_bytes(), 1)));
        }
        emit("check", d.size, "");
        let size = fs::metadata(&file).map(|m| m.len()).unwrap_or(0);
        let got = crate::update::sha256(&file).ok_or("The download could not be checked (certutil.exe did not run), so it was not kept")?;
        if size != d.size || got != d.sha256.to_lowercase() {
            return Err("The download does not match the plugin's checksum, so it was not kept.".into());
        }
        if d.unzip {
            emit("unpack", 0, "");
            let name = dl_file_name(&d).to_ascii_lowercase();
            if name.ends_with(".tar.bz2") || name.ends_with(".tbz2") || name.ends_with(".tbz") {
                let last = std::cell::Cell::new(Instant::now());
                untar_bz2(&file, &dir, &d.only, &cancel, &|done| {
                    if last.get().elapsed() >= Duration::from_millis(300) {
                        last.set(Instant::now());
                        emit("unpack", done.min(d.size), "");
                    }
                })?;
            } else {
                let out = util::hidden_cmd(std::path::Path::new("tar.exe")).arg("-xf").arg(&file).arg("-C").arg(&dir).stdin(Stdio::null()).stderr(Stdio::piped()).output().map_err(|e| format!("Could not run tar.exe: {e}"))?;
                if !out.status.success() {
                    return Err(format!("The download could not be unpacked. ({})", util::last_lines(&out.stderr, 1)));
                }
            }
            let _ = fs::remove_file(&file);
        }
        fs::write(dir.join(".ok"), d.sha256.to_lowercase()).map_err(|e| format!("Could not keep the download: {e}"))?;
        if d.unzip {
            if let Some(gone) = dl_programs(&d).find(|name| dl_program_named(&plugin, &d, name).is_none()) {
                return Err(format!("{gone} was not in the download"));
            }
        }
        Ok(())
    })();
    dl_busy().lock().unwrap().remove(&key);
    match result {
        Ok(()) => {
            util::log(&format!("plugins: {plugin} downloaded {id} ({} bytes, checksum ok)", d.size));
            emit("done", d.size, "");
            Ok(plugin_dl_state(plugin))
        }
        Err(e) => {
            let _ = fs::remove_dir_all(&dir);
            util::log(&format!("plugins: {plugin}'s download {id} failed: {e}"));
            emit("error", 0, &e);
            Err(e)
        }
    }
}

pub fn untar_bz2(file: &std::path::Path, dir: &std::path::Path, only: &[String], cancel: &AtomicBool, tick: &dyn Fn(u64)) -> Result<(), String> {
    struct Counted<'a> {
        inner: fs::File,
        read: u64,
        cancel: &'a AtomicBool,
        tick: &'a dyn Fn(u64),
    }
    impl Read for Counted<'_> {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            if self.cancel.load(Ordering::SeqCst) {
                return Err(std::io::Error::other("cancelled"));
            }
            let n = self.inner.read(buf)?;
            self.read += n as u64;
            (self.tick)(self.read);
            Ok(n)
        }
    }
    let cancelled = || cancel.load(Ordering::SeqCst);
    let bad = |e: std::io::Error| if cancelled() { "Cancelled.".to_string() } else { format!("The download could not be unpacked. ({e})") };
    let inner = fs::File::open(file).map_err(bad)?;
    let packed = BufReader::with_capacity(1 << 20, Counted { inner, read: 0, cancel, tick });
    let mut archive = tar::Archive::new(bzip2::read::BzDecoder::new(packed));
    archive.set_preserve_mtime(false);
    archive.set_preserve_permissions(false);
    let wanted: Vec<String> = only.iter().map(|o| o.replace('\\', "/").trim_matches('/').to_ascii_lowercase()).filter(|o| !o.is_empty()).collect();
    let mut kept = 0usize;
    for entry in archive.entries().map_err(bad)? {
        if cancelled() {
            return Err("Cancelled.".into());
        }
        let mut entry = entry.map_err(bad)?;
        let kind = entry.header().entry_type();
        if !(kind.is_file() || kind.is_dir()) {
            continue;
        }
        if !wanted.is_empty() {
            let path = entry.path().map_err(bad)?.to_string_lossy().replace('\\', "/").to_ascii_lowercase();
            if !kind.is_file() || !wanted.iter().any(|w| path == *w || path.ends_with(&format!("/{w}"))) {
                continue;
            }
        }
        if !entry.unpack_in(dir).map_err(bad)? {
            return Err("The download could not be unpacked. (a file of it lies outside its folder)".into());
        }
        kept += usize::from(kind.is_file());
    }
    if kept == 0 {
        return Err("The download could not be unpacked. (nothing of it was kept)".into());
    }
    Ok(())
}

#[tauri::command(async)]
pub fn plugin_dl_cancel(plugin: String, id: String) -> bool {
    dl_busy().lock().unwrap().get(&proc_key(&plugin, &id)).map(|c| c.store(true, Ordering::SeqCst)).is_some()
}

#[tauri::command(async)]
pub fn plugin_dl_remove(plugin: String, id: String) -> Result<Vec<Value>, String> {
    if !valid_id(&plugin) || !valid_id(&id) {
        return Err("That is not a plugin's download".into());
    }
    if dl_busy().lock().unwrap().contains_key(&proc_key(&plugin, &id)) {
        return Err("It is being downloaded".into());
    }
    let dir = dl_dir(&plugin, &id);
    if dir.exists() {
        fs::remove_dir_all(&dir).map_err(|e| format!("Could not delete the download: {e}"))?;
    }
    Ok(plugin_dl_state(plugin))
}

#[tauri::command(async)]
pub fn plugin_work_read(plugin: String, name: String) -> Result<String, String> {
    if !valid_id(&plugin) || name.is_empty() || name.contains(['/', '\\', ':']) || name.starts_with('.') {
        return Err("That is not a file of the plugin's work folder".into());
    }
    let file = work_dir(&plugin).join(&name);
    let meta = fs::metadata(&file).map_err(|_| "The plugin's process wrote no result")?;
    if !meta.is_file() || meta.len() > 16 * 1024 * 1024 {
        return Err("The plugin's result could not be read".into());
    }
    fs::read(&file).map(|b| String::from_utf8_lossy(&b).into_owned()).map_err(|e| format!("The plugin's result could not be read: {e}"))
}

#[tauri::command(async)]
pub fn plugin_work_clear(plugin: String) -> bool {
    valid_id(&plugin) && (!work_dir(&plugin).exists() || fs::remove_dir_all(work_dir(&plugin)).is_ok())
}

const SAVE_EXT: [&str; 5] = ["srt", "vtt", "txt", "csv", "json"];

#[tauri::command(async)]
pub fn plugin_save_text(plugin: String, name: String, text: String) -> Result<Option<String>, String> {
    if !installed().iter().any(|p| p.manifest.id == plugin) {
        return Err("This plugin is not installed or is switched off".into());
    }
    let clean: String = name.chars().map(|c| if c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') { '_' } else { c }).take(120).collect();
    let ext = clean.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    if !SAVE_EXT.contains(&ext.as_str()) {
        return Err("A plugin can only save text files (.srt, .vtt, .txt, .csv or .json)".into());
    }
    let Some(mut file) = rfd::FileDialog::new().set_file_name(&clean).add_filter(ext.to_uppercase(), &[ext.as_str()]).save_file() else { return Ok(None) };
    if !file.extension().is_some_and(|e| e.to_string_lossy().eq_ignore_ascii_case(&ext)) {
        file.set_extension(&ext);
    }
    fs::write(&file, text.as_bytes()).map_err(|e| format!("Could not save the file: {e}"))?;
    Ok(Some(file.to_string_lossy().into_owned()))
}

#[tauri::command(async)]
pub fn plugins_restart(app: AppHandle, core: St, agreed: crate::quit::UnderWay) -> Result<Option<crate::quit::UnderWay>, String> {
    if let Some(now) = crate::quit::not_agreed(&core, agreed) {
        return Ok(Some(now));
    }
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    util::log("plugins: restarting Glint");
    crate::update::relaunch(&exe, false, Some(core.clipping_wanted())).map_err(|_| "Glint could not be restarted. An antivirus program may have blocked it.")?;
    core.forget_clip_pause();
    proc_stop_all(None);
    app.exit(0);
    Ok(None)
}

pub struct Proc {
    pub plugin: String,
    pub name: String,
    pub pid: AtomicU32,
    started: u64,
    child: Mutex<Option<Child>>,
    stopping: AtomicBool,
    pub(crate) running: AtomicBool,
    pub log: Mutex<VecDeque<String>>,
    error: Mutex<String>,
    code: Mutex<Option<i32>>,
    pub(crate) live: Option<Arc<crate::live::Ctl>>,
}

impl Proc {
    pub fn json(&self) -> Value {
        let log: Vec<String> = self.log.lock().unwrap().iter().cloned().collect();
        let mut v = json!({ "plugin": self.plugin, "name": self.name, "running": self.running.load(Ordering::SeqCst), "pid": self.pid.load(Ordering::SeqCst), "started": self.started, "error": *self.error.lock().unwrap(), "code": *self.code.lock().unwrap(), "log": log });
        if let Some(l) = &self.live {
            v["live"] = l.json();
        }
        v
    }
}

pub fn proc_new(plugin: &str, name: &str, live: Option<Arc<crate::live::Ctl>>) -> Result<Arc<Proc>, String> {
    if !installed().iter().any(|p| p.manifest.id == plugin) {
        return Err("This plugin is not installed or is switched off".into());
    }
    let mut list = procs().lock().unwrap();
    if list.get(&proc_key(plugin, name)).is_some_and(|p| p.running.load(Ordering::SeqCst)) {
        return Err("It is already running".into());
    }
    let p = Arc::new(Proc {
        plugin: plugin.into(),
        name: name.into(),
        pid: AtomicU32::new(0),
        started: util::unix_ms(),
        child: Mutex::new(None),
        stopping: AtomicBool::new(false),
        running: AtomicBool::new(true),
        log: Mutex::new(VecDeque::new()),
        error: Mutex::new(String::new()),
        code: Mutex::new(None),
        live,
    });
    list.insert(proc_key(plugin, name), p.clone());
    Ok(p)
}

pub fn read_log(err: impl Read, log: &Mutex<VecDeque<String>>, secrets: &[(String, String)], keep: usize) {
    read_log_to(err, log, secrets, keep, None)
}

fn read_log_to(err: impl Read, log: &Mutex<VecDeque<String>>, secrets: &[(String, String)], keep: usize, copy: Option<fs::File>) {
    read_lines(err, copy, |mut text| {
        for (secret, shown) in secrets {
            text = text.replace(secret.as_str(), shown);
        }
        keep_line(log, text, keep);
    });
}

pub fn keep_line(log: &Mutex<VecDeque<String>>, text: String, keep: usize) {
    let mut log = log.lock().unwrap();
    log.push_back(text);
    while log.len() > keep {
        log.pop_front();
    }
}

pub fn read_lines(mut err: impl Read, mut copy: Option<fs::File>, mut each: impl FnMut(String)) {
    // ffmpeg ends its progress lines with a carriage return: both count as a line's end.
    let mut line: Vec<u8> = Vec::new();
    let mut buf = [0u8; 4096];
    while let Ok(n) = err.read(&mut buf) {
        if n == 0 {
            break;
        }
        if let Some(f) = copy.as_mut() {
            let _ = f.write_all(&buf[..n]);
        }
        for &b in &buf[..n] {
            if b == b'\n' || b == b'\r' {
                let text = String::from_utf8_lossy(&line).trim().to_string();
                line.clear();
                if !text.is_empty() {
                    each(text);
                }
            } else if line.len() < 2000 {
                line.push(b);
            }
        }
    }
}

pub fn proc_ended(core: &Arc<Core>, p: &Arc<Proc>, quiet: bool, why: Option<String>) {
    let on_purpose = p.stopping.load(Ordering::SeqCst);
    if !on_purpose {
        *p.error.lock().unwrap() = why.filter(|w| !w.is_empty()).unwrap_or_else(|| "ffmpeg ended".into());
    }
    // First: the next run of this name can begin once this one no longer runs.
    core.clips_run_ended(&proc_key(&p.plugin, &p.name));
    p.running.store(false, Ordering::SeqCst);
    util::log(&format!("plugins: {}'s process {} ended{}", p.plugin, p.name, if on_purpose { String::new() } else { format!(": {}", p.error.lock().unwrap()) }));
    core.emit("plugin-proc", p.json());
    if !on_purpose && !quiet {
        let name = installed().into_iter().find(|x| x.manifest.id == p.plugin).map(|x| x.manifest.name).unwrap_or_else(|| p.plugin.clone());
        let lang = core.settings().language;
        let why = p.error.lock().unwrap().clone();
        core.toast(&format!("{name}: {}", crate::lang::tr(&lang, "Stopped")), &why);
    }
}

static PROCS: OnceLock<Mutex<HashMap<String, Arc<Proc>>>> = OnceLock::new();

fn procs() -> &'static Mutex<HashMap<String, Arc<Proc>>> {
    PROCS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(crate) fn proc_key(plugin: &str, name: &str) -> String {
    format!("{plugin}/{name}")
}

fn proc_get(plugin: &str, name: &str) -> Option<Arc<Proc>> {
    procs().lock().unwrap().get(&proc_key(plugin, name)).cloned()
}

fn proc_is_running(plugin: &str, name: &str) -> bool {
    proc_get(plugin, name).is_some_and(|p| p.running.load(Ordering::SeqCst))
}

const AUDIO_DELAY: f64 = 0.25;

/// Start `plugin`'s process `name`: Glint's ffmpeg with `args`. With `audio`, Glint's live desktop
/// and microphone audio (what is being captured for clips; silence while there is none) is written
/// to its stdin as s16le stereo, and "{audio_rate}" in `args` becomes its sample rate, so the
/// arguments carry `-f s16le -ar {audio_rate} -ac 2 -i pipe:0`.
/// `quiet`: its end is not announced with a toast (a short question to ffmpeg, such as its list of cameras, always "fails").
/// `tool`: a download of the plugin with a `run` program (its manifest's `downloads`): that program
/// is started instead of ffmpeg. "{work}" and "{dl:<id>}" in `args` become the plugin's scratch
/// folder and a download's place. `program`: another program of that download (its `run_also`).
/// `out`: a file name in the scratch folder: what the process prints (stdout) is written there, and
/// everything it says (stderr) to "<out>.log", for the plugin's script to read (`plugin_work_read`).
fn proc_start(core: &Arc<Core>, plugin: &str, name: &str, args: &[String], audio: bool, quiet: bool, tool: Option<&str>, program: Option<&str>, out: Option<&str>) -> Result<Arc<Proc>, String> {
    if !installed().iter().any(|p| p.manifest.id == plugin) {
        return Err("This plugin is not installed or is switched off".into());
    }
    if args.is_empty() || args.len() > 400 {
        return Err("The plugin gave no command to run".into());
    }
    if proc_is_running(plugin, name) {
        return Err("It is already running".into());
    }
    let manifest = find(plugin).map(|p| p.manifest).unwrap_or_default();
    let (program, what) = match tool.filter(|t| !t.is_empty()) {
        Some(t) => {
            let d = manifest.downloads.iter().find(|d| d.id == t && !d.run.is_empty()).ok_or("The plugin has no such program")?;
            let which = program.filter(|p| !p.is_empty()).unwrap_or(&d.run);
            if !dl_programs(d).any(|n| n.eq_ignore_ascii_case(which)) {
                return Err("The plugin has no such program".into());
            }
            (dl_program_named(plugin, d, which).ok_or_else(|| format!("{} is not downloaded yet", if d.name.is_empty() { &d.id } else { &d.name }))?, if d.name.is_empty() { d.id.clone() } else { d.name.clone() })
        }
        None => (util::find_exe(&core.settings().ffmpeg_path, "ffmpeg").ok_or("ffmpeg.exe was not found. Install ffmpeg or set its path in Settings.")?, "ffmpeg".to_string()),
    };
    let is_tool = tool.is_some_and(|t| !t.is_empty());
    let args = place_args(plugin, &manifest, args, is_tool)?;
    let (stdout, err_copy) = match out.filter(|o| !o.is_empty()) {
        Some(o) => {
            if o.len() > 64 || o.starts_with('.') || !o.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_')) {
                return Err("That is not a file of the plugin's work folder".into());
            }
            let w = work_dir(plugin);
            fs::create_dir_all(&w).map_err(|e| format!("Cannot create the plugin's work folder: {e}"))?;
            let made = |name: String| fs::File::create(w.join(&name)).map_err(|e| format!("Cannot write to the plugin's work folder: {e}"));
            (Stdio::from(made(o.to_string())?), Some(made(format!("{o}.log"))?))
        }
        None => (Stdio::null(), None),
    };
    let now = util::now_secs();
    let rate = core.rec.live_audio(now - 0.05, now).map(|p| p.rate).filter(|r| *r > 0).unwrap_or(48_000);
    let args: Vec<String> = args.iter().map(|a| a.replace("{audio_rate}", &rate.to_string())).collect();
    let mut child = util::hidden_cmd(&program)
        .args(&args)
        .stdin(if audio { Stdio::piped() } else { Stdio::null() })
        .stdout(stdout)
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Could not start {what}: {e}"))?;
    util::track_child(&child);
    let stderr = child.stderr.take();
    let stdin = child.stdin.take();
    let secrets: Vec<(String, String)> = args.iter().filter(|a| a.contains("://")).map(|a| (a.clone(), redact(a))).collect();
    let p = match proc_new(plugin, name, None) {
        Ok(p) => p,
        Err(e) => {
            let _ = child.kill();
            return Err(e);
        }
    };
    p.pid.store(child.id(), Ordering::SeqCst);
    *p.child.lock().unwrap() = Some(child);
    util::log(&format!("plugins: {plugin} started its process {name} (pid {}{})", p.pid.load(Ordering::SeqCst), if audio { format!(", live audio at {rate} Hz") } else { String::new() }));

    if let (true, Some(mut stdin)) = (audio, stdin) {
        let (p2, rec) = (p.clone(), core.rec.clone());
        std::thread::spawn(move || {
            let frame = |t: f64| (t * rate as f64).round() as i64;
            let mut from = util::now_secs() - AUDIO_DELAY;
            while p2.running.load(Ordering::SeqCst) {
                std::thread::sleep(Duration::from_millis(20));
                let to = util::now_secs() - AUDIO_DELAY;
                let frames = (frame(to) - frame(from)).max(0) as usize;
                if frames == 0 {
                    continue;
                }
                let data = rec.live_audio(from, to).filter(|pcm| pcm.rate == rate && pcm.data.len() == frames * 2).map(|pcm| pcm.data).unwrap_or_else(|| vec![0i16; frames * 2]);
                let bytes: Vec<u8> = data.iter().flat_map(|s| s.to_le_bytes()).collect();
                if stdin.write_all(&bytes).is_err() {
                    break;
                }
                from = to;
            }
        });
    }

    let (p2, core2) = (p.clone(), core.clone());
    std::thread::spawn(move || {
        if let Some(err) = stderr {
            read_log_to(err, &p2.log, &secrets, 40, err_copy);
        }
        let status = p2.child.lock().unwrap().take().and_then(|mut c| c.wait().ok());
        *p2.code.lock().unwrap() = status.and_then(|s| s.code());
        if !p2.stopping.load(Ordering::SeqCst) && status.is_some_and(|s| s.success()) {
            p2.running.store(false, Ordering::SeqCst);
            util::log(&format!("plugins: {}'s process {} ended", p2.plugin, p2.name));
            core2.emit("plugin-proc", p2.json());
            return;
        }
        let why = p2.log.lock().unwrap().iter().rev().find(|l| !l.starts_with("frame=") && !l.starts_with("size=")).cloned().unwrap_or_default();
        let why = if why.is_empty() { format!("{what} ended ({})", status.map(|s| s.to_string()).unwrap_or_default()) } else { why };
        proc_ended(&core2, &p2, quiet, Some(why));
    });
    core.emit("plugin-proc", p.json());
    Ok(p)
}

pub fn redact(url: &str) -> String {
    let (scheme, rest) = url.split_once("://").unwrap_or(("", url));
    let host = rest.split(['/', '?']).next().and_then(|h| h.rsplit('@').next()).unwrap_or("");
    format!("{scheme}://{host}/…")
}

pub fn live_runs() -> Vec<Arc<crate::live::Ctl>> {
    procs().lock().unwrap().values().filter(|p| p.running.load(Ordering::SeqCst)).filter_map(|p| p.live.clone()).collect()
}

/// `goodbye`: the player ended it. A stream's platforms hear that it is over only then.
fn proc_stop(plugin: &str, name: &str, goodbye: bool) -> bool {
    let Some(p) = proc_get(plugin, name) else { return false };
    if !p.running.load(Ordering::SeqCst) {
        return false;
    }
    p.stopping.store(true, Ordering::SeqCst);
    if let Some(l) = &p.live {
        if goodbye { l.end() } else { l.stop() };
    }
    if let Some(c) = p.child.lock().unwrap().as_mut() {
        let _ = c.kill();
    }
    true
}

pub(crate) fn proc_stop_all(plugin: Option<&str>) {
    let list: Vec<Arc<Proc>> = procs().lock().unwrap().values().cloned().collect();
    for p in list.iter().filter(|p| plugin.is_none_or(|id| p.plugin == id)) {
        proc_stop(&p.plugin, &p.name, false);
    }
}

#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub fn plugin_proc_start(core: St, plugin: String, name: String, args: Vec<String>, audio: Option<bool>, quiet: Option<bool>, tool: Option<String>, program: Option<String>, out: Option<String>) -> Result<Value, String> {
    proc_start(core.inner(), &plugin, &name, &args, audio.unwrap_or(false), quiet.unwrap_or(false), tool.as_deref(), program.as_deref(), out.as_deref()).map(|p| p.json())
}

/// Start a plugin's live stream (live.rs): `spec` is { send, feed, source, audio }.
#[tauri::command(async)]
pub fn plugin_live_start(core: St, plugin: String, name: String, spec: Value, quiet: Option<bool>) -> Result<Value, String> {
    let quiet = quiet.unwrap_or(false);
    let started = crate::live::start(core.inner(), &plugin, &name, spec, quiet);
    if started.is_err() && !quiet {
        crate::recend::by_itself(&core.settings());
    }
    started.map(|p| p.json())
}

/// Change a running live stream: `spec` holds what changes ({ audio }, { source }, { feed }).
#[tauri::command(async)]
pub fn plugin_live_update(plugin: String, name: String, spec: Value) -> Value {
    if let Some(l) = proc_get(&plugin, &name).filter(|p| p.running.load(Ordering::SeqCst)).and_then(|p| p.live.clone()) {
        l.update(&spec);
    }
    plugin_proc_status(plugin, name)
}

/// The stream an earlier Glint was cut off from: { began, seen, ago, closed, by_itself, session }, or null.
#[tauri::command(async)]
pub fn plugin_live_left(plugin: String) -> Value {
    crate::comeback::left(&plugin)
}

#[tauri::command(async)]
pub fn plugin_live_forget(plugin: String) {
    if !crate::comeback::left(&plugin).is_null() {
        crate::comeback::forget();
    }
}

/// Restarts Glint, or the PC, in the middle of a stream that goes on afterwards.
#[tauri::command(async)]
pub fn plugin_live_restart(app: AppHandle, core: St, pc: bool) -> Result<(), String> {
    if !crate::comeback::restarting() {
        return Err("No stream is running".into());
    }
    let started = if pc {
        // First: Windows does not wait for a recording's end. Glint may stay open when the restart is called off.
        crate::longrec::end_all(&core, 15);
        crate::comeback::restart_pc()
    } else {
        let exe = std::env::current_exe().map_err(|e| e.to_string());
        exe.and_then(|exe| crate::update::relaunch(&exe, false, Some(core.clipping_wanted())).map_err(|_| "Glint could not be restarted. An antivirus program may have blocked it.".into()))
    };
    if let Err(e) = started {
        crate::comeback::not_restarting();
        return Err(e);
    }
    util::log(if pc { "stream: restarting the PC; the stream goes on afterwards" } else { "stream: restarting Glint; the stream goes on afterwards" });
    if !pc {
        crate::longrec::finish(&core, 15);
        app.exit(0);
    }
    Ok(())
}

/// The answer times of Twitch's servers, for picking the nearest one.
#[tauri::command(async)]
pub fn plugin_server_times(hosts: Vec<String>) -> Vec<Option<u32>> {
    let theirs = |h: &String| h.ends_with(".live-video.net") && h.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'));
    crate::onair::rtmp::times(hosts.into_iter().filter(theirs).take(40).collect())
}

#[tauri::command(async)]
pub fn plugin_windows() -> Vec<Value> {
    crate::live::windows_json()
}

#[tauri::command(async)]
pub fn plugin_proc_stop(plugin: String, name: String) -> Value {
    proc_stop(&plugin, &name, true);
    plugin_proc_status(plugin, name)
}

/// The meters of a running live stream alone: { part: peak 0..1 } ({} when it is not running).
#[tauri::command(async)]
pub fn plugin_live_levels(plugin: String, name: String) -> Value {
    proc_get(&plugin, &name).filter(|p| p.running.load(Ordering::SeqCst)).and_then(|p| p.live.clone()).map(|l| l.levels_json()).unwrap_or_else(|| json!({}))
}

/// { running, started, pid, error, log } of a plugin's process ({ running: false } when it never ran).
#[tauri::command(async)]
pub fn plugin_proc_status(plugin: String, name: String) -> Value {
    proc_get(&plugin, &name).map(|p| p.json()).unwrap_or_else(|| json!({ "plugin": plugin, "name": name, "running": false, "pid": 0, "started": 0, "error": "", "code": null, "log": [] }))
}

/// Whether a keybind's action lasts while its key is held (push to talk).
pub fn is_held(action: &str) -> bool {
    let mut parts = action.splitn(3, ':');
    let (Some("plugin"), Some(id), Some(act)) = (parts.next(), parts.next(), parts.next()) else { return false };
    installed().iter().any(|p| p.manifest.id == id && p.manifest.actions.iter().any(|a| a.id == act && a.hold))
}

pub fn fire(core: &Arc<Core>, action: &str) {
    let at = util::now_secs();
    let mut parts = action.splitn(3, ':');
    let (_, Some(id), Some(act)) = (parts.next(), parts.next(), parts.next()) else { return };
    let Some(p) = installed().into_iter().find(|p| p.manifest.id == id) else {
        return util::log(&format!("plugins: a keybind asked for {action}, but that plugin is not installed or is off"));
    };
    let Some(def) = p.manifest.actions.iter().find(|a| a.id == act) else { return };
    let s = core.settings();
    if !def.process.is_empty() {
        if proc_stop(id, &def.process, true) {
            core.toast(if def.stopped.is_empty() { &p.manifest.name } else { &def.stopped }, "");
        } else {
            let saved = &s.plugins.get(id).cloned().unwrap_or(Value::Null)["procs"][&def.process];
            let args: Vec<String> = saved["args"].as_array().map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()).unwrap_or_default();
            if saved["live"].is_object() {
                match crate::live::start(core, id, &def.process, saved["live"].clone(), false) {
                    Ok(_) => core.toast(if def.started.is_empty() { &p.manifest.name } else { &def.started }, ""),
                    Err(e) => {
                        crate::recend::by_itself(&s);
                        core.toast(&p.manifest.name, &e);
                    }
                }
            } else if args.is_empty() {
                core.toast(&p.manifest.name, crate::lang::tr(&s.language, "Open Glint and set it up first"));
            } else {
                match proc_start(core, id, &def.process, &args, saved["audio"].as_bool().unwrap_or(false), false, None, None, None) {
                    Ok(_) => core.toast(if def.started.is_empty() { &p.manifest.name } else { &def.started }, ""),
                    Err(e) => core.toast(&p.manifest.name, &e),
                }
            }
        }
    }
    deliver(core, json!({ "plugin": id, "action": act, "at": at }), def.process.is_empty());
}

pub fn fire_up(core: &Arc<Core>, action: &str) {
    let at = util::now_secs();
    let mut parts = action.splitn(3, ':');
    let (_, Some(id), Some(act)) = (parts.next(), parts.next(), parts.next()) else { return };
    let Some(p) = installed().into_iter().find(|p| p.manifest.id == id) else { return };
    if p.manifest.actions.iter().any(|a| a.id == act && a.hold) {
        deliver(core, json!({ "plugin": id, "action": act, "up": true, "at": at }), true);
    }
}

static PAGE_READY: AtomicBool = AtomicBool::new(false);
static QUEUED: Mutex<Vec<Value>> = Mutex::new(Vec::new());

fn deliver(core: &Arc<Core>, v: Value, wake: bool) {
    if PAGE_READY.load(Ordering::SeqCst) {
        if let Some(app) = core.app.get() {
            crate::app::plugin_key(app);
        }
        core.emit("plugin-action", v);
        return;
    }
    if !wake {
        return;
    }
    {
        let mut q = QUEUED.lock().unwrap();
        if q.len() < 32 {
            q.push(v);
        }
    }
    if let Some(app) = core.app.get() {
        crate::app::wake_main(app);
    }
}

#[tauri::command]
pub fn plugin_take_actions() -> Vec<Value> {
    PAGE_READY.store(true, Ordering::SeqCst);
    std::mem::take(&mut *QUEUED.lock().unwrap())
}

pub fn page_gone() {
    PAGE_READY.store(false, Ordering::SeqCst);
}

static PENDING: OnceLock<Mutex<HashMap<u64, Sender<Result<Value, String>>>>> = OnceLock::new();
static SEQ: AtomicU64 = AtomicU64::new(1);

fn pending() -> &'static Mutex<HashMap<u64, Sender<Result<Value, String>>>> {
    PENDING.get_or_init(|| Mutex::new(HashMap::new()))
}

#[tauri::command]
pub fn plugin_ready() {
    READY.store(true, Ordering::SeqCst);
}

#[tauri::command]
pub fn plugin_reply(rid: u64, ok: bool, value: Value) {
    if let Some(tx) = pending().lock().unwrap().remove(&rid) {
        let _ = tx.send(if ok { Ok(value) } else { Err(value.as_str().map(str::to_string).unwrap_or_else(|| value.to_string())) });
    }
}

/// A random token for api.json: std's RandomState is seeded by the operating system.
pub(crate) fn token() -> String {
    use std::collections::hash_map::RandomState;
    use std::hash::{BuildHasher, Hasher};
    (0..4)
        .map(|i| {
            let mut h = RandomState::new().build_hasher();
            h.write_u64(util::unix_ms() ^ (std::process::id() as u64) << 20 ^ i);
            format!("{:016x}", h.finish())
        })
        .collect()
}

pub fn start(app: AppHandle, show_main: fn(&AppHandle)) {
    let list = installed();
    if !list.is_empty() {
        util::log(&format!("plugins: {}", list.iter().map(|p| format!("{} {}", p.manifest.id, p.manifest.version)).collect::<Vec<_>>().join(", ")));
    }
    if !list.iter().any(|p| p.manifest.api) {
        let _ = fs::remove_file(plugins_dir().join("api.json"));
        return;
    }
    let listener = match TcpListener::bind("127.0.0.1:0") {
        Ok(l) => l,
        Err(e) => return util::log(&format!("plugins: the local API could not start: {e}")),
    };
    let port = listener.local_addr().map(|a| a.port()).unwrap_or(0);
    let token = token();
    let info = json!({ "port": port, "token": token, "pid": std::process::id(), "version": env!("CARGO_PKG_VERSION") });
    if let Err(e) = fs::write(plugins_dir().join("api.json"), info.to_string()) {
        return util::log(&format!("plugins: api.json could not be written: {e}"));
    }
    util::log(&format!("plugins: local API on 127.0.0.1:{port} for {}", list.iter().filter(|p| p.manifest.api).map(|p| p.manifest.id.as_str()).collect::<Vec<_>>().join(", ")));
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let app = app.clone();
            let token = token.clone();
            std::thread::spawn(move || serve(stream, &app, &token, show_main));
        }
    });
}

fn serve(stream: TcpStream, app: &AppHandle, token: &str, show_main: fn(&AppHandle)) {
    let Ok(write_half) = stream.try_clone() else { return };
    let out = Mutex::new(write_half);
    let send = |v: Value| {
        let mut w = out.lock().unwrap();
        let _ = writeln!(w, "{v}");
        let _ = w.flush();
    };
    let mut lines = BufReader::new(stream).lines();
    let authed = lines.next().and_then(|l| l.ok()).and_then(|l| serde_json::from_str::<Value>(&l).ok()).is_some_and(|v| v["token"].as_str() == Some(token));
    if !authed {
        send(json!({ "error": "wrong token" }));
        return;
    }
    send(json!({ "ok": true }));
    for line in lines.map_while(Result::ok) {
        let Ok(req) = serde_json::from_str::<Value>(&line) else {
            send(json!({ "id": null, "error": "not JSON" }));
            continue;
        };
        let id = req["id"].clone();
        let method = req["method"].as_str().unwrap_or("").to_string();
        let params = req.get("params").cloned().unwrap_or(Value::Null);
        let answer = if method == "glint.hello" {
            Ok(json!({ "version": env!("CARGO_PKG_VERSION"), "window_open": app.get_webview_window("main").is_some() && !crate::warm::unused(), "ready": READY.load(Ordering::SeqCst) }))
        } else {
            call(app, &method, params, show_main)
        };
        send(match answer {
            Ok(result) => json!({ "id": id, "result": result }),
            Err(error) => json!({ "id": id, "error": error }),
        });
    }
}

fn call(app: &AppHandle, method: &str, params: Value, show_main: fn(&AppHandle)) -> Result<Value, String> {
    let ms = params["timeout_ms"].as_u64().unwrap_or(120_000).clamp(1_000, 3_600_000);
    if crate::warm::unused() {
        show_main(app);
    }
    if !READY.load(Ordering::SeqCst) {
        if app.get_webview_window("main").is_none() {
            show_main(app);
        }
        let t0 = Instant::now();
        while !READY.load(Ordering::SeqCst) {
            if t0.elapsed() > Duration::from_secs(30) {
                return Err("Glint's window did not get ready in 30 seconds".into());
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }
    let rid = SEQ.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = channel();
    pending().lock().unwrap().insert(rid, tx);
    if let Err(e) = app.emit_to("main", "plugin-rpc", json!({ "rid": rid, "method": method, "params": params })) {
        pending().lock().unwrap().remove(&rid);
        return Err(format!("could not reach Glint's window: {e}"));
    }
    let answer = rx.recv_timeout(Duration::from_millis(ms));
    pending().lock().unwrap().remove(&rid);
    answer.unwrap_or_else(|_| Err(format!("no answer from Glint in {} s (is the window still open?)", ms / 1000)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn listing(id: &str, version: &str, min: &str, locked: bool) -> Listing {
        Listing { id: id.into(), version: version.into(), min_glint: min.into(), locked, ..Default::default() }
    }
    fn have(id: &str, version: &str, official: bool) -> (String, String, bool) {
        (id.into(), version.into(), official)
    }

    #[test]
    fn automatic_update_picks_only_what_may_be_installed() {
        let listed = [
            listing("newer", "0.2.0", "", false),
            listing("same", "0.1.0", "", false),
            listing("too-new", "0.3.0", "9.0.0", false),
            listing("busy", "0.2.0", "", false),
            listing("hand", "0.2.0", "", false),
            listing("locked-kept", "0.2.0", "", true),
            listing("locked-lost", "0.2.0", "", true),
        ];
        let now = [
            have("newer", "0.1.0", true),
            have("same", "0.1.0", true),
            have("too-new", "0.1.0", true),
            have("busy", "0.1.0", true),
            have("hand", "0.1.0", false),
            have("locked-kept", "0.1.0", true),
            have("locked-lost", "0.1.0", true),
            have("gone", "0.1.0", true),
        ];
        let (go, wait) = auto_pick(&listed, &now, "0.1.63", &|id| id == "busy", &|id| id == "locked-kept");
        assert_eq!(go, ["newer", "locked-kept"]);
        assert_eq!(wait, ["busy"]);
    }
}
