"use strict";

const ED_SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];
const ED_SEEK_STEPS = [1, 2, 3, 5, 10, 15, 30];
const ED_LOOP_TIMES = [-1, 0, 2, 3, 4, 5, 10, 20];
const edLoopSaved = () => { try { return localStorage.getItem("glint.loop") === "1"; } catch { return false; } };
const edLoopTimes = () => { try { const n = +localStorage.getItem("glint.loopTimes"); return n > 0 && ED_LOOP_TIMES.includes(n) ? n : 0; } catch { return 0; } };
const edSaveLoop = (on, times) => {
  try { localStorage.setItem("glint.loop", on ? "1" : "0"); localStorage.setItem("glint.loopTimes", String(times)); } catch (e) { console.warn("Glint: could not save the loop setting", e); }
};
const edSeekStep = () => { try { const n = +localStorage.getItem("glint.seekStep"); return ED_SEEK_STEPS.includes(n) ? n : 5; } catch { return 5; } };
const edSetSeekStep = (n) => { try { localStorage.setItem("glint.seekStep", String(n)); } catch {} };
const ED_COLOR_KEYS = ["brightness", "contrast", "saturation", "gamma", "sharpness", "temperature", "glow"];
const ED_ZERO_KEYS = ["sharpness", "temperature", "glow"];
const ED_NO_COLOR = { brightness: 1, contrast: 1, saturation: 1, gamma: 1 };
const edCol = (c, k) => (Number.isFinite(c?.[k]) ? c[k] : ED_ZERO_KEYS.includes(k) ? 0 : 1);
const ED_LOOK_ZERO = { sharpness: 0, temperature: 0, glow: 0 };
const ED_PRESETS = [
  { name: "None", ...ED_NO_COLOR, ...ED_LOOK_ZERO },
  { name: "Vivid", brightness: 1, contrast: 1.08, saturation: 1.35, gamma: 1, ...ED_LOOK_ZERO },
  { name: "Punchy", brightness: 1, contrast: 1.25, saturation: 1.15, gamma: 0.95, ...ED_LOOK_ZERO },
  { name: "Soft", brightness: 1.02, contrast: 0.88, saturation: 0.9, gamma: 1.08, ...ED_LOOK_ZERO },
  { name: "Bright", brightness: 1.1, contrast: 1, saturation: 1.05, gamma: 1.15, ...ED_LOOK_ZERO },
  { name: "Moody", brightness: 0.94, contrast: 1.15, saturation: 0.8, gamma: 0.9, ...ED_LOOK_ZERO },
  { name: "Black and white", brightness: 1, contrast: 1.12, saturation: 0, gamma: 1, ...ED_LOOK_ZERO },
  { name: "Dark fantasy", brightness: 0.92, contrast: 1.2, saturation: 0.85, gamma: 0.88, sharpness: 0, temperature: -0.35, glow: 0.45 },
  { name: "Dreamy", brightness: 1.03, contrast: 0.94, saturation: 1.05, gamma: 1.06, sharpness: 0, temperature: 0.1, glow: 0.6 },
  { name: "Neon night", brightness: 0.97, contrast: 1.2, saturation: 1.4, gamma: 0.92, sharpness: 0, temperature: -0.15, glow: 0.35 },
  { name: "Cold", brightness: 1, contrast: 1.1, saturation: 0.9, gamma: 1, sharpness: 0, temperature: -0.4, glow: 0 },
  { name: "Golden hour", brightness: 1.03, contrast: 1.05, saturation: 1.12, gamma: 1.03, sharpness: 0, temperature: 0.4, glow: 0.15 },
  { name: "Faded film", brightness: 1.02, contrast: 0.86, saturation: 0.8, gamma: 1.1, sharpness: 0, temperature: 0.15, glow: 0 },
];
const ED_SLIDERS = [
  ["brightness", "Brightness", 0.5, 1.5, "pct"],
  ["contrast", "Contrast", 0.5, 1.5, "pct"],
  ["saturation", "Saturation", 0, 2, "pct"],
  ["gamma", "Gamma", 0.5, 2, "num"],
  ["sharpness", "Sharpness", 0, 1, "pct"],
  ["temperature", "Temperature", -1, 1, "temp"],
  ["glow", "Glow", 0, 1, "pct"],
];
/* Linux: the preview's sound elements play on their own, not through Web Audio, until a row is louder than
 * 100 % (only Web Audio can do that). In WebKitGTK an element that goes through Web Audio is heard late: measured against
 * the video's own sound, 0.12 s behind the picture (0.08 to 0.15, it wanders), where a plain element stays within 0.04 s.
 * A second of its sound also waits inside Web Audio, which is what played on after a pause. Windows (WebView2) has
 * neither and keeps every row on Web Audio, with the limiter. */
const edLazyRoute = () => typeof IS_LINUX !== "undefined" && IS_LINUX;
const ED_LAND_MISS = 0.04;
let edStartLead = 0.03;
let edLeadTrim = 0;
const ED_STALL_RIDE_MS = 300;
const ED_STEER_MAX = 0.3;
const ED_PRESEAT_S = 1.5;
const ED_DRIFT = 0.08;
const ED_GAIN_STEP = 0.1;
const ED_ZOOM_STEP = 1.5;
const ED_THUMBS = 30;
/** In steps: each number is made by ffmpeg once, and every clip that is added changes the project's length. */
const edThumbCount = (secs, total) => { const want = Math.max((ED_THUMBS * secs) / Math.max(1e-6, total), secs / 20); return [4, 8, 15].find((n) => want <= n) || ED_THUMBS; };
const ED_LOAD_TIMEOUT = 15000;
const ED_HEAL_MAX = 10;
const ED_HEAL_WINDOW_MS = 20000;
const ED_SEEK_WAIT_MS = 1200;
const ED_PACE_SLOW_MS = 100;
const ED_PACE_MIN = 12;
const ED_PACE_RECHECK_MS = 20000;
const ED_CHEV = '<svg class="e-chev" viewBox="0 0 24 24"><path d="m7 10 5 5 5-5"/></svg>';
const ED_ICON_UNFULL = '<svg viewBox="0 0 24 24"><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/></svg>';
const ED_TL_CMDS = new Set(["split", "freeze", "remove", "mute", "louder", "quieter", "solo", "blank", "selectAll", "clearSel", "mark", "markAdd", "markNext", "markPrev", "trimStart", "trimEnd", "lift", "blade", "ungroup", "group"]);
function edTrimRefused(m, cmd, sec) {
  const b = emTrimBounds(m);
  return cmd === "trimStart" ? sec > b.end - EM_MIN_SEG + 1e-6 : sec < b.start + EM_MIN_SEG - 1e-6;
}
const ED_MARKS_KEY = "glint.marks";
const ED_MARKS_MAX = 300;

function edMarksAll() {
  try {
    const x = JSON.parse(localStorage.getItem(ED_MARKS_KEY) || "[]");
    return Array.isArray(x) ? x.filter((e) => Array.isArray(e) && typeof e[0] === "string" && Array.isArray(e[1])) : [];
  } catch (e) {
    console.warn("Glint: could not read the saved bookmarks", e);
    return [];
  }
}
function edMarksLoad(id) {
  const e = edMarksAll().find((x) => x[0] === id);
  if (!e) return [];
  const names = Array.isArray(e[2]) ? e[2] : [];
  return e[1].map((t, i) => ({ t, name: typeof names[i] === "string" ? names[i] : "" }));
}
function edMarksSave(id, list) {
  const all = edMarksAll().filter((e) => e[0] !== id);
  const keep = (Array.isArray(list) ? list : []).map((x) => (typeof x === "number" ? { t: x, name: "" } : x)).filter((x) => x && Number.isFinite(x.t));
  if (keep.length) {
    const e = [id, keep.map((x) => Math.round(x.t * 1000) / 1000)];
    if (keep.some((x) => x.name)) e.push(keep.map((x) => x.name || ""));
    all.push(e);
  }
  while (all.length > ED_MARKS_MAX) all.shift();
  try {
    if (all.length) localStorage.setItem(ED_MARKS_KEY, JSON.stringify(all));
    else localStorage.removeItem(ED_MARKS_KEY);
  } catch (e) { console.warn("Glint: could not save the bookmarks", e); }
}

const edFmtVal = (key, x) => {
  const how = ED_SLIDERS.find((s) => s[0] === key)[4];
  if (how === "pct") return `${Math.round(x * 100)}%`;
  if (how === "temp") { const n = Math.round(x * 100); return n > 0 ? `+${n}` : String(n); }
  return x.toFixed(2);
};
const edSameColor = (a, b) => ED_COLOR_KEYS.every((k) => Math.abs(edCol(a, k) - edCol(b, k)) < 0.005);
const edBaseName = (path) => String(path).split(/[\\/]/).pop() || String(path);
// Without the pieces' names: a clip renamed while it exports was not edited.
const edState = (m) => JSON.stringify([m.cuts, m.removed, m.audio, m.speed, m.colors, m.blank, ...(m.parts ? [m.parts.map((p) => ({ ...p, title: "" }))] : []), ...(emHasLayers(m) ? [m.overlays, m.fadeIn, m.fadeOut] : []), ...(m.canvas ? [m.canvas] : []), ...(m.rotation ? [m.rotation] : [])]);

function edColorTarget(m, sels, sel, now) {
  const n = m.colors.length;
  const list = Array.isArray(sels) && sels.length ? sels : sel ? [sel] : [];
  const segs = [...new Set(list.map((s) => s?.seg).filter((i) => Number.isInteger(i) && i >= 0 && i < n))].sort((a, b) => a - b);
  if (!segs.length) return { segs: null, shown: Math.max(0, Math.min(n - 1, emSegmentAt(m, now || 0))) };
  return { segs, shown: segs.includes(sel?.seg) ? sel.seg : segs[0] };
}
const edTextTarget = (node) => !!node?.matches?.('textarea, select, [contenteditable=""], [contenteditable="true"], input:not([type="range"]):not([type="checkbox"]):not([type="radio"]):not([type="button"])');

function edFilterCss(col, picH) {
  const f = [];
  if (col.brightness !== 1) f.push(`brightness(${col.brightness})`);
  if (col.contrast !== 1) f.push(`contrast(${col.contrast})`);
  if (col.saturation !== 1) f.push(`saturate(${col.saturation})`);
  if (col.gamma !== 1) f.push("url(#e-gamma)");
  const temp = edCol(col, "temperature");
  if (Math.abs(temp) > 0.004) f.push(`url(#${edTempFilter(temp)})`);
  const sharp = edCol(col, "sharpness");
  if (sharp > 0.004) f.push(`url(#${edSharpFilter(sharp)})`);
  const glow = edCol(col, "glow");
  if (glow > 0.004) f.push(`url(#${edGlowFilter(glow, picH)})`);
  return f.join(" ") || "none";
}

const ED_TEMP = { r: 0.2, g: 0.02, b: -0.2 };
const ED_GLOW_KNEE = 0.55, ED_GLOW_SIGMA = 0.016, ED_GLOW_OPACITY = 0.9;
function edDefs() {
  let defs = document.getElementById("e-sharp-defs");
  if (!defs) {
    defs = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    defs.id = "e-sharp-defs";
    defs.setAttribute("aria-hidden", "true");
    defs.setAttribute("style", "position:absolute;width:0;height:0;overflow:hidden");
    document.body.appendChild(defs);
  }
  return defs;
}
function edTempFilter(T) {
  const q = Math.round(Math.min(1, Math.max(-1, +T || 0)) * 100), id = `e-temp-${q < 0 ? "m" + -q : q}`;
  if (typeof document === "undefined" || document.getElementById(id)) return id;
  const x = q / 100, r = (1 + ED_TEMP.r * x).toFixed(4), g = (1 + ED_TEMP.g * x).toFixed(4), b = (1 + ED_TEMP.b * x).toFixed(4);
  edDefs().insertAdjacentHTML("beforeend", `<filter id="${id}" color-interpolation-filters="sRGB" x="0" y="0" width="100%" height="100%"><feColorMatrix type="matrix" values="${r} 0 0 0 0  0 ${g} 0 0 0  0 0 ${b} 0 0  0 0 0 1 0"/></filter>`);
  return id;
}
function edGlowFilter(g, picH) {
  const q = Math.round(Math.min(1, Math.max(0, +g || 0)) * 20), sd = Math.max(0.5, Math.round(ED_GLOW_SIGMA * (+picH > 0 ? +picH : 720) * 2) / 2);
  const id = `e-glow-${q}-${String(sd).replace(".", "_")}`;
  if (typeof document === "undefined" || document.getElementById(id)) return id;
  const slope = (1 / (1 - ED_GLOW_KNEE)).toFixed(5), icpt = (-ED_GLOW_KNEE / (1 - ED_GLOW_KNEE)).toFixed(5), op = (ED_GLOW_OPACITY * q / 20).toFixed(4);
  const hi = ["R", "G", "B"].map((c) => `<feFunc${c} type="linear" slope="${slope}" intercept="${icpt}"/>`).join("");
  const lay = ["R", "G", "B"].map((c) => `<feFunc${c} type="linear" slope="${op}"/>`).join("");
  edDefs().insertAdjacentHTML("beforeend", `<filter id="${id}" color-interpolation-filters="sRGB" x="0" y="0" width="100%" height="100%"><feComponentTransfer in="SourceGraphic" result="hi">${hi}</feComponentTransfer><feGaussianBlur in="hi" stdDeviation="${sd}" edgeMode="duplicate" result="bl"/><feComponentTransfer in="bl" result="lay">${lay}</feComponentTransfer><feBlend in="SourceGraphic" in2="lay" mode="screen"/></filter>`);
  return id;
}

function edGammaFilter(g) {
  const q = Math.round(Math.min(5, Math.max(0.2, +g || 1)) * 100), id = `e-gamma-${q}`;
  if (typeof document === "undefined" || document.getElementById(id)) return id;
  const bend = ["R", "G", "B"].map((c) => `<feFunc${c} type="gamma" amplitude="1" exponent="${(100 / q).toFixed(4)}" offset="0"/>`).join("");
  edDefs().insertAdjacentHTML("beforeend", `<filter id="${id}" color-interpolation-filters="sRGB" x="0" y="0" width="100%" height="100%"><feComponentTransfer>${bend}</feComponentTransfer></filter>`);
  return id;
}

const ED_SHARP_STEPS = 20;
function edSharpParams(s) {
  const q = Math.round(Math.min(1, Math.max(0, +s || 0)) * ED_SHARP_STEPS) / ED_SHARP_STEPS, a = 1.5 * q;
  return { q, std: 1, k2: Math.round((1 + a) * 1000) / 1000, k3: Math.round(-a * 1000) / 1000 };
}
function edSharpFilter(s) {
  const { q, std, k2, k3 } = edSharpParams(s), id = `e-sharp-${Math.round(q * ED_SHARP_STEPS)}`;
  if (typeof document === "undefined" || document.getElementById(id)) return id;
  edDefs().insertAdjacentHTML("beforeend", `<filter id="${id}" color-interpolation-filters="sRGB" x="0" y="0" width="100%" height="100%"><feGaussianBlur in="SourceGraphic" stdDeviation="${std}" edgeMode="duplicate" result="b"/><feComposite in="SourceGraphic" in2="b" operator="arithmetic" k1="0" k2="${k2}" k3="${k3}" k4="0"/></filter>`);
  return id;
}

// Measured (OfflineAudioContext, 440 Hz sine, Chromium): the compressor adds its own make-up gain (x1.178 at these
// settings), undone by a gain after it, so quiet sound is exactly as loud as without it (200 % of 0.1 -> 0.2000).
// A full-scale sine comes out at 0.778 at 100 %, 0.831 at 200 %, 0.877 at 400 %: always under -1 dBFS (0.891).
// -2.5 dB rather than -1.5: at -1.5 the attack lets 200 % through at 0.923.
const ED_LIMITER = { threshold: -2.5, knee: 0, ratio: 20, attack: 0.003, release: 0.05 };
const ED_LIMITER_MAKEUP = 1.178;
const ED_CEIL_KNEE = 0.8, ED_CEIL_ROOM = 0.091;
let edCeil = null;
function edCeilingCurve() {
  if (edCeil) return edCeil;
  const n = 8193, out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1, a = Math.abs(x);
    out[i] = a <= ED_CEIL_KNEE ? x : Math.sign(x) * (ED_CEIL_KNEE + ED_CEIL_ROOM * Math.tanh((a - ED_CEIL_KNEE) / ED_CEIL_ROOM));
  }
  edCeil = out;
  return out;
}
function edLimiter(ctx) {
  if (ctx.__glintLimiter) return ctx.__glintLimiter;
  const c = ctx.createDynamicsCompressor();
  for (const [k, x] of Object.entries(ED_LIMITER)) c[k].value = x;
  const back = ctx.createGain();
  back.gain.value = 1 / ED_LIMITER_MAKEUP;
  const ceil = ctx.createWaveShaper();
  ceil.curve = edCeilingCurve();
  ceil.oversample = "4x";
  c.connect(back).connect(ceil).connect(ctx.destination);
  ctx.__glintLimiter = c;
  return c;
}

function edUserPresets() {
  const list = S.settings?.color_presets;
  return Array.isArray(list) ? list.filter((p) => p && typeof p.name === "string" && ED_COLOR_KEYS.every((k) => Number.isFinite(p[k]) || (ED_ZERO_KEYS.includes(k) && p[k] == null))) : [];
}

function edFallbackTracks(c) {
  const n = c.audio_tracks || 0;
  if (n === 3) return [{ index: 0, title: "Mix", path: "" }, { index: 1, title: "Desktop", path: "" }, { index: 2, title: "Microphone", path: "" }];
  if (n === 4) return [{ index: 0, title: "Mix", path: "" }, { index: 1, title: "Desktop", path: "" }, { index: 2, title: "Microphone", path: "" }, { index: 3, title: "Game", path: "" }];
  return Array.from({ length: n }, (_, i) => ({ index: i, title: n === 1 ? t("Audio") : t("Track {n}", { n: i + 1 }), path: "" }));
}

function edLand(m, at, back, frame) {
  const kept = emKept(m);
  if (!kept.length) return at;
  if (back) {
    for (let i = kept.length - 1; i >= 0; i--) if (at >= kept[i].start - 1e-6) return Math.min(at, Math.max(kept[i].start, kept[i].end - frame));
    return kept[0].start;
  }
  const p = emPlayable(m, at);
  const last = kept[kept.length - 1];
  return p ?? Math.max(last.start, last.end - frame);
}

const ED_COPY_KEY = "glint.editor.copy";
let edCopyMem = null;
function edCopySet(copy) {
  edCopyMem = copy;
  try { localStorage.setItem(ED_COPY_KEY, JSON.stringify(copy)); } catch (e) { console.warn("Glint: the copy is kept until Glint closes only", e); try { localStorage.removeItem(ED_COPY_KEY); } catch {} }
}
function edCopyGet() {
  if (!edCopyMem) { try { const x = JSON.parse(localStorage.getItem(ED_COPY_KEY) || "null"); if (emClipOk(x)) edCopyMem = x; } catch {} }
  return emClipOk(edCopyMem) ? edCopyMem : null;
}
function edCopyWhat(n) {
  const parts = [];
  if (n.pieces) parts.push(n.pieces === 1 ? t("1 piece") : t("{n} pieces", { n: n.pieces }));
  if (n.files) parts.push(n.files === 1 ? t("1 audio clip") : t("{n} audio clips", { n: n.files }));
  if (n.overlays) parts.push(n.overlays === 1 ? t("1 item on the picture") : t("{n} items on the picture", { n: n.overlays }));
  if (n.marks) parts.push(n.marks === 1 ? t("1 marker") : t("{n} markers", { n: n.marks }));
  return parts.length > 1 ? t("{list} and {last}", { list: parts.slice(0, -1).join(", "), last: parts[parts.length - 1] }) : parts[0] || "";
}

const ED_KEY_NAMES = {
  Space: "Space", Delete: "Del", Backspace: "Backspace", ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right", BracketLeft: "[", BracketRight: "]", Comma: ",", Period: ".", Equal: "+", NumpadAdd: "+", Minus: "-", NumpadSubtract: "-", Escape: "Esc", Home: "Home", End: "End",
  Enter: "Enter", NumpadEnter: "Enter", Tab: "Tab", PageUp: "PgUp", PageDown: "PgDn", Insert: "Ins", Slash: "/", Backslash: "\\", Semicolon: ";", Quote: "'", Backquote: "`", NumpadMultiply: "*", NumpadDivide: "/", NumpadDecimal: ".",
};
const edKeyName = (code) => ED_KEY_NAMES[code] || code.replace(/^Key/, "").replace(/^Digit/, "").replace(/^Numpad(?=\d)/, "Num ");
const edCombo = (codes, { ctrl = false, shift = false } = {}) => ({ codes: codes.split(" "), ctrl, shift });
const ED_KEYS = [
  { group: "Playback", what: "Play or pause", cmd: "play", once: true, keys: [edCombo("Space")] },
  { group: "Playback", what: "Seek back", cmd: "back5", keys: [edCombo("ArrowLeft")] },
  { group: "Playback", what: "Seek forward", cmd: "fwd5", keys: [edCombo("ArrowRight")] },
  { group: "Playback", what: "Back 1 second", cmd: "back1", keys: [edCombo("ArrowLeft", { shift: true })] },
  { group: "Playback", what: "Forward 1 second", cmd: "fwd1", keys: [edCombo("ArrowRight", { shift: true })] },
  { group: "Playback", what: "Back one frame", cmd: "framePrev", keys: [edCombo("Comma")] },
  { group: "Playback", what: "Forward one frame", cmd: "frameNext", keys: [edCombo("Period")] },
  { group: "Playback", what: "Jump to the previous cut point", cmd: "cutPrev", keys: [edCombo("BracketLeft")] },
  { group: "Playback", what: "Jump to the next cut point", cmd: "cutNext", keys: [edCombo("BracketRight")] },
  { group: "Playback", what: "Go to the start", cmd: "home", keys: [edCombo("Home")] },
  { group: "Playback", what: "Go to the end", cmd: "end", keys: [edCombo("End")] },
  { group: "Playback", what: "Loop on or off", cmd: "loop", once: true, keys: [edCombo("KeyL", { shift: true })] },
  { group: "Playback", what: "Play backwards (again: faster)", cmd: "shuttleBack", once: true, keys: [edCombo("KeyJ")] },
  { group: "Playback", what: "Stop", cmd: "shuttleStop", once: true, keys: [edCombo("KeyK")] },
  { group: "Playback", what: "Play forwards (again: faster)", cmd: "shuttleFwd", once: true, keys: [edCombo("KeyL")] },
  { group: "Playback", what: "Fullscreen editor on or off", cmd: "fullscreen", once: true, keys: [edCombo("KeyF")] },
  { group: "Editing", what: "Split at the playhead", cmd: "split", once: true, keys: [edCombo("KeyS")] },
  { group: "Editing", what: "Freeze the frame at the playhead (hold it 2 seconds)", cmd: "freeze", once: true, keys: [edCombo("KeyH")] },
  { group: "Editing", what: "Cut out the selected segment, or restore it", cmd: "remove", once: true, keys: [edCombo("Delete"), edCombo("Backspace")] },
  { group: "Editing", what: "Cut out the selected segment and leave a gap", cmd: "lift", once: true, keys: [edCombo("Delete", { shift: true })] },
  { group: "Editing", what: "Blade: click the video or an overlay to split it there", cmd: "blade", once: true, keys: [edCombo("KeyC")] },
  { group: "Editing", what: "Ungroup: the selected pieces' sound becomes clips of its own", cmd: "ungroup", once: true, keys: [edCombo("KeyU")] },
  { group: "Editing", what: "Group the selected pieces and clips", cmd: "group", once: true, keys: [edCombo("KeyG")] },
  { group: "Editing", what: "Mute or unmute the selected audio segment", cmd: "mute", once: true, keys: [edCombo("KeyM", { shift: true })] },
  { group: "Editing", what: "Raise the selected audio segment by 10%", cmd: "louder", keys: [edCombo("ArrowUp")] },
  { group: "Editing", what: "Lower the selected audio segment by 10%", cmd: "quieter", keys: [edCombo("ArrowDown")] },
  { group: "Editing", what: "Solo the selected audio segment", cmd: "solo", once: true, keys: [edCombo("KeyD")] },
  { group: "Editing", what: "Hide or show the video in the selected segment", cmd: "blank", once: true, keys: [edCombo("KeyB")] },
  { group: "Editing", what: "Cut out everything before the playhead", cmd: "trimStart", once: true, keys: [edCombo("KeyI")] },
  { group: "Editing", what: "Cut out everything from the playhead on", cmd: "trimEnd", once: true, keys: [edCombo("KeyO")] },
  { group: "Editing", what: "Copy what is selected on the timeline", cmd: "copy", once: true, keys: [edCombo("KeyC", { ctrl: true })] },
  { group: "Editing", what: "Copy everything on the timeline", cmd: "copyAll", once: true, keys: [edCombo("KeyC", { ctrl: true, shift: true })] },
  { group: "Editing", what: "Paste at the playhead", cmd: "paste", once: true, keys: [edCombo("KeyV", { ctrl: true })] },
  { group: "Editing", what: "Duplicate the selected overlay", cmd: "duplicate", once: true, keys: [edCombo("KeyD", { ctrl: true })] },
  { group: "Editing", what: "Undo", cmd: "undo", keys: [edCombo("KeyZ", { ctrl: true })] },
  { group: "Editing", what: "Redo", cmd: "redo", keys: [edCombo("KeyY", { ctrl: true }), edCombo("KeyZ", { ctrl: true, shift: true })] },
  { group: "Editing", what: "Export", cmd: "export", once: true, keys: [edCombo("KeyE", { ctrl: true })] },
  { group: "Timeline", what: "Zoom in", cmd: "zoomIn", keys: [edCombo("Equal NumpadAdd", { shift: null })] },
  { group: "Timeline", what: "Zoom out", cmd: "zoomOut", keys: [edCombo("Minus NumpadSubtract", { shift: null })] },
  { group: "Timeline", what: "Fit the whole clip", cmd: "fit", once: true, keys: [edCombo("KeyF", { shift: true })] },
  { group: "Timeline", what: "Insert a marker at the playhead", cmd: "markAdd", keys: [edCombo("KeyM")] },
  { group: "Timeline", what: "Add or remove a marker at the playhead", cmd: "mark", once: true, keys: [edCombo("KeyN")] },
  { group: "Timeline", what: "Go to the next marker", cmd: "markNext", keys: [edCombo("ArrowRight", { ctrl: true }), edCombo("KeyN", { shift: true }), edCombo("BracketRight", { shift: true })] },
  { group: "Timeline", what: "Go to the previous marker", cmd: "markPrev", keys: [edCombo("ArrowLeft", { ctrl: true }), edCombo("KeyP", { shift: true }), edCombo("BracketLeft", { shift: true })] },
  { group: "Timeline", what: "Select every segment", cmd: "selectAll", once: true, keys: [edCombo("KeyA", { ctrl: true })] },
  { group: "Timeline", what: "Clear the selection", cmd: "clearSel", once: true, keys: [] },
  { group: "Other", what: "Close a pop-up, clear the selection, or leave the editor", cmd: "escape", keys: [edCombo("Escape")] },
];

const edUserKeys = () => {
  const u = typeof S !== "undefined" ? S.settings?.editor_keys : null;
  return u && typeof u === "object" && !Array.isArray(u) ? u : {};
};
const ED_MOD_CODE = /^(Control|Shift|Alt|Meta|OS)/;
const edComboStr = (code, ctrl, shift) => [ctrl && "Ctrl", shift && "Shift", code].filter(Boolean).join("+");
function edParseCombo(str) {
  if (typeof str !== "string" || !str) return null;
  const parts = str.split("+"), code = parts.pop();
  if (!/^[A-Za-z][A-Za-z0-9]*$/.test(code || "") || ED_MOD_CODE.test(code)) return null;
  let ctrl = false, shift = false;
  for (const p of parts) {
    if (p === "Ctrl" && !ctrl) ctrl = true;
    else if (p === "Shift" && !shift) shift = true;
    else return null;
  }
  return { codes: [code], ctrl, shift };
}
const edComboStrs = (list) => list.flatMap((k) => k.codes.flatMap((code) => (k.shift === null ? [false, true] : [k.shift]).map((sh) => edComboStr(code, k.ctrl, sh))));
function edKeysOf(entry, user = edUserKeys()) {
  const own = user[entry.cmd];
  return Array.isArray(own) ? own.map(edParseCombo).filter(Boolean) : entry.keys;
}
const edComboHits = (k, code, ctrl, shift) => k.codes.includes(code) && k.ctrl === ctrl && (k.shift === null || k.shift === shift);
const edSameList = (a, b) => a.length === b.length && a.every((s) => b.includes(s));

function edStrip(user, keep, strs) {
  const out = { ...user }, lost = [];
  for (const entry of ED_KEYS) {
    if (entry.cmd === keep) continue;
    const list = edComboStrs(edKeysOf(entry, out));
    const left = list.filter((s) => !strs.includes(s));
    if (left.length === list.length) continue;
    out[entry.cmd] = left;
    lost.push({ cmd: entry.cmd, strs: list.filter((s) => strs.includes(s)) });
  }
  return { user: out, lost };
}
function edTidy(user) {
  const out = { ...user };
  for (const [cmd, list] of Object.entries(out)) {
    const entry = ED_KEYS.find((x) => x.cmd === cmd);
    if (entry && Array.isArray(list) && edSameList(edComboStrs(list.map(edParseCombo).filter(Boolean)), edComboStrs(entry.keys))) delete out[cmd];
  }
  return out;
}
function edBind(user, cmd, str) {
  const k = edParseCombo(str);
  if (!k || !ED_KEYS.some((x) => x.cmd === cmd)) return null;
  const norm = edComboStr(k.codes[0], k.ctrl, k.shift);
  const r = edStrip(user, cmd, [norm]);
  r.user[cmd] = [norm];
  r.user = edTidy(r.user);
  return r;
}
function edResetKey(user, cmd) {
  const entry = ED_KEYS.find((x) => x.cmd === cmd);
  if (!entry) return null;
  const out = { ...user };
  delete out[cmd];
  const r = edStrip(out, cmd, edComboStrs(entry.keys));
  r.user = edTidy(r.user);
  return r;
}

function edKeyFind(e, user = edUserKeys()) {
  if (e.altKey || e.metaKey) return null;
  for (const entry of ED_KEYS) {
    const combo = edKeysOf(entry, user).find((k) => edComboHits(k, e.code, e.ctrlKey, e.shiftKey));
    if (combo) return { entry, combo };
  }
  return null;
}
const edComboParts = (k) => [k.ctrl && "Ctrl", k.shift === true && "Shift", edKeyName(k.codes[0])].filter(Boolean);
function edComboHtml(k) {
  return edComboParts(k).map((p) => `<kbd>${esc(t(p))}</kbd>`).join('<span class="e-kplus">+</span>');
}
const edComboText = (k) => edComboParts(k).map((p) => t(p)).join("+");
const edKeyText = (cmd) => { const entry = ED_KEYS.find((x) => x.cmd === cmd); const k = entry && edKeysOf(entry)[0]; return k ? edComboText(k) : ""; };
const edTip = (label, cmd) => { const k = edKeyText(cmd); return k ? `${label} (${k})` : label; };

let edPopClose = null;
let edCap = null;
let edFsLeft = -1e9;
document.addEventListener("fullscreenchange", () => {
  if (!document.fullscreenElement) edFsLeft = performance.now();
  document.getElementById("modal")?.classList.toggle("fs", document.fullscreenElement?.id === "modal");
});
let edLookHook = null;
let edLookKeyAt = -1e9;
const edLookOpen = () => typeof DD !== "undefined" && DD.list && edLookHook && DD.sel === edLookHook.sel();
window.addEventListener("keydown", (e) => {
  edLookKeyAt = performance.now();
  const s = edLookHook?.sel();
  if (!s || e.target !== s || s.disabled || (typeof DD !== "undefined" && DD.list)) return;
  if ((e.code !== "ArrowDown" && e.code !== "ArrowUp") || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  try { edLookHook.key(e); } catch (err) { console.error("Glint: look step failed", err); }
}, true);
window.addEventListener("click", (e) => {
  const x = e.target.closest?.(".e-look-x");
  if (!x || !edLookOpen() || !DD.list.contains(x)) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  const name = x.dataset.name;
  ddClose(true);
  edLookHook.del(name);
}, true);
function edLookDecorate(list) {
  for (const r of DD.rows) {
    const o = r.__ddOpt;
    if (!o.value) { r.style.display = "none"; continue; }
    if (o.dataset.name && !r.querySelector(".e-look-x")) {
      const name = o.dataset.name;
      r.insertAdjacentHTML("beforeend", `<button type="button" tabindex="-1" class="e-x e-look-x" data-name="${esc(name)}" aria-label="${esc(t("Delete preset {name}", { name }))}" title="${esc(t("Delete preset"))}">${ICON.x}</button>`);
    }
  }
  if (!list.classList.contains("e-looks-list")) list.classList.add("e-looks-list");
}
let edLookWatch = null;
if (typeof MutationObserver !== "undefined" && typeof document !== "undefined" && document.body) {
  new MutationObserver(() => {
    const list = edLookOpen() ? DD.list : null;
    if (list === edLookWatch?.list) return;
    if (edLookWatch) { edLookWatch.mo.disconnect(); edLookWatch = null; try { edLookHook?.closed(); } catch (err) { console.error(err); } }
    if (!list) return;
    edLookDecorate(list);
    let act = DD.rows[DD.act] || null;
    const mo = new MutationObserver(() => {
      if (DD.list !== list) return;
      edLookDecorate(list);
      const now = DD.rows[DD.act] || null;
      if (now === act) return;
      act = now;
      if (now && performance.now() - edLookKeyAt < 150) { try { edLookHook?.act(now.__ddOpt.value); } catch (err) { console.error("Glint: look preview failed", err); } }
    });
    mo.observe(list, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
    edLookWatch = { list, mo };
  }).observe(document.body, { childList: true });
}
let edKeepFull = false;

window.addEventListener("keydown", (e) => {
  if (edCap) { e.preventDefault(); e.stopImmediatePropagation(); edCap.key(e); return; }
  if (typeof askKey !== "undefined" && askKey) return;
  if (document.querySelector(".tl-menu, .bug-dlg, .wn-dlg")) return;
  if (edPopClose && e.code === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); edPopClose(); return; }
  if (e.code === "Escape" && typeof projPvEscape === "function" && projPvEscape()) { e.preventDefault(); e.stopImmediatePropagation(); return; }
  if (typeof S === "undefined" || !S.open || !S.player) return;
  if (e.code === "Escape" && !e.ctrlKey && !e.altKey && !e.metaKey) {
    const menu = document.getElementById("menu");
    if (menu && !menu.hidden && menu.innerHTML.trim()) { e.preventDefault(); e.stopImmediatePropagation(); if (typeof closeMenu === "function") closeMenu(); else menu.hidden = true; return; }
    if (edEscField(e.target)) { e.preventDefault(); e.stopImmediatePropagation(); return; }
  }
  // Escape while fullscreen only leaves fullscreen. The webview may leave it by
  // itself before the key arrives, so an Escape just after leaving is dropped too
  // (app.js would otherwise take it as "close the viewer").
  if (e.code === "Escape" && (document.fullscreenElement || performance.now() - edFsLeft < 400)) {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (document.fullscreenElement) document.exitFullscreen().catch((err) => console.warn("Glint: exitFullscreen failed", err));
    return;
  }
  S.player.resumeAudio?.();
  if (!S.player.editing || edTextTarget(e.target)) return;
  if (e.altKey && !e.ctrlKey && !e.metaKey && (e.code === "ArrowLeft" || e.code === "ArrowRight")) {
    e.preventDefault();
    e.stopImmediatePropagation();
    const fr = 1 / (S.player.clipMeta?.fps || 60), n = e.shiftKey ? 10 : 1;
    try { S.player.tl?.nudgeSel?.((e.code === "ArrowLeft" ? -1 : 1) * n * fr); } catch (err) { console.error("Glint: nudge failed", err); }
    return;
  }
  const hit = edKeyFind(e);
  if (!hit && e.code === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); return; }
  if (!hit || !(hit.combo.ctrl || hit.entry.cmd === "escape")) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  if (e.repeat && hit.entry.once) return;
  S.player.command(hit.entry.cmd);
}, true);

const edFieldWas = new WeakMap();
document.addEventListener("focusin", (e) => { if (e.target?.matches?.("#modal input, #modal textarea")) edFieldWas.set(e.target, e.target.value); });
function edEscField(el) {
  if (!el?.matches?.("#modal input, #modal textarea, #modal select") || el.matches("[type=search], .pj-q, .title-edit")) return false;
  if (el.matches("textarea, input:not([type=range]):not([type=checkbox]):not([type=radio]):not([type=button])") && edFieldWas.has(el) && el.value !== edFieldWas.get(el)) {
    el.value = edFieldWas.get(el);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }
  el.blur();
  return true;
}

function edOpenPop({ anchor, host, value, above = false, onPick, items = ED_SPEEDS, label = (s) => `${s}x` }) {
  edPopClose?.();
  const pop = document.createElement("div");
  pop.className = "e-pop";
  pop.setAttribute("role", "menu");
  pop.innerHTML = items.map((s) => `<button type="button" role="menuitemradio" aria-checked="${s === value}" tabindex="-1" data-e-pick="${s}" class="${s === value ? "on" : ""}">${esc(label(s))}</button>`).join("");
  host.appendChild(pop);
  const hr = host.getBoundingClientRect(), ar = anchor.getBoundingClientRect();
  pop.style.maxHeight = `${Math.max(120, hr.height - 8)}px`;
  const w = pop.offsetWidth, h = pop.offsetHeight;
  const up = above || ar.bottom + h + 8 > window.innerHeight;
  pop.style.left = `${clamp(ar.left + ar.width / 2 - w / 2 - hr.left, 4, Math.max(4, hr.width - w - 4))}px`;
  pop.style.top = `${Math.max(4, up ? ar.top - hr.top - h - 6 : ar.bottom - hr.top + 6)}px`;
  anchor.classList.add("open");
  anchor.setAttribute("aria-expanded", "true");

  const away = (e) => { if (!pop.contains(e.target) && !anchor.contains(e.target)) close(); };
  const scrolled = (e) => { if (!pop.contains(e.target)) close(); };
  function close() {
    if (edPopClose !== close) return;
    edPopClose = null;
    pop.remove();
    anchor.classList.remove("open");
    anchor.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", away, true);
    document.removeEventListener("scroll", scrolled, true);
    window.removeEventListener("resize", close);
  }
  pop.addEventListener("mousedown", (e) => e.preventDefault());
  pop.addEventListener("click", (e) => {
    const b = e.target.closest("[data-e-pick]");
    if (!b) return;
    close();
    onPick(+b.dataset.ePick);
  });
  document.addEventListener("pointerdown", away, true);
  document.addEventListener("scroll", scrolled, true);
  window.addEventListener("resize", close);
  edPopClose = close;
}

function edSaveKeys(user) {
  if (typeof S === "undefined" || !S.settings) return;
  S.settings.editor_keys = user;
  saveSettings();
  S.player?.ed?.keysChanged?.();
}
function edLostText(lost) {
  return lost.filter((x) => x.strs.length).map((x) => {
    const entry = ED_KEYS.find((k) => k.cmd === x.cmd);
    const key = x.strs.map((s) => edComboText(edParseCombo(s))).join(", ");
    return t('{key} was taken from "{other}".', { key, other: entry ? t(entry.what) : x.cmd });
  }).join(" ");
}

function edOpenKeys(host) {
  edPopClose?.();
  const box = document.createElement("div");
  box.className = "e-keys";
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-label", t("Keyboard shortcuts"));
  let cap = null, renew = 0, msg = "", bad = false, q = "";

  const keysHtml = (entry) => {
    const list = edKeysOf(entry);
    return list.length ? list.map(edComboHtml).join('<span class="e-kor"></span>') : `<span class="e-knone">${esc(t("No shortcut"))}</span>`;
  };
  function render() {
    const user = edUserKeys();
    let rows = "", group = "";
    for (const k of ED_KEYS) {
      if (k.group !== group) { group = k.group; rows += `<div class="e-kgroup">${esc(t(group))}</div>`; }
      const what = t(k.what), listening = cap === k.cmd;
      rows += `<div class="e-krow${listening ? " listening" : ""}">
        <button type="button" class="e-kcap" data-e-bind="${esc(k.cmd)}" aria-label="${esc(t("Change the shortcut for {what}", { what }))}">${listening ? `<span class="e-kwait">${esc(t("Press a key…"))}</span>` : keysHtml(k)}</button>
        <span class="e-kwhat">${esc(what)}</span>
        <button type="button" class="btn sm e-kreset" data-e-reset="${esc(k.cmd)}" aria-label="${esc(t("Reset the shortcut for {what}", { what }))}" ${k.cmd in user ? "" : "disabled"}>${esc(t("Reset"))}</button>
      </div>`;
    }
    const keepScroll = $(".e-keys-box", box)?.scrollTop || 0;
    const hadFocus = document.activeElement?.matches?.("[data-e-keys-q]") && box.contains(document.activeElement);
    box.innerHTML = `<div class="e-keys-box">
        <div class="e-keys-head"><div class="e-title">${esc(t("Keyboard shortcuts"))}</div>
          <label class="search e-keys-search"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.500-3.500"/></svg><input type="text" data-e-keys-q value="${esc(q)}" placeholder="${esc(t("Search shortcuts"))}" aria-label="${esc(t("Search shortcuts"))}" spellcheck="false" autocomplete="off"></label>
          <button type="button" class="btn sm" data-e-keys-resetall ${Object.keys(user).length ? "" : "disabled"}>${esc(t("Reset all"))}</button>
          <button type="button" class="btn sm" data-e-keys-close>${esc(t("Close"))}</button></div>
        <div class="small">${esc(t("These work while the editor is open."))} ${esc(t("Click a shortcut, then press the new keys. Esc cancels."))} ${esc(t("Right-click a shortcut to remove it."))}</div>
        <div class="small e-keys-msg${bad ? " e-bad" : ""}" role="status" ${msg ? "" : "hidden"}>${esc(msg)}</div>
        <div class="e-keys-list">${rows}</div>
        <div class="small e-keys-none" hidden>${esc(t("No shortcut matches."))}</div>
      </div>`;
    $(".e-keys-box", box).scrollTop = keepScroll;
    filter();
    if (hadFocus) { const inp = $("[data-e-keys-q]", box); inp.focus(); inp.setSelectionRange(q.length, q.length); }
  }
  function filter() {
    const needle = q.trim().toLowerCase();
    let shown = 0, head = null, any = false;
    for (const el of $$(".e-keys-list > *", box)) {
      if (el.classList.contains("e-kgroup")) { if (head) head.hidden = !any; head = el; any = false; continue; }
      const hit = !needle || el.textContent.toLowerCase().includes(needle);
      el.hidden = !hit;
      if (hit) { any = true; shown++; }
    }
    if (head) head.hidden = !any;
    const none = $(".e-keys-none", box);
    if (none) none.hidden = shown > 0;
  }
  const say = (text, isBad = false) => { msg = text; bad = isBad; };
  const suspend = (on) => { try { invoke("suspend_hotkeys", { on }).catch((e) => console.warn("Glint: suspend_hotkeys failed", e)); } catch (e) { console.warn("Glint: suspend_hotkeys failed", e); } };

  function stopCapture() {
    if (cap === null) return;
    cap = null;
    edCap = null;
    clearInterval(renew);
    renew = 0;
    window.removeEventListener("blur", cancelCapture);
    suspend(false);
  }
  function cancelCapture() { stopCapture(); render(); }
  function startCapture(cmd) {
    if (cap === null) {
      suspend(true);
      renew = setInterval(() => suspend(true), 5000);
      window.addEventListener("blur", cancelCapture);
    }
    cap = cmd;
    edCap = { key: onKey };
    say("");
    render();
  }
  function onKey(e) {
    if (e.repeat) return;
    if (e.code === "Escape") { stopCapture(); say(""); return render(); }
    if (!e.code || ED_MOD_CODE.test(e.code)) return;
    if (e.altKey || e.metaKey) { say(t("Alt and Win cannot be used here. Use Ctrl, Shift or a key on its own."), true); return render(); }
    const cmd = cap, r = edBind(edUserKeys(), cmd, edComboStr(e.code, e.ctrlKey, e.shiftKey));
    stopCapture();
    if (!r) return render();
    say(edLostText(r.lost));
    edSaveKeys(r.user);
    render();
  }

  render();
  host.appendChild(box);
  function close() {
    if (edPopClose !== close) return;
    edPopClose = null;
    stopCapture();
    box.remove();
  }
  box.addEventListener("input", (e) => {
    if (!e.target.matches?.("[data-e-keys-q]")) return;
    q = e.target.value;
    filter();
  });
  box.addEventListener("contextmenu", (e) => {
    const bind = e.target.closest("[data-e-bind]");
    if (!bind) return;
    e.preventDefault();
    e.stopPropagation();
    const cmd = bind.dataset.eBind, entry = ED_KEYS.find((k) => k.cmd === cmd);
    if (!entry) return;
    stopCapture();
    if (edKeysOf(entry).length) {
      edSaveKeys({ ...edUserKeys(), [cmd]: [] });
      say(t('"{what}" has no shortcut now. Reset brings it back.', { what: t(entry.what) }));
    }
    render();
  });
  box.addEventListener("click", async (e) => {
    if (e.target === box || e.target.closest("[data-e-keys-close]")) return close();
    const bind = e.target.closest("[data-e-bind]"), reset = e.target.closest("[data-e-reset]");
    if (bind) {
      if (cap === bind.dataset.eBind) { stopCapture(); return render(); }
      return startCapture(bind.dataset.eBind);
    }
    if (cap !== null) { stopCapture(); render(); }
    if (reset) {
      const r = edResetKey(edUserKeys(), reset.dataset.eReset);
      if (!r) return;
      say(edLostText(r.lost));
      edSaveKeys(r.user);
      render();
    } else if (e.target.closest("[data-e-keys-resetall]")) {
      if (!(await ask(t("Reset every editor shortcut to its default?"), t("Reset all")))) return;
      if (edPopClose !== close) return;
      say(t("All editor shortcuts are back to their defaults."));
      edSaveKeys({});
      render();
    }
  });
  edPopClose = close;
}

function edMediaReady(a, label) {
  if (a.readyState >= 2) return Promise.resolve();
  return new Promise((ok, bad) => {
    const done = (fn, arg) => {
      clearTimeout(timer);
      a.removeEventListener("loadeddata", onData);
      a.removeEventListener("error", onError);
      a.removeEventListener("emptied", onGone);
      fn(arg);
    };
    const onData = () => done(ok);
    const onError = () => done(bad, new Error(`Could not load ${label} (${a.error?.message || "media error " + a.error?.code})`));
    const onGone = () => done(bad, new Error(`${label} was unloaded while loading`));
    const timer = setTimeout(() => done(bad, new Error(`${label} took too long to load`)), ED_LOAD_TIMEOUT);
    a.addEventListener("loadeddata", onData);
    a.addEventListener("error", onError);
    a.addEventListener("emptied", onGone);
  });
}
function edKillMedia(a) {
  a.pause();
  a.removeAttribute("src");
  a.load();
  a.remove();
}
/** Unload every video and sound still under `root`, which is about to be emptied: the clip previews of the project
 *  panel (projects.js). The player's own are gone by then (destroy). A video that is only taken out of the page keeps
 *  its decoder and what it has buffered until the browser gets round to collecting it. */
function edUnloadMedia(root) {
  for (const x of root.querySelectorAll("video, audio")) { try { x.pause(); x.removeAttribute("src"); x.load(); } catch {} }
}

const edReplaceOn = () => { try { return localStorage.getItem("glint.exportReplace") === "1"; } catch { return false; } };
/**
 * A clip's file as the viewer loads it. The page keeps the media it loaded by URL, and the asset
 * protocol's URL is the file's path: an export that takes the name of an older file would play the
 * old one from memory. The clip's id and size give each file its own address; the asset protocol
 * reads only the path.
 */
/* The "?v=" tag makes a changed clip load fresh. On Linux the window's player reads the file itself
   through GStreamer (Tauri's asset source), which fails on any "?" in the address: nothing is cached
   there, so the tag is left off. */
const edTagUrl = (url, tag) => (typeof GLINT_LINUX !== "undefined" && GLINT_LINUX ? url : `${url}${url.includes("?") ? "&" : "?"}v=${encodeURIComponent(tag)}`);
const edNv = { ok: false, player: null };
if (typeof GLINT_LINUX !== "undefined" && GLINT_LINUX && window.__TAURI__) {
  window.__TAURI__.core.invoke("nv_available").then((on) => { edNv.ok = !!on; }).catch(() => {});
  setTimeout(() => window.__TAURI__.core.invoke("window_ok").catch(() => {}), 8000);
  try {
    window.__TAURI__.event.listen("nv-shown", ({ payload } = {}) => { console.info("Glint: GPU picture with", payload?.why || "?"); edNv.player?.nvShown?.(payload?.path); });
    window.__TAURI__.event.listen("nv-failed", ({ payload } = {}) => { console.warn("Glint: GPU picture failed", payload?.why); edNv.player?.nvFailed?.(payload?.path); });
  } catch (e) { console.warn("Glint: GPU picture events unavailable", e); }
}
const edPlayUrl = (p) => playSrc(p);
const edClipUrl = (c) => edTagUrl(edPlayUrl(c.path), `${c.id}-${c.size || 0}`);
const edKeepPlainOn = () => { try { return localStorage.getItem("glint.exportKeepPlain") === "1"; } catch { return false; } };
const edSetKeepPlain = (on) => { try { localStorage.setItem("glint.exportKeepPlain", on ? "1" : "0"); } catch {} };
const edSetReplace = (on) => { try { localStorage.setItem("glint.exportReplace", on ? "1" : "0"); } catch {} };
const edReplaceAsked = () => { try { return localStorage.getItem("glint.exportReplaceAsked") === "1"; } catch { return false; } };
const edSetReplaceAsked = () => { try { localStorage.setItem("glint.exportReplaceAsked", "1"); } catch {} };

function blurPanel(c) {
  const job = S.jobs[c.id];
  const st = job?.state;
  if (st === "running" || st === "queued") {
    const pct = clamp(+job.pct || 0, 0, 100);
    const wait = jobWaits(job);
    return `<div class="small">${esc(st === "queued" ? t("Waiting to render") : wait ? blurWaitText(job.stage) : t("Rendering with Blur… {pct}%", { pct: pct.toFixed(0) }))}</div>
      ${st === "running" ? `<div class="progress${wait ? " wait" : ""}"><i style="width:${pct}%"></i></div>` : ""}
      ${wait ? `<div class="small">${esc(t("The first percent can take a while."))}</div>` : ""}
      <div class="small">${esc(t("It keeps rendering in the background."))}</div>
      <button class="btn wide" data-v="blur-done">${esc(t("Done"))}</button>`;
  }
  const note = st === "error" ? `<div class="small e-bad">${esc(job.message)}</div>` : "";
  return `${note}<div class="v-split"><button class="btn wide" data-v="blur" ${S.blur ? "" : "disabled"}>${ICON.blur}<span>${esc(t("Render with Blur"))}</span></button><button type="button" class="btn v-split-more" data-v="blur-page" aria-label="${esc(t("Change Blur settings"))}" title="${esc(`${t("Change Blur settings")}: ${blurSettingsSummary()}`)}">${ICON.gear}</button></div>
    ${S.blur ? "" : `<div class="small v-warn">${esc(t("blur-cli.exe was not found."))}</div>`}`;
}

function blurSettingsSummary() {
  const b = S.settings.blur;
  return b.interpolate ? t("{fps} fps out, amount {amount}, interpolate {interp}", { fps: b.output_fps, amount: b.amount, interp: b.interpolated_fps }) : t("{fps} fps out, amount {amount}", { fps: b.output_fps, amount: b.amount });
}


function viewerInfoLine(c) {
  const when = new Date(c.created).toLocaleString(undefined, { year: "numeric", month: "2-digit", day: "2-digit", hour: "numeric", minute: "2-digit" });
  const format = shownExt(c.path);
  return [`<b>${esc(c.game)}</b>`, esc(when), format && esc(format)].filter(Boolean).join(" · ");
}

function viewerDetailsHtml(c) {
  if (!S.settings.clip_details) return "";
  return `<div class="v-meta v-details">${c.width}×${c.height} · ${c.fps} fps · ${fmtDur(c.duration)} · ${fmtSize(c.size)}<br><span class="v-tracks">${esc(edTracksText(c.audio_tracks))}</span></div>`;
}

function edTracksText(n) {
  if (!n) return t("No audio");
  if (n === 1) return t("1 audio track");
  return t("{n} audio tracks", { n });
}

/** The tracks as the file names them, once they are read. */
async function edShowTrackNames(c, line) {
  if (!line || !c.audio_tracks || c.virtual) return;
  try {
    const names = await invoke("clip_track_names", { id: c.id });
    if (Array.isArray(names) && names.length && names.every(Boolean)) line.textContent = names.map((n) => t(n)).join(" + ");
  } catch (e) { console.warn("Glint: the names of a clip's audio tracks could not be read", e); }
}

function viewerNeighbours(id) {
  let list = [];
  try { list = typeof visibleClips === "function" && typeof isLib === "function" && isLib() ? visibleClips().list : []; } catch { list = []; }
  if (!list.some((c) => c.id === id)) list = [...S.clips].sort((a, b) => b.created - a.created);
  const i = list.findIndex((c) => c.id === id);
  return { prev: i > 0 ? list[i - 1].id : null, next: i >= 0 && i < list.length - 1 ? list[i + 1].id : null };
}

function openClip(id) {
  const given = id && typeof id === "object" ? id : null;
  if (given) id = given.id;
  const c = given || (typeof clipById === "function" ? clipById(id) : S.clips.find((x) => x.id === id));
  if (!c) return;
  if (!given && typeof shareCloudOnlyOpen === "function" && shareCloudOnlyOpen(id)) return;
  if (!given && typeof gifIsClip === "function" && gifIsClip(c) && typeof gifView === "function") return gifView(c);
  if (!given && typeof shotIsClip === "function" && shotIsClip(c) && typeof shotView === "function") return shotView(c);
  const draft = !!c.draft;
  if (S.player && typeof projFlush === "function") projFlush(S.player);
  if (S.player) { S.player.destroy(); S.player = null; }
  edDropInit();
  S.open = id;
  const m = $("#modal");
  edUnloadMedia(m);
  m.hidden = false;
  const gammaFn = (ch) => `<feFunc${ch} type="gamma" amplitude="1" exponent="1" offset="0"/>`;
  const L = (s) => esc(t(s));
  m.innerHTML = `
    <div class="viewer">
      <div class="v-main">
        <div class="player">
          <svg class="e-defs" aria-hidden="true"><filter id="e-gamma" color-interpolation-filters="sRGB"><feComponentTransfer>${gammaFn("R")}${gammaFn("G")}${gammaFn("B")}</feComponentTransfer></filter></svg>
          <video src="${edClipUrl(c)}" autoplay playsinline></video>
          <div class="p-audio" aria-hidden="true"></div>
          <div class="e-blank-tag">${L("Video hidden in this segment")}</div>
          <div class="p-big" hidden>${PICON.play}</div>
          <div class="p-ui">
            <div class="p-bar">
              <div class="p-track"><div class="p-buf"></div><div class="p-prog"></div></div>
              <div class="p-knob"></div>
              <div class="p-tip" hidden></div>
            </div>
            <div class="p-row">
              <button data-p="play" tabindex="-1" aria-label="${L("Play or pause")}">${PICON.pause}</button>
              <button data-p="back" tabindex="-1" aria-label="${L("Back 5 seconds")}">${PICON.back}</button>
              <button data-p="fwd" tabindex="-1" aria-label="${L("Forward 5 seconds")}">${PICON.fwd}</button>
              <button data-p="mute" tabindex="-1" aria-label="${L("Mute")}">${PICON.vol}</button>
              <input class="p-vol" type="range" min="0" max="1" step="0.02" aria-label="${L("Volume")}">
              <span class="p-clock">0:00 / ${fmtClock(c.duration)}</span>
              <span class="sp"></span>
              <button data-p="speed" class="p-text" tabindex="-1" aria-label="${L("Playback speed")}" aria-haspopup="menu" aria-expanded="false">1x</button>
              ${typeof SHOT_ICON === "string" ? `<button data-v="shot" tabindex="-1" aria-label="${L("Screenshot")}" title="${L("Screenshot of this moment")}">${SHOT_ICON}</button>` : ""}
              <button data-p="loop" tabindex="-1" aria-label="${L("Loop")}">${PICON.loop}</button>
              <button data-p="full" tabindex="-1" aria-label="${L("Fullscreen")}">${PICON.full}</button>
            </div>
          </div>
        </div>
        <div class="e-tl"></div>
      </div>
      <div class="v-side">
        <div class="v-pane v-info">
          ${draft ? `<div class="v-title v-draft-title" title="${esc(c.title)}">${esc(c.title)}</div>` : `<input class="v-title" value="${esc(c.title)}" title="${esc(c.title)}" spellcheck="false" aria-label="${L("Clip title")}">`}
          <div class="v-meta">${viewerInfoLine(c)}</div>
          ${viewerDetailsHtml(c)}
          ${draft ? `<button class="btn primary wide" data-v="edit">${ICON.cut}<span>${L("Edit")}</span></button>` : `
          <button class="btn primary wide" data-v="copy">${ICON.copy}<span>${L("Copy to clipboard")}</span></button>
          <div class="v-sep"></div>
          <button class="btn wide" data-v="edit">${ICON.cut}<span>${L("Edit")}</span></button>
          <div id="v-blur">${blurPanel(c)}</div>
        ${typeof rulesViewerHtml === "function" ? rulesViewerHtml(c) : ""}
          <div class="v-sep"></div>
          <button class="btn wide" data-v="fav">${ICON.star}<span>${L(c.favorite ? "Remove favorite" : "Add to favorites")}</span></button>
          <button class="btn wide" data-v="reveal">${ICON.folder}<span>${L("Show in folder")}</span></button>
          <button class="btn wide danger" data-v="delete">${ICON.trash}<span>${L("Delete")}</span></button>`}
          <span style="flex:1"></span>
          <button class="btn wide" data-v="close">${L("Close")}</button>
        </div>
        <div class="v-pane v-edit">
          <div class="e-head"><div class="e-h${draft ? " e-h-draft" : ""}">${draft ? esc(c.title) : L("Edit")}</div>
            <button type="button" class="e-ibtn" data-v="shortcuts" aria-label="${L("Keyboard shortcuts")}" title="${L("Keyboard shortcuts")}">${ICON.keys}</button>
            <button type="button" class="e-ibtn" data-v="library-window" aria-label="${L("Library in its own window")}" title="${L("Open the library in its own window, to drag clips from it into the editor")}">${PICON.libwin}</button>
            <button type="button" class="e-ibtn e-fsbtn" data-v="editor-full" aria-pressed="false"></button>
            <button class="btn sm" data-v="edit-done">${draft ? L("Close") : L("Done")}</button></div>
          ${draft ? `<div class="small e-draft-note">${L("Export saves the result as a new clip. The clips themselves stay as they are.")}</div>` : ""}
          <section class="e-sec e-speed-sec">
            <div class="e-title e-speed-title">${L("Speed")}</div>
            <div class="e-line"><button type="button" class="btn sm e-speed" aria-haspopup="menu" aria-expanded="false" aria-label="${L("Clip speed")}"></button><label class="e-speed-numw" hidden><input type="number" class="e-speed-num" min="0.25" max="4" step="0.05" aria-label="${L("Speed of the selected clip")}"> x</label><span class="small e-speed-note"></span></div>
          </section>
          <section class="e-sec e-freeze-sec">
            <div class="e-title">${L("Freeze frame")}</div>
            <div class="e-line"><button type="button" class="btn sm e-freeze" data-e-act="freeze" title="${L("Hold the frame under the playhead for 2 seconds, like a photo")}">${L("Freeze frame at the playhead")}</button></div>
            <div class="e-line e-freeze-lenw" hidden><label>${L("Length of the selected freeze")} <input type="number" class="e-freeze-len" min="0.1" max="60" step="0.1" aria-label="${L("Length of the selected freeze")}"> ${L("s")}</label></div>
            <div class="small e-note e-freeze-note" hidden>${L("Drag its ends on the timeline to make it longer or shorter.")}</div>
          </section>
          <section class="e-sec e-color"></section>
          <section class="e-sec e-export"></section>
        </div>
      </div>
      <div class="e-drop" hidden><div class="e-drop-box">${L("Drop audio files to add them as new tracks")}</div></div>
    </div>`;
  const root = $(".viewer", m);
  if (!draft) {
    const near = viewerNeighbours(id);
    const arrow = (act, to, label, key, path) => (to ? `<button class="v-nav v-nav-${act}" data-v="${act}" data-sfx="tap" title="${esc(`${t(label)} (${key})`)}" aria-label="${L(label)}"><svg viewBox="0 0 24 24"><path d="${path}"/></svg></button>` : "");
    m.insertAdjacentHTML("beforeend", arrow("prev", near.prev, "Previous clip", "Page Up", "m15 5-7 7 7 7") + arrow("next", near.next, "Next clip", "Page Down", "m9 5 7 7-7 7"));
  }
  m.onmousemove = (e) => { if (e.target.closest?.(".v-nav")) S.player?.wake?.(); };
  S.player = mountPlayer(root, c);
  S.player.ed = mountEditor(root, c, S.player);
  if (typeof ovMount === "function") { try { S.player.ov = ovMount(root, c, S.player); } catch (e) { console.error("Glint: the overlay tools did not load", e); } }
  if (typeof cvMount === "function") { try { S.player.cv = cvMount(root, c, S.player); } catch (e) { console.error("Glint: the canvas tools did not load", e); } }
  if (typeof fxMount === "function") { try { S.player.fx = fxMount(root, c, S.player); } catch (e) { console.error("Glint: the effects did not load", e); } }
  if (typeof xfMount === "function") { try { S.player.xf = xfMount(root, c, S.player); } catch (e) { console.error("Glint: the transition tools did not load", e); } }
  if (typeof velMount === "function") { try { S.player.vel = velMount(root, c, S.player); } catch (e) { console.error("Glint: the velocity tools did not load", e); } }
  if (typeof zmMount === "function") { try { S.player.zm = zmMount(root, c, S.player); } catch (e) { console.error("Glint: the zoom tools did not load", e); } }
  if (typeof plugEditorMount === "function") { try { S.player.plug = plugEditorMount(root, c, S.player); } catch (e) { console.error("Glint: the plugins' editor sections did not load", e); } }
  if (typeof projMountPanel === "function") projMountPanel(root, id);
  if (typeof wsMount === "function") { try { wsMount(root, { title: c.title, ...(draft ? projRenamer(id, c) : { rename: (title) => edRenameClip(root, c, title) }) }); } catch (e) { console.error("Glint: the editor layout did not load", e); } }
  if (draft) {
    const P = S.player, setEdit = P.setEdit;
    P.setEdit = (on) => (!on && P.editing && S.player === P ? (closeClip(), Promise.resolve(null)) : setEdit(on));
    const v = P.v || $(".player video", root);
    const go = () => { if (S.open === id && S.player === P && !P.editing) setEdit(true); };
    if (v && v.readyState >= 1) go(); else v?.addEventListener("loadedmetadata", go, { once: true });
  } else $(".v-title", root).onchange = async (e) => {
    try { await edRenameClip(root, c, e.target.value); } catch (err) { fail(err); }
    e.target.value = e.target.title = c.title;
    const name = $(".ws-name", root);
    if (name) wsSetName(name, c.title);
  };
  root.addEventListener("mousedown", (e) => {
    if (!e.target.closest("button")) return;
    if (document.activeElement?.matches?.(".viewer input")) document.activeElement.blur();
    e.preventDefault();
  });
  // Web Audio may only start after a user gesture.
  root.addEventListener("pointerdown", () => S.player?.resumeAudio?.());
}

async function edRenameClip(root, c, title) {
  const oldTitle = c.title;
  const meta = await invoke("rename_clip", { id: c.id, title });
  const oldPath = c.path;
  replaceClip(meta);
  Object.assign(c, meta);
  const model = S.open === c.id ? S.player?.model : null;
  if (model) {
    const exported = S.player.exportedState === edState(model);
    model.clipTitle = c.title;
    const renameParts = (parts) => { for (const p of parts || []) if (p.title === oldTitle) p.title = c.title; };
    const moveFiles = (items) => { for (const x of items || []) if (x.path === oldPath) x.path = meta.path; };
    renameParts(model.parts);
    moveFiles(model.audio);
    moveFiles(model.overlays);
    for (const steps of [model.undo, model.redo]) steps.forEach((step, i) => {
      const state = JSON.parse(step);
      renameParts(state.parts);
      moveFiles(state.audio);
      moveFiles(state.ov);
      steps[i] = JSON.stringify(state);
    });
    if (exported) S.player.exportedState = edState(model);
    S.player.tl?.refresh?.();
  }
  if (typeof projRenderPanel === "function") projRenderPanel();
  if (meta.path !== oldPath) {
    if (model?.clipPath === oldPath) model.clipPath = meta.path;
    videosMoved(edPlayUrl(oldPath), edPlayUrl(meta.path));
  }
  const field = $(".v-info .v-title", root);
  if (field) field.value = field.title = c.title;
  return c.title;
}

function edPieceStarts(sources) {
  const starts = [], titles = [];
  (Array.isArray(sources) ? sources : []).forEach((s, i) => {
    const base = +s.start || 0, dur = +s.duration || 0;
    if (s.blank) s = { ...s, title: t("Blank canvas") };
    const inner = Array.isArray(s.inner) ? s.inner.filter((x) => x && Number.isFinite(+x.at) && +x.at >= 0 && +x.at < dur - 1e-3).sort((a, b) => a.at - b.at) : [];
    if (inner.length && inner[0].at > 1e-3) inner.unshift({ at: 0, title: s.title });
    const list = inner.length ? inner : [{ at: 0, title: s.title }];
    for (const x of list) {
      const at = base + +x.at;
      if (starts.length && at < starts[starts.length - 1] + 1e-3) continue;
      starts.push(at);
      titles.push((typeof x.title === "string" && x.title.trim()) || s.title || t("Clip {n}", { n: i + 1 }));
    }
  });
  return { starts, titles };
}

function mountPlayer(root, c) {
  const v0 = $("video", root), box = $(".player", root), bar = $(".p-bar", root);
  let v = v0;
  const v1 = document.createElement("video");
  v1.className = "e-standby";
  v1.muted = true;
  v1.preload = "auto";
  v1.playsInline = true;
  v1.tabIndex = -1;
  v1.setAttribute("aria-hidden", "true");
  v0.after(v1);
  let w = v1;
  const vids = [v0, v1];
  let syncGo = null;
  const el = (s) => $(s, root);
  edShowTrackNames(c, el(".v-tracks"));
  const dur = () => (c.virtual && +c.duration > 0 ? +c.duration : Number.isFinite(v.duration) && v.duration > 0 ? v.duration : c.duration) || 1;
  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
  const frame = 1 / (c.fps || 60);
  const P = {
    v, loop: edLoopSaved(), editing: false,
    loopTimes: edLoopTimes(),
    loopLeft: 0,
    loopAt: -1e9, loopLast: false,
    viewSpeed: 1,
    vol: 0.6, muted: false,
    model: null,
    tl: null,
    sel: null,
    sels: [],
    src: new Map(),
    trackState: "idle",
    ctx: null,
    waves: new Map(),
    thumbs: null,
    duration: dur,
  };
  let raf = 0, idle = 0, drag = false, dead = false, driftTimer = 0, modelJob = null, extrasAsked = false, trackGen = 0;

  try { const x = parseFloat(localStorage.getItem("glint.vol") ?? "0.6"); P.vol = Number.isFinite(x) ? clamp(x, 0, 1) : 0.6; }
  catch (e) { console.warn("Glint: could not read the saved volume", e); }

  const ed = () => (P.editing && P.model ? P.model : null);
  const tl = (fn) => {
    if (!P.tl) return;
    try { fn(P.tl); } catch (e) { console.error("Glint: timeline call failed", e); }
  };
  P.alive = () => !dead;
  P.refreshTimeline = () => tl((h) => h.refresh());
  P.draft = !!c.draft;
  P.clipMeta = c;

  let playSrc = null;
  const pm = () => { const m = ed(); return m && m.parts ? m : null; };
  const playPart = (m) => { const p = playSrc === null ? null : emParts(m)[playSrc]; return p && !p.gap && !p.freeze ? p : null; };
  let aft = null;
  const aftRate = () => clamp(P.viewSpeed * (ed() ? P.model.speed || 1 : 1), 0.0625, 16);
  const aftNow = () => (aft.run ? aft.at + ((performance.now() - aft.t0) / 1000) * (aft.rate ??= aftRate()) : aft.at);
  const aftRebase = () => { if (aft && aft.run && aft.rate !== undefined && aft.rate !== aftRate()) aft = { at: aftNow(), run: true, t0: performance.now(), rate: aftRate() }; };
  function setAft(sec, run) {
    unroll();
    aft = { at: sec, run: !!run, t0: performance.now() };
    if (!v.paused) v.pause();
    aftTick();
  }
  // Nothing of the video's (timeupdate) drives the picture after it, and requestAnimationFrame stops in a hidden
  // window: a slow timer keeps the clock checked (the end, the loop) while it runs.
  let aftTimer = 0;
  function aftTick() {
    const want = !!aft && aft.run && !dead;
    if (want && !aftTimer) aftTimer = setInterval(() => { if (aft && aft.run && !dead) paint(); else aftTick(); }, 100);
    else if (!want && aftTimer) { clearInterval(aftTimer); aftTimer = 0; }
  }
  const aftStop = () => { if (aft && aft.run) aft = { at: aftNow(), run: false, t0: performance.now() }; };
  const playing = () => (aft ? aft.run : !v.paused || !!vpend?.play || (heal.busy && heal.run));
  const heal = { n: 0, tries: [], at: -1, busy: false, run: false, gaveUp: false, last: "" };
  P.afterVideo = () => !!aft;
  P.playing = playing;

  const VS = c.virtual && Array.isArray(c.sources) && c.sources.length
    ? c.sources.map((s, k) => ({ ...s, k, start: +s.start || 0, duration: +s.duration || 0 })) : null;
  let vk = -1, vpend = null;
  P.virtual = !!VS;
  P.sources = () => VS;
  const vUrl = (s) => edTagUrl(edPlayUrl(s.path), s.clip || s.k);
  const vNow = () => (!VS ? v.currentTime : vpend ? VS[vpend.k].start + vpend.local : (vk >= 0 ? VS[vk].start : 0) + v.currentTime);
  const vMissing = (s) => !!VS && !!VS[emSourceAt(VS, s)]?.missing;
  const noVid = (m, sec) => emGapAt(m, sec) >= 0 || !!emFreezeAt(m, sec) || (!!VS && vMissing(emToSrc(m, sec)));
  const frzNow = (m, sec) => { const f = m && aft ? emFreezeAt(m, sec) : null; return f && !(VS && vMissing(f.src)) ? f : null; };
  let frzLast = null;
  const frzShow = (f) => { if (f && frzLast !== f.src) { frzLast = f.src; vSet(f.src); } };
  const hold = document.createElement("canvas");
  hold.className = "e-hold";
  hold.hidden = true;
  const missTag = document.createElement("div");
  missTag.className = "e-missing-tag";
  missTag.hidden = true;
  if (VS) { v1.after(hold); box.appendChild(missTag); }
  /* Linux: a heavy clip's light copy is being made (app.js PREVIEW_MAKING; 30 to 40 s for a 1440p clip of 87
     Mbit/s). WebKitGTK plays the original at a third of its speed meanwhile, and the sound, put back to the slow video
     again and again, repeats itself and crackles. So play waits for the copy (a note says so) and goes on from the same place once it is
     there. Play pressed again while it waits takes the wait back (as Space does while another clip's file loads). */
  const copyTag = document.createElement("div");
  copyTag.className = "e-missing-tag";
  copyTag.hidden = true;
  copyTag.textContent = t("Getting a smooth copy ready…");
  box.appendChild(copyTag);
  let copyHold = false;
  const bareUrl = (u) => String(u || "").replace(/[?&]v=[^&]*$/, "");
  const copyWait = () => {
    if (typeof PREVIEW_MAKING === "undefined" || !PREVIEW_MAKING.size) return false;
    if (!P.editing && edNv.ok) return false;
    const cur = [bareUrl(v.getAttribute("src")), bareUrl(v.src)];
    const items = P.editing && P.model ? (P.model.overlays || []).filter((o) => o.kind === "video") : [];
    for (const p of PREVIEW_MAKING) if (cur.includes(bareUrl(fileSrc(p))) || items.some((o) => o.path === p)) return true;
    return false;
  };
  const onCopy = () => {
    if (dead) return;
    const wait = copyWait();
    copyTag.hidden = !wait;
    if (wait && playing()) { P.stop(); copyHold = true; }
    if (wait || !copyHold) return;
    copyHold = false;
    const go = () => setTimeout(() => { if (!dead && !playing()) P.toggle(); }, 0);
    if (v.readyState >= 1) go(); else v.addEventListener("loadedmetadata", go, { once: true });
  };
  window.addEventListener("glint-preview", onCopy);
  function holdFrame() {
    // The canvas holds its own last picture, with the zoom (`P.waits`).
    if (v.readyState < 2 || !v.videoWidth || box.classList.contains("cv-on")) return;
    const W = v.offsetWidth, H = v.offsetHeight;
    if (!W || !H) return;
    Object.assign(hold.style, { left: `${v.offsetLeft}px`, top: `${v.offsetTop}px`, width: `${W}px`, height: `${H}px` });
    const dpr = window.devicePixelRatio || 1;
    hold.style.filter = v.style.filter;
    hold.width = Math.round(W * dpr);
    hold.height = Math.round(H * dpr);
    const g = hold.getContext("2d"), k = Math.min(hold.width / v.videoWidth, hold.height / v.videoHeight);
    try { g.drawImage(v, (hold.width - v.videoWidth * k) / 2, (hold.height - v.videoHeight * k) / 2, v.videoWidth * k, v.videoHeight * k); hold.hidden = false; } catch { hold.hidden = true; hold.width = hold.height = 0; }
  }
  function vSet(s) {
    if (!VS) { v.currentTime = s; return; }
    const { k, local } = emProjToFile(VS, s);
    if (vpend && vpend.k === k) { vpend.local = local; if (v.readyState >= 1) v.currentTime = local; return; }
    if (k === vk && !vpend) { v.currentTime = local; return; }
    const play = !v.paused || !!vpend?.play;
    if (!vpend) holdFrame();
    vpend = { k, local, play };
    vk = k;
    v.autoplay = false;
    v.src = vUrl(VS[k]);
    clearTimeout(vpendTimer);
    vpendTimer = setTimeout(() => vDone(true), 4000);
  }
  let vpendTimer = 0;
  P.waits = () => !!vpend || heal.busy;
  function vDone(failed) {
    clearTimeout(vpendTimer);
    if (!vpend) return;
    const p = vpend;
    vpend = null;
    hold.hidden = true;
    hold.width = hold.height = 0;
    if (failed) console.warn("Glint: a project's clip did not load in time", VS[p.k]?.path);
    lateSeek = failed && p.k === vk ? { k: p.k, local: p.local } : null;
    if (p.play && !aft) v.play().catch((e) => console.warn("Glint: play() was refused", e));
    else if (!v.paused) v.pause();
    state();
    if (P.editing) output(true);
    if (failed) redraw();
    // After the other listeners, so that this picture is on the screen first.
    if (seekWait && !seekLater) seekLater = setTimeout(() => { seekLater = 0; seekTake(); }, 0);
  }
  /** The canvas kept its last picture while this video was loading. */
  function redraw() { for (const fn of swapFns.slice()) { try { fn(v, v); } catch (e) { console.error("Glint: a video swap listener failed", e); } } }
  let lateSeek = null;
  if (VS) {
    for (const x of vids) {
      x.addEventListener("loadedmetadata", () => {
        if (x !== v) return;
        if (vpend) v.currentTime = vpend.local;
        else if (lateSeek && lateSeek.k === vk) { v.currentTime = lateSeek.local; lateSeek = null; }
      });
      x.addEventListener("seeked", () => { if (x === v && vpend && Math.abs(v.currentTime - vpend.local) < 0.25) vDone(false); });
      x.addEventListener("error", () => { if (x === v && vpend) vDone(true); });
    }
    v.muted = true;
    const first = VS.find((s) => !s.missing);
    if (first) { vk = first.k; v.src = vUrl(first); }
  }
  function fitVideo() {
    if (!VS || !P.editing || !(c.width > 0 && c.height > 0)) { if (VS) for (const x of vids) for (const k of ["left", "top", "width", "height", "inset"]) x.style.removeProperty(k); return; }
    const W = box.clientWidth, H = box.clientHeight;
    if (!W || !H) return;
    const k = Math.min(W / c.width, H / c.height), w = c.width * k, h = c.height * k;
    for (const x of vids) Object.assign(x.style, { inset: "auto", left: `${(W - w) / 2}px`, top: `${(H - h) / 2}px`, width: `${w}px`, height: `${h}px` });
  }
  if (VS && typeof ResizeObserver === "function") new ResizeObserver(() => { if (!dead) fitVideo(); }).observe(box);

  let sb = null, sbAt = 0, cutWatch = null;
  P.gapless = true;
  P.cutLog = [];
  const swapFns = [];
  P.onVideo = (fn) => { swapFns.push(fn); return () => { const i = swapFns.indexOf(fn); if (i >= 0) swapFns.splice(i, 1); }; };
  P.v = v;
  function nextJump(m) {
    const p = playPart(m);
    if (!p) return null;
    const at = afterPart(m, p);
    if (at === null || noVid(m, at)) return null;
    const s = emToSrc(m, at), end = p.src + p.len * (p.speed || 1);
    if ((!VS || emSourceAt(VS, s) === vk) && Math.abs(s - end) < 0.05) return null;
    return { at, s };
  }
  const fileOf = (s) => (VS ? emProjToFile(VS, s) : { k: -1, local: s });
  function prepStandby(force) {
    const m = pm();
    if (!P.gapless || !m || !P.editing || aft || vpend || dead) return;
    const t0 = performance.now();
    if (!force && t0 - sbAt < 150) return;
    sbAt = t0;
    const j = nextJump(m);
    if (!j) return unroll();
    const { k, local } = fileOf(j.s);
    if (VS && (!VS[k] || VS[k].missing)) return;
    if (sb && sb.k === k && Math.abs(sb.local - local) < 1e-3) return;
    sb = { k, local, ready: false, t0 };
    const url = VS ? vUrl(VS[k]) : v.currentSrc || v.src;
    w.autoplay = false;
    if (!w.paused) w.pause();
    if (w.getAttribute("src") !== url && w.src !== url) w.src = url;
    else if (w.readyState >= 1) w.currentTime = local;
  }
  /* A video shows its first new picture some 60 ms after play(), and every cut stood still for that long. So the next
   * clip starts that much before the cut, out of sight; how much is measured at each cut (`lead`, seconds). */
  let lead = 0.05;
  const LEAD_MAX = 0.15;
  function rollStandby(m, p, left) {
    if (!sb || !sb.ready || sb.roll || left > lead || w.seeking || w.readyState < 3) return;
    const j = nextJump(m), q = j && emParts(m)[emPartAt(m, j.at)], f = j && fileOf(j.s);
    if (!q || q.vel || p.vel || (q.speed || 1) !== (p.speed || 1) || f.k !== sb.k || Math.abs(f.local - sb.local) > 0.02) return;
    // A piece that could be over before its cut would stop at its end, and start again from the front of the file.
    const room = 2 * LEAD_MAX * Math.max(1, v.playbackRate) + 0.05;
    if (q.len * (q.speed || 1) < room || !(w.duration - sb.local > room)) return;
    sb.roll = performance.now();
    w.playbackRate = v.playbackRate;
    w.play().catch(() => {});
  }
  function unroll() {
    if (!sb?.roll) return;
    w.pause();
    sb = null;
  }
  for (const x of vids) {
    x.addEventListener("loadedmetadata", () => { if (x === w && sb) w.currentTime = sb.local; });
    x.addEventListener("seeked", () => { if (x === w && sb && !w.seeking && Math.abs(w.currentTime - sb.local) < 0.05) { sb.ready = true; sb.ms = Math.round(performance.now() - sb.t0); } });
  }

  /* ----- a video that stopped on a decode error -----
   * When the browser's decoder fails on a part of the file (a damaged stretch of a recording, or the graphics card's
   * decoder giving up on a heavy clip, 1080p at 200 fps), the <video> is dead from then on: it keeps the last picture,
   * every later seek stays "seeking" for ever and play does nothing, in the editor and back in the viewer (the same
   * element). So the file is loaded again and the video goes on from where it was, playing or standing. Failing again at the same
   * place skips a second ahead each time (past the damaged stretch); after too many tries in a short time it stops and
   * says so, and the next play or seek tries again. P.heal shows what happened ({ n, at, gaveUp, last }). */
  const badTag = document.createElement("div");
  badTag.className = "e-missing-tag";
  badTag.hidden = true;
  badTag.textContent = t("This part of the clip could not be played.");
  box.appendChild(badTag);
  let badTagTimer = 0;
  P.heal = heal;
  function healVideo(x, want, user = false) {
    if (dead || heal.busy) return;
    if (user) heal.tries = [];
    const url = x.getAttribute("src") || x.currentSrc;
    if (!url) return;
    const now = performance.now();
    heal.tries = heal.tries.filter((t0) => now - t0 < ED_HEAL_WINDOW_MS);
    if (heal.tries.length >= ED_HEAL_MAX) {
      heal.gaveUp = true;
      if (!x.paused) x.pause();
      badTag.hidden = false;
      clearTimeout(badTagTimer);
      badTagTimer = setTimeout(() => { badTag.hidden = true; }, 5000);
      state();
      return;
    }
    heal.tries.push(now);
    const run = want?.run ?? (!x.paused || !!vpend?.play || now - (heal.seenRun || -1e9) < 500);
    const lenOk = Number.isFinite(x.duration) && x.duration > 0;
    let at = want?.at ?? (Number.isFinite(x.currentTime) ? x.currentTime : 0);
    if (!want && heal.at >= 0 && at >= heal.at - 0.5 && at < heal.at + 1.5) at = heal.at + 1;
    if (lenOk) at = Math.min(at, Math.max(0, x.duration - 0.05));
    heal.at = at;
    heal.n++;
    heal.busy = true;
    heal.gaveUp = false;
    heal.run = run;
    if (VS) holdFrame();
    x.autoplay = false;
    const done = () => {
      x.removeEventListener("loadedmetadata", onMeta);
      x.removeEventListener("seeked", onSeeked);
      x.removeEventListener("error", onFail);
      clearTimeout(timer);
      heal.busy = false;
      if (dead || x !== v) return;
      hold.hidden = true;
      if (heal.run && !aft && !x.error) x.play().catch((e) => console.warn("Glint: play() was refused", e));
      state();
      if (P.editing) { syncAudio(true); drift(); }
      paint();
      redraw();
    };
    const onMeta = () => { x.currentTime = heal.at; };
    const onSeeked = () => { if (!x.seeking) done(); };
    const onFail = () => {
      clearTimeout(timer);
      x.removeEventListener("loadedmetadata", onMeta); x.removeEventListener("seeked", onSeeked); x.removeEventListener("error", onFail);
      heal.busy = false;
      setTimeout(() => { if (!dead && x === v && x.error) healVideo(x, { at: Math.max(at, x.currentTime || 0) + 1, run: heal.run }); }, 0);
    };
    const timer = setTimeout(done, 6000);
    x.addEventListener("loadedmetadata", onMeta);
    x.addEventListener("seeked", onSeeked);
    x.addEventListener("error", onFail);
    x.src = url;
  }
  P.healIfDead = (want) => {
    if (!v.error || v.error.code === 1) return false;
    if (heal.busy) { if (want && want.run !== undefined) heal.run = want.run; return true; }
    healVideo(v, want, true);
    return true;
  };
  for (const x of vids) x.addEventListener("error", () => {
    const e = x.error;
    if (dead || !e || e.code === 1) return;
    heal.last = `${e.code} ${e.message || ""}`.trim();
    const msg = `the video stopped on an error (${heal.last}) at ${x.currentTime.toFixed(2)} s of ${x.getAttribute("src")}; loading it again`;
    console.warn(`Glint: ${msg}`);
    if (window.__TAURI__ && heal.n < 30) window.__TAURI__.core.invoke("ui_log", { text: `editor: ${msg}` }).catch(() => {});
    if (x !== v) { sb = null; x.removeAttribute("src"); x.load(); return; }
    if (heal.busy) return;
    setTimeout(() => { if (!dead && x === v && x.error) healVideo(x); }, 0);
  });
  function swapTo(at, m, run = playing()) {
    if (!P.gapless || !sb || !sb.ready || dead || w.readyState < 2 || w.seeking || w.ended) { unroll(); return false; }
    const { k, local } = fileOf(emToSrc(m, at));
    if (sb.k !== k || Math.abs(sb.local - local) > 0.02) { unroll(); return false; }
    if (sb.roll ? w.currentTime < sb.local - 0.05 || w.currentTime > sb.local + 2 * LEAD_MAX * Math.max(1, v.playbackRate) : !w.paused || Math.abs(w.currentTime - sb.local) > 0.05) { sb = null; if (!w.paused) w.pause(); return false; }
    const old = v, t0 = cutWatch?.last ?? performance.now(), rolled = !!sb.roll, seen = sb.seen;
    v = w;
    w = old;
    P.v = v;
    if (VS) { vk = k; lateSeek = null; }
    aft = null;
    const p = emParts(m)[emPartAt(m, at)];
    playSrc = p ? p.i : null;
    sb = null;
    v.loop = false;
    old.autoplay = false;
    v.classList.remove("e-standby");
    old.classList.add("e-standby");
    shownCss = shownExp = "\u0000";
    applyRate();
    applyColor();
    if (run) v.play().catch((e) => console.warn("Glint: play() was refused", e));
    old.pause();
    output(true);
    for (const fn of swapFns.slice()) { try { fn(v, old); } catch (e) { console.error("Glint: a video swap listener failed", e); } }
    cutWatch = { how: "swap", t0, el: v, local, rolled };
    if (seen !== undefined) cutShown(performance.now(), seen);
    state();
    prepStandby(true);
    return true;
  }
  /* The frame shown (requestVideoFrameCallback): the picture's look follows the FRAME on screen, not the clock, which
   * runs up to a frame ahead (the color changed a frame before the cut); a jump is taken when the piece's last frame
   * is on screen, so the next piece's first frame is the very next one. Without the callback: the old way (paint). */
  let shownFrame = null;
  const frameStep = () => Math.max(frame, (shownFrame?.step || 0));
  function onShownFrame(x, meta) {
    const now = performance.now();
    const src = (VS && vk >= 0 ? VS[vk].start : 0) + meta.mediaTime;
    const step = shownFrame && shownFrame.el === x && meta.mediaTime > shownFrame.media ? Math.min(0.5, meta.mediaTime - shownFrame.media) : 0;
    shownFrame = { el: x, src, media: meta.mediaTime, at: now, step };
    if (cutWatch && cutWatch.el === x && cutWatch.first === undefined) {
      cutShown(now, meta.mediaTime);
    }
    if (cutWatch) cutWatch.last = now;
    else cutWatch = { last: now, first: 0 };
    const m = pm();
    const p = m && P.editing && !aft && !vpend && !x.paused ? playPart(m) : null;
    if (p) {
      const end = p.src + p.len * (p.speed || 1), st = frameStep();
      rollStandby(m, p, (end - src) / Math.max(0.0625, x.playbackRate));
      if (src + st * 0.5 >= end - 1e-4) cutNow(p);
      else if (src + st * 1.5 >= end - 1e-4 && nextJump(m)) pendingCut = { i: p.i, el: x, due: meta.expectedDisplayTime + (st / Math.max(0.0625, x.playbackRate)) * 1000 };
    }
    if (P.editing) applyColor();
  }
  /** The first picture after a cut: how long the one before it stood, and how far into the clip it is. */
  function cutShown(now, media) {
    const c = cutWatch, gap = (now - c.t0) / 1000, skip = media - c.local;
    c.first = now;
    if (c.how === "swap") {
      const rate = Math.max(0.0625, v.playbackRate), step = frameStep() / rate, late = gap - step, ahead = skip / rate - step;
      lead = clamp(c.rolled ? lead + (ahead > step / 2 ? -ahead : Math.max(0, late)) / 2 : late, 0, LEAD_MAX);
    }
    P.cutLog.push({ how: c.how, gapMs: Math.round(gap * 1000), ...(c.rolled ? { skipMs: Math.round(skip * 1000) } : {}) });
    if (P.cutLog.length > 50) P.cutLog.shift();
  }
  let pendingCut = null;
  function cutDue(ts) {
    const pc = pendingCut;
    if (!pc || ts < pc.due - 4) return;
    pendingCut = null;
    const m = pm();
    if (m && v === pc.el && playSrc === pc.i && !v.paused) { const p = playPart(m); if (p) cutNow(p); }
  }
  function cutNow(p) {
    const m = pm();
    if (!m || dead || aft || vpend) return;
    const at = afterPart(m, p);
    if (at === null) return;
    pendingCut = null;
    const jump = nextJump(m);
    if (swapTo(at, m)) return;
    if (jump) cutWatch = { how: "seek", t0: cutWatch?.last ?? performance.now(), el: v };
    jumpTo(at);
  }
  for (const x of vids) {
    if (typeof x.requestVideoFrameCallback !== "function") continue;
    const cb = (_, meta) => { if (dead) return; x.requestVideoFrameCallback(cb); if (x === v) onShownFrame(x, meta); else if (sb?.roll) sb.seen = meta.mediaTime; };
    x.requestVideoFrameCallback(cb);
  }
  function lookNow() {
    const m = pm();
    if (!m || aft || vpend || v.paused || !shownFrame || shownFrame.el !== v || performance.now() - shownFrame.at > 200) return tlNow();
    const p = playPart(m), src = shownFrame.src;
    if (p) {
      const sp = p.speed || 1, end = p.src + p.len * sp;
      if (src >= p.src - 1e-4 && src < end - 1e-4) return p.at + emPartRelAt(p, src);
      if (src < p.src) return p.at;
    }
    return tlNow();
  }

  function tlNow() {
    if (seekWait) return seekWait.at;
    if (aft) return aftNow();
    const m = pm(), src = vNow();
    if (!m) return src;
    const p = playPart(m), sp = p?.speed || 1;
    if (p && src >= p.src - 0.25 * sp && src <= p.src + p.len * sp + sp) return p.at + emPartRelAt(p, src);
    const L = emParts(m), from = playSrc ?? 0;
    const holds = (q) => !q.gap && src >= q.src - EM_EPS && src < q.src + emFootLen(q) - EM_EPS;
    const q = L.slice(from).find(holds) || L.slice(0, from).find(holds);
    if (q) { playSrc = q.i; return q.at + emPartRelAt(q, src); }
    const at = emFromSrc(m, src);
    playSrc = emPartAt(m, at) >= 0 ? emPartAt(m, at) : null;
    return at;
  }
  function setTl(sec) {
    const m = pm();
    unroll();
    frzLast = null;
    syncGo = null;
    seekWait = null;
    clearTimeout(seekWaitTimer);
    pendingCut = null;
    if (m && noVid(m, sec)) { setAft(sec, playing()); frzShow(frzNow(m, sec)); return; }
    if (!m && VS && ed() && vMissing(sec)) { setAft(sec, playing()); return; }
    aft = null;
    if (!m) { vSet(sec); return; }
    const p = emParts(m)[emPartAt(m, sec)];
    playSrc = p ? p.i : null;
    vSet(emToSrc(m, sec));
  }
  function goFree(sec, run) {
    if (!aft && !vpend && v.seeking) { syncGo = { sec, run, el: v }; return; }
    go(sec, run);
  }
  for (const x of vids) x.addEventListener("seeked", () => { const g = syncGo; if (g && x === v && g.el === v && !v.seeking && !dead) go(g.sec, g.run); });
  /* Scrubbing: dragging the seek bar or the timeline's playhead asks for a new place on every screen refresh, and a
   * seek that is replaced before it lands shows no picture. So one seek at a time: while one is under way the newest place waits
   * (`seekWait`; the playhead, the bar and the clock already stand there, see tlNow) and is taken the moment the seek
   * lands, so every seek ends in a picture. A seek that never reports back does not hold the next one (the timer). */
  let seekWait = null, seekWaitTimer = 0, seekLater = 0;
  function seekSoon(at, run, model) {
    // A clip that is still loading comes first too: each new place would start its loading again, and none would show.
    if (!aft && vpend) { vpend.play = !!run; seekWait = { at, model }; return; }
    if (!aft && !vpend && v.seeking && v.readyState >= 1 && !v.error) {
      const fresh = !seekWait;
      seekWait = { at, model };
      if (fresh) { clearTimeout(seekWaitTimer); seekWaitTimer = setTimeout(seekTake, ED_SEEK_WAIT_MS); }
      return;
    }
    if (model) go(at, run); else setTl(at);
  }
  function seekTake() {
    const g = seekWait;
    clearTimeout(seekWaitTimer);
    if (!g || dead) { seekWait = null; return; }
    seekWait = null;
    const m = ed(), end = m ? m.duration : dur();
    // An edit while the clip was loading may have made the project shorter.
    const at = g.at <= end ? g.at : m ? edLand(m, end, false, frame) : end;
    if (g.model && m) go(at, playing()); else setTl(at);
    paint();
  }
  for (const x of vids) x.addEventListener("seeked", () => { if (seekWait && x === v && !v.seeking && !seekLater) seekTake(); });
  function go(sec, run) {
    setTl(sec);
    if (aft) {
      aft = { at: aft.at, run: !!run, t0: performance.now() };
      aftTick();
      state();
      syncAudio(true);
      drift();
    } else if (vpend) vpend.play = !!run;
    else if (run && v.paused) v.play().catch((e) => console.warn("Glint: play() was refused", e));
    else if (!run && !v.paused) v.pause();
  }
  function pastPart(m) {
    const p = m.parts ? playPart(m) : null;
    return p && !vpend && vNow() >= p.src + p.len * (p.speed || 1) - EM_EPS ? p : null;
  }
  const afterPart = (m, p) => (p.end >= m.duration - EM_EPS ? null : emPlayable(m, p.end));
  function jumpTo(at) {
    const m = pm();
    if (m && !noVid(m, at) && !vpend && (!VS || emSourceAt(VS, emToSrc(m, at)) === vk) && Math.abs(emToSrc(m, at) - vNow()) < 0.05) { playSrc = emPartAt(m, at) >= 0 ? emPartAt(m, at) : null; applyRate(); return; }
    if (m && !noVid(m, at) && swapTo(at, m)) return;
    setTl(at);
  }

  P.audioCtx = () => {
    if (P.ctx === null) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) { console.warn("Glint: no Web Audio here; levels above 100% are heard at 100% in the preview."); P.ctx = false; }
      else {
        try { P.ctx = new AC(); }
        catch (e) { console.warn("Glint: could not create an AudioContext; levels above 100% are heard at 100% in the preview.", e); P.ctx = false; }
      }
    }
    P.resumeAudio();
    return P.ctx || null;
  };
  P.resumeAudio = () => {
    if (P.ctx && P.ctx.state === "suspended") P.ctx.resume().catch((e) => console.warn("Glint: could not resume audio (needs a click or key press)", e));
  };
  function route(s) {
    const ctx = P.audioCtx();
    if (!ctx) return;
    let node;
    try { node = ctx.createMediaElementSource(s.a); }
    catch (e) { console.warn(`Glint: ${s.title} plays without Web Audio; levels above 100% are heard at 100%.`, e); return; }
    const gain = ctx.createGain();
    gain.gain.value = 0;
    node.connect(gain);
    gain.connect(edLimiter(ctx));
    s.node = node;
    s.gain = gain;
  }

  function newSrc(id, kind, path, title, soundOf = null) {
    const s = { id, kind, path, title, a: null, node: null, gain: null, state: "loading", error: null, soundOf };
    P.src.set(id, s);
    s.ready = loadSrc(s);
    return s;
  }
  async function loadSrc(s) {
    if (s.soundOf) {
      try { const f = await invoke("nv_sound", { path: s.soundOf }); if (f) s.path = f; }
      catch (e) { console.warn("Glint: no sound copy for", s.title, "- it plays from the clip itself", e); }
      if (dead || s.state === "dropped") return;
    }
    // First with CORS, so Web Audio may read it (needed for levels above 100%).
    // A source that refuses CORS is retried as a plain element (levels then stop at 100%).
    for (const cors of [true, false]) {
      const a = document.createElement("audio");
      a.preload = "auto";
      if (cors) a.crossOrigin = "anonymous";
      a.src = fileSrc(s.path);
      a.addEventListener("seeked", () => { if (s.a === a && s.seekT0) { const ms = Math.min(400, performance.now() - s.seekT0); s.lag = s.lag === undefined ? ms : s.lag * 0.6 + ms * 0.4; s.seekT0 = 0; } });
      el(".p-audio").appendChild(a);
      s.a = a;
      try { await edMediaReady(a, s.title); }
      catch (e) {
        edKillMedia(a);
        if (s.a === a) s.a = null;
        if (dead || s.state === "dropped") return;
        s.error = e;
        console.warn(`Glint: could not load ${s.title} for the preview${cors ? " with CORS, trying without" : ""}`, e);
        continue;
      }
      if (dead || s.state === "dropped") { edKillMedia(a); s.a = null; return; }
      s.cors = cors;
      if (cors && !edLazyRoute()) route(s);
      else console.warn(`Glint: ${s.title} plays without Web Audio; levels above 100% are heard at 100%.`);
      a.defaultPlaybackRate = a.playbackRate = rateOf(s);
      s.state = "on";
      return;
    }
    s.state = "failed";
  }
  function dropSrc(s) {
    s.state = "dropped";
    s.node?.disconnect();
    s.gain?.disconnect();
    s.node = s.gain = null;
    if (s.a) { const a = s.a; s.a = null; edKillMedia(a); }
  }
  const srcEls = (k) => [...P.src.values()].filter((e) => e.kind === "track" && e.srcK === k);
  const srcSoundOn = (k) => { const L = srcEls(k); return L.length > 0 && L.every((e) => e.state === "on"); };
  P.srcSoundOn = srcSoundOn;
  function srcTrackOf(s, r, stream) {
    const all = s.tracksAll || s.tracks || [];
    if (Number.isInteger(stream)) return all.find((x) => +x.index === stream) || null;
    if (r.role) { const st = emRowStream(s, r); return st >= 0 ? all.find((x) => +x.index === st) || null : null; }
    return (s.tracks || []).find((x) => (x.title || `Track ${x.index + 1}`) === r.title) || null;
  }
  function overStreams(m, k, r) {
    const out = new Set();
    for (const p of emParts(m)) { const o = m.parts[p.i]?.over; if (!p.gap && o && Number.isInteger(o[r.title]) && emSourceAt(VS, p.src + 1e-6) === k) out.add(o[r.title]); }
    return [...out];
  }
  function syncTrackEls() {
    if (!VS || !P.model || dead) return;
    const rows = P.model.audio.filter((r) => r.kind === "track");
    for (const s of byNearness(VS)) {
      if (s.missing || s.trackFail || !Array.isArray(s.tracks)) continue;
      for (const r of rows) for (const ov of [null, ...overStreams(P.model, s.k, r)]) {
        const tr = srcTrackOf(s, r, ov), id = ov === null ? `${r.id}@${s.k}` : `${r.id}@${s.k}#${ov}`;
        if (!tr || P.src.has(id)) continue;
        if (!tr.path) { failSource(s, new Error(`the audio tracks of ${s.title} were not extracted`)); break; }
        const e = newSrc(id, "track", tr.path, r.title);
        Object.assign(e, { rowId: r.id, srcK: s.k, over: ov });
        if (P.trackState === "idle" || P.trackState === "none") P.trackState = "loading";
        e.ready.then(() => {
          if (dead || P.src.get(id) !== e) return;
          if (e.state !== "on") return failSource(s, e.error);
          if ([...P.src.values()].some((x) => x.kind === "track" && x.state === "on")) P.trackState = "on";
          applyRate();
          output(true);
          P.ed?.sync("audio");
          tl((h) => h.refresh());
        });
      }
    }
  }
  function failSource(s, err) {
    if (s.trackFail) return;
    s.trackFail = true;
    console.warn("Glint: a project's clip plays the video's own sound in the preview; its separate tracks did not load.", s.title, err);
    for (const e of srcEls(s.k)) { dropSrc(e); P.src.delete(e.id); }
    output(true);
  }
  function loadTracks() {
    if (VS) return syncTrackEls();
    if (P.trackState !== "idle" || !P.model) return;
    if (singlePending) return;
    const rows = P.model.audio.filter((r) => r.kind === "track");
    if (!rows.length) { P.trackState = "none"; return; }
    P.trackState = "loading";
    const gen = ++trackGen;
    const stale = () => dead || gen !== trackGen;
    (async () => {
      let list;
      if (rows.some((r) => !r.path)) throw new Error("the clip's audio tracks were not extracted");
      list = rows.map((r) => newSrc(r.id, "track", r.path, r.title));
      const all = P.model.tracksAll || [];
      for (const r of rows) {
        const st = new Set((P.model.parts || []).map((p) => p?.over?.[r.title]).filter(Number.isInteger));
        for (const x of st) {
          const tr = all.find((y) => +y.index === x);
          if (!tr || !tr.path) continue;
          const e = newSrc(`${r.id}#${x}`, "track", tr.path, r.title);
          Object.assign(e, { rowId: r.id, over: x });
          list.push(e);
        }
      }
      await Promise.all(list.map((s) => s.ready));
      if (stale()) return;
      const bad = list.find((s) => s.state !== "on");
      if (bad) throw bad.error || new Error(`${bad.title} did not load`);
      P.trackState = "on";
      applyRate();
      output(true);
      P.ed?.sync("audio");
    })().catch((e) => {
      if (stale()) return;
      console.warn("Glint: separate audio track preview failed, using the clip's own audio instead.", e);
      for (const [id, s] of [...P.src]) if (s.kind === "track") { dropSrc(s); P.src.delete(id); }
      P.trackState = "failed";
      output(true);
      P.ed?.sync("audio");
    });
  }
  function clipPreviewPath(row) {
    if (row.clip === undefined || !Number.isFinite(row.stream)) return row.path;
    if (VS) { const s = VS.find((x) => x.clip === row.clip); const tr = s && (s.tracks || []).find((x) => x.index === row.stream); return tr?.path || row.path; }
    const tr = P.model?.audio.find((r) => r.kind === "track" && r.index === row.stream);
    return tr?.path || row.path;
  }
  function clipTrackWave(row) {
    if (row.clip === undefined || !Number.isFinite(row.stream) || !P.model) return null;
    const s = VS ? VS.find((x) => x.clip === row.clip) : null, title = s ? (s.tracks || []).find((x) => x.index === row.stream)?.title : null;
    const tr = P.model.audio.find((r) => r.kind === "track" && (s ? r.title === title : r.index === row.stream));
    const w = tr && P.waves.get(tr.id);
    if (!w || !(w.perSecond > 0)) return null;
    if (!s) return w;
    const a = Math.floor(s.start * w.perSecond), b = Math.ceil((s.start + s.duration) * w.perSecond);
    return { peaks: w.peaks.slice(a, b), perSecond: w.perSecond };
  }
  function syncRows() {
    const m = P.model;
    if (!m) return;
    const files = new Map(m.audio.filter((r) => r.kind === "file").map((r) => [r.id, r]));
    for (const [id, s] of [...P.src]) if (s.kind === "file" && !files.has(id)) { dropSrc(s); P.src.delete(id); }
    for (const [id, row] of files) {
      if (P.src.has(id)) continue;
      const path = clipPreviewPath(row);
      const soundOf = typeof GLINT_LINUX !== "undefined" && GLINT_LINUX && row.clip !== undefined && path === row.path && !(row.stream > 0) ? row.path : null;
      const s = newSrc(id, "file", path, row.title, soundOf);
      s.ready.then(() => {
        if (dead || P.src.get(id) !== s) return;
        if (s.state === "failed") flash(t("{name} cannot be played in the preview. The export still includes it.", { name: s.title }), true);
        applyRate();
        output(true);
        P.ed?.sync("audio");
      });
      const wave = P.waves.get(id) || clipTrackWave(row);
      if (wave) { P.waves.set(id, wave); tl((h) => h.setWaveform(id, wave)); }
      else {
        invoke("editor_audio_info", { path: row.path }).then((info) => {
          if (dead || P.waves.has(id) || !P.model?.audio.some((r) => r.id === id)) return;
          const w = { peaks: Array.isArray(info?.peaks) ? info.peaks : [], perSecond: +info?.per_second || 0 };
          P.waves.set(id, w);
          tl((h) => h.setWaveform(id, w));
        }).catch((e) => { if (!dead) console.warn("Glint: no waveform for the added audio file", row.path, e); });
      }
    }
  }

  const heard = (s) => P.editing && (s.kind === "file" || P.trackState === "on" || (!!VS && s.srcK !== undefined && s.state === "on"));
  function levels(now) {
    // Standing still is silent at once. In WebKitGTK about a second of an element's sound is already on its way
    // through Web Audio when the element pauses, and it plays on. The level closes that at the end of the chain, where nothing waits behind it.
    const m = ed(), master = sndRun ? (P.muted ? 0 : P.vol) * (P.ov ? P.ov.fadeGain(now) : 1) : 0;
    for (const s of P.src.values()) {
      if (s.state !== "on" || !s.a) continue;
      const row = m && heard(s) ? m.audio.find((r) => r.id === (s.rowId || s.id)) : null;
      const own = row ? emGainAt(m, row, now) * emRowFadeAt(row, now) * emTrackFadeAt(m, row, now) : 0;
      const want = own * master;
      if (own > 1.005 && !s.gain && s.cors && !s.routeTried && edLazyRoute()) { s.routeTried = true; route(s); if (s.gain) s.reseat = true; }
      if (s.gain) { if (Math.abs(s.gain.gain.value - want) > 0.001) s.gain.gain.value = want; }
      else { const vol = clamp(want, 0, 1); if (Math.abs(s.a.volume - vol) > 0.001) s.a.volume = vol; }
    }
  }
  /* Is the video really playing? Its readyState says so on Windows. In WebKitGTK (2.52) it does not: after any seek it
   * stays at 2 ("no more data") for as long as the video then plays, so the clip's own tracks, which wait for 3,
   * would stay paused. So the clock
   * is asked too: a video whose time has moved twice within a quarter second is playing. */
  let vAdv = { t: -1, at: 0, on: false }, sndRun = false, stallAt = 0;
  function vMoving() {
    const t = v.currentTime, n = performance.now();
    if (t !== vAdv.t) vAdv = { t, at: n, on: n - vAdv.at < 250 };
    else if (n - vAdv.at >= 250) vAdv.on = false;
    return vAdv.on;
  }
  function syncAudio(hard) { emHold(() => syncNow(hard)); }
  function syncNow(hard) {
    const m = ed(), src = v.currentTime, now = tlNow(), run = aft ? aft.run : !v.paused && !v.ended && (v.readyState >= 3 || vMoving());
    const endCut = !aft && !vpend && v.ended && !!m?.parts && (() => { const p = playPart(m); return !!p && (afterPart(m, p) !== null || emTail(m) > EM_EPS); })();
    const intent = !aft && (vpend ? !!vpend.play : (!v.paused && !v.ended) || endCut);
    const t1 = performance.now();
    if (run || !intent) stallAt = 0;
    else if (!stallAt) stallAt = t1;
    const ride = !run && intent && t1 - stallAt < ED_STALL_RIDE_MS;
    sndRun = run || ride;
    for (const s of P.src.values()) {
      const a = s.a;
      if (s.state !== "on" || !a) continue;
      if (ride && s.kind === "file" && !a.paused) continue;
      const row = m && heard(s) ? m.audio.find((r) => r.id === (s.rowId || s.id)) : null;
      let want = null;
      if (row) want = s.kind === "file" ? (emRowCovers(row, now, m) ? emRowFileAt(m, row, now) : null): aft ? null : s.srcK !== undefined ? (s.srcK === vk && !vpend && pieceStreamIs(m, row, s.over) ? v.currentTime : null) : pieceStreamIs(m, row, s.over) ? src : null;
      const end = Number.isFinite(a.duration) ? a.duration : Infinity;
      if (want === null || want >= end - 0.01) {
        if (!a.paused) a.pause();
        const ahead = row && s.kind === "file" && run && !a.seeking ? row.offset - now : -1;
        if (ahead > 0 && ahead <= ED_PRESEAT_S) {
          const seat = Math.min(row.trimStart + (!s.gain ? edStartLead * rateOf(s) : 0), end - 0.02);
          if (s.seatAt === undefined || Math.abs(s.seatAt - seat) > 0.004) { s.seatAt = seat; s.learnAt = 0; s.reseat = false; s.seekT0 = performance.now(); a.currentTime = seat; }
        }
        continue;
      }
      const rate = rateOf(s);
      const steer = s.kind === "file" && run && !a.paused && !a.seeking && !hard && (!s.learnAt || !s.gain) && Math.abs(a.currentTime - (s.bias || 0) - want) <= ED_STEER_MAX;
      if (steer) {
        const d = a.currentTime - (s.bias || 0) - want;
        s.nudge = Math.abs(d) < 0.015 ? 1 : 1 - clamp(Math.round(d * 50) / 100, -0.06, 0.06);
        s.reseat = s.refit = false;
      } else if (!run || a.paused || hard) s.nudge = 1;
      const playRate = rate * (s.nudge || 1);
      if (a.playbackRate !== playRate) a.playbackRate = playRate;
      // While playing, a seek aims ahead by what this element's seeks take: it lands where the video is by then. Aimed at
      // `want` itself it comes back late by that much, is over ED_DRIFT again and seeks again: stutter after every cut.
      // Linux: an element whose sound goes through Web Audio (route) reports a time about 1 s AHEAD of what is
      // heard in WebKitGTK: its time is what has been read into Web Audio's buffer. Every check would find it 1 s off and
      // seek it again, some 25 times a second per track, which crackles. So the element's own offset is
      // measured once it plays again after a seek (s.bias, 0 where the time is honest, Windows) and taken off its time.
      // A plain element (not through Web Audio: Linux) tells its time honestly: no offset to take off. What is
      // measured there instead is how far from the video it went on (`miss`), and that sets how the next start aims:
      //  - Standing, it is put where the video stands, a little ahead (edStartLead), once per place, and waits there
      //    ready. Play then only starts it: no seek, so it goes on the same way every time. (A seek at every play landed
      //    anywhere from 0.05 s early to 0.05 s late, measured against the video's own sound.)
      //  - A seek while playing (a cut, a jump) aims ahead by s.lag; "seeked" comes later than the sound really goes
      //    on, so that alone put the sound some 0.06 s before the picture: edLeadTrim takes the measured miss off.
      // Both are kept for every element and editor from then on. A miss anyone would hear is put right once.
      const plain = !s.gain;
      if (s.learnAt && run && !a.paused && !a.seeking && t1 >= s.learnAt) {
        s.learnAt = 0;
        if (!plain) s.bias = clamp(a.currentTime - want, 0, 2);
        else {
          const miss = a.currentTime - want;
          s.bias = 0;
          if (Math.abs(miss) < 0.3) {
            if (s.learnKind === "play") edStartLead = clamp(edStartLead - miss * 0.3, 0, 0.12);
            else edLeadTrim = clamp(edLeadTrim - miss * 0.3, -0.25, 0.25);
          }
          if (Math.abs(miss) > ED_LAND_MISS && Math.abs(miss) <= ED_DRIFT && !s.refit && s.kind !== "file") s.refit = s.reseat = true;
        }
      }
      if (!a.paused) s.seatAt = undefined;
      const off = Math.abs(a.currentTime - (s.bias || 0) - want);
      const inPlace = run && !a.paused && !s.reseat && off <= (s.kind === "file" ? ED_DRIFT : ED_LAND_MISS);
      const seated = run && a.paused && !a.seeking && !s.reseat && s.seatAt !== undefined && Math.abs(a.currentTime - want) < 0.05;
      const fresh = (hard && !inPlace) || (run && a.paused && !seated);
      if (plain && !run) {
        const seat = Math.min(want + edStartLead * rate, end - 0.02);
        const standing = aft ? !aft.run : v.paused || v.ended;
        if (standing && (s.seatAt === undefined || Math.abs(s.seatAt - seat) > 0.004)) { s.seatAt = seat; s.learnAt = 0; s.reseat = false; s.seekT0 = t1; a.currentTime = seat; }
      } else if (plain && run && a.paused && !hard && !a.seeking && Math.abs(a.currentTime - (want + edStartLead * rate)) < 0.1) {
        s.refit = false;
        s.learnKind = "play";
        s.learnAt = t1 + 400;
      } else if (!steer && (fresh || s.reseat || (!a.seeking && !s.learnAt && Math.abs(a.currentTime - (s.bias || 0) - want) > ED_DRIFT))) {
        const lead = run ? clamp(((s.lag || 0) / 1000) * rate + (plain ? edLeadTrim : 0), 0, 0.3) : 0;
        if (fresh) s.refit = false;
        s.seekT0 = t1;
        s.reseat = false;
        s.learnKind = "seek";
        s.learnAt = t1 + 400;
        a.currentTime = Math.min(want + lead, end - 0.02);
      }
      if (run && a.paused) a.play().catch((e) => console.warn(`Glint: could not play ${s.title} in the preview`, e));
      else if (!run && !a.paused) a.pause();
    }
    levels(now);
  }
  function pieceStreamIs(m, row, over) {
    const o = m && m.parts && playSrc !== null ? m.parts[playSrc]?.over : null;
    const want = o && Number.isInteger(o[row.title]) ? o[row.title] : null;
    return (over ?? null) === want;
  }
  function drift() {
    const want = P.editing && P.src.size > 0 && playing() && !dead;
    if (want && !driftTimer) driftTimer = setInterval(() => emHold(() => syncAudio(false)), 300);
    else if (!want && driftTimer) { clearInterval(driftTimer); driftTimer = 0; }
  }
  function output(hard = false) {
    v.muted = (P.editing && (VS ? srcSoundOn(vk) : P.trackState === "on")) || P.muted;
    v.volume = P.vol;
    w.muted = true;
    syncAudio(hard);
    drift();
  }
  P.output = output;

  const tlRate = () => clamp(P.viewSpeed * (ed() ? P.model.speed || 1 : 1), 0.0625, 16);
  const pieceSp = () => { const m = pm(), p = m && !aft ? playPart(m) : null; return !p ? 1 : p.vel ? Math.round(emPartRate(p, vNow()) * 50) / 50 : p.speed || 1; };
  const vidRate = () => clamp(tlRate() * pieceSp(), 0.0625, 16);
  const rateOf = (s) => (s.kind === "file" ? tlRate() : vidRate());
  P.tlRate = tlRate;
  function applyRate() {
    aftRebase();
    const r = vidRate();
    if (v.defaultPlaybackRate !== r) v.defaultPlaybackRate = r;
    if (v.playbackRate !== r) v.playbackRate = r;
    for (const s of P.src.values()) if (s.a) { const x = rateOf(s), y = x * (s.nudge || 1); if (s.a.defaultPlaybackRate !== x) s.a.defaultPlaybackRate = x; if (s.a.playbackRate !== y) s.a.playbackRate = y; }
  }
  let shownCss = "", shownExp = "", shownBlank = false, shownSeg = -1;
  function applyColor() {
    const m = ed(), now = lookNow();
    const col = m ? emColorAt(m, now) : ED_NO_COLOR;
    const picH = edCol(col, "glow") > 0.004 ? shownPicH() : 0;
    const css = edFilterCss(col, picH), exp = String(Math.round((1 / (col.gamma || 1)) * 10000) / 10000);
    const fxCss = P.fx ? P.fx.css(now) : "";
    const fade = m ? emPieceFadeAt(m, now) : 1, fadeCss = fade < 0.999 ? `opacity(${Math.round(fade * 1000) / 1000})` : "";
    const cssFx = fxCss ? `${css && css !== "none" ? `${css} ` : ""}${fxCss}` : css;
    const cssAll = fadeCss ? `${cssFx && cssFx !== "none" ? `${cssFx} ` : ""}${fadeCss}` : cssFx;
    if (cssAll !== shownCss) { shownCss = cssAll; v.style.filter = cssAll; }
    if (exp !== shownExp) {
      shownExp = exp;
      for (const f of $$("#e-gamma feFuncR, #e-gamma feFuncG, #e-gamma feFuncB", root)) f.setAttribute("exponent", exp);
    }
    const frz = frzNow(m, now);
    if (frz) frzShow(frz);
    const blank = (!!aft && !frz) || (!!m && emBlankAt(m, now));
    if (blank !== shownBlank) { shownBlank = blank; box.classList.toggle("e-blank", blank); }
    if (box.classList.contains("e-after") !== (!!aft && !frz)) box.classList.toggle("e-after", !!aft && !frz);
    const gone = VS && aft && m && now < m.duration - EM_EPS && emGapAt(m, now) < 0 ? VS[emSourceAt(VS, emToSrc(m, now))] : null;
    const goneText = gone?.missing ? t("Clip missing: {title}", { title: gone.title || "?" }) : "";
    if (VS && missTag.textContent !== goneText) { missTag.textContent = goneText; missTag.hidden = !goneText; }
    const seg = m ? emSegmentAt(m, now) : -1;
    if (seg !== shownSeg) { shownSeg = seg; P.ed?.playheadSeg?.(); }
    P.cv?.paint(now);
    P.zm?.paint(now);
    P.ov?.paint(now);
    P.fx?.paint(now);
  }
  P.applyColor = applyColor;
  P.lookTime = () => lookNow();

  function shownPicH() {
    const view = box.querySelector(".cv-view");
    if (view && !view.hidden && view.clientHeight) return view.clientHeight;
    const w = v.clientWidth, h = v.clientHeight, vw = v.videoWidth, vh = v.videoHeight;
    return vw > 0 && vh > 0 && w > 0 ? Math.min(h, (w * vh) / vw) : h || 720;
  }
  const barLen = () => { const m = ed(); return m ? emSrcToOut(m, emEnd(m)) || 1 : dur(); };
  const toBar = (sec) => { const m = ed(); return m ? emSrcToOut(m, sec) : sec; };
  const fromBar = (x) => { const m = ed(); return m ? emOutToSrc(m, x) : x; };
  const barSpeed = () => (ed() ? P.model.speed || 1 : 1);
  const pct = (x) => `${clamp((x / barLen()) * 100, 0, 100)}%`;

  function guard(now) {
    const m = ed();
    if (!m || drag) return;
    if (aft) {
      if (!aft.run) return;
      if (now < m.duration - EM_EPS) {
        const p = emPlayable(m, now);
        if (p !== null && noVid(m, now) && Math.abs(p - now) < 1e-3) return;
        if (p !== null) { go(p, true); return; }
      } else if (now < emEnd(m)) return;
      if (P.loopAgain()) go(emPlayable(m, 0) ?? 0, true);
      else { aft = { at: Math.min(now, Math.max(m.duration, emEnd(m))), run: false, t0: performance.now() }; state(); syncAudio(false); drift(); }
      return;
    }
    if (v.paused || v.seeking) return;
    const cur = m.parts && !vpend ? playPart(m) : null;
    if (cur && vNow() < cur.src - Math.max(2 * frameStep(), 0.05)) { setTl(now); return; }
    const past = pastPart(m);
    const p = past ? afterPart(m, past) : emPlayable(m, now);
    if (p === null) {
      const kept = emKept(m);
      if (!kept.length) return;
      if (emTail(m) > EM_EPS) { setAft(m.duration, true); state(); syncAudio(true); drift(); return; }
      if (P.loopAgain()) setTl(kept[0].start);
      else { v.pause(); const last = kept[kept.length - 1]; setTl(Math.max(last.start, last.end - frame)); }
    } else if (past) {
      const fresh = shownFrame && shownFrame.el === v && performance.now() - shownFrame.at < 200;
      if (!fresh || vNow() >= past.src + past.len * (past.speed || 1) + 3 * frameStep()) jumpTo(p);
    } else if (p > now + 0.001) setTl(p);
  }

  /* ----- how often the page around the picture is redrawn while playing -----
   * Where the window is drawn without the graphics card (Linux with an NVIDIA card: plat.rs turns WebKitGTK's GPU
   * drawing off), every change on the page is painted again by the processor, and the cost goes with the AREA that
   * holds everything that changed. The picture alone is cheap. With the seek bar, the clock, the timeline's playhead
   * and its timecode moving too, that area is most of the window: measured in WebKitGTK with that drawing, 31 pictures
   * a second in the editor, against 109 with those parts left alone.
   *
   * So the player measures it. Screen refreshes on which those parts were written ("ui") are compared with the ones
   * on which only the picture changed ("plain"): where the ui ones take clearly longer, the parts are written ten
   * times a second while playing (ED_PACE_SLOW_MS) and the pictures between them stay cheap. Where they cost the same
   * (WebView2, WebKitGTK drawing with the GPU) they are written on every refresh. Standing still, seeking
   * and dragging always write at once. `uiDue(ts)` answers for one screen refresh (ts: requestAnimationFrame's time,
   * the same for every callback of a refresh, so the player and the timeline write on the same one). */
  const pace = { mode: "cal", n: 0, ts: -1, due: true, prev: 0, prevUi: true, ui: [], plain: [], uiAt: 0, calAt: 0 };
  const paceMed = (a) => { const b = a.slice().sort((x, y) => x - y); return b.length ? b[b.length >> 1] : 0; };
  function paceJudge() {
    if (pace.ui.length < ED_PACE_MIN || pace.plain.length < ED_PACE_MIN) return;
    const u = paceMed(pace.ui), p = paceMed(pace.plain);
    const slow = pace.mode === "slow" ? u > p * 1.25 && u - p > 2 : u > p * 1.5 && u - p > 4;
    pace.mode = slow ? "slow" : "full";
    pace.uiMs = Math.round(u * 10) / 10;
    pace.plainMs = Math.round(p * 10) / 10;
    pace.ui.length = pace.plain.length = 0;
    pace.calAt = pace.prev;
    pace.checks = (pace.checks || 0) + 1;
  }
  function uiDue(ts) {
    if (!Number.isFinite(ts) || !playing() || drag) { pace.prev = 0; return true; }
    if (ts === pace.ts) return pace.due;
    const dt = pace.prev ? ts - pace.prev : 0;
    if (dt > 0 && dt < 250) { const L = pace.prevUi ? pace.ui : pace.plain; L.push(dt); if (L.length > 60) L.shift(); }
    else if (dt >= 250) pace.ui.length = pace.plain.length = 0;
    pace.prev = pace.ts = ts;
    if (pace.mode === "full" && ts - pace.calAt > (pace.checks < 4 ? 1500 : ED_PACE_RECHECK_MS)) { pace.mode = "cal"; pace.ui.length = pace.plain.length = 0; }
    if (pace.mode === "cal") { pace.due = ++pace.n % 2 === 0; paceJudge(); }
    else if (pace.mode === "slow") { pace.due = ts - pace.uiAt >= clamp((pace.uiMs || 0) * 4, ED_PACE_SLOW_MS, 500); if (pace.due) paceJudge(); }
    else pace.due = true;
    if (pace.due) pace.uiAt = ts;
    pace.prevUi = pace.due;
    return pace.due;
  }
  P.uiDue = uiDue;

  const paintShown = {};
  /** What the pieces of the project work out to is worked out once for all of it. */
  function paint(ui) { emHold(() => paintNow(ui)); }
  function paintNow(ui = true) {
    if (dead) return;
    P.tl?.wake();
    if (!v.paused && !v.error) heal.seenRun = performance.now();
    if ((!playing() && !v.ended) || performance.now() - (sb?.roll || Infinity) > 500) unroll();
    guard(tlNow());
    applyRate();
    if (playing()) prepStandby(false);
    const now = tlNow(), m = ed();
    if (ui !== false) {
      const at = pct(toBar(now));
      if (at !== paintShown.at) { paintShown.at = at; el(".p-prog").style.width = at; el(".p-knob").style.left = at; }
      const end = m ? emEnd(m) : 0;
      const clock = m
        ? `${fmtClock(emSrcToOut(m, Math.min(now, end)) / barSpeed())} / ${fmtClock(emSrcToOut(m, end) / barSpeed())}`
        : `${fmtClock(now)} / ${fmtClock(dur())}`;
      if (clock !== paintShown.clock) { paintShown.clock = clock; el(".p-clock").textContent = clock; }
      if (v.buffered.length) {
        const b = v.buffered.end(v.buffered.length - 1), buf = pct(toBar(pm() ? emFromSrc(m, VS && vk >= 0 ? VS[vk].start + b : b) : b));
        if (buf !== paintShown.buf) { paintShown.buf = buf; el(".p-buf").style.width = buf; }
      }
    }
    if (P.editing) levels(now);
    applyColor();
  }
  const paintEvent = () => paint(!(pace.mode === "slow" && playing() && !drag));
  const tick = (ts) => {
    if (Number.isFinite(ts)) cutDue(ts);
    let ui = true;
    emHold(() => {
      if (P.editing) syncAudio(false);
      paint((ui = uiDue(ts)));
    });
    raf = !playing() || dead ? 0 : requestAnimationFrame(tick);
    if (!raf && !ui) paint();
  };
  const wake = () => {
    box.classList.remove("idle");
    clearTimeout(idle);
    idle = setTimeout(() => { if (playing() && !drag && !edPopClose) box.classList.add("idle"); }, 2200);
  };
  const volUI = () => {
    el('[data-p="mute"]').innerHTML = P.muted || P.vol === 0 ? PICON.mute : PICON.vol;
    el(".p-vol").value = P.muted ? 0 : P.vol;
    el(".p-vol").style.setProperty("--fill", `${Math.round((P.muted ? 0 : P.vol) * 100)}%`);
  };
  const nativeLoop = () => P.loop && !P.editing && !P.loopTimes;
  const loopUI = () => {
    const b = el('[data-p="loop"]');
    b.classList.toggle("on", P.loop);
    b.dataset.n = P.loop && P.loopTimes ? String(P.loopLeft + 1) : "";
    const key = P.editing ? edKeyText("loop") : "L";
    const what = !P.loop ? t("Loop") : P.loopTimes ? t("Loop: plays {n} times", { n: P.loopTimes }) : t("Loop: on, plays forever");
    b.setAttribute("aria-label", what);
    b.title = `${what}${key ? ` (${key})` : ""}\n${t("Right-click to choose how many times")}`;
  };
  const state = () => {
    if (dead) return;
    el('[data-p="play"]').innerHTML = playing() ? PICON.pause : PICON.play;
    el(".p-big").hidden = playing() || (!aft && v.currentTime === 0);
    loopUI();
    el('[data-p="speed"]').textContent = `${P.viewSpeed}x`;
    volUI();
    if (playing() && !raf) tick();
    wake();
  };
  const setVol = (x, unmute = true) => {
    P.vol = clamp(x, 0, 1);
    if (unmute) P.muted = false;
    try { localStorage.setItem("glint.vol", P.vol); } catch (e) { console.warn("Glint: could not save the volume", e); }
    output();
    volUI();
  };
  const setMuted = (on) => { P.muted = on; output(); volUI(); };
  P.setLoop = (on, times = P.loopTimes) => {
    P.loop = !!on;
    P.loopTimes = Math.max(0, times | 0);
    P.loopLeft = P.loopTimes ? P.loopTimes - 1 : 0;
    P.loopAt = -1e9;
    v.loop = nativeLoop();
    edSaveLoop(P.loop, P.loopTimes);
    state();
  };
  P.loopAgain = () => {
    if (!P.loop) return false;
    const now = performance.now();
    if (now - P.loopAt < 300) return P.loopLast;
    let again = true;
    if (P.loopTimes) {
      if (P.loopLeft > 0) P.loopLeft--;
      else { P.loopLeft = P.loopTimes - 1; again = false; }
    }
    P.loopAt = now;
    P.loopLast = again;
    state();
    return again;
  };
  P.loopLeft = P.loopTimes ? P.loopTimes - 1 : 0;
  v.loop = nativeLoop();

  P.toggle = () => {
    if (shuttle.rev) return shuttleOff();
    P.resumeAudio();
    if (copyHold) { copyHold = false; state(); return; }
    if (!playing() && copyWait()) { copyHold = true; copyTag.hidden = false; state(); return; }
    const aftGo = () => { aft = { at: aft.at, run: true, t0: performance.now() }; aftTick(); state(); syncAudio(true); drift(); };
    if (aft && aft.run) { aftStop(); state(); syncAudio(false); drift(); paint(); return; }
    if (vpend) { vpend.play = !vpend.play; state(); return; }
    if (!v.paused) { v.pause(); return; }
    const m = ed();
    if (m && aft) {
      const E = emEnd(m);
      if (aft.at > E + 1e-3) return;
      if (aft.at < E - Math.max(frame * 2, 0.05)) return aftGo();
      return go(emPlayable(m, 0) ?? 0, true);
    } else if (m) {
      const now = tlNow(), past = pastPart(m);
      const p = past ? afterPart(m, past) : emPlayable(m, now);
      const kept = emKept(m), end = kept.length ? kept[kept.length - 1].end : 0, tail = emTail(m) > EM_EPS;
      if (p === null && tail) { setAft(m.duration, false); return aftGo(); }
      if (p === null || (!past && !tail && now >= end - Math.max(frame * 2, 0.05))) return go(emPlayable(m, 0) ?? 0, true);
      if (past || p > now + 0.001) return go(p, true);
    } else if (v.ended) v.currentTime = 0;
    v.play().catch((e) => console.warn("Glint: play() was refused", e));
  };
  P.stop = () => {
    unroll();
    if (aft && aft.run) { aftStop(); aftTick(); }
    if (vpend) vpend.play = false;
    if (!v.paused) v.pause();
    state();
    if (P.editing) { syncAudio(false); drift(); }
  };
  P.seek = (sec, back = false, raw = false) => emHold(() => seekTo(sec, back, raw));
  function seekTo(sec, back, raw) {
    const m = ed(), run = playing(), wasAft = !!aft;
    if (m && Number.isFinite(sec) && (sec > m.duration + EM_EPS || (!back && !raw && emTail(m) > EM_EPS && emPlayable(m, clamp(sec, 0, m.duration)) === null))) {
      const E = emEnd(m), at = clamp(sec, m.duration, E + Math.max(10, E / 3));
      seekWait = null;
      clearTimeout(seekWaitTimer);
      setAft(at, run && at < E - 1e-3);
      state();
      syncAudio(true);
      drift();
      paint();
      wake();
      return;
    }
    let at = clamp(sec, 0, m ? m.duration : dur());
    if (m && !raw) at = edLand(m, at, back, frame);
    seekSoon(at, run, !!m);
    if (wasAft && !aft) state();
    paint();
    wake();
  }
  // A video dead after a decode error (see healVideo) is loaded again by the next play or seek, from where that
  // put it (setting currentTime still moves it after the error) and playing or standing as asked.
  for (const k of ["toggle", "seek"]) {
    const f = P[k];
    P[k] = (...a) => {
      if (heal.busy && k === "toggle") { heal.run = !heal.run; state(); return; }
      const was = playing() && !v.error, r = f(...a);
      if (heal.busy) { heal.at = v.currentTime; return r; }
      if (v.error) P.healIfDead({ at: v.currentTime, run: k === "toggle" ? !was : was });
      return r;
    };
  }
  let peekWant = null, peekBusy = false;
  P.peek = (sec) => {
    if (!Number.isFinite(sec)) return;
    peekWant = sec;
    if (!peekBusy) peekRun();
  };
  function peekRun() {
    const m = ed();
    if (dead || peekWant === null || !m) { peekBusy = false; peekWant = null; return; }
    const at = clamp(peekWant, 0, m.duration);
    peekWant = null;
    peekBusy = true;
    go(at, false);
    paint();
    const el = v, done = () => { peekBusy = false; if (peekWant !== null) peekRun(); };
    if (aft || vpend || !el.seeking) { setTimeout(done, 16); return; } // (not requestAnimationFrame: it waits while the window is hidden)
    let to = 0;
    const landed = () => { clearTimeout(to); el.removeEventListener("seeked", landed); done(); };
    el.addEventListener("seeked", landed);
    to = setTimeout(landed, 400);
  }
  P.time = () => tlNow();
  P.frameNow = () => {
    const m = ed();
    if (m && noVid(m, tlNow())) return null;
    if (!VS) return { id: c.id, path: null, at: v.currentTime };
    const s = vpend ? null : VS[vk];
    if (!s || s.missing || s.blank || !s.path) return null;
    return { id: s.clip || c.id, path: s.path, at: v.currentTime };
  };
  const leaveFull = () => (document.fullscreenElement ? document.exitFullscreen().catch((e) => console.warn("Glint: exitFullscreen failed", e)) : Promise.resolve());
  P.editorFull = () => (document.fullscreenElement ? leaveFull() : root.requestFullscreen().catch((e) => console.warn("Glint: fullscreen refused", e)));
  P.isEditorFull = () => document.fullscreenElement === root;
  P.videoFull = () => (document.fullscreenElement === box ? leaveFull() : box.requestFullscreen().catch((e) => console.warn("Glint: fullscreen refused", e)));
  P.isVideoFull = () => document.fullscreenElement === box;
  P.fullscreen = () => (P.editing ? P.videoFull() : document.fullscreenElement ? leaveFull() : document.getElementById("modal").requestFullscreen().catch((e) => console.warn("Glint: fullscreen refused", e)));
  P.wake = () => wake();
  // app.js's prompt (#confirm), messages (#flash) and menu, and the popups, live outside the viewer, and
  // only the fullscreen element is drawn in fullscreen: move them into it meanwhile.
  function adoptOverlays(host) {
    const home = document.getElementById("modal");
    const place = host || document.body;
    for (const node of document.querySelectorAll(".exs-dlg, .dd-list, .xf-pop, .cpk")) if (node.parentNode !== place) place.appendChild(node);
    for (const id of ["confirm", "flash", "menu"]) {
      const node = document.getElementById(id);
      if (!node) continue;
      if (host) { if (node.parentNode !== host) host.appendChild(node); }
      else if (node.parentNode === root || node.parentNode === box) {
        const before = id === "flash" ? document.getElementById("confirm") || home : home;
        if (before && !root.contains(before)) before.after(node); else document.body.appendChild(node);
      }
    }
  }
  function onFullscreen() {
    if (dead) return;
    const on = P.isEditorFull(), vid = P.isVideoFull();
    root.classList.toggle("e-full", on);
    adoptOverlays(vid ? box : document.fullscreenElement?.contains(root) ? root : null);
    const fb = el('[data-p="full"]');
    fb.innerHTML = vid ? ED_ICON_UNFULL : PICON.full;
    fb.setAttribute("aria-label", vid ? t("Leave fullscreen") : t("Fullscreen"));
    if (vid) wake();
    P.ed?.fullChanged?.(on);
    tl((h) => h.refresh());
  }
  document.addEventListener("fullscreenchange", onFullscreen);

  const metadata = () => (v.readyState >= 1 ? Promise.resolve() : new Promise((ok) => {
    const done = () => { clearTimeout(timer); v.removeEventListener("loadedmetadata", done); v.removeEventListener("error", done); ok(); };
    const timer = setTimeout(done, 5000);
    v.addEventListener("loadedmetadata", done);
    v.addEventListener("error", done);
  }));
  function ensureModel() {
    if (P.model) return Promise.resolve(P.model);
    modelJob ||= (async () => {
      await metadata();
      if (VS) return virtualModel();
      if (!P.draft) return singleModel();
      let tracks;
      try {
        tracks = await invoke("editor_audio_tracks", { id: c.id });
        if (!Array.isArray(tracks)) throw new Error("editor_audio_tracks did not return a list");
      } catch (e) {
        console.warn("Glint: editor_audio_tracks failed; the rows can still be edited, the preview uses the clip's own audio.", e);
        tracks = edFallbackTracks(c);
      }
      if (dead) return null;
      const m = emNew(dur(), tracks);
      m.tracksAll = tracks.map((x) => ({ index: x.index, title: x.title, path: x.path || "" }));
      m.clipId = c.id;
      m.inDesktop = Array.isArray(c.in_desktop) ? c.in_desktop.slice() : [];
      m.clipGame = c.game || "";
      m.clipTitle = c.title || "";
      m.clipPath = c.path || "";
      let restored = false;
      if (P.draft && typeof projRestore === "function") {
        try { restored = await projRestore(c, m); } catch (e) { console.warn("Glint: the project's saved edit could not be restored; it opens as it is.", e); restored = false; }
        if (dead) return null;
      }
      if (!restored) {
        emSetMarks(m, edMarksLoad(c.id));
        if (c.kind === "joined" && Array.isArray(c.joins) && c.joins.length) {
          const starts = [0, ...c.joins], names = Array.isArray(c.join_names) ? c.join_names : [];
          emSetParts(m, starts, starts.map((_, i) => (typeof names[i] === "string" && names[i].trim()) || t("Clip {n}", { n: i + 1 })));
        }
      }
      P.model = m;
      if (P.draft && typeof projModelReady === "function") projModelReady(P, restored);
      return P.model;
    })();
    return modelJob;
  }
  P.whenModel = ensureModel;
  let singlePending = false;
  function singleModel() {
    const m = emNew(dur(), []);
    m.clipTitle = c.title || "";
    m.clipPath = c.path || "";
    m.clipId = c.id;
    m.rowsMode = "roles";
    m.inDesktop = Array.isArray(c.in_desktop) ? c.in_desktop.slice() : [];
    emSetMarks(m, edMarksLoad(c.id));
    if (c.kind === "joined" && Array.isArray(c.joins) && c.joins.length) {
      const starts = [0, ...c.joins], names = Array.isArray(c.join_names) ? c.join_names : [];
      emSetParts(m, starts, starts.map((_, i) => (typeof names[i] === "string" && names[i].trim()) || t("Clip {n}", { n: i + 1 })));
    }
    P.model = m;
    singlePending = true;
    const gen = loadGen, stale = () => dead || gen !== loadGen || P.model !== m;
    invoke("editor_audio_tracks", { id: c.id }).then((tracks) => {
      if (!Array.isArray(tracks)) throw new Error("editor_audio_tracks did not return a list");
      return tracks;
    }).catch((e) => {
      console.warn("Glint: editor_audio_tracks failed; the rows can still be edited, the preview uses the clip's own audio.", e);
      return edFallbackTracks(c);
    }).then((tracks) => {
      if (stale()) return;
      if (typeof emSetKnownGames === "function") emSetKnownGames([...new Set((S.clips || []).map((x) => x.game).filter(Boolean))]);
      const shape = emNewRoles(dur(), tracks, c.game || ""), n = m.removed.length;
      m.tracksAll = shape.tracksAll;
      m.clipGame = shape.clipGame;
      const ids = new Set(m.audio.map((r) => r.id));
      const rows = shape.audio.filter((r) => !ids.has(r.id)).map((r) => ({ ...r, gains: Array(n).fill(1) }));
      m.audio = [...m.audio.filter((r) => r.kind === "track"), ...rows, ...m.audio.filter((r) => r.kind !== "track")];
      m.tracks0 = shape.tracks0;
      const fix = (json) => { try { const o = JSON.parse(json); if (!Array.isArray(o.audio) || !Array.isArray(o.removed)) return json; const have = new Set(o.audio.map((r) => r.id)); o.audio = [...rows.filter((r) => !have.has(r.id)).map((r) => ({ ...r, gains: Array(o.removed.length).fill(1) })), ...o.audio]; return JSON.stringify(o); } catch { return json; } };
      m.undo = m.undo.map(fix);
      m.redo = m.redo.map(fix);
      const kept = edKeptEdits.has(c.id) && !emChanged(m) && emStateLoad(m, edKeptEdits.get(c.id));
      if (kept) edKeptEdits.delete(c.id);
      singlePending = false;
      P.trackState = "idle";
      loadTracks();
      tl((h) => h.refresh());
      for (const [id, wave] of P.waves) if (rows.some((r) => r.id === id)) tl((h) => h.setWaveform(id, wave));
      P.edSync(kept ? "load" : "tracks");
      checkGameApart();
    });
    return P.model;
  }
  async function sourceTracks(list) {
    await Promise.all(list.map(async (s) => {
      if (s.missing || s.blank) { s.tracks = []; s.tracksAll = []; return; }
      try {
        const tr = await invoke("editor_audio_tracks", { id: s.clip });
        if (!Array.isArray(tr)) throw new Error("editor_audio_tracks did not return a list");
        s.tracksAll = tr;
        s.tracks = emShownTracks(tr);
        s.inDesktop = S.clips.find((c) => c.id === s.clip)?.in_desktop || [];
      } catch (e) {
        console.warn("Glint: editor_audio_tracks failed for a project's clip; its rows play the video's own sound.", s.title, e);
        s.tracksAll = edFallbackTracks(s);
        s.tracks = emShownTracks(s.tracksAll);
      }
    }));
  }
  function pieceFile(info) {
    if (!VS || !info) return info;
    const { k, local } = emProjToFile(VS, info.off + Math.min(info.len, 0.001)), s = VS[k];
    return { ...info, path: s.path, off: Math.max(0, local - Math.min(info.len, 0.001)), mlen: s.duration, title: s.title, width: s.width, height: s.height };
  }
  P.pieceFile = pieceFile;
  function titleRows(m, titles) {
    const n = m.removed.length, ids = new Set(m.audio.map((r) => r.id)), gone = new Set(emTracksGone(m).map((x) => x.title));
    const fresh = (k) => { let id = `t${k}`, j = 1; while (ids.has(id)) id = `t${k}_${j++}`; ids.add(id); return id; };
    m.audio = [
      ...titles.filter((title) => !gone.has(title)).map((title) => m.audio.find((r) => r.kind === "track" && r.title === title) || { id: fresh(titles.indexOf(title)), kind: "track", index: titles.indexOf(title), title, path: "", volume: 1, muted: false, gains: Array(n).fill(1) }),
      ...m.audio.filter((r) => r.kind !== "track"),
    ];
    for (const r of m.audio) if (r.kind === "track") r.index = titles.indexOf(r.title);
    if (emRowsMode(m) === "roles") for (const r of m.audio) if (r.kind === "track") r.role = emRoleOfName(r.title) || "other";
    m.tracks0 = titles.map((title, k) => ({ index: k, title }));
    m.trackTitles = titles.slice();
  }
  let loadGen = 0;
  P.tracksPending = () => !!VS && VS.some((s) => !s.missing && !Array.isArray(s.tracks));
  async function savedRows() {
    if (!P.draft) return { titles: [], mode: null };
    let text = null;
    try {
      if (typeof projCarry !== "undefined" && projCarry && projCarry.id === c.id) text = projCarry.state;
      else if (typeof projCache !== "undefined" && projCache.has(c.id)) text = projCache.get(c.id);
      else text = await invoke("project_state", { id: c.id });
      if (text == null || text === "") return { titles: [], mode: null };
      const s = typeof text === "string" ? JSON.parse(text) : text;
      const rows = (Array.isArray(s?.audio) ? s.audio : []).filter((r) => r && r.kind === "track" && typeof r.title === "string");
      const gone = (Array.isArray(s?.gone) ? s.gone : []).filter((x) => typeof x === "string");
      return { titles: [...new Set([...rows.slice().sort((a, b) => (+a.index || 0) - (+b.index || 0)).map((r) => r.title), ...gone])], mode: s?.rows_mode === "roles" ? "roles" : "titles" };
    } catch { return { titles: [], mode: null }; }
  }
  function roleTitles(known, have) {
    const rows = emRoleRows(known).rows.map((x) => x.title);
    const all = [...new Set([...(have || []), ...rows])];
    const roles = EM_ROLES.map((r) => r[1]);
    return [...roles.filter((x) => all.includes(x)), ...all.filter((x) => !roles.includes(x))];
  }
  function sourceGames() {
    const lib = typeof S !== "undefined" && Array.isArray(S.clips) ? S.clips : [];
    if (typeof emSetKnownGames === "function") emSetKnownGames([...new Set(lib.map((x) => x.game).filter(Boolean))]);
    for (const s of VS || []) if (!s.game) s.game = lib.find((x) => x.id === s.clip)?.game || "";
  }
  function grownTitles(m) {
    const have = Array.isArray(m.trackTitles) ? m.trackTitles.slice() : [];
    if (emRowsMode(m) === "roles") return roleTitles(VS.filter((s) => Array.isArray(s.tracksAll)), have);
    for (const x of emTrackTitles(VS.map((s) => s.tracks || []))) if (!have.includes(x)) have.push(x);
    return have;
  }
  function rowsIntoHistory(m) {
    const tracks = m.audio.filter((r) => r.kind === "track");
    const fix = (json) => {
      try {
        const o = JSON.parse(json);
        if (!Array.isArray(o.audio) || !Array.isArray(o.removed)) return json;
        if ((o.rm || "titles") !== emRowsMode(m)) return json;
        if (Array.isArray(o.tt)) o.tt = m.trackTitles.slice();
        const known = new Set(o.audio.filter((r) => r.kind === "track").map((r) => r.title));
        const gone = new Set(emTracksGone({ tracks0: o.t0, audio: o.audio }).map((x) => x.title));
        if (Array.isArray(o.t0)) o.t0 = m.tracks0;
        const add = tracks.filter((r) => !known.has(r.title) && !gone.has(r.title)).map((r) => ({ ...r, volume: 1, muted: false, gains: Array(o.removed.length).fill(1) }));
        const tr = [...o.audio.filter((r) => r.kind === "track"), ...add];
        for (const r of tr) { const k = m.trackTitles.indexOf(r.title); if (k >= 0) r.index = k; }
        o.audio = [...tr, ...o.audio.filter((r) => r.kind !== "track")];
        return JSON.stringify(o);
      } catch { return json; }
    };
    m.undo = m.undo.map(fix);
    m.redo = m.redo.map(fix);
  }
  function byNearness(list) {
    const m = P.model;
    let at = 0;
    try { at = m ? emToSrc(m, tlNow()) : 0; } catch { at = 0; }
    const dist = (s) => (at < s.start ? s.start - at : at > s.start + s.duration ? at - s.start - s.duration : 0);
    return list.slice().sort((a, b) => dist(a) - dist(b));
  }
  const bgQ = [];
  let bgBusy = 0;
  const BG_ORDER = { tracks: 0, waves: 1, thumbs: 2 };
  function bgAdd(kind, s, fn, stale) { bgQ.push({ kind, s, fn, stale }); bgPump(); }
  function bgPump() {
    while (bgBusy < 3) {
      for (let i = bgQ.length - 1; i >= 0; i--) if (bgQ[i].stale()) bgQ.splice(i, 1);
      if (!bgQ.length) return;
      const rank = new Map(byNearness(VS).map((s, i) => [s, i]));
      const key = (x) => { const r = rank.get(x.s) ?? 1e6; return [r === 0 ? 0 : BG_ORDER[x.kind], r, BG_ORDER[x.kind]]; };
      let best = 0;
      for (let i = 1; i < bgQ.length; i++) { const a = key(bgQ[i]), b = key(bgQ[best]); if (a[0] < b[0] || (a[0] === b[0] && (a[1] < b[1] || (a[1] === b[1] && a[2] < b[2])))) best = i; }
      const task = bgQ.splice(best, 1)[0];
      bgBusy++;
      Promise.resolve().then(task.fn).catch((e) => { if (!task.stale()) console.warn("Glint: a project's clip did not load its extras", task.s.title, e); })
        .finally(() => { bgBusy--; bgPump(); });
    }
  }
  function loadSourceTracks(list) {
    const gen = loadGen, m = P.model, stale = () => dead || gen !== loadGen || P.model !== m;
    for (const s of list) {
      if (s.missing || Array.isArray(s.tracks)) continue;
      bgAdd("tracks", s, async () => {
        await sourceTracks([s]);
        if (stale()) return;
        const titles = grownTitles(m);
        if (titles.length !== (m.trackTitles || []).length) {
          titleRows(m, titles);
          rowsIntoHistory(m);
          tl((h) => h.refresh());
          P.edSync("tracks");
        }
        syncTrackEls();
        waveOf(s, m, stale);
      }, stale);
    }
    syncTrackEls();
  }
  async function virtualModel() {
    const known = VS.every((s) => s.missing || Array.isArray(s.tracks));
    const saved = await savedRows();
    if (dead) return null;
    const mode = saved.mode || "roles";
    sourceGames();
    const titles = mode === "roles"
      ? roleTitles(known ? VS.filter((s) => !s.missing) : [], saved.titles)
      : known ? emTrackTitles(VS.map((s) => s.tracks || [])) : saved.titles;
    const m = emNew(dur(), []);
    m.rowsMode = mode;
    m.clipTitle = (VS.length === 1 && !VS[0]?.inner?.length && (VS[0]?.blank ? t("Blank canvas") : VS[0]?.title)) || c.title || "";
    m.virtual = true;
    m.sources = VS;
    titleRows(m, titles);
    let restored = false;
    if (P.draft && typeof projRestore === "function") {
      try { restored = await projRestore(c, m); } catch (e) { console.warn("Glint: the project's saved edit could not be restored; it opens as it is.", e); restored = false; }
      if (dead) return null;
    }
    for (const row of m.audio) if (row.kind === "file" && row.clip) row.path = VS.find((x) => x.clip === row.clip)?.path || row.path;
    const cut = edPieceStarts(VS);
    if (!restored && cut.starts.length > 1) emSetParts(m, cut.starts, cut.titles);
    if (!restored && VS.length === 1 && VS[0]?.blank) { m.source = m.duration; m.parts = [{ src: -1, len: m.duration, title: "", gap: true }]; }
    m.bounds = cut.starts;
    if (!Array.isArray(m.trackTitles) || !m.trackTitles.length) m.trackTitles = titles.slice();
    P.model = m;
    if (P.draft && typeof projModelReady === "function") projModelReady(P, restored);
    queueMicrotask(() => { if (!dead && P.model === m) loadSourceTracks(VS); });
    return P.model;
  }
  P.addSources = async (next, opt) => {
    const m = P.model;
    if (!VS || !m || !next || !Array.isArray(next.sources) || next.sources.length <= VS.length) return false;
    const fresh = next.sources.slice(VS.length).map((s, j) => ({ ...s, k: VS.length + j, start: +s.start || 0, duration: +s.duration || 0 }));
    if (dead || P.model !== m) return false;
    VS.push(...fresh);
    sourceGames();
    c.sources = next.sources;
    c.duration = +next.duration || VS.reduce((n, s) => n + s.duration, 0);
    c.size = +next.size || 0;
    c.joins = next.joins;
    c.join_names = next.join_names;
    const end = VS[VS.length - 1].start + VS[VS.length - 1].duration, cut = edPieceStarts(fresh);
    if (opt && opt.noParts) emAddSources(m, end, VS[0].title); else emAddParts(m, cut.starts, cut.titles, end, VS[0].title);
    m.bounds = edPieceStarts(VS).starts;
    titleRows(m, grownTitles(m));
    rowsIntoHistory(m);
    loadSourceTracks(fresh);
    extrasAsked = false;
    fetchExtras();
    joinWaves(m);
    tl((h) => h.refresh());
    P.edSync("add");
    return true;
  };
  P.whenTracks = async (ms) => {
    const t0 = performance.now();
    while (!dead && (singlePending || (VS && P.tracksPending()))) { if (performance.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, 100)); }
    return !dead;
  };
  P.whenTracks.ready = () => !singlePending && !(VS && P.tracksPending());
  const rowsReady =() => !!P.model && !singlePending && !(VS && P.tracksPending()) && (!!VS || Array.isArray(P.model.tracksAll));
  let rowsMemo = { key: "", res: null };
  function rowsPreview() {
    const m = P.model;
    if (!rowsReady() || emRowsMode(m) === "roles") return null;
    const key = emState(m);
    if (rowsMemo.key === key) return rowsMemo.res;
    rowsMemo = { key, res: rowsPreview0(m) };
    return rowsMemo.res;
  }
  function rowsPreview0(m) {
    const copy = { ...JSON.parse(JSON.stringify({ ...m, sources: null, undo: [], redo: [] })), sources: m.sources, undo: [], redo: [] };
    const res = emSimplifyRows(copy);
    if (!res) return null;
    const same = res.after === res.before && JSON.stringify(copy.audio.filter((r) => r.kind === "track").map((r) => [r.index, r.gains])) === JSON.stringify(m.audio.filter((r) => r.kind === "track").map((r) => [r.index, r.gains]));
    return same ? null : res;
  }
  function rowsChanged() {
    for (const [id, s] of [...P.src]) if (s.kind === "track") { dropSrc(s); P.src.delete(id); }
    P.trackState = "idle";
    if (VS) { for (const s of VS) delete s.trackFail; syncTrackEls(); joinWaves(P.model); }
    else { loadTracks(); for (const [id, wave] of P.waves) if (P.model.audio.some((r) => r.id === id)) tl((h) => h.setWaveform(id, wave)); }
    tl((h) => h.refresh());
    P.edSync("rows");
    output(true);
  }
  P.simplifyRows = () => {
    const m = P.model;
    if (!rowsReady() || emRowsMode(m) === "roles") return false;
    emSnapshot(m);
    const res = emSimplifyRows(m);
    if (!res) { m.undo.pop(); return false; }
    rowsChanged();
    rowsOfferDone();
    flash(t("{before} audio rows are now {after}.", { before: res.before, after: res.after }) + (res.mixesDropped ? " " + t("Mixes that doubled the sound are left out.") : ""));
    return true;
  };
  P.everyTrack = (on) => {
    const m = P.model;
    if (!rowsReady() || (emRowsMode(m) === "titles") === !!on) return false;
    if (!on) return P.simplifyRows();
    emSnapshot(m);
    const res = emEveryTrack(m);
    if (!res) { m.undo.pop(); return false; }
    rowsChanged();
    return true;
  };
  const rowsOfferKey = () => `glint.rowsOffer.${c.id}`;
  function rowsOfferDone() { try { localStorage.setItem(rowsOfferKey(), "1"); } catch {} }
  P.rowsInfo = () => {
    if (!P.model) return { mode: "titles", ready: false, offer: null };
    let dismissed = false;
    try { dismissed = localStorage.getItem(rowsOfferKey()) === "1"; } catch { dismissed = false; }
    const pv = !dismissed ? rowsPreview() : null;
    return { mode: emRowsMode(P.model), ready: rowsReady(), offer: pv ? { before: pv.before, after: pv.after, mixes: pv.mixesDropped } : null };
  };
  P.rowsOfferDismiss = () => { rowsOfferDone(); tl((h) => h.refresh()); };
  P.marksSync = () => { saveMarks(); tl((h) => h.refresh()); };
  const saveMarks = () => {
    const m = P.model;
    if (m) edMarksSave(c.id, emMarkList(m));
    if (P.draft && typeof projDirty === "function") projDirty(P, "marks");
  };

  const tlFailHtml = () => `<div class="e-tl-fail">${esc(t("The timeline did not load. Speed, color, export and the I and O keys still work."))}</div>`;
  function mountTl() {
    const host = el(".e-tl");
    if (P.tl || !host) return;
    host.textContent = "";
    try {
      P.tl = mountTimeline(host, {
        model: P.model,
        get title() { return c.title; },
        game: c.game,
        getTime: () => tlNow(),
        uiDue: (ts) => uiDue(ts),
        onSeek: (sec, exact) => P.seek(sec, false, !!exact),
        onTrimPeek: (r, side, speed) => P.peek(emTrimPeek(r, side, speed, frame).at),
        onChange: (what) => { if (what === "undo" || what === "redo") saveMarks(); P.edSync(what); },
        onMarks: () => saveMarks(),
        onSelect: (sel, sels) => {
          P.sel = sel || null;
          P.sels = Array.isArray(sels) ? sels.filter((s) => s && Number.isInteger(s.seg)) : P.sel ? [P.sel] : [];
          if (P.sels.length) P.ov?.tlSelected();
          P.ed?.selChanged?.();
          P.vel?.sync("sel");
        },
        onAddAudio: () => edPickAudio(),
        onCommand: (name) => {
          if (name === "shortcuts") P.openKeys();
          else if (name === "fullscreen") P.editorFull();
          else if (ED_KEYS.some((k) => k.cmd === name)) P.command(name);
          else console.warn("Glint: unknown timeline command", name);
        },
        canPaste: () => !!edCopyGet(),
        keyText: edKeyText,
        onOverlayPick: (id) => { try { P.ov?.select?.(id); } catch (e) { console.error("Glint: ov.select failed", e); } },
        onOverlaySels: () => { try { P.ov?.selsChanged?.(); } catch (e) { console.error("Glint: ov.selsChanged failed", e); } },
        ovApi: () => P.ov || null,
        fxApi: () => P.fx || null,
        onTransition: (at, x, y) => P.xf?.pick?.(at, x, y),
        canPieceUp: () => typeof medFromPiece === "function",
        pieceUp: (info, m) => {
          const id = typeof medFromPiece === "function" ? medFromPiece(P, pieceFile(info), m) : null;
          const it = id && m ? (m.overlays || []).find((o) => o.id === id) : null;
          if (it) it.fin = it.fout = Math.round(Math.min(0.3, (it.to - it.from) / 4) * 100) / 100;
          return id;
        },
        missingAt: (src) => (VS ? (vMissing(src) ? VS[emSourceAt(VS, src)].title || "?" : null) : null),
        soundLoading: () => !!VS && (P.tracksPending() || bgQ.some((x) => x.kind !== "thumbs") || bgBusy > 0),
        cvApi: () => P.cv || null,
        rowsInfo: () => P.rowsInfo(),
        rowsApi: { simplify: () => P.simplifyRows(), everyTrack: (on) => P.everyTrack(on), dismiss: () => P.rowsOfferDismiss() },
      });
    } catch (e) {
      console.error("Glint: mountTimeline failed", e);
      P.tl = null;
      host.innerHTML = tlFailHtml();
      return;
    }
    if (P.thumbs) tl((h) => h.setThumbs(P.thumbs));
    for (const [id, wave] of P.waves) if (P.model.audio.some((r) => r.id === id)) tl((h) => h.setWaveform(id, wave));
  }
  function dropTimeline() {
    const h = P.tl;
    P.tl = null;
    P.sel = null;
    P.sels = [];
    if (h) { try { h.destroy(); } catch (e) { console.error("Glint: timeline destroy failed", e); } }
    const host = el(".e-tl");
    if (host) host.textContent = "";
  }
  function checkGameApart() {
    const mm = P.model, d = mm && emTrackRow(mm, "Desktop"), g = mm && emTrackRow(mm, "Game");
    if (dead || !d || !g || mm.gameApart || !P.waves.has(d.id) || !P.waves.has(g.id)) return false;
    const loudest = (row) => { let top = 0; for (const p of P.waves.get(row.id)?.peaks || []) if (p > top) top = p; return top; };
    if (!(loudest(d) < 0.01 && loudest(g) > 0.03)) return false;
    mm.gameApart = true;
    P.edSync("volume");
    return true;
  }
  P.checkGameApart = checkGameApart;
  function fetchExtras() {
    if (extrasAsked) return;
    extrasAsked = true;
    if (VS) return fetchExtrasVirtual();
    invoke("editor_waveforms", { id: c.id }).then((list) => {
      if (dead) return;
      if (!Array.isArray(list)) throw new Error("editor_waveforms did not return a list");
      for (const w of list) {
        const id = "t" + w.index, wave = { peaks: Array.isArray(w.peaks) ? w.peaks : [], perSecond: +w.per_second || 0 };
        P.waves.set(id, wave);
        if (P.model?.audio.some((r) => r.id === id)) tl((h) => h.setWaveform(id, wave));
      }
      checkGameApart();
    }).catch((e) => { if (!dead) console.warn("Glint: editor_waveforms failed; the audio rows show no waveform.", e); });
    invoke("editor_thumbs", { id: c.id, count: ED_THUMBS }).then((paths) => {
      if (dead) return;
      if (!Array.isArray(paths)) throw new Error("editor_thumbs did not return a list");
      P.thumbs = paths.map(fileSrc);
      tl((h) => h.setThumbs(P.thumbs));
    }).catch((e) => { if (!dead) console.warn("Glint: editor_thumbs failed; the video row shows no film strip.", e); });
  }

  const srcWaves = new Map();
  /** Kept while the project is open: a clip that is added changes nothing for the others. */
  const srcThumbs = new Map();
  const waveAsked = new Set();
  function joinWaves(m) {
    if (dead || P.model !== m) return;
    const total = dur(), lists = [...srcWaves.values()].flat();
    const rates = lists.map((w) => +w?.per_second || 0).filter((x) => x > 0), ps = rates.length ? Math.max(...rates) : 50;
    for (const row of m.audio.filter((r) => r.kind === "track")) {
      const parts = VS.map((s) => {
        const tr = srcTrackOf(s, row, null);
        const w = tr && (srcWaves.get(s.k) || []).find((x) => x.index === tr.index);
        return { start: s.start, duration: s.duration, peaks: w && Array.isArray(w.peaks) ? w.peaks : null, ps: +w?.per_second || 0 };
      });
      const wave = { peaks: emJoinPeaks(parts, total, ps), perSecond: ps };
      P.waves.set(row.id, wave);
      tl((h) => h.setWaveform(row.id, wave));
    }
  }
  let joinTimer = 0;
  /** Each time the sound of the whole project is put together, so clips that arrive one after another share it. */
  function joinSoon(m) { joinTimer ||= setTimeout(() => { joinTimer = 0; joinWaves(m); }, 120); }
  function waveOf(s, m, stale) {
    if (!extrasAsked || s.missing || s.blank || !Array.isArray(s.tracks) || waveAsked.has(s.k)) return;
    waveAsked.add(s.k);
    bgAdd("waves", s, async () => {
      const list = await invoke("editor_waveforms", { id: s.clip });
      if (stale()) return;
      srcWaves.set(s.k, Array.isArray(list) ? list : []);
      joinSoon(m);
    }, stale);
  }
  function fetchExtrasVirtual() {
    const gen = loadGen, m = P.model, stale = () => dead || gen !== loadGen || P.model !== m;
    for (const s of VS) waveOf(s, m, stale);
    const tg = ++thumbGen, tStale = () => stale() || tg !== thumbGen;
    const list = VS.slice(), total = dur();
    // Until its own pictures are made, a clip shows the one it has in the library.
    const show = () => {
      const lib = new Map((S.clips || []).map((x) => [x.id, x.thumb]));
      P.thumbs = list.map((s) => { const one = !s.missing && !s.blank && (lib.get(s.clip) || s.thumb); return { at: s.start, len: s.duration, urls: srcThumbs.get(s.clip)?.urls || (one ? [fileSrc(one)] : []) }; });
      tl((h) => h.setThumbs(P.thumbs));
    };
    show();
    for (const s of list) {
      const count = edThumbCount(s.duration, total);
      if (s.missing || s.blank || srcThumbs.get(s.clip)?.count === count) continue;
      bgAdd("thumbs", s, async () => {
        const p = await invoke("editor_thumbs", { id: s.clip, count }).catch(() => null);
        if (!tStale() && Array.isArray(p)) { srcThumbs.set(s.clip, { count, urls: p.map(fileSrc) }); show(); }
      }, tStale);
    }
  }
  let thumbGen = 0;
  P.selection = () => {
    let sel = P.sel, sels = P.sels;
    if (P.tl) {
      try { if (typeof P.tl.selection === "function") sel = P.tl.selection() ?? null; } catch (e) { console.error("Glint: timeline selection() failed", e); }
      try { if (typeof P.tl.selections === "function") { const x = P.tl.selections(); if (Array.isArray(x)) sels = x; } } catch (e) { console.error("Glint: timeline selections() failed", e); }
    }
    sels = Array.isArray(sels) ? sels.filter((s) => s && Number.isInteger(s.seg)) : [];
    if (!sels.length && sel && Number.isInteger(sel.seg)) sels = [sel];
    return { sel: sel || null, sels };
  };

  P.edSync = (what) => {
    if (dead) return;
    const em0 = ed();
    emHoldStill(em0, () => {
      pendingCut = null;
      unroll();
      if (em0) {
        const now = tlNow();
        if (!aft && noVid(em0, now)) setAft(now, playing());
        else if (aft && now < em0.duration - EM_EPS && !noVid(em0, now)) goFree(now, playing());
        else if (!aft && !vpend && em0.parts && !noVid(em0, now) && Math.abs(emToSrc(em0, now) - vNow()) > 0.05) goFree(edLand(em0, now, false, frame), playing());
        else if (!aft && vpend && !seekWait && em0.parts && !noVid(em0, now)) {
          const at = edLand(em0, now, false, frame), src = emToSrc(em0, at);
          if (fileOf(src).k !== vpend.k || Math.abs(src - vNow()) > 0.05) go(at, playing());
        }
      }
      syncRows();
      applyRate();
      applyColor();
      output(["load", "undo", "redo", "file", "order"].includes(what));
      paint();
      P.ed?.sync(what);
      P.cv?.sync(what);
      P.zm?.sync(what);
      P.ov?.sync(what);
      P.fx?.sync(what);
      P.vel?.sync(what);
      P.xf?.sync(what);
    });
    P.plug?.sync(what);
    if (P.draft && typeof projDirty === "function") projDirty(P, what);
  };
  P.edit = (what, fn, failMsg) => {
    const m = P.model;
    if (!m) return false;
    const before = emState(m), undo = m.undo.slice(), redo = m.redo.slice();
    emSnapshot(m);
    fn(m);
    if (emState(m) === before) {
      m.undo = undo;
      m.redo = redo;
      if (failMsg) flash(failMsg);
      return false;
    }
    tl((h) => h.refresh());
    P.edSync(what);
    return true;
  };
  P.addFileRow = (info, at) => {
    const m = P.model;
    emSnapshot(m);
    const row = emAddFile(m, info, Number.isFinite(at) ? at : tlNow());
    const wave = { peaks: Array.isArray(info.peaks) ? info.peaks : [], perSecond: +info.per_second || 0 };
    P.waves.set(row.id, wave);
    syncRows();
    tl((h) => h.refresh());
    tl((h) => h.setWaveform(row.id, wave));
    P.edSync("file");
    return row;
  };

  const clipCtx = () => ({ id: c.id, clip: VS || c.draft ? "" : c.id, sources: VS });
  P.copyEdit = (all) => {
    const m = P.model;
    if (!m) return false;
    let pick;
    if (all) pick = { pieces: "all", files: "all", overlays: "all", marks: true, all: true };
    else {
      let sels = [], ovs = [];
      try { sels = P.tl?.selections?.() || P.selection().sels; ovs = P.tl?.overlaySelections?.() || []; } catch (e) { console.error("Glint: the timeline's selection could not be read", e); }
      const L = emPieceList(m), segs = emSegments(m), pieces = new Set(), files = new Set();
      for (const s of sels) {
        const row = s.row === "video" ? null : emRow(m, s.row);
        if (row && row.kind === "file") { files.add(row.id); continue; }
        const sg = segs[s.seg];
        if (!sg) continue;
        const i = emPieceAt(m, (sg.start + sg.end) / 2);
        if (i >= 0 && L[i] && !L[i].gap) pieces.add(i);
      }
      if (pieces.size) for (const o of m.overlays || []) if (!ovs.includes(o.id) && [...pieces].some((i) => o.from >= L[i].at - 1e-6 && o.to <= L[i].at + L[i].len + 1e-6)) ovs.push(o.id);
      pick = { pieces: [...pieces], files: [...files], overlays: ovs, marks: pieces.size > 0 };
    }
    let copy = null;
    try { copy = emClipCopy(m, pick, clipCtx()); } catch (e) { console.error("Glint: copy failed", e); }
    if (!copy) { flash(all ? t("Nothing on the timeline to copy") : t("Select something on the timeline to copy")); return false; }
    edCopySet(copy);
    flash(t("Copied {what}", { what: edCopyWhat(emClipCount(copy)) }));
    return true;
  };
  P.pasteEdit = async () => {
    const m = P.model, copy = edCopyGet();
    if (!m) return false;
    if (!copy) { flash(t("Nothing to paste. Copy something first (Ctrl+C).")); return false; }
    const at = tlNow();
    let ctx = clipCtx(), missing = 0;
    const need = emClipNeeds(copy, ctx);
    if (need.length && VS && c.virtual && typeof projAddForPaste === "function") {
      const have = new Set((S.clips || []).filter((x) => !x.draft).map((x) => x.id)), add = need.filter((id) => have.has(id));
      missing = need.length - add.length;
      if (add.length) {
        let next = null;
        try { next = await projAddForPaste(c.id, add); } catch (e) { console.error("Glint: adding the copied clips failed", e); }
        if (dead || P.model !== m) return false;
        if (next) {
          let took = false;
          try { took = !!(await P.addSources(next, { noParts: true })); } catch (e) { console.error("Glint: the editor could not take the copied clips", e); }
          if (dead || P.model !== m) return false;
          if (!took) { flash(t("The copied clips could not be added to this project"), true); return false; }
          ctx = clipCtx();
        }
      }
    }
    let res = null;
    P.edit("paste", (mm) => { res = emClipPaste(mm, copy, at, ctx); });
    if (!res) return false;
    const put = res.pieces + res.files + res.overlays + res.marks;
    if (!put) { flash(VS ? t("The copied clips are not in your library any more, so nothing could be pasted") : t("Clips from another clip or project can only be pasted into a project"), true); return false; }
    syncRows();
    let msg = t("Pasted {what}", { what: edCopyWhat(res) });
    if (res.skipped) msg += " " + (VS ? t("{n} pieces were left out: their clips are not in your library any more.", { n: res.skipped }) : t("{n} pieces were left out: footage of another clip can only be pasted into a project.", { n: res.skipped }));
    else if (missing) msg += " " + t("Some copied clips are not in your library any more.");
    flash(msg, res.skipped > 0);
    return true;
  };
  P.setEdit = (on) => {
    on = !!on;
    if (on !== P.editing) {
      P.editing = on;
      root.classList.toggle("editing", on);
      glintReadableNew();
      if (on) P.nvStop?.(); else setTimeout(() => P.nvStart?.(), 0);
      v.loop = nativeLoop();
      if (!on && aft) { aft = null; state(); }
      if (on) v.pause();
      else { edPopClose?.(); dropTimeline(); }
      w.pause();
      sb = null;
      pendingCut = null;
      if (document.fullscreenElement) leaveFull();
      P.cv?.setEdit(on);
      P.ov?.setEdit(on);
      P.fx?.setEdit(on);
      P.vel?.setEdit(on);
      P.xf?.setEdit(on);
      applyRate();
      applyColor();
      output(true);
      paint();
      P.onEdit?.(on);
    }
    if (!on) return Promise.resolve(null);
    return ensureModel().then((m) => {
      if (!m || dead || !P.editing) return m;
      mountTl();
      loadTracks();
      fetchExtras();
      P.edSync("load");
      return m;
    }).catch((e) => {
      console.error("Glint: the editor could not start", e);
      fail(e);
      return null;
    });
  };
  P.openKeys = () => edOpenKeys(root);

  function trimEndPeek(at) {
    const m = P.model;
    const p = m && emPieceList(m).find((q) => !q.gap && Math.abs(q.at + q.len - at) < 0.02);
    if (p) P.peek(emTrimPeek(p, "end", p.speed, frame).at);
  }
  const shuttle = { rev: 0, raf: 0, last: 0 };
  function shuttleOff() { if (shuttle.raf) cancelAnimationFrame(shuttle.raf); shuttle.raf = 0; shuttle.rev = 0; }
  function shuttleTick(ts) {
    shuttle.raf = 0;
    if (!shuttle.rev || !P.editing) return shuttleOff();
    const dt = (ts - shuttle.last) / 1000;
    if (dt >= 0.066) {
      shuttle.last = ts;
      const to = tlNow() - Math.min(0.5, dt) * shuttle.rev;
      if (to <= 0) { P.seek(0, true); return shuttleOff(); }
      P.seek(to, true);
    }
    shuttle.raf = requestAnimationFrame(shuttleTick);
  }
  function shuttleCmd(cmd) {
    const next = (x) => (x >= 4 ? 4 : x >= 2 ? 4 : x >= 1 ? 2 : 1);
    if (cmd === "shuttleBack") {
      const rate = next(shuttle.rev);
      P.stop();
      shuttle.rev = rate;
      shuttle.last = performance.now();
      if (!shuttle.raf) shuttle.raf = requestAnimationFrame(shuttleTick);
      flash(t("Backwards {x}x", { x: rate }));
      return;
    }
    const wasRev = shuttle.rev > 0;
    shuttleOff();
    if (cmd === "shuttleStop") { P.stop(); if (P.viewSpeed !== 1) { P.viewSpeed = 1; applyRate(); state(); } return; }
    const going = !wasRev && P.playing();
    P.viewSpeed = going ? next(P.viewSpeed) : 1;
    applyRate();
    state();
    if (!going) P.toggle();
    if (P.viewSpeed !== 1) flash(t("{x}x", { x: P.viewSpeed }));
  }
  P.command = (cmd) => {
    const now = tlNow();
    if (cmd === "shuttleBack" || cmd === "shuttleStop" || cmd === "shuttleFwd") return shuttleCmd(cmd);
    if (shuttle.rev && (cmd === "play" || cmd === "framePrev" || cmd === "frameNext" || cmd === "home" || cmd === "end")) { shuttleOff(); if (cmd === "play") return; }
    if ((cmd === "remove" || cmd === "escape") && !edPopClose && (P.cv?.command(cmd) || P.ov?.command(cmd))) return;
    if (cmd === "duplicate") { if (!edPopClose) P.ov?.command(cmd); return; }
    switch (cmd) {
      case "play": return P.toggle();
      case "back5": return P.seek(now - edSeekStep(), true);
      case "fwd5": return P.seek(now + edSeekStep());
      case "back1": return P.seek(now - 1, true);
      case "fwd1": return P.seek(now + 1);
      case "framePrev": P.stop(); return P.seek(now - frame, true);
      case "frameNext": P.stop(); return P.seek(now + frame);
      case "home": return P.seek(0);
      case "end": return P.seek(P.model ? Math.max(P.model.duration, emEnd(P.model)) : dur(), true);
      case "loop": return P.setLoop(!P.loop);
      case "fullscreen": return P.editorFull();
      case "zoomIn": return tl((h) => h.zoom(ED_ZOOM_STEP));
      case "zoomOut": return tl((h) => h.zoom(1 / ED_ZOOM_STEP));
      case "fit": return tl((h) => h.fit());
      case "export": return edExport(false);
      case "escape":
        if (edPopClose) return edPopClose();
        if (P.tl?.tool?.() === "blade") return tl((h) => h.setTool("select"));
        if (P.selection().sels.length && typeof P.tl?.run === "function") {
          try { if (P.tl.run("clearSel")) return; } catch (e) { console.error("Glint: timeline run(clearSel) failed", e); }
        }
        return P.setEdit(false);
    }
    const m = P.model;
    if (!m) return flash(t("The editor is still loading"));
    if (ED_TL_CMDS.has(cmd) && typeof P.tl?.run === "function") {
      const { sel: before, sels } = P.selection(), marksBefore = (m.marks || []).length;
      let ok, threw = false;
      try { ok = !!P.tl.run(cmd); } catch (e) { threw = true; console.error(`Glint: timeline run(${cmd}) failed, using the editor's own code`, e); }
      if (!threw) {
        if (ok) {
          if (cmd === "trimEnd") trimEndPeek(now);
          if (cmd === "mark" || cmd === "markAdd") flash((m.marks || []).length > marksBefore ? t("Marker added") : t("Marker removed"));
          if (cmd === "louder" || cmd === "quieter") {
            const sel = P.selection().sel || before, row = sel && sel.row !== "video" ? emRow(P.model, sel.row) : null;
            if (row && row.kind === "file") flash(t("Level {pct}%", { pct: Math.round((row.muted ? 0 : row.volume) * 100) }));
            else if (row && Number.isInteger(sel.seg) && sel.seg < row.gains.length) flash(t("Level {pct}%", { pct: Math.round(row.gains[sel.seg] * 100) }));
          }
          return;
        }
        if (cmd === "split") return flash(t("Too close to a cut point to split here"));
        if (cmd === "freeze") return flash(t("No video under the playhead to freeze"));
        if (cmd === "trimStart" || cmd === "trimEnd") return edTrimRefused(m, cmd, now) ? flash(t("Nothing would be left to keep")) : undefined;
        if (cmd === "markAdd") return flash(t("There is a marker here already"));
        if (cmd === "markNext") return flash(t("No marker after the playhead"));
        if (cmd === "markPrev") return flash(t("No marker before the playhead"));
        if ((cmd === "remove" || cmd === "blank") && !sels.length) return flash(t("Select a segment on the timeline first"));
        if (cmd === "remove") return flash(t("At least one part of the clip has to stay"));
        if (["mute", "louder", "quieter", "solo"].includes(cmd) && !sels.some((s) => s.row !== "video")) return flash(t("Select an audio segment on the timeline first"));
        return;
      }
    }
    switch (cmd) {
      case "cutPrev": {
        const pts = [0, ...m.cuts].filter((x) => x < now - 0.02);
        return P.seek(pts.length ? pts[pts.length - 1] : 0, false, true);
      }
      case "cutNext": {
        const pts = [...m.cuts, m.duration].filter((x) => x > now + 0.02);
        return P.seek(Math.min(pts.length ? pts[0] : m.duration, dur() - frame), false, true);
      }
      case "mark": case "markAdd": {
        const i = emMarkNear(m, now, EM_MARK_GAP);
        if (i >= 0 && cmd === "markAdd") return flash(t("There is a marker here already"));
        emSnapshot(m);
        if (i >= 0) emRemoveMark(m, i); else emAddMark(m, now);
        saveMarks();
        return flash(i >= 0 ? t("Marker removed") : t("Marker added"));
      }
      case "markNext": case "markPrev": {
        const at = cmd === "markNext" ? emNextMark(m, now) : emPrevMark(m, now);
        if (at === null) return flash(cmd === "markNext" ? t("No marker after the playhead") : t("No marker before the playhead"));
        return P.seek(at, false, true);
      }
      case "split": return P.edit("split", (mm) => emSplit(mm, now), t("Too close to a cut point to split here"));
      case "freeze": return P.edit("freeze", (mm) => emInsertFreeze(mm, now, EM_FREEZE_LEN) >= 0, t("No video under the playhead to freeze"));
      case "trimStart": case "trimEnd":
        if (edTrimRefused(m, cmd, now)) return flash(t("Nothing would be left to keep"));
        if (!P.edit("trim", (mm) => (cmd === "trimStart" ? emSetTrimStart(mm, now, true) : emSetTrimEnd(mm, now, true)))) return false;
        if (cmd === "trimEnd") trimEndPeek(now);
        return true;
      case "copy": return P.copyEdit(false);
      case "copyAll": return P.copyEdit(true);
      case "paste": return P.pasteEdit();
      case "undo": if (emUndo(m)) { tl((h) => h.refresh()); saveMarks(); P.edSync("undo"); } else flash(t("Nothing to undo")); return;
      case "redo": if (emRedo(m)) { tl((h) => h.refresh()); saveMarks(); P.edSync("redo"); } else flash(t("Nothing to redo")); return;
    }
    if (cmd === "selectAll" || cmd === "clearSel") return;
    if (!ED_TL_CMDS.has(cmd)) return;
    const { sel } = P.selection();
    const seg = sel && Number.isInteger(sel.seg) ? sel.seg : -1;
    if (cmd === "remove" || cmd === "blank") {
      if (seg < 0 || seg >= m.removed.length) return flash(t("Select a segment on the timeline first"));
      if (cmd === "blank") return P.edit("blank", (mm) => emSetBlank(mm, seg, !mm.blank[seg]));
      const off = !m.removed[seg];
      return P.edit(off ? "cut" : "restore", (mm) => emSetRemoved(mm, seg, off), t("At least one part of the clip has to stay"));
    }
    if (sel?.row === "video") return;
    const row = sel ? m.audio.find((r) => r.id === sel.row) : null;
    if (!row || seg < 0 || seg >= row.gains.length) return flash(t("Select an audio segment on the timeline first"));
    const g = row.gains[seg];
    if (cmd === "mute") return P.edit("mute", (mm) => emSetGain(mm, row.id, seg, g > 0.005 ? 0 : 1));
    if (cmd === "solo") return P.edit("solo", (mm) => emSolo(mm, row.id, seg), t("Solo needs at least two audio tracks"));
    const next = clamp(Math.round((g + (cmd === "louder" ? ED_GAIN_STEP : -ED_GAIN_STEP)) * 100) / 100, 0, EM_MAX_GAIN);
    if (P.edit("gain", (mm) => emSetGain(mm, row.id, seg, next))) flash(t("Level {pct}%", { pct: Math.round(next * 100) }));
  };

  P.destroy = () => {
    dead = true;
    shuttleOff();
    window.removeEventListener("glint-preview", onCopy);
    P.nvStop?.();
    window.removeEventListener("resize", barStale);
    document.removeEventListener("fullscreenchange", barStale);
    loadGen++;
    bgQ.length = 0;
    if (P.editing || VS) { try { invoke("editor_prep_cancel").catch((e) => console.warn("Glint: editor_prep_cancel failed", e)); } catch (e) { console.warn("Glint: editor_prep_cancel failed", e); } }
    edPopClose?.();
    edLookHook = null;
    if (typeof exsUnmount === "function") exsUnmount();
    try { P.cv?.destroy(); } catch (e) { console.error("Glint: canvas destroy failed", e); }
    try { P.zm?.destroy(); } catch (e) { console.error("Glint: zoom destroy failed", e); }
    try { P.fx?.destroy(); } catch (e) { console.error("Glint: effects destroy failed", e); }
    try { P.xf?.destroy(); } catch (e) { console.error("Glint: crossfade destroy failed", e); }
    try { P.vel?.destroy(); } catch (e) { console.error("Glint: velocity destroy failed", e); }
    try { P.ov?.destroy?.(); } catch (e) { console.error("Glint: overlays destroy failed", e); }
    try { P.plug?.destroy(); } catch (e) { console.error("Glint: plugin sections destroy failed", e); }
    clearTimeout(vpendTimer);
    clearInterval(aftTimer);
    aftTimer = 0;
    swapFns.length = 0;
    cancelAnimationFrame(raf);
    raf = 0;
    clearTimeout(idle);
    clearInterval(driftTimer);
    driftTimer = 0;
    dropTimeline();
    for (const s of P.src.values()) dropSrc(s);
    P.src.clear();
    if (P.ctx) P.ctx.close().catch((e) => console.warn("Glint: AudioContext close failed", e));
    P.ctx = false;
    P.model = null;
    P.waves.clear();
    P.thumbs = null;
    document.removeEventListener("fullscreenchange", onFullscreen);
    adoptOverlays(false);
    if (document.fullscreenElement && !(edKeepFull && document.fullscreenElement.id === "modal")) document.exitFullscreen().catch((e) => console.warn("Glint: exitFullscreen failed", e));
    for (const x of vids) { x.pause(); x.removeAttribute("src"); x.load(); }
  };
  P.key = (e) => {
    if (P.editing) {
      const hit = edKeyFind(e);
      if (!hit || hit.combo.ctrl) return false;
      if (!(e.repeat && hit.entry.once)) P.command(hit.entry.cmd);
      return true;
    }
    switch (e.code) {
      case "Space": case "KeyK": P.toggle(); break;
      case "ArrowLeft": P.seek(v.currentTime - (e.shiftKey ? 1 : edSeekStep())); break;
      case "ArrowRight": P.seek(v.currentTime + (e.shiftKey ? 1 : edSeekStep())); break;
      case "Comma": v.pause(); P.seek(v.currentTime - frame); break;
      case "Period": v.pause(); P.seek(v.currentTime + frame); break;
      case "ArrowUp": setVol(P.vol + 0.05); break;
      case "ArrowDown": setVol(P.vol - 0.05, false); break;
      case "KeyM": setMuted(!P.muted); break;
      case "KeyF": P.fullscreen(); break;
      case "KeyL": P.setLoop(!P.loop); break;
      case "Home": P.seek(0); break;
      case "End": P.seek(dur()); break;
      case "PageUp": viewerAction("prev"); break;
      case "PageDown": viewerAction("next"); break;
      default: return false;
    }
    return true;
  };

  const onShown = (x, fn) => (e) => { if (x === v) fn(e); };
  for (const x of vids) {
    for (const ev of ["play", "pause", "ended", "loadedmetadata"]) x.addEventListener(ev, onShown(x, state));
    for (const ev of ["timeupdate", "progress"]) x.addEventListener(ev, onShown(x, paintEvent));
    for (const ev of ["seeked", "loadedmetadata", "pause", "ended"]) x.addEventListener(ev, onShown(x, () => paint()));
    for (const ev of ["play", "playing", "pause", "waiting", "seeked", "ended", "ratechange"]) {
      x.addEventListener(ev, onShown(x, (e) => {
        if (!P.editing || dead) return;
        if (e.type === "seeked" && v.seeking) return;
        syncAudio(e.type === "play" || e.type === "seeked");
        drift();
      }));
    }
    x.addEventListener("ended", onShown(x, () => {
      if (P.editing || dead || !P.loop || v.loop) return;
      if (P.loopAgain()) { v.currentTime = 0; v.play().catch((e) => console.warn("Glint: play() was refused", e)); }
    }));
    x.addEventListener("ended", onShown(x, () => {
      if (!P.editing || !P.model || dead) return;
      const past = P.model.parts ? playPart(P.model) : null, next = past ? afterPart(P.model, past) : null;
      if (aft) return;
      if (next !== null) { if (!noVid(P.model, next) && swapTo(next, P.model, true)) return; return go(next, true); }
      if (emTail(P.model) > EM_EPS) { setAft(P.model.duration, true); state(); syncAudio(true); drift(); return; }
      if (P.loopAgain()) go(emPlayable(P.model, 0) ?? 0, true);
    }));
    x.addEventListener("click", P.toggle);
    x.addEventListener("dblclick", P.fullscreen);
  }
  box.addEventListener("mousemove", wake);
  box.addEventListener("mousedown", (e) => { if (e.target.closest("button")) e.preventDefault(); });
  el(".p-vol").addEventListener("input", (e) => setVol(+e.target.value));
  el(".p-vol").addEventListener("change", (e) => e.target.blur());
  const onPicture = (e) => e.target === box;
  box.addEventListener("dblclick", (e) => { if (onPicture(e)) P.fullscreen(); });
  box.addEventListener("click", (e) => {
    if (onPicture(e)) return P.toggle();
    const b = e.target.closest("[data-p]");
    if (!b) return;
    switch (b.dataset.p) {
      case "play": P.toggle(); break;
      case "back": P.seek(tlNow() - edSeekStep(), true); break;
      case "fwd": P.seek(tlNow() + edSeekStep()); break;
      case "mute": setMuted(!P.muted); break;
      case "speed":
        if (b.classList.contains("open")) { edPopClose?.(); break; }
        edOpenPop({ anchor: b, host: box, value: P.viewSpeed, above: true, onPick: (s) => { P.viewSpeed = s; applyRate(); state(); } });
        wake();
        break;
      case "loop": P.setLoop(!P.loop); break;
      case "full": P.fullscreen(); break;
    }
  });

  const paintStep = () => {
    const n = edSeekStep(), hint = t("Right-click to change the step");
    for (const [p, text] of [["back", t("Back {n} seconds", { n })], ["fwd", t("Forward {n} seconds", { n })]]) {
      const b = el(`[data-p="${p}"]`);
      b.setAttribute("aria-label", text);
      b.title = `${text}\n${hint}`;
    }
  };
  paintStep();
  box.addEventListener("contextmenu", (e) => {
    const b = e.target.closest('[data-p="back"], [data-p="fwd"], [data-p="loop"]');
    if (!b) return;
    e.preventDefault();
    e.stopPropagation();
    if (b.classList.contains("open")) { edPopClose?.(); return; }
    if (b.dataset.p === "loop") {
      const label = (n) => (n < 0 ? t("Off") : n === 0 ? t("Forever") : t("{n} times", { n }));
      edOpenPop({ anchor: b, host: box, value: P.loop ? P.loopTimes : -1, above: true, items: ED_LOOP_TIMES, label, onPick: (n) => P.setLoop(n >= 0, Math.max(0, n)) });
      wake();
      return;
    }
    edOpenPop({ anchor: b, host: box, value: edSeekStep(), above: true, items: ED_SEEK_STEPS, label: (s) => t("{n}s", { n: s }), onPick: (s) => { edSetSeekStep(s); paintStep(); } });
    wake();
  });

  let barBox = null, barE = null, barRaf = 0;
  const barRect = () => (barBox ||= bar.getBoundingClientRect());
  const barAt = (e) => { const r = barRect(); return clamp((e.clientX - r.left) / r.width, 0, 1) * barLen(); };
  const barFlush = () => {
    cancelAnimationFrame(barRaf);
    barRaf = 0;
    const e = barE;
    barE = null;
    if (e && drag && !dead) P.seek(fromBar(barAt(e)));
  };
  bar.addEventListener("pointerenter", () => { barBox = null; });
  const barStale = () => { barBox = null; };
  window.addEventListener("resize", barStale);
  document.addEventListener("fullscreenchange", barStale);
  bar.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    bar.setPointerCapture(e.pointerId);
    drag = true;
    bar.classList.add("drag");
    barBox = null;
    barE = null;
    P.seek(fromBar(barAt(e)));
  });
  bar.addEventListener("pointermove", (e) => {
    const tip = el(".p-tip"), r = barRect();
    tip.hidden = false;
    tip.textContent = fmtDurMs(barAt(e) / barSpeed());
    tip.style.left = `${clamp(e.clientX - r.left, 24, r.width - 24)}px`;
    if (drag) { barE = e; if (!barRaf) barRaf = requestAnimationFrame(() => { barRaf = 0; barFlush(); }); }
  });
  bar.addEventListener("pointerleave", () => { if (!drag) el(".p-tip").hidden = true; });
  const dropDrag = () => { barFlush(); drag = false; bar.classList.remove("drag"); el(".p-tip").hidden = true; wake(); };
  bar.addEventListener("pointerup", dropDrag);
  bar.addEventListener("pointercancel", dropDrag);

  const NV = { want: false, on: false, timer: 0, ro: null, raf: 0, sound: false };
  const nvRect = () => { const r = box.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, dpr: window.devicePixelRatio || 1 }; };
  const nvHole = () => {
    const r = box.getBoundingClientRect(), W = innerWidth, H = innerHeight;
    const k = document.fullscreenElement ? 0 : 11;
    const [x, y, w, h] = [r.left, r.top, r.width, r.height].map((n) => Math.round(n * 100) / 100);
    const arc = (tx, ty) => (k ? `A${k} ${k} 0 0 1 ${tx} ${ty}` : "");
    const hole = `M${x + k} ${y}H${x + w}V${y + h}H${x + k}${arc(x, y + h - k)}V${y + k}${arc(x + k, y)}Z`;
    document.documentElement.style.setProperty("--nv-clip", `path(evenodd, "M0 0H${W}V${H}H0Z ${hole}")`);
  };
  const nvSync = (hard) => {
    if (!NV.want) return;
    invoke("nv_sync", { t: v.currentTime || 0, playing: !v.paused && !v.ended, rate: v.playbackRate || 1, hard }).catch((e) => console.warn("Glint: nv_sync failed", e));
  };
  const nvPlace = () => {
    if (!NV.want || NV.raf) return;
    NV.raf = requestAnimationFrame(() => {
      NV.raf = 0;
      if (!NV.want) return;
      if (NV.on) nvHole();
      invoke("nv_rect", nvRect()).catch((e) => console.warn("Glint: nv_rect failed", e));
    });
  };
  const nvStop = () => {
    if (!NV.want) return;
    NV.want = NV.on = false;
    clearInterval(NV.timer);
    cancelAnimationFrame(NV.raf);
    NV.raf = 0;
    NV.ro?.disconnect();
    window.removeEventListener("resize", nvPlace);
    document.removeEventListener("fullscreenchange", nvPlace);
    if (edNv.player === P) edNv.player = null;
    document.documentElement.classList.remove("nv-on");
    if (NV.sound) { NV.sound = false; nvSwap(edClipUrl(c)); }
    invoke("nv_close").catch((e) => console.warn("Glint: nv_close failed", e));
  };
  const nvStart = () => {
    if (NV.want || dead || P.editing || VS || c.virtual || !c.path || !edNv.ok) return;
    NV.want = true;
    edNv.player = P;
    invoke("nv_open", { path: c.path, ...nvRect(), t: v.currentTime || 0, playing: !v.paused && !v.ended, rate: v.playbackRate || 1 }).catch((e) => {
      console.warn("Glint: GPU picture not used", e);
      edNv.ok = false;
      nvStop();
    });
    NV.timer = setInterval(() => nvSync(false), 1000);
    NV.ro = new ResizeObserver(nvPlace);
    NV.ro.observe(box);
    window.addEventListener("resize", nvPlace);
    document.addEventListener("fullscreenchange", nvPlace);
  };
  const nvSwap = (url) => {
    if (!url || v0.getAttribute("src") === url || dead) return;
    const at = v0.currentTime, paused = v0.paused, rate = v0.playbackRate;
    v0.src = url;
    v0.addEventListener("loadedmetadata", () => {
      try { if (at > 0) v0.currentTime = at; } catch {}
      v0.playbackRate = rate;
      if (!paused) v0.play().catch(() => {});
    }, { once: true });
  };
  P.nvShown = (path) => {
    if (!NV.want || dead || path !== c.path) return;
    NV.on = true;
    nvHole();
    document.documentElement.classList.add("nv-on");
    invoke("nv_sound", { path: c.path }).then((f) => { if (NV.on && !dead && v === v0) { NV.sound = true; nvSwap(fileSrc(f)); } }).catch((e) => console.warn("Glint: no sound copy, the <video> keeps its picture", e));
  };
  P.nvFailed = (path) => { if (path === c.path) { edNv.ok = false; nvStop(); } };
  for (const ev of ["play", "pause", "seeked", "ratechange", "ended"]) v0.addEventListener(ev, () => nvSync(true));
  P.nvStart = nvStart;
  P.nvStop = nvStop;
  if (edNv.ok) setTimeout(nvStart, 0);

  output();
  onCopy();
  state();
  paint();
  return P;
}

function mountEditor(root, c, P) {
  const pane = $(".v-edit", root);
  const speedBtn = $(".e-speed", pane);
  let lastExport = "", lastTarget = "";
  let colorDrag = false;
  const model = () => P.model;
  const target = () => { const m = model(), s = P.selection(); return m ? edColorTarget(m, s.sels, s.sel, P.time()) : { segs: null, shown: 0 }; };
  const color = () => P.model?.colors[target().shown] ?? ED_NO_COLOR;

  function renderTarget() {
    const box = $(".e-target", pane), m = model();
    if (!box) return;
    let html = "";
    if (m) {
      const tg = target(), n = m.colors.length;
      const line = !tg.segs || n < 2 ? t("Applies to: the whole clip")
        : tg.segs.length === 1 ? t("Applies to: segment {n} of {total}", { n: tg.segs[0] + 1, total: n })
        : t("Applies to: {n} segments", { n: tg.segs.length });
      const shown = m.colors[tg.shown], same = m.colors.every((col) => emSameColor(col, shown));
      html = `<div class="small e-target-line">${esc(line)}</div>`;
      if (!tg.segs && !same) html += `<div class="small e-note">${esc(t("The segments have different colors. The sliders show the one at the playhead."))}</div>`;
      if (n > 1) html += `<button type="button" class="btn sm e-all" data-e-act="color-all" ${same ? "disabled" : ""}>${esc(t("Apply to the whole clip"))}</button>`;
    }
    if (html === lastTarget) return;
    lastTarget = html;
    box.innerHTML = html;
  }

  const presetList = () => [...ED_PRESETS.map((p, i) => ["b" + i, p]), ...edUserPresets().map((p, i) => ["u" + i, p])];

  const pieceSp = () => { try { return (model() && P.tl?.pieceSpeed?.()) || { n: 0, speed: 1 }; } catch { return { n: 0, speed: 1 }; } };
  function renderSpeed() {
    const m = model(), ps = pieceSp(), own = ps.n > 0;
    speedBtn.disabled = !m;
    const speedText = `${own ? +ps.speed.toFixed(2) : m ? m.speed : 1}x`;
    if (speedBtn.dataset.shown !== speedText) { speedBtn.dataset.shown = speedText; speedBtn.innerHTML = `<span>${speedText}</span>${ED_CHEV}`; }
    speedBtn.setAttribute("aria-label", own ? t("Speed of the selected clip") : t("Clip speed"));
    $(".e-speed-title", pane).textContent = own ? (ps.n > 1 ? t("Speed of the {n} selected clips", { n: ps.n }) : t("Speed of the selected clip")) : t("Speed");
    const numW = $(".e-speed-numw", pane), num = $(".e-speed-num", pane);
    numW.hidden = !own;
    if (own && document.activeElement !== num) num.value = String(+ps.speed.toFixed(2));
    $(".e-speed-note", pane).textContent = m ? t("Length {len}", { len: fmtDurMs(emResultDuration(m)) }) : t("Loading…");
    renderFreeze();
  }
  function renderFreeze() {
    const m = model(), f = (() => { try { return (m && P.tl?.freezeSel?.()) || null; } catch { return null; } })();
    $(".e-freeze", pane).disabled = !m;
    const w = $(".e-freeze-lenw", pane), num = $(".e-freeze-len", pane);
    w.hidden = !f;
    $(".e-freeze-note", pane).hidden = !f;
    if (f && document.activeElement !== num) num.value = String(Math.round(f.len * 10) / 10);
  }
  $(".e-freeze-len", pane).addEventListener("change", (e) => {
    const v = +e.target.value, f = (() => { try { return P.tl?.freezeSel?.() || null; } catch { return null; } })();
    if (f && Number.isFinite(v) && v > 0) P.tl?.run?.("freezeLen", { i: f.i, len: Math.min(EM_FREEZE_MAX, Math.max(EM_MIN_SEG, v)) });
    e.target.blur();
    renderFreeze();
  });
  $(".e-speed-num", pane).addEventListener("change", (e) => {
    const v = +e.target.value;
    if (Number.isFinite(v) && v > 0) P.tl?.setPieceSpeed?.(Math.min(EM_SPEED_MAX, Math.max(EM_SPEED_MIN, v)));
    renderSpeed();
  });

  function renderColor() {
    const user = edUserPresets(), col = color(), off = model() ? "" : "disabled";
    $(".e-color", pane).innerHTML = `
      <div class="e-title">${esc(t("Color"))}</div>
      <div class="e-target"></div>
      <div class="e-look-row"><select class="field e-looks" id="e-looks" aria-label="${esc(t("Look"))}" ${off}>
        <option value="" disabled>${esc(t("Custom"))}</option>
        ${ED_PRESETS.map((p, i) => `<option value="b${i}">${esc(t(p.name))}</option>`).join("")}
        ${user.length ? `<optgroup label="">${user.map((p, i) => `<option value="u${i}" data-name="${esc(p.name)}">${esc(p.name)}</option>`).join("")}</optgroup>` : ""}
      </select></div>
      <div class="e-sliders">
        ${ED_SLIDERS.map(([k, label, min, max]) => `<label class="e-slider"><span>${esc(t(label))}</span><input type="range" min="${min}" max="${max}" step="0.01" value="${edCol(col, k)}" data-e-color="${k}" ${off}><output data-e-val="${k}">${edFmtVal(k, edCol(col, k))}</output>${k === "temperature" ? `<span class="e-ends" aria-hidden="true"><span>${esc(t("Cool"))}</span><span>${esc(t("Warm"))}</span></span>` : ""}</label>`).join("")}
      </div>
      <button type="button" class="btn sm e-save" data-e-act="preset-save" ${off}>${esc(t("Save as preset"))}</button>
      <button type="button" class="btn sm e-animate" data-e-act="color-animate" title="${esc(t("Adds a color adjustment to the timeline."))}" ${off}>${esc(t("Animate with keyframes"))}</button>`;
    lastTarget = "";
    renderTarget();
    markPreset();
  }
  function syncSliders() {
    const col = color();
    for (const k of ED_COLOR_KEYS) {
      const input = $(`[data-e-color="${k}"]`, pane);
      if (!input) continue;
      input.value = edCol(col, k);
      input.disabled = !model();
      $(`[data-e-val="${k}"]`, pane).textContent = edFmtVal(k, edCol(col, k));
    }
  }
  function markPreset() {
    const col = color();
    const hit = presetList().find(([, p]) => edSameColor(p, col))?.[0];
    const sel = $("#e-looks", pane);
    if (sel && !lookPv && sel.value !== (hit || "")) sel.value = hit || "";
    if (sel) sel.disabled = !model();
  }

  let lookPv = null;
  let lookRun = { at: -1e9, len: -1 };
  const lookSel = () => $("#e-looks", pane);
  const lookOf = (k) => presetList().find(([key]) => key === k)?.[1];
  const putColors = (m, list) => m.colors.forEach((col, i) => { for (const k of Object.keys(col)) delete col[k]; Object.assign(col, list[i]); });
  function lookPreview(k) {
    const m = model(), p = lookOf(k);
    if (!m || !p) return;
    if (!lookPv) lookPv = { orig: structuredClone(m.colors), segs: target().segs };
    putColors(m, structuredClone(lookPv.orig));
    emSetColor(m, lookPv.segs, { ...ED_LOOK_ZERO, ...p });
    P.applyColor();
    syncSliders();
  }
  function lookUnpreview(apply) {
    if (!lookPv) return;
    const m = model(), pv = lookPv;
    lookPv = null;
    if (!m) return;
    putColors(m, pv.orig);
    if (apply) { P.applyColor(); syncSliders(); markPreset(); }
  }
  function lookPick(k, run) {
    const p = lookOf(k), m = model(), segs = target().segs;
    if (!p || !m) return;
    const n0 = m.undo.length, now = performance.now();
    const merge = run && now - lookRun.at < 1500 && n0 === lookRun.len;
    if (!P.edit("color", (mm) => emSetColor(mm, segs, { ...ED_LOOK_ZERO, ...p }))) return;
    if (merge && m.undo.length > n0) m.undo.splice(n0, 1);
    lookRun = run ? { at: now, len: m.undo.length } : { at: -1e9, len: -1 };
  }
  pane.addEventListener("change", (e) => {
    if (e.target !== lookSel()) return;
    const k = e.target.value;
    lookUnpreview(false);
    lookPick(k, false);
    markPreset();
  });
  edLookHook = {
    sel: lookSel,
    key(e) {
      const keys = presetList().map(([k]) => k), cur = keys.indexOf(lookSel().value);
      const next = e.code === "ArrowDown" ? (cur < 0 ? 0 : Math.min(keys.length - 1, cur + 1)) : (cur < 0 ? keys.length - 1 : Math.max(0, cur - 1));
      if (next !== cur) { lookPick(keys[next], true); markPreset(); }
    },
    act(k) { if (k) lookPreview(k); },
    closed() { lookUnpreview(true); },
    del(name) { deletePreset(name).catch(fail); },
  };
  async function savePreset() {
    const m = model();
    if (!m) return;
    const col = { ...color() };
    const name = await askText(t("Name this color preset"), "", t("Save preset"));
    if (!name) return;
    const low = name.toLowerCase();
    if (ED_PRESETS.some((p) => p.name.toLowerCase() === low || t(p.name).toLowerCase() === low)) return flash(t("A built-in preset already has that name"), true);
    if (!Array.isArray(S.settings.color_presets)) S.settings.color_presets = [];
    const list = S.settings.color_presets;
    const p = { name, ...Object.fromEntries(ED_COLOR_KEYS.map((k) => [k, Math.round(edCol(col, k) * 1000) / 1000])) };
    const i = list.findIndex((x) => x?.name?.toLowerCase() === low);
    if (i >= 0) list[i] = p; else list.push(p);
    saveSettings();
    renderColor();
    flash(t('Saved preset "{name}"', { name }));
  }
  async function deletePreset(name) {
    if (!(await ask(t('Delete the color preset "{name}"?', { name }), t("Delete")))) return;
    const list = S.settings.color_presets;
    const i = Array.isArray(list) ? list.findIndex((x) => x?.name === name) : -1;
    if (i < 0) return;
    list.splice(i, 1);
    saveSettings();
    renderColor();
  }

  function audioNotes() {
    const m = model(), notes = [];
    if (!m) return notes;
    if (P.trackState === "loading") notes.push(t("Loading the audio tracks…"));
    if (P.trackState === "failed") notes.push(t("The separate tracks cannot be previewed, so you hear the clip's own audio. The export still uses your levels."));
    const srcs = [...P.src.values()];
    if (srcs.some((s) => s.kind === "file" && s.state === "failed")) notes.push(t("Some added audio cannot be played in the preview. The export still includes it."));
    const boosted = (s) => { const row = m.audio.find((r) => r.id === (s.rowId || s.id)); return row && (row.volume > 1.005 || row.gains.some((g) => g > 1.005)); };
    if (srcs.some((s) => s.state === "on" && !s.gain && boosted(s) && !(edLazyRoute() && s.cors && !s.routeTried))) notes.push(t("The preview plays levels above 100% at 100%. The export uses the real levels."));
    return notes;
  }

  function renderExport() {
    const m = model(), job = S.exports?.[c.id];
    const changed = !!m && (emChanged(m) || !!c.draft);
    const lines = [], dupLines = new Set(), dup = (l) => { lines.push(l); dupLines.add(l); };
    if (!m) lines.push(t("Loading the editor…"));
    else if (!emChanged(m) && c.draft) lines.push(t("Saves the clips joined, as they are."));
    else if (!changed) lines.push(t("No changes yet."));
    else {
      dup(edReplaceOn() && !c.draft ? t("The clip will be {len} long.", { len: fmtDurMs(emResultDuration(m)) }) : t("New clip, {len} long.", { len: fmtDurMs(emResultDuration(m)) }));
      dup(emIsPlainCut(m) && exsContentDefault() ? t("Quick cut, no quality loss.") : t("Re-encodes the video."));
      if (m.audio.length > 1 && emToOpts(m).audio.length) lines.push(t("The audio is mixed into one track."));
      if (m.canvas) dup(t("The picture is {w} × {h}.", { w: m.canvas.width, h: m.canvas.height }));
      else if (typeof emRotOn === "function" && emRotOn(m)) { const cm = P.clipMeta || c, r = cvPic(m, cm, P.v); dup(t("The picture is {w} × {h}.", { w: r.w, h: r.h })); }
    }
    const rep = edReplaceOn();
    const blurNote = S.blur && m ? blurFpsNote(m) : "";
    const keepPlain = edKeepPlainOn(), afterRule = typeof rlById === "function" && !!rlById(S.settings?.rules_after_export);
    const repNote = !rep ? "" : c.draft ? t("You choose which clips go to the Recycle Bin when you export.") : t("The original goes to the Recycle Bin. The export takes its name and its place.");
    const exCtx = exportCtx(m, changed, !!job, rep && !c.draft);
    const sumLines = typeof exsMount === "function" ? lines.filter((l) => !dupLines.has(l)) : lines;
    const html = `<div class="e-title">${esc(t("Export"))}</div>
      ${typeof exsMount === "function" ? `<div class="e-exp-opt" data-exs-host></div>` : ""}
      ${sumLines.length ? `<div class="small e-exp-sum">${sumLines.map(esc).join(" ")}</div>` : ""}
      ${audioNotes().map((n) => `<div class="small e-note e-note-1 e-exp-opt" title="${esc(n)}" tabindex="0">${esc(n)}</div>`).join("")}
      <label class="check e-replace e-exp-opt"><input type="checkbox" data-e-replace ${rep ? "checked" : ""} ${job ? "disabled" : ""}><span>${esc(c.draft ? t("Replace clips of the project") : t("Replace the original clip"))}</span></label>
      ${repNote ? `<div class="small e-replace-note e-exp-opt">${esc(repNote)}</div>` : ""}
      ${
        job ? (typeof projExpProgHtml === "function" ? projExpProgHtml(job, c.id) : `<div class="e-prog"><div class="small e-prog-txt">${esc(t("Exporting… {pct}%", { pct: job.pct.toFixed(0) }))}</div><div class="progress"><i style="width:${job.pct}%"></i></div></div>`)
          : typeof projExpFailHtml === "function" ? projExpFailHtml(c.id) : ""}
      <div class="e-exp-btns"><button class="btn primary wide" data-v="export" ${job || !changed ? "disabled" : ""}><span>${esc(rep && !c.draft ? t("Export and replace") : t("Export"))}</span><small data-exs-gives hidden></small></button>
      <div class="exs-worse" data-exs-worse hidden></div>
      <button class="btn wide" data-v="export-blur" title="${esc(changed ? t("Export and render with Blur") : t("Render with Blur"))}" ${job || !S.blur || !m ? "disabled" : ""}>${ICON.blur}<span>${esc(changed ? t("Export with Blur") : t("Render with Blur"))}</span></button></div>
      ${blurNote ? `<div class="small e-note e-exp-opt e-blur-fps">${esc(blurNote)}</div>` : ""}
      <div class="e-exp-opt e-exp-rules">${typeof rulesExportHtml === "function" ? rulesExportHtml(c, !!job) : ""}</div>
      ${S.blur || afterRule ? `<label class="check e-keep-plain e-exp-opt" title="${esc(keepPlain ? t("With Blur or a render rule you get two clips: the plain export and the render.") : t("With Blur or a render rule only the render stays. The plain export goes to the Recycle Bin when the render is done."))}"><input type="checkbox" data-e-keep-plain ${keepPlain ? "checked" : ""} ${job ? "disabled" : ""}><span>${esc(afterRule && !S.blur ? t("Also keep the export without the render") : t("Also keep the export without Blur"))}</span></label>` : ""}
      ${S.blur ? "" : `<div class="small e-exp-opt">${esc(t("blur-cli.exe not found. Set its path under Blur."))}</div>`}`;
    $(".e-export", pane).classList.toggle("e-exp-busy", !!job);
    if (html === lastExport) { if (typeof exsUpdate === "function") exsUpdate(exCtx); return; }
    lastExport = html;
    $(".e-export", pane).innerHTML = html;
    if (typeof exsMount === "function") exsMount($("[data-exs-host]", pane), exCtx);
  }
  function blurFpsNote(m) {
    let top = +c.fps || 0, mixed = false;
    try {
      const VS = typeof P.sources === "function" ? P.sources() : null;
      if (VS && VS.length) {
        const kept = emKept(m);
        const used = VS.filter((s) => kept.some((r) => r.start < s.start + s.duration - 1e-3 && r.end > s.start + 1e-3));
        const rates = (used.length ? used : VS).map((s) => +s.fps || 0).filter(Boolean);
        if (rates.length) { top = Math.max(...rates); mixed = Math.min(...rates) < top; }
      }
    } catch {}
    if (top <= 60) return "";
    return `${mixed ? t("Your clips are up to {fps} fps.", { fps: top }) : t("Your clips are {fps} fps.", { fps: top })} ${t("If you plan to use Blur, use Export with Blur first.")}`;
  }
  function exportCtx(m, changed, busy, replace) {
    const cm = P.clipMeta || c;
    const srcW = (cm.virtual ? cm.width : P.v?.videoWidth) || cm.width || 0, srcH = (cm.virtual ? cm.height : P.v?.videoHeight) || cm.height || 0;
    let dur = +c.duration || 0, tracks = 1, quickCut = false;
    if (m) {
      try { if (changed) dur = +emResultDuration(m) || dur; } catch {}
      try { const o = emToOpts(m); tracks = o.audio.length ? 1 : Math.max(1, (m.audio || []).filter((r) => r.kind === "track").length); } catch {}
      try { quickCut = !c.draft && emIsPlainCut(m); } catch {}
    }
    const turned = m && !m.canvas && typeof emRotOn === "function" && emRotOn(m) ? emRotSize(m.rotation, srcW, srcH) : null;
    return { id: c.id, busy, replace, canExport: !!m && changed && !busy, srcW, srcH, outW: m?.canvas ? Math.round(m.canvas.width) : turned ? turned.w : srcW, outH: m?.canvas ? Math.round(m.canvas.height) : turned ? turned.h : srcH, fps: Math.max(+c.fps || 0, ...(P.sources?.() || []).filter((s) => !s.missing && !s.blank).map((s) => +s.fps || 0)), dur: Math.round(dur * 100) / 100, srcDur: +c.duration || 0, srcBytes: +c.size || 0, tracks, quickCut };
  }
  function paintProgress() {
    const job = S.exports?.[c.id];
    const bar = $(".e-prog i", pane), txt = $(".e-prog-txt", pane);
    if (!job || !bar || !txt) return renderExport();
    bar.style.width = `${job.pct}%`;
    const line = typeof projExpText === "function" ? projExpText(job) : t("Exporting… {pct}%", { pct: job.pct.toFixed(0) });
    if (typeof chromeText === "function") chromeText(txt, line); else txt.textContent = line;
  }

  pane.addEventListener("change", (e) => {
    if (!e.target.matches?.("[data-e-keep-plain]")) return;
    edSetKeepPlain(e.target.checked);
    e.target.blur();
    renderExport();
  });
  pane.addEventListener("change", (e) => {
    if (!e.target.matches?.("[data-e-replace]")) return;
    edSetReplace(e.target.checked);
    e.target.blur();
    renderExport();
  });
  pane.addEventListener("input", (e) => {
    const d = e.target.dataset, m = model();
    if (!("eColor" in d) || !m) return;
    if (colorDrag === false) { emSnapshot(m); colorDrag = target().segs; }
    const x = +e.target.value;
    emSetColor(m, colorDrag, { [d.eColor]: x });
    P.applyColor();
    $(`[data-e-val="${d.eColor}"]`, pane).textContent = edFmtVal(d.eColor, x);
    markPreset();
    renderTarget();
    renderExport();
  });
  pane.addEventListener("change", (e) => {
    if (e.target.type !== "range") return;
    e.target.blur();
    if (colorDrag === false) return;
    colorDrag = false;
    P.refreshTimeline();
    P.edSync("color");
  });
  pane.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-e-act],.e-speed");
    if (!btn) return;
    const d = btn.dataset;
    try {
      if (d.eAct === "color-all") {
        const shown = { ...ED_LOOK_ZERO, ...color() };
        P.edit("color", (m) => emSetColor(m, null, shown));
      } else if (d.eAct === "freeze") P.command?.("freeze");
      else if (d.eAct === "preset-save") await savePreset();
      else if (d.eAct === "color-animate") {
        const adjust = pane.querySelector(".e-fx-adj");
        pane.closest(".viewer")?.__wsFxCat?.("adj");
        adjust?.scrollIntoView({ block: "nearest" });
        adjust?.querySelector('[data-fx-act="addAdj"]')?.click();
      }
      else if (btn === speedBtn && model()) {
        if (speedBtn.classList.contains("open")) return edPopClose?.();
        const ps = pieceSp();
        if (ps.n > 0) edOpenPop({ anchor: speedBtn, host: root, value: ps.speed, items: TL_SPEEDS, onPick: (s) => P.tl?.setPieceSpeed?.(s) });
        else edOpenPop({ anchor: speedBtn, host: root, value: model().speed, onPick: (s) => P.edit("speed", (m) => { m.speed = s; }) });
      }
    } catch (err) { fail(err); }
  });

  P.onEdit = (on) => { if (on) renderExport(); };

  function renderHead() {
    const full = P.isEditorFull(), fsBtn = $(".e-fsbtn", root);
    const label = full ? t("Leave fullscreen") : t("Fullscreen editor");
    fsBtn.innerHTML = full ? ED_ICON_UNFULL : PICON.full;
    fsBtn.setAttribute("aria-label", label);
    fsBtn.setAttribute("aria-pressed", String(full));
    fsBtn.title = edTip(label, "fullscreen");
    fsBtn.classList.toggle("on", full);
  }
  function colorTarget() {
    if (!model() || colorDrag !== false) return;
    syncSliders();
    markPreset();
    renderTarget();
  }

  function sync(what) {
    renderSpeed();
    if (what === "load") renderColor();
    else colorTarget();
    renderExport();
  }

  renderSpeed();
  renderColor();
  renderExport();
  renderHead();
  return {
    renderExport, paintProgress, sync,
    selChanged: () => { colorTarget(); renderSpeed(); },
    playheadSeg: () => { if (!target().segs) colorTarget(); },
    fullChanged: renderHead,
    keysChanged: () => { renderHead(); P.refreshTimeline(); },
  };
}

let edDropSub = null;
const ED_AUDIO_EXT = ["mp3", "wav", "ogg", "oga", "opus", "flac", "m4a", "aac", "wma", "aif", "aiff"];
const edExtOf = (p) => { let s = String(p || ""); if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = s.split(/[?#]/)[0]; const x = /\.([a-z0-9]+)$/i.exec(s); return x ? x[1].toLowerCase() : ""; };
const edDropKind = (p) => (typeof medKindOfPath === "function" && medKindOfPath(p)) || (ED_AUDIO_EXT.includes(edExtOf(p)) ? "audio" : null);
function edDropPlace(x, y) {
  const box = document.querySelector("#modal .player"), r = box?.getBoundingClientRect();
  const onPlayer = !!r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  const laneEl = document.elementFromPoint?.(x, y)?.closest?.("#modal [data-tl-lane]") || null;
  const lane = laneEl ? laneEl.dataset.tlLane : null;
  let at;
  if (lane === "video") { try { at = S.player?.tl?.timeAtClient?.(x, y) ?? undefined; } catch { at = undefined; } }
  return { onPlayer, lane, laneKind: laneEl?.dataset.tlKind || null, at };
}
function edDropHint(paths, x, y) {
  const kinds = (paths || []).map(edDropKind), pl = edDropPlace(x, y);
  if (kinds.includes("video") && (!pl.onPlayer || (typeof medNoFootage === "function" && medNoFootage(S.player)))) return t("Add to the timeline");
  if (kinds.some((k) => k === "image" || k === "gif" || (k === "video" && pl.onPlayer))) return t("Put on the picture");
  if (kinds.includes("audio")) return t("Add as audio");
  return t("Drop audio files to add them as new tracks");
}
async function edHandleDrop(paths, position) {
  if (!S.open) return;
  paths = (Array.isArray(paths) ? paths : []).filter((p) => typeof p === "string" && p);
  if (!paths.length) return;
  if (!S.player) {
    if (!document.querySelector("#modal .pj-empty")) return;
    const videos = paths.filter((p) => edDropKind(p) === "video"), rest = paths.filter((p) => edDropKind(p) !== "video");
    if (rest.length) flash(t("{name} cannot be added.", { name: edBaseName(rest[0]) }), true);
    if (videos.length && typeof projDropClips === "function") { try { await projDropClips(videos, undefined); } catch (e) { console.error("Glint: adding the dropped clips failed", e); fail(e); } }
    return;
  }
  const k = window.devicePixelRatio || 1, x = position ? position.x / k : NaN, y = position ? position.y / k : NaN;
  const pl = Number.isFinite(x) ? edDropPlace(x, y) : { onPlayer: false, lane: null, at: undefined };
  const odd = paths.filter((p) => !edDropKind(p));
  if (odd.length) flash(odd.length > 1 ? t("{name} and {n} more files cannot be added.", { name: edBaseName(odd[0]), n: odd.length - 1 }) : t("{name} cannot be added.", { name: edBaseName(odd[0]) }), true);
  paths = paths.filter((p) => edDropKind(p));
  if (paths.length && typeof medTakeDrop === "function") paths = medTakeDrop(paths, position);
  const videos = paths.filter((p) => edDropKind(p) === "video"), audio = paths.filter((p) => edDropKind(p) === "audio");
  if (videos.length) {
    if (typeof projDropClips === "function") { try { await projDropClips(videos, pl.at); } catch (e) { console.error("Glint: adding the dropped clips failed", e); fail(e); } }
    else flash(t("{name} cannot be added.", { name: edBaseName(videos[0]) }), true);
  }
  if (audio.length) {
    let at;
    try { if (Number.isFinite(x) && S.player?.tl?.timeAtClient) at = S.player.tl.timeAtClient(x, y) ?? undefined; } catch { at = undefined; }
    edAddAudio(audio, at, pl.laneKind === "track" || pl.laneKind === "lane" ? pl.lane : null);
  }
}
function edDropInit() {
  if (edDropSub || !window.__TAURI__?.event?.listen) return;
  const listen = window.__TAURI__.event.listen;
  const open = () => !!(S.open && S.player);
  let dragPaths = [];
  const mark = (on, position) => {
    const o = $("#modal .e-drop");
    if (!o) return;
    if (o.hidden === on) o.hidden = !on;
    const b = o.querySelector(".e-drop-box"), k = window.devicePixelRatio || 1;
    if (on && b && position) { const txt = edDropHint(dragPaths, position.x / k, position.y / k); if (b.textContent !== txt) b.textContent = txt; }
  };
  edDropSub = Promise.all([
    listen("tauri://drag-enter", ({ payload }) => { dragPaths = Array.isArray(payload?.paths) ? payload.paths : []; mark(open(), payload?.position); }),
    listen("tauri://drag-over", ({ payload }) => mark(open(), payload?.position)),
    listen("tauri://drag-leave", () => mark(false)),
    listen("tauri://drag-drop", ({ payload }) => {
      mark(false);
      if (open() || (S.open && document.querySelector("#modal .pj-empty"))) edHandleDrop(payload?.paths, payload?.position);
    }),
  ]).catch((e) => { edDropSub = null; console.error("Glint: could not subscribe to file drops", e); });
}

async function edAddAudio(paths, at, lane) {
  const P = S.player;
  if (!P || !S.open) return;
  try {
    const m = await (P.editing ? P.whenModel() : P.setEdit(true));
    if (!m || S.player !== P || !P.alive()) return;
    const added = [], errors = [];
    for (const path of paths) {
      const name = edBaseName(path);
      let info;
      try { info = await invoke("editor_audio_info", { path }); }
      catch (e) {
        console.warn("Glint: editor_audio_info refused", path, e);
        errors.push(t("Could not add {name}: {error}", { name, error: String(e?.message ?? e) }));
        continue;
      }
      if (S.player !== P || !P.alive() || P.model !== m) return;
      if (!info || !(+info.duration > 0)) { errors.push(t("{name} has no audio.", { name })); continue; }
      const row = P.addFileRow(info, at);
      if (lane && emMoveClip(P.model, row.id, { lane })) { P.refreshTimeline(); P.edSync("file"); }
      added.push(row.title);
    }
    if (errors.length) flash(errors.length > 1 ? `${errors[0]} ${t("{n} more files could not be added.", { n: errors.length - 1 })}` : errors[0], true);
    else if (added.length === 1) flash(t("Added {name} as a new audio track", { name: added[0] }));
    else if (added.length > 1) flash(t("Added {n} audio tracks", { n: added.length }));
  } catch (e) {
    console.error("Glint: adding audio failed", e);
    fail(e);
  }
}

async function edPickAudio() {
  try {
    const path = await invoke("pick_audio_file");
    if (path) await edAddAudio([path]);
  } catch (e) {
    console.error("Glint: pick_audio_file failed", e);
    fail(e);
  }
}

function edClaimExport(id) {
  S.exports ||= {};
  if (S.exports[id]) return false;
  S.exports[id] = { lowestRun: jobsNewestRunSeen + 1, pct: 0, stage: "", stagePct: null, cancelling: false };
  return true;
}
function edReleaseExport(id) {
  delete S.exports[id];
}

let edListening = null;
function edListen() {
  edListening ||= window.__TAURI__.event.listen("export-progress", ({ payload: p }) => {
    const job = S.exports?.[p?.id];
    if (!job || p.ended || p.run < job.lowestRun) return;
    job.lowestRun = p.run;
    job.pct = clamp(+p.pct || 0, 0, 100);
    job.stage = typeof p.stage === "string" ? p.stage : "";
    job.stagePct = Number.isFinite(+p.stage_pct) && p.stage_pct != null ? +p.stage_pct : null;
    if (S.open === p.id && S.player?.ed) S.player.ed.paintProgress();
  });
  return edListening;
}

function edAskGap(gaps) {
  return new Promise((resolve) => {
    const el = $("#confirm");
    const what = gaps.count === 1 ? t("The timeline has a gap ({sec} s).", { sec: (Math.round(gaps.total * 10) / 10).toFixed(1) }) : t("The timeline has {n} gaps, {sec} s in all.", { n: gaps.count, sec: (Math.round(gaps.total * 10) / 10).toFixed(1) });
    el.innerHTML = `<div class="confirm-box"><p>${esc(what + " " + t("It will be black and silent in the export."))}</p><div class="confirm-row"><button class="btn" data-c="back">${esc(t("Go back"))}</button><button class="btn primary" data-c="export">${esc(t("Export with black"))}</button></div></div>`;
    el.hidden = false;
    const done = (v) => { el.hidden = true; el.innerHTML = ""; el.onclick = null; askKey = null; resolve(v); };
    askKey = (e) => { if (e.code === "Enter" || e.code === "NumpadEnter") done("export"); else if (e.code === "Escape") done("back"); };
    el.onclick = (e) => { const b = e.target.closest("[data-c]"); if (b) done(b.dataset.c); else if (e.target === el) done(null); };
  });
}
const edExportsRunning = new Set();
const edKeptEdits = new Map();
function edExport(withBlur, extra) {
  const run = edExportSteps(withBlur, extra);
  const ended = () => { edExportsRunning.delete(run); if (!edExportsRunning.size) invoke("win_action", { action: "exports-done" }); };
  edExportsRunning.add(run);
  run.then(ended, ended);
  return run;
}
async function edExportSteps(withBlur, extra) {
  const id = S.open, P = S.player;
  if (!id || !P) return;
  if (S.exports?.[id]) return;
  const m = P.model;
  if (!m) return flash(t("The editor is still loading"));
  if (!emChanged(m) && !P.draft) {
    if (!withBlur) return flash(t("Nothing to export yet"));
    P.setEdit(false);
    return viewerAction("blur");
  }
  const bare = typeof emNoFootage === "function" && emNoFootage(m);
  if (bare && emEnd(m) <= m.duration + 1e-3) return flash(t("The timeline is empty. Add a clip, text or sound first."));
  const gaps = emGapStats(m);
  if (gaps.count) {
    const go = await edAskGap(gaps);
    if (S.open !== id || S.player !== P) return;
    if (go !== "export") {
      if (go === "back" && gaps.first) { P.seek(gaps.first.at, false, true); P.tl?.select?.({ row: "video", seg: gaps.first.seg }); }
      return;
    }
  }
  if (emRowsMode(m) === "roles" && typeof P.whenTracks === "function" && !P.whenTracks.ready()) {
    flash(t("Waiting for the clips' audio tracks…"));
    const ok = await P.whenTracks(20000);
    if (S.open !== id || S.player !== P) return;
    if (!ok) return flash(t("The audio tracks of a clip could not be read, so the export cannot place its sound. Try again in a moment."), true);
  }
  const opts = emToOpts(bare ? { ...m, parts: null } : m);
  const sent = edState(m);
  if (m.canvas && typeof zmAnyClip === "function" && zmAnyClip(m)) {
    const C = m.canvas, cm = P.clipMeta || {}, pic = cvPic(m, cm, P.v);
    opts.canvas_tracks = C.pieces.map((p) => (zmPieceHasClips(m, p, C) ? zmPieceTrack(m, p, C, pic) : Array.isArray(p.keys) && p.keys.length ? kfPieceTrack(m, p) : []));
  }
  if (extra && typeof extra === "object") for (const k of ["fps_cap", "max_kbps", "label"]) if (extra[k] != null) opts[k] = extra[k];
  let blurLook = null;
  if (withBlur) opts.mezzanine = true;
  if (!(extra && typeof extra === "object") && typeof exsOut === "function") opts.out = exsOut(id);
  if (withBlur && opts.out && +opts.out.fps) opts.out = { ...opts.out, fps: 0 };
  let repIds = [];
  const settings = typeof exsLoad !== "function" ? null : withBlur ? exsForBlur() : exsLoad();
  const worse = () => !!settings && !(extra && typeof extra === "object") && EXS.ctx?.id === id && exsWorse(settings);
  if (edReplaceOn()) {
    if (P.draft) {
      const picked = typeof projAskReplace === "function" ? await projAskReplace(id) : [];
      if (picked === null || S.open !== id || S.player !== P) return;
      repIds = picked;
      if (repIds.length && worse()) {
        const how = await exsAskWorse(settings);
        if (!how || S.open !== id || S.player !== P) return;
        if (how === "keep") repIds = [];
      }
    } else {
      const how = worse() ? await exsAskWorse(settings) : "";
      if (how === null || S.open !== id || S.player !== P) return;
      if (!how && !edReplaceAsked()) {
        const go = await ask(t("Replace the original clip? It goes to the Recycle Bin and the export takes its name."), t("Export and replace"));
        if (!go || S.open !== id || S.player !== P) return;
        edSetReplaceAsked();
      }
      repIds = how === "keep" ? [] : [id];
    }
  }
  let expect = 0;
  try { expect = repIds.length ? +emResultDuration(m) || 0 : 0; } catch { expect = 0; }
  if (P.ov && (m.overlays || []).some((o) => o.kind !== "blur")) {
    try {
      const overlays = await P.ov.exportPngs();
      if (overlays.length) opts.overlays = overlays;
    } catch (e) {
      console.error("Glint: the overlay pictures could not be made", e);
      return fail(e);
    }
    if (S.open !== id || S.player !== P || S.exports?.[id]) return;
  }
  if (withBlur) blurLook = edBlurLook(opts);
  try { await edListen(); }
  catch (e) { edListening = null; console.error("Glint: could not subscribe to export-progress; exporting without a progress bar.", e); }
  if (S.open !== id || S.player !== P || !edClaimExport(id)) return;
  const edit = P.draft ? null : emStateSave(m, [], true);
  const savedBefore = P.exportedState;
  P.exportedState = sent;
  if (S.exportErr) delete S.exportErr[id];
  P.ed?.renderExport();
  console.info("Glint: export_clip", id, opts);
  let meta;
  try {
    meta = await invoke(P.clipMeta?.virtual ? "export_project" : "export_clip", { id, opts });
  } catch (e) {
    const job = S.exports[id];
    edReleaseExport(id);
    invoke("win_action", { action: "stay" });
    if (edit && !P.alive() && !(S.open === id && edUnsaved(S.player))) edKeptEdits.set(id, edit);
    if (P.exportedState === sent) P.exportedState = savedBefore;
    const kept = typeof projExpFailed === "function";
    if (kept) projExpFailed(id, e, job);
    if (S.open === id) S.player?.ed?.renderExport();
    if (job?.cancelling) return;
    console.error("Glint: export_clip failed", id, opts, e);
    return kept ? undefined : fail(e);
  }
  edReleaseExport(id);
  const fromProject = !!P.draft;
  const edited = !fromProject && S.open === id && edUnsaved(S.player);
  const stillOpen = S.open === id && !edited;
  let gone = [], kept = [];
  if (edited && repIds.length) {
    repIds = [];
    kept = [t("the clip was edited while the export ran")];
  }
  if (repIds.length) {
    if (stillOpen && !fromProject) closeClip();
    try {
      const r = await invoke("replace_clips", { id: meta.id, ids: repIds, adopt: !fromProject, expect });
      if (r && r.clip && r.clip.id) meta = r.clip;
      gone = (r && r.replaced) || [];
      kept = (r && r.failed) || [];
    } catch (e) {
      console.error("Glint: replace_clips failed", meta.id, repIds, e);
      kept = [t(String(e?.message ?? e))];
    }
    if (gone.length) S.clips = S.clips.filter((x) => !gone.includes(x.id));
  }
  replaceClip(meta);
  if (stillOpen && !fromProject && !S.away) openClip(meta.id);
  else if (S.open === id) S.player?.ed?.renderExport();
  if (gone.length && typeof projRenderPanel === "function") projRenderPanel();
  if (kept.length) flash(t("Exported as a new clip, but not everything could be replaced: {reason}", { reason: kept.join("; ") }), true);
  else if (gone.length && fromProject) flash(t("Exported as a new clip. {clips} moved to the Recycle Bin.", { clips: plural(gone.length) }));
  else if (gone.length) flash(withBlur ? t("Exported and replaced. Rendering with Blur…") : t("Exported. The original is in the Recycle Bin."));
  else flash(withBlur ? t("Exported. Rendering with Blur…") : stillOpen && fromProject ? t("Exported as a new clip.") : stillOpen ? t("Exported as a new clip") : t("Export finished: {title}", { title: meta.title }));
  const dropPlain = !edKeepPlainOn() && !kept.length;
  if (!kept.length && typeof rulesAfterExport === "function") { try { await rulesAfterExport(meta, withBlur, dropPlain); } catch (e) { console.error("Glint: rulesAfterExport failed", e); } }
  if (!withBlur) return;
  const show = () => { if (S.open === meta.id) $("#v-blur").innerHTML = blurPanel(meta); else render(); };
  S.jobs[meta.id] = { pct: 0, state: "running", message: "" };
  show();
  try { await invoke("blur_clip", { id: meta.id, dropSource: dropPlain, ...(blurLook ? { look: blurLook } : {}) }); }
  catch (e) { S.jobs[meta.id] = { pct: 0, state: "error", message: String(e) }; show(); fail(e); }
}

function edBlurLook(opts) {
  const none = emColorOut(emNoColor());
  const c = opts && opts.color;
  if (!c || (opts.segments || []).some((x) => x && x.color)) return null;
  if (opts.adjusts?.length || /^#(?!000000$)/.test(opts.canvas?.background || "")) return null;
  const clips = (opts.overlays || []).map((x) => x.media?.look);
  if (clips.some((x) => !x || !emSameColor(x.color, c))) return null;
  const one = (k) => Math.abs((c[k] == null ? 1 : +c[k]) - 1) < 1e-6;
  if (["brightness", "contrast", "saturation", "gamma"].every(one) && Object.keys(EM_COLOR_ZERO).every((k) => !(Math.abs(+c[k]) > 0))) return null;
  opts.color = none;
  for (const x of clips) x.color = none;
  return c;
}

/** Asks about an edit that would be lost. True when the clip may be left. */
async function edLeaveOk() {
  if (SE?.pending) { await seCancel(); if (SE) return false; }
  const P = S.player, id = S.open;
  if (!edUnsaved(P)) return true;
  const go = await edAskUnsaved("close");
  if (S.open !== id || S.player !== P) return false;
  if (go === "export") edExport(false);
  return go === "leave";
}
async function edCloseAsk() {
  if (await edLeaveOk()) closeClip();
}

function edUnsaved(P) {
  const m = P?.model;
  return !!(P && !P.draft && m && emChanged(m) && P.exportedState !== edState(m));
}

function edAskUnsaved(why) {
  return new Promise((resolve) => {
    const el = $("#confirm");
    const rep = edReplaceOn();
    const msg = why === "close" ? t("Close this clip? Its edit is not saved: only an export keeps it.")
      : rep ? t("This edit is not saved yet. Export saves it in place of the original clip.")
      : t("This edit is not saved yet. Export saves it as a new clip in your library.");
    const leave = why === "close" ? t("Close and lose the edit") : t("Leave without exporting");
    el.innerHTML = `<div class="confirm-box ed-unsaved" role="alertdialog" aria-modal="true"><h3>${esc(t("Unsaved edit"))}</h3><p>${esc(msg)}</p><div class="confirm-row"><button class="btn danger ed-leave" data-c="leave">${esc(leave)}</button><button class="btn" data-c="back">${esc(t("Keep editing"))}</button><button class="btn primary" data-c="export">${esc(rep ? t("Export and replace") : t("Export"))}</button></div></div>`;
    el.hidden = false;
    el.querySelector('[data-c="export"]')?.focus();
    const done = (v) => { el.hidden = true; el.innerHTML = ""; el.onclick = null; askKey = null; resolve(v); };
    askKey = (e) => { if (e.code === "Enter" || e.code === "NumpadEnter") done("export"); else if (e.code === "Escape") done("back"); };
    el.onclick = (e) => { const b = e.target.closest("[data-c]"); if (b) done(b.dataset.c); else if (e.target === el) done("back"); };
  });
}

async function edDoneAsk() {
  const P = S.player, id = S.open;
  if (!P) return;
  if (edUnsaved(P)) {
    const go = await edAskUnsaved("done");
    if (S.open !== id || S.player !== P) return;
    if (go === "export") return edExport(false);
    if (go !== "leave") return;
  }
  P.setEdit(false);
}

function closeClip() {
  const m = $("#modal");
  seClose();
  if (S.player && typeof projFlush === "function") projFlush(S.player);
  if (S.player) { S.player.destroy(); S.player = null; }
  m.hidden = true;
  edUnloadMedia(m);
  m.innerHTML = "";
  m.onmousemove = null;
  S.open = null;
  render();
}

function replaceClip(meta) {
  if (!meta) return;
  if (meta.draft && typeof joinKeepDraft === "function") return joinKeepDraft(meta);
  if (typeof joinDraftExported === "function") joinDraftExported(meta);
  const i = S.clips.findIndex((c) => c.id === meta.id);
  if (i >= 0) S.clips[i] = meta; else S.clips.push(meta);
  render();
}

async function viewerAction(act) {
  const id = S.open;
  const c = typeof clipById === "function" ? clipById(id) : S.clips.find((x) => x.id === id);
  const m = $("#modal");
  if (!c) return closeClip();
  if (c.draft && ["copy", "reveal", "fav", "delete", "blur", "blur-page"].includes(act)) return;
  try {
    if (act === "close") edCloseAsk();
    else if (act === "blur-done") await edCloseAsk();
    else if (act === "prev" || act === "next") {
      if (c.draft || (S.player && S.player.editing) || !$("#confirm").hidden) return;
      const to = viewerNeighbours(id)[act];
      if (!to || !(await edLeaveOk())) return;
      edKeepFull = document.fullscreenElement?.id === "modal";
      try { openClip(to); } finally { edKeepFull = false; }
    }
    else if (act === "blur-page") { if (await edLeaveOk()) { S.page = "blur"; closeClip(); } }
    else if (act === "copy") { await invoke("copy_clip", { id }); flash(typeof shotIsClip === "function" && shotIsClip(c) ? t("Screenshot copied. Paste it anywhere.") : copiedText()); }
    else if (act === "shot") { if (typeof shotFromPlayer === "function") await shotFromPlayer(); }
    else if (act === "shot-edit") { if (typeof seOpen === "function") seOpen(c); }
    else if (act === "reveal") await invoke("reveal_clip", { id });
    else if (act === "fav") { const meta = await invoke("set_favorite", { id, favorite: !c.favorite }); replaceClip(meta); $('[data-v="fav"] span', m).textContent = meta.favorite ? t("Remove favorite") : t("Add to favorites"); }
    else if (act === "delete") {
      const used = typeof projUsedNote === "function" ? projUsedNote([c.id]) : "";
      if (!(await ask(t('Move "{title}" to the Recycle Bin?', { title: c.title }) + (used ? " " + used : ""), t("Move to Recycle Bin")))) return;
      closeClip();
      await invoke("delete_clip", { id });
      S.clips = S.clips.filter((x) => x.id !== id);
      render();
      flash(t("Clip moved to the Recycle Bin"));
    }
    else if (act === "edit") S.player.setEdit(!S.player.editing);
    else if (act === "edit-done") await edDoneAsk();
    else if (act === "shortcuts") S.player.openKeys();
    else if (act === "editor-full") S.player.editorFull();
    else if (act === "library-window") {
      // A window cannot come to the front over a fullscreen editor: the editor leaves fullscreen first.
      if (document.fullscreenElement) { try { await document.exitFullscreen(); } catch {} }
      await invoke("open_library_window");
    }
    else if (act === "export") await edExport(false);
    else if (act === "export-blur") await edExport(true);
    else if (act === "blur") { S.jobs[id] = { pct: 0, state: "running", message: "" }; $("#v-blur").innerHTML = blurPanel(c); await invoke("blur_clip", { id }); }
  } catch (e) {
    if (act === "blur") { S.jobs[id] = { pct: 0, state: "error", message: String(e) }; $("#v-blur").innerHTML = blurPanel(c); }
    fail(e);
  }
}
