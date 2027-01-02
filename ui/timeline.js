"use strict";

const tlRulerH = 40;
const tlMarkBarH = 14;
const tlVideoH = 56;
const tlAudioH = 50;
const tlOvH = 30;
const tlPad = 14;
const tlMaxPps = 400;
const tlSnapPx = 6;
const tlFadePx = 7, tlFadeTop = 14;
const tlEdgePx = 10;
const tlClipR = 0;
const tlGripW = 4;
const tlBarStep = 3;
const tlBarW = 2;
const tlDragPx = 3;
const tlIdleFrames = 3;
const tlIdleCheckMs = 250;

const tlSteps = [
  [0.1, [0.02, 0.05]], [0.2, [0.05, 0.1]], [0.5, [0.1, 0.25]], [1, [0.1, 0.25, 0.5]], [2, [0.25, 0.5, 1]],
  [5, [0.5, 1, 2.5]], [10, [1, 2, 5]], [15, [1, 3, 5]], [30, [5, 10]], [60, [5, 10, 15, 30]],
  [120, [10, 30, 60]], [300, [30, 60]], [600, [60, 120, 300]], [1800, [300, 600]], [3600, [600, 1200]],
];

const tlPaths = {
  split: "M12 3v18M8 8l-4 4 4 4M16 8l4 4-4 4",
  freeze: "M12 2v20M3.3 7l17.4 10M3.3 17l17.4-10M9.5 3.5 12 5l2.5-1.5M9.5 20.5 12 19l2.5 1.5M3.6 10l2.5-.6-.6-2.5M20.4 14l-2.5.6.6 2.5M3.6 14l2.5.6-.6 2.5M20.4 10l-2.5-.6.6-2.5",
  vel: "M3 16h4l4-8h4l3 5h3M7 16v.01M11 8v.01M15 8v.01M18 13v.01",
  beats: "M4 19V11M9 19V5M14 19v-9M19 19v-5",
  ripple: "M4 5v14M9 12h11M16 8l4 4-4 4",
  restore: "M4 12a8 8 0 1 0 2.4-5.7M4 4v5h5",
  undo: "M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3",
  redo: "m15 14 5-5-5-5M20 9H10a6 6 0 0 0 0 12h3",
  zoomIn: "M11 4a7 7 0 1 1 0 14a7 7 0 1 1 0-14zM16.2 16.2 21 21M8 11h6M11 8v6",
  zoomOut: "M11 4a7 7 0 1 1 0 14a7 7 0 1 1 0-14zM16.2 16.2 21 21M8 11h6",
  fit: "M4 5v14M20 5v14M7 12h10M7 12l3-3M7 12l3 3M17 12l-3-3M17 12l-3 3",
  film: "M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM7 5v14M17 5v14M3 9h4M3 15h4M17 9h4M17 15h4",
  note: "M9 18V6l10-2v12M9 18a2.5 2.5 0 1 1-5 0a2.5 2.5 0 1 1 5 0zM19 16a2.5 2.5 0 1 1-5 0a2.5 2.5 0 1 1 5 0z",
  level: "M5 19v-4M10 19v-8M15 19V8M20 19V4",
  muted: "M4 9.5v5h3.5l4.5 4v-13l-4.5 4zM16 9.5l5 5M21 9.5l-5 5",
  vol: "M4 9.5v5h3.5l4.5 4v-13l-4.5 4zM16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13",
  eye: "M2.5 12C3.5 10.5 7 6 12 6s8.5 4.5 9.5 6c-1 1.5-4.5 6-9.5 6s-8.5-4.5-9.5-6zM12 9a3 3 0 1 1 0 6a3 3 0 1 1 0-6z",
  eyeOff: "M3 3l18 18M10.6 6.1A9.5 9.5 0 0 1 12 6c5 0 8.5 4.5 9.5 6a17 17 0 0 1-2.8 3.4M6.6 7.6C4.5 9 3.1 11 2.5 12c1 1.5 4.5 6 9.5 6a9 9 0 0 0 4.4-1.1M9.9 9.9a3 3 0 0 0 4.2 4.2",
  solo: "M4 16v-4a8 8 0 0 1 16 0v4M4 15h3v5H4zM17 15h3v5h-3z",
  join: "M12 4v5M12 15v5M4 12h16M7 9l-3 3 3 3M17 9l3 3-3 3",
  names: "M4 6h9l7 6-7 6H4zM8.5 12h.01",
  selAll: "M4 4h16v16H4zM8 12l3 3 5-6",
  keys: "M3 6h18v12H3zM7 10h1M11 10h1M15 10h1M7 14h10",
  full: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5",
  mark: "M6 21V4M6 4h12l-3 4.5 3 4.5H6",
  markOff: "M6 21V4M6 4h12l-3 4.5 3 4.5H6M3 3l18 18",
  markNext: "M4 12h11M11 7l5 5-5 5M20 5v14",
  markPrev: "M20 12H9M13 7l-5 5 5 5M4 5v14",
  trimStart: "M9 4H5v16h4M10 12h10M16 8l4 4-4 4",
  trimEnd: "M15 4h4v16h-4M14 12H4M8 8l-4 4 4 4",
  crop: "M6 2v16h16M2 6h16v16",
  pointer: "M6 3l13 8-6 1.5L10 19z",
  blade: "M4 20 13 11M13 11l6-6a2.1 2.1 0 0 0-3-3l-6 6zM8 8l8 8",
  gapClose: "M4 6v12M20 6v12M8 12h8M8 12l3-3M8 12l3 3M16 12l-3-3M16 12l-3 3",
  lift: "M4 7h16v10H4zM9 7v10M15 7v10",
  ungroup: "M3 6h8v5H3zM13 13h8v5h-8zM11 9l2 2",
  group: "M3 6h8v5H3zM13 13h8v5h-8zM7 11v4h6",
  dup: "M8 8h12v12H8zM4 16V4h12",
  paste: "M9 4h6v3H9zM7 5H5v15h14V5h-2M9 12h6M9 16h4",
  front: "M4 14h8v6H4zM10 4h10v10H10z",
  back: "M10 4h10v10H10zM4 10h8v10H4z",
};
const tlSvg = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
let tlPath2d = null;

function tlPickStep(pps, minLabelPx = 72, minTickPx = 8) {
  let major = tlSteps[tlSteps.length - 1];
  for (const s of tlSteps) if (s[0] * pps >= minLabelPx) { major = s; break; }
  let minor = major[0];
  for (const c of major[1]) if (c * pps >= minTickPx) { minor = c; break; }
  return { major: major[0], minor };
}

function tlFmtTick(sec, step) {
  const tenths = step < 1;
  const total = Math.round(Math.max(0, sec) * (tenths ? 10 : 1));
  const s = tenths ? Math.floor(total / 10) : total;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}${tenths ? "." + (total % 10) : ""}`;
}

function tlFmtPrecise(sec) {
  const cs = Math.round(Math.max(0, sec) * 100);
  const s = Math.floor(cs / 100);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}.${String(cs % 100).padStart(2, "0")}`;
}

function tlSnap(sec, cands, tol) {
  let best = sec, dist = tol, hit = false;
  for (const c of cands) {
    const d = Math.abs(c - sec);
    if (d <= dist) { dist = d; best = c; hit = true; }
  }
  return { at: best, hit, dist: hit ? dist : Infinity };
}

function tlSpanHit(a, b, sec, pps) {
  if (!(b > a)) return null;
  const edge = Math.min(tlEdgePx, ((b - a) * pps) / 3) / pps;
  if (Math.abs(sec - a) <= edge) return "left";
  if (Math.abs(sec - b) <= edge) return "right";
  if (sec > a && sec < b) return "move";
  return null;
}

const tlSelKey = (s) => `${s.row}\u0000${s.seg}`;
const tlSelHas = (list, s) => !!s && list.some((x) => x.row === s.row && x.seg === s.seg);
function tlSelMerge(list, add) {
  const seen = new Set(list.map(tlSelKey)), out = list.map((s) => ({ row: s.row, seg: s.seg }));
  for (const s of add) { const k = tlSelKey(s); if (!seen.has(k)) { seen.add(k); out.push({ row: s.row, seg: s.seg }); } }
  return out;
}
const tlSelToggle = (list, s) => (tlSelHas(list, s) ? list.filter((x) => !(x.row === s.row && x.seg === s.seg)) : tlSelMerge(list, [s]));
function tlSelRect(order, a, b, has) {
  const ra = order.indexOf(a.row), rb = order.indexOf(b.row);
  if (ra < 0 || rb < 0) return [];
  const out = [];
  for (let r = Math.min(ra, rb); r <= Math.max(ra, rb); r++) {
    for (let sg = Math.min(a.seg, b.seg); sg <= Math.max(a.seg, b.seg); sg++) if (has(order[r], sg)) out.push({ row: order[r], seg: sg });
  }
  return out;
}
function tlBandHits(rows, box) {
  const x0 = Math.min(box.x0, box.x1), x1 = Math.max(box.x0, box.x1), y0 = Math.min(box.y0, box.y1), y1 = Math.max(box.y0, box.y1);
  const out = [];
  for (const r of rows) {
    if (!(r.y0 < y1 && r.y1 > y0)) continue;
    for (const p of r.pieces) if (p.x1 - p.x0 >= 0.5 && p.x0 < x1 && p.x1 > x0) out.push({ row: p.row || r.id, seg: p.seg });
  }
  return out;
}
function tlSelShift(list, at, delta) {
  return tlSelMerge([], list.map((s) => (s.seg > at ? { row: s.row, seg: s.seg + delta } : s)));
}

function tlOvRows(items) {
  const rows = [], list = Array.isArray(items) ? items : [];
  let n = 0;
  list.forEach((o, i) => {
    if (o && o.xf) { rows.push(-1); return; }
    let k = 0;
    for (let j = 0; j < i; j++) {
      const p = list[j];
      if (p && o && rows[j] >= 0 && p.from < o.to - 1e-9 && o.from < p.to - 1e-9) k = Math.max(k, rows[j] + 1);
    }
    rows.push(k);
    n = Math.max(n, k + 1);
  });
  return { rows, n };
}
const tlViewSpan = (end) => Math.max(0, end) + Math.max(10, Math.max(0, end) / 3);
const tlSlipStep = (dy, shift, ctrl) => (dy > 0 ? 1 : dy < 0 ? -1 : 0) * (ctrl ? 1 : shift ? 0.05 : 0.25);

function tlDropAt(parts, from, sec) {
  const p = (parts || []).find((q) => !q.gap && q.i !== from && sec >= q.at && sec < q.end);
  return p ? { mode: "beside", k: p.i, after: sec >= (p.at + p.end) / 2 } : { mode: "free" };
}

function tlSelSpans(sels, rowId, clip, segs, a, b) {
  const mine = (sels || []).filter((s) => s.row === rowId);
  if (!mine.length) return [];
  if (clip) return b > a ? [[a, b]] : [];
  return mine.map((s) => segs[s.seg]).filter(Boolean).map((s) => [Math.max(a, s.start), Math.min(b, s.end)]).filter(([lo, hi]) => hi > lo);
}

const tlFmtLen = (sec) => (Math.round(Math.max(0, sec) * 10) / 10).toFixed(1);
const TL_LEVEL_STOPS = [25, 50, 75, 100, 200];
const TL_SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 4];
const TL_FREEZE_LENS = [0.5, 1, 2, 3, 5];
const TL_FREEZE_TINT = "#7fd3ff";
const tlSpeedText = (sp) => `${+(+sp).toFixed(2)}x`;

const tlWaveGain = 2;
function tlPeakMax(peaks, i0, i1) {
  const n = peaks.length;
  let a = Math.floor(i0), b = Math.max(a + 1, Math.ceil(i1));
  if (b <= 0 || a >= n) return 0;
  a = Math.max(0, a);
  b = Math.min(n, b);
  let mx = 0;
  for (let i = a; i < b; i++) { const p = peaks[i]; if (p > mx) mx = p; }
  return mx > 1 ? 1 : mx;
}

function tlHue(color) {
  const s = String(color || "").trim();
  let r, g, b, mm;
  if ((mm = /^#([0-9a-f]{3})$/i.exec(s))) [r, g, b] = [...mm[1]].map((h) => parseInt(h + h, 16));
  else if ((mm = /^#([0-9a-f]{6})/i.exec(s))) [r, g, b] = [0, 2, 4].map((i) => parseInt(mm[1].slice(i, i + 2), 16));
  else if ((mm = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(s))) [r, g, b] = [+mm[1], +mm[2], +mm[3]];
  else return null;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  if (d === 0) return null;
  const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}
const tlHueDist = (a, b) => (a === null || b === null ? 180 : Math.min(Math.abs(a - b), 360 - Math.abs(a - b)));

function tlEllipsize(ctx, text, max) {
  if (ctx.measureText(text).width <= max) return text;
  let lo = 0, hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(text.slice(0, mid) + "…").width <= max) lo = mid; else hi = mid - 1;
  }
  return lo ? text.slice(0, lo) + "…" : "";
}

const tlRowKMin = 1;
const tlRowKMax = 3;
const tlRowKKey = "glint.tl.rowK";
function tlRowScale(k0, dy, base) {
  const k = (Number.isFinite(k0) ? k0 : 1) + (base > 0 && Number.isFinite(dy) ? dy / base : 0);
  return Math.round(Math.min(tlRowKMax, Math.max(tlRowKMin, k)) * 1000) / 1000;
}
function tlRowKParse(s) {
  const k = parseFloat(s);
  return Number.isFinite(k) ? Math.min(tlRowKMax, Math.max(tlRowKMin, k)) : 1;
}

function tlRowName(r) {
  if (!r || r.kind !== "track") return r ? t(r.title) : "";
  if (r.role === "desktop") return t("Desktop");
  if (r.role === "mic") return t("Microphone");
  if (r.role === "game") return t("Game");
  if (r.title === "Mix") return t("Mix");
  if (r.role === "clip") return t("Clip audio");
  return t(r.title);
}

function mountTimeline(host, opts) {  const m = opts.model;
  const dur = () => Math.max(0, +m.duration || 0);
  const st = {
    pps: 100, scrollX: 0, laneW: 0, sbW: 0, dpr: window.devicePixelRatio || 1,
    fitted: true,
    sel: null,
    sels: [],
    selNotify: false,
    markSig: "",
    menu: null,
    thumbs: [],
    waves: new Map(),
    rowsSig: null,
    lanes: [],
    drag: null,
    gest: null,
    hold: null,
    shownT: 0, lastT: NaN, phX: NaN, phVis: null,
    bar: {},
    hatch: null, hatchKey: "", colors: null,
    raf: 0, idleFrames: 0, missedWake: "", dead: false, swallowTimer: 0,
    rowK: 1,
    rdrag: null,
    ovSel: null,
    ovSels: [],
    ovSigShown: "",
    slip: null,
    tcText: "",
    tool: "select",
  };
  st.names = true;
  try { st.names = localStorage.getItem("glint.tl.names") !== "0"; } catch {}
  try { st.velOn = localStorage.getItem("glint.tl.vel") === "1"; } catch {}
  try { st.beatSnap = localStorage.getItem("glint.tl.beats") === "1"; st.ripple = localStorage.getItem("glint.tl.ripple") === "1"; } catch {}
  try { st.rowK = tlRowKParse(localStorage.getItem(tlRowKKey)); } catch {}
  const vidH = () => Math.round(tlVideoH * st.rowK);
  const audH = () => Math.round(tlAudioH * st.rowK);

  host.classList.add("tl");
  const btn = (act, path, title, extra = "") => `<button type="button" class="tl-btn" data-tl-act="${act}" title="${esc(title)}" aria-label="${esc(title)}"${extra}>${tlSvg(path)}</button>`;
  host.innerHTML = `
    <div class="tl-bar" role="toolbar" aria-label="${esc(t("Timeline"))}">
      <span class="tl-tc" role="timer" aria-live="off" title="${esc(t("Playhead"))}">0:00.00</span>
      ${btn("tool-select", tlPaths.pointer, t("Select and move"), ' aria-pressed="true"')}
      ${btn("tool-blade", tlPaths.blade, t("Blade: click the video or an overlay to split it there (C)"), ' aria-pressed="false"')}
      <span class="tl-sep"></span>
      ${btn("split", tlPaths.split, t("Split at the playhead (S)"))}
      ${btn("freeze", tlPaths.freeze, t("Freeze frame at the playhead (H)"))}
      <button type="button" class="tl-btn" data-tl-act="remove"></button>
      <button type="button" class="tl-btn" data-tl-act="mute"></button>
      <span class="tl-level" title="${esc(t("Level of the selected audio segment"))}">${tlSvg(tlPaths.level)}<input type="range" class="tl-range" min="0" max="200" step="5" value="100" data-tl-level aria-label="${esc(t("Segment level"))}"><output class="tl-pct"></output></span>
      <span class="tl-sep"></span>
      ${btn("undo", tlPaths.undo, t("Undo (Ctrl+Z)"))}
      ${btn("redo", tlPaths.redo, t("Redo (Ctrl+Y)"))}
      <span class="tl-sp"></span>
      ${btn("zoom-out", tlPaths.zoomOut, t("Zoom out (-)"))}
      ${btn("zoom-in", tlPaths.zoomIn, t("Zoom in (+)"))}
      ${btn("fit", tlPaths.fit, t("Fit the whole clip (Shift+F)"))}
      ${btn("names", tlPaths.names, t("Names on the audio"), ' aria-pressed="true"')}
      ${btn("beats", tlPaths.beats, t("Snap to the beats of the sound (they show on the ruler)"), ' aria-pressed="false"')}
      ${btn("ripple", tlPaths.ripple, t("Ripple: later clips follow when you trim an end (hold Shift for the opposite)"), ' aria-pressed="false"')}
      <span class="tl-sep"></span>
      <button type="button" class="btn sm tl-add" data-tl-act="add" title="${esc(t("Add an audio file as a new track"))}">${ICON.plus}<span>${esc(t("Add audio"))}</span></button>
    </div>
    <div class="tl-rowsbar" hidden></div>
    <div class="tl-body">
      <div class="tl-heads"><div class="tl-corner"></div><div class="tl-hrows"></div></div>
      <div class="tl-lanes">
        <div class="tl-ruler" data-tl-ruler title="${esc(t("Click or drag to move the playhead"))}"><canvas></canvas><div class="tl-ph-k" data-tl-ph></div><div class="tl-bmks"></div></div>
        <div class="tl-rows"></div>
        <div class="tl-marks"><div class="tl-bmls"></div><div class="tl-cuts"></div><div class="tl-xfs"></div><div class="tl-pdrop" hidden></div><div class="tl-ph"></div></div>
        <div class="tl-band" hidden></div>
        <div class="tl-tip" hidden></div>
      </div>
    </div>
    <div class="tl-sbar"><div></div><div class="tl-scroll"><div class="tl-spacer"></div></div></div>
    <div class="tl-grip" role="separator" aria-orientation="horizontal" aria-label="${esc(t("Track height"))}" title="${esc(t("Drag to make the tracks taller or shorter. Double-click to reset."))}"><span></span></div>`;
  const q = (sel) => host.querySelector(sel);
  const el = {
    bar: q(".tl-bar"), rowsbar: q(".tl-rowsbar"), body: q(".tl-body"), sbar: q(".tl-sbar"), grip: q(".tl-grip"), hrows: q(".tl-hrows"), lanes: q(".tl-lanes"), rows: q(".tl-rows"),
    ruler: q(".tl-ruler canvas"), phK: q(".tl-ph-k"), ph: q(".tl-ph"), cuts: q(".tl-cuts"), xfs: q(".tl-xfs"), tip: q(".tl-tip"), band: q(".tl-band"),
    bNames: q('[data-tl-act="names"]'), bBeats: q('[data-tl-act="beats"]'), bRipple: q('[data-tl-act="ripple"]'), bFit: q('[data-tl-act="fit"]'),
    bmFlags: q(".tl-bmks"), bmLines: q(".tl-bmls"), tc: q(".tl-tc"), bSelect: q('[data-tl-act="tool-select"]'), bBlade: q('[data-tl-act="tool-blade"]'),
    pdrop: q(".tl-pdrop"),
    scroll: q(".tl-scroll"), spacer: q(".tl-spacer"),
    level: q("[data-tl-level]"), levelPct: q(".tl-level .tl-pct"), levelBox: q(".tl-level"),
    bSplit: q('[data-tl-act="split"]'), bFreeze: q('[data-tl-act="freeze"]'), bRemove: q('[data-tl-act="remove"]'), bMute: q('[data-tl-act="mute"]'),
    bUndo: q('[data-tl-act="undo"]'), bRedo: q('[data-tl-act="redo"]'), bOut: q('[data-tl-act="zoom-out"]'), bIn: q('[data-tl-act="zoom-in"]'),
  };
  const rulerCtx = el.ruler.getContext("2d");

  function keyTip(label, cmd) {
    const k = keyName(cmd);
    return k ? `${label} (${k})` : label;
  }
  function keyName(cmd) {
    try { return String(opts.keyText(cmd) || ""); } catch (e) { console.warn("Glint timeline: keyText failed", cmd, e); return ""; }
  }
  function barTips() {
    const set = (b, title) => { if (b.title !== title) { b.title = title; b.setAttribute("aria-label", title); } };
    set(el.bSplit, keyTip(t("Split at the playhead"), "split"));
    set(el.bFreeze, keyTip(t("Freeze frame at the playhead"), "freeze"));
    set(el.bUndo, keyTip(t("Undo"), "undo"));
    set(el.bRedo, keyTip(t("Redo"), "redo"));
    set(el.bOut, keyTip(t("Zoom out"), "zoomOut"));
    set(el.bIn, keyTip(t("Zoom in"), "zoomIn"));
    set(el.bFit, keyTip(t("Fit the whole clip"), "fit"));
    set(el.bBlade, keyTip(t("Blade: click the video or an overlay to split it there"), "blade"));
  }
  barTips();

  const endT = () => (typeof emEnd === "function" ? emEnd(m) : dur());
  const vspan = () => tlViewSpan(endT());
  const maxT = () => vspan();
  const X = (sec) => tlPad + sec * st.pps - st.scrollX;
  const timeAtX = (x) => (x + st.scrollX - tlPad) / st.pps;
  const contentW = () => vspan() * st.pps + 2 * tlPad;
  const minPps = () => (st.laneW > 2 * tlPad + 10 && vspan() > 0 ? (st.laneW - 2 * tlPad) / vspan() : 1);
  const maxPps = () => Math.max(tlMaxPps, minPps());
  const inval = { all: true, ruler: true, size: true, lanes: new Set() };
  function wake() {
    st.idleFrames = 0;
    if (!st.raf && !st.dead) st.raf = requestAnimationFrame(frame);
  }
  const markAll = () => { inval.all = inval.ruler = true; wake(); };
  const markLane = (id) => { inval.lanes.add(id); wake(); };
  const markRuler = () => { inval.ruler = true; wake(); };
  const markSize = () => { inval.size = true; wake(); };
  const hasParts = () => Array.isArray(m.parts) && m.parts.length > 0;
  const noFootage = () => typeof emNoFootage === "function" && emNoFootage(m);
  const gapAt = (sec) => (m.parts && !noFootage() ? emGapAt(m, sec) : -1);
  const segGap = (i) => !!m.parts && emSegIsGap(m, i);
  const ovItems = () => (Array.isArray(m.overlays) ? m.overlays : []);
  const ovSig = () => ovItems().map((o) => `${o.id}:${o.from}:${o.to}${o.kind === "text" || o.kind === "mask" ? `:${o.text}` : ""}`).join("|");
  let ovCache = { sig: null, rows: [], n: 0 };
  const ovLayout = () => { const s = ovSig(); if (ovCache.sig !== s) ovCache = { sig: s, ...tlOvRows(ovItems()) }; return ovCache; };
  const ovN = () => ovLayout().n;
  const ovById = (id) => ovItems().find((o) => o.id === id) || null;
  const rowsTop = () => tlRulerH + ovN() * tlOvH;
  const lockedCut = (c) => hasParts() && emCutLocked(m, c);
  const srcAt = (sec) => (hasParts() ? emToSrc(m, sec) : sec);
  const pieceSpeedAt = (sec) => (hasParts() ? emParts(m)[emPartAt(m, sec)]?.speed || 1 : 1);

  function setScroll(x) {
    const mx = Math.max(0, contentW() - st.laneW);
    const v = Math.min(mx, Math.max(0, x));
    if (v === st.scrollX) return;
    st.scrollX = v;
    if (Math.abs(el.scroll.scrollLeft - v) >= 1) el.scroll.scrollLeft = v;
    markAll();
  }
  function syncSpacer() {
    el.spacer.style.width = `${Math.max(0, contentW() - st.laneW) + st.sbW}px`;
  }
  function setPps(p) {
    if (!st.laneW) return;
    const v = Math.min(maxPps(), Math.max(minPps(), p));
    st.fitted = v <= minPps() * 1.0001;
    if (v !== st.pps) { st.pps = v; markAll(); }
    syncSpacer();
  }
  function zoomAround(factor, x) {
    const at = timeAtX(x);
    setPps(st.pps * factor);
    syncSpacer();
    setScroll(tlPad + at * st.pps - x);
    updateBar();
  }
  function zoom(factor) {
    if (!(factor > 0)) throw new Error(`timeline zoom: bad factor ${factor}`);
    const xp = X(st.shownT);
    if (xp >= 0 && xp <= st.laneW) return zoomAround(factor, xp);
    setPps(st.pps * factor);
    setScroll(tlPad + st.shownT * st.pps - st.laneW / 2);
    updateBar();
  }
  function fit() {
    st.fitted = true;
    if (!st.laneW) return;
    setPps(minPps());
    setScroll(0);
    updateBar();
  }

  const rowSig = () => `${ovN()}|` + emLanes(m).map((r) => `${r.id}/${r.kind}`).join("|");
  function headHtml(r, i) {
    const file = r.kind === "lane";
    return `<div class="tl-head${r.muted ? " off" : ""}" data-tl-row="${esc(r.id)}" style="height:${audH()}px">
      <div class="tl-hline">
        <span class="tl-htag">A${i + 1}</span>
        <button type="button" class="tl-btn tl-hmute" data-tl-act="row-mute" data-tl-row="${esc(r.id)}"></button>
        <span class="tl-hname"></span>
        <button type="button" class="tl-btn tl-hx" data-tl-act="row-remove" data-tl-row="${esc(r.id)}" title="${esc(file ? t("Remove this audio file") : t("Delete this track from the result"))}" aria-label="${esc(file ? t("Remove this audio file") : t("Delete this track from the result"))}">${ICON.trash}</button>
      </div>
      <div class="tl-hline"><input type="range" class="tl-range" min="0" max="200" step="1" data-tl-vol="${esc(r.id)}" aria-label="${esc(t("Track volume"))}"><output class="tl-pct"></output></div>
    </div>`;
  }
  function buildRows() {
    st.rowsSig = rowSig();
    const ovTip = esc(t("Drag a block to move it, an end to trim it, up or down to change what is in front."));
    const ovRows = Array.from({ length: ovN() }, (_, i) => ovN() - 1 - i);
    el.hrows.innerHTML = ovRows.map((k) => `<div class="tl-head tl-head-ov" style="height:${tlOvH}px" title="${ovTip}"><span class="tl-htag">V${k + 2}</span><span class="tl-hname">${esc(t("Overlays"))}</span></div>`).join("") +
      `<div class="tl-head tl-head-video" style="height:${vidH()}px" title="${esc(opts.title || t("Video"))}" aria-label="${esc(t("Video"))}"><span class="tl-htag">V1</span>${tlSvg(tlPaths.film)}<span class="tl-hname">${esc(t("Video"))}</span></div>` + emLanes(m).map(headHtml).join("") +
      `<div class="tl-head tl-head-add"><button type="button" class="tl-btn tl-hadd" data-tl-act="add" title="${esc(t("Add an audio file as a new track"))}" aria-label="${esc(t("Add an audio file as a new track"))}">${ICON.plus}</button><span class="tl-hname">${esc(t("Add audio"))}</span>` +
      `<button type="button" class="tl-rmode" data-tl-act="rows-mode" role="switch" aria-checked="false" hidden title="${esc(t("Show every audio track as its own row"))}">${esc(t("Every track"))}</button></div>`;
    const list = [...ovRows.map((k) => ({ id: `ov${k}`, kind: "ov", k, h: tlOvH })), { id: "video", kind: "video", h: vidH() }, ...emLanes(m).map((r) => ({ id: r.id, kind: r.kind, h: audH() }))];
    el.rows.innerHTML = list.map((L) => `<div class="tl-lane" data-tl-lane="${esc(L.id)}" data-tl-kind="${L.kind}" style="height:${L.h}px"><canvas></canvas></div>`).join("");
    el.cuts.innerHTML = "";
    st.markSig = "";
    const els = el.rows.querySelectorAll(".tl-lane");
    st.lanes = list.map((L, i) => {
      const canvas = els[i].firstChild;
      return { ...L, el: els[i], canvas, ctx: canvas.getContext("2d") };
    });
    markSize();
    markAll();
    growHost();
    fitHost();
  }
  // It only grows, so that nothing jumps when a track is deleted. A height the player chose goes first (--ws-tl).
  let fitted = 2;
  function fitHost() {
    const n = Math.min(4, m.audio.filter((r) => r.kind === "track").length);
    if (n <= fitted) return;
    fitted = n;
    host.closest(".viewer")?.style.setProperty("--ws-tl-fit", `${el.bar.offsetHeight + tlRulerH + tlVideoH + n * tlAudioH + el.sbar.offsetHeight + el.grip.offsetHeight + 1}px`);
  }
  function applyRowK() {
    for (const L of st.lanes) {
      if (L.kind === "ov") continue;
      L.h = L.kind === "video" ? vidH() : audH();
      L.el.style.height = `${L.h}px`;
    }
    for (const h of el.hrows.querySelectorAll(".tl-head")) {
      if (h.classList.contains("tl-head-ov") || h.classList.contains("tl-head-add")) continue;
      h.style.height = `${h.classList.contains("tl-head-video") ? vidH() : audH()}px`;
    }
    markSize();
    markAll();
    growHost();
  }
  function growHost() {
    const want = st.rowK > tlRowKMin
      ? `${Math.ceil(el.bar.offsetHeight + el.body.scrollHeight + el.sbar.offsetHeight + el.grip.offsetHeight + (host.offsetHeight - host.clientHeight))}px`
      : "";
    if (host.style.getPropertyValue("--tl-want") === want) return;
    if (want) host.style.setProperty("--tl-want", want); else host.style.removeProperty("--tl-want");
  }
  const rowsBase = () => tlVideoH + emLanes(m).length * tlAudioH;
  function saveRowK() {
    try { if (st.rowK > tlRowKMin) localStorage.setItem(tlRowKKey, String(st.rowK)); else localStorage.removeItem(tlRowKKey); } catch {}
  }
  function onGripDown(e) {
    if (e.button !== 0 || st.drag) return;
    e.preventDefault();
    st.rdrag = { y: e.clientY, k0: st.rowK, base: rowsBase(), moved: false };
    host.classList.add("tl-dragging");
    host.dataset.tlDrag = "rows";
    window.addEventListener("mousemove", onGripMove);
    window.addEventListener("mouseup", onGripUp);
  }
  function onGripMove(e) {
    const d = st.rdrag;
    if (!d) return;
    if (!d.moved && Math.abs(e.clientY - d.y) < tlDragPx) return;
    d.moved = true;
    const k = tlRowScale(d.k0, e.clientY - d.y, d.base);
    if (k !== st.rowK) { st.rowK = k; applyRowK(); }
  }
  function endGrip() {
    window.removeEventListener("mousemove", onGripMove);
    window.removeEventListener("mouseup", onGripUp);
    if (!st.rdrag) return;
    st.rdrag = null;
    host.classList.remove("tl-dragging");
    delete host.dataset.tlDrag;
  }
  function onGripUp(e) {
    const moved = !!st.rdrag?.moved;
    endGrip();
    saveRowK();
    // A drag that ends outside the timeline must not count as a click on the viewer's backdrop.
    if (moved || !host.contains(e.target)) swallowClick();
  }
  function onGripDbl(e) {
    e.preventDefault();
    if (st.rowK === 1) return;
    st.rowK = 1;
    applyRowK();
    saveRowK();
  }
  function updateHeads() {
    for (const r of [...m.audio.filter((x) => x.kind === "track"), ...(m.lanes || [])]) {
      const h = el.hrows.querySelector(`.tl-head[data-tl-row="${CSS.escape(r.id)}"]`);
      if (!h) continue;
      h.classList.toggle("off", !!r.muted);
      const name = h.querySelector(".tl-hname");
      const shown = tlRowName(r);
      if (name.textContent !== shown) name.textContent = shown;
      const hint = typeof emRowHint === "function" ? emRowHint(m, r) : "";
      const tip = hint ? `${shown}\n${t(hint)}` : shown;
      if (name.title !== tip) name.title = tip;
      const mb = h.querySelector(".tl-hmute");
      const key = r.muted ? "m" : "v";
      if (mb.dataset.tlState !== key) {
        mb.dataset.tlState = key;
        mb.innerHTML = r.muted ? PICON.mute : PICON.vol;
        const label = r.muted ? t("Unmute this track") : t("Mute this track");
        mb.title = label;
        mb.setAttribute("aria-label", label);
        mb.setAttribute("aria-pressed", String(!!r.muted));
      }
      const pct = Math.round(r.volume * 100);
      const range = h.querySelector("[data-tl-vol]");
      if (st.gest?.el !== range && +range.value !== pct) range.value = pct;
      const out = h.querySelector(".tl-pct");
      const txt = t("{pct}%", { pct });
      if (out.textContent !== txt) out.textContent = txt;
    }
  }
  function syncRows() {
    if (rowSig() !== st.rowsSig) buildRows();
    updateHeads();
  }

  const sameSel = (a, b) => (a === b) || (!!a && !!b && a.row === b.row && a.seg === b.seg);
  function normSel(sel) {
    if (!sel) return null;
    if (sel.row !== "video" && !emRow(m, sel.row)) return null;
    const n = m.removed.length;
    const seg = Math.min(n - 1, Math.max(0, Math.floor(+sel.seg || 0)));
    return { row: sel.row, seg };
  }
  const selValid = (s) => !!s && Number.isInteger(s.seg) && s.seg >= 0 && s.seg < m.removed.length && (s.row === "video" || !!emRow(m, s.row));
  function setSels(list, primary) {
    const next = tlSelMerge([], (list || []).filter(selValid));
    const prim = primary && tlSelHas(next, primary) ? { row: primary.row, seg: primary.seg } : next.length ? { ...next[next.length - 1] } : null;
    const same = sameSel(prim, st.sel) && next.length === st.sels.length && next.every((s, i) => sameSel(s, st.sels[i]));
    if (same && !st.selNotify) return;
    st.selNotify = false;
    st.sels = next;
    st.sel = prim;
    if (next.length) { st.ovSel = null; st.ovSels = []; }
    markAll();
    updateBar();
    opts.onSelect?.(prim ? { ...prim } : null, next.map((s) => ({ ...s })));
  }
  function setSel(sel) {
    const one = normSel(sel);
    setSels(one ? [one] : [], one);
  }
  const validateSel = () => setSels(st.sels, st.sel);
  function shiftSels(at, delta) {
    const map = (s) => (s && s.seg > at ? { row: s.row, seg: s.seg + delta } : s);
    st.sels = tlSelShift(st.sels, at, delta);
    st.sel = map(st.sel);
    st.selNotify = true;
  }
  const rowOrder = () => ["video", ...m.audio.map((r) => r.id)];
  function pieceExists(rowId, seg) {
    if (!(seg >= 0 && seg < m.removed.length)) return false;
    if (rowId === "video") return true;
    const row = emRow(m, rowId);
    if (!row) return false;
    if (row.kind !== "file") return !segGap(seg);
    const s = emSegments(m)[seg];
    return Math.min(s.end, emRowEnd(m, row)) - Math.max(s.start, row.offset) > 1e-6;
  }
  const allPieces = () => rowOrder().flatMap((id) => m.removed.map((_, i) => ({ row: id, seg: i })).filter((s) => pieceExists(s.row, s.seg)));
  const selAudio = () => st.sels.filter((s) => s.row !== "video").map((s) => ({ ...s, r: emRow(m, s.row) })).filter((s) => s.r && s.seg < s.r.gains.length);
  function refAudio() {
    const list = selAudio();
    return list.find((s) => sameSel(s, st.sel)) || list[0] || null;
  }
  function selSegs(list = st.sels) {
    const out = [];
    if (st.sel && list.some((s) => sameSel(s, st.sel))) out.push(st.sel.seg);
    for (const s of list) if (!out.includes(s.seg)) out.push(s.seg);
    return out;
  }

  const canSplitAt = (sec) => {
    if (!(sec > 0 && sec < dur()) || gapAt(sec) >= 0) return false;
    const seg = emSegments(m)[emSegmentAt(m, sec)];
    return !!seg && sec - seg.start >= EM_MIN_SEG && seg.end - sec >= EM_MIN_SEG;
  };
  const isClip = (id) => !!id && id !== "video" && emRow(m, id)?.kind === "file";
  function removePlan() {
    const segs = selSegs(st.sels.filter((s) => !isClip(s.row))).filter((i) => !segGap(i));
    if (!segs.length) return { restore: false, segs, ok: false };
    const restore = !!m.removed[segs[0]];
    const kept = m.removed.filter((r, i) => !r && !segGap(i)).length;
    const losing = segs.filter((i) => !m.removed[i]).length;
    return { restore, segs, ok: restore || (losing > 0 && kept - losing >= 1) };
  }
  function setBtn(b, key, disabled, html, title) {
    const prev = st.bar[key];
    const sig = `${disabled}|${title}`;
    if (prev?.sig === sig && prev.html === html) return;
    if (!prev || prev.html !== html) b.innerHTML = html;
    b.disabled = disabled;
    b.title = title;
    b.setAttribute("aria-label", title);
    st.bar[key] = { sig, html };
  }
  const rowsInfo = () => { try { return opts.rowsInfo?.() || null; } catch (e) { console.error("Glint timeline: rowsInfo failed", e); return null; } };
  function updateRowsBar() {
    const info = rowsInfo(), sw = el.hrows.querySelector(".tl-rmode");
    if (sw) {
      const show = !!info && info.ready;
      if (sw.hidden === show) sw.hidden = !show;
      const on = String(!!info && info.mode === "titles");
      if (sw.getAttribute("aria-checked") !== on) { sw.setAttribute("aria-checked", on); sw.classList.toggle("on", on === "true"); }
    }
    const o = info?.offer;
    const html = o ? `<span class="tl-rows-msg">${esc(t("{n} audio rows. By role it would be {k}.", { n: o.before, k: o.after }))}${o.mixes ? " " + esc(t("Mixes that doubled the sound are left out.")) : ""}</span>` +
      `<button type="button" class="btn sm" data-tl-act="rows-simplify">${esc(t("Simplify the audio rows"))}</button>` +
      `<button type="button" class="tl-btn tl-rows-x" data-tl-act="rows-dismiss" title="${esc(t("Not now"))}" aria-label="${esc(t("Not now"))}">${tlSvg("M6 6l12 12M18 6 6 18")}</button>` : "";
    if (html !== st.rowsBarHtml) { st.rowsBarHtml = html; el.rowsbar.innerHTML = html; el.rowsbar.hidden = !html; }
  }
  function updateBar() {
    updateRowsBar();
    const plan = removePlan(), removed = plan.restore;
    setBtn(el.bRemove, "remove", !plan.ok, tlSvg(removed ? tlPaths.restore : tlPaths.trash),
      removed ? keyTip(t("Restore segment"), "remove") : keyTip(t("Delete segment"), "remove"));
    const ref = refAudio(), row = ref?.r || null;
    const gain = row ? levelOf(ref) ?? 1 : 1;
    setBtn(el.bMute, "mute", !row, gain === 0 ? PICON.mute : PICON.vol,
      row && gain === 0 ? keyTip(t("Unmute segment"), "mute") : keyTip(t("Mute segment"), "mute"));
    el.bMute.classList.toggle("on", !!row && gain === 0);
    el.level.disabled = !row;
    el.levelBox.classList.toggle("off", !row);
    const pct = Math.round(gain * 100);
    if (st.gest?.el !== el.level && +el.level.value !== pct) el.level.value = pct;
    el.levelPct.textContent = row ? t("{pct}%", { pct }) : "";
    el.bOut.disabled = st.pps <= minPps() * 1.0001;
    el.bIn.disabled = st.pps >= maxPps() * 0.9999;
    if (el.bNames) { el.bNames.classList.toggle("on", st.names); el.bNames.setAttribute("aria-pressed", String(st.names)); }
    for (const [b, on] of [[el.bBeats, !!st.beatSnap], [el.bRipple, !!st.ripple]]) if (b) { b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); }
    updateBarCheap(st.shownT, true);
  }
  function updateBarCheap(sec, force) {
    const split = canSplitAt(sec), u = m.undo.length > 0, r = m.redo.length > 0;
    if (!force && st.bar.cheap && st.bar.cheap[0] === split && st.bar.cheap[1] === u && st.bar.cheap[2] === r) return;
    st.bar.cheap = [split, u, r];
    el.bSplit.disabled = !split;
    el.bUndo.disabled = !u;
    el.bRedo.disabled = !r;
  }

  function changed(what, rows = true) {
    markAll();
    if (rows) syncRows();
    validateSel();
    syncSpacer();
    updateBar();
    opts.onChange?.(what);
  }
  const ovApi = () => { try { return opts.ovApi?.() || null; } catch { return null; } };
  const fxApi = () => { try { return opts.fxApi?.() || null; } catch { return null; } };
  const cvApi = () => { try { return opts.cvApi?.() || null; } catch { return null; } };
  const isMedia = (o) => !!o && ["image", "gif", "video"].includes(o.kind);
  function pickOv(id) {
    if (id && st.sels.length) setSels([], null);
    if (st.ovSel !== (id || null) || st.ovSels.length > 1) { st.ovSel = id || null; st.ovSels = id ? [id] : []; markAll(); }
    try { opts.onOverlayPick?.(id || null); } catch (e) { console.error("Glint timeline: onOverlayPick failed", e); }    ovSelsTold();
  }
  const ovSelsTold = () => { try { opts.onOverlaySels?.(ovSelIds()); } catch (e) { console.error("Glint timeline: onOverlaySels failed", e); } };
  const ovSelIds = () => (st.ovSel ? [st.ovSel, ...st.ovSels.filter((x) => x !== st.ovSel)] : []).filter((id) => !!ovById(id));
  const ovIsSel = (id) => !!id && (st.ovSel === id || (!!st.ovSel && st.ovSels.includes(id)));
  function setOvSel(ids, prim) {
    const L = [...new Set(ids || [])].filter((id) => !!ovById(id));
    const p = L.includes(prim) ? prim : L[L.length - 1] || null;
    if (p && st.sels.length) setSels([], null);
    if (p === st.ovSel && L.length === st.ovSels.length && L.every((x) => st.ovSels.includes(x))) return;
    const told = p !== st.ovSel;
    st.ovSel = p;
    st.ovSels = p ? L : [];
    markAll();
    if (told) try { opts.onOverlayPick?.(p); } catch (e) { console.error("Glint timeline: onOverlayPick failed", e); }
    ovSelsTold();
  }
  function toggleOv(id) {
    const L = ovSelIds();
    if (!L.length) return pickOv(id);
    if (L.includes(id)) { const rest = L.filter((x) => x !== id); return setOvSel(rest, st.ovSel === id ? rest[rest.length - 1] : st.ovSel); }
    setOvSel([...L, id], id);
  }
  function doOvRemoveMany(ids) {
    const want = new Set(ids.filter((id) => !!ovById(id)));
    if (!want.size) return false;
    if (want.size === 1) return doOvRemove([...want][0]);
    pickOv(null);
    emSnapshot(m);
    m.overlays = m.overlays.filter((o) => !want.has(o.id));
    changed("overlay");
    ovChanged();
    return true;
  }
  function selectAllOv() {
    const { rows } = ovLayout(), items = ovItems(), k = rows[items.findIndex((o) => o.id === st.ovSel)];
    const row = items.filter((o, i) => rows[i] === k).map((o) => o.id), have = ovSelIds();
    const next = row.every((id) => have.includes(id)) ? items.map((o) => o.id) : row;
    setOvSel(next, st.ovSel);
    return next.length > 0;
  }
  function doOvRemove(id) {
    const o = ovById(id);
    if (!o) return false;
    const api = ovApi();
    if (typeof api?.remove === "function") {
      try { api.remove(id); } catch (e) { console.error("Glint timeline: ov.remove failed", e); return false; }
      if (ovById(id)) return false;
    } else {
      emSnapshot(m);
      m.overlays.splice(m.overlays.indexOf(o), 1);
      changed("overlay");
    }
    if (st.ovSel === id) st.ovSel = null;
    st.ovSels = st.ovSels.filter((x) => x !== id);
    ovChanged();
    return true;
  }
  function doOvOrder(id, front) {
    const L = ovItems(), i = L.findIndex((o) => o.id === id);
    if (i < 0 || (front ? i === L.length - 1 : i === 0)) return false;
    emSnapshot(m);
    const [o] = L.splice(i, 1);
    if (front) L.push(o); else L.unshift(o);
    ovChanged();
    changed("overlay");
    return true;
  }
  function ovChanged() {
    st.ovSigShown = ovSig();
    if (rowSig() !== st.rowsSig) buildRows();
    if (st.ovSel && !ovById(st.ovSel)) st.ovSel = null;
    st.ovSels = st.ovSel ? st.ovSels.filter((x) => !!ovById(x)) : [];
    markAll();
    syncSpacer();
  }
  function doSplit(at = st.shownT, only) {
    const under = (r) => !!r && at > r.offset + EM_MIN_SEG - 1e-9 && at < r.offset + r.length - EM_MIN_SEG + 1e-9;
    let piece = false;
    const clips = [];
    if (only) { if (only.clip) clips.push(only.clip); else piece = true; }
    else if (!st.sels.length && st.ovSel) return doOvSplit(st.ovSel, at);
    else if (!st.sels.length) piece = true;
    else {
      const segAll = emSegments(m);
      for (const s of st.sels) {
        if (isClip(s.row)) { clips.push(s.row); continue; }
        const sg = segAll[s.seg];
        if (sg && at > sg.start + 1e-6 && at < sg.end - 1e-6) piece = true;
      }
    }
    piece = piece && canSplitAt(at);
    const cl = [...new Set(clips)].filter((id) => under(emRow(m, id)));
    if (!piece && !cl.length) return false;
    const P = piece ? emParts(m)[emPartAt(m, at)] : null, g = P && m.parts ? m.parts[P.i]?.group : null;
    if (cl.length || g || !piece) return doSplitClips(cl, at, piece);
    emSnapshot(m);
    const c = emSplit(m, at);
    if (c < 0) throw new Error(`timeline: emSplit refused ${at} although canSplitAt allowed it`);
    shiftSels(c, 1);
    changed("split");
    return true;
  }
  function doSplitClips(ids, sec, piece) {
    const groups = new Set(), clipIds = new Set(ids);
    for (const id of ids) { const r = emRow(m, id); if (r?.group) groups.add(r.group); }
    if (piece && m.parts && emPartAt(m, sec) >= 0) { const g = m.parts[emPartAt(m, sec)]?.group; if (g) groups.add(g); }
    return layout(() => {
      let any = false;
      if (piece) any = emSplitAt(m, sec) || any;
      for (const g of groups) {
        for (const r of m.audio) if (r.kind === "file" && r.group === g) clipIds.add(r.id);
        emParts(m).forEach((p) => { if (m.parts[p.i]?.group === g && sec > p.at + EM_MIN_SEG && sec < p.end - EM_MIN_SEG) any = emSplitAt(m, sec) || any; });
      }
      for (const id of clipIds) any = emSplitClip(m, id, sec) || any;
      for (const g of groups) {
        const g2 = `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
        for (const r of m.audio) if (r.kind === "file" && r.group === g && r.offset >= sec - 1e-6) r.group = g2;
        emParts(m).forEach((p) => { if (m.parts[p.i]?.group === g && p.at >= sec - 1e-6) m.parts[p.i].group = g2; });
      }
      emTidyGroups(m);
      return any;
    }) && (relaid("split"), true);
  }
  function groupMove(g, dt, skip) {
    const clips = m.audio.filter((r) => r.kind === "file" && r.group === g);
    const parts = emParts(m).filter((p) => m.parts?.[p.i]?.group === g && m.parts[p.i] !== skip);
    dt = Math.max(dt, -Math.min(Infinity, ...clips.map((r) => r.offset), ...parts.map((p) => p.at)));
    if (dt < 0) for (const p of parts) dt = Math.max(dt, freeFrom(p.i, p.at + dt) - p.at);
    if (!(Math.abs(dt) > 1e-9)) return;
    for (const r of clips) r.offset += dt;
    const objs = parts.map((p) => ({ o: m.parts[p.i], at: p.at })).sort((a, b) => (dt > 0 ? b.at - a.at : a.at - b.at));
    for (const { o, at } of objs) { const i = m.parts.indexOf(o); if (i >= 0) emPlacePart(m, i, at + dt); }
  }
  function freeFrom(i, from) {
    const P = emParts(m), me = P[i];
    if (!me || from >= me.at) return from;
    let out = from;
    for (const q of P) if (q.i !== i && !q.gap && out > q.at + 1e-6 && out < q.end - 1e-6 && q.end <= me.at + 1e-6) out = q.end;
    return out;
  }
  function groupFrom(i, grp, from) {
    const P = emParts(m), me = P[i];
    if (!me) return from;
    let dt = freeFrom(i, from) - me.at;
    if (grp && dt < 0) for (const p of P) if (p.i !== i && m.parts?.[p.i]?.group === grp) dt = Math.max(dt, freeFrom(p.i, p.at + dt) - p.at);
    return me.at + dt;
  }
  function tmpGroupOn(sels) {
    const segAll = emSegments(m), things = [];
    for (const s of sels || []) {
      if (isClip(s.row)) { const r = emRow(m, s.row); if (r) things.push(r); continue; }
      const sg = segAll[s.seg];
      if (!sg || segGap(s.seg)) continue;
      emEnsureParts(m, opts.title);
      const p = m.parts[emPartAt(m, (sg.start + sg.end) / 2)];
      if (p && !p.gap) things.push(p);
    }
    const real = new Set(things.map((x) => x.group).filter(Boolean));
    for (const x of [...(m.parts || []), ...m.audio.filter((r) => r.kind === "file")]) if (x.group && real.has(x.group)) things.push(x);
    const list = [...new Set(things)];
    if (list.length < 2) return null;
    const id = `tmp${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    for (const x of list) { x._g0 = x.group || ""; x.group = id; }
    return id;
  }
  function tmpGroupOff() {
    for (const x of [...(m.parts || []), ...m.audio]) {
      if (!("_g0" in x)) continue;
      if (x._g0) x.group = x._g0; else delete x.group;
      delete x._g0;
    }
  }
  function tmpSels() {
    const out = [];
    for (const p of emParts(m)) if (m.parts[p.i] && "_g0" in m.parts[p.i]) out.push({ row: "video", seg: emSegmentAt(m, (p.at + p.end) / 2) });
    for (const r of m.audio) if (r.kind === "file" && "_g0" in r) out.push(clipSel(r));
    return out;
  }
  function tmpDone(d) {
    const tp = d?.tmp;
    if (!tp) return;
    d.tmp = null;
    const keep = d.moved ? tmpSels() : null;
    tmpGroupOff();
    if (m.undo.length > tp.n0 && m.undo[tp.n0] === tp.preTemp) m.undo[tp.n0] = tp.pre;
    if (emState(m) === tp.pre) { m.undo.length = Math.min(m.undo.length, tp.n0); }
    if (!d.moved && emState(m) !== tp.pre) emRestore(m, tp.pre);
    if (keep && keep.length) setSels(keep, keep[0]);
    markAll();
  }
  function nudgeSel(dt) {
    if (!st.sels.length && ovSelIds().length > 1 && Number.isFinite(dt) && dt) {
      const n0 = m.undo.length;
      emSnapshot(m);
      if (!emMoveOverlays(m, ovSelIds(), dt, maxT() - EM_OV_MIN)) { m.undo.length = n0; return false; }
      ovChanged();
      changed("overlay");
      return true;
    }
    if (!st.sels.length || !Number.isFinite(dt) || !dt) return false;
    const pre = emState(m), n0 = m.undo.length;
    const one = st.sels.length === 1 ? st.sels[0] : null;
    let id = tmpGroupOn(st.sels);
    if (!id) {
      if (one && isClip(one.row)) {
        const r = emRow(m, one.row);
        emSnapshot(m);
        emPlaceFile(m, r.id, { offset: Math.max(0, r.offset + dt) });
        if (emState(m) === pre) { m.undo.length = n0; return false; }
        setSels([clipSel(r)], clipSel(r));
        changed("file");
        return true;
      }
      if (!one || one.row !== "video" || segGap(one.seg)) return false;
      emEnsureParts(m, opts.title);
      const sg = emSegments(m)[one.seg], p = sg && m.parts[emPartAt(m, (sg.start + sg.end) / 2)];
      if (!p || p.gap) { if (emState(m) !== pre) emRestore(m, pre); return false; }
      id = `tmp${Date.now().toString(36)}`;
      p._g0 = p.group || "";
      p.group = id;
    }
    const d = { moved: true, tmp: { id, pre, preTemp: emState(m), n0 } };
    emSnapshot(m);
    groupMove(id, dt);
    tmpDone(d);
    if (emState(m) === pre) return false;
    changed("order");
    return true;
  }
  function groupSels(s) {
    if (!s) return [];
    const clip = isClip(s.row);
    if (!clip && (s.row !== "video" || !m.parts)) return [s];
    const own = clip ? emRow(m, s.row).group : m.parts[emPartAt(m, (emSegments(m)[s.seg].start + emSegments(m)[s.seg].end) / 2)]?.group;
    if (!own) return [s];
    return emGroupOf(m, clip ? { clip: s.row } : { row: "video", seg: s.seg }).map((it) => (it.clip ? clipSel(emRow(m, it.clip)) : it));
  }
  function doRemoveAll() {
    const sels = tlSelMerge([], st.sels.flatMap(groupSels));
    const clips = sels.filter((s) => isClip(s.row)).map((s) => s.row);
    if (!clips.length) return doRemove();
    const segAll = emSegments(m), times = [...new Set(sels.filter((s) => !isClip(s.row) && !segGap(s.seg)).map((s) => (segAll[s.seg].start + segAll[s.seg].end) / 2))].sort((a, b) => b - a);
    const ok = layout(() => {
      let any = false;
      for (const id of clips) any = emRemoveClip(m, id) || any;
      for (const at of times) any = emRemovePiece(m, emPieceAt(m, at), false) || any;
      return any;
    });
    if (ok) relaid("remove");
    return ok;
  }
  function doUngroup() {
    if (!st.sels.length) return false;
    const sels = st.sels.map((s) => ({ ...s }));
    const ok = layout(() => { emUngroup(m, sels); return true; });
    if (ok) relaid("ungroup");
    return ok;
  }
  function doGroup() {
    const items = [];
    for (const s of st.sels) { if (s.row === "video") items.push({ row: "video", seg: s.seg }); else if (isClip(s.row)) items.push({ clip: s.row }); }
    if (items.length < 2) return false;
    const ok = layout(() => !!emGroup(m, items));
    if (ok) relaid("group");
    return ok;
  }
  function doJoin(c) {
    if (c < 0 || c >= m.cuts.length || lockedCut(c)) return false;
    emSnapshot(m);
    emJoin(m, c);
    shiftSels(c, -1);
    changed("join");
    return true;
  }
  function doRemove() {
    const plan = removePlan();
    if (!plan.ok || plan.restore) return false;
    const segAll = emSegments(m), times = plan.segs.map((i) => (segAll[i].start + segAll[i].end) / 2).sort((a, b) => b - a);
    const ok = layout(() => { let any = false; for (const at of times) any = emRemovePiece(m, emPieceAt(m, at), false) || any; return any; });
    if (ok) relaid("remove");
    return ok;
  }
  function relaid(what, keep) {
    st.sels = (keep || []).map((at) => ({ row: "video", seg: emSegmentAt(m, at) }));
    st.sel = st.sels[0] || null;
    st.selNotify = true;
    st.hold = null;
    changed(what);
  }
  function layout(fn) {
    const before = emState(m);
    emSnapshot(m);
    if (!fn() || emState(m) === before) { if (m.undo[m.undo.length - 1] === before) m.undo.pop(); return false; }
    return true;
  }
  const selGaps = () => [...new Set(st.sels.filter((s) => s.row === "video" && segGap(s.seg)).map((s) => { const sg = emSegments(m)[s.seg]; return gapAt((sg.start + sg.end) / 2); }))].filter((i) => i >= 0);
  function doCloseGaps(list = selGaps()) {
    if (!list.length) return false;
    const ok = layout(() => { let any = false; for (const i of list.slice().sort((a, b) => b - a)) any = emCloseGap(m, i) || any; return any; });
    if (ok) relaid("gap");
    return ok;
  }
  function doCloseAllGaps() {
    const ok = layout(() => emCloseGaps(m));
    if (ok) relaid("gap");
    return ok;
  }
  function doLift() {
    const segs = selSegs().filter((i) => !segGap(i));
    if (!segs.length) return false;
    const segAll = emSegments(m), times = segs.map((i) => (segAll[i].start + segAll[i].end) / 2).sort((a, b) => b - a);
    const ok = layout(() => { let any = false; for (const at of times) any = emLiftSeg(m, emSegmentAt(m, at), opts.title) || any; return any; });
    if (ok) relaid("gap", times.filter((at) => gapAt(at) >= 0).slice(0, 1));
    return ok;
  }
  function doFreeze(at) {
    let i = -1;
    if (!layout(() => (i = emInsertFreeze(m, at, EM_FREEZE_LEN, opts.title)) >= 0)) return false;
    const p = emParts(m)[i];
    relaid("freeze", p ? [p.at + p.len / 2] : []);
    return true;
  }
  function doFreezeLen(i, len) {
    if (!layout(() => emSetFreezeLen(m, i, len))) return false;
    const p = emParts(m)[i];
    relaid("freeze", p ? [p.at + p.len / 2] : []);
    return true;
  }
  function doPlaceClip(c, g) {
    let at = null;
    const obj = m.parts ? m.parts[c.i] : null, grp = obj?.group;
    const ok = layout(() => {
      const from = g.mode === "beside" ? g.from : groupFrom(c.i, grp, g.from);
      const done = g.mode === "beside" ? emPutBeside(m, c.i, g.k, g.after) : Math.abs(from - c.at0) > 1e-6 && emPlacePart(m, c.i, from, opts.title);
      if (done && grp) { const p = emParts(m).find((q) => m.parts[q.i] === obj); if (p) groupMove(grp, p.at - c.at0, obj); }
      return done;
    });
    if (!ok) return false;
    const P = emParts(m), q = obj ? P.find((p) => m.parts?.[p.i] === obj) : null;
    if (q) at = q.at + Math.min(q.len / 2, 0.05);
    else if (g.mode === "free") at = g.from + Math.min(c.len / 2, 0.05);
    else at = null;
    relaid("order", at === null ? [] : [at]);
    return true;
  }
  function fadeItems(id) {
    if (id === "video") return emPieceList(m).filter((p) => !p.gap && p.len > 0).map((p) => ({ kind: "piece", key: p.i, a: p.at, b: p.at + p.len, ...emFadePair(p.fin, p.fout, p.len) }));
    if (/^ov\d+$/.test(id)) {
      const k = +id.slice(2), { rows } = ovLayout();
      return ovItems().filter((o, i) => rows[i] === k && o.kind !== "blur" && !o.xf && o.to > o.from).map((o) => ({ kind: "ov", key: o.id, a: o.from, b: o.to, ...emFadePair(o.fin, o.fout, o.to - o.from) }));
    }
    const files = m.audio.filter((r) => r.kind === "file" && r.lane === id && r.length > 0).map((r) => ({ kind: "row", key: r.id, a: r.offset, b: r.offset + r.length, ...emFadePair(r.fin, r.fout, r.length) }));
    const row = m.audio.find((r) => r.kind === "track" && r.id === id);
    if (!row) return files;
    const own = emPieceList(m).filter((p) => !p.gap && p.len > 0 && !(m.parts && m.parts[p.i]?.noSound))
      .map((p) => ({ kind: "tr", key: `${id}\u0001${p.i}`, a: p.at, b: p.at + p.len, ...emTrackFade(m.parts ? m.parts[p.i] : null, row.title, p.len) }));
    return [...files, ...own];
  }
  const trKey = (key) => { const k = String(key).split("\u0001"); return [k[0], +k[1]]; };
  const fadeX = (it, side) => (side === "in" ? (it.fi > 0 ? X(it.a + it.fi) : X(it.a) + 5) : it.fo > 0 ? X(it.b - it.fo) : X(it.b) - 5);
  function fadeHit(lane, x, cy) {
    const id = lane?.dataset.tlLane, kind = lane?.dataset.tlKind;
    if (!id || !(kind === "video" || kind === "track" || kind === "lane" || kind === "ov") || st.tool === "blade") return null;
    if (cy - lane.getBoundingClientRect().top > tlFadeTop) return null;
    let best = null, dist = tlFadePx + 0.01;
    for (const it of fadeItems(id)) {
      const x0 = X(it.a), x1 = X(it.b);
      if (x1 - x0 < 26 || x < x0 - 1 || x > x1 + 1) continue;
      for (const side of ["in", "out"]) {
        const hx = fadeX(it, side), dd = Math.abs(x - hx);
        if (dd < dist) { dist = dd; best = { it, side, hx }; }
      }
    }
    return best;
  }
  const fadeSet = (it, side, sec) => (it.kind === "piece" ? emSetPieceFade(m, it.key, side, sec) : it.kind === "ov" ? emSetItemFade(m, it.key, side, sec) : it.kind === "tr" ? emSetTrackFade(m, ...trKey(it.key), side, sec) : emSetRowFade(m, it.key, side, sec));
  const fadeWhat = (kind) => (kind === "piece" || kind === "tr" ? "fade" : kind === "ov" ? "overlay" : "file");
  function drawFades(ctx, C, id, y, bh) {
    const hot = st.fadeHover, d = st.drag?.type === "fade" ? st.drag : null;
    for (const it of fadeItems(id)) {
      const x0 = X(it.a), x1 = X(it.b);
      if (x1 < -4 || x0 > st.laneW + 4 || x1 - x0 < 26) continue;
      for (const side of ["in", "out"]) {
        const len = side === "in" ? it.fi : it.fo, hx = fadeX(it, side), ex = side === "in" ? x0 : x1;
        const on = (d && d.kind === it.kind && d.key === it.key && d.side === side) || (hot && hot.kind === it.kind && hot.key === it.key && hot.side === side);
        if (len > 0) {
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(ex, y); ctx.lineTo(hx, y); ctx.lineTo(ex, y + bh); ctx.closePath();
          ctx.fillStyle = "rgba(0,0,0,.45)";
          ctx.fill();
          ctx.beginPath();
          ctx.moveTo(ex, y + bh); ctx.lineTo(hx, y + 0.5);
          ctx.lineWidth = 1.5;
          ctx.strokeStyle = "rgba(255,255,255,.85)";
          ctx.stroke();
          ctx.restore();
        }
        if (len > 0 || on) {
          ctx.save();
          ctx.beginPath();
          ctx.arc(hx, y + 5, on ? 4.5 : 3.5, 0, Math.PI * 2);
          ctx.fillStyle = on ? "#fff" : "rgba(255,255,255,.9)";
          ctx.fill();
          ctx.lineWidth = 1;
          ctx.strokeStyle = "rgba(0,0,0,.6)";
          ctx.stroke();
          ctx.restore();
        }
      }
    }
  }
  function pieceEndHit(x) {
    const sec = timeAtX(x), L = emPieceList(m);
    const inside = L.find((p) => !p.gap && sec >= p.at && sec < p.at + p.len);
    if (inside) {
      const edge = Math.min(tlEdgePx, (inside.len * st.pps) / 3);
      if (x - X(inside.at) <= edge) return { i: inside.i, side: "start" };
      if (X(inside.at + inside.len) - x <= edge) return { i: inside.i, side: "end" };
      return null;
    }
    if (gapHitRight(x) >= 0) return null;
    for (const p of L) {
      if (p.gap) continue;
      if (Math.abs(X(p.at + p.len) - x) <= tlEdgePx) return { i: p.i, side: "end" };
      if (Math.abs(X(p.at) - x) <= tlEdgePx) return { i: p.i, side: "start" };
    }
    return null;
  }
  function doPieceUp(i, at) {
    if (emPieceSpeed(m, i) !== 1) { showTip(at, t("A clip with its own speed stays on the video row. Set it to 1x first.")); return false; }
    const info = emPieceToItem(m, i);
    if (!info || typeof opts.pieceUp !== "function") return false;
    const n0 = m.undo.length;
    emSnapshot(m);
    let id = null;
    try { id = opts.pieceUp({ ...info, at: Math.max(0, at) }, m); } catch (e) { console.error("Glint timeline: pieceUp failed", e); }
    if (!id) { if (m.undo.length > n0) emRestore(m, m.undo.pop()); return false; }
    emRemovePiece(m, i, true);
    ovChanged();
    relaid("overlay");
    return true;
  }
  function gapHitRight(x) {
    if (!m.parts || noFootage()) return -1;
    for (const p of emParts(m)) if (p.gap && Math.abs(X(p.end) - x) <= tlEdgePx) return p.i;
    return -1;
  }
  function doOvSplit(id, sec) {
    const o = ovById(id);
    if (!o) return false;
    const n0 = m.undo.length;
    emSnapshot(m);
    const nid = `o${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const b = emSplitOverlay(o, sec, nid);
    if (!b) { if (m.undo.length > n0) m.undo.pop(); showTip(sec, t("Cannot split here")); return false; }
    const L = ovItems();
    L.splice(L.indexOf(o) + 1, 0, b);
    ovChanged();
    changed("overlay");
    return true;
  }
  const doRemoveOrClose = () => (selGaps().length && st.sel && segGap(st.sel.seg) ? doCloseGaps() : doRemoveAll());
  function selTimes() {
    const segs = emSegments(m), mid = (s) => (segs[s.seg] ? (segs[s.seg].start + segs[s.seg].end) / 2 : -1);
    return { list: st.sels.map((s) => ({ row: s.row, at: mid(s) })).filter((s) => s.at >= 0), prim: st.sel && mid(st.sel) >= 0 ? { row: st.sel.row, at: mid(st.sel) } : null };
  }
  function remapSels(T) {
    const back = (s) => ({ row: s.row, seg: emSegmentAt(m, s.at) });
    st.sels = tlSelMerge([], T.list.map(back));
    st.sel = T.prim ? back(T.prim) : null;
    st.selNotify = true;
  }
  const trimTo = (side, sec) => (side === "start" ? emSetTrimStart(m, sec, true) : emSetTrimEnd(m, sec, true));
  function trimWould(side, sec) {
    const before = emState(m), marks0 = (m.marks || []).slice();
    let ok = false;
    try { ok = trimTo(side, sec) !== null && emState(m) !== before; } catch (e) { console.warn("Glint timeline: trim refused", e); ok = false; }
    emRestore(m, before);
    if (m.marks) m.marks = marks0;
    return ok;
  }
  function doTrimAt(side, sec) {
    if (!Number.isFinite(sec) || !trimWould(side, sec)) return false;
    const T = selTimes();
    emSnapshot(m);
    trimTo(side, sec);
    remapSels(T);
    changed("trim");
    return true;
  }
  function setGains(what, gain) {
    const list = selAudio().map((s) => ({ ...s, g: gain(levelOf(s)) }));
    if (!list.some((s) => Math.abs(s.g - levelOf(s)) > 1e-9)) return false;
    emSnapshot(m);
    for (const s of list) {
      if (!isClip(s.row)) { emSetGain(m, s.r.id, s.seg, s.g); continue; }
      if (s.g <= 0.005) s.r.muted = true;
      else if (what === "mute" && s.r.muted && s.r.volume > 0.005) s.r.muted = false;
      else { s.r.muted = false; s.r.volume = Math.min(EM_MAX_GAIN, s.g); }
    }
    changed(what);
    return true;
  }
  function levelOf(s) { return isClip(s.row) ? (s.r.muted ? 0 : s.r.volume) : s.r.gains[s.seg]; }
  function doMuteSeg() {
    const ref = refAudio();
    if (!ref) return false;
    const on = levelOf(ref) > 0;
    return setGains("mute", () => (on ? 0 : 1));
  }
  const doLevel = (g) => setGains("gain", () => Math.min(EM_MAX_GAIN, Math.max(0, +g || 0)));
  const doNudge = (step) => setGains("gain", (g) => Math.min(EM_MAX_GAIN, Math.max(0, Math.round((g + step) * 100) / 100)));
  function soloGroups() {
    const groups = new Map();
    for (const s of selAudio()) { if (isClip(s.row)) continue; if (!groups.has(s.seg)) groups.set(s.seg, []); groups.get(s.seg).push(s.r.id); }
    const nT = m.audio.filter((r) => r.kind === "track").length;
    return [...groups].filter(([, ids]) => ids.length < nT);
  }
  const tracksOnly = () => m.audio.filter((r) => r.kind === "track");
  const groupSolo = (seg, ids) => (ids.length === 1 ? emIsSolo(m, ids[0], seg) : tracksOnly().every((r) => (ids.includes(r.id) ? r.gains[seg] > 0 : r.gains[seg] === 0)));
  const allSolo = () => { const g = soloGroups(); return g.length > 0 && g.every(([seg, ids]) => groupSolo(seg, ids)); };
  function doSolo() {
    const groups = soloGroups();
    if (!groups.length || tracksOnly().length < 2) return false;
    const undo = groups.every(([seg, ids]) => groupSolo(seg, ids));
    emSnapshot(m);
    for (const [seg, ids] of groups) {
      if (groupSolo(seg, ids) !== undo) continue;
      if (ids.length === 1) { emSolo(m, ids[0], seg); continue; }
      for (const r of tracksOnly()) {
        if (!ids.includes(r.id)) emSetGain(m, r.id, seg, undo ? 1 : 0);
        else if (!undo && r.gains[seg] === 0) emSetGain(m, r.id, seg, 1);
      }
    }
    changed("gain");
    return true;
  }
  function blankSegs() {
    const vid = st.sels.filter((s) => s.row === "video");
    return selSegs(vid.length ? vid : st.sels).filter((i) => i < m.blank.length);
  }
  function doBlank(force) {
    const segs = blankSegs();
    if (!segs.length) return false;
    const on = force === undefined ? !m.blank[segs[0]] : !!force;
    emSnapshot(m);
    for (const i of segs) emSetBlank(m, i, on);
    changed("blank");
    return true;
  }
  function speedPieces() {
    const L = emPieceList(m);
    return [...new Set(st.sels.filter((s) => s.row === "video").map((s) => (m.parts ? emPartAt(m, (emSegments(m)[s.seg]?.start ?? -1) + 1e-6) : 0)))]
      .filter((i) => L[i] && !L[i].gap && !L[i].freeze);
  }
  function doSpeed(v) {
    const list = speedPieces();
    if (!list.length || !Number.isFinite(v)) return false;
    const base = emState(m);
    emSnapshot(m);
    let any = false;
    for (const i of list) any = emSetPieceSpeed(m, i, v) || any;
    if (!any) { if (m.undo[m.undo.length - 1] === base && emState(m) === base) m.undo.pop(); return false; }
    changed("speed");
    return true;
  }
  function doVel(i, vel, flat) {
    const base = emState(m);
    emSnapshot(m);
    if (!emSetPieceVel(m, i, vel, flat)) { if (m.undo[m.undo.length - 1] === base && emState(m) === base) m.undo.pop(); return false; }
    changed("speed");
    return true;
  }

  const VEL_GREEN = "#39e66b";
  const velLane = () => st.lanes.find((L) => L.id === "video") || null;
  const velBand = (h) => ({ yt: 8, yb: Math.max(24, h - 8) });
  const velYs = (s) => Math.log(Math.min(EM_SPEED_MAX, Math.max(EM_SPEED_MIN, s)) / EM_SPEED_MIN) / Math.log(EM_SPEED_MAX / EM_SPEED_MIN);
  const velSy = (f) => Math.round(EM_SPEED_MIN * (EM_SPEED_MAX / EM_SPEED_MIN) ** Math.min(1, Math.max(0, f)) * 100) / 100;
  const velKeysOf = (p) => (p.vel ? p.vel.map((k) => ({ t: k.t, s: k.s })) : [{ t: p.src, s: p.speed }, { t: p.src + p.flen, s: p.speed }]);
  function velShown() {
    const L = velLane();
    if (!L || typeof emPartRelAt !== "function") return [];
    const { yt, yb } = velBand(L.h), out = [];
    emPieceList(m).forEach((p, idx) => {
      if (p.gap || p.freeze || !(p.vel || st.velOn)) return;
      const x0 = X(p.at), x1 = X(p.at + p.len);
      if (x1 < -20 || x0 > st.laneW + 20 || x1 - x0 < 12) return;
      const keys = velKeysOf(p), a = p.src, b = p.src + p.flen;
      const pt = (u, s, k) => ({ x: X(p.at + emPartRelAt(p, u)), y: yb - velYs(s) * (yb - yt), k, t: u, s });
      const pts = [];
      keys.forEach((q, k) => { if (q.t >= a - 1e-4 && q.t <= b + 1e-4) pts.push(pt(Math.min(b, Math.max(a, q.t)), q.s, k)); });
      if (!pts.length || pts[0].t > a + 1e-3) pts.unshift(pt(a, emVelAt(keys, a), -1));
      if (pts[pts.length - 1].t < b - 1e-3) pts.push(pt(b, emVelAt(keys, b), -1));
      out.push({ p, idx, keys, pts, x0, x1, a, b });
    });
    return out;
  }
  function drawVel(ctx) {
    const L = velLane();
    if (!L) return;
    const { yt, yb } = velBand(L.h), y1 = Math.round(yb - velYs(1) * (yb - yt)) + 0.5, d = st.drag?.type === "vel" ? st.drag : null, hv = st.velHover;
    for (const v of velShown()) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(v.x0 - 5, 0, v.x1 - v.x0 + 10, L.h);
      ctx.clip();
      ctx.lineWidth = 1;
      ctx.strokeStyle = "rgba(255,255,255,.3)";
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(v.x0, y1);
      ctx.lineTo(v.x1, y1);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.lineJoin = "round";
      for (const [w, col] of [[4, "rgba(0,0,0,.55)"], [2, VEL_GREEN]]) {
        ctx.lineWidth = w;
        ctx.strokeStyle = col;
        ctx.beginPath();
        v.pts.forEach((q, j) => (j ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
        ctx.stroke();
      }
      for (const q of v.pts) {
        if (q.k < 0) continue;
        const on = d ? d.pi === v.idx && d.ks.includes(q.k) : !!hv && hv.idx === v.idx && hv.k === q.k;
        ctx.beginPath();
        ctx.arc(q.x, q.y, on ? 5.5 : 4.5, 0, Math.PI * 2);
        ctx.fillStyle = on ? "#fff" : VEL_GREEN;
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = "rgba(0,0,0,.75)";
        ctx.stroke();
      }
      ctx.restore();
    }
  }
  function velHit(x, cy) {
    const L = velLane();
    if (!L || st.tool === "blade") return null;
    const y = cy - L.el.getBoundingClientRect().top, all = velShown();
    for (const v of all) for (const q of v.pts) if (q.k >= 0 && Math.hypot(q.x - x, q.y - y) <= 7) return { v, on: "key", k: q.k, ks: [q.k], q };
    for (const v of all) {
      if (x < v.x0 || x > v.x1) continue;
      for (let j = 0; j + 1 < v.pts.length; j++) {
        const A = v.pts[j], B = v.pts[j + 1];
        if (x < A.x || x > B.x) continue;
        const ly = B.x - A.x < 1e-6 ? A.y : A.y + ((B.y - A.y) * (x - A.x)) / (B.x - A.x), ks = [A.k, B.k].filter((k) => k >= 0);
        if (Math.abs(ly - y) <= 4 && ks.length) return { v, on: "line", ks };
      }
      return { v, on: "clip" };
    }
    return null;
  }
  function velAddKey(v, x) {
    const u = emPartSrcAt(v.p, timeAtX(x) - v.p.at);
    if (v.keys.some((k) => Math.abs(k.t - u) < 0.03)) return false;
    const keys = [...v.keys, { t: u, s: Math.round(emVelAt(v.keys, u) * 100) / 100 }].sort((p, q) => p.t - q.t);
    return doVel(v.idx, keys);
  }
  function velDelKey(v, k) {
    const keys = v.keys.filter((_, j) => j !== k);
    return doVel(v.idx, keys.length >= 2 ? keys : null, keys.length >= 2 ? undefined : Math.round(v.p.speed * 100) / 100);
  }
  function setVelOn(on) {
    st.velOn = !!on;
    try { localStorage.setItem("glint.tl.vel", st.velOn ? "1" : "0"); } catch {}
    markAll();
    return st.velOn;
  }
  function doUndo(redo) {
    if (!(redo ? emRedo(m) : emUndo(m))) return false;
    changed(redo ? "redo" : "undo");
    return true;
  }
  function selectAll() {
    if (!st.sels.length && st.ovSel && ovById(st.ovSel)) return selectAllOv();
    const all = allPieces();
    if (!all.length) return false;
    setSels(all, st.sel && tlSelHas(all, st.sel) ? st.sel : all[0]);
    return true;
  }
  function setNames(on) {
    st.names = !!on;
    try { localStorage.setItem("glint.tl.names", st.names ? "1" : "0"); } catch {}
    if (el.bNames) { el.bNames.classList.toggle("on", st.names); el.bNames.setAttribute("aria-pressed", String(st.names)); }
    markAll();
    return true;
  }
  function setFlag(name, key, on) {
    st[name] = !!on;
    try { localStorage.setItem(key, on ? "1" : "0"); } catch {}
    st.beats = null;
    markAll();
    updateBar();
    return true;
  }
  function beatList() {
    if (!st.beatSnap || typeof fxBeats !== "function" || typeof fxRowOutline !== "function") return [];
    const files = m.audio.filter((r) => r.kind === "file" && st.waves.get(r.id)), rows = files.length ? files : m.audio.filter((r) => st.waves.get(r.id));
    const key = `${emState(m)}|${dur()}|${rows.map((r) => `${r.id}:${st.waves.get(r.id).peaks.length}:${r.offset || 0}:${r.trimStart || 0}:${r.length || 0}`).join(",")}`;
    if (st.beats && st.beats.key === key) return st.beats.at;
    let at = [];
    for (const row of rows.slice(0, 4)) {
      const w = st.waves.get(row.id);
      try { for (const b of fxBeats(fxRowOutline(m, row, { peaks: w.peaks, perSecond: w.ps }, 50), 50, { sens: 0.5, gap: 0.25 })) at.push(b.at); } catch (e) { console.error("Glint timeline: beats", e); }
    }
    at.sort((a, b) => a - b);
    at = at.filter((x, i) => i === 0 || x - at[i - 1] > 0.08).slice(0, 4000);
    st.beats = { key, at };
    return at;
  }
  function setTool(name) {
    name = name === "blade" ? "blade" : "select";
    if (st.drag) return false;
    const changedTool = st.tool !== name;
    st.tool = name;
    el.lanes.dataset.tlTool = name;
    el.bSelect.setAttribute("aria-pressed", String(name === "select"));
    el.bBlade.setAttribute("aria-pressed", String(name === "blade"));
    return changedTool;
  }
  const marks = () => m.marks || [];
  function markAtX(x) {
    let best = -1, dist = tlSnapPx;
    marks().forEach((sec, i) => {
      const d = Math.abs(X(sec) - x);
      if (d <= dist) { dist = d; best = i; }
    });
    return best;
  }
  function marksChanged() {
    markAll();
    opts.onMarks?.(marks().slice());
    updateBar();
    return true;
  }
  function markEdit(fn) {
    const before = emState(m);
    emSnapshot(m);
    let ok = false;
    try { ok = fn() !== false && emState(m) !== before; } finally { if (!ok && m.undo[m.undo.length - 1] === before) m.undo.pop(); }
    return ok && marksChanged();
  }
  const doAddMark = (sec) => markEdit(() => emAddMark(m, sec) >= 0);
  const doRemoveMark = (i) => markEdit(() => emRemoveMark(m, i));
  const doRenameMark = (i, name) => markEdit(() => emRenameMark(m, i, name));
  function doClearMarks() {
    if (!marks().length) return false;
    return markEdit(() => { emSetMarks(m, []); });
  }
  const markLabel = (i) => { const n = emMarkName(m, i); return n ? `${i + 1} ${n}` : String(i + 1); };
  function renameMark(i) {
    if (!(i >= 0 && i < marks().length)) return false;
    closeMenu();
    const bar = el.bmFlags.parentElement;
    bar.querySelector(".tl-bmk-edit")?.remove();
    const box = document.createElement("input");
    box.type = "text";
    box.className = "tl-bmk-edit";
    box.maxLength = 80;
    box.value = emMarkName(m, i);
    box.placeholder = t("Marker {n}", { n: i + 1 });
    box.setAttribute("aria-label", t("Marker name"));
    box.style.transform = `translateX(${Math.max(0, Math.min(st.laneW - 150, Math.round(X(marks()[i]))))}px)`;
    const at = marks()[i];
    let done = false;
    const finish = (keep) => {
      if (done) return;
      done = true;
      const v = box.value;
      box.remove();
      if (!keep) return;
      const k = marks().indexOf(at);
      if (k >= 0) doRenameMark(k, v);
    };
    box.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") { e.preventDefault(); finish(true); }
      else if (e.key === "Escape") { e.preventDefault(); finish(false); }
    });
    box.addEventListener("mousedown", (e) => e.stopPropagation());
    box.addEventListener("blur", () => finish(true));
    bar.appendChild(box);
    box.focus();
    box.select();
    return true;
  }
  function seekExact(sec) {
    st.hold = { at: sec, until: performance.now() + 500 };
    st.shownT = sec;
    opts.onSeek?.(sec, true);
  }
  function doGoMark(prev) {
    const now = +opts.getTime() || 0, vis = { marks: marks() };
    const at = prev ? emPrevMark(vis, now) : emNextMark(vis, now);
    if (at === null) return false;
    seekExact(at);
    return true;
  }

  function colors() {
    if (st.colors) return st.colors;
    const cs = getComputedStyle(el.lanes);
    const C = {};
    for (const k of ["bg", "panel", "raised", "raised-2", "line", "line-2", "text", "muted", "dim", "accent", "accent-2", "accent-ink", "danger", "warn", "ok", "sans", "mono"]) C[k] = cs.getPropertyValue(`--${k}`).trim();
    C.sans ||= "sans-serif";
    C.mono ||= "monospace";
    const ha = tlHue(C.accent);
    C.file = tlHueDist(tlHue(C.ok), ha) >= tlHueDist(tlHue(C.warn), ha) ? C.ok : C.warn;
    return (st.colors = C);
  }
  function hatchFor(ctx, C) {
    const key = `${C.muted}|${st.dpr}`;
    if (st.hatch && st.hatchKey === key) return st.hatch;
    const n = Math.max(1, Math.round(9 * st.dpr));
    const c = document.createElement("canvas");
    c.width = c.height = n;
    const g = c.getContext("2d");
    g.strokeStyle = C.muted;
    g.globalAlpha = 0.45;
    g.lineWidth = 1.4 * st.dpr;
    g.beginPath();
    for (const o of [-n, 0, n]) { g.moveTo(o, n); g.lineTo(o + n, 0); }
    g.stroke();
    const p = ctx.createPattern(c, "repeat");
    p.setTransform(new DOMMatrix().scale(1 / st.dpr));
    st.hatch = p;
    st.hatchKey = key;
    return p;
  }
  function icon(ctx, name, x, y, size, color, fill) {
    tlPath2d ||= Object.fromEntries(Object.entries(tlPaths).map(([k, d]) => [k, new Path2D(d)]));
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(size / 24, size / 24);
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    if (fill) { ctx.fillStyle = color; ctx.fill(tlPath2d[name]); }
    ctx.stroke(tlPath2d[name]);
    ctx.restore();
  }

  function applySize() {
    inval.size = false;
    const w = st.laneW, d = st.dpr;
    const size = (c, h) => {
      const W = Math.max(1, Math.round(w * d)), H = Math.max(1, Math.round(h * d));
      if (c.width !== W) c.width = W;
      if (c.height !== H) c.height = H;
    };
    size(el.ruler, tlRulerH);
    for (const L of st.lanes) size(L.canvas, L.h);
    markAll();
  }
  function prep(ctx, h) {
    ctx.setTransform(st.dpr, 0, 0, st.dpr, 0, 0);
    ctx.clearRect(0, 0, st.laneW, h);
  }

  function drawRuler(C) {
    const ctx = rulerCtx, w = st.laneW, h = tlRulerH;
    prep(ctx, h);
    ctx.fillStyle = C.panel;
    ctx.fillRect(0, 0, w, h);
    const end = X(endT());
    if (end < w) { ctx.fillStyle = C.bg; ctx.globalAlpha = 0.6; ctx.fillRect(Math.max(0, end), 0, w - Math.max(0, end), h); ctx.globalAlpha = 1; }
    const x0 = X(0);
    if (x0 > 0) { ctx.fillStyle = C.bg; ctx.globalAlpha = 0.6; ctx.fillRect(0, 0, x0, h); ctx.globalAlpha = 1; }
    const { major, minor } = tlPickStep(st.pps);
    const t0 = Math.max(0, timeAtX(-80)), t1 = Math.min(vspan(), timeAtX(w + 4));
    ctx.fillStyle = C.dim;
    if (minor < major) {
      for (let k = Math.ceil(t0 / minor - 1e-9); k * minor <= t1 + 1e-9; k++) {
        const sec = k * minor;
        if (Math.abs(Math.round(sec / major) * major - sec) < 1e-6) continue;
        ctx.fillRect(Math.round(X(sec)) - 0.5, h - 6, 1, 6);
      }
    }
    ctx.font = `500 11px ${C.sans}`;
    ctx.textBaseline = "middle";
    for (let k = Math.ceil(t0 / major - 1e-9); k * major <= t1 + 1e-9; k++) {
      const sec = Math.round(k * major * 1000) / 1000;
      const x = Math.round(X(sec)) - 0.5;
      ctx.fillStyle = C.muted;
      ctx.fillRect(x, h - 11, 1, 11);
      ctx.fillText(tlFmtTick(sec, major), x + 4, tlMarkBarH + 10);
    }
    ctx.fillStyle = C.bg;
    ctx.globalAlpha = 0.55;
    ctx.fillRect(0, 0, w, tlMarkBarH);
    ctx.globalAlpha = 1;
    ctx.fillStyle = C.line || C.dim;
    ctx.fillRect(0, tlMarkBarH - 1, w, 1);
    if (st.beatSnap) {
      ctx.fillStyle = C["accent-2"] || C.accent;
      for (const b of beatList()) { const x = X(b); if (x >= -2 && x <= w + 2) ctx.fillRect(Math.round(x) - 1, tlMarkBarH, 2, 5); }
    }
    ctx.fillStyle = C.line;
    ctx.fillRect(0, h - 1, w, 1);
  }

  function span(a, b, margin = 12) {
    const x0 = X(a), x1 = X(b);
    if (x1 < -margin || x0 > st.laneW + margin) return null;
    return [Math.max(x0, -margin), Math.min(x1, st.laneW + margin)];
  }
  function rr(ctx, x, y, w, h, r) {
    const cw = Math.max(0, w), ch = Math.max(0, h);
    ctx.beginPath();
    ctx.roundRect(x, y, cw, ch, Math.min(r, cw / 2, ch / 2));
  }
  function grip(ctx, x, y, bh) {
    const gh = Math.max(10, Math.min(22, bh - 12)), gy = y + (bh - gh) / 2, a0 = ctx.globalAlpha, f0 = ctx.fillStyle;
    ctx.globalAlpha = 0.55;
    ctx.fillStyle = "#000";
    ctx.fillRect(Math.round(x) - 1, Math.round(gy) - 1, tlGripW + 2, gh + 2);
    ctx.globalAlpha = 0.95;
    ctx.fillStyle = "#fff";
    ctx.fillRect(Math.round(x), Math.round(gy), tlGripW, gh);
    ctx.globalAlpha = a0;
    ctx.fillStyle = f0;
  }
  function overlays(ctx, C, a, b, y, bh) {
    const segs = emSegments(m);
    for (const s of segs) {
      if (!s.removed) continue;
      const sp = span(Math.max(a, s.start), Math.min(b, s.end));
      if (!sp || sp[1] <= sp[0]) continue;
      ctx.globalAlpha = 0.62;
      ctx.fillStyle = C.bg;
      ctx.fillRect(sp[0], y, sp[1] - sp[0], bh);
      ctx.globalAlpha = 1;
      ctx.fillStyle = hatchFor(ctx, C);
      ctx.fillRect(sp[0], y, sp[1] - sp[0], bh);
    }
    ctx.fillStyle = C.bg;
    m.cuts.forEach((c, i) => {
      if (c <= a || c >= b) return;
      if (lockedCut(i)) return;
      const x = X(c);
      if (x > -2 && x < st.laneW + 2) ctx.fillRect(Math.round(x) - 1, y, 2, bh);
    });
    if (hasParts()) {
      for (const p of emParts(m).slice(1)) {
        if (p.at <= a || p.at >= b) continue;
        const x = Math.round(X(p.at));
        if (x < -4 || x > st.laneW + 4) continue;
        ctx.fillStyle = C.bg;
        ctx.fillRect(x - 2, y, 4, bh);
        ctx.globalAlpha = 0.7;
        ctx.fillStyle = C.text;
        ctx.fillRect(x - 0.5, y, 1, bh);
        ctx.globalAlpha = 1;
      }
    }
    return segs;
  }
  function selOutline(ctx, C, a, b, y, bh, rowId) {
    if (!st.sels.length || (rowId === "video" && noFootage())) return;
    for (const [lo, hi] of tlSelSpans(st.sels, rowId, isClip(rowId), emSegments(m), a, b)) {
      const sp = span(lo, hi, 4);
      if (!sp || sp[1] - sp[0] < 1) continue;
      ctx.globalAlpha = 0.12;
      ctx.fillStyle = C["accent-2"];
      rr(ctx, sp[0], y, sp[1] - sp[0], bh, tlClipR);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.lineWidth = 2;
      ctx.strokeStyle = C["accent-2"];
      rr(ctx, sp[0] + 1, y + 1, sp[1] - sp[0] - 2, bh - 2, tlClipR);
      ctx.stroke();
    }
  }
  function pictureMarks(ctx, C, y, bh) {
    const segs = emSegments(m);
    ctx.font = `600 11px ${C.sans}`;
    ctx.textBaseline = "middle";
    for (const s of segs) {
      const sp = span(s.start, s.end, 0);
      if (!sp || sp[1] - sp[0] < 2) continue;
      const w = sp[1] - sp[0];
      if (m.blank?.[s.i]) {
        ctx.globalAlpha = 0.9;
        ctx.fillStyle = "#000";
        ctx.fillRect(sp[0], y, w, bh);
        ctx.globalAlpha = 1;
        const ix = Math.max(sp[0], 0) + 8, iy = y + bh - 21;
        if (Math.min(sp[1], st.laneW) - ix >= 18) {
          icon(ctx, "eyeOff", ix, iy, 16, C.muted);
          const room = Math.min(sp[1], st.laneW) - ix - 30;
          const txt = room > 30 ? tlEllipsize(ctx, t("Video hidden"), room) : "";
          if (txt) { ctx.fillStyle = C.muted; ctx.fillText(txt, ix + 22, iy + 8.5); }
        }
      }
      const col = m.colors?.[s.i];
      if (col && !emSameColor(col) && w >= 16) {
        const cx = Math.min(sp[1], st.laneW) - 9, cy = y + 9;
        if (cx - 5 < sp[0]) continue;
        ctx.beginPath();
        ctx.arc(cx, cy, 5.5, 0, Math.PI * 2);
        ctx.fillStyle = C.bg;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(cx, cy, 3.5, 0, Math.PI * 2);
        ctx.fillStyle = C["accent-2"] || C.accent;
        ctx.fill();
      }
    }
  }
  function label(ctx, C, iconName, text, bx0, bx1, y) {
    const lx = Math.max(bx0, 0) + 7, room = Math.min(bx1, st.laneW) - lx - 8;
    if (room < 34) return;
    ctx.font = `600 11.5px ${C.sans}`;
    const txt = tlEllipsize(ctx, text || "", room - 30);
    const w = 26 + (txt ? ctx.measureText(txt).width + 6 : 0);
    ctx.globalAlpha = 0.72;
    ctx.fillStyle = C.bg;
    rr(ctx, lx, y, w, 20, 6);
    ctx.fill();
    ctx.globalAlpha = 1;
    icon(ctx, iconName, lx + 5, y + 3, 14, C.text);
    if (txt) {
      ctx.fillStyle = C.text;
      ctx.textBaseline = "middle";
      ctx.fillText(txt, lx + 24, y + 10.5);
    }
  }

  function drawVideo(L, C) {
    const ctx = L.ctx, h = L.h;
    prep(ctx, h);
    const sp = span(0, dur());
    if (!sp) return;
    const [bx0, bx1] = sp, y = 4, bh = h - 8;
    ctx.save();
    rr(ctx, bx0, y, bx1 - bx0, bh, tlClipR);
    ctx.clip();
    ctx.fillStyle = C.raised;
    ctx.fillRect(bx0, y, bx1 - bx0, bh);
    ctx.globalAlpha = 0.28;
    ctx.fillStyle = C.accent;
    ctx.fillRect(bx0, y, bx1 - bx0, bh);
    ctx.globalAlpha = 1;
    const ok = st.thumbs.some((g) => g.pics.some((x) => x.ok));
    const strip = (from, to, part) => {
      const tw = Math.max(24, (bh * 16) / 9);
      for (let k = Math.floor((from + st.scrollX - tlPad) / tw); ; k++) {
        const sx = tlPad + k * tw - st.scrollX;
        if (!(sx < to)) break;
        let mid = ((k + 0.5) * tw) / st.pps;
        if (part) mid = emPartSrcAt(part, Math.min(part.len - 1e-3, Math.max(0, mid - part.at)));
        const img = thumbAt(mid);
        if (!img) continue;
        const iw = img.naturalWidth, ih = img.naturalHeight;
        let cx = 0, cy = 0, cw = iw, ch = ih;
        if (iw / ih > tw / bh) { cw = ih * (tw / bh); cx = (iw - cw) / 2; } else { ch = iw / (tw / bh); cy = (ih - ch) / 2; }
        ctx.drawImage(img, cx, cy, cw, ch, sx, y, tw, bh);
        ctx.fillStyle = C.bg;
        ctx.globalAlpha = 0.55;
        ctx.fillRect(Math.round(sx + tw) - 0.5, y, 1, bh);
        ctx.globalAlpha = 1;
      }
    };
    if (ok && dur() > 0) {
      const from = Math.max(0, bx0), to = Math.min(st.laneW, bx1);
      if (!hasParts()) strip(from, to, null);
      else {
        for (const p of emParts(m)) {
          if (p.gap) continue;
          const a = Math.max(from, X(p.at)), b = Math.min(to, X(p.end));
          if (b - a < 1) continue;
          ctx.save();
          ctx.beginPath();
          ctx.rect(a, y, b - a, bh);
          ctx.clip();
          strip(a, b, p);
          ctx.restore();
        }
      }
    }
    pictureMarks(ctx, C, y, bh);
    overlays(ctx, C, 0, dur(), y, bh);
    ctx.restore();
    ctx.lineWidth = 1;
    ctx.strokeStyle = C["line-2"];
    rr(ctx, bx0 + 0.5, y + 0.5, bx1 - bx0 - 1, bh - 1, tlClipR);
    ctx.stroke();
    drawGaps(ctx, C, y, bh, true);
    selOutline(ctx, C, 0, dur(), y, bh, "video");
    for (const p of emPieceList(m)) {
      if (p.gap) continue;
      const a = Math.max(bx0, X(p.at)), b = Math.min(bx1, X(p.at + p.len));
      if (b - a < 2) continue;
      const gone = typeof opts.missingAt === "function" ? opts.missingAt(p.src + p.flen / 2) : null;
      if (gone) {
        ctx.globalAlpha = 0.9;
        ctx.fillStyle = "#000";
        rr(ctx, a, y, b - a, bh, tlClipR);
        ctx.fill();
        ctx.globalAlpha = 1;
        label(ctx, C, "eyeOff", t("Clip missing: {title}", { title: gone }), a, b, y + 5);
        continue;
      }
      if (p.freeze) {
        ctx.save();
        ctx.globalAlpha = 0.3;
        ctx.fillStyle = TL_FREEZE_TINT;
        rr(ctx, a, y, b - a, bh, tlClipR);
        ctx.fill();
        ctx.globalAlpha = 0.95;
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = TL_FREEZE_TINT;
        rr(ctx, a + 1, y + 1, b - a - 2, bh - 2, tlClipR);
        ctx.stroke();
        ctx.restore();
        label(ctx, C, "freeze", t("Freeze {sec} s", { sec: tlFmtLen(p.len) }), a, b, y + 5);
      } else label(ctx, C, "film", p.title || opts.title || t("Video"), a, b, y + 5);
      if (m.parts?.[p.i]?.group && b - a > 16) groupMark(ctx, C, a + 5, y + bh - 13);
      if (p.speed !== 1 && b - a > 30) speedMark(ctx, C, `${m.parts?.[p.i]?.vel ? "~" : ""}${tlSpeedText(p.speed)}`, b - 6, y + bh - 7);
      if (b - a < 18) continue;
      ctx.fillStyle = C.text;
      ctx.globalAlpha = 0.75;
      if ((p.len * st.pps) >= 24) for (const ex of [X(p.at) + 2, X(p.at + p.len) - 2 - tlGripW]) if (ex > -6 && ex < st.laneW + 6) grip(ctx, ex, y, bh);
      ctx.globalAlpha = 1;
    }
    drawVel(ctx);
    drawFades(ctx, C, "video", y, bh);
    drawGhost(ctx, C, y, bh);
    drawZoomKeys(ctx, C);
    drawTail(ctx, C, y, bh);
  }
  const srcLen = () => (Number.isFinite(m.source) ? m.source : hasParts() ? Math.max(1e-6, ...emParts(m).filter((p) => !p.gap).map((p) => p.src + p.len * (p.speed || 1))) : dur()) || 1;
  function speedMark(ctx, C, text, xr, yb) {
    ctx.font = `700 10px ${C.sans}`;
    const w = ctx.measureText(text).width + 8;
    ctx.globalAlpha = 0.85;
    ctx.fillStyle = C.bg;
    rr(ctx, xr - w, yb - 12, w, 13, 4);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.fillStyle = C.text;
    ctx.textBaseline = "middle";
    ctx.fillText(text, xr - w + 4, yb - 5.5);
  }
  function drawGaps(ctx, C, y, bh, labelled) {
    if (!m.parts) return;
    for (const p of emParts(m)) {
      if (!p.gap) continue;
      const sp = span(p.at, p.end, 4);
      if (!sp) continue;
      const x0 = sp[0] + 1, x1 = sp[1] - 1;
      ctx.clearRect(sp[0] - 0.5, y - 1, sp[1] - sp[0] + 1, bh + 2);
      if (x1 - x0 < 2 || noFootage()) continue;
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1;
      ctx.strokeStyle = C["line-2"];
      rr(ctx, x0 + 0.5, y + 0.5, x1 - x0 - 1, bh - 1, tlClipR);
      ctx.stroke();
      ctx.setLineDash([]);
      if (!labelled) continue;
      const lx = Math.max(x0, 0) + 8, room = Math.min(x1, st.laneW) - lx - 6;
      if (room > 24) {
        ctx.font = `600 11px ${C.sans}`;
        ctx.textBaseline = "middle";
        ctx.fillStyle = C.muted;
        ctx.fillText(tlEllipsize(ctx, t("Gap {sec} s", { sec: tlFmtLen(p.len) }), room), lx, y + bh / 2);
      }
    }
  }
  const zoomKeys = () => (m.canvas?.pieces || []).flatMap((p, pi) => (Array.isArray(p.keys) ? p.keys.map((k) => ({ pi, t: k.t })) : []));
  function drawZoomKeys(ctx, C) {
    const L = zoomKeys();
    if (!L.length) return;
    ctx.save();
    for (const k of L) {
      const x = X(k.t);
      if (x < -6 || x > st.laneW + 6) continue;
      const on = st.drag?.type === "zkey" && st.drag.pi === k.pi && Math.abs(st.drag.cur - k.t) < 1e-6;
      ctx.fillStyle = on ? C["accent-2"] || C.accent : C.warn || C.accent;
      ctx.strokeStyle = C.bg;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, 0.5); ctx.lineTo(x + 4.5, 5); ctx.lineTo(x, 9.5); ctx.lineTo(x - 4.5, 5); ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }
  function zoomKeyAt(x, cy) {
    const r = st.lanes.find((L) => L.id === "video")?.el.getBoundingClientRect();
    if (!r || cy - r.top > 11) return null;
    let best = null, dist = 6;
    for (const k of zoomKeys()) { const d = Math.abs(X(k.t) - x); if (d <= dist) { dist = d; best = k; } }
    return best;
  }
  function drawGhost(ctx, C, y, bh) {
    const g = st.drag?.type === "clip" && st.drag.moved ? st.drag.ghost : null;
    if (!g) return;
    const sp = span(g.from, g.to, 4);
    if (!sp) return;
    ctx.globalAlpha = 0.22;
    ctx.fillStyle = C["accent-2"] || C.accent;
    rr(ctx, sp[0], y, sp[1] - sp[0], bh, tlClipR);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.lineWidth = 2;
    ctx.strokeStyle = C["accent-2"] || C.accent;
    if (g.mode === "up") ctx.setLineDash([5, 4]);
    rr(ctx, sp[0] + 1, y + 1, sp[1] - sp[0] - 2, bh - 2, tlClipR);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  function drawTail(ctx, C, y, bh) {
    const E = endT();
    if (!(E > dur() + 1e-6)) return;
    const sp = span(dur(), E);
    if (!sp) return;
    const [x0, x1] = [sp[0] + 2, sp[1]];
    if (x1 - x0 < 2) return;
    ctx.globalAlpha = 0.85;
    ctx.fillStyle = "#000";
    rr(ctx, x0, y, x1 - x0, bh, tlClipR);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 1;
    ctx.strokeStyle = C["line-2"];
    rr(ctx, x0 + 0.5, y + 0.5, x1 - x0 - 1, bh - 1, tlClipR);
    ctx.stroke();
    ctx.setLineDash([]);
    const lx = Math.max(x0, 0) + 8, room = Math.min(x1, st.laneW) - lx - 8;
    if (room > 30) {
      ctx.font = `600 11px ${C.sans}`;
      ctx.textBaseline = "middle";
      ctx.fillStyle = C.muted;
      ctx.fillText(tlEllipsize(ctx, t("Black after the video"), room), lx, y + bh / 2);
    }
  }

  const ovPath = new Map();
  function ovIcon(kind) {
    if (ovPath.has(kind)) return ovPath.get(kind);
    let p = null;
    try { const d = typeof ovKindPath === "function" ? ovKindPath(kind) : ""; if (d) p = new Path2D(d); } catch { p = null; }
    ovPath.set(kind, p);
    return p;
  }
  function ovLabel(o) {
    try { if (typeof ovItemLabel === "function") { const s = ovItemLabel(o); if (s) return String(s); } } catch {}
    const names = { text: () => t("Text"), rect: () => t("Rectangle"), ellipse: () => t("Ellipse"), line: () => t("Line"), arrow: () => t("Arrow"), pen: () => t("Drawing"),
      blur: () => t("Blur box"), image: () => t("Picture"), gif: () => t("GIF"), video: () => t("Clip") };
    return names[o.kind] ? names[o.kind]() : String(o.kind || "");
  }
  function drawOv(L, C) {
    const ctx = L.ctx, h = L.h;
    prep(ctx, h);
    const { rows } = ovLayout(), items = ovItems();
    const y = 3, bh = h - 6;
    const dragId = st.drag?.ovId && st.drag.moved ? st.drag.ovId : null, dragSet = dragId && st.drag.group ? new Set(st.drag.group) : null;
    items.forEach((o, i) => {
      if (rows[i] !== L.k) return;
      const sp = span(o.from, o.to);
      if (!sp) return;
      const x0 = sp[0] + 0.5, x1 = sp[1] - 0.5, w = x1 - x0;
      if (w < 1) return;
      const fxEd = o.kind === "shake" ? fxApi()?.editing?.() || [] : [];
      const sel = ovIsSel(o.id), tint = o.kind === "blur" ? C.muted : o.kind === "shake" ? C.warn : o.kind === "adjust" ? C.ok : o.kind === "color" && /^#[0-9a-f]{6}$/i.test(o.color || "") ? o.color : isMedia(o) ? C.file : C["accent-2"] || C.accent;
      ctx.save();
      rr(ctx, x0, y, w, bh, tlClipR);
      ctx.fillStyle = C.raised;
      ctx.fill();
      ctx.clip();
      ctx.globalAlpha = dragId === o.id || dragSet?.has(o.id) ? 0.5 : sel ? 0.6 : 0.34;
      ctx.fillStyle = tint;
      ctx.fillRect(x0, y, w, bh);
      ctx.globalAlpha = 1;
      if (Array.isArray(o.keys)) {
        ctx.fillStyle = C.text;
        for (const k of o.keys) {
          const kx = X(k?.t);
          if (!(kx >= x0 - 4 && kx <= x1 + 4)) continue;
          ctx.beginPath();
          ctx.moveTo(kx, y + bh - 8); ctx.lineTo(kx + 3, y + bh - 5); ctx.lineTo(kx, y + bh - 2); ctx.lineTo(kx - 3, y + bh - 5);
          ctx.fill();
        }
      }
      const ml = Number.isFinite(o.mlen) && o.mlen > 0.05 && o.loop ? o.mlen : 0;
      if (ml && (o.to - o.from) / ml < 200) {
        ctx.globalAlpha = 0.4;
        ctx.fillStyle = C.text;
        for (let s = o.from + ml - (Number.isFinite(o.off) ? o.off % ml : 0); s < o.to - 1e-6; s += ml) { const lx = X(s); if (lx > x0 && lx < x1) ctx.fillRect(Math.round(lx) - 0.5, y, 1, bh); }
        ctx.globalAlpha = 1;
      }
      const lx = Math.max(x0, 0) + 6, room = Math.min(x1, st.laneW) - lx - 6;
      const p = ovIcon(o.kind);
      let tx = lx;
      if (p && room >= 16) {
        ctx.save();
        ctx.translate(lx, y + (bh - 14) / 2);
        ctx.scale(14 / 24, 14 / 24);
        ctx.strokeStyle = C.text;
        ctx.lineWidth = 2;
        ctx.lineCap = ctx.lineJoin = "round";
        ctx.stroke(p);
        ctx.restore();
        tx += 19;
      }
      if (room - (tx - lx) > 14) {
        ctx.font = `600 11px ${C.sans}`;
        ctx.textBaseline = "middle";
        ctx.fillStyle = C.text;
        ctx.fillText(tlEllipsize(ctx, ovLabel(o), room - (tx - lx)), tx, y + bh / 2 + 0.5);
      }
      ctx.restore();
      ctx.lineWidth = sel ? 2 : 1;
      ctx.strokeStyle = sel ? C["accent-2"] || C.accent : C["line-2"];
      rr(ctx, x0 + (sel ? 1 : 0.5), y + (sel ? 1 : 0.5), w - (sel ? 2 : 1), bh - (sel ? 2 : 1), tlClipR);
      ctx.stroke();
      if (o.kind === "shake" && fxEd.includes(o.id)) {
        ctx.save();
        ctx.fillStyle = "rgba(255,255,255,.3)";
        ctx.fillRect(x0, y, w, bh);
        ctx.lineWidth = 2;
        ctx.strokeStyle = "#fff";
        ctx.strokeRect(x0 + 1, y + 1, w - 2, bh - 2);
        ctx.restore();
      }
      if (w > 18) {
        ctx.fillStyle = C.text;
        ctx.globalAlpha = 0.6;
        if (x1 - x0 >= 24) for (const ex of [x0 + 2, x1 - 2 - tlGripW]) if (ex > -6 && ex < st.laneW + 6) grip(ctx, ex, y, bh);
        ctx.globalAlpha = 1;
      }
    });
    drawFades(ctx, C, L.id, y, bh);
  }
  function ovAtX(k, x) {
    const { rows } = ovLayout(), items = ovItems(), v = timeAtX(x);
    for (let i = items.length - 1; i >= 0; i--) {
      if (rows[i] !== k) continue;
      const hit = tlSpanHit(items[i].from, items[i].to, v, st.pps);
      if (hit) return { o: items[i], hit };
    }
    return null;
  }
  /** Only a picture of the clip that is there: another clip's would pass for it. */
  function thumbAt(src) {
    const g = st.thumbs.length === 1 ? st.thumbs[0] : st.thumbs.find((x) => src >= x.at - 1e-6 && src < x.at + x.len);
    if (!g) return null;
    const list = g.pics, i = Math.min(list.length - 1, Math.max(0, Math.floor(((src - g.at) / (g.len || srcLen())) * list.length)));
    for (let d = 0; d < list.length; d++) {
      if (list[i - d]?.ok) return list[i - d].img;
      if (list[i + d]?.ok) return list[i + d].img;
    }
    return null;
  }

  function drawAudio(L, C) {
    const ctx = L.ctx, h = L.h;
    prep(ctx, h);
    const lane = emLaneOf(m, L.id);
    if (!lane) return;
    const lm = !!lane.muted, lv = lane.kind === "lane" || lane.kind === "track" ? lane.volume ?? 1 : 1;
    if (lane.kind === "track") {
      drawBlock(L, C, lane, false, 1);
      for (const p of emParts(m)) if (m.parts[p.i]?.noSound || p.freeze) { const sp = span(p.at, p.end, 4); if (sp) ctx.clearRect(sp[0], 2, sp[1] - sp[0], h - 4); }
    }
    for (const r of m.audio) if (r.kind === "file" && r.lane === L.id) drawBlock(L, C, r, lm, lv);
    drawFades(ctx, C, L.id, 4, h - 8);
  }
  function drawBlock(L, C, row, laneMuted, laneVol) {
    const ctx = L.ctx, h = L.h;
    const file = row.kind === "file";
    const muted = row.muted || laneMuted;
    const a = file ? row.offset : 0, b = file ? emRowEnd(m, row) : dur();
    const sp = span(a, b);
    if (!sp) return;
    const [bx0, bx1] = sp, y = 4, bh = h - 8, mid = y + bh / 2, half = bh / 2 - 4;
    const tint = muted ? C.dim : file ? C.file : C.accent;
    ctx.save();
    rr(ctx, bx0, y, bx1 - bx0, bh, tlClipR);
    ctx.clip();
    ctx.fillStyle = C.raised;
    ctx.fillRect(bx0, y, bx1 - bx0, bh);
    ctx.globalAlpha = muted ? 0.18 : 0.3;
    ctx.fillStyle = tint;
    ctx.fillRect(bx0, y, bx1 - bx0, bh);
    ctx.globalAlpha = 1;
    const segs = file ? [{ i: 0, start: a, end: b, removed: false }] : emSegments(m);
    const levelAt = (i) => (file ? (row.muted ? 0 : row.volume) : row.gains[i]);
    for (const s of segs) {
      if (file || row.gains[s.i] !== 0) continue;
      const ss = span(Math.max(a, s.start), Math.min(b, s.end));
      if (!ss || ss[1] <= ss[0]) continue;
      ctx.globalAlpha = 0.75;
      ctx.fillStyle = C["raised-2"];
      ctx.fillRect(ss[0], y, ss[1] - ss[0], bh);
      ctx.globalAlpha = 1;
    }
    const wave = st.waves.get(row.id);
    const from = Math.max(0, bx0), to = Math.min(st.laneW, bx1);
    if (wave) {
      const loud = new Path2D(), quiet = new Path2D();
      let si = 0, asked = -1, hidden = false;
      for (let k = Math.floor((from + st.scrollX) / tlBarStep); ; k++) {
        const x = k * tlBarStep - st.scrollX;
        if (x >= to) break;
        const s0 = timeAtX(x);
        const s1 = Math.min(timeAtX(x + tlBarStep), s0 + tlBarStep / st.pps), sc = (s0 + s1) / 2;
        if (sc < a || sc >= b) continue;
        while (!file && si < segs.length - 1 && sc >= segs[si].end) si++;
        if (!file && asked !== si && typeof emGameHidden === "function") { asked = si; hidden = emGameHidden(m, row, si); }
        const g = muted || hidden ? 0 : (file ? 1 : row.gains[si] ?? 1) * row.volume * laneVol;
        const base = file ? row.trimStart - row.offset : 0, mapped = !file && hasParts();
        const w0 = file ? emRowFileAt(m, row, s0) - base : mapped ? srcAt(s0) : s0, w1 = file ? emRowFileAt(m, row, s1) - base : mapped ? w0 + (s1 - s0) * pieceSpeedAt(s0) : s1;
        const p = tlPeakMax(wave.peaks, (w0 + base) * wave.ps, (w1 + base) * wave.ps);
        const hh = Math.max(1, Math.min(1, p * g * tlWaveGain) * half);
        (g > 0 ? loud : quiet).roundRect(x + 0.5, mid - hh, tlBarW, hh * 2, 1);
      }
      ctx.fillStyle = tint;
      ctx.globalAlpha = 0.95;
      ctx.fill(loud);
      ctx.fillStyle = C.dim;
      ctx.fill(quiet);
      ctx.globalAlpha = 1;
    } else {
      ctx.globalAlpha = 0.5;
      ctx.fillStyle = tint;
      ctx.fillRect(from, Math.round(mid), to - from, 1);
      ctx.globalAlpha = 1;
      if (!file && opts.soundLoading?.()) {
        ctx.font = `600 10.5px ${C.sans}`;
        ctx.textBaseline = "middle";
        ctx.fillStyle = C.muted;
        ctx.globalAlpha = 0.8;
        ctx.fillText(t("Loading sound…"), Math.max(from, 0) + 10, mid - 9);
        ctx.globalAlpha = 1;
      }
    }
    if (!file) overlays(ctx, C, a, b, y, bh);
    ctx.restore();
    ctx.lineWidth = 1;
    ctx.strokeStyle = C["line-2"];
    rr(ctx, bx0 + 0.5, y + 0.5, bx1 - bx0 - 1, bh - 1, tlClipR);
    ctx.stroke();
    if (!file) drawGaps(ctx, C, y, bh, false);
    if (file) {
      ctx.fillStyle = C.text;
      ctx.globalAlpha = 0.7;
      if (X(b) - X(a) >= 24) for (const ex of [X(a) + 2, X(b) - 2 - tlGripW]) if (ex > -6 && ex < st.laneW + 6) grip(ctx, ex, y, bh);
      ctx.globalAlpha = 1;
    }
    selOutline(ctx, C, a, b, y, bh, row.id);
    ctx.font = `600 10.5px ${C.mono}`;
    ctx.textBaseline = "middle";
    for (const s of segs) {
      const g = levelAt(s.i);
      if (Math.abs(g - 1) < 0.005 || s.removed) continue;
      const ss = span(Math.max(a, s.start), Math.min(b, s.end), 0);
      if (!ss) continue;
      const right = Math.min(ss[1], st.laneW) - 6;
      if (g === 0) {
        if (right - 18 < ss[0] + 4) continue;
        ctx.globalAlpha = 0.8;
        ctx.fillStyle = C.bg;
        rr(ctx, right - 20, y + 3, 20, 16, 5);
        ctx.fill();
        ctx.globalAlpha = 1;
        icon(ctx, "muted", right - 17, y + 4, 14, C.muted);
        continue;
      }
      const txt = t("{pct}%", { pct: Math.round(g * 100) });
      const w = ctx.measureText(txt).width + 10;
      if (right - w < ss[0] + 4) continue;
      ctx.globalAlpha = 0.85;
      ctx.fillStyle = C.bg;
      rr(ctx, right - w, y + 3, w, 16, 5);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.fillStyle = g > 1 ? C.warn : C.text;
      ctx.fillText(txt, right - w + 5, y + 11.5);
    }
    if (st.names) label(ctx, C, "note", tlRowName(row), bx0, bx1, y + bh - 24);
    if (file && row.group && bx1 - bx0 > 16) groupMark(ctx, C, Math.max(bx0, 0) + 5, y + 4);
  }
  function groupMark(ctx, C, x, y) {
    ctx.save();
    ctx.globalAlpha = 0.9;
    ctx.fillStyle = C["accent-2"] || C.accent;
    rr(ctx, x, y, 8, 8, 2);
    ctx.fill();
    ctx.fillStyle = C.bg;
    ctx.fillRect(x + 2, y + 3.5, 4, 1);
    ctx.restore();
  }

  function placeCuts() {
    const n = m.cuts.length;
    if (el.cuts.children.length !== n) {
      const title = esc(t("Drag to move this cut, double-click to join the two segments"));
      el.cuts.innerHTML = m.cuts.map((_, i) => `<div class="tl-cut" data-tl-cut="${i}" title="${title}" style="top:${rowsTop()}px"><b></b></div>`).join("");
    }
    const f = m.removed.indexOf(false), l = m.removed.lastIndexOf(false);
    for (let i = 0; i < n; i++) {
      const c = el.cuts.children[i], x = X(m.cuts[i]);
      const vis = x > -8 && x < st.laneW + 8 && i !== f - 1 && i !== l && !lockedCut(i);
      c.style.transform = `translateX(${vis ? x : -100}px)`;
      c.classList.toggle("drag", st.drag?.type === "cut" && st.drag.moved && st.drag.c === i);
    }
    placeMarks();
    placeXfs();
  }
  function placeXfs() {
    if (!el.xfs) return;
    const can = typeof xfCuts === "function" && typeof opts.onTransition === "function";
    const cuts = can ? xfCuts(m) : [], groups = can && typeof xfGroups === "function" ? xfGroups(m) : [];
    const bot = rowsTop() + vidH(), out = [];
    for (const g of groups) {
      const x0 = X(g.from), x1 = X(g.to);
      if (x1 < -8 || x0 > st.laneW + 8) continue;
      const w = Math.max(14, x1 - x0), name = typeof xfName === "function" ? xfName(g.kind) : "";
      out.push(`<div class="tl-xf on xf-k-${g.kind}" data-tl-xf-at="${g.at}" style="transform:translate(${Math.round(x0 + (x1 - x0) / 2 - w / 2)}px,${bot - 19}px);width:${Math.round(w)}px" title="${esc(t("{name}, {sec} s. Click to change or remove it.", { name, sec: tlFmtLen(g.len) }))}"><b></b>${w > 60 ? `<span>${esc(name)}</span>` : ""}</div>`);
    }
    for (const c of cuts) {
      if (groups.some((g) => Math.abs(g.at - c.at) < 0.05)) continue;
      const x = X(c.at);
      if (x < -8 || x > st.laneW + 8) continue;
      out.push(`<div class="tl-xf" data-tl-xf-at="${c.at}" style="transform:translate(${Math.round(x) - 9}px,${bot - 19}px)" title="${esc(t("Add a transition here"))}"><b></b></div>`);
    }
    const html = out.join("");
    if (html !== st.xfHtml) { st.xfHtml = html; el.xfs.innerHTML = html; }
  }
  function placeMarks() {
    const dragI = st.drag?.type === "mark" && st.drag.moved ? st.drag.i : -1;
    const list = marks().map((sec, i) => ({ sec, i, at: tlFmtPrecise(sec), label: markLabel(i), name: emMarkName(m, i) }));
    const sig = `${dragI}#${rowsTop()}#` + list.map((b) => `${b.i}:${b.at}:${b.label}`).join("|");
    if (sig !== st.markSig) {
      st.markSig = sig;
      el.bmFlags.innerHTML = list.map((b) => {
        const tip = b.name ? t("Marker {n} ({name}) at {time}", { n: b.i + 1, name: b.name, time: b.at }) : t("Marker {n} at {time}", { n: b.i + 1, time: b.at });
        return `<div class="tl-bmk${b.i === dragI ? " drag" : ""}" data-tl-bm="${b.i}" title="${esc(`${tip}\n${t("Drag to move it, double-click to name it")}`)}"><b>${b.i + 1}</b>${b.name ? `<span>${esc(b.name)}</span>` : ""}</div>`;
      }).join("");
      el.bmLines.innerHTML = list.map((b) => `<div class="tl-bml${b.i === dragI ? " drag" : ""}" style="top:${tlRulerH}px"></div>`).join("");
    }
    list.forEach((b, k) => {
      const x = Math.round(X(b.sec) * 2) / 2, vis = x > -16 && x < st.laneW + 16;
      el.bmFlags.children[k].style.transform = el.bmLines.children[k].style.transform = `translateX(${vis ? x : -100}px)`;
    });
  }
  function draw() {
    if (!st.laneW) return;
    return typeof emHold === "function" ? emHold(drawNow) : drawNow();
  }
  function drawNow() {
    const C = colors();
    if (inval.all || inval.ruler) drawRuler(C);
    for (const L of st.lanes) {
      if (!inval.all && !inval.lanes.has(L.id)) continue;
      if (L.kind === "video") drawVideo(L, C); else if (L.kind === "ov") drawOv(L, C); else drawAudio(L, C);
    }
    if (inval.all) placeCuts();
    inval.all = false;
    inval.ruler = false;
    inval.lanes.clear();
  }

  function placePlayhead(sec) {
    const x = Math.round(X(sec) * 2) / 2;
    const vis = x >= -6 && x <= st.laneW + 6;
    if (vis !== st.phVis) { st.phVis = vis; el.ph.style.visibility = el.phK.style.visibility = vis ? "" : "hidden"; }
    if (vis && x !== st.phX) {
      st.phX = x;
      el.ph.style.transform = el.phK.style.transform = `translateX(${x}px)`;
    }
  }

  function follow(prev, now) {
    if (!st.laneW) return;
    const x = X(now);
    if (x >= 0 && x <= st.laneW - 4) return;
    const xp = X(prev), wasIn = xp >= 0 && xp <= st.laneW - 4;
    const jump = Math.abs(now - prev) > 0.5;
    const vx = tlPad + now * st.pps;
    if (wasIn && !jump && x > st.laneW - 4) setScroll(vx - 24);
    else if (wasIn || jump) setScroll(vx - st.laneW / 3);
  }

  function frame(ts) {
    st.raf = 0;
    let busy = true;
    try { busy = step(ts); } finally {
      st.idleFrames = busy ? 0 : st.idleFrames + 1;
      if (!st.raf && !st.dead && st.idleFrames < tlIdleFrames) st.raf = requestAnimationFrame(frame);
    }
  }
  function step(ts) {
    if (window.devicePixelRatio !== st.dpr) { st.dpr = window.devicePixelRatio || 1; markSize(); }
    const sized = inval.size && st.laneW > 0;
    if (sized) applySize();
    const input = !!(st.wheelP || st.hoverE);
    flushWheel();
    if (st.hoverE) { const he = st.hoverE; st.hoverE = null; if (typeof emHold === "function") emHold(() => onHover(he)); else onHover(he); }
    const ovMoved = ovSig() !== st.ovSigShown;
    if (ovMoved) ovChanged();
    const real = +opts.getTime() || 0;
    let now = real;
    if (st.drag?.type === "seek" && st.drag.at !== undefined) now = st.drag.at;
    else if (st.hold) {
      if (Math.abs(real - st.hold.at) < 0.06 || performance.now() > st.hold.until) st.hold = null;
      else now = st.hold.at;
    }
    const moved = now !== st.lastT;
    if (!st.drag && Number.isFinite(st.lastT) && moved) follow(st.lastT, now);
    st.lastT = now;
    st.shownT = now;
    flushMove(st.drag);
    if (st.drag?.moved && st.drag.type !== "click") edgeScroll();
    const dirty = inval.all || inval.ruler || inval.lanes.size > 0;
    if (dirty) draw();
    const busy = !!(st.drag || st.hold || sized || input || ovMoved || moved || (dirty && st.laneW > 0));
    if (!dirty && !st.drag && typeof opts.uiDue === "function" && opts.uiDue(ts) === false) return true;
    placePlayhead(st.shownT);
    updateBarCheap(st.shownT, false);
    const tc = tlFmtPrecise(st.shownT);
    if (tc !== st.tcText) { st.tcText = tc; el.tc.textContent = tc; }
    return busy;
  }
  function missedChange() {
    const now = +opts.getTime() || 0, bar = st.bar.cheap || [];
    if (now !== st.lastT) return "time";
    if (ovSig() !== st.ovSigShown) return "overlays";
    if (canSplitAt(now) !== bar[0] || (m.undo.length > 0) !== bar[1] || (m.redo.length > 0) !== bar[2]) return "buttons";
    return "";
  }
  function idleCheck() {
    if (st.raf || st.dead) return;
    const what = missedChange();
    if (!what) return;
    if (!st.missedWake) { st.missedWake = what; console.warn(`Glint timeline: ${what} changed while the timeline slept; its idle check woke it`); }
    wake();
  }

  function snapCands(skip) {
    const c = [0, dur(), ...m.cuts.filter((_, i) => !(skip.cut === i)), ...marks().filter((x) => x !== skip.mark)];
    if (!skip.playhead) c.push(st.shownT);
    for (const r of m.audio) if (r.kind === "file" && r.id !== skip.row) c.push(r.offset, emRowEnd(m, r));
    for (const o of ovItems()) if (o.id !== skip.ov && !skip.ovs?.has(o.id)) c.push(o.from, o.to);
    if (!skip.ov && !skip.row) c.push(endT());
    if (st.beatSnap) c.push(...beatList());
    return c;
  }
  const snapTol = () => tlSnapPx / st.pps;
  const snapAt = (sec, cands) => tlSnap(sec, cands, snapTol());
  function showTip(sec, text) {
    el.tip.hidden = false;
    el.tip.textContent = text || tlFmtPrecise(sec);
    el.tip.style.transform = `translateX(${Math.min(st.laneW - 30, Math.max(30, X(sec)))}px) translateX(-50%)`;
  }
  const fileHit = (row, x) => tlSpanHit(row.offset, emRowEnd(m, row), timeAtX(x), st.pps);
  const laneAt = (clientY) => st.lanes.find((L) => { const r = L.el.getBoundingClientRect(); return clientY >= r.top && clientY < r.bottom; }) || null;
  function clipAtX(laneId, x) {
    const L = m.audio.filter((r) => r.kind === "file" && r.lane === laneId);
    for (let i = L.length - 1; i >= 0; i--) { const hit = fileHit(L[i], x); if (hit) return { row: L[i], hit }; }
    return null;
  }
  const clipSel = (r) => ({ row: r.id, seg: emSegmentAt(m, Math.min(dur() - 1e-6, Math.max(0, r.offset + (emRowEnd(m, r) - r.offset) / 2))) });
  function pieceAtX(id, x) {
    const v = timeAtX(x);
    if (id !== "video") {
      const c = clipAtX(id, x);
      if (c) return { row: c.row.id, seg: emSegmentAt(m, Math.min(dur() - 1e-6, Math.max(0, v))) };
      const lane = emLaneOf(m, id);
      if (!lane || lane.kind !== "track") return null;
    }
    if (!(v >= 0 && v <= dur())) return null;
    const seg = emSegmentAt(m, Math.min(v, dur() - 1e-6));
    if (id !== "video" && (segGap(seg) || emSegNoSound(m, seg))) return null;
    return { row: id, seg };
  }
  function lanePieces(id) {
    const cx = (sec) => tlPad + sec * st.pps;
    const segs = emSegments(m);
    if (id === "video") return segs.map((s) => ({ seg: s.i, x0: cx(s.start), x1: cx(s.end) })).filter((p) => p.x1 > p.x0);
    const lane = emLaneOf(m, id);
    if (!lane) return [];
    const out = lane.kind === "track" ? segs.filter((s) => !segGap(s.i) && !emSegNoSound(m, s.i)).map((s) => ({ seg: s.i, row: id, x0: cx(s.start), x1: cx(s.end) })) : [];
    for (const r of m.audio) if (r.kind === "file" && r.lane === id) { const c = clipSel(r); out.push({ seg: c.seg, row: r.id, x0: cx(r.offset), x1: cx(emRowEnd(m, r)) }); }
    return out.filter((p) => p.x1 > p.x0);
  }

  function onDown(e) {
    if (e.button !== 0 || st.drag) return;
    flushWheel();
    st.hoverE = null;
    closeMenu();
    const rect = el.lanes.getBoundingClientRect();
    const x = e.clientX - rect.left, at = timeAtX(x);
    const d = { x0: e.clientX, y0: e.clientY, sx0: st.scrollX, rect, moved: false, snapped: false, lastE: e, ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey };
    const cut = e.target.closest("[data-tl-cut]"), bm = e.target.closest("[data-tl-bm]");
    const bmAt = bm ? marks()[+bm.dataset.tlBm] : undefined;
    const lane = e.target.closest("[data-tl-lane]");
    let vh = null, fh = null;
    if (st.tool === "blade" && lane && !cut && bmAt === undefined) {
      e.preventDefault();
      const sec = e.altKey ? at : snapAt(at, [st.shownT, ...marks()]).at;
      if (lane.dataset.tlLane === "video") { if (!doSplit(sec, { video: true })) showTip(sec, t("Cannot split here")); }
      else if (lane.dataset.tlKind === "ov") { const hit = ovAtX(+lane.dataset.tlLane.slice(2), x); if (hit) doOvSplit(hit.o.id, sec); }
      else { const c = clipAtX(lane.dataset.tlLane, x); if (c) { if (!doSplit(sec, { clip: c.row.id })) showTip(sec, t("Cannot split here")); } else if (emRow(m, lane.dataset.tlLane)?.kind === "track" && !doSplit(sec, { video: true })) showTip(sec, t("Cannot split here")); }
      return;
    }
    if (cut) Object.assign(d, { type: "cut", c: +cut.dataset.tlCut });
    else if (bmAt !== undefined) Object.assign(d, { type: "mark", i: +bm.dataset.tlBm, at0: bmAt, at: bmAt, marks0: marks().slice(), names0: marks().map((_, k) => emMarkName(m, k)) });
    else if (e.target.closest("[data-tl-ph], [data-tl-ruler]")) Object.assign(d, { type: "seek", moved: true });
    else if (lane && !(lane.dataset.tlLane === "video" && zoomKeyAt(x, e.clientY)) && (fh = fadeHit(lane, x, e.clientY))) {
      Object.assign(d, { type: "fade", kind: fh.it.kind, key: fh.it.key, side: fh.side, a: fh.it.a, b: fh.it.b, dx: x - fh.hx, len0: fh.side === "in" ? fh.it.fi : fh.it.fo, base: emState(m) });
    }
    else if (lane && lane.dataset.tlLane === "video" && ["key", "line"].includes((vh = velHit(x, e.clientY))?.on)) {
      const L = velLane(), v = vh.v;
      Object.assign(d, { type: "vel", on: vh.on, pi: v.idx, ks: vh.ks, p0: { ...v.p }, keys0: v.keys, a: v.a, b: v.b, base: emState(m),
        dx: vh.on === "key" ? x - vh.q.x : 0, ly0: e.clientY - L.el.getBoundingClientRect().top });
    }
    else if (lane && lane.dataset.tlKind === "ov") {
      const k = +lane.dataset.tlLane.slice(2), hit = ovAtX(k, x);
      if (!hit) Object.assign(d, { type: "click", sel: null, ovClear: true, bandOv: true });
      else {
        const o = hit.o;
        Object.assign(d, { type: "ov-" + hit.hit, ovId: o.id, ovRow: k, grab: at,
          o0: { from: o.from, to: o.to, off: o.off, keys: Array.isArray(o.keys) ? o.keys.map((q) => q?.t) : null } });
        const L = ovSelIds();
        if (hit.hit === "move" && L.length > 1 && L.includes(o.id) && !d.ctrl && !d.shift) {
          d.group = L;
          d.g0 = L.map((id) => { const x = ovById(id); return { id, from: x.from, to: x.to, keys: Array.isArray(x.keys) ? x.keys.map((q) => q?.t) : null }; });
        }
      }
    } else if (lane) {
      const id = lane.dataset.tlLane, ch = id === "video" ? null : clipAtX(id, x), row = ch?.row || null, hit = ch?.hit || null;
      const sel = pieceAtX(id, x);
      const body = id === "video" && sel && !zoomKeyAt(x, e.clientY) && !pieceEndHit(x) && gapHitRight(x) < 0;
      const pressedSel = hit === "move" ? st.sels.some((s) => s.row === row.id) : body ? tlSelHas(st.sels, sel) && !segGap(sel.seg) : false;
      if (pressedSel && st.sels.length > 1 && !d.ctrl && !d.shift) {
        const pre = emState(m), n0 = m.undo.length, tid = tmpGroupOn(st.sels);
        if (tid) d.tmp = { id: tid, pre, preTemp: emState(m), n0 };
        else if (emState(m) !== pre) emRestore(m, pre);
      }
      if (hit) Object.assign(d, { type: hit, rowId: row.id, lane0: row.lane, row0: { offset: row.offset, trimStart: row.trimStart, length: row.length }, grab: at, sel: clipSel(row), base: emState(m), marks0: (m.marks || []).slice() });
      else Object.assign(d, { type: "click", sel });
      const zk = id === "video" ? zoomKeyAt(x, e.clientY) : null;
      const pe = id === "video" && !zk ? pieceEndHit(x) : null;
      if (zk) Object.assign(d, { type: "zkey", pi: zk.pi, t0: zk.t, cur: zk.t, sel: undefined });
      else if (pe) {
        const p = emPieceList(m)[pe.i];
        const P0 = emParts(m);
        Object.assign(d, { gapAfter0: P0[pe.i + 1]?.gap ? P0[pe.i + 1].len : null, gapBefore0: P0[pe.i - 1]?.gap ? P0[pe.i - 1].len : null });
        Object.assign(d, { type: "piece-end", sel, i: pe.i, side: pe.side, base: emState(m), marks0: (m.marks || []).slice(), at0: p.at, src0: p.src, len0: p.len, lo: p.lo, hi: p.hi, speed: p.speed });
      } else if (id === "video" && sel) {
        const gi = gapHitRight(x);
        if (gi >= 0) Object.assign(d, { type: "gap-edge", gap: gi, base: emState(m), at0: emParts(m)[gi].at, len0: emParts(m)[gi].len });
        else if (!segGap(sel.seg) && !d.ctrl && !d.shift) {
          const P = emParts(m), i = hasParts() ? emPartAt(m, at) : 0, p = P[i] || { at: 0, end: dur(), len: dur() };
          d.clip = { i, at0: p.at, len: p.end - p.at, grab: at, grp: m.parts?.[i]?.group || null };
        }
      }
    } else return;
    e.preventDefault();
    st.drag = d;
    host.classList.add("tl-dragging");
    host.dataset.tlDrag = d.type;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("blur", onLost);
    if (d.type === "seek" && d.moved) apply(d, e);
    else if (d.type === "seek") { seekExact(d.at); showTip(d.at); }
  }
  function onLost() {
    const d = st.drag;
    if (!d) return;
    try { onLost0(d); } finally { tmpDone(d); }
  }
  function onLost0(d) {
    if (!d.moved) return endDrag();
    if (d.snapped && typeof d.base === "string") {
      emRestore(m, d.base);
      if (m.marks && d.marks0) m.marks = d.marks0.slice();
      if (m.undo[m.undo.length - 1] === d.base) m.undo.pop();
      for (const x of st.lanes) x.el.classList.remove("tl-drop-to");
      el.rows.classList.remove("tl-drop-new");
      el.pdrop.hidden = true;
      endDrag();
      relaid("cancel");
      return;
    }
    onUp(d.lastE || { clientX: d.x0, clientY: d.y0, target: host });
  }
  function onMove(e) {
    const d = st.drag;
    if (!d) return;
    if (e.buttons === 0) return onUp(e);
    d.lastE = e;
    if (!d.moved) {
      const dist = d.type === "click" || d.type === "ov-move" || d.type === "move" || d.type === "vel" ? Math.max(Math.abs(e.clientX - d.x0), Math.abs(e.clientY - d.y0)) : Math.abs(e.clientX - d.x0);
      if (dist < tlDragPx) return;
      d.moved = true;
      if (d.type === "click" && d.clip) { d.type = "clip"; host.dataset.tlDrag = "clip"; }
      else if (d.type === "click") startBand(d);
    }
    d.pendE = e;
  }
  function flushMove(d) {
    if (!d || !d.pendE) return;
    const e = d.pendE;
    d.pendE = null;
    apply(d, e);
  }
  function apply(d, e) {
    if (d.type === "band") return moveBand(d, e);
    const x = e.clientX - d.rect.left, raw = timeAtX(x), free = e.altKey;
    const snap = (sec, skip) => (free ? sec : snapAt(sec, snapCands(skip)).at);
    if (d.type === "mark") {
      if (!d.snapped) { emSnapshot(m); d.snapped = true; d.base = m.undo[m.undo.length - 1]; }
      const want = Math.min(maxT(), Math.max(0, snap(raw, { mark: d.at0 })));
      emSetMarks(m, d.marks0, d.names0);
      const k = emMoveMark(m, d.i, want);
      if (k >= 0) { d.at = want; d.k = k; } else { emSetMarks(m, d.marks0, d.names0); d.k = d.i; if (d.at !== d.at0) { const j = emMoveMark(m, d.i, d.at); if (j >= 0) d.k = j; } }
      showTip(d.at, `${t("Marker {n}", { n: d.i + 1 })}  ${tlFmtPrecise(d.at)}`);
      markAll();
      return;
    }
    if (d.type === "seek") {
      const at = Math.min(maxT(), Math.max(0, snap(raw, { playhead: true })));
      d.at = at;
      st.shownT = at;
      showTip(at);
      opts.onSeek?.(at);
      return;
    }
    if (d.type === "clip") {
      if (d.clip.grp) {
        if (!d.snapped) { emSnapshot(m); d.snapped = true; d.base = m.undo[m.undo.length - 1]; d.marks0 = (m.marks || []).slice(); }
        emRestore(m, d.base);
        if (m.marks) m.marks = d.marks0.slice();
        markAll();
      }
      const c = d.clip, P = emParts(m), drop = hasParts() ? tlDropAt(P, c.i, raw) : { mode: "free" };
      const vTop = st.lanes.find((L) => L.id === "video")?.el.getBoundingClientRect().top ?? -Infinity;
      if (e.clientY < vTop - 2 && opts.canPieceUp?.()) {
        el.pdrop.hidden = true;
        let from = Math.max(0, c.at0 + raw - c.grab);
        if (!free) { const cands = [0, st.shownT, ...marks(), ...ovItems().flatMap((o) => [o.from, o.to])]; const s1 = snapAt(from, cands), s2 = snapAt(from + c.len, cands); if (s1.hit || s2.hit) from = Math.max(0, s1.dist <= s2.dist ? s1.at : s2.at - c.len); }
        d.ghost = { mode: "up", from, to: from + c.len };
        showTip(from, t("On the picture at {time}", { time: tlFmtPrecise(from) }));
        markLane("video");
        return;
      }
      if (drop.mode === "beside") {
        const q = P[drop.k], from = drop.after ? q.end : q.at - c.len;
        d.ghost = { mode: "beside", k: drop.k, after: drop.after, from: drop.after ? q.end : Math.max(0, from), to: drop.after ? q.end + c.len : q.at };
        el.pdrop.hidden = false;
        el.pdrop.style.top = `${tlRulerH + ovN() * tlOvH}px`;
        el.pdrop.style.transform = `translateX(${Math.round(X(drop.after ? q.end : q.at))}px)`;
        showTip(drop.after ? q.end : q.at, drop.after ? t("After {name}", { name: q.title || "" }) : t("Before {name}", { name: q.title || "" }));
      } else {
        el.pdrop.hidden = true;
        let from = Math.max(0, c.at0 + raw - c.grab);
        if (!free) {
          const cands = [0, st.shownT, ...marks(), ...P.filter((p) => !p.gap && p.i !== c.i).flatMap((p) => [p.at, p.end])];
          const s1 = snapAt(from, cands), s2 = snapAt(from + c.len, cands);
          if (s1.hit || s2.hit) from = Math.max(0, s1.dist <= s2.dist ? s1.at : s2.at - c.len);
        }
        from = groupFrom(c.i, c.grp, from);
        d.ghost = { mode: "free", from, to: from + c.len };
        showTip(from);
        if (c.grp && Math.abs(from - c.at0) > 1e-6) {
          const obj = m.parts[c.i];
          emPlacePart(m, c.i, from);
          const q = emParts(m).find((x) => m.parts[x.i] === obj);
          if (q) groupMove(c.grp, q.at - c.at0, obj);
          changed("order", false);
        }
      }
      markLane("video");
      return;
    }
    if (d.type === "fade") {
      let at = timeAtX(x - d.dx);
      if (!free) { const sn = snapAt(at, [st.shownT, ...marks(), ...(st.beatSnap ? beatList() : [])]); if (sn.hit) at = sn.at; }
      let sec = Math.min(d.b - d.a, Math.max(0, d.side === "in" ? at - d.a : d.b - at));
      if (sec * st.pps < 4) sec = 0;
      if (!d.snapped) { emSnapshot(m); d.snapped = true; }
      emRestore(m, d.base);
      fadeSet({ kind: d.kind, key: d.key }, d.side, sec);
      showTip(d.side === "in" ? d.a + sec : d.b - sec, sec > 0 ? `${d.side === "in" ? t("Fade in") : t("Fade out")} ${sec.toFixed(2)} s` : t("No fade"));
      changed(fadeWhat(d.kind), false);
      return;
    }
    if (d.type === "vel") {
      const L = velLane();
      if (!L) return;
      const { yt, yb } = velBand(L.h), ly = e.clientY - L.el.getBoundingClientRect().top, keys = d.keys0.map((k) => ({ ...k }));
      const fine = e.ctrlKey || e.metaKey ? 0.25 : 1;
      if (d.on === "key") {
        const k = d.ks[0], n = keys.length;
        let s = velSy(velYs(keys[k].s) + ((d.ly0 - ly) / (yb - yt)) * fine), u = keys[k].t;
        if (!free && Math.abs(velYs(s) - velYs(1)) * (yb - yt) <= 2.5) s = 1;
        const pinned = (k === 0 && Math.abs(u - d.a) < 1e-3) || (k === n - 1 && Math.abs(u - d.b) < 1e-3);
        if (!pinned) {
          const lo = Math.max(d.a, k > 0 ? keys[k - 1].t + 0.03 : d.a), hi = Math.min(d.b, k < n - 1 ? keys[k + 1].t - 0.03 : d.b);
          u = Math.min(hi, Math.max(lo, emPartSrcAt(d.p0, timeAtX(x - d.dx) - d.p0.at)));
        }
        keys[k] = { t: u, s };
      } else {
        const f = ((d.ly0 - ly) / (yb - yt)) * fine;
        for (const k of d.ks) keys[k].s = velSy(velYs(d.keys0[k].s) + f);
      }
      if (!d.snapped) { emSnapshot(m); d.snapped = true; }
      emRestore(m, d.base);
      emSetPieceVel(m, d.pi, keys);
      const q = keys[d.ks[0]], pNow = emPieceList(m)[d.pi];
      showTip(pNow ? pNow.at + emPartRelAt(pNow, q.t) : raw, d.on === "key" ? `${q.s.toFixed(2)}x` : d.ks.map((k) => `${keys[k].s.toFixed(2)}x`).join(" · "));
      changed("speed");
      return;
    }
    if (d.type === "zkey") {
      const p = m.canvas?.pieces?.[d.pi];
      if (!p || !Array.isArray(p.keys) || typeof kfRetime !== "function") return;
      if (!d.snapped) { emSnapshot(m); d.snapped = true; }
      const to = free ? raw : snapAt(raw, [st.shownT, ...marks(), ...m.cuts]).at;
      d.cur = kfRetime(p.keys, d.cur, Math.max(0, to), Math.max(dur(), endT()));
      showTip(d.cur);
      changed("canvas", false);
      return;
    }
    if (d.type === "piece-end") {
      if (!d.snapped) { emSnapshot(m); d.snapped = true; }
      emRestore(m, d.base);
      if (m.marks) m.marks = d.marks0.slice();
      const L = emPieceList(m), cands = [st.shownT, ...marks(), ...L.filter((p) => p.i !== d.i && !p.gap).flatMap((p) => [p.at, p.at + p.len]), ...beatList()];
      const want = free ? raw : snapAt(raw, cands).at;
      const part0 = m.parts ? m.parts[d.i] : null, edge0 = d.side === "end" ? d.at0 + d.len0 : d.at0;
      const r = emTrimPiece(m, d.i, d.side, want);
      if (!r) return;
      if (part0?.group) for (const x of m.audio) if (x.kind === "file" && x.group === part0.group && Math.abs((d.side === "end" ? x.offset + x.length : x.offset) - edge0) < 1e-3) {
        if (d.side === "end") { emTrimClip(m, x.id, "end", r.at + r.len); continue; }
        const gained = d.src0 - r.src, lo = Number.isFinite(x.fileLo) ? x.fileLo : 0;
        const ts = Math.max(lo, x.trimStart - gained);
        x.length = Math.max(EM_MIN_SEG, x.length + (x.trimStart - ts));
        x.trimStart = ts;
        x.offset = r.at;
      }
      if (!!st.ripple !== !!e.shiftKey) {
        const P1 = emParts(m);
        if (d.side === "end") {
          const g = P1[d.i + 1];
          if (g && g.gap && g.len > (d.gapAfter0 || 0) + 1e-6) emSetGapLen(m, d.i + 1, d.gapAfter0 || 0);
        } else if (d.gapBefore0 == null) {
          if (P1[d.i] && P1[d.i].gap) emCloseGap(m, d.i);
        } else if (P1[d.i - 1] && P1[d.i - 1].gap && P1[d.i - 1].len > d.gapBefore0 + 1e-6) emSetGapLen(m, d.i - 1, d.gapBefore0);
        const q = emPieceList(m)[d.i];
        if (q && !q.gap) { r.at = q.at; r.len = q.len; r.src = q.src; }
      }
      const sp = d.speed || 1;
      const limit = !r.freeze && (d.side === "end" ? r.src + r.len * sp >= d.hi - 1e-6 && want > r.at + r.len + 0.02 : r.src <= d.lo + 1e-6 && want < d.at0 - (d.src0 - d.lo) / sp - 0.02);
      host.classList.toggle("tl-limit", limit);
      const edgeT = d.side === "end" ? r.at + r.len : r.at;
      showTip(edgeT, limit ? t("No more footage") : `${tlFmtPrecise(edgeT)} · ${tlFmtLen(r.len)} s`);
      changed("trim");
      opts.onTrimPeek?.({ at: r.at, src: r.src, len: r.len, ...(r.freeze ? { freeze: true } : {}) }, d.side, sp);
      return;
    }
    if (d.type === "gap-edge") {
      if (!d.snapped) { emSnapshot(m); d.snapped = true; }
      emRestore(m, d.base);
      let end = Math.max(d.at0, raw);
      if (!free) end = snapAt(end, [st.shownT, ...marks()]).at;
      emSetGapLen(m, d.gap, end - d.at0);
      showTip(d.at0 + Math.max(0, end - d.at0), t("Gap {sec} s", { sec: tlFmtLen(Math.max(0, end - d.at0)) }));
      changed("gap");
      return;
    }
    if (d.type === "cut") {
      if (lockedCut(d.c)) return;
      if (!d.snapped) { emSnapshot(m); d.snapped = true; }
      const used = emMoveCut(m, d.c, snap(raw, { cut: d.c }));
      showTip(used);
      changed("cut", false);
      return;
    }
    if (d.type.startsWith("ov-")) {
      const o = ovById(d.ovId);
      if (!o) return;
      if (!d.snapped) { emSnapshot(m); d.snapped = true; d.maxT = maxT(); }
      o.from = d.o0.from; o.to = d.o0.to;
      if (d.o0.off !== undefined) o.off = d.o0.off;
      if (d.o0.keys && Array.isArray(o.keys)) o.keys.forEach((q, i) => { if (q && Number.isFinite(d.o0.keys[i])) q.t = d.o0.keys[i]; });
      const skip = { ov: o.id };
      if (d.type === "ov-move" && d.group) {
        for (const g of d.g0) { const x = ovById(g.id); if (!x) continue; x.from = g.from; x.to = g.to; if (g.keys && Array.isArray(x.keys)) x.keys.forEach((q, i) => { if (q && Number.isFinite(g.keys[i])) q.t = g.keys[i]; }); }
        const len = o.to - o.from, lo = Math.min(...d.g0.map((g) => g.from));
        let from = Math.max(0, d.o0.from + raw - d.grab);
        if (!free) {
          const c = snapCands({ ov: o.id, ovs: new Set(d.group) }), s1 = snapAt(from, c), s2 = snapAt(from + len, c);
          if (s1.hit || s2.hit) from = s1.dist <= s2.dist ? s1.at : s2.at - len;
        }
        emMoveOverlays(m, d.group, Math.max(from - d.o0.from, -lo), d.maxT - EM_OV_MIN);
        d.ovTo = d.ovRow;
        showTip(o.from);
      } else if (d.type === "ov-move") {
        const len = o.to - o.from;
        let from = Math.min(d.maxT - EM_OV_MIN, Math.max(0, d.o0.from + raw - d.grab));
        if (!free) {
          const c = snapCands(skip), s1 = snapAt(from, c), s2 = snapAt(from + len, c);
          if (s1.hit || s2.hit) from = Math.max(0, s1.dist <= s2.dist ? s1.at : s2.at - len);
        }
        emMoveOverlay(o, from - o.from);
        const lane = laneAt(e.clientY);
        d.ovTo = lane?.kind === "ov" ? lane.k : lane ? -1 : d.ovRow;
        showTip(o.from);
      } else {
        const side = d.type === "ov-left" ? "left" : "right";
        emTrimOverlay(o, side, Math.min(d.maxT, snap(raw, skip)));
        showTip(side === "left" ? o.from : o.to, `${tlFmtPrecise(side === "left" ? o.from : o.to)} · ${tlFmtLen(o.to - o.from)} s`);
      }
      ovChanged();
      opts.onChange?.("overlay");
      return;
    }
    let row = emRow(m, d.rowId);
    if (!row) return;
    if (!d.snapped) { emSnapshot(m); d.snapped = true; d.maxT = maxT(); }
    const r0 = d.row0;
    if (d.type === "move") {
      const len = emRowEnd(m, row) - row.offset, hi = Math.max(0, d.maxT - EM_MIN_SEG);
      let o = Math.min(hi, Math.max(0, r0.offset + raw - d.grab));
      if (!free) {
        const c = snapCands({ row: d.rowId });
        const s1 = snapAt(o, c), s2 = snapAt(o + len, c);
        if (s1.hit || s2.hit) o = s1.dist <= s2.dist ? s1.at : s2.at - len;
        o = Math.min(hi, Math.max(0, o));
      }
      if (row.group) {
        emRestore(m, d.base);
        if (m.marks) m.marks = d.marks0.slice();
        row = emRow(m, d.rowId);
        groupMove(row.group, o - r0.offset);
        changed("file", true);
      } else emPlaceFile(m, d.rowId, { offset: o });
      const bodyR = el.body.getBoundingClientRect();
      if (e.clientY > bodyR.bottom - 16 && el.body.scrollTop + el.body.clientHeight < el.body.scrollHeight) el.body.scrollTop += 8;
      const rowsR = el.rows.getBoundingClientRect(), last = st.lanes[st.lanes.length - 1];
      let L = laneAt(e.clientY);
      const below = (!L && e.clientY > rowsR.bottom - 1) || (L && L === last && e.clientY > L.el.getBoundingClientRect().bottom - 12) || e.clientY > Math.min(rowsR.bottom, bodyR.bottom) - 6;
      if (below) L = null;
      d.toLane = L ? (L.kind === "track" || L.kind === "lane" ? L.id : "no") : below ? "new" : d.toLane;
      for (const x of st.lanes) x.el.classList.toggle("tl-drop-to", d.toLane === x.id && x.id !== d.lane0);
      el.rows.classList.toggle("tl-drop-new", d.toLane === "new");
      host.classList.toggle("tl-limit", d.toLane === "no");
      showTip(row.offset, d.toLane === "no" ? t("Audio clips go on audio rows only") : undefined);
    } else {
      const side = d.type === "left" ? "start" : "end", at = snap(raw, { row: d.rowId });
      emRestore(m, d.base);
      if (m.marks) m.marks = d.marks0.slice();
      row = emRow(m, d.rowId);
      const edge0 = side === "start" ? r0.offset : r0.offset + r0.length;
      const r = emTrimClip(m, d.rowId, side, at);
      if (row.group) for (const x of m.audio) if (x !== row && x.kind === "file" && x.group === row.group && Math.abs((side === "start" ? x.offset : x.offset + x.length) - edge0) < 1e-3) emTrimClip(m, x.id, side, side === "start" ? r.at : r.at + r.len);
      if (row.group) emParts(m).forEach((p) => { if (m.parts[p.i]?.group === row.group && Math.abs((side === "start" ? p.at : p.end) - edge0) < 1e-3) emTrimPiece(m, p.i, side, side === "start" ? r.at : r.at + r.len); });
      const limit = side === "start" ? at < r.at - 0.02 : at > r.at + r.len + 0.02;
      host.classList.toggle("tl-limit", limit);
      showTip(side === "start" ? r.at : r.at + r.len, limit ? t("No more footage") : undefined);
      changed("file");
      return;
    }
    changed("file", false);
  }

  function startBand(d) {
    d.type = "band";
    host.dataset.tlDrag = "band";
    d.bx0 = d.x0 - d.rect.left + d.sx0;
    d.by0 = d.y0 - d.rect.top;
    d.base = d.ctrl ? st.sels.map((s) => ({ ...s })) : [];
    d.ovBase = d.ctrl ? ovSelIds() : [];
  }
  function bandOvHits(box) {
    const x0 = Math.min(box.x0, box.x1), x1 = Math.max(box.x0, box.x1), y0 = Math.min(box.y0, box.y1), y1 = Math.max(box.y0, box.y1);
    const { rows } = ovLayout(), items = ovItems(), cx = (sec) => tlPad + sec * st.pps, out = [];
    for (const L of st.lanes) {
      if (L.kind !== "ov" || !(L.el.offsetTop < y1 && L.el.offsetTop + L.h > y0)) continue;
      items.forEach((o, i) => { if (rows[i] === L.k && cx(o.from) < x1 && cx(o.to) > x0) out.push(o.id); });
    }
    return out;
  }
  function moveBand(d, e) {
    const lr = el.lanes.getBoundingClientRect();
    const bx1 = e.clientX - lr.left + st.scrollX, by1 = e.clientY - lr.top;
    const rowsTop = el.rows.offsetTop, rowsBot = rowsTop + el.rows.offsetHeight;
    const left = Math.max(0, Math.min(d.bx0, bx1) - st.scrollX), right = Math.min(st.laneW, Math.max(d.bx0, bx1) - st.scrollX);
    const vTop = el.body.scrollTop + tlRulerH, vBot = el.body.scrollTop + el.body.clientHeight;
    const top = Math.max(rowsTop, vTop, Math.min(d.by0, by1)), bot = Math.max(top, Math.min(rowsBot, vBot, Math.max(d.by0, by1)));
    clearTimeout(st.bandTimer);
    el.band.classList.remove("out");
    el.band.hidden = false;
    el.band.style.left = `${left}px`;
    el.band.style.top = `${top}px`;
    el.band.style.width = `${Math.max(0, right - left)}px`;
    el.band.style.height = `${Math.max(0, bot - top)}px`;
    const rows = st.lanes.map((L) => ({ id: L.id, y0: L.el.offsetTop, y1: L.el.offsetTop + L.h, pieces: lanePieces(L.id) }));
    const hits = tlBandHits(rows, { x0: d.bx0, x1: bx1, y0: d.by0, y1: by1 });
    const ovHits = bandOvHits({ x0: d.bx0, x1: bx1, y0: d.by0, y1: by1 });
    if (ovHits.length && (d.bandOv || !hits.length)) { setOvSel([...d.ovBase, ...ovHits], ovSelIds().find((id) => ovHits.includes(id)) || ovHits[0]); return; }
    if (st.ovSel && !d.ovBase.length) pickOv(null);
    const prim = hits.find((s) => sameSel(s, d.sel)) || hits[0] || (d.ctrl ? st.sel : null);
    setSels(tlSelMerge(d.base, hits), prim);
  }

  function edgeScroll() {
    const d = st.drag, e = d.lastE;
    const x = e.clientX - d.rect.left, zone = 28;
    let v = 0;
    if (x < zone) v = -Math.ceil((zone - x) / 2);
    else if (x > st.laneW - zone) v = Math.ceil((x - (st.laneW - zone)) / 2);
    let vy = 0;
    if (d.type === "band" || d.type === "move") {
      const br = el.body.getBoundingClientRect(), top = br.top + tlRulerH, y = e.clientY;
      if (y < top + 18 && el.body.scrollTop > 0) vy = -Math.ceil((top + 18 - y) / 2);
      else if (y > br.bottom - 18 && el.body.scrollTop + el.body.clientHeight < el.body.scrollHeight) vy = Math.ceil((y - (br.bottom - 18)) / 2);
    }
    if (!v && !vy) return;
    const before = st.scrollX, beforeY = el.body.scrollTop;
    if (v) setScroll(st.scrollX + Math.max(-40, Math.min(40, v)));
    if (vy) el.body.scrollTop += Math.max(-30, Math.min(30, vy));
    if (st.scrollX !== before || el.body.scrollTop !== beforeY) apply(d, e);
  }
  function onUp(e) {
    const d0 = st.drag;
    flushMove(d0);
    try { onUp0(e); } finally { tmpDone(d0); }
  }
  function onUp0(e) {
    const d = st.drag;
    endDrag();
    if (!d) return;
    if (d.type === "seek" && d.at !== undefined) st.hold = { at: d.at, until: performance.now() + 500 };
    if (d.type === "mark") {
      if (!d.moved) { seekExact(d.at0); showTip(d.at0); }
      else if (d.snapped && m.undo[m.undo.length - 1] === emState(m)) { m.undo.pop(); markAll(); }
      else marksChanged();
    }
    if (d.type === "zkey") { if (!d.moved) seekExact(d.t0); else if (d.snapped && m.undo[m.undo.length - 1] === emState(m)) m.undo.pop(); }
    if (d.type === "clip" && d.snapped && d.base) { emRestore(m, d.base); if (m.marks) m.marks = d.marks0.slice(); m.undo.pop(); changed("order"); }
    if (d.type === "clip" && d.ghost) { if (d.ghost.mode === "up") doPieceUp(d.clip.i, d.ghost.from); else doPlaceClip(d.clip, d.ghost); }
    if ((d.type === "move" || d.type === "left" || d.type === "right") && d.snapped && d.rowId) {
      for (const x of st.lanes) x.el.classList.remove("tl-drop-to");
      el.rows.classList.remove("tl-drop-new");
      const row = emRow(m, d.rowId);
      if (d.type === "move" && row) {
        if (d.toLane === "no") { emRestore(m, d.base); if (m.marks) m.marks = d.marks0.slice(); }
        else if (d.toLane && d.toLane !== d.lane0) emMoveClip(m, d.rowId, { lane: d.toLane });
      }
      if (m.undo[m.undo.length - 1] === emState(m)) m.undo.pop();
      else changed("file");
    }
    if (d.type === "vel") {
      if (!d.moved) { if (d.on === "key") { const q = d.keys0[d.ks[0]]; seekExact(Math.min(d.p0.at + d.p0.len - 1e-3, d.p0.at + emPartRelAt(d.p0, q.t))); } }
      else if (d.snapped) { if (m.undo[m.undo.length - 1] === emState(m)) m.undo.pop(); else changed("speed"); }
      markLane("video");
    }
    if (d.type === "fade" && d.snapped) {
      if (m.undo[m.undo.length - 1] === emState(m)) m.undo.pop();
      else changed(fadeWhat(d.kind));
    }
    if (d.type === "piece-end" && d.snapped) {
      if (m.undo[m.undo.length - 1] === emState(m)) m.undo.pop();
      else relaid("trim");
    }
    if (d.type === "gap-edge" && d.snapped) {
      if (m.undo[m.undo.length - 1] === emState(m)) m.undo.pop();
      else relaid("gap");
    }
    if (d.type.startsWith("ov-")) {
      const fxa = !d.moved && d.ctrl && ovById(d.ovId)?.kind === "shake" ? fxApi() : null;
      if (!d.moved && (d.ctrl || d.shift)) {
        if (fxa?.toggleEdit && st.ovSel && st.ovSel !== d.ovId && ovById(st.ovSel)?.kind === "shake") fxa.toggleEdit(d.ovId);
        toggleOv(d.ovId);
      } else if (!d.moved) pickOv(d.ovId);
      else {
        const L = ovItems(), i = L.findIndex((o) => o.id === d.ovId);
        if (d.type === "ov-move" && i >= 0 && d.ovTo !== undefined && d.ovTo !== d.ovRow) {
          const [o] = L.splice(i, 1);
          if (d.ovTo > d.ovRow) L.push(o); else L.unshift(o);
          ovChanged();
        }
        if (d.snapped && m.undo[m.undo.length - 1] === emState(m)) m.undo.pop();
        else changed("overlay");
        if (d.group) setOvSel(d.group, d.ovId);
        else if (st.ovSel !== d.ovId) pickOv(d.ovId);
      }
    }
    if (d.ovClear && !d.moved && st.ovSel) pickOv(null);
    if (!d.moved && d.sel !== undefined) clickSel(d);
    // A drag that ends outside the timeline must not count as a click on the viewer's backdrop.
    if (d.moved || !host.contains(e.target)) swallowClick();
  }
  function clickSel(d) {
    const s = d.sel;
    if (d.shift && s && st.sel) {
      const rect = tlSelRect(rowOrder(), st.sel, s, pieceExists);
      return setSels(d.ctrl ? tlSelMerge(st.sels, rect) : rect, st.sel);
    }
    if (d.ctrl) {
      if (!s) return;
      const had = tlSelHas(st.sels, s);
      return setSels(tlSelToggle(st.sels, s), had ? (sameSel(st.sel, s) ? null : st.sel) : s);
    }
    const all = s ? groupSels(s) : [];
    if (all.length > 1) return setSels(all, s);
    setSel(s);
  }
  function endDrag() {
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", onUp);
    window.removeEventListener("blur", onLost);
    const d = st.drag;
    st.drag = null;
    host.classList.remove("tl-dragging", "tl-limit");
    delete host.dataset.tlDrag;
    el.tip.hidden = true;
    el.pdrop.hidden = true;
    if (!el.band.hidden) {
      el.band.classList.add("out");
      clearTimeout(st.bandTimer);
      st.bandTimer = setTimeout(() => { el.band.hidden = true; el.band.classList.remove("out"); }, 170);
    }
    markAll();
  }
  function swallow(e) { e.stopPropagation(); e.preventDefault(); unswallow(); }
  function unswallow() { window.removeEventListener("click", swallow, true); clearTimeout(st.swallowTimer); }
  function swallowClick() {
    unswallow();
    window.addEventListener("click", swallow, true);
    st.swallowTimer = setTimeout(unswallow, 0);
  }

  function queueHover(e) { st.hoverE = e; }
  function onHover(e) {
    if (st.drag) return;
    const lane = e.target.closest("[data-tl-lane]");
    let cur = "", tip = null;
    if (st.velHover && lane?.dataset.tlKind !== "video") { st.velHover = null; markLane("video"); draw(); }
    const fx0 = lane ? e.clientX - el.lanes.getBoundingClientRect().left : 0;
    const fh = lane && !(lane.dataset.tlLane === "video" && zoomKeyAt(fx0, e.clientY)) ? fadeHit(lane, fx0, e.clientY) : null;
    const fk = fh ? { kind: fh.it.kind, key: fh.it.key, side: fh.side } : null;
    if ((st.fadeHover?.key ?? null) !== (fk?.key ?? null) || st.fadeHover?.side !== fk?.side || st.fadeHover?.kind !== fk?.kind) { st.fadeHover = fk; markAll(); draw(); }
    if (st.tool === "blade") cur = "";
    else if (fh) {
      cur = "fade";
      tip = fh.side === "in" ? t("Drag along the clip to fade it in") : t("Drag along the clip to fade it out");
    }
    else if (lane && lane.dataset.tlKind === "video") {
      const x = e.clientX - el.lanes.getBoundingClientRect().left, p = pieceAtX("video", x), pe = pieceEndHit(x);
      const vh = velHit(x, e.clientY), vk = vh?.on === "key" ? { idx: vh.v.idx, k: vh.k } : null;
      if ((st.velHover?.idx ?? -1) !== (vk?.idx ?? -1) || (st.velHover?.k ?? -1) !== (vk?.k ?? -1)) { st.velHover = vk; markLane("video"); draw(); }
      if (vh && vh.on !== "clip") {
        cur = vh.on === "key" ? "vel" : "vel-line";
        tip = vh.on === "key" ? t("Up is faster, down is slower (Ctrl: finer). Double-click removes the point.") : t("Drag the line up or down to change the speed here. Double-click puts a point on it.");
        if (el.lanes.dataset.tlCur !== cur) el.lanes.dataset.tlCur = cur;
        if (lane.title !== tip) lane.title = tip;
        return;
      }
      cur = pe || gapHitRight(x) >= 0 ? "resize" : p && !segGap(p.seg) ? "grab" : "";
      const q = pe ? emPieceList(m)[pe.i] : null, none = q && (pe.side === "start" ? q.src <= q.lo + 1e-6 : q.src + q.flen >= q.hi - 1e-6);
      tip = pe ? `${pe.side === "start" ? t("Drag to trim the start, or out to bring back what was cut") : t("Drag to trim the end, or out to bring back what was cut")}${none ? "\n" + t("No more footage on this side") : ""}`
        : gapHitRight(x) >= 0 ? t("Drag to make the gap longer or shorter") : p && segGap(p.seg) ? t("A gap: black and silent. Click it, then Delete closes it.") : p ? t("Drag to move the clip.") : "";
    } else if (lane && (lane.dataset.tlKind === "track" || lane.dataset.tlKind === "lane")) {
      const rect = el.lanes.getBoundingClientRect();
      const ch = clipAtX(lane.dataset.tlLane, e.clientX - rect.left), row = ch?.row || null, hit = ch?.hit || null;
      cur = hit === "move" ? "grab" : hit ? "resize" : "";
      tip = hit ? `${tlRowName(row)}\n${t("Click it, then scroll to move the sound inside it (Shift: finer, Ctrl: 1 s)")}\n${t("Drag it up or down onto any audio row.")}` : "";
    } else if (lane && lane.dataset.tlKind === "ov") {
      const rect = el.lanes.getBoundingClientRect();
      const hit = ovAtX(+lane.dataset.tlLane.slice(2), e.clientX - rect.left);
      cur = hit?.hit === "move" ? "grab" : hit ? "resize" : "";
      tip = hit ? `${ovLabel(hit.o)}\n${t("Drag to move, drag an end to trim. Right-click for more.")}` : "";
    }
    if (el.lanes.dataset.tlCur !== cur) el.lanes.dataset.tlCur = cur;
    if (tip !== null && lane.title !== tip) lane.title = tip;
  }
  function onWheel(e) {
    const rect = el.lanes.getBoundingClientRect();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? st.laneW : 1;
    const lane = e.target.closest?.("[data-tl-lane]");
    const row = lane && (lane.dataset.tlKind === "track" || lane.dataset.tlKind === "lane") && !st.drag ? clipAtX(lane.dataset.tlLane, e.clientX - rect.left)?.row || null : null;
    if (row && st.sels.some((s) => s.row === row.id) && fileHit(row, e.clientX - rect.left)) {
      e.preventDefault();
      const dy = e.deltaY || e.deltaX; // Shift turns a wheel's deltaY into deltaX
      const step = tlSlipStep(dy, e.shiftKey, e.ctrlKey || e.metaKey);
      if (!step) return;
      if (st.slip?.id !== row.id) { if (st.slip) clearTimeout(st.slip.timer); emSnapshot(m); st.slip = { id: row.id, timer: 0, snap: m.undo.length }; }
      clearTimeout(st.slip.timer);
      st.slip.timer = setTimeout(() => {
        const s = st.slip;
        st.slip = null;
        if (s && m.undo.length === s.snap && m.undo[m.undo.length - 1] === emState(m)) m.undo.pop();
      }, 700);
      if (emSlipFile(m, row.id, step)) {
        changed("file");
        const at = Math.round(row.trimStart * 100) / 100;
        showTip(row.offset, t("Sound from {time} of the file", { time: tlFmtPrecise(at) }));
        clearTimeout(st.slipTip);
        st.slipTip = setTimeout(() => { if (!st.drag) el.tip.hidden = true; }, 900);
      }
      return;
    }
    if (e.ctrlKey) {
      e.preventDefault();
      if (st.wheelP?.kind !== "zoom") flushWheel();
      st.wheelP = { kind: "zoom", f: (st.wheelP?.f ?? 1) * Math.exp(-e.deltaY * unit * 0.0015), x: e.clientX - rect.left };
      return;
    }
    const dv = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    if (!dv) return;
    if (contentW() - st.laneW < 1 && dv === e.deltaY && !e.shiftKey) return;
    e.preventDefault();
    if (st.wheelP?.kind !== "scroll") flushWheel();
    st.wheelP = { kind: "scroll", d: (st.wheelP?.d ?? 0) + dv * unit };
  }
  function flushWheel() {
    const w = st.wheelP;
    if (!w) return;
    st.wheelP = null;
    if (w.kind === "zoom") zoomAround(w.f, w.x);
    else setScroll(st.scrollX + w.d);
  }
  function onDbl(e) {
    const bm = e.target.closest("[data-tl-bm]");
    if (bm) return void renameMark(+bm.dataset.tlBm);
    const cut = e.target.closest("[data-tl-cut]");
    if (cut) return void doJoin(+cut.dataset.tlCut);
    if (e.target.closest("[data-tl-lane]")?.dataset.tlLane !== "video") return;
    const x = e.clientX - el.lanes.getBoundingClientRect().left, vh = velHit(x, e.clientY);
    if (vh?.on === "key") velDelKey(vh.v, vh.k);
    else if (vh) velAddKey(vh.v, x);
  }

  function onCtx(e) {
    e.preventDefault();
    e.stopPropagation();
    if (st.drag) return;
    flushWheel();
    const rect = el.lanes.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const ovLane = e.target.closest("[data-tl-lane]");
    if (ovLane?.dataset.tlKind === "ov") {
      const hit = ovAtX(+ovLane.dataset.tlLane.slice(2), x);
      if (hit) {
        if (!ovIsSel(hit.o.id)) pickOv(hit.o.id);
        openMenu(ovMenuHtml(hit.o), e.clientX, e.clientY, (act) => ovAct(act, hit.o.id));
      }
      return;
    }
    const cutEl = e.target.closest("[data-tl-cut]"), bmEl = e.target.closest("[data-tl-bm]");
    const at = timeAtX(x);
    let mark = bmEl ? +bmEl.dataset.tlBm : markAtX(x);
    if (mark < 0) { const near = emMarkNear(m, at, EM_MARK_GAP); if (near >= 0) mark = near; }
    const c = {
      at, mark, cut: cutEl ? +cutEl.dataset.tlCut : -1,
      splitAt: e.altKey ? at : snapAt(at, marks()).at,
    };
    const lane = !cutEl ? e.target.closest("[data-tl-lane]") : null;
    if (lane) {
      const p = pieceAtX(lane.dataset.tlLane, x);
      if (p && !tlSelHas(st.sels, p)) setSel(p);
      c.video = lane.dataset.tlLane === "video" && !!p && !segGap(p.seg);
      if (c.video) { c.vel = velHit(x, e.clientY); c.velPi = emPieceList(m).findIndex((q) => !q.gap && at >= q.at - 1e-6 && at < q.at + q.len); c.freeze = emPieceList(m)[c.velPi]?.freeze ? c.velPi : -1; c.freezeAt = c.splitAt; }
    }
    openMenu(menuHtml(c), e.clientX, e.clientY, (act, arg) => menuAct(act, arg, c));
  }
  function menuHtml(c) {
    const item = (act, path, label, { arg = "", on = null } = {}) =>
      `<button type="button" role="${on === null ? "menuitem" : "menuitemcheckbox"}"${on === null ? "" : ` aria-checked="${on}"`} data-tl-m="${act}" data-tl-arg="${esc(String(arg))}" class="${on ? "on" : ""}">${tlSvg(path)}<span>${esc(label)}</span></button>`;
    const out = [], top = [], mk = [];
    if (c.mark >= 0 && c.mark < marks().length) {
      mk.push(item("mark-rename", tlPaths.mark, t("Rename marker {n}", { n: c.mark + 1 })));
      mk.push(item("mark-remove", tlPaths.markOff, t("Delete marker {n}", { n: c.mark + 1 })));
    } else if (c.at >= 0 && c.at <= maxT()) mk.push(item("mark-add", tlPaths.mark, t("Insert a marker here")));
    const now = +opts.getTime() || 0, vis = { marks: marks() };
    if (emNextMark(vis, now) !== null) mk.push(item("mark-next", tlPaths.markNext, t("Go to the next marker")));
    if (emPrevMark(vis, now) !== null) mk.push(item("mark-prev", tlPaths.markPrev, t("Go to the previous marker")));
    if (marks().length >= 2) mk.push(item("mark-clear", tlPaths.trash, t("Delete all markers")));
    out.push(...mk);
    if (mk.length) out.push("<hr>");
    const n = st.sels.length;
    if (n > 1) out.push(`<div class="menu-head">${esc(t("{n} selected", { n }))}</div>`);
    if (c.cut >= 0 && c.cut < m.cuts.length && !lockedCut(c.cut)) top.push(item("join", tlPaths.join, t("Remove this cut point"), { arg: c.cut }));
    if (canSplitAt(c.splitAt)) top.push(item("split-at", tlPaths.split, t("Split here"), { arg: c.splitAt }));
    if (c.video && c.freeze < 0 && emFreezeSrc(m, c.freezeAt) !== null) top.push(item("freeze-at", tlPaths.freeze, keyTip(t("Freeze this frame"), "freeze"), { arg: c.freezeAt }));
    if (c.video && c.freeze >= 0) {
      const cur = emPieceList(m)[c.freeze]?.len || 0;
      const chips = TL_FREEZE_LENS.map((v) => {
        const on = Math.abs(cur - v) < 0.005;
        return `<button type="button" role="menuitemradio" aria-checked="${on}" data-tl-m="freeze-len" data-tl-arg="${v}" class="${on ? "on" : ""}">${esc(t("{n} s", { n: v }))}</button>`;
      }).join("");
      top.push(`<div class="tl-mlevel" role="group" aria-label="${esc(t("Freeze length"))}">${tlSvg(tlPaths.freeze)}<span>${esc(t("Freeze length"))}</span><div class="tl-mchips">${chips}</div></div>`);
    }
    const plan = removePlan();
    if (plan.ok) top.push(item("remove", plan.restore ? tlPaths.restore : tlPaths.trash, plan.restore ? t("Restore") : t("Cut out")));
    if (st.sels.length) top.push(item("ungroup", tlPaths.ungroup, keyTip(t("Ungroup"), "ungroup")));
    if (st.sels.filter((s) => s.row === "video" || isClip(s.row)).length >= 2) top.push(item("group", tlPaths.group, keyTip(t("Group"), "group")));
    const vids = st.sels.filter((s) => s.row === "video");
    if (vids.some((s) => !segGap(s.seg)) && m.removed.some((r, i) => !r && !segGap(i) && !vids.some((s) => s.seg === i)))
      top.push(item("lift", tlPaths.lift, t("Cut out and leave a gap")));
    if (selGaps().length) top.push(item("close-gap", tlPaths.gapClose, t("Close gap")));
    if (emHasGaps(m)) top.push(item("close-gaps", tlPaths.gapClose, t("Close all gaps")));
    if (trimWould("start", c.splitAt)) top.push(item("trim-start", tlPaths.trimStart, t("Trim the start to here"), { arg: c.splitAt }));
    if (trimWould("end", c.splitAt)) top.push(item("trim-end", tlPaths.trimEnd, t("Trim the end to here"), { arg: c.splitAt }));
    const aud = selAudio();
    if (aud.length) {
      const ref = refAudio(), g = levelOf(ref), many = aud.length > 1;
      const label = g === 0 ? (many ? t("Unmute these pieces") : t("Unmute this piece")) : many ? t("Mute these pieces") : t("Mute this piece");
      top.push(item("mute", g === 0 ? tlPaths.vol : tlPaths.muted, label));
      const dots = TL_LEVEL_STOPS.map((v) => `<i style="left:${v / 2}%"></i>`).join("");
      top.push(`<div class="tl-mlevel" role="group" aria-label="${esc(t("Level"))}">${tlSvg(tlPaths.level)}<span>${esc(t("Level"))}</span><div class="tl-mslide"><input type="range" class="tl-range" min="0" max="200" step="1" value="${Math.round(g * 100)}" data-tl-mlevel aria-label="${esc(t("Level"))}"><div class="tl-mdots">${dots}</div></div><output class="tl-pct">${esc(t("{pct}%", { pct: Math.round(g * 100) }))}</output></div>`);
      if (m.audio.length > 1 && soloGroups().length) top.push(item("solo", tlPaths.solo, allSolo() ? t("Unsolo") : many ? t("Solo these pieces") : t("Solo this piece")));
    }
    if (st.sels.some((s) => s.row === "video" && !segGap(s.seg))) {
      const segs = blankSegs(), hidden = segs.length > 0 && !!m.blank[segs[0]];
      top.push(item("blank", hidden ? tlPaths.eye : tlPaths.eyeOff, hidden ? t("Show the video here") : t("Hide the video here")));
    }
    if (c.video && typeof cvApi()?.crop === "function") top.push(item("cv-crop", tlPaths.crop, t("Crop to a part of the picture")));
    if (c.video) {
      if (c.vel?.on === "key") top.push(item("vel-del", tlPaths.trash, t("Remove this speed point")), item("vel-one", tlPaths.vel, t("Set this point to normal speed")));
      else if (c.vel) top.push(item("vel-add", tlPaths.vel, t("Add a speed point here")));
      if (emPieceList(m)[c.velPi]?.vel) top.push(item("vel-off", tlPaths.restore, t("Remove the speed points")));
      top.push(item("vel-show", tlPaths.vel, t("Speed line on every clip"), { on: !!st.velOn }));
    }
    const spl = speedPieces();
    if (spl.length) {
      const cur = emPieceSpeed(m, spl[0]);
      const chips = TL_SPEEDS.map((v) => {
        const on = Math.abs(cur - v) < 0.005;
        return `<button type="button" role="menuitemradio" aria-checked="${on}" data-tl-m="speed" data-tl-arg="${v}" class="${on ? "on" : ""}">${esc(tlSpeedText(v))}</button>`;
      }).join("");
      top.push(`<div class="tl-mlevel" role="group" aria-label="${esc(t("Speed"))}">${tlSvg(tlPaths.level)}<span>${esc(t("Speed"))}</span><div class="tl-mchips">${chips}</div></div>`);
    }
    out.push(...top);
    if (top.length) out.push("<hr>");
    if (typeof opts.onCommand === "function") {
      if (st.sels.length) out.push(item("copy", tlPaths.dup, keyTip(t("Copy"), "copy")));
      if (opts.canPaste?.()) out.push(item("paste", tlPaths.paste, keyTip(t("Paste at the playhead"), "paste")));
      out.push(item("copy-all", tlPaths.dup, keyTip(t("Copy everything"), "copyAll")), "<hr>");
    }
    out.push(item("names", tlPaths.names, t("Names on the audio"), { on: st.names }));
    const ri = rowsInfo();
    if (ri?.ready) {
      if (ri.mode === "titles" && ri.offer) out.push(item("rows-simplify", tlPaths.level, t("Simplify the audio rows")));
      out.push(item("rows-mode", tlPaths.level, t("Show every track"), { on: ri.mode === "titles" }));
    }
    out.push(item("select-all", tlPaths.selAll, t("Select all pieces")), item("fit", tlPaths.fit, t("Fit the whole clip")));
    if (typeof opts.onCommand === "function") out.push("<hr>", item("shortcuts", tlPaths.keys, t("Shortcuts…")), item("fullscreen", tlPaths.full, t("Fullscreen")));
    return out.join("");
  }
  function ovMenuHtml(o) {
    const item = (act, path, label) => `<button type="button" role="menuitem" data-tl-m="${act}" data-tl-arg="">${tlSvg(path)}<span>${esc(label)}</span></button>`;
    const api = ovApi(), L = ovItems(), i = L.indexOf(o), out = [`<div class="menu-head">${esc(ovLabel(o))}</div>`];
    if (isMedia(o) && typeof api?.crop === "function") out.push(item("ov-crop", tlPaths.crop, t("Crop")));
    if (typeof api?.duplicate === "function") out.push(item("ov-dup", tlPaths.dup, t("Duplicate")));
    if (typeof opts.onCommand === "function") out.push(item("ov-copy", tlPaths.dup, t("Copy")));
    if (i < L.length - 1) out.push(item("ov-front", tlPaths.front, t("Bring to front")));
    if (i > 0) out.push(item("ov-back", tlPaths.back, t("Send to back")));
    out.push("<hr>", item("ov-del", tlPaths.trash, t("Delete")));
    return out.join("");
  }
  function ovAct(act, id) {
    const api = ovApi();
    switch (act) {
      case "ov-crop": try { api?.crop?.(id); } catch (e) { console.error("Glint timeline: ov.crop failed", e); } return true;
      case "ov-dup": {
        let nid = null;
        try { nid = api?.duplicate?.(id); } catch (e) { console.error("Glint timeline: ov.duplicate failed", e); }
        ovChanged();
        if (nid && ovById(nid)) pickOv(nid);
        return !!nid;
      }
      case "ov-copy": opts.onCommand?.("copy"); return true;
      case "ov-front": return doOvOrder(id, true);
      case "ov-back": return doOvOrder(id, false);
      case "ov-del": return ovSelIds().length > 1 && ovIsSel(id) ? doOvRemoveMany(ovSelIds()) : doOvRemove(id);
    }
    return false;
  }
  function menuAct(act, arg, c) {
    switch (act) {
      case "mark-add": return doAddMark(c.at);
      case "mark-remove": return doRemoveMark(c.mark);
      case "mark-rename": return renameMark(c.mark);
      case "mark-next": return doGoMark(false);
      case "mark-prev": return doGoMark(true);
      case "mark-clear": return doClearMarks();
      case "vel-del": return velDelKey(c.vel.v, c.vel.k);
      case "vel-one": { const keys = c.vel.v.keys.map((k, j) => (j === c.vel.k ? { t: k.t, s: 1 } : { ...k })); return doVel(c.vel.v.idx, keys); }
      case "vel-add": return velAddKey(c.vel.v, X(c.at));
      case "vel-off": { const p = emPieceList(m)[c.velPi]; return p ? doVel(c.velPi, null, Math.round(p.speed * 100) / 100) : false; }
      case "vel-show": return setVelOn(!st.velOn);
      case "join": return doJoin(+arg);
      case "split-at": return doSplit(+arg);
      case "freeze-at": return doFreeze(+arg);
      case "freeze-len": return doFreezeLen(c.freeze, +arg);
      case "trim-start": return doTrimAt("start", +arg);
      case "trim-end": return doTrimAt("end", +arg);
      case "remove": return doRemove();
      case "lift": return doLift();
      case "ungroup": return doUngroup();
      case "group": return doGroup();
      case "close-gap": return doCloseGaps();
      case "close-gaps": return doCloseAllGaps();
      case "mute": return doMuteSeg();
      case "level": return doLevel(+arg);
      case "solo": return doSolo();
      case "blank": return doBlank();
      case "speed": return doSpeed(+arg);
      case "cv-crop": try { cvApi()?.crop?.(); } catch (e) { console.error("Glint timeline: cv.crop failed", e); } return true;
      case "names": return setNames(!st.names);
      case "rows-simplify": try { opts.rowsApi?.simplify?.(); } catch (e) { console.error("Glint timeline: simplify failed", e); } updateBar(); return true;
      case "rows-mode": { const i = rowsInfo(); if (i?.ready) { try { opts.rowsApi?.everyTrack?.(i.mode !== "titles"); } catch (e) { console.error("Glint timeline: rows mode failed", e); } } updateBar(); return true; }
      case "select-all": return selectAll();
      case "fit": fit(); return true;
      case "copy": case "paste": opts.onCommand?.(act); return true;
      case "copy-all": opts.onCommand?.("copyAll"); return true;
      case "shortcuts": case "fullscreen": opts.onCommand?.(act); return true;
    }
    return false;
  }
  function openMenu(html, x, y, act) {
    closeMenu();
    const box = document.createElement("div");
    box.className = "menu ctx tl-menu";
    box.setAttribute("role", "menu");
    box.innerHTML = html;
    const fs = document.fullscreenElement;
    (fs && fs.contains(host) ? fs : document.body).appendChild(box);
    const r = box.getBoundingClientRect();
    box.style.left = `${Math.max(8, Math.min(x, window.innerWidth - r.width - 8))}px`;
    box.style.top = `${Math.max(8, Math.min(y, window.innerHeight - r.height - 8))}px`;
    const items = () => [...box.querySelectorAll("button:not(:disabled)")];
    const mn = {
      el: box,
      onDown: (e) => { if (!box.contains(e.target)) closeMenu(); },
      onScroll: (e) => { if (!box.contains(e.target)) closeMenu(); },
      onKey: (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); closeMenu(); } },
    };
    box.addEventListener("keydown", (e) => {
      if (e.target.type === "range" && e.key.startsWith("Arrow")) { e.stopPropagation(); return; }
      const list = items(), i = list.indexOf(document.activeElement);
      let next = -1;
      if (e.key === "ArrowDown" || e.key === "ArrowRight" || (e.key === "Tab" && !e.shiftKey)) next = i < 0 ? 0 : (i + 1) % list.length;
      else if (e.key === "ArrowUp" || e.key === "ArrowLeft" || (e.key === "Tab" && e.shiftKey)) next = i < 0 ? list.length - 1 : (i - 1 + list.length) % list.length;
      else if (e.key === "Home") next = 0;
      else if (e.key === "End") next = list.length - 1;
      if (next >= 0) { e.preventDefault(); list[next]?.focus(); }
      e.stopPropagation();
    });
    box.addEventListener("click", (e) => {
      const b = e.target.closest("[data-tl-m]");
      if (!b || b.disabled) return;
      const a = b.dataset.tlM, arg = b.dataset.tlArg;
      closeMenu();
      act(a, arg);
    });
    box.addEventListener("input", (e) => {
      const r = e.target;
      if (!("tlMlevel" in r.dataset) || !selAudio().length) return;
      let pc = +r.value;
      const stop = e.altKey ? undefined : TL_LEVEL_STOPS.find((v) => Math.abs(v - pc) <= 4);
      if (stop !== undefined && stop !== pc) { pc = stop; r.value = String(pc); }
      if (st.gest?.el !== r) { emSnapshot(m); st.gest = { el: r }; }
      for (const q of selAudio()) { emSetGain(m, q.r.id, q.seg, pc / 100); markLane(q.r.id); }
      const out = box.querySelector(".tl-mlevel .tl-pct");
      if (out) out.textContent = t("{pct}%", { pct: pc });
      opts.onChange?.("gain");
      updateBar();
      draw();
    });
    box.addEventListener("change", (e) => { if ("tlMlevel" in e.target.dataset) st.gest = null; });
    box.addEventListener("contextmenu", (e) => { e.preventDefault(); e.stopPropagation(); });
    window.addEventListener("mousedown", mn.onDown, true);
    window.addEventListener("keydown", mn.onKey, true);
    window.addEventListener("scroll", mn.onScroll, true);
    window.addEventListener("blur", closeMenu);
    window.addEventListener("resize", closeMenu);
    st.menu = mn;
    items()[0]?.focus({ preventScroll: true });
  }
  function closeMenu() {
    const mn = st.menu;
    if (!mn) return;
    st.menu = null;
    window.removeEventListener("mousedown", mn.onDown, true);
    window.removeEventListener("keydown", mn.onKey, true);
    window.removeEventListener("scroll", mn.onScroll, true);
    window.removeEventListener("blur", closeMenu);
    window.removeEventListener("resize", closeMenu);
    mn.el.remove();
  }

  function onClick(e) {
    const b = e.target.closest("[data-tl-act]");
    if (!b || b.disabled) return;
    const id = b.dataset.tlRow;
    switch (b.dataset.tlAct) {
      case "split": doSplit(); break;
      case "freeze": doFreeze(+opts.getTime() || 0); break;
      case "rows-simplify": try { opts.rowsApi?.simplify?.(); } catch (e) { console.error("Glint timeline: simplify failed", e); } updateBar(); break;
      case "rows-dismiss": try { opts.rowsApi?.dismiss?.(); } catch (e) { console.error(e); } updateBar(); break;
      case "rows-mode": { const i = rowsInfo(); if (i?.ready) { try { opts.rowsApi?.everyTrack?.(i.mode !== "titles"); } catch (e) { console.error("Glint timeline: rows mode failed", e); } } updateBar(); break; }
      case "remove": doRemoveOrClose(); break;
      case "tool-select": setTool("select"); break;
      case "tool-blade": setTool("blade"); break;
      case "mute": doMuteSeg(); break;
      case "undo": doUndo(false); break;
      case "redo": doUndo(true); break;
      case "zoom-out": zoom(0.8); break;
      case "zoom-in": zoom(1.25); break;
      case "fit": fit(); break;
      case "names": setNames(!st.names); break;
      case "beats": setFlag("beatSnap", "glint.tl.beats", !st.beatSnap); break;
      case "ripple": setFlag("ripple", "glint.tl.ripple", !st.ripple); break;
      case "add": opts.onAddAudio?.(); break;
      case "row-mute": {
        const row = emLaneOf(m, id);
        if (!row) return;
        emSnapshot(m);
        row.muted = !row.muted;
        changed("mute");
        break;
      }
      case "row-remove":
        emSnapshot(m);
        if (!emRemoveRow(m, id)) throw new Error(`timeline: emRemoveRow refused ${id}`);
        changed("file");
        break;
    }
  }
  function onInput(e) {
    const r = e.target;
    const isLevel = "tlLevel" in r.dataset, volId = r.dataset.tlVol;
    if (!isLevel && volId === undefined) return;
    if (isLevel && !selAudio().length) return;
    if (st.gest?.el !== r) { emSnapshot(m); st.gest = { el: r }; }
    const v = +r.value / 100;
    if (isLevel) {
      for (const s of selAudio()) { emSetGain(m, s.r.id, s.seg, v); markLane(s.r.id); }
      el.levelPct.textContent = t("{pct}%", { pct: Math.round(v * 100) });
      opts.onChange?.("gain");
      updateBar();
    } else {
      const row = emLaneOf(m, volId);
      if (!row) return;
      row.volume = Math.min(EM_MAX_GAIN, Math.max(0, v));
      markLane(row.id);
      updateHeads();
      opts.onChange?.("volume");
    }
  }
  function onChangeEv(e) {
    if (e.target.type !== "range") return;
    st.gest = null;
    e.target.blur();
    updateBar();
    updateHeads();
  }

  const ro = new ResizeObserver(() => {
    st.colors = null;
    growHost();
    const w = el.lanes.clientWidth, sb = el.scroll.clientWidth;
    if (w === st.laneW && sb === st.sbW) return;
    st.laneW = w;
    st.sbW = sb;
    markSize();
    if (st.fitted) setPps(minPps()); else setPps(st.pps);
    setScroll(st.scrollX);
    syncSpacer();
    markAll();
    updateBar();
  });
  ro.observe(el.lanes);
  ro.observe(el.scroll);
  const mo = new MutationObserver(() => { st.hatch = null; st.colors = null; markAll(); });
  mo.observe(document.head, { childList: true, subtree: true, characterData: true });
  const moRoot = new MutationObserver(() => { st.colors = null; });
  moRoot.observe(document.documentElement, { attributes: true });
  const onScroll = () => {
    const v = el.scroll.scrollLeft;
    if (Math.abs(v - st.scrollX) >= 1) { st.scrollX = Math.min(Math.max(0, contentW() - st.laneW), v); markAll(); }
  };

  el.lanes.addEventListener("mousedown", onDown);
  const onXfDown = (e) => { if (e.target.closest("[data-tl-xf-at]")) e.stopPropagation(); };
  const onXfClick = (e) => {
    const x = e.target.closest("[data-tl-xf-at]");
    if (!x) return;
    e.preventDefault();
    e.stopPropagation();
    const r = x.getBoundingClientRect();
    try { opts.onTransition?.(+x.dataset.tlXfAt, r.left + r.width / 2, r.top); } catch (err) { console.error("Glint timeline: transition picker failed", err); }
  };
  el.xfs.addEventListener("mousedown", onXfDown);
  el.xfs.addEventListener("click", onXfClick);
  el.xfs.addEventListener("contextmenu", onXfClick);
  el.lanes.addEventListener("mousemove", queueHover);
  el.lanes.addEventListener("wheel", onWheel, { passive: false });
  el.lanes.addEventListener("dblclick", onDbl);
  el.lanes.addEventListener("contextmenu", onCtx);
  el.scroll.addEventListener("scroll", onScroll);
  el.grip.addEventListener("mousedown", onGripDown);
  el.grip.addEventListener("dblclick", onGripDbl);
  host.addEventListener("click", onClick);
  host.addEventListener("input", onInput);
  host.addEventListener("change", onChangeEv);
  const wakeEvents = ["mousedown", "mousemove", "wheel", "click", "dblclick", "contextmenu", "input", "change", "scroll"];
  for (const type of wakeEvents) host.addEventListener(type, wake, { capture: true, passive: true });
  let dprQuery = null;
  const onDpr = () => { watchDpr(); wake(); };
  function watchDpr() {
    dprQuery?.removeEventListener("change", onDpr);
    dprQuery = matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    dprQuery.addEventListener("change", onDpr);
  }
  watchDpr();
  const idleTimer = setInterval(idleCheck, tlIdleCheckMs);

  buildRows();
  updateHeads();
  updateBar();
  wake();

  const api = {
    refresh() {
      if (st.dead) return;
      markAll();
      syncRows();
      validateSel();
      setPps(st.pps);
      setScroll(st.scrollX);
      markAll();
      barTips();
      updateBar();
    },
    /** One clip's pictures, or `{ at, len, urls }` for each clip of a project. */
    setThumbs(list) {
      if (st.dead) return;
      const have = new Map(st.thumbs.flatMap((g) => g.pics).map((x) => [x.url, x]));
      const groups = !Array.isArray(list) || !list.length ? [] : typeof list[0] === "string" ? [{ at: 0, len: 0, urls: list }] : list;
      const used = new Set();
      const pic = (url) => {
        used.add(url);
        if (have.has(url)) return have.get(url);
        const x = { url, img: new Image(), ok: false };
        have.set(url, x);
        x.img.decoding = "async";
        x.img.onload = () => { x.ok = x.img.naturalWidth > 0; markLane("video"); };
        x.img.onerror = () => console.warn("Glint timeline: could not load a film strip frame", url);
        x.img.src = url;
        return x;
      };
      st.thumbs = groups.map((g) => ({ at: g.at, len: g.len, pics: g.urls.map(pic) }));
      for (const [url, x] of have) if (!used.has(url)) x.img.onload = x.img.onerror = null;
      markLane("video");
    },
    setWaveform(rowId, data) {
      if (st.dead) return;
      const peaks = data?.peaks, ps = +data?.perSecond;
      if (!peaks || typeof peaks.length !== "number" || !(ps > 0)) {
        console.error("Glint timeline: setWaveform needs { peaks: number[], perSecond > 0 }", rowId, data);
        return;
      }
      st.waves.set(rowId, { peaks, ps });
      st.beats = null;
      if (st.beatSnap) markRuler();
      markLane(rowId);
    },
    selection: () => (st.sel ? { ...st.sel } : null),
    selections: () => st.sels.map((s) => ({ ...s })),
    select(sel) { if (!st.dead) setSel(sel); },
    overlaySel(id) {
      if (st.dead) return;
      const next = id && ovById(id) ? id : null;
      if (next && st.sels.length) setSels([], null);
      if (next !== st.ovSel || (st.ovSels.length > 1 && !st.ovSels.includes(next))) { st.ovSel = next; st.ovSels = next ? [next] : []; markAll(); }
    },
    overlaySelected: () => st.ovSel,
    overlaySelections: () => (st.dead ? [] : ovSelIds()),
    overlaySetSel(ids, prim) { if (!st.dead) setOvSel(ids, prim); },
    pieceSpeed() { const L = st.dead ? [] : speedPieces(); return { n: L.length, speed: L.length ? emPieceSpeed(m, L[0]) : 1 }; },
    freezeSel() {
      if (st.dead || !m.parts) return null;
      const segAll = emSegments(m), P = emParts(m);
      for (const s of st.sels) {
        const sg = s.row === "video" ? segAll[s.seg] : null, p = sg ? P[emPartAt(m, (sg.start + sg.end) / 2, P)] : null;
        if (p && p.freeze) return { i: p.i, len: p.len };
      }
      return null;
    },
    setPieceSpeed(v) { return !st.dead && doSpeed(+v); },
    velPieces() { return st.dead ? [] : speedPieces(); },
    setPieceVel(i, vel, flat) { return !st.dead && doVel(i, vel, flat); },
    velLine(on) { return on === undefined ? !!st.velOn : !st.dead && setVelOn(on); },
    nudgeSel(dt) { return !st.dead && !st.drag && nudgeSel(+dt); },
    tool: () => st.tool,
    setTool(name) { if (!st.dead) setTool(name); },
    timeAtClient(clientX, clientY) {
      if (st.dead || !st.laneW) return null;
      const r = el.lanes.getBoundingClientRect();
      if (!(clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom)) return null;
      return Math.min(maxT(), Math.max(0, timeAtX(clientX - r.left)));
    },
    zoom(factor) { if (!st.dead) zoom(factor); },
    fit() { if (!st.dead) fit(); },
    run(cmd, arg) {
      if (st.dead) return false;
      if (st.drag && cmd !== "clearSel") return false;
      switch (cmd) {
        case "split": return doSplit(+opts.getTime() || 0);
        case "freeze": return doFreeze(+opts.getTime() || 0);
        case "freezeLen": return Number.isInteger(arg?.i) ? doFreezeLen(arg.i, +arg.len) : false;
        case "remove": return ovSelIds().length > 1 ? doOvRemoveMany(ovSelIds()) : st.ovSel && ovById(st.ovSel) ? doOvRemove(st.ovSel) : doRemoveOrClose();
        case "lift": return doLift();
        case "ungroup": return doUngroup();
        case "group": return doGroup();
        case "blade": return setTool(st.tool === "blade" ? "select" : "blade");
        case "mute": return doMuteSeg();
        case "louder": return doNudge(0.1);
        case "quieter": return doNudge(-0.1);
        case "level": return arg !== null && arg !== "" && Number.isFinite(+arg) ? doLevel(+arg) : false;
        case "solo": return doSolo();
        case "blank": return doBlank();
        case "selectAll": return selectAll();
        case "clearSel": { const had = st.sels.length > 0; setSels([], null); return had; }
        case "mark": {
          const now = +opts.getTime() || 0, i = emMarkNear(m, now, EM_MARK_GAP);
          return i >= 0 ? doRemoveMark(i) : doAddMark(now);
        }
        case "markAdd": return doAddMark(+opts.getTime() || 0);
        case "markNext": return doGoMark(false);
        case "markPrev": return doGoMark(true);
        case "trimStart": return doTrimAt("start", +opts.getTime() || 0);
        case "trimEnd": return doTrimAt("end", +opts.getTime() || 0);
      }
      console.warn("Glint timeline: run() does not know the command", cmd);
      return false;
    },
    destroy() {
      if (st.dead) return;
      st.dead = true;
      cancelAnimationFrame(st.raf);
      if (st.slip) clearTimeout(st.slip.timer);
      clearTimeout(st.slipTip);
      closeMenu();
      endDrag();
      endGrip();
      unswallow();
      ro.disconnect();
      mo.disconnect();
      moRoot.disconnect();
      el.lanes.removeEventListener("mousedown", onDown);
      el.xfs.removeEventListener("mousedown", onXfDown);
      el.xfs.removeEventListener("click", onXfClick);
      el.xfs.removeEventListener("contextmenu", onXfClick);
      el.lanes.removeEventListener("mousemove", queueHover);
      el.lanes.removeEventListener("wheel", onWheel);
      el.lanes.removeEventListener("dblclick", onDbl);
      el.lanes.removeEventListener("contextmenu", onCtx);
      el.scroll.removeEventListener("scroll", onScroll);
      el.grip.removeEventListener("mousedown", onGripDown);
      el.grip.removeEventListener("dblclick", onGripDbl);
      host.removeEventListener("click", onClick);
      host.removeEventListener("input", onInput);
      host.removeEventListener("change", onChangeEv);
      for (const x of st.thumbs.flatMap((g) => g.pics)) { x.img.onload = x.img.onerror = null; x.img.src = ""; }
      st.thumbs = [];
      st.waves.clear();
      clearInterval(idleTimer);
      for (const type of wakeEvents) host.removeEventListener(type, wake, { capture: true });
      dprQuery.removeEventListener("change", onDpr);
      host.innerHTML = "";
      host.classList.remove("tl", "tl-dragging");
      host.style.removeProperty("--tl-want");
      host.closest(".viewer")?.style.removeProperty("--ws-tl-fit");
    },
  };
  const readsOnly = new Set(["selection", "selections", "overlaySelected", "overlaySelections", "pieceSpeed", "freezeSel", "velPieces", "tool", "timeAtClient", "destroy"]);
  for (const [name, fn] of Object.entries(api)) if (!readsOnly.has(name)) api[name] = (...args) => { wake(); return fn(...args); };
  api.wake = wake;
  return api;
}
