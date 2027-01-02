"use strict";

const THEME_PROMPT = `Write a CSS theme for a desktop app called Glint (a game clip library, dark UI). Reply with CSS only, in one code block, nothing else.

How theming works: the app reads its colors from CSS variables on :root. Set these to recolor everything:
  --bg         window background (darkest)
  --panel      cards, side panels, dialogs
  --raised     buttons and raised surfaces
  --raised-2   hover state of raised surfaces
  --line       faint borders
  --line-2     stronger borders
  --text       main text
  --muted      secondary text
  --dim        faint text and disabled items
  --accent     highlight color: active items, primary buttons, progress bars
               (it also colors the big star of the taskbar and tray icon when "Match the taskbar icon to the theme" is on)
  --accent-2   lighter accent, for hover (also the small star of that icon)
  --accent-ink text drawn on top of the accent color (must contrast with --accent)
  --danger, --ok, --warn   red, green, yellow status colors
  --sans, --serif, --mono  font stacks (--serif is used for the big page titles and the logo)

Useful selectors if you want to go further than colors:
  .topbar (top bar), .side (left sidebar), .nav-item and .nav-item.active (sidebar entries),
  .page-head h1 (page title), .card and .thumb (clip cards and their thumbnails), .chip and .chip.active (filter chips),
  .btn and .btn.primary (buttons), .section and .section > h2 (settings groups and their titles),
  .row (one setting), .statusbar (bottom bar), .viewer (clip viewer)

Rules: use backdrop-filter only on .topbar, .side and .statusbar, never on cards, rows or buttons: it makes scrolling slow. Keep text readable (contrast of at least 4.5:1 between --text and --bg, --panel, --raised and --raised-2, the same for --muted, and between --accent-ink and --accent). When you give one part its own background (.viewer, .side, .section), set --text, --muted, --raised, --raised-2, --line and --line-2 on that part too. Leave border-radius and --radius alone unless I ask for other corners. Keep it a dark theme unless I ask for a light one. Do not hide or move anything; only restyle. Do not use @import or url() to load anything from the internet.

The look I want: `;

function recommended() {
  const hw = S.hardware || {};
  const encName = { nvenc: "NVIDIA NVENC", amf: "AMD AMF", qsv: "Intel Quick Sync", x264: "x264" }[hw.encoder] || "";
  const autoL = (key) => (typeof cap2AutoLabel === "function" ? cap2AutoLabel(key) : t("Auto"));
  return {
    encoder: { value: hw.encoder || "auto", also: ["auto"], label: encName },
    method: { value: "auto", also: [], label: autoL("method") },
    aspect: { value: "auto", also: [], label: autoL("aspect") },
    bitrate: { value: 0, also: [], label: autoL("bitrate") },
    height: { value: 0, also: [], label: t("Native") },
    "blur.gpu_type": { value: hw.gpu ? hw.gpu.vendor : "nvidia", also: [], label: "" },
  };
}

function markRecommended(paths) {
  const rec = recommended();
  for (const path of paths) {
    const el = $(`#view [data-set="${path}"]`);
    const r = rec[path];
    if (!el || !r) continue;
    const cur = capGet(path);
    const good = String(cur) === String(r.value) || r.also.includes(cur);
    el.classList.toggle("rec", good);
    const name = el.closest(".row")?.querySelector(".name");
    if (!name) continue;
    if (!good) name.insertAdjacentHTML("beforeend", `<button class="rec-use" data-act="rec-use" data-rec-path="${path}" data-rec-value="${esc(r.value)}"${typeof r.value === "number" ? " data-num" : ""}>${t("Use recommended: {value}", { value: r.label })}</button>`);
  }
}

async function confirmHardwareChoice(path, value) {
  const hw = S.hardware || {};
  if (!hw.gpu) return true;
  const brand = { nvidia: "NVIDIA", amd: "AMD", intel: "Intel" };
  const wants = path === "encoder" ? { nvenc: "nvidia", amf: "amd", qsv: "intel" }[value] : value;
  const has = (v) => (hw.gpus || []).some((g) => g.vendor === v);
  if (path === "encoder" && value === "x264") {
    return ask(t("x264 uses far more CPU while you play than your graphics card ({gpu}) would. Use x264 anyway?", { gpu: hw.gpu.name }), t("Use x264"));
  }
  if (!wants || has(wants)) return true;
  return ask(t("The {brand} option only works with {brand} graphics, and this PC has {gpu}. Use it anyway?", { gpu: hw.gpu.name, brand: brand[wants] || wants }), t("Use it anyway"));
}
const row = (name, hint, ctl) => `<div class="row"><div class="txt"><div class="name">${name}</div>${hint ? `<div class="hint">${hint}</div>` : ""}</div><div class="ctl">${ctl}</div></div>`;
const toggle = (path) => `<label class="switch"><input type="checkbox" data-set="${path}" ${getPath(S.settings, path) ? "checked" : ""}><i></i></label>`;
const select = (path, opts, num = false) => {
  const cur = capGet(path);
  return `<select class="field" data-set="${path}" ${num ? "data-num" : ""}>${opts.map(([v, l]) => `<option value="${esc(v)}"${String(cur) === String(v) ? " selected" : ""}>${esc(l)}</option>`).join("")}</select>`;
};
const number = (path, min, max, step = 1) => `<input class="field" type="number" data-set="${path}" data-num min="${min}" max="${max}" step="${step}" value="${getPath(S.settings, path)}">`;
const pageHead = (title, sub) => `<div class="page-head"><div><h1>${title}</h1>${sub ? `<div class="sub">${sub}</div>` : ""}</div></div>`;

function bufferPlan() {
  const s = S.settings;
  const total = maxSecs() + 5;
  const window = s.buffer_ram_secs || 30;
  const mode = s.buffer === "ram" || s.buffer === "disk" ? s.buffer : "mixed";
  const allRam = mode === "ram" || (mode === "mixed" && total <= window + 15);
  const ramSecs = allRam ? total : mode === "disk" ? 0 : window;
  const perSec = ((s.bitrate || S.status.max_mbps || 0) * 1e6) / 8 + ((s.desktop_audio ? 1 : 0) + (s.mic ? 1 : 0) + (audSplit(s) ? 3 : s.game_audio ? 1 : 0)) * 192000;
  return { mode, allRam, window, ram: perSec * Math.max(ramSecs, 1), disk: allRam ? 0 : perSec * (total - ramSecs) };
}

function recordingSections() {
  const s = S.settings;
  const mon = S.monitors[s.monitor] || S.monitors[0] || { width: 1920, height: 1080, hz: 60 };
  const heights = [720, 900, 1080, 1200, 1440, 1600, 2160].filter((h) => h < mon.height);
  const even = (v) => Math.floor(v / 2) * 2;
  const src = mon.width / mon.height;
  const display = (mon.native_width || mon.width) / (mon.native_height || mon.height);
  const parsed = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(s.aspect || "");
  const ratio = s.aspect === "source" ? src : parsed ? parsed[1] / parsed[2] : src < display * 0.92 ? display : src;
  const widthAt = (h) => even(Math.round(Math.abs(ratio / src - 1) < 0.01 ? (mon.width * h) / mon.height : h * ratio));
  const stretched = Math.abs(ratio / src - 1) >= 0.01;
  const curH = capGet("height", s, mon);
  if (curH && !heights.includes(curH)) heights.push(curH), heights.sort((a, b) => a - b);
  const resOpts = [...heights.map((h) => [h, `${h}p  (${widthAt(h)}×${h})`]), [0, `${t("Native")}  (${widthAt(mon.height)}×${mon.height})`]];
  const aspectHint = stretched
    ? t("You play stretched at {res}, so clips are widened to {wide}", { res: `${mon.width}×${mon.height}`, wide: `${widthAt(mon.height)}×${mon.height}` })
    : t("Auto widens clips from stretched resolutions");
  const fpsList = [...new Set([15, 24, 30, 48, 60, 75, 90, 100, 120, 144, 165, 180, 200, 240, 280, 360, mon.hz, capGet("fps", s, mon)])].filter((f) => f <= Math.max(60, mon.hz)).sort((a, b) => a - b);
  const st = S.status;
  const plan = bufferPlan();
  const sizes = { secs: fmtLen(plan.window), ram: fmtSize(plan.ram), disk: fmtSize(plan.disk) };
  const bufferHint = plan.mode === "ram" ? t("Up to {ram} of RAM", sizes)
    : plan.mode === "disk" ? t("Up to {disk} on disk", sizes)
    : plan.allRam ? t("Up to {ram} of RAM", sizes)
    : t("Newest {secs} in RAM. Up to {ram} of RAM and {disk} on disk", sizes);
  const bufferDir = s.buffer_dir || "%LOCALAPPDATA%\\Glint\\buffer";
  const extra = kbExtraMons();
  return `
    <div class="section"><h2>${t("Video")}</h2>
      ${row(t("Monitor"), "" + (extra.length ? `<br>${t("Also buffered for a keybind: {list}", { list: extra.map((m) => esc(monName(m))).join(", ") })}` : ""), monPick({ set: "monitor", value: s.monitor, inline: true }))}
      ${row(t("Resolution"), "", select("height", resOpts, true))}
      ${row(t("Aspect ratio"), aspectHint, select("aspect", [["auto", t("Auto (fix stretched res)")], ["16:9", "16:9"], ["16:10", "16:10"], ["21:9", "21:9"], ["32:9", "32:9"], ["4:3", "4:3"], ["source", t("As captured (no fix)")]]))}
      ${row(t("Frame rate"), "", select("fps", fpsList.map((f) => [f, `${f} fps`]), true))}
      ${row(t("Bitrate"), s.bitrate ? (plan.disk ? t("The {length} buffer takes up to {size}", { length: fmtLen(maxSecs()), size: fmtSize((s.bitrate * 1e6 * maxSecs()) / 8) }) : t("The {length} buffer takes up to {size} of RAM", { length: fmtLen(maxSecs()), size: fmtSize((s.bitrate * 1e6 * maxSecs()) / 8) })) : "", select("bitrate", [[0, t("Auto")], ...[...new Set([5, 8, 10, 15, 20, 30, 40, 50, 60, 80, 100, s.bitrate])].filter(Boolean).sort((a, b) => a - b).map((b) => [b, `${b} Mbps`])], true))}
      ${s.bitrate ? "" : row(t("Quality"), st.max_mbps ? t("Up to {mbps} Mbps", { mbps: st.max_mbps.toFixed(0) }) : "", select("quality", [["low", t("Low")], ["medium", t("Medium")], ["high", t("High")], ["ultra", t("Ultra")], ["render", t("Render (near-lossless, large)")]]))}
      ${row(t("Clip format"), s.clip_format === "mkv" ? t("Some apps and sites only play MP4") : "", select("clip_format", [["mp4", "MP4"], ["mkv", "MKV"]]))}
      ${typeof renderPrepRows === "function" ? renderPrepRows(s, mon, st) : ""}
      ${row(t("Encoder"), "", select("encoder", IS_LINUX ? [["auto", t("Auto")], ["nvenc", "NVIDIA NVENC"], ["vaapi", "VAAPI (AMD, Intel)"], ["x264", t("x264 (CPU, heavy)")]] : [["auto", t("Auto")], ["nvenc", "NVIDIA NVENC"], ["amf", "AMD AMF"], ["qsv", "Intel Quick Sync"], ["x264", t("x264 (CPU, heavy)")]]))}
      ${IS_LINUX ? row(t("Capture method"), t("Auto uses GPU Screen Recorder when it is installed (Settings, Components): games at their full frame rate. Wayland desktops share the screen through the desktop's portal (it asks once); X11 is read directly"), select("method", [["auto", t("Auto")], ["gsr", "GPU Screen Recorder (portal)"], ["gsr-kms", t("GPU Screen Recorder (monitor, asks for your password once)")], ["portal", "Desktop portal (GStreamer)"], ["x11", "X11"]])) : row(t("Capture method"), t("Graphics Capture is smoother at high frame rates") + win10CaptureHint() + (typeof cap2BorderHint === "function" ? cap2BorderHint() : ""), select("method", [["auto", t("Auto")], ["wgc", "Windows Graphics Capture"], ["dda", "Desktop Duplication"]]))}
      ${row(t("Show cursor"), "", toggle("cursor"))}
      ${IS_LINUX || s.method === "dda" ? "" : row(t("Lighter capture"), t("Uses less of the graphics card, but motion can be less smooth"), toggle("capture_light"))}
    </div>
    <div class="section"><h2>${t("Replay buffer")}</h2>
      ${row(t("Keep the buffer in"), bufferHint, select("buffer", [["mixed", t("RAM + disk")], ["ram", t("RAM only")], ["disk", t("Disk only")]]))}
      ${plan.mode === "mixed" ? row(t("Kept in RAM"), "", select("buffer_ram_secs", [...new Set([15, 30, 60, 120, plan.window])].sort((a, b) => a - b).map((n) => [n, t("Last {length}", { length: fmtLen(n) })]), true)) : ""}
      ${plan.mode === "ram" ? "" : row(t("Buffer folder"), `<span class="path" title="${esc(bufferDir)}">${esc(bufferDir)}</span><br>${t("An SSD is best")}`, `<button class="btn sm" data-act="pick-buffer-dir">${t("Change")}</button>${s.buffer_dir ? `<button class="btn sm" data-act="reset-buffer-dir">${t("Default")}</button>` : ""}`)}
    </div>`;
}

const CAP_RECOMMENDED = ["encoder", "method", "aspect", "bitrate", "height"];
function capSidesHtml() {
  if (!capSides()) return "";
  const half = (id, name) => `<button type="button" class="cm-half" data-act="cap-side" data-side="${id}" aria-pressed="${capSide() === id}">${esc(name)}</button>`;
  return `<div class="cm-pill cap-sides ${capSide()}"><div class="cm-halves" role="group" aria-label="${esc(t("Capture"))}"><span class="cm-thumb" aria-hidden="true"></span>${half("recording", t("Clips"))}${half("recordings", t("Recordings"))}</div></div>`;
}
function capSummary() {
  const s = S.settings, h = capGet("height");
  return [s.capture_mode === "game" ? t("Game") : monName(capMon()), h ? `${h}p` : t("Native"), `${capGet("fps")} fps`,
    s.bitrate ? `${s.bitrate} Mbps` : `${t("Quality")}: ${cap2ValueText("quality", s.quality)}`, CAP2_ENC[s.encoder] || cap2AutoLabel("encoder")].join(" · ");
}
function renderRecording() {
  if (capSide() === "recordings") {
    $("#view").innerHTML = pageHead(t("Capture"), "") + capSidesHtml() + setOf("recordings", setSections("recordings"));
    return;
  }
  const st = S.status;
  const elsewhere = S.monitors.length > 1 ? kbElsewhere() : [];
  $("#view").innerHTML = pageHead(t("Capture"), "") + capSidesHtml() + `
    ${typeof cap2TopHtml === "function" ? cap2TopHtml() : ""}
    ${st.error && st.recording ? `<div class="note bad"><b>${t("Capture problem:")}</b> ${esc(st.error)}${typeof depsErrorExtra === "function" ? depsErrorExtra(st.error) : ""}</div>` : ""}
    ${st.encoder_note ? `<div class="note bad"><b>${t("Not recording on the graphics card:")}</b> ${esc(st.encoder_note)}</div>` : ""}
    ${elsewhere.map((e) => `<div class="note bad">${t("<b>{keys}</b> saves <b>{monitor}</b>, not the monitor chosen here: that keybind has its own monitor.", { keys: esc(e.keys), monitor: esc(monName(e.monitor)) })} <button class="btn sm" data-page="keybinds" style="margin-left:8px">${t("Open Keybinds")}</button></div>`).join("")}
    ${recordingSections()}`;
  markRecommended(CAP_RECOMMENDED);
  if (typeof cap2AfterRender === "function") cap2AfterRender();
}

const setNav = () => [
  [t("App"), [["settings", "general", t("General"), "gear"], ["settings", "language", t("Language"), "globe"], ["settings", "look", t("Appearance"), "palette"], ["settings", "interface", t("Interface"), "window"]]],
  [t("Clips"), [["recording", "", t("Capture"), "rec"], ["settings", "audio", t("Audio"), "mic"], ["settings", "sounds", t("Sounds"), "sound"], ["keybinds", "", t("Keybinds"), "keys"], ["settings", "storage", t("Storage"), "folder"]]],
  [t("More"), [
    ...(typeof plugSetCats === "function" ? plugSetCats() : []).map(([id, name]) => ["settings", id, name, "plugSet"]),
    ["settings", "program", t("Updates"), "refresh"],
    ...(typeof shareFeature === "function" && shareFeature() ? [["settings", "share", t("Share links"), "link"]] : []),
    ["settings", "components", t("Components"), "box"],
  ]],
];
const setPages = () => setNav().flatMap(([, pages]) => pages);
const setCats = () => setPages().filter(([page]) => page === "settings").map(([, id, name]) => [id, name]);
const capSides = () => typeof plugHasPage === "function" && plugHasPage("recordings");
const capSide = () => (S.capSide === "recordings" && capSides() ? "recordings" : "recording");
function setTitle(cat) {
  const name = (setPages().find(([page, id]) => (id || page) === (cat === "recordings" ? "recording" : cat)) || [])[2] || "";
  return cat === "recordings" ? `${name} › ${t("Recordings")}` : cat === "recording" && capSides() ? `${name} › ${t("Clips")}` : name;
}
const SET_PAGES = ["settings", "recording", "keybinds"];
const inSettings = () => SET_PAGES.includes(S.page);
const setQuery = () => (S.setQ || "").trim().toLowerCase();
function setWhere(cat) {
  if (cat === "capture" || cat === "recording" || cat === "recordings") return ["recording", ""];
  if (cat === "keybinds") return ["keybinds", ""];
  const known = (id) => setCats().some(([x]) => x === id);
  return ["settings", known(cat) ? cat : known(S.lastSetCat) ? S.lastSetCat : "general"];
}

function setNavRender() {
  if (S.page === "settings") S.setCat = setWhere(S.setCat)[1] || "general";
  const item = ([page, cat, name, icon]) => `<button class="nav-item" data-page="${page}" data-setcat="${esc(cat)}" data-hover title="${esc(name)}">${ICON[icon] || ICON.gear}<span class="label">${esc(name)}</span></button>`;
  keepHtml("#nav-set").innerHTML = setNav().map(([label, pages]) => `<hr class="set-sep"><div class="nav-label">${esc(label)}</div>${pages.map(item).join("")}`).join("");
  chromeAttr($("#nav-set"), "aria-label", t("Settings"));
  const searching = !!setQuery();
  $(".set-search").classList.toggle("on", searching);
  for (const b of $$("#nav-set .nav-item")) {
    const on = !searching && b.dataset.page === S.page && (S.page !== "settings" || b.dataset.setcat === S.setCat);
    if (on === b.classList.contains("active")) continue;
    b.classList.toggle("active", on);
    if (!on) { b.removeAttribute("aria-current"); continue; }
    b.setAttribute("aria-current", "page");
    b.scrollIntoView({ block: "nearest" });
  }
}

const SET_SECTIONS = {
  general: () => `
    <div class="section"><h2>${t("Startup")}</h2>
      ${row(IS_LINUX ? t("Start when you sign in") : t("Start with Windows"), S.startup === "blocked" ? `<span class="v-warn">${t("Turned off in Windows. Turn it on in Task Manager, Startup apps.")}</span>` : t("Starts hidden in the tray"), toggle("autostart"))}
      ${row(t("Start clipping when Glint starts"), "", toggle("record_on_start"))}
    </div>
    <div class="section"><h2>${t("Window")}</h2>
      ${row(t("When I close the window (X)"), S.settings.close_to_tray
        ? t("Quit from the tray icon's menu")
        : t("Clipping stops until you open Glint again"),
        select("close_to_tray", [["true", t("Keep Glint running in the tray")], ["false", t("Quit Glint")]]))}
      ${row(t("Minimize to tray when a game starts"), "", toggle("game_tray"))}
      ${IS_LINUX && (S.hardware?.gpu?.vendor === "nvidia" || S.settings.gpu_window) ? row(t("Draw the window with the graphics card"), t("Experimental. Smoother playback in the editor on NVIDIA cards. Used the next time Glint starts. If the window then stays empty, quit Glint and start it again: it turns itself off"), toggle("gpu_window")) : ""}
    </div>
    <div class="section"><h2>${t("Exports")}</h2>
      ${row(t("Read video on the graphics card when exporting"), t("Uses less CPU, but exports are not faster. NVIDIA only"), select("hw_decode", [["off", t("Off")], ["auto", t("On")]]))}
      ${row(t("Export priority"), t("High finishes sooner, but the PC may stutter"), select("export_priority", [["low", t("Low")], ["normal", t("Normal")], ["high", t("High")]]))}
    </div>`,
  language: () => `
    <div class="section"><h2>${t("Language")}</h2>
      ${row(t("Language"), t("The tray menu changes after a restart"), `<select class="field" data-lang aria-label="${esc(t("Language"))}">${Object.entries(window.GLINT_LANGS).map(([code, lang]) => `<option value="${code}"${(S.settings.language || "en") === code ? " selected" : ""}>${esc(lang.name)}</option>`).join("")}</select>`)}
    </div>`,
  look: () => `
    <div class="section"><h2>${t("Appearance")}</h2>
      ${presetTilesHtml()}
      ${colorRowsHtml()}
      ${typeof bdPickerHtml === "function" ? bdPickerHtml() : ""}
      ${row(t("Match the taskbar icon to the theme"), "", (typeof iconReloadButton === "function" ? iconReloadButton() : "") + toggle("icon_theme"))}
    </div>`,
  interface: () => `
    <div class="section"><h2>${t("Window")}</h2>
      ${row(t("Interface size"), "", select("ui_zoom", [70, 80, 90, 100, 110, 125, 150].map((z) => [z, `${z}%`]), true))}
      ${row(t("Screenshot button"), "", toggle("shot_button"))}
      ${row(t("Screenshot preview"), "", toggle("shot_preview"))}
      ${row(t("Record button"), "", toggle("rec_button"))}
      ${row(t("Renders button"), "", select("renders_button", [["auto", t("While rendering")], ["always", t("Always")], ["never", t("Never")]]))}
    </div>
    <div class="section"><h2>${t("Library and clips")}</h2>
      ${row(t("Tags on clips"), "", `<div class="tag-kinds">${CARD_TAGS.map((k) => `<button type="button" class="chip${(S.settings.card_tags || []).includes(k) ? " active" : ""}" data-act="tag-kind" data-kind="${k}" aria-pressed="${(S.settings.card_tags || []).includes(k)}">${esc(cardTagLabel(k))}</button>`).join("")}</div>`)}
      ${row(t("File extension on clips"), "", toggle("card_ext"))}
      ${row(t("Show the main folder when it is empty"), "", toggle("show_empty_main"))}
      ${row(t("Clip details"), "", toggle("clip_details"))}
      ${row(t("Clip arrows in fullscreen"), "", `<input class="range" type="range" min="20" max="100" step="5" data-set="nav_opacity" data-num value="${S.settings.nav_opacity}"><span class="range-val">${S.settings.nav_opacity}%</span>`)}
    </div>`,
  recordings: () => "",
  audio: () => (typeof audSectionHtml === "function" ? audSectionHtml() : ""),
  sounds: () => `
    <div class="section"><h2>${t("Clips and recordings")}</h2>
      ${soundRow("clip")}
      ${soundRow("shot")}
      ${soundRow("rec")}
      ${row(t("Volume"), "", volume("sound_volume", 5))}
    </div>
    <div class="section"><h2>${t("Interface")}</h2>
      ${row(t("Interface sounds"), "", toggle("ui_sounds"))}
      ${(S.settings.ui_sounds_preset || "soft") === "soft" ? "" : row(t("Style"), "", `<span data-sfx="none">${select("ui_sounds_preset", [["soft", t("Soft")], ["creamy", t("Creamy")], ["breeze", t("Breeze")], ["glass", t("Glass")], ["wood", t("Wood")]])}</span>`)}
      ${S.settings.ui_sounds_hover ? row(t("Sounds when the pointer moves over things"), "", toggle("ui_sounds_hover")) : ""}
      ${row(t("Volume"), "", volume("ui_sounds_volume", 0))}
    </div>`,
  storage: () => `
    <div class="section"><h2>${t("Clips")}</h2>
      ${row(t("Clips folder"), `<span class="path" title="${esc(S.settings.clips_dir)}">${esc(S.settings.clips_dir)}</span>`, `<button class="btn sm" data-act="pick-dir">${t("Change")}</button><button class="btn sm" data-act="open-dir">${t("Open")}</button>`)}
      ${row(t("Game folders"), t("Saves new clips into a subfolder per game"), toggle("game_folders"))}
      ${typeof namingRowHtml === "function" ? namingRowHtml() : ""}
      ${row(t("Sort existing clips"), t("Moves clips that are not in a folder"), `<button class="btn sm" data-act="sort-games">${t("Sort by game")}</button>`)}
    </div>
    <div class="section"><h2>${t("Screenshots")}</h2>
      ${row(t("Screenshot format"), t("In a game, screenshots have the resolution of your clips."), select("screenshot_format", SHOT_FORMATS()))}
      ${S.monitors.length > 1 ? row(t("Screenshot key takes"), "", select("screenshot_screen", SHOT_SCREENS())) : ""}
    </div>`,
  program: () => `
    <div class="section"><h2>${t("Updates")}</h2>
      ${row(t("Version"), "", `<span class="path">Glint ${esc(verName(S.version))}</span><button class="btn sm" data-act="whats-new" data-sfx="open">${t("Changelog")}</button>`)}
      ${row(t("Tour"), "", `<button class="btn sm" data-act="tour" data-sfx="open">${t("Take the tour")}</button>`)}
      ${S.store ? "" : row(t("Check for updates daily"), "", toggle("update_check"))}
      ${S.store ? "" : row(t("Install updates automatically"), t("Only while the window is closed and nothing is running"), toggle("update_auto"))}
      ${S.store ? "" : row(t("Get new versions early"), t("A day or two before everyone else. May have more bugs"), toggle("update_early"))}
      ${typeof pollsSettingRow === "function" ? pollsSettingRow() : "" }
    </div>`,
  share: () => (typeof shareSettingsSection === "function" ? shareSettingsSection() : ""),
  components: () => `${typeof depsSection === "function" ? depsSection() : ""}
    <div class="section"><h2>ffmpeg</h2>
      ${row(t("ffmpeg.exe path"), S.ffmpeg ? t("Using {path}", { path: `<span class="path" title="${esc(S.ffmpeg)}">${esc(S.ffmpeg)}</span>` }) : t("Not found"), `<input class="field" type="text" data-set="ffmpeg_path" value="${esc(S.settings.ffmpeg_path)}" placeholder="${esc(S.ffmpeg ? t("Auto ({name})", { name: S.ffmpeg }) : t("Auto"))}" style="width:340px">`)}
    </div>`,
};
const setSections = (cat) => (SET_SECTIONS[cat]?.() || "") + (typeof plugSettingsHtml === "function" ? plugSettingsHtml(cat) : "");
const setOf = (cat, html) => String(html).replace(/<div class="section/g, () => `<div data-cat="${cat}" class="section`);

function renderSettings() {
  const searching = !!setQuery(), cat = S.setCat;
  const body = searching
    ? setPages().map(([page, id]) => (page === "recording" ? setOf(page, recordingSections()) + setOf("recordings", setSections("recordings")) : page === "keybinds" ? setOf(page, keybindSections()) : setOf(id, setSections(id)))).join("")
    : setOf(cat, setSections(cat));
  const noFfmpeg = S.ffmpeg || searching ? ""
    : cat === "components" ? `<div class="note bad">${t("<b>ffmpeg.exe was not found.</b> Glint needs ffmpeg 8 or newer. Install it or set its path below.")}</div>`
      : `<div class="note bad">${t("<b>ffmpeg.exe was not found.</b> Glint needs ffmpeg 8 or newer.")} <button class="btn sm" data-page="settings" data-setcat="components">${t("Open Components")}</button></div>`;
  $("#view").innerHTML = `${pageHead(searching ? t("Search results") : setTitle(cat), "")}${noFfmpeg}${body}
    ${searching || cat !== "program" ? "" : `
    <p class="credits-text">${t("Eternal thanks to my friends {a} and {b}, who helped build this project alongside me. I really appreciate you both.", { a: "heaven", b: "rubust" })}
      ${t("And thank you to everyone who chooses Glint over the major clipping services. It keeps me motivated to keep working on it.")}</p>`}
    ${typeof creditsFooter === "function" ? creditsFooter() : ""}
    <div class="note" id="set-none" hidden></div>`;
  if (searching) {
    markRecommended(CAP_RECOMMENDED);
    if (typeof cap2AfterRender === "function") cap2AfterRender();
  }
  applySettingsFilter();
}

const volume = (path, min) => `<input class="range" type="range" min="${min}" max="100" step="5" data-set="${path}" data-num value="${S.settings[path] ?? 50}"><span class="range-val">${S.settings[path] ?? 50}%</span>`;
const SOUNDS = {
  clip: { name: () => t("Clip sound"), hint: () => "", key: "sound", play: {} },
  shot: { name: () => t("Screenshot sound"), hint: () => "", key: "shot_sound", play: { shot: true } },
  rec: { name: () => t("Recording sound"), hint: () => "", key: "rec_sound", play: { rec: true } },
};
const soundOn = (which) => (which === "shot" ? S.settings.shot_sound_name !== "none" : S.settings[SOUNDS[which].key] !== false);
const soundPlay = (which) => setTimeout(() => invoke("preview_sound", SOUNDS[which].play).catch(fail), 350);
function soundRow(which) {
  const s = S.settings, { name, hint, key } = SOUNDS[which], on = soundOn(which), file = s[`${key}_file`];
  const play = `<button class="btn sm" data-act="sound-play" data-which="${which}"${on ? "" : " disabled"}>${t("Play")}</button>`
    + `<label class="switch"><input type="checkbox" data-sound-on="${which}" aria-label="${esc(name())}"${on ? " checked" : ""}><i></i></label>`;
  if (which === "rec") return row(name(), hint(), play);
  const same = which === "shot" && ["same", "none", ""].includes(s.shot_sound_name || "");
  const cur = same ? "same" : s[`${key}_name`];
  const opts = [...(which === "shot" ? [["same", t("Same as clip sound")]] : []), ...S.sounds.map((x) => [x.id, x.name]),
    ...(file || cur === "custom" ? [["custom", file ? file.split(/[\\/]/).pop() : t("No file chosen")]] : []), ["pick", t("Choose a file…")]];
  const quiet = on && same && !s.sound, start = +s[`${key}_start`] || 0, end = +s[`${key}_end`] || 0;
  const part = cur === "custom" && (start || end) ? `<br>${t("Only a part of the file plays. Choose it again to play all of it")}` : "";
  return row(name(), (quiet ? t("Silent while the clip sound is off") : hint()) + part,
    `<select class="field" data-sound="${which}" aria-label="${esc(name())}"${on ? "" : " disabled"}>${opts.map(([v, l]) => `<option value="${esc(v)}"${v === cur ? " selected" : ""}>${esc(l)}</option>`).join("")}</select>`
    + play);
}
async function soundChange(el) {
  const s = S.settings, which = el.dataset.sound || el.dataset.soundOn, key = SOUNDS[which].key;
  if ("soundOn" in el.dataset) {
    if (which !== "shot") s[key] = el.checked;
    else if (el.checked) s.shot_sound_name = S.shotSoundWas || "same";
    else { S.shotSoundWas = s.shot_sound_name; s.shot_sound_name = "none"; }
    saveSettings(true);
    if (el.checked) soundPlay(which);
    return;
  }
  if (el.value === "pick") {
    const file = await invoke("pick_sound_file");
    if (!file) return render();
    Object.assign(s, { [`${key}_name`]: "custom", [`${key}_file`]: file, [`${key}_start`]: 0, [`${key}_end`]: 0 });
  } else s[`${key}_name`] = el.value;
  if (which === "shot") s.shot_sound_volume = s.sound_volume;
  saveSettings(true);
  soundPlay(which);
}

function setHeads(searching) {
  const at = {};
  for (const sec of $$("#view .section[data-cat]")) {
    const h = sec.querySelector(":scope > h2"), cat = sec.dataset.cat;
    if (!h) continue;
    const i = at[cat] = (at[cat] ?? -1) + 1;
    const page = setTitle(cat), name = (h.dataset.name ??= h.textContent.trim());
    h.hidden = !searching && name === page;
    if (searching && !h.firstElementChild?.matches(".set-to")) h.innerHTML = `<button type="button" class="set-to" data-act="set-jump" data-to="${esc(cat)}" data-i="${i}" title="${esc(t("Open this page"))}">${esc(name === page ? page : `${page} › ${name}`)}</button>`;
  }
}

function applySettingsFilter() {
  const q = setQuery();
  setHeads(!!q);
  let shown = 0;
  for (const sec of $$("#view .section")) {
    const whole = q && (sec.querySelector("h2")?.textContent || "").toLowerCase().includes(q);
    let any = false;
    for (const el of sec.children) {
      if (el.tagName === "H2") continue;
      const hit = !q || whole || el.textContent.toLowerCase().includes(q);
      el.hidden = !hit;
      any = any || hit;
    }
    sec.hidden = !any;
    if (any) shown++;
  }
  const credLink = $("#view .cred-foot");
  if (credLink) {
    credLink.hidden = !!q && !credLink.textContent.toLowerCase().includes(q);
    if (q && !credLink.hidden) shown++;
  }
  cpSearchOpen(q);
  const none = $("#set-none");
  if (none) {
    none.hidden = shown > 0;
    none.textContent = t("No setting matches “{text}”", { text: (S.setQ || "").trim() });
  }
  if (typeof audMeterWake === "function") audMeterWake();
}

async function setAct(d) {
  switch (d.act) {
    case "cap-side": goPage("settings", d.side); return $("#view .cap-sides [aria-pressed=true]")?.focus({ preventScroll: true });
    case "set-jump": goPage("settings", d.to); setJump(+d.i); return $("#nav-set .active")?.focus({ preventScroll: true });
    case "sort-games": {
      const loose = S.clips.filter((c) => !c.folder).length;
      if (!loose) return flash(t("No loose clips to sort"));
      if (!(await ask(t("Move {clips} from the clips folder into game folders?", { clips: plural(loose) }), t("Sort by game")))) return;
      try { const n = await invoke("sort_by_game"); flash(t("Moved {clips} into game folders", { clips: plural(n ?? loose) })); } finally { await refreshClips(); }
      return;
    }
    case "css-clear": return prEdit({ css: "" });
    case "css-prompt": await copyText(THEME_PROMPT); return flash(t("Prompt copied. Paste it into an AI and say what look you want."));
    case "rec-use": {
      capSet(d.recPath, "num" in d ? +d.recValue : d.recValue);
      return saveSettings(true);
    }
    case "sound-play": return await invoke("preview_sound", SOUNDS[d.which].play);
    case "tag-kind": {
      const have = new Set(S.settings.card_tags || []);
      if (have.has(d.kind)) have.delete(d.kind); else have.add(d.kind);
      S.settings.card_tags = CARD_TAGS.filter((k) => have.has(k));
      return saveSettings(true);
    }
    case "pick-dir": {
      const dir = await invoke("pick_folder");
      if (dir && await invoke("goes_with_glint", { path: dir })) return flash(t("Pick another folder. This one is for Glint's own files."), true);
      if (dir) { S.settings.clips_dir = dir; saveSettings(true); }
      return;
    }
    case "pick-buffer-dir": {
      const dir = await invoke("pick_folder");
      if (dir) { S.settings.buffer_dir = dir; saveSettings(true); }
      return;
    }
    case "reset-buffer-dir": S.settings.buffer_dir = ""; return saveSettings(true);
  }
}

document.addEventListener("input", (e) => {
  if (e.target.id !== "set-q") return;
  const before = !!setQuery();
  S.setQ = e.target.value;
  const now = !!setQuery();
  if (before === now) return now ? applySettingsFilter() : undefined;
  endCapture();
  if (now) { S.setFrom = { page: S.page, cat: S.setCat }; S.page = "settings"; S.setCat = setWhere("")[1]; }
  else if (S.setFrom) { S.page = S.setFrom.page; S.setCat = S.setFrom.cat; S.setFrom = null; }
  $("#view").scrollTop = 0;
  render();
});
document.addEventListener("keydown", (e) => {
  if (e.target.id !== "set-q" || e.code !== "Escape" || !e.target.value) return;
  e.target.value = "";
  e.target.dispatchEvent(new Event("input", { bubbles: true }));
});

function setChange(el) {
  if ("lang" in el.dataset) {
    const code = el.value;
    return glintLoadLanguage(code).then(() => { S.settings.language = glintSetLanguage(code); return saveSettings(true); });
  }
  if ("sound" in el.dataset || "soundOn" in el.dataset) return soundChange(el).catch(fail);
  if (el.dataset.set) {
    let v = el.type === "checkbox" ? el.checked : "num" in el.dataset ? +el.value : el.value;
    if ("num" in el.dataset && !Number.isFinite(v)) return;
    if (el.type === "number" && "num" in el.dataset) {
      const limit = (at, none) => (at !== "" && Number.isFinite(+at) ? +at : none);
      v = clamp(v, limit(el.min, -Infinity), limit(el.max, Infinity));
      if (Number.isInteger(limit(el.step, 1))) v = Math.round(v);
      if (el.value !== String(v)) {
        el.value = v;
        el.dispatchEvent(new Event("input", { bubbles: true }));
      }
    }
    if (el.dataset.set === "close_to_tray") v = v === "true";
    if (el.dataset.set === "encoder" || el.dataset.set === "blur.gpu_type") {
      confirmHardwareChoice(el.dataset.set, v).then((yes) => {
        if (!yes) return render();
        setPath(S.settings, el.dataset.set, v);
        saveSettings(true);
      });
      return;
    }
    capSet(el.dataset.set, v);
    if (el.dataset.set === "sound_volume") S.settings.shot_sound_volume = v;
    saveSettings(el.tagName === "SELECT" || el.type === "checkbox");
    if (el.dataset.set.endsWith("_path")) setTimeout(refreshState, 500);
    if (el.dataset.set === "bitrate" || el.dataset.set === "clip_format" || el.dataset.set === "buffer" || el.dataset.set === "buffer_ram_secs" || el.dataset.set === "clip_press") render();
    if (el.type === "range") {
      const focused = document.activeElement === el;
      render();
      if (focused) $(`#view [data-set="${CSS.escape(el.dataset.set)}"]`)?.focus({ preventScroll: true });
    }
    if (el.dataset.set === "ui_sounds_volume" && typeof sfxPlay === "function") sfxPlay("click", true);
    if (el.dataset.set === "sound_volume") soundPlay(soundOn("clip") ? "clip" : "shot");
    if (el.dataset.set === "css_corners") window.applyGlintTheme(S.settings.theme, S.settings.custom_css);
  }
}
