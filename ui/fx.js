"use strict";

const FX_KINDS = ["shake", "adjust"];
const fxIs = (o) => !!o && FX_KINDS.includes(o.kind);
const FX_PATHS = {
  shake: "M3 12h2l2-6 3 12 3-12 3 12 2-6h3",
  adjust: "M12 3.5a8.5 8.5 0 1 0 0 17zM12 3.5a8.5 8.5 0 0 1 0 17M12 7v10",
};
const FX_MAX = 300;
const FX_FADE_MAX = 10;
const fxClamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const fxNum = (x, d) => (typeof x === "number" && Number.isFinite(x) ? x : d);
const fxR = (x, k = 10000) => Math.round(x * k) / k;
const fxNewId = () => "f" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

const FX_SHAKE_LIM = { amp: [0, 0.2, 0.02], freq: [1, 40, 14], decay: [0, 1, 0.7], attack: [0, 0.9, 0], ax: [0, 1, 1], ay: [0, 1, 1], rot: [0, 15, 0], zoom: [0, 0.5, 0.03], rough: [0, 1, 0.5], mb: [0, 2, 0], zs: [0, 0.3, 0] };
const FX_SHAKE_FIELDS = Object.keys(FX_SHAKE_LIM);
const FX_SHAKE_PRESETS = [
  ["fast", 0.35, { amp: 0.03, freq: 15, decay: 0.8, ax: 0.7, rot: 2.5, zoom: 0.02, rough: 1, mb: 1 }],
  ["hard", 0.5, { amp: 0.06, freq: 20, decay: 0.6, rot: 5, zoom: 0.03, rough: 1, mb: 1, zs: 0.03 }],
  ["impact", 0.3, { amp: 0.04, freq: 22, decay: 0.95, rot: 2, zoom: 0.08, rough: 0.8, mb: 1 }],
  ["smooth", 1.2, { amp: 0.02, freq: 3, decay: 0.3, attack: 0.2, rot: 1.5, zoom: 0.01, rough: 0.3, mb: 0.5 }],
  ["xshake", 0.4, { amp: 0.05, freq: 12, decay: 0.8, ay: 0, zoom: 0.01, rough: 0.2, mb: 1 }],
  ["yshake", 0.4, { amp: 0.05, freq: 12, decay: 0.8, ax: 0, zoom: 0.01, rough: 0.2, mb: 1 }],
  ["zshake", 0.4, { amp: 0, freq: 10, decay: 0.8, zoom: 0, rough: 0.2, mb: 1, zs: 0.08 }],
  ["tilt", 0.45, { amp: 0.004, freq: 10, decay: 0.8, rot: 6, zoom: 0.02, rough: 0.2, mb: 1 }],
  ["twitch", 0.12, { amp: 0.04, freq: 30, decay: 0, zoom: 0, rough: 1, mb: 0.5 }],
  ["bass", 0.6, { amp: 0.012, freq: 30, decay: 0.5, zoom: 0, rough: 0.6, mb: 0.5, zs: 0.03 }],
  ["hand", 3, { amp: 0.012, freq: 1.2, decay: 0, zoom: 0, rot: 0.4, rough: 0.7 }],
];
const FX_SHAKE_ICONS = {
  fast: "M4 8h9M2 12h11M5 16h8M14 6l6 6-6 6",
  hard: "M2 12l3-7 3 14 3-14 3 14 3-14 3 14 2-7",
  impact: "M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M18.4 5.6l-2.8 2.8M8.4 15.6l-2.8 2.8",
  smooth: "M3 12c3-6 6-6 9 0s6 6 9 0",
  xshake: "M3 12h18M7 8l-4 4 4 4M17 8l4 4-4 4",
  yshake: "M12 3v18M8 7l4-4 4 4M8 17l4 4 4-4",
  zshake: "M4 4h16v16H4zM9 9h6v6H9zM4 4l5 5M20 4l-5 5M4 20l5-5M20 20l-5-5",
  tilt: "M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5",
  twitch: "M13 3 5 14h6l-1 7 8-11h-6z",
  bass: "M4 9.5h4l5-4v13l-5-4H4zM16.5 9a4 4 0 0 1 0 6M19 6.5a7.5 7.5 0 0 1 0 11",
  hand: "M8 13V6a1.5 1.5 0 0 1 3 0v5M11 11V4.5a1.5 1.5 0 0 1 3 0V11M14 11V6a1.5 1.5 0 0 1 3 0v7a7 7 0 0 1-7 7c-3 0-4.5-2-6-5l-1.5-3a1.4 1.4 0 0 1 2.4-1.4L8 13",
};
const fxIcon = (d) => (d ? `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>` : "");
const FX_BLINK_ICON = "M3 12a4 4 0 1 0 8 0 4 4 0 1 0-8 0M13 12a4 4 0 1 0 8 0 4 4 0 1 0-8 0";
function fxNewShake(key, at, len) {
  const p = FX_SHAKE_PRESETS.find((x) => x[0] === key) || FX_SHAKE_PRESETS[0];
  const o = { id: fxNewId(), kind: "shake", from: Math.max(0, +at || 0), to: 0, preset: p[0], seed: Math.floor(Math.random() * 1000) };
  for (const f of FX_SHAKE_FIELDS) o[f] = f in p[2] ? p[2][f] : FX_SHAKE_LIM[f][2];
  o.to = o.from + Math.max(0.1, +len > 0 ? +len : p[1]);
  return o;
}
function fxPhases(seed) {
  let x = (Math.floor(fxNum(seed, 0)) * 2654435761 + 97) >>> 0;
  const out = [];
  for (let i = 0; i < 6; i++) {
    x = (Math.imul(x ^ (x >>> 15), 2246822519) + 3266489917) >>> 0;
    out.push(Math.round(((x % 6283) / 1000) * 1000) / 1000);
  }
  return out;
}
function fxShakeAt(o, tau, len) {
  if (!(len > 1e-6) || tau < 0 || tau > len) return { x: 0, y: 0, rot: 0, z: 1 };
  const u = tau / len, w = 2 * Math.PI * o.freq, p = o.ph || fxPhases(o.seed), r = o.rough, k = 1 / (1 + r);
  let env = o.decay > 0 ? Math.pow(Math.max(0, 1 - u), 3 * o.decay) : 1;
  if (o.attack > 0) env *= Math.min(1, u / o.attack);
  const X = (Math.sin(w * tau + p[0]) + r * Math.sin(2.3 * w * tau + p[1])) * k;
  const Y = (Math.sin(1.13 * w * tau + p[2]) + r * Math.sin(2.9 * w * tau + p[3])) * k;
  const R = (Math.sin(0.9 * w * tau + p[4]) + r * Math.sin(1.9 * w * tau + p[5])) * k;
  const zs = o.zs > 0 ? o.zs * (1 + (Math.sin(0.83 * w * tau + p[5]) + r * Math.sin(2.1 * w * tau + p[4])) * k) : 0;
  return { x: o.amp * o.ax * env * X, y: o.amp * o.ay * env * Y, rot: o.rot * env * R, z: 1 + env * (fxShakeCover(o) + zs) };
}
const fxShakeCover = (o) => o.zoom + 2 * o.amp * Math.max(o.ax, o.ay) + 0.042 * o.rot;
function fxShakeNorm(o) {
  const out = { id: o.id, kind: "shake", from: Math.max(0, fxNum(+o.from, 0)), to: Math.max(0, fxNum(+o.to, 0)), seed: Math.floor(fxClamp(fxNum(+o.seed, 0), 0, 1e6)) };
  for (const f of FX_SHAKE_FIELDS) out[f] = fxClamp(fxNum(+o[f], FX_SHAKE_LIM[f][2]), FX_SHAKE_LIM[f][0], FX_SHAKE_LIM[f][1]);
  if (typeof o.preset === "string" && /^[a-z]{1,12}$/.test(o.preset)) out.preset = o.preset;
  if (o.beat === true) out.beat = true;
  return out;
}

const FX_ADJ_FIELDS = ["b", "c", "s", "g", "w"];
const FX_ADJ_NAMES = { b: "Brightness", c: "Contrast", s: "Saturation", g: "Gamma", w: "Temperature" };
const FX_TEMP_GAIN = [0.2, 0.02, -0.2];
const fxAdjPick = (src) => Object.fromEntries(FX_ADJ_FIELDS.map((f) => [f, fxClamp(fxNum(+src[f], 0), -1, 1)]));
const fxAdjNeutral = (v) => FX_ADJ_FIELDS.every((f) => Math.abs(v[f]) < 0.0005);
const fxNewAdjust = (from, to) => ({ id: fxNewId(), kind: "adjust", from: Math.max(0, +from || 0), to: Math.max((+from || 0) + 0.1, +to || 0), b: 0, c: 0, s: 0, g: 0, w: 0 });
function fxAdjustNorm(o) {
  const out = { id: o.id, kind: "adjust", from: Math.max(0, fxNum(+o.from, 0)), to: Math.max(0, fxNum(+o.to, 0)) };
  Object.assign(out, fxAdjPick(o));
  const keys = (Array.isArray(o.keys) ? o.keys : []).filter((k) => k && typeof k === "object" && Number.isFinite(k.t)).slice(0, 200)
    .map((k) => ({ t: Math.max(0, k.t), ...fxAdjPick(k) }))
    .sort((a, b) => a.t - b.t);
  if (keys.length) { out.keys = keys; out.smooth = !!o.smooth; }
  return out;
}
function fxNorm(o) {
  if (!o || typeof o !== "object" || typeof o.id !== "string") return null;
  return o.kind === "shake" ? fxShakeNorm(o) : o.kind === "adjust" ? fxAdjustNorm(o) : null;
}
function fxAdjustValues(o, tm) {
  const keys = o.keys;
  if (!Array.isArray(keys) || !keys.length) return fxAdjPick(o);
  const n = keys.length;
  if (tm <= keys[0].t) return fxAdjPick(keys[0]);
  if (tm >= keys[n - 1].t) return fxAdjPick(keys[n - 1]);
  let i = 0;
  while (i < n - 2 && tm >= keys[i + 1].t) i++;
  const a = keys[i], z = keys[i + 1], span = z.t - a.t;
  let u = span > 1e-9 ? fxClamp((tm - a.t) / span, 0, 1) : 1;
  if (o.smooth) u = u * u * (3 - 2 * u);
  const from = fxAdjPick(a), to = fxAdjPick(z);
  return Object.fromEntries(FX_ADJ_FIELDS.map((f) => [f, from[f] + (to[f] - from[f]) * u]));
}
const fxSlope = (c) => (c >= 0 ? 1 + 2 * c : 1 + c);
const fxGamma = (g) => 2 ** g;
function fxAdjustMix(m, tm) {
  let add = 0, slope = 1, sat = 1, gamma = 1, temp = 0, any = false;
  for (const o of m.overlays || []) {
    if (o.kind !== "adjust" || tm < o.from - 1e-6 || tm > o.to + 1e-6) continue;
    const v = fxAdjustValues(o, tm);
    add += v.b;
    slope *= fxSlope(v.c);
    sat *= 1 + v.s;
    gamma *= fxGamma(v.g);
    temp += v.w;
    any = true;
  }
  if (!any || (Math.abs(add) < 0.0005 && Math.abs(slope - 1) < 0.0005 && Math.abs(sat - 1) < 0.0005 && Math.abs(gamma - 1) < 0.0005 && Math.abs(temp) < 0.0005)) return null;
  return { add: fxClamp(add, -1, 1), slope: fxClamp(slope, 0, 4), sat: fxClamp(sat, 0, 3), gamma: fxClamp(gamma, 0.25, 4), temp: fxClamp(temp, -1, 1) };
}

const FX_GLOW_PRESETS = [
  ["stim", "#38a8ff"],
  ["kill", "#ff2b3a"],
  ["gold", "#ffc23a"],
  ["purple", "#a24bff"],
  ["green", "#35f07a"],
  ["white", "#ffffff"],
];
const FX_GLOW = { len: 0.55, fin: 0.07, fout: 0.4, opacity: 0.75, glow: 0.25 };
const FX_GLOW_BLINK = { len: 0.26, fin: 0.05, fout: 0.18, gap: 0.04 };
function fxNewGlow(key, at, color) {
  const p = FX_GLOW_PRESETS.find((x) => x[0] === key) || FX_GLOW_PRESETS[0], from = Math.max(0, +at || 0);
  const col = typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : p[1];
  return { id: fxNewId(), kind: "color", from, to: from + FX_GLOW.len, color: col, opacity: FX_GLOW.opacity, glow: FX_GLOW.glow, fin: FX_GLOW.fin, fout: FX_GLOW.fout, preset: col === p[1] ? p[0] : "custom" };
}
function fxNewBlinks(at, proto, n = 2) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const o = fxNewGlow(proto?.preset, (+at || 0) + i * (FX_GLOW_BLINK.len + FX_GLOW_BLINK.gap), proto?.color);
    if (proto) { o.opacity = proto.opacity; o.glow = proto.glow; }
    o.to = o.from + FX_GLOW_BLINK.len;
    o.fin = FX_GLOW_BLINK.fin;
    o.fout = FX_GLOW_BLINK.fout;
    out.push(o);
  }
  return out;
}
const fxGlowAt = (o, tm) => (tm < o.from - 1e-6 || tm > o.to + 1e-6 ? 0 : fxClamp(+o.opacity || 0, 0, 1) * fxFadeAlpha(o, tm));

function fxOut(m, tm) {
  const E = typeof emEnd === "function" ? emEnd(m) : m.duration;
  return emSrcToOut(m, fxClamp(+tm || 0, 0, E)) / (m.speed || 1);
}
function fxShakeMix(m, tm) {
  let x = 0, y = 0, rot = 0, z = 0, any = false, at = null;
  for (const o of m.overlays || []) {
    if (o.kind !== "shake" || tm < o.from - 1e-6 || tm > o.to + 1e-6) continue;
    if (at === null) at = fxOut(m, tm);
    const a = fxOut(m, o.from), v = fxShakeAt(o, at - a, fxOut(m, o.to) - a);
    x += v.x; y += v.y; rot += v.rot; z += v.z - 1;
    any = true;
  }
  return any ? { x, y, rot, z: 1 + z } : null;
}
function fxShakeBlur(m, tm, fps) {
  let x = 0, y = 0, any = false, at = null;
  for (const o of m.overlays || []) {
    if (o.kind !== "shake" || !(o.mb > 0.005) || tm < o.from - 1e-6 || tm > o.to + 1e-6) continue;
    if (at === null) at = fxOut(m, tm);
    const a = fxOut(m, o.from), len = fxOut(m, o.to) - a, d = o.mb / (2 * Math.max(1, +fps || 60));
    const p = fxShakeAt(o, Math.max(0, at - a - d), len), q = fxShakeAt(o, Math.min(len, at - a + d), len);
    x += q.x - p.x; y += q.y - p.y;
    any = true;
  }
  return any ? { x, y } : null;
}

function fxExportOpts(m) {
  const out = {}, shakes = [], adjusts = [];
  for (const o of m.overlays || []) {
    if (!fxIs(o)) continue;
    const r = emOutRange(m, o.from, o.to);
    if (!r) continue;
    if (o.kind === "shake") {
      if (fxShakeCover(o) < 0.0005 && o.amp < 0.0002 && !(o.zs > 0.0005)) continue;
      shakes.push({ from: r.from, to: r.to, amp: fxR(o.amp), freq: fxR(o.freq), decay: fxR(o.decay), attack: fxR(o.attack), ax: fxR(o.ax), ay: fxR(o.ay), rot: fxR(o.rot), zoom: fxR(o.zoom), rough: fxR(o.rough), blur: fxR(o.mb || 0), zs: fxR(o.zs || 0), ph: fxPhases(o.seed) });
    } else {
      const pt = (v) => ({ b: fxR(v.b), k: fxR(fxSlope(v.c)), s: fxR(1 + v.s), g: fxR(fxGamma(v.g)), w: fxR(v.w) });
      const track = Array.isArray(o.keys) && o.keys.length && typeof kfOutTrack === "function"
        ? kfOutTrack(m, o.keys, !!o.smooth, (tl) => pt(fxAdjustValues(o, tl)), o.from, o.to)
        : [{ t: r.from, ...pt(fxAdjPick(o)) }];
      if (track.every((p) => Math.abs(p.b) < 0.0005 && Math.abs(p.k - 1) < 0.0005 && Math.abs(p.s - 1) < 0.0005 && Math.abs(p.g - 1) < 0.0005 && Math.abs(p.w) < 0.0005)) continue;
      adjusts.push({ from: r.from, to: r.to, track });
    }
  }
  if (shakes.length) out.shakes = shakes.slice(0, FX_MAX);
  if (adjusts.length) out.adjusts = adjusts.slice(0, FX_MAX);
  return out;
}

function fxFadeAlpha(o, tm) {
  const [fi, fo] = fxFades(o);
  if (!(fi > 0 || fo > 0)) return 1;
  let a = 1;
  if (fi > 0) a = Math.min(a, (tm - o.from) / fi);
  if (fo > 0) a = Math.min(a, (o.to - tm) / fo);
  return fxClamp(a, 0, 1);
}
function fxFades(o) {
  const len = Math.max(1e-6, o.to - o.from);
  if (o.xf && (!o.xk || o.xk === "fade")) return [0, len];
  const fi = Math.max(0, +o.fin || 0), fo = Math.max(0, +o.fout || 0), k = fi + fo > len ? len / (fi + fo) : 1;
  return [fi * k, fo * k];
}
function fxFadeOpts(m, o, r) {
  const [fi, fo] = fxFades(o), out = {};
  if (!r || !(fi > 0 || fo > 0)) return out;
  const len = r.to - r.from;
  if (fi > 0) { const d = fxOut(m, o.from + fi) - fxOut(m, o.from); if (d > 0.005) out.fade_in = fxR(Math.min(d, len)); }
  if (fo > 0) { const d = fxOut(m, o.to) - fxOut(m, o.to - fo); if (d > 0.005) out.fade_out = fxR(Math.min(d, len)); }
  return out;
}

function fxBeats(peaks, ps, opts = {}) {
  const n = Array.isArray(peaks) ? peaks.length : 0;
  if (n < 8 || !(ps > 0)) return [];
  const sens = fxClamp(fxNum(opts.sens, 0.5), 0, 1), gap = Math.max(0.05, fxNum(opts.gap, 0.25));
  const back = Math.max(2, Math.round(ps * 0.35));
  const flux = new Float32Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const mean = i > 0 ? sum / Math.min(i, back) : 0;
    flux[i] = Math.max(0, (+peaks[i] || 0) - mean);
    sum += +peaks[i] || 0;
    if (i >= back) sum -= +peaks[i - back] || 0;
  }
  const sorted = Array.from(flux).filter((x) => x > 0).sort((a, b) => a - b);
  if (!sorted.length) return [];
  const top = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.98))] || sorted[sorted.length - 1];
  if (!(top > 0.02)) return [];
  const floor = top * (0.85 - 0.75 * sens);
  const cand = [];
  for (let i = 1; i < n - 1; i++) if (flux[i] >= floor && flux[i] >= flux[i - 1] && flux[i] > flux[i + 1]) cand.push({ i, f: flux[i] });
  cand.sort((a, b) => b.f - a.f);
  const kept = [], minD = gap * ps;
  for (const c of cand) if (kept.every((k) => Math.abs(k.i - c.i) >= minD)) kept.push(c);
  kept.sort((a, b) => a.i - b.i);
  return kept.map((c) => ({ at: c.i / ps, power: fxClamp(c.f / top, 0, 1) }));
}
function fxRowOutline(m, row, wave, rate = 50) {
  const D = typeof emEnd === "function" ? emEnd(m) : m.duration, n = Math.max(0, Math.min(200000, Math.ceil(D * rate)));
  const out = new Array(n).fill(0), pk = wave?.peaks || [], ps = +wave?.perSecond || 0;
  if (!row || !pk.length || !(ps > 0)) return out;
  for (let i = 0; i < n; i++) {
    const tl = i / rate;
    let at;
    if (row.kind === "file") {
      if (!emRowCovers(row, tl, m)) continue;
      at = emRowFileAt(m, row, tl);
    } else {
      if (typeof emGapAt === "function" && m.parts && emGapAt(m, tl) >= 0) continue;
      at = m.parts ? emToSrc(m, tl) : tl;
    }
    const k = Math.floor(at * ps);
    if (k >= 0 && k < pk.length) out[i] = +pk[k] || 0;
  }
  return out;
}

function fxSliderHtml(key, label, min, max, step, value, shown, tip) {
  return `<label class="fx-row"${tip ? ` title="${esc(tip)}"` : ""}><span>${esc(label)}</span><input type="range" min="${min}" max="${max}" step="${step}" value="${value}" data-fx="${key}"><output>${esc(shown)}</output></label>`;
}

function fxRect(el) {
  const r = el.getBoundingClientRect(), box = el.closest?.(".player"), p = el.offsetParent;
  if (!box || !p || !box.classList.contains("fx-on")) return r;
  const pr = p.getBoundingClientRect(), left = pr.left + p.clientLeft + el.offsetLeft, top = pr.top + p.clientTop + el.offsetTop;
  return { left, top, width: el.offsetWidth, height: el.offsetHeight, right: left + el.offsetWidth, bottom: top + el.offsetHeight };
}

function fxMount(root, c, P) {
  const box = root.querySelector(".player"), v = box?.querySelector("video"), pane = root.querySelector(".v-edit");
  if (!box || !v || !pane) return null;
  const exportSec = pane.querySelector(".e-export");
  const secS = document.createElement("section"), secA = document.createElement("section"), secG = document.createElement("section");
  secS.className = "e-sec e-fx e-fx-shake";
  secA.className = "e-sec e-fx e-fx-adj";
  secG.className = "e-sec e-fx e-fx-glow";
  pane.insertBefore(secS, exportSec);
  pane.insertBefore(secG, exportSec);
  pane.insertBefore(secA, exportSec);
  const defs = root.querySelector(".e-defs");
  if (defs && !defs.querySelector("#e-fxadj")) {
    const fn = (ch) => `<feFunc${ch} type="linear" slope="1" intercept="0"/>`;
    defs.insertAdjacentHTML("beforeend", `<filter id="e-fxadj" color-interpolation-filters="sRGB" x="0" y="0" width="100%" height="100%"><feComponentTransfer>${fn("R")}${fn("G")}${fn("B")}</feComponentTransfer><feColorMatrix type="saturate" values="1"/><feComponentTransfer class="fx-gamma">${["R", "G", "B"].map((ch) => `<feFunc${ch} type="gamma" amplitude="1" exponent="1" offset="0"/>`).join("")}</feComponentTransfer><feColorMatrix class="fx-temp" type="matrix" values="1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 1 0"/></filter>`);
  }
  if (defs && !defs.querySelector("#e-fxmb")) defs.insertAdjacentHTML("beforeend", `<filter id="e-fxmb" color-interpolation-filters="sRGB" x="0" y="0" width="100%" height="100%"><feGaussianBlur stdDeviation="0 0" edgeMode="duplicate"/></filter>`);
  const mask = document.createElement("div");
  mask.className = "fx-mask";
  mask.hidden = true;
  (box.querySelector(".ov-layer") || box.querySelector(".p-audio"))?.before(mask);

  const float = document.createElement("div");
  float.className = "fx-float";
  float.hidden = true;
  root.appendChild(float);
  const st = { dead: false, floatOpen: false, multi: [], pos: null, htmlF: null, gest: null, htmlS: null, htmlA: null, preset: FX_SHAKE_PRESETS[0][0], shownT: "", shownAdj: "", beat: null, sig: "", htmlG: null, glowPreset: "stim", glowColor: "" };
  try { const saved = JSON.parse(localStorage.getItem("glint.fx") || "{}"); if (FX_SHAKE_PRESETS.some((p) => p[0] === saved.preset)) st.preset = saved.preset; if (FX_GLOW_PRESETS.some((p) => p[0] === saved.glow)) st.glowPreset = saved.glow; if (/^#[0-9a-f]{6}$/i.test(saved.glowColor || "")) st.glowColor = saved.glowColor; st.beatOpt = saved.beat && typeof saved.beat === "object" ? saved.beat : {}; } catch { st.beatOpt = {}; }
  const remember = () => { try { localStorage.setItem("glint.fx", JSON.stringify({ preset: st.preset, beat: st.beatOpt, glow: st.glowPreset, glowColor: st.glowColor })); } catch {} };
  const m = () => P.model;
  const tm = () => P.time();
  const list = () => m()?.overlays || [];
  const selId = () => P.ov?._st?.sel || null;
  const sel = (kind) => { const o = list().find((x) => x.id === selId()); return o && o.kind === kind ? o : null; };
  const selGlow = () => { const o = list().find((x) => x.id === selId()); return o && o.kind === "color" && o.glow > 0 ? o : null; };
  const group = () => { const o = sel("shake"); return o ? [o, ...list().filter((x) => x.kind === "shake" && x !== o && st.multi.includes(x.id))] : []; };
  const tlRedraw = () => { try { P.tl?.refresh?.(); } catch {} };
  function toggleEdit(id) {
    const o = list().find((x) => x.id === id && x.kind === "shake"), first = sel("shake");
    if (!o) return;
    if (!first) { pick(id); return; }
    if (o === first) return;
    if (st.multi.includes(id)) st.multi = st.multi.filter((x) => x !== id);
    else {
      st.multi = [...st.multi, id];
      edit(() => { for (const f of FX_SHAKE_FIELDS) o[f] = first[f]; if (first.preset) o.preset = first.preset; else delete o.preset; if (first.seed !== undefined) o.seed = first.seed; });
    }
    st.htmlS = st.htmlF = null;
    render();
    tlRedraw();
  }
  const presetTip = (k) => ({
    fast: t("A quick, rough burst that dies away."),
    hard: t("For heavy hits and explosions."),
    impact: t("For a kill or a beat drop."),
    smooth: t("A slow, floaty sway that eases in."),
    xshake: t("Side to side only."),
    yshake: t("Up and down only."),
    zshake: t("The picture pushes in and out, like a pulse."),
    tilt: t("Rocks the picture around its middle."),
    twitch: t("A tiny, very fast jolt for a few frames."),
    bass: t("A fast buzz that pulses with a bass hit."),
    hand: t("Like a camera held in the hand."),
  })[k] || "";
  const presetName = (k) => ({ fast: t("Fast shake"), hard: t("Hard shake"), impact: t("Impact"), smooth: t("Smooth shake"), xshake: t("X shake"), yshake: t("Y shake"), zshake: t("Z shake"), tilt: t("Tilt shake"), twitch: t("Twitch"), bass: t("Bass shake"), hand: t("Handheld") })[k] || k;

  function edit(fn, live) {
    const mm = m();
    if (!mm) return false;
    if (!live || !st.gest) { st.gest = live ? { before: emState(mm) } : null; emSnapshot(mm); }
    fn(mm);
    if (live) { P.applyColor(); if (st.glowLive) P.ov?.sync?.("glow"); }
    else { P.edSync("overlay"); render(); }
    return true;
  }
  function endGesture() {
    const mm = m(), g = st.gest;
    st.gest = null;
    if (!mm || !g) return;
    if (emState(mm) === g.before) mm.undo.pop();
    P.edSync("overlay");
    render();
  }
  const pick = (id) => { try { P.ov?.select?.(id); } catch (e) { console.warn("Glint: selecting an effect failed", e); } };
  function add(o) {
    if (list().filter(fxIs).length >= FX_MAX) { flash(t("That is the most effects one edit can hold.")); return; }
    edit((mm) => { mm.overlays.push(o); });
    pick(o.id);
  }

  const px = (x) => `${Math.round(x * 100) / 100}px`;
  function paintShake(now) {
    const mm = m(), s = mm && P.editing ? fxShakeMix(mm, now) : null;
    let tf = "";
    if (s && (Math.abs(s.x) > 1e-5 || Math.abs(s.y) > 1e-5 || Math.abs(s.rot) > 1e-4 || Math.abs(s.z - 1) > 1e-5)) {
      const lay = box.querySelector(".ov-layer"), W = lay?.offsetWidth || box.clientWidth, H = lay?.offsetHeight || box.clientHeight;
      tf = `translate(${px(s.x * W)}, ${px(s.y * H)}) rotate(${Math.round(s.rot * 1000) / 1000}deg) scale(${Math.round(s.z * 100000) / 100000})`;
      const L = lay ? lay.offsetLeft : 0, T = lay ? lay.offsetTop : 0, hole = `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${px(L)} ${px(T)}, ${px(L)} ${px(T + H)}, ${px(L + W)} ${px(T + H)}, ${px(L + W)} ${px(T)}, ${px(L)} ${px(T)})`;
      if (mask.style.clipPath !== hole) mask.style.clipPath = hole;
    }
    if (tf === st.shownT) return;
    st.shownT = tf;
    box.classList.toggle("fx-on", !!tf);
    mask.hidden = !tf;
    if (tf) box.style.setProperty("--fx-t", tf); else box.style.removeProperty("--fx-t");
  }
  function blurCss(mm, now) {
    const k = P.clipMeta || c || {}, b = fxShakeBlur(mm, now, +k.fps || 60);
    if (!b) return "";
    const lay = box.querySelector(".ov-layer"), W = lay?.offsetWidth || box.clientWidth, H = lay?.offsetHeight || box.clientHeight;
    const sx = Math.round((Math.abs(b.x) * W / 3.5) * 10) / 10, sy = Math.round((Math.abs(b.y) * H / 3.5) * 10) / 10;
    if (sx < 0.3 && sy < 0.3) return "";
    const sig = `${sx} ${sy}`;
    if (sig !== st.shownBlur) { st.shownBlur = sig; root.querySelector("#e-fxmb feGaussianBlur")?.setAttribute("stdDeviation", sig); }
    return "url(#e-fxmb)";
  }
  function css(now) {
    const mm = m(), a = mm && P.editing ? fxAdjustMix(mm, now) : null;
    const blur = mm && P.editing ? blurCss(mm, now) : "";
    if (!a) { st.shownAdj = ""; return blur; }
    const sig = `${fxR(a.slope)}|${fxR(a.add)}|${fxR(a.sat)}|${fxR(a.gamma)}|${fxR(a.temp)}`;
    if (sig !== st.shownAdj) {
      st.shownAdj = sig;
      const f = root.querySelector("#e-fxadj");
      if (f) {
        for (const el of f.querySelectorAll("feFuncR, feFuncG, feFuncB")) { el.setAttribute("slope", String(fxR(a.slope))); el.setAttribute("intercept", String(fxR(0.5 - 0.5 * a.slope + a.add))); }
        f.querySelector("feColorMatrix")?.setAttribute("values", String(fxR(a.sat)));
        for (const el of f.querySelectorAll(".fx-gamma > *")) el.setAttribute("exponent", String(fxR(1 / a.gamma)));
        const [r, g, b] = FX_TEMP_GAIN.map((k) => fxR(1 + k * a.temp));
        f.querySelector(".fx-temp")?.setAttribute("values", `${r} 0 0 0 0 0 ${g} 0 0 0 0 0 ${b} 0 0 0 0 0 1 0`);
      }
    }
    return blur ? `url(#e-fxadj) ${blur}` : "url(#e-fxadj)";
  }

  const pct = (x) => `${Math.round(x * 100)}%`;
  function shakeControls(o) {
    const len = o.to - o.from;
    return `<div class="fx-ctl fx-ctl-wide">
      ${fxSliderHtml("len", t("Length"), 0.1, 5, 0.05, fxClamp(len, 0.1, 5), `${(Math.round(len * 100) / 100).toFixed(2)} ${t("s")}`, t("How long the shake lasts"))}
      ${fxSliderHtml("amp", t("Strength"), 0, 100, 1, Math.round((o.amp / FX_SHAKE_LIM.amp[1]) * 100), pct(o.amp / FX_SHAKE_LIM.amp[1]), t("How far the picture moves"))}
      ${fxSliderHtml("freq", t("Speed"), 1, 40, 0.5, o.freq, `${Math.round(o.freq * 10) / 10}/${t("s")}`, t("Shakes a second"))}
      ${fxSliderHtml("decay", t("Dies away"), 0, 100, 1, Math.round(o.decay * 100), pct(o.decay), t("0% does not fade, 100% fades out quickly."))}
      ${fxSliderHtml("attack", t("Eases in"), 0, 90, 1, Math.round(o.attack * 100), pct(o.attack), t("How long it takes to reach full strength"))}
      ${fxSliderHtml("ax", t("Sideways"), 0, 100, 1, Math.round(o.ax * 100), pct(o.ax))}
      ${fxSliderHtml("ay", t("Up and down"), 0, 100, 1, Math.round(o.ay * 100), pct(o.ay))}
      ${fxSliderHtml("rot", t("Twist"), 0, 15, 0.1, o.rot, `${Math.round(o.rot * 10) / 10}°`)}
      ${fxSliderHtml("zs", t("Z shake"), 0, 30, 1, Math.round((o.zs || 0) * 100), pct(o.zs || 0), t("The picture pushes in and out with the shake"))}
      ${fxSliderHtml("zoom", t("Zoom punch"), 0, 50, 1, Math.round(o.zoom * 100), pct(o.zoom), "")}
      ${fxSliderHtml("rough", t("Roughness"), 0, 100, 1, Math.round(o.rough * 100), pct(o.rough), t("0%: one clean wave. 100%: jittery."))}
      ${fxSliderHtml("mb", t("Motion blur"), 0, 200, 5, Math.round((o.mb || 0) * 100), pct(o.mb || 0), t("Exports with it take longer."))}
      <div class="fx-btns">
        <button type="button" class="btn sm" data-fx-act="reseed" title="${esc(t("The same shake, starting another way"))}">${esc(t("Shuffle"))}</button>
        <button type="button" class="btn sm" data-fx-act="all" title="${esc(t("Use these values for every shake"))}">${esc(t("Copy to all shakes"))}</button>
        <button type="button" class="btn sm danger" data-fx-act="delete">${esc(t("Delete"))}</button>
      </div></div>`;
  }
  function beatHtml() {
    const b = st.beat;
    if (!b) return "";
    const mm = m(), rows = mm ? mm.audio.filter((r) => P.waves?.get(r.id)?.peaks?.length) : [];
    if (!rows.length) return `<div class="fx-beat"><div class="small">${esc(t("No sound to listen to yet. Add the music first (Add audio)."))}</div><div class="fx-btns"><button type="button" class="btn sm" data-fx-act="beatClose">${esc(t("Close"))}</button></div></div>`;
    if (!rows.some((r) => r.id === b.row)) b.row = (rows.find((r) => r.kind === "file") || rows[0]).id;
    const found = beatsFound();
    return `<div class="fx-beat">
      <label class="fx-row"><span>${esc(t("Listen to"))}</span><select data-fx-beat="row">${rows.map((r) => `<option value="${esc(r.id)}"${r.id === b.row ? " selected" : ""}>${esc(r.title || t("Audio"))}</option>`).join("")}</select></label>
      ${fxSliderHtml("beatSens", t("How many"), 0, 100, 1, Math.round(b.sens * 100), pct(b.sens), t("Lower keeps only the hardest hits."))}
      ${fxSliderHtml("beatGap", t("At least apart"), 0.1, 2, 0.05, b.gap, `${b.gap.toFixed(2)} ${t("s")}`)}
      <label class="check fx-check"><input type="checkbox" data-fx-beat="scale"${b.scale ? " checked" : ""}><span>${esc(t("Harder hits shake harder"))}</span></label>
      <div class="small fx-beat-n">${esc(found.length === 1 ? t("1 beat found.") : t("{n} beats found.", { n: found.length }))}</div>
      <div class="fx-btns">
        <button type="button" class="btn sm primary" data-fx-act="beatAdd"${found.length ? "" : " disabled"}>${esc(t("Add the shakes"))}</button>
        <button type="button" class="btn sm" data-fx-act="beatMarks"${found.length ? "" : " disabled"} title="${esc(t("Dragged blocks and the playhead snap to the markers"))}">${esc(t("Add markers on the beats"))}</button>
        <button type="button" class="btn sm" data-fx-act="beatClose">${esc(t("Close"))}</button>
      </div></div>`;
  }
  function beatsFound() {
    const b = st.beat, mm = m();
    if (!b || !mm) return [];
    const row = mm.audio.find((r) => r.id === b.row), wave = row && P.waves?.get(row.id);
    if (!row || !wave) return [];
    const key = `${row.id}|${b.sens}|${b.gap}|${wave.peaks.length}|${typeof emState === "function" ? emState(mm) : ""}|${mm.duration}`;
    if (b.key !== key) { b.key = key; b.found = fxBeats(fxRowOutline(mm, row, wave, 50), 50, { sens: b.sens, gap: b.gap }); }
    return b.found;
  }
  function renderShake() {
    const mm = m(), o = sel("shake");
    let html = `<div class="e-title">${esc(t("Shake"))}</div>`;
    if (!mm) html += `<div class="small">${esc(t("Loading…"))}</div>`;
    else {
      const n = list().filter((x) => x.kind === "shake").length, beats = list().filter((x) => x.kind === "shake" && x.beat).length;
      html += `<div class="fx-presets fx-tiles" role="group" aria-label="${esc(t("Shake presets"))}">${FX_SHAKE_PRESETS.map(([k]) => `<button type="button" class="fx-chip fx-tile${(o ? o.preset : st.preset) === k ? " on" : ""}" data-fx-preset="${k}" title="${esc(presetTip(k))}"><i>${fxIcon(FX_SHAKE_ICONS[k])}</i><span>${esc(presetName(k))}</span></button>`).join("")}</div>
        <div class="fx-btns">
          <button type="button" class="btn sm primary" data-fx-act="addShake" title="${esc(t("A shake that starts at the playhead"))}">${esc(t("Add at the playhead"))}</button>
          <button type="button" class="btn sm${st.beat ? " on" : ""}" data-fx-act="beat">${esc(t("Shake on the beats…"))}</button>
          ${beats ? `<button type="button" class="btn sm" data-fx-act="beatClear">${esc(t("Remove the beat shakes"))}</button>` : ""}
        </div>
        ${beatHtml()}
        ${o ? `<div class="fx-btns"><button type="button" class="btn sm${st.floatOpen ? " on" : ""}" data-fx-act="float">${esc(group().length > 1 ? t("Edit {n} shakes", { n: group().length }) : t("Edit shake"))}</button><span class="small fx-sum">${esc(`${(o.to - o.from).toFixed(2)} ${t("s")} · ${pct(o.amp / FX_SHAKE_LIM.amp[1])}`)}</span></div><div class="small">${esc(t("Ctrl+click more shakes on the timeline to edit them together."))}</div>` : `<div class="small">${esc(n ? t("Click a shake on the timeline to change it.") : t("Pick a preset, then add it where the playhead is."))}</div>`}`;
    }
    if (html === st.htmlS || secS.contains(document.activeElement) && document.activeElement.matches("select")) return;
    st.htmlS = html;
    secS.innerHTML = html;
  }
  function renderFloat() {
    const o = m() && P.editing ? sel("shake") : null, show = !!o && st.floatOpen;
    float.hidden = !show;
    if (!show) { st.htmlF = null; return; }
    const html = `<div class="fx-float-head" data-fx-drag><span>${esc(group().length > 1 ? t("Editing {n} shakes", { n: group().length }) : t("Shake settings"))}</span><button type="button" class="fx-float-x" data-fx-act="floatClose" title="${esc(t("Close"))}" aria-label="${esc(t("Close"))}"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div>
      <div class="fx-presets fx-tiles" role="group" aria-label="${esc(t("Shake presets"))}">${FX_SHAKE_PRESETS.map(([k]) => `<button type="button" class="fx-chip fx-tile${o.preset === k ? " on" : ""}" data-fx-preset="${k}" title="${esc(presetTip(k))}"><i>${fxIcon(FX_SHAKE_ICONS[k])}</i><span>${esc(presetName(k))}</span></button>`).join("")}</div>
      ${shakeControls(o)}`;
    if (html !== st.htmlF) { st.htmlF = html; float.innerHTML = html; }
    placeFloat();
  }
  function placeFloat() {
    const r = { width: window.innerWidth, height: window.innerHeight }, b = box.getBoundingClientRect(), w = float.offsetWidth || 560, h = float.offsetHeight || 300;
    const x = st.pos ? st.pos.x : b.left + 16, y = st.pos ? st.pos.y : b.bottom - h - 64;
    float.style.left = `${Math.round(fxClamp(x, 4, Math.max(4, r.width - w - 4)))}px`;
    float.style.top = `${Math.round(fxClamp(y, 4, Math.max(4, r.height - h - 4)))}px`;
  }

  const glowName = (k) => ({ stim: t("Stim blue"), kill: t("Kill red"), gold: t("Gold"), purple: t("Purple"), green: t("Green"), white: t("White") })[k] || k;
  const secs = (x) => `${(Math.round(x * 100) / 100).toFixed(2)} ${t("s")}`;
  function renderGlow() {
    const mm = m(), o = selGlow();
    let html = `<div class="e-title">${esc(t("Impact glow"))}</div>`;
    if (!mm) html += `<div class="small">${esc(t("Loading…"))}</div>`;
    else {
      const cur = o ? o.color : st.glowColor || (FX_GLOW_PRESETS.find((p) => p[0] === st.glowPreset) || FX_GLOW_PRESETS[0])[1];
      html += `<div class="fx-presets fx-tiles" role="group" aria-label="${esc(t("Glow colors"))}">${FX_GLOW_PRESETS.map(([k, col]) => `<button type="button" class="fx-chip fx-tile${(o ? o.color : cur).toLowerCase() === col ? " on" : ""}" data-fx-glow="${k}" style="--tile:${col}" title="${esc(o ? t("Make the glow {name}", { name: glowName(k) }) : t("Add a {name} glow at the playhead", { name: glowName(k) }))}"><i class="fx-dot" aria-hidden="true"></i><span>${esc(glowName(k))}</span></button>`).join("")}<button type="button" class="fx-chip fx-tile" data-fx-act="glowBlink" title="${esc(t("Two quick glows one after the other, at the playhead"))}"><i>${fxIcon(FX_BLINK_ICON)}</i><span>${esc(t("Double blink"))}</span></button></div>`;
      if (!o) {
        const n = list().filter((x) => x.kind === "color" && x.glow > 0).length;
        html += `<div class="small">${esc(n ? t("Click a glow on the timeline to change it.") : t("Click a color to add a glow at the playhead."))}</div>`;
      } else {
        const len = o.to - o.from;
        html += `<div class="fx-ctl">
          <label class="fx-row"><span>${esc(t("Color"))}</span><input type="color" class="fx-color" data-fx-glowcolor value="${esc(o.color)}" aria-label="${esc(t("Color"))}"><output>${esc(o.color.toUpperCase())}</output></label>
          ${fxSliderHtml("gop", t("Strength"), 5, 100, 1, Math.round(o.opacity * 100), pct(o.opacity), "")}
          ${fxSliderHtml("gsize", t("Size"), Math.round(OV_GLOW_LIM[0] * 100), Math.round(OV_GLOW_LIM[1] * 100), 1, Math.round(o.glow * 100), pct(o.glow), t("How far in from the edges it reaches"))}
          ${fxSliderHtml("glen", t("Length"), 0.1, 3, 0.05, fxClamp(len, 0.1, 3), secs(len))}
          ${fxSliderHtml("gfin", t("Flash in"), 0, 1, 0.01, fxClamp(+o.fin || 0, 0, 1), secs(+o.fin || 0), t("How quickly it comes in. 0: at once."))}
          ${fxSliderHtml("gfout", t("Fade away"), 0, 3, 0.01, fxClamp(+o.fout || 0, 0, 3), secs(+o.fout || 0), t("How long it takes to fade away"))}
          <div class="fx-btns">
            <button type="button" class="btn sm" data-fx-act="glowAll" title="${esc(t("Use this look for every glow"))}">${esc(t("Copy to all glows"))}</button>
            <button type="button" class="btn sm danger" data-fx-act="delete">${esc(t("Delete"))}</button>
          </div></div>`;
      }
    }
    if (html === st.htmlG || (secG.contains(document.activeElement) && document.activeElement.matches("input[type=color]"))) return;
    st.htmlG = html;
    secG.innerHTML = html;
  }
  function setGlow(o, key, x) {
    if (key === "gop") o.opacity = fxClamp(x / 100, 0.05, 1);
    else if (key === "gsize") o.glow = fxClamp(x / 100, OV_GLOW_LIM[0], OV_GLOW_LIM[1]);
    else if (key === "glen") o.to = o.from + fxClamp(x, 0.1, 60);
    else if (key === "gfin" || key === "gfout") { const f = key === "gfin" ? "fin" : "fout"; if (x > 0.004) o[f] = fxClamp(x, 0, FX_FADE_MAX); else delete o[f]; }
  }

  const signed = (x) => `${x > 0 ? "+" : ""}${Math.round(x * 100)}`;
  function renderAdj() {
    const mm = m(), o = sel("adjust"), now = tm();
    let html = `<div class="e-title">${esc(t("Color adjustment"))}</div>`;
    if (!mm) html += `<div class="small">${esc(t("Loading…"))}</div>`;
    else if (!o) {
      const n = list().filter((x) => x.kind === "adjust").length;
      html += `<div class="fx-btns"><button type="button" class="btn sm primary" data-fx-act="addAdj" title="${esc(t("Over the clip under the playhead."))}">${esc(t("Add at the playhead"))}</button></div>
        <div class="small">${esc(n ? t("Click one on the timeline to change it.") : t("Changes the color for a stretch of time. With keyframes the values change over time."))}</div>`;
    } else {
      const v = fxAdjustValues(o, now), keys = o.keys || [];
      html += `<div class="fx-ctl">
        ${FX_ADJ_FIELDS.map((f) => fxSliderHtml(f, t(FX_ADJ_NAMES[f]), -100, 100, 1, Math.round(v[f] * 100), signed(v[f]))).join("\n        ")}
        ${typeof kfControls === "function" ? kfControls(keys, now, !!o.smooth).replace(/<div class="small kf-hint">[\s\S]*?<\/div>/, "") : ""}
        <div class="small">${esc(keys.length ? t("Moving a slider sets a keyframe at the playhead.") : t("Add a keyframe, move the playhead, then change a slider."))}</div>
        <div class="fx-btns">
          <button type="button" class="btn sm" data-fx-act="adjReset"${keys.length || !fxAdjNeutral(v) ? "" : " disabled"}>${esc(t("Reset"))}</button>
          <button type="button" class="btn sm danger" data-fx-act="delete">${esc(t("Delete"))}</button>
        </div></div>`;
    }
    if (html === st.htmlA) return;
    st.htmlA = html;
    secA.innerHTML = html;
  }
  const keySig = () => { const o = sel("adjust"), now = tm(); if (!o) return ""; const v = fxAdjustValues(o, now); return `${o.id}|${FX_ADJ_FIELDS.map((f) => Math.round(v[f] * 100)).join("|")}|${(o.keys || []).length}|${kfIndexAt(o.keys, now)}|${kfPrev(o.keys, now)}|${kfNext(o.keys, now)}`; };
  function render() {
    if (st.dead || st.gest) return;
    renderShake();
    renderFloat();
    renderGlow();
    renderAdj();
    st.sig = keySig();
  }

  function setShake(o, key, x) {
    if (key === "len") o.to = o.from + fxClamp(x, 0.1, 60);
    else if (key === "amp") o.amp = fxClamp((x / 100) * FX_SHAKE_LIM.amp[1], 0, FX_SHAKE_LIM.amp[1]);
    else if (key === "freq" || key === "rot") o[key] = fxClamp(x, FX_SHAKE_LIM[key][0], FX_SHAKE_LIM[key][1]);
    else if (key in FX_SHAKE_LIM) o[key] = fxClamp(x / 100, FX_SHAKE_LIM[key][0], FX_SHAKE_LIM[key][1]);
    delete o.preset;
  }
  function setAdjust(o, key, x, now) {
    const val = fxClamp(x / 100, -1, 1);
    if (Array.isArray(o.keys) && o.keys.length) {
      const cur = fxAdjustValues(o, now);
      o.keys = kfPut(o.keys, fxClamp(now, o.from, o.to), { ...cur, [key]: val });
    } else o[key] = val;
  }
  const onInput = (e) => {
    if (e.target.dataset && "fxGlowcolor" in e.target.dataset) {
      const g = selGlow(), col = String(e.target.value || "").toLowerCase();
      if (!g || !/^#[0-9a-f]{6}$/.test(col)) return;
      st.glowLive = true;
      edit(() => { g.color = col; g.preset = (FX_GLOW_PRESETS.find((p) => p[1] === col) || ["custom"])[0]; }, true);
      st.glowLive = false;
      st.glowColor = col;
      const out = e.target.parentElement.querySelector("output");
      if (out) out.textContent = col.toUpperCase();
      return;
    }
    const el = e.target, key = el.dataset?.fx;
    if (!key || el.type !== "range") return;
    const x = +el.value, out = el.parentElement.querySelector("output");
    if (key === "beatSens" || key === "beatGap") {
      if (!st.beat) return;
      if (key === "beatSens") st.beat.sens = fxClamp(x / 100, 0, 1); else st.beat.gap = fxClamp(x, 0.1, 2);
      if (out) out.textContent = key === "beatSens" ? pct(st.beat.sens) : `${st.beat.gap.toFixed(2)} ${t("s")}`;
      const n = beatsFound().length, line = secS.querySelector(".fx-beat-n");
      if (line) line.textContent = n === 1 ? t("1 beat found.") : t("{n} beats found.", { n });
      for (const b of secS.querySelectorAll('[data-fx-act="beatAdd"], [data-fx-act="beatMarks"]')) b.disabled = !n;
      return;
    }
    if (el.closest(".e-fx-glow")) {
      const g = selGlow();
      if (!g) return;
      st.glowLive = true;
      edit(() => setGlow(g, key, x), true);
      st.glowLive = false;
      if (out) out.textContent = key === "gop" || key === "gsize" ? `${Math.round(x)}%` : secs(x);
      return;
    }
    const o = sel(el.closest(".e-fx-adj") ? "adjust" : "shake");
    if (!o) return;
    const now = tm();
    edit(() => { if (o.kind === "shake") for (const g of group()) setShake(g, key, x); else setAdjust(o, key, x, now); }, true);
    if (out) {
      out.textContent = o.kind === "adjust" ? signed(x / 100)
        : key === "len" ? `${x.toFixed(2)} ${t("s")}` : key === "freq" ? `${Math.round(x * 10) / 10}/${t("s")}` : key === "rot" ? `${Math.round(x * 10) / 10}°` : `${Math.round(x)}%`;
    }
  };
  const onChange = (e) => {
    const el = e.target;
    if (el.dataset && "fxGlowcolor" in el.dataset) { remember(); endGesture(); return; }
    if (el.dataset?.fxBeat && st.beat) {
      if (el.dataset.fxBeat === "row") st.beat.row = el.value; else st.beat.scale = !!el.checked;
      el.blur();
      st.htmlS = null;
      render();
      return;
    }
    if (el.dataset?.kf === "smooth") { const o = sel("adjust"); el.blur(); if (o) edit(() => { o.smooth = !!el.checked; }); return; }
    if (el.dataset?.fx && el.type === "range") {
      el.blur();
      if (el.dataset.fx === "beatSens" || el.dataset.fx === "beatGap") { st.beatOpt = { sens: st.beat?.sens, gap: st.beat?.gap, scale: st.beat?.scale }; remember(); return; }
      endGesture();
    }
  };
  const onClick = (e) => {
    const mm = m();
    if (!mm) return;
    const chip = e.target.closest("[data-fx-preset]");
    if (chip) {
      st.preset = chip.dataset.fxPreset;
      remember();
      const o = sel("shake");
      if (o) edit(() => { const p = fxNewShake(st.preset, 0); for (const g of group()) { for (const f of FX_SHAKE_FIELDS) g[f] = p[f]; g.preset = p.preset; } });
      else { st.htmlS = null; render(); }
      return;
    }
    const gt = e.target.closest("[data-fx-glow]");
    if (gt) {
      const p = FX_GLOW_PRESETS.find((x) => x[0] === gt.dataset.fxGlow);
      if (!p) return;
      st.glowPreset = p[0];
      st.glowColor = p[1];
      remember();
      const o = selGlow();
      if (o) edit(() => { o.color = p[1]; o.preset = p[0]; });
      else add(fxNewGlow(p[0], tm()));
      return;
    }
    const kb = e.target.closest("button[data-kf]");
    if (kb) {
      const o = sel("adjust"), now = tm(), k = kb.dataset.kf;
      if (!o) return;
      if (k === "prev" || k === "next") { const to = k === "prev" ? kfPrev(o.keys, now) : kfNext(o.keys, now); if (to !== null) P.seek(to, false, true); return; }
      edit(() => {
        if (k === "add") o.keys = kfPut(o.keys, fxClamp(now, o.from, o.to), fxAdjustValues(o, now));
        else if (k === "remove") {
          const cur = fxAdjustValues(o, now), keys = kfDrop(o.keys || [], now);
          if (keys.length) o.keys = keys; else { delete o.keys; delete o.smooth; Object.assign(o, cur); }
        }
      });
      return;
    }
    const b = e.target.closest("[data-fx-act]");
    if (!b || b.disabled) return;
    const act = b.dataset.fxAct, now = tm();
    if (act === "float" || act === "floatClose") { st.floatOpen = act === "float" ? !st.floatOpen : false; st.htmlS = null; render(); tlRedraw(); return; }
    if (act === "addShake") add(fxNewShake(st.preset, now));
    else if (act === "glowBlink") {
      const proto = selGlow() || fxNewGlow(st.glowPreset, now, st.glowColor), at = selGlow() ? proto.from : now, gl = fxNewBlinks(at, proto);
      if (list().filter(fxIs).length + gl.length > FX_MAX) { flash(t("That is the most effects one edit can hold.")); return; }
      edit((mx) => { if (selGlow()) mx.overlays = mx.overlays.filter((x) => x !== proto); mx.overlays.push(...gl); });
      pick(gl[0].id);
    }
    else if (act === "glowAll") {
      const o = selGlow();
      if (o) edit(() => { for (const x of mm.overlays) if (x !== o && x.kind === "color" && x.glow > 0) { x.color = o.color; x.opacity = o.opacity; x.glow = o.glow; x.preset = o.preset; for (const f of ["fin", "fout"]) if (o[f] > 0) x[f] = o[f]; else delete x[f]; } });
    }
    else if (act === "addAdj") {
      let a = now, z = now + 3;
      try { const sg = emSegments(mm)[emSegmentAt(mm, now)]; if (sg && sg.end - sg.start > 0.1 && now < mm.duration) { a = sg.start; z = sg.end; } } catch {}
      add(fxNewAdjust(a, Math.max(a + 0.1, z)));
    }
    else if (act === "delete" && sel("shake")) { const ids = group().map((g) => g.id); pick(null); edit(() => { mm.overlays = mm.overlays.filter((o) => !ids.includes(o.id)); }); }
    else if (act === "delete") { const id = selId(); if (id) { pick(null); edit(() => { mm.overlays = mm.overlays.filter((o) => o.id !== id); }); } }
    else if (act === "reseed") { const o = sel("shake"); if (o) edit(() => { const seed = Math.floor(Math.random() * 1000); for (const g of group()) g.seed = seed; }); }
    else if (act === "all") {
      const o = sel("shake");
      if (o) edit(() => { for (const x of mm.overlays) if (x.kind === "shake" && x !== o) { for (const f of FX_SHAKE_FIELDS) x[f] = o[f]; if (o.preset) x.preset = o.preset; else delete x.preset; } });
    }
    else if (act === "adjReset") { const o = sel("adjust"); if (o) edit(() => { delete o.keys; delete o.smooth; for (const f of FX_ADJ_FIELDS) o[f] = 0; }); }
    else if (act === "beat") {
      st.beat = st.beat ? null : { row: "", sens: fxClamp(fxNum(st.beatOpt?.sens, 0.35), 0, 1), gap: fxClamp(fxNum(st.beatOpt?.gap, 0.3), 0.1, 2), scale: st.beatOpt?.scale !== false, key: "", found: [] };
      st.htmlS = null;
      render();
    }
    else if (act === "beatClose") { st.beat = null; st.htmlS = null; render(); }
    else if (act === "beatClear") edit(() => { mm.overlays = mm.overlays.filter((o) => !(o.kind === "shake" && o.beat)); });
    else if (act === "beatAdd") {
      const found = beatsFound().slice(0, FX_MAX), bt = st.beat;
      if (!found.length) return;
      const proto = sel("shake");
      edit(() => {
        mm.overlays = mm.overlays.filter((o) => !(o.kind === "shake" && o.beat));
        found.forEach((bx, i) => {
          const o = fxNewShake(st.preset, bx.at);
          if (proto) { for (const f of FX_SHAKE_FIELDS) o[f] = proto[f]; o.to = o.from + (proto.to - proto.from); }
          const next = found[i + 1];
          if (next && o.to > next.at) o.to = Math.max(o.from + 0.1, next.at);
          if (bt.scale) { const k = 0.45 + 0.55 * bx.power; o.amp *= k; o.zoom *= k; o.rot *= k; }
          o.beat = true;
          mm.overlays.push(o);
        });
      });
      st.beatOpt = { sens: bt.sens, gap: bt.gap, scale: bt.scale };
      remember();
      flash(found.length === 1 ? t("1 shake added.") : t("{n} shakes added.", { n: found.length }));
    }
    else if (act === "beatMarks") {
      const found = beatsFound();
      if (typeof emSetMarks !== "function" || !found.length) return;
      emSnapshot(mm);
      emSetMarks(mm, [...emMarkList(mm), ...found.map((x) => x.at)]);
      P.marksSync?.();
      flash(t("Markers added on the beats."));
    }
  };
  float.addEventListener("pointerdown", (e) => {
    const head = e.target.closest("[data-fx-drag]");
    if (!head || e.target.closest("button")) return;
    e.preventDefault();
    const f = float.getBoundingClientRect(), dx = e.clientX - f.left, dy = e.clientY - f.top;
    try { head.setPointerCapture(e.pointerId); } catch {}
    const move = (ev) => { st.pos = { x: ev.clientX - dx, y: ev.clientY - dy }; placeFloat(); };
    const up = () => { head.removeEventListener("pointermove", move); head.removeEventListener("pointerup", up); head.removeEventListener("pointercancel", up); };
    head.addEventListener("pointermove", move);
    head.addEventListener("pointerup", up);
    head.addEventListener("pointercancel", up);
  });
  for (const sec of [secS, secG, secA, float]) {
    sec.addEventListener("input", onInput);
    sec.addEventListener("change", onChange);
    sec.addEventListener("click", onClick);
    sec.addEventListener("mousedown", (e) => { if (e.target.closest("button")) e.preventDefault(); });
  }

  render();
  return {
    paint(now) {
      if (st.dead) return;
      paintShake(now);
      if (!st.gest && keySig() !== st.sig) render();
    },
    css,
    sync() { if (!st.gest) { st.htmlS = st.htmlS && st.beat ? null : st.htmlS; render(); } },
    onSelect(id) {
      if (st.dead) return;
      const o = list().find((x) => x.id === id);
      if (st.multi.length && !st.multi.includes(id)) st.multi = [];
      else if (st.multi.includes(id)) st.multi = st.multi.filter((x) => x !== id);
      st.htmlS = st.htmlF = null;
      render();
      const glow = !!o && o.kind === "color" && o.glow > 0;
      if (fxIs(o) || glow) { try { root.__wsSetTab?.("fx", false); root.__wsOpenSec?.(glow ? secG : o.kind === "shake" ? secS : secA); } catch {} }
    },
    toggleEdit,
    editing() { return st.dead || !st.floatOpen || !P.editing ? [] : group().map((g) => g.id); },
    setEdit(on) { if (!on) { paintShake(-1); st.beat = null; } render(); },
    destroy() { st.dead = true; secS.remove(); secG.remove(); secA.remove(); float.remove(); mask.remove(); box.classList.remove("fx-on"); box.style.removeProperty("--fx-t"); },
  };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { FX_GLOW_PRESETS, FX_GLOW, fxNewGlow, fxNewBlinks, fxGlowAt, FX_KINDS, FX_PATHS, FX_SHAKE_PRESETS, FX_SHAKE_LIM, FX_SHAKE_FIELDS, fxIs, fxNewShake, fxPhases, fxShakeAt, fxShakeCover, fxShakeNorm, fxNewAdjust, fxAdjustNorm, fxNorm, fxAdjustValues, fxSlope, fxAdjustMix, fxOut, fxShakeMix, fxShakeBlur, fxExportOpts, fxFadeAlpha, fxFadeOpts, fxBeats, fxRowOutline };
}
