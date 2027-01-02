"use strict";

const EM_MIN_SEG = 0.1;
const EM_MAX_GAIN = 2;
const EM_EPS = 1e-6;
const EM_MARK_GAP = 0.05;
const EM_MARK_BACK = 0.3;
const EM_COLOR_KEYS = ["brightness", "contrast", "saturation", "gamma", "sharpness", "temperature", "glow"];
const EM_COLOR_ZERO = { sharpness: [0, 1], temperature: [-1, 1], glow: [0, 1] };
const emNoColor = () => ({ brightness: 1, contrast: 1, saturation: 1, gamma: 1 });
const emColorDef = (k) => (k in EM_COLOR_ZERO ? 0 : 1);
const emColorOut = (c) => { const o = { ...c }; for (const k of Object.keys(EM_COLOR_ZERO)) if (!(Math.abs(+o[k]) > 0)) delete o[k]; return o; };
const EM_SPEED_MIN = 0.25, EM_SPEED_MAX = 4;
const emPartSp = (p) => (p && !p.gap && !p.freeze && Number.isFinite(p.speed) && p.speed > 0 ? p.speed : 1);
const emFootLen = (p) => (p.freeze ? 0 : p.len * emPartSp(p));

const emHasVel = (p) => !!p && !p.gap && !p.freeze && Array.isArray(p.vel) && p.vel.length >= 2;
const EM_VEL_KEYS = 48;
function emVelClean(vel) {
  if (!Array.isArray(vel)) return null;
  const ks = vel.filter((k) => k && Number.isFinite(+k.t) && Number.isFinite(+k.s))
    .map((k) => ({ t: Math.round(+k.t * 1e4) / 1e4, s: Math.round(Math.min(EM_SPEED_MAX, Math.max(EM_SPEED_MIN, +k.s)) * 100) / 100 })).sort((a, b) => a.t - b.t);
  const out = [];
  for (const k of ks) { if (out.length && k.t - out[out.length - 1].t < 0.02) out[out.length - 1].s = k.s; else out.push(k); }
  if (out.length > EM_VEL_KEYS) out.length = EM_VEL_KEYS;
  return out.length >= 3 || (out.length === 2 && out[0].s !== out[1].s) ? out : null;
}
function emVelAt(vel, u) {
  if (u <= vel[0].t) return vel[0].s;
  for (let i = 1; i < vel.length; i++) if (u <= vel[i].t) { const a = vel[i - 1], b = vel[i]; return a.s + ((b.s - a.s) * (u - a.t)) / (b.t - a.t); }
  return vel[vel.length - 1].s;
}
const emVelCache = new Map();
function emVelSteps(src, foot, vel) {
  const key = `${src}|${foot}|${vel.map((k) => `${k.t}:${k.s}`).join(",")}`;
  const hit = emVelCache.get(key);
  if (hit) return hit;
  const end = src + foot, cuts = [src, ...vel.map((k) => k.t).filter((x) => x > src + 1e-6 && x < end - 1e-6), end];
  const steps = [];
  let at = 0;
  for (let i = 0; i + 1 < cuts.length; i++) {
    const u0 = cuts[i], u1 = cuts[i + 1], s0 = emVelAt(vel, u0), s1 = emVelAt(vel, u1);
    if (!(u1 - u0 > 1e-9)) continue;
    const n = Math.abs(s1 - s0) < 1e-9 ? 1 : Math.max(1, Math.min(32, Math.floor((u1 - u0) / 0.05), Math.ceil(Math.abs(Math.log(s1 / s0)) / 0.06)));
    for (let j = 0; j < n; j++) {
      const x0 = u0 + ((u1 - u0) * j) / n, x1 = u0 + ((u1 - u0) * (j + 1)) / n, e0 = s0 + ((s1 - s0) * j) / n, e1 = s0 + ((s1 - s0) * (j + 1)) / n;
      const len = Math.abs(e1 - e0) < 1e-9 ? (x1 - x0) / e0 : ((x1 - x0) * Math.log(e1 / e0)) / (e1 - e0);
      steps.push({ at, len, src: x0, speed: (x1 - x0) / len });
      at += len;
    }
  }
  if (emVelCache.size > 300) emVelCache.clear();
  emVelCache.set(key, steps);
  return steps;
}
const emPartSteps = (p) => (emHasVel(p) ? emVelSteps(p.src, emFootLen(p), p.vel) : null);
function emVelFit(part) {
  if (!emHasVel(part)) return part;
  const foot = emFootLen(part), steps = emVelSteps(part.src, foot, part.vel), last = steps[steps.length - 1];
  const len = last ? last.at + last.len : part.len;
  return len > 0 && Math.abs(len - part.len) > 1e-9 ? { ...part, len, speed: foot / len } : part;
}
function emPartSrcAt(p, rel) {
  if (p.freeze) return p.src;
  const x = Math.min(p.len, Math.max(0, rel)), steps = emPartSteps(p);
  if (!steps) return p.src + x * emPartSp(p);
  let st = steps[0];
  for (const q of steps) { if (q.at > x) break; st = q; }
  return Math.min(p.src + emFootLen(p), st.src + Math.min(st.len, x - st.at) * st.speed);
}
function emVelSrcExact(src, foot, vel, rel) {
  const end = src + foot;
  if (!(rel > 0)) return src;
  const cuts = [src, ...vel.map((k) => k.t).filter((x) => x > src + 1e-6 && x < end - 1e-6), end];
  let left = rel;
  for (let i = 0; i + 1 < cuts.length; i++) {
    const u0 = cuts[i], u1 = cuts[i + 1], s0 = emVelAt(vel, u0), s1 = emVelAt(vel, u1);
    if (!(u1 - u0 > 1e-9)) continue;
    const flat = Math.abs(s1 - s0) < 1e-9, k = (s1 - s0) / (u1 - u0);
    const T = flat ? (u1 - u0) / s0 : Math.log(s1 / s0) / k;
    if (left < T) return Math.min(u1, flat ? u0 + left * s0 : u0 + (s0 * Math.expm1(k * left)) / k);
    left -= T;
  }
  return end;
}
const emPartSrcExact = (p, rel) => (rel >= p.len - EM_EPS ? p.src + emFootLen(p) : emVelSrcExact(p.src, emFootLen(p), p.vel, rel));
function emPartRelAt(p, src) {
  if (p.freeze) return 0;
  const steps = emPartSteps(p);
  if (!steps) return Math.min(p.len, Math.max(0, src - p.src) / emPartSp(p));
  let st = steps[0];
  for (const q of steps) { if (q.src > src) break; st = q; }
  return Math.min(p.len, Math.max(0, st.at + Math.min(st.len, Math.max(0, src - st.src) / st.speed)));
}
const emPartRate = (p, src) => (emHasVel(p) ? emVelAt(p.vel, Math.min(p.src + emFootLen(p), Math.max(p.src, src))) : emPartSp(p));
function emPartCut(a, r0, r1) {
  const b = { ...a };
  if (r0 > EM_EPS) delete b.fin;
  if (r1 < a.len - EM_EPS) delete b.fout;
  if (a.af) {
    const af = emAfClean(Object.fromEntries(Object.entries(a.af).map(([k, f]) => [k, { i: r0 > EM_EPS ? 0 : f?.i, o: r1 < a.len - EM_EPS ? 0 : f?.o }])));
    if (af) b.af = af; else delete b.af;
  }
  if (a.freeze) return { ...b, src: a.src, len: r1 - r0 };
  if (!emHasVel(a)) return { ...b, src: a.src + r0 * emPartSp(a), len: r1 - r0 };
  const s0 = emPartSrcExact(a, r0), s1 = emPartSrcExact(a, r1), len = r1 - r0;
  return emVelFit({ ...b, src: s0, len, speed: Math.min(EM_SPEED_MAX, Math.max(EM_SPEED_MIN, (s1 - s0) / len)) });
}

function emFadePair(fin, fout, len) {
  let a = Number.isFinite(+fin) && +fin >= 0.01 ? +fin : 0, b = Number.isFinite(+fout) && +fout >= 0.01 ? +fout : 0;
  const L = Math.max(0, +len || 0), k = a + b > L && a + b > 0 ? L / (a + b) : 1;
  return { fi: a * k, fo: b * k };
}
function emFadeLevel(fi, fo, rel, len) {
  let x = 1;
  if (fi > 0) x = Math.min(x, rel / fi);
  if (fo > 0) x = Math.min(x, (len - rel) / fo);
  return Math.min(1, Math.max(0, x));
}
function emPieceFadeAt(m, tl) {
  if (!m.parts) return 1;
  const p = emParts(m).find((q) => tl >= q.at - EM_EPS && tl < q.end - EM_EPS);
  if (!p || p.gap || !(p.fin > 0 || p.fout > 0)) return 1;
  const f = emFadePair(p.fin, p.fout, p.len);
  return emFadeLevel(f.fi, f.fo, tl - p.at, p.len);
}
function emSetPieceFade(m, i, side, sec) {
  emPiecify(m);
  const p = emPieceList(m)[i];
  if (!p || p.gap || (side !== "in" && side !== "out")) return false;
  emEnsureParts(m);
  const part = m.parts[i], key = side === "in" ? "fin" : "fout", other = side === "in" ? "fout" : "fin";
  const want = Math.round(Math.min(part.len, Math.max(0, +sec || 0)) * 1000) / 1000, had = part[key] || 0;
  if (Math.abs(want - had) < 5e-4) return false;
  if (want >= 0.01) part[key] = want; else delete part[key];
  if ((part[other] || 0) > part.len - want) { const o = Math.round(Math.max(0, part.len - want) * 1000) / 1000; if (o >= 0.01) part[other] = o; else delete part[other]; }
  return true;
}
function emSetItemFade(m, id, side, sec) {
  const o = (m.overlays || []).find((x) => x && x.id === id);
  if (!o || o.kind === "blur" || (side !== "in" && side !== "out")) return false;
  const len = Math.max(0, o.to - o.from), key = side === "in" ? "fin" : "fout", other = side === "in" ? "fout" : "fin";
  const want = Math.round(Math.min(len, 10, Math.max(0, +sec || 0)) * 1000) / 1000, had = o[key] || 0;
  if (Math.abs(want - had) < 5e-4) return false;
  if (want >= 0.01) o[key] = want; else delete o[key];
  if ((o[other] || 0) > len - want) { const x = Math.round(Math.max(0, len - want) * 1000) / 1000; if (x >= 0.01) o[other] = x; else delete o[other]; }
  return true;
}
function emSetRowFade(m, id, side, sec) {
  const row = m.audio.find((x) => x.id === id);
  if (!row || row.kind !== "file" || (side !== "in" && side !== "out")) return false;
  const key = side === "in" ? "fin" : "fout", other = side === "in" ? "fout" : "fin", len = Math.max(0, +row.length || 0);
  const want = Math.round(Math.min(len, Math.max(0, +sec || 0)) * 1000) / 1000, had = row[key] || 0;
  if (Math.abs(want - had) < 5e-4) return false;
  if (want >= 0.01) row[key] = want; else delete row[key];
  if ((row[other] || 0) > len - want) { const o = Math.round(Math.max(0, len - want) * 1000) / 1000; if (o >= 0.01) row[other] = o; else delete row[other]; }
  return true;
}
function emRowFadeAt(row, tl) {
  if (!row || row.kind !== "file" || !(row.fin > 0 || row.fout > 0)) return 1;
  const f = emFadePair(row.fin, row.fout, row.length);
  return emFadeLevel(f.fi, f.fo, tl - row.offset, row.length);
}

const emAfNum = (x) => (Number.isFinite(+x) && +x >= 0.01 ? +x : 0);
function emAfClean(af) {
  if (!af || typeof af !== "object") return null;
  const out = {};
  for (const [title, f] of Object.entries(af)) {
    const i = emAfNum(f?.i), o = emAfNum(f?.o);
    if (i || o) out[title] = { ...(i ? { i } : {}), ...(o ? { o } : {}) };
  }
  return Object.keys(out).length ? out : null;
}
const emTrackFade = (part, title, len) => emFadePair(part?.af?.[title]?.i, part?.af?.[title]?.o, len);
function emSetTrackFade(m, id, i, side, sec) {
  const row = m.audio.find((x) => x.id === id);
  if (!row || row.kind !== "track" || (side !== "in" && side !== "out")) return false;
  emPiecify(m);
  const p = emPieceList(m)[i];
  if (!p || p.gap) return false;
  emEnsureParts(m);
  const part = m.parts[i], key = side === "in" ? "i" : "o", other = side === "in" ? "o" : "i";
  const cur = { ...(part.af?.[row.title] || {}) };
  const want = Math.round(Math.min(part.len, Math.max(0, +sec || 0)) * 1000) / 1000, had = emAfNum(cur[key]);
  if (Math.abs(want - had) < 5e-4) return false;
  if (want >= 0.01) cur[key] = want; else delete cur[key];
  if (emAfNum(cur[other]) > part.len - want) { const o = Math.round(Math.max(0, part.len - want) * 1000) / 1000; if (o >= 0.01) cur[other] = o; else delete cur[other]; }
  const af = emAfClean({ ...(part.af || {}), [row.title]: cur });
  if (af) part.af = af; else delete part.af;
  return true;
}
function emTrackFadeAt(m, row, tl) {
  if (!m.parts || !row || row.kind !== "track") return 1;
  const p = emParts(m).find((q) => tl >= q.at - EM_EPS && tl < q.end - EM_EPS), part = p && !p.gap ? m.parts[p.i] : null;
  if (!part || !part.af || !part.af[row.title]) return 1;
  const f = emTrackFade(part, row.title, p.len);
  return emFadeLevel(f.fi, f.fo, tl - p.at, p.len);
}

function emNew(duration, tracks) {
  const list = tracks || [];
  const titled = list.length > 1 && list.some((x) => x.title === "Mix");
  const shown = titled ? list.filter((x) => x.title !== "Mix") : list.length === 3 ? list.filter((x) => x.index !== 0) : list;
  return {
    duration: Math.max(0, +duration || 0),
    cuts: [],
    removed: [false],
    audio: shown.map((t) => ({ id: `t${t.index}`, kind: "track", index: t.index, title: t.title || `Track ${t.index + 1}`, path: t.path || "", volume: 1, muted: false, gains: [1] })),
    tracks0: shown.map((x) => ({ index: x.index, title: x.title || `Track ${x.index + 1}` })),
    colors: [emNoColor()],
    blank: [false],
    speed: 1,
    marks: [],
    parts: null,
    overlays: [],
    fadeIn: 0,
    fadeOut: 0,
    canvas: null,
    rotation: null,
    undo: [],
    redo: [],
  };
}

function emSegments(m) {
  return emMemo(m, "segments", () => {
    const edges = [0, ...m.cuts, m.duration];
    return m.removed.map((removed, i) => ({ i, start: edges[i], end: edges[i + 1], removed }));
  });
}

let EM_HOLD = 0, EM_MEMO = null;
function emHold(fn) {
  EM_HOLD++;
  EM_MEMO ||= new WeakMap();
  try { return fn(); } finally { if (--EM_HOLD === 0) EM_MEMO = null; }
}
const EM_CHECK_HOLDS = typeof window !== "undefined" && Array.isArray(window.__mockCalls);
const emPiecesSig = (m) => JSON.stringify([m.duration, m.cuts, m.removed, m.parts]);
function emHoldStill(m, fn) {
  if (!EM_CHECK_HOLDS || !m) return emHold(fn);
  const before = emPiecesSig(m);
  const out = emHold(fn);
  if (emPiecesSig(m) !== before) throw new Error("emHoldStill: the pieces (duration, cuts, removed, parts) changed inside the hold, so what it remembered of them went stale");
  return out;
}
function emMemo(m, key, make) {
  if (!EM_HOLD || !m || typeof m !== "object") return make();
  let c = EM_MEMO.get(m);
  if (!c) EM_MEMO.set(m, (c = {}));
  return key in c ? c[key] : (c[key] = make());
}

function emSegmentAt(m, t) {
  let i = 0;
  while (i < m.cuts.length && t >= m.cuts[i] - EM_EPS) i++;
  return i;
}

const emHasLayers = (m) => !!((m.overlays && m.overlays.length) || m.fadeIn > 0 || m.fadeOut > 0);
const emState = (m) => JSON.stringify({ cuts: m.cuts, removed: m.removed, audio: m.audio, speed: m.speed, colors: m.colors, blank: m.blank, ...(m.parts ? { parts: m.parts } : {}), ...(emHasLayers(m) ? { ov: m.overlays || [], fi: m.fadeIn || 0, fo: m.fadeOut || 0 } : {}), ...(m.canvas ? { cv: m.canvas } : {}), ...(m.rotation ? { rot: m.rotation } : {}), ...(m.lanes && m.lanes.length ? { lanes: m.lanes } : {}),
  ...(m.rowsMode ? { rm: m.rowsMode, t0: m.tracks0 || [] } : {}), ...(Array.isArray(m.trackTitles) ? { tt: m.trackTitles } : {}),
  ...(m.marks && m.marks.length ? { mk: m.marks, ...(emMarksNamed(m) ? { mn: m.markNames } : {}) } : {}) });
function emRestore(m, json) {
  const s = JSON.parse(json);
  m.overlays = Array.isArray(s.ov) ? s.ov : [];
  m.fadeIn = +s.fi || 0;
  m.fadeOut = +s.fo || 0;
  m.canvas = emCanvasOk(s.cv) ? s.cv : null;
  m.rotation = emRotOk(s.rot) ? { deg: s.rot.deg, fill: !!s.rot.fill } : null;
  if (Array.isArray(s.parts) || m.parts) {
    m.parts = Array.isArray(s.parts) ? s.parts : null;
    m.duration = m.parts ? m.parts.reduce((n, p) => n + p.len, 0) : Number.isFinite(m.source) ? m.source : m.duration;
  }
  m.marks = Array.isArray(s.mk) ? s.mk.slice() : [];
  if (Array.isArray(s.mn) && s.mn.length === m.marks.length) m.markNames = s.mn.slice(); else delete m.markNames;
  m.cuts = s.cuts;
  m.removed = s.removed;
  m.audio = s.audio;
  m.speed = s.speed;
  m.colors = s.colors;
  m.blank = s.blank;
  m.lanes = Array.isArray(s.lanes) ? s.lanes : [];
  if (s.rm === "roles" || s.rm === "titles") m.rowsMode = s.rm; else delete m.rowsMode;
  if (Array.isArray(s.tt)) m.trackTitles = s.tt.slice();
  if (Array.isArray(s.t0)) m.tracks0 = s.t0; else if (Array.isArray(m.tracks0Base)) m.tracks0 = m.tracks0Base;
  emPiecify(m, true);
  emRowsThrough(m);
  emNormLanes(m);
}

function emSnapshot(m) {
  const now = emState(m);
  if (m.undo[m.undo.length - 1] !== now) m.undo.push(now);
  if (m.undo.length > 100) m.undo.shift();
  m.redo.length = 0;
}
function emUndo(m) {
  if (!m.undo.length) return false;
  m.redo.push(emState(m));
  emRestore(m, m.undo.pop());
  return true;
}
function emRedo(m) {
  if (!m.redo.length) return false;
  m.undo.push(emState(m));
  emRestore(m, m.redo.pop());
  return true;
}

function emSplit(m, t) {
  if (!emSplitAt(m, t)) return -1;
  return m.cuts.findIndex((c) => Math.abs(c - t) < 1e-6);
}
function emSplitIn(m, i, t) {
  m.cuts.splice(i, 0, t);
  m.removed.splice(i, 0, m.removed[i]);
  m.colors.splice(i, 0, { ...m.colors[i] });
  m.blank.splice(i, 0, m.blank[i]);
  for (const row of m.audio) row.gains.splice(i, 0, row.gains[i]);
  return i;
}

function emJoin(m, c) {
  if (c < 0 || c >= m.cuts.length || emCutLocked(m, c)) return false;
  m.cuts.splice(c, 1);
  m.removed.splice(c + 1, 1);
  m.colors.splice(c + 1, 1);
  m.blank.splice(c + 1, 1);
  for (const row of m.audio) row.gains.splice(c + 1, 1);
  return true;
}

function emMoveCut(m, c, t) {
  if (emCutLocked(m, c)) return m.cuts[c];
  const lo = (c > 0 ? m.cuts[c - 1] : 0) + EM_MIN_SEG;
  const hi = (c < m.cuts.length - 1 ? m.cuts[c + 1] : m.duration) - EM_MIN_SEG;
  if (hi < lo) return m.cuts[c];
  m.cuts[c] = Math.min(hi, Math.max(lo, t));
  return m.cuts[c];
}

function emSetRemoved(m, i, removed) {
  if (i < 0 || i >= m.removed.length || !removed) return false;
  return emRemovePiece(m, i, false);
}

function emTrimBounds(m) {
  const edges = [0, ...m.cuts, m.duration];
  const f = m.removed.indexOf(false), l = m.removed.lastIndexOf(false);
  if (f < 0) return { start: 0, end: m.duration };
  return { start: edges[f], end: edges[l + 1] };
}

function emSetTrimStart(m, sec, strict) {
  sec = +sec;
  if (!Number.isFinite(sec)) return null;
  emPiecify(m);
  sec = Math.max(0, Math.min(m.duration, sec));
  if (sec <= EM_EPS) return 0;
  const L = emPieceList(m);
  if (!L.some((p) => !p.gap && p.at + p.len > sec + EM_MIN_SEG - EM_EPS)) return strict ? null : 0;
  emKeepSource(m);
  emSplitAt(m, sec);
  if (!m.parts) return 0;
  const groups = emGroups(m);
  let acc = 0;
  const order = groups.filter((g) => { const keep = acc + g.part.len / 2 >= sec; acc += g.part.len; return keep; });
  emLayGroups(m, groups, emNormGroups(m, order));
  return 0;
}

function emSetTrimEnd(m, sec, strict) {
  sec = +sec;
  if (!Number.isFinite(sec)) return null;
  emPiecify(m);
  sec = Math.max(0, Math.min(m.duration, sec));
  if (sec >= m.duration - EM_EPS) return m.duration;
  const L = emPieceList(m);
  if (!L.some((p) => !p.gap && p.at < sec - EM_MIN_SEG + EM_EPS)) return strict ? null : m.duration;
  emKeepSource(m);
  emSplitAt(m, sec);
  if (!m.parts) return m.duration;
  const groups = emGroups(m);
  let acc = 0;
  const order = groups.filter((g) => { const keep = acc + g.part.len / 2 < sec; acc += g.part.len; return keep; });
  emLayGroups(m, groups, emNormGroups(m, order));
  return m.duration;
}

function emSetParts(m, starts, titles) {
  if (m.parts) return false;
  const D = m.duration, names = Array.isArray(titles) ? titles : [];
  const list = [];
  (Array.isArray(starts) ? starts : []).forEach((x, k) => {
    x = k === 0 ? 0 : +x;
    if (!Number.isFinite(x)) return;
    const prev = list[list.length - 1];
    if (prev ? x >= prev.x + EM_MIN_SEG && x <= D - EM_MIN_SEG : x === 0) list.push({ x, k });
  });
  if (list.length < 2) return false;
  m.bounds = list.map((p) => p.x);
  if (!Number.isFinite(m.source)) m.source = D;
  m.parts = list.map((p, j) => ({
    src: p.x,
    len: (j + 1 < list.length ? list[j + 1].x : D) - p.x,
    title: typeof names[p.k] === "string" && names[p.k] ? names[p.k] : `Clip ${p.k + 1}`,
  }));
  for (const at of emLockedTimes(m)) {
    const i = emSegmentAt(m, at), edges = [0, ...m.cuts, D];
    if (Math.abs(edges[i] - at) < 1e-6) m.cuts[i - 1] = at;
    else emSplitIn(m, i, at);
  }
  return true;
}

function emParts(m) {
  if (!m.parts) return [];
  return emMemo(m, "parts", () => {
    let at = 0;
    return m.parts.map((p, i) => { const o = { i, at, end: at + p.len, src: p.src, len: p.len, title: p.title, ...(p.gap ? { gap: true } : {}), ...(p.freeze ? { freeze: true } : {}), ...(emPartSp(p) !== 1 ? { speed: emPartSp(p) } : {}), ...(emHasVel(p) ? { vel: p.vel } : {}), ...(!p.gap && p.fin > 0 ? { fin: p.fin } : {}), ...(!p.gap && p.fout > 0 ? { fout: p.fout } : {}) }; at += p.len; return o; });
  });
}

function emLockedTimes(m) {
  return emParts(m).slice(1).map((p) => p.at);
}

function emCutLocked(m, c) {
  const x = m.cuts[c];
  return x !== undefined && emLockedTimes(m).some((L) => Math.abs(L - x) < 1e-6);
}

function emPartAt(m, sec, P = emParts(m)) {
  if (!P.length || !(sec >= -EM_EPS && sec <= m.duration + EM_EPS)) return -1;
  let i = 0;
  while (i < P.length - 1 && sec >= P[i].end - EM_EPS) i++;
  return i;
}

function emToSrc(m, sec) {
  if (!m.parts) return sec;
  const x = Math.min(m.duration, Math.max(0, +sec || 0));
  const P = emParts(m);
  const p = P[emPartAt(m, x)];
  if (p.gap) {
    const next = P.find((q) => !q.gap && q.at >= p.end - EM_EPS), prev = [...P].reverse().find((q) => !q.gap && q.end <= p.at + EM_EPS);
    return next ? next.src : prev ? prev.src + emFootLen(prev) : 0;
  }
  return emPartSrcAt(p, x - p.at);
}

function emFromSrc(m, src) {
  if (!m.parts) return src;
  const P = emParts(m).filter((p) => !p.gap && !p.freeze);
  if (!P.length) return 0;
  const x = Math.max(0, +src || 0);
  let best = null;
  for (const p of P) if (p.src <= x + EM_EPS && (!best || p.src > best.src)) best = p;
  best ||= P[0];
  return best.at + emPartRelAt(best, x);
}

function emSrcSpans(m, a, b) {
  if (!(b > a)) return [];
  if (!m.parts) return [{ tl: a, src: a, len: b - a }];
  const out = [];
  for (const p of emParts(m)) {
    const lo = Math.max(a, p.at), hi = Math.min(b, p.end);
    if (hi - lo <= EM_EPS) continue;
    const last = out[out.length - 1];
    if (p.freeze) {
      out.push({ tl: lo, src: null, len: hi - lo, gap: true, still: p.src });
      continue;
    }
    if (p.gap) {
      if (last && last.gap && last.still === undefined) last.len += hi - lo;
      else out.push({ tl: lo, src: null, len: hi - lo, gap: true });
      continue;
    }
    const steps = emPartSteps(p);
    if (steps) {
      for (const q of steps) {
        const a0 = Math.max(lo, p.at + q.at), a1 = Math.min(hi, p.at + q.at + q.len);
        if (a1 - a0 <= 1e-7) continue;
        const prev = out[out.length - 1], src = q.src + (a0 - p.at - q.at) * q.speed;
        if (prev && !prev.gap && prev.vel && Math.abs((prev.speed || 1) - q.speed) < 1e-9 && Math.abs(prev.src + prev.len * q.speed - src) < EM_EPS) prev.len += a1 - a0;
        else out.push({ tl: a0, src, len: a1 - a0, ...(Math.abs(q.speed - 1) > 1e-9 ? { speed: q.speed } : {}), vel: true });
      }
      continue;
    }
    const sp = emPartSp(p);
    const s = { tl: lo, src: p.src + (lo - p.at) * sp, len: hi - lo, ...(sp !== 1 ? { speed: sp } : {}) };
    const border = m.virtual && Array.isArray(m.bounds) && m.bounds.some((x) => x > EM_EPS && Math.abs(x - s.src) < EM_EPS);
    if (last && !last.gap && !last.vel && !border && (last.speed || 1) === sp && Math.abs(last.src + last.len * sp - s.src) < EM_EPS) last.len += s.len;
    else out.push(s);
  }
  return out;
}

function emMovePart(m, from, to) {
  const P = emParts(m), n = P.length;
  if (!n || !Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0 || from >= n || to >= n || from === to) return false;
  const groups = emGroups(m);
  const order = groups.slice();
  order.splice(to, 0, order.splice(from, 1)[0]);
  emLayGroups(m, groups, emNormGroups(m, order));
  return true;
}

function emGroups(m) {
  const P = emParts(m), segs = emSegments(m);
  const groups = P.map((p) => ({ p, part: m.parts[p.i], cuts: [], segs: [] }));
  for (const s of segs) {
    const g = groups[emPartAt(m, (s.start + s.end) / 2, P)];
    if (g.segs.length) g.cuts.push(s.start - g.p.at);
    g.segs.push({ removed: m.removed[s.i], color: m.colors[s.i], blank: m.blank[s.i], gains: m.audio.map((r) => r.gains[s.i]) });
  }
  return groups;
}
const emGapGroup = (m, len) => ({ p: null, part: { src: -1, len, title: "", gap: true }, cuts: [], segs: [{ removed: false, color: emNoColor(), blank: false, gains: m.audio.map(() => 1) }] });
function emNormGroups(m, order) {
  const out = [];
  for (const g of order) {
    if (!g.part.gap) { out.push(g); continue; }
    const last = out[out.length - 1];
    if (last && last.part.gap) out[out.length - 1] = emGapGroup(m, last.part.len + g.part.len);
    else out.push(g.segs.length === 1 && g.cuts.length === 0 && !g.segs[0].removed ? g : emGapGroup(m, g.part.len));
  }
  while (out.length && out[out.length - 1].part.gap) out.pop();
  return out.filter((g) => !g.part.gap || g.part.len >= 0.01);
}
function emLayGroups(m, groups, order) {
  const P = groups.map((g) => g.p);
  const newAt = new Map();
  { let a = 0; for (const g of order) { if (g.p) newAt.set(g.p.i, a); a += g.part.len; } }
  for (const o of m.overlays || []) {
    const p = P.find((q) => !q.gap && o.from >= q.at - EM_EPS && o.to <= q.end + EM_EPS);
    if (!p || !newAt.has(p.i)) continue;
    const d = newAt.get(p.i) - p.at;
    o.from += d;
    o.to += d;
    if (Array.isArray(o.keys)) for (const k of o.keys) k.t += d;
  }
  for (const pc of m.canvas?.pieces || []) {
    if (!Array.isArray(pc.keys) || !pc.keys.length) continue;
    for (const k of pc.keys) { const p = P[emPartAt(m, k.t)]; if (p && newAt.has(p.i)) k.t += newAt.get(p.i) - p.at; }
    pc.keys.sort((a, b) => a.t - b.t);
  }
  const cuts = [], removed = [], colors = [], blank = [], gains = m.audio.map(() => []);
  let at = 0;
  const total = order.reduce((n, g) => n + g.part.len, 0);
  order.forEach((g, k) => {
    if (k > 0) cuts.push(at);
    for (const c of g.cuts) cuts.push(at + c);
    for (const s of g.segs) {
      removed.push(s.removed);
      colors.push(s.color);
      blank.push(s.blank);
      s.gains.forEach((x, r) => gains[r].push(x));
    }
    at += g.part.len;
  });
  const whole = order.length === 1 && !order[0].part.gap && !order[0].part.freeze && !order[0].part.noSound && !order[0].part.group && emPartSp(order[0].part) === 1 && !emHasVel(order[0].part) && !(order[0].part.fin > 0) && !(order[0].part.fout > 0) && !emAfClean(order[0].part.af) && !emZoomOk(order[0].part.zm) && !emOverOk(order[0].part.over) && Math.abs(order[0].part.src) < EM_EPS && Math.abs(order[0].part.len - (Number.isFinite(m.source) ? m.source : order[0].part.len)) < 1e-6;
  m.parts = whole ? null : order.map((g) => g.part);
  m.duration = total;
  Object.assign(m, { cuts, removed, colors, blank });
  m.audio.forEach((r, k) => { r.gains = gains[k]; });
  emTidyGroups(m);
}

function emSourceAt(sources, s) {
  const L = Array.isArray(sources) ? sources : [];
  let k = 0;
  while (k < L.length - 1 && s >= L[k + 1].start - EM_EPS) k++;
  return k;
}
function emProjToFile(sources, s) {
  const k = emSourceAt(sources, s), src = sources[k] || { start: 0, duration: 0 };
  return { k, local: Math.max(0, Math.min(src.duration, s - src.start)) };
}
function emShownTracks(list) {
  const L = Array.isArray(list) ? list : [];
  const titled = L.length > 1 && L.some((x) => x.title === "Mix");
  return titled ? L.filter((x) => x.title !== "Mix") : L.length === 3 ? L.filter((x) => x.index !== 0) : L;
}
function emTrackTitles(lists) {
  const out = [];
  for (const L of lists || []) for (const x of L || []) { const title = x.title || `Track ${x.index + 1}`; if (!out.includes(title)) out.push(title); }
  return out;
}
function emJoinPeaks(parts, total, ps) {
  const n = Math.max(0, Math.ceil(total * ps)), out = new Array(n).fill(0);
  for (const p of parts || []) {
    if (!p || !Array.isArray(p.peaks) || !(p.ps > 0)) continue;
    const a = Math.max(0, Math.floor(p.start * ps)), b = Math.min(n, Math.ceil((p.start + p.duration) * ps));
    for (let i = a; i < b; i++) {
      const sec = i / ps - p.start, j0 = Math.floor(sec * p.ps + 1e-9), j1 = Math.max(j0 + 1, Math.floor((sec + 1 / ps) * p.ps + 1e-9));
      let mx = 0;
      for (let j = Math.max(0, j0); j < Math.min(p.peaks.length, j1); j++) if (p.peaks[j] > mx) mx = p.peaks[j];
      out[i] = mx;
    }
  }
  return out;
}

const emHasGaps = (m) => !!m.parts && m.parts.some((p) => p.gap);
const emNoFootage = (m) => !!m && !!m.parts && m.parts.length > 0 && m.parts.every((p) => p.gap);
const EM_EMPTY_ITEM = 5;
const emNewItemLen = (m) => (emNoFootage(m) ? Math.max(EM_EMPTY_ITEM, emEnd(m)) : m.duration);
function emGapAt(m, sec) {
  if (!m.parts) return -1;
  for (const p of emParts(m)) if (p.gap && sec >= p.at - EM_EPS && sec < p.end - EM_EPS) return p.i;
  return -1;
}
function emSegIsGap(m, i) {
  if (!m.parts) return false;
  const s = emSegments(m)[i];
  return !!s && emGapAt(m, (s.start + s.end) / 2) >= 0;
}
function emKeepSource(m) {
  if (Number.isFinite(m.source)) return m.source;
  m.source = m.parts ? Math.max(0, ...m.parts.filter((p) => !p.gap).map((p) => p.src + emFootLen(p))) : m.duration;
  return m.source;
}
function emEnsureParts(m, title) {
  emKeepSource(m);
  const name = typeof title === "string" && title ? title : typeof m.clipTitle === "string" && m.clipTitle ? m.clipTitle : "Clip 1";
  if (!m.parts) m.parts = [{ src: 0, len: m.duration, title: name }];
}

function emClipBounds(m) {
  const end = Number.isFinite(m.source) ? m.source : m.parts ? Math.max(0, ...m.parts.filter((p) => !p.gap).map((p) => p.src + emFootLen(p))) : m.duration;
  const list = Array.isArray(m.bounds) && m.bounds.length >= 2 ? m.bounds.filter((x) => Number.isFinite(x) && x > EM_EPS && x < end - EM_EPS) : [];
  return [0, ...list, end];
}
function emLimits(m, src, len) {
  const B = emClipBounds(m), mid = src + Math.max(0, len) / 2;
  let k = 0;
  while (k < B.length - 2 && mid >= B[k + 1]) k++;
  return { lo: B[k], hi: B[k + 1] };
}
function emNeedsPieces(m) {
  if (m.removed.some(Boolean)) return true;
  return m.parts ? m.cuts.length !== m.parts.length - 1 : m.cuts.length > 0;
}
function emPieceList(m) {
  if (!m.parts) return [{ i: 0, at: 0, len: m.duration, src: 0, lo: 0, hi: emClipBounds(m)[1] ?? m.duration, gap: false, title: m.clipTitle || "", speed: 1, flen: m.duration }];
  return emParts(m).map((p) => (p.gap ? { i: p.i, at: p.at, len: p.len, src: -1, lo: 0, hi: 0, gap: true, title: "", speed: 1, flen: p.len }
    : { i: p.i, at: p.at, len: p.len, src: p.src, ...emLimits(m, p.src, emFootLen(p)), gap: false, ...(p.freeze ? { freeze: true } : {}), title: p.title, speed: emPartSp(p), flen: emFootLen(p), ...(p.vel ? { vel: p.vel } : {}), ...(p.fin > 0 ? { fin: p.fin } : {}), ...(p.fout > 0 ? { fout: p.fout } : {}) }));
}
function emPieceAt(m, time) {
  if (!(time >= -EM_EPS && time < m.duration - EM_EPS)) return -1;
  return m.parts ? emPartAt(m, time) : 0;
}
function emSplitAt(m, time) {
  emPiecify(m);
  const L = emPieceList(m), p = L[emPieceAt(m, time)];
  if (!p || p.gap || time - p.at < EM_MIN_SEG - EM_EPS || p.at + p.len - time < EM_MIN_SEG - EM_EPS) return false;
  emEnsureParts(m);
  return emSplitPartAt(m, time);
}
function emRemovePiece(m, i, leaveGap) {
  emPiecify(m);
  const L = emPieceList(m), p = L[i];
  if (!p) return false;
  if (p.gap) return leaveGap ? false : emCloseGap(m, i);
  if (!L.some((q) => !q.gap && !q.freeze && q.i !== i)) return false;
  emEnsureParts(m);
  const groups = emGroups(m), order = groups.slice();
  if (leaveGap) order[i] = emGapGroup(m, p.len); else order.splice(i, 1);
  emLayGroups(m, groups, emNormGroups(m, order));
  return true;
}
function emTrimPeek(r, side, speed, frame) {
  if (r.freeze) return { at: side === "end" ? r.at + Math.max(0, r.len - Math.max(0, frame || 0)) : r.at, src: r.src };
  const sp = speed > 0 ? speed : 1;
  const off = side === "end" ? Math.max(0, r.len - Math.max(0, frame || 0)) : 0;
  return { at: r.at + off, src: r.src + off * sp };
}
function emTrimPiece(m, i, side, time) {
  emPiecify(m);
  const L = emPieceList(m), p = L[i];
  if (!p || p.gap || !Number.isFinite(time) || (side !== "start" && side !== "end")) return null;
  emEnsureParts(m);
  const groups = emGroups(m), order = groups.slice(), g = groups[i];
  let part, delta;
  const sp = p.speed || 1;
  if (p.freeze) {
    const len = Math.min(EM_FREEZE_MAX, Math.max(EM_MIN_SEG, side === "end" ? time - p.at : p.at + p.len - time));
    part = { ...g.part, len };
    delta = len - p.len;
  } else if (side === "end") {
    const len = Math.min((p.hi - p.src) / sp, Math.max(EM_MIN_SEG, time - p.at));
    part = p.vel && len < p.len ? emVelFit({ ...g.part, len, speed: (emPartSrcExact(p, len) - p.src) / len }) : emVelFit({ ...g.part, len });
    delta = part.len - p.len;
  } else {
    const src = Math.max(p.lo, Math.min(p.src + (p.len - EM_MIN_SEG) * sp, p.src + (time - p.at) * sp));
    const rel = Math.min(time - p.at, p.len - EM_MIN_SEG), cut = p.vel && rel > 0 ? emPartSrcExact(p, rel) : null;
    part = cut !== null ? emVelFit({ ...g.part, src: cut, len: p.len - rel, speed: (p.src + p.flen - cut) / (p.len - rel) }) : emVelFit({ ...g.part, src, len: p.len + (p.src - src) / sp });
    delta = part.len - p.len;
  }
  if (Math.abs(delta) < 1e-9) return { at: p.at, len: p.len, src: p.src };
  order[i] = { ...g, part };
  const k = side === "end" ? i + 1 : i - 1, nb = order[k], gapLen = nb && nb.part.gap ? nb.part.len : 0;
  if (delta > 0) {
    if (gapLen > 0) { const left = gapLen - Math.min(delta, gapLen); if (left < 0.01) order.splice(k, 1); else order[k] = emGapGroup(m, left); }
  } else if (gapLen > 0) order[k] = emGapGroup(m, gapLen - delta);
  else order.splice(side === "end" ? i + 1 : i, 0, emGapGroup(m, -delta));
  emLayGroups(m, groups, emNormGroups(m, order));
  const j = m.parts ? m.parts.indexOf(part) : 0, q = emPieceList(m)[j < 0 ? 0 : j];
  return q ? { at: q.at, len: q.len, src: q.src, ...(q.freeze ? { freeze: true } : {}) } : null;
}
function emSetPieceSpeed(m, i, speed, opt) {
  if (!Number.isFinite(+speed)) return false;
  let want = Math.min(EM_SPEED_MAX, Math.max(EM_SPEED_MIN, +speed));
  if (!(opt && opt.vel)) want = Math.round(want * 100) / 100;
  emPiecify(m);
  const L = emPieceList(m), p = L[i];
  if (!p || p.gap || p.freeze) return false;
  if (p.flen / want < EM_MIN_SEG - EM_EPS) want = Math.max(EM_SPEED_MIN, Math.floor((p.flen / EM_MIN_SEG) * 100) / 100);
  if ((Math.abs(p.speed - want) < 1e-9 && !(opt && "vel" in opt)) || p.flen / want < EM_MIN_SEG - EM_EPS) return false;
  emEnsureParts(m);
  const before = emParts(m).map((q) => ({ part: m.parts[q.i], at: q.at }));
  const groups = emGroups(m), order = groups.slice(), g = groups[i];
  let part = { ...g.part, len: emFootLen(g.part) / want };
  if (want === 1) delete part.speed; else part.speed = want;
  if (opt && "vel" in opt) { if (opt.vel) part.vel = opt.vel; else delete part.vel; }
  else if (emHasVel(g.part)) { const k = want / emPartSp(g.part), vel = emVelClean(g.part.vel.map((x) => ({ t: x.t, s: x.s * k }))); if (vel) part.vel = vel; else delete part.vel; }
  if (emHasVel(part)) part = emVelFit({ ...part, speed: want });
  order[i] = { ...g, part };
  emLayGroups(m, groups, emNormGroups(m, order));
  const after = new Map(emParts(m).map((q) => [m.parts[q.i], q.at]));
  const moved = new Map();
  for (const b of before) {
    const now = after.get(b.part === g.part ? part : b.part);
    if (b.part.group && now !== undefined && !moved.has(b.part.group)) moved.set(b.part.group, now - b.at);
  }
  for (const r of m.audio) if (r.kind === "file" && r.group && Math.abs(moved.get(r.group) || 0) > EM_EPS) r.offset = Math.max(0, r.offset + moved.get(r.group));
  return true;
}
function emSetPieceVel(m, i, vel, flat) {
  emPiecify(m);
  const p = emPieceList(m)[i];
  if (!p || p.gap || p.freeze) return false;
  const clean = emVelClean(vel);
  if (!clean) {
    if (!p.vel && !Number.isFinite(+flat)) return false;
    const one = Number.isFinite(+flat) ? +flat : Array.isArray(vel) && vel.length && Number.isFinite(+vel[0]?.s) ? +vel[0].s : p.speed;
    return emSetPieceSpeed(m, i, one, { vel: null });
  }
  if (p.vel && JSON.stringify(p.vel) === JSON.stringify(clean)) return false;
  const steps = emVelSteps(p.src, p.flen, clean), last = steps[steps.length - 1], len = last.at + last.len;
  if (len < EM_MIN_SEG - EM_EPS) return false;
  return emSetPieceSpeed(m, i, p.flen / len, { vel: clean });
}
const emPieceSpeed = (m, i) => emPieceList(m)[i]?.speed || 1;

function emPieceToItem(m, i) {
  const p = emPieceList(m)[i];
  return p && !p.gap && !p.freeze ? { off: p.src, len: p.len, at: p.at } : null;
}
function emPiecify(m, keepMarks) {
  if (!emNeedsPieces(m)) return false;
  emKeepSource(m);
  const old = { duration: m.duration, cuts: m.cuts.slice(), removed: m.removed.slice() };
  const newT = (x) => emSrcToOut(old, x);
  const segs = emSegments(old);
  const extra = [];
  for (const r of m.audio) {
    if (r.kind !== "file") continue;
    if (r.through) { r.offset = newT(r.offset); continue; }
    const a = r.offset, b = r.offset + r.length, spans = [];
    for (const s of segs) {
      if (s.removed) continue;
      const lo = Math.max(a, s.start), hi = Math.min(b, s.end);
      if (hi - lo <= EM_EPS) continue;
      const last = spans[spans.length - 1];
      if (last && Math.abs(last.hi - lo) < EM_EPS) last.hi = hi; else spans.push({ lo, hi });
    }
    const t0 = r.trimStart;
    if (!spans.length) { r.offset = newT(a); r.length = EM_MIN_SEG; continue; }
    spans.forEach((sp, k) => {
      const row = k === 0 ? r : { ...r, id: `${r.id}s${k}` };
      Object.assign(row, { offset: newT(sp.lo), trimStart: t0 + (sp.lo - a), length: sp.hi - sp.lo });
      if (k > 0) extra.push({ row, from: r });
    });
  }
  for (const o of m.overlays || []) {
    o.from = newT(o.from);
    o.to = newT(o.to);
    if (Array.isArray(o.keys)) for (const k of o.keys) if (k && Number.isFinite(k.t)) k.t = newT(k.t);
  }
  for (const pc of m.canvas?.pieces || []) if (Array.isArray(pc.keys)) for (const k of pc.keys) if (k && Number.isFinite(k.t)) k.t = newT(k.t);
  const marks = emMarkList(m).map((k) => (keepMarks ? k : { ...k, t: newT(k.t) }));
  if (!m.parts) m.parts = [{ src: 0, len: m.duration, title: m.clipTitle || "Clip 1" }];
  const groups = emGroups(m), order = [];
  for (const g of groups) {
    const rel = [0, ...g.cuts, g.part.len];
    g.segs.forEach((s, k) => {
      if (s.removed) return;
      const len = rel[k + 1] - rel[k];
      if (g.part.gap) order.push(emGapGroup(m, len));
      else order.push({ p: null, part: emPartCut(g.part, rel[k], rel[k + 1]), cuts: [], segs: [{ ...s, removed: false }] });
    });
  }
  emLayGroups(m, groups, emNormGroups(m, order));
  for (const x of extra) m.audio.splice(m.audio.indexOf(x.from) + 1 + extra.filter((y) => y.from === x.from).indexOf(x), 0, { ...x.row, gains: x.from.gains.slice() });
  if (m.marks || marks.length) emSetMarks(m, marks);
  return true;
}
function emSplitPartAt(m, sec) {
  const k = emPartAt(m, sec), p = emParts(m)[k];
  if (!p || p.gap || sec - p.at < EM_EPS * 10 || p.end - sec < EM_EPS * 10) return false;
  const i = emSegmentAt(m, sec), edges = [0, ...m.cuts, m.duration];
  if (Math.abs(edges[i] - sec) > 1e-6) emSplitIn(m, i, sec);
  const a = m.parts[k], len1 = sec - p.at;
  m.parts.splice(k, 1, emPartCut(a, 0, len1), emPartCut(a, len1, a.len));
  return true;
}
function emPlacePart(m, i, at, title) {
  at = Math.max(0, +at || 0);
  if (!m.parts) { if (i !== 0) return false; emEnsureParts(m, title); }
  emKeepSource(m);
  const before = JSON.stringify([m.parts, m.cuts]);
  const groups = emGroups(m), g = groups[i];
  if (!g || g.part.gap) return false;
  let order = groups.slice();
  order[i] = emGapGroup(m, g.part.len);
  order = order.reduce((out, x) => { const last = out[out.length - 1]; if (last && last.part.gap && x.part.gap) out[out.length - 1] = emGapGroup(m, last.part.len + x.part.len); else out.push(x); return out; }, []);
  let acc = 0, k = 0;
  for (; k < order.length; k++) { if (at < acc + order[k].part.len - EM_EPS) break; acc += order[k].part.len; }
  if (k >= order.length) {
    if (at - acc > EM_EPS) order.push(emGapGroup(m, at - acc));
    order.push(g);
  } else if (order[k].part.gap) {
    const G = order[k], lead = at - acc, rest = Math.max(0, acc + G.part.len - (at + g.part.len));
    order.splice(k, 1, ...(lead > EM_EPS ? [emGapGroup(m, lead)] : []), g, ...(rest > EM_EPS ? [emGapGroup(m, rest)] : []));
  } else order.splice(at >= acc + order[k].part.len / 2 ? k + 1 : k, 0, g);
  emLayGroups(m, groups, emNormGroups(m, order));
  return JSON.stringify([m.parts, m.cuts]) !== before;
}
function emPutBeside(m, i, k, after) {
  const P = emParts(m);
  if (!P[i] || !P[k] || P[i].gap || P[k].gap || i === k) return false;
  const groups = emGroups(m), order = groups.slice(), g = order.splice(i, 1)[0];
  const j = order.indexOf(groups[k]) + (after ? 1 : 0);
  order.splice(j, 0, g);
  if (order.every((x, n) => x === groups[n])) return false;
  emKeepSource(m);
  emLayGroups(m, groups, emNormGroups(m, order));
  return true;
}
function emCloseGap(m, i) {
  const P = emParts(m);
  if (!P[i] || !P[i].gap || emNoFootage(m)) return false;
  const groups = emGroups(m);
  emLayGroups(m, groups, emNormGroups(m, groups.filter((_, n) => n !== i)));
  return true;
}
function emCloseGaps(m) {
  if (!emHasGaps(m) || emNoFootage(m)) return false;
  const groups = emGroups(m);
  emLayGroups(m, groups, emNormGroups(m, groups.filter((g) => !g.part.gap)));
  return true;
}
function emSetGapLen(m, i, len) {
  const P = emParts(m);
  if (!P[i] || !P[i].gap || !Number.isFinite(len)) return false;
  if (len < 0.01) return emCloseGap(m, i);
  const groups = emGroups(m), order = groups.slice();
  order[i] = emGapGroup(m, len);
  emLayGroups(m, groups, emNormGroups(m, order));
  return true;
}
function emInsertGap(m, at, len, title) {
  if (!(len >= 0.01) || !(at >= 0) || at >= m.duration - EM_EPS) return false;
  const p = emPieceList(m)[emPieceAt(m, at)];
  if (p && !p.gap) { if (at - p.at < EM_MIN_SEG - EM_EPS) at = p.at; else if (p.at + p.len - at < EM_MIN_SEG - EM_EPS) at = p.at + p.len; }
  if (at >= m.duration - EM_EPS) return false;
  emEnsureParts(m, title);
  emSplitPartAt(m, at);
  const groups = emGroups(m), order = groups.slice();
  let k = 0, acc = 0;
  while (k < order.length && acc + order[k].part.len <= at + EM_EPS) acc += order[k++].part.len;
  order.splice(k, 0, emGapGroup(m, len));
  emLayGroups(m, groups, emNormGroups(m, order));
  return true;
}
const EM_FREEZE_LEN = 2, EM_FREEZE_MAX = 60;
function emFreezePart(p) {
  return { src: Math.max(0, +p.src || 0), len: Math.min(EM_FREEZE_MAX, Math.max(EM_MIN_SEG, +p.len || EM_FREEZE_LEN)), title: typeof p.title === "string" ? p.title : "", freeze: true,
    ...(Number.isFinite(p.fin) && p.fin >= 0.01 ? { fin: p.fin } : {}), ...(Number.isFinite(p.fout) && p.fout >= 0.01 ? { fout: p.fout } : {}),
    ...(typeof p.group === "string" ? { group: p.group } : {}),
    ...(emZoomOk(p.zm) ? { zm: { ...(typeof p.zm.p === "string" ? { p: p.zm.p } : {}), z: p.zm.z, cx: p.zm.cx, cy: p.zm.cy } } : {}) };
}
function emFreezeAt(m, sec) {
  if (!m || !m.parts) return null;
  const P = emParts(m), p = P[emPartAt(m, sec, P)];
  return p && p.freeze && sec >= p.at - EM_EPS && sec < p.end - EM_EPS ? p : null;
}
function emFreezeSrc(m, at) {
  const L = emPieceList(m);
  let i = emPieceAt(m, at);
  if (i < 0 && at >= m.duration - 1e-3) i = L.length - 1;
  const p = L[i];
  if (!p || p.gap || p.freeze) return null;
  const rel = Math.min(p.len, Math.max(0, at - p.at));
  return { i, rel, src: Math.max(p.src, Math.min(emPartSrcAt(p, rel), p.src + p.flen - 0.001)) };
}
function emInsertFreeze(m, at, len, title) {
  len = Math.min(EM_FREEZE_MAX, Math.max(EM_MIN_SEG, Number.isFinite(+len) && +len > 0 ? +len : EM_FREEZE_LEN));
  if (!Number.isFinite(+at)) return -1;
  emPiecify(m);
  const f = emFreezeSrc(m, +at);
  if (!f) return -1;
  const p = emPieceList(m)[f.i];
  const where = f.rel < EM_MIN_SEG - EM_EPS ? p.at : p.len - f.rel < EM_MIN_SEG - EM_EPS ? p.at + p.len : p.at + f.rel;
  emEnsureParts(m, title);
  if (where > p.at + EM_EPS && where < p.at + p.len - EM_EPS) emSplitPartAt(m, where);
  const groups = emGroups(m), order = groups.slice();
  let k = 0, acc = 0;
  while (k < order.length && acc + order[k].part.len <= where + EM_EPS) acc += order[k++].part.len;
  const from = where <= p.at + EM_EPS ? order[k] : order[k - 1];
  const seg = from.segs[where <= p.at + EM_EPS ? 0 : from.segs.length - 1];
  const part = { src: f.src, len, title: from.part.title || "", freeze: true, ...(emZoomOk(from.part.zm) ? { zm: { ...from.part.zm } } : {}) };
  order.splice(k, 0, { p: null, part, cuts: [], segs: [{ removed: false, color: { ...seg.color }, blank: !!seg.blank, gains: m.audio.map(() => 1) }] });
  emLayGroups(m, groups, emNormGroups(m, order));
  return m.parts ? m.parts.indexOf(part) : -1;
}
function emSetFreezeLen(m, i, len) {
  const P = emParts(m);
  if (!P[i] || !P[i].freeze || !Number.isFinite(+len)) return false;
  const want = Math.min(EM_FREEZE_MAX, Math.max(EM_MIN_SEG, +len));
  if (Math.abs(want - P[i].len) < 1e-6) return false;
  const groups = emGroups(m), order = groups.slice(), g = groups[i];
  const cuts = g.cuts.filter((c) => c < want - EM_MIN_SEG + EM_EPS);
  order[i] = { ...g, part: { ...g.part, len: want }, cuts, segs: g.segs.slice(0, cuts.length + 1) };
  emLayGroups(m, groups, emNormGroups(m, order));
  return true;
}

function emGapStats(m) {
  const G = m.parts && !emNoFootage(m) ? emParts(m).filter((p) => p.gap) : [];
  if (!G.length) return { count: 0, total: 0, first: null };
  const f = G[0];
  return { count: G.length, total: G.reduce((n, p) => n + p.len, 0), first: { at: f.at, len: f.len, seg: emSegmentAt(m, f.at + f.len / 2) } };
}
function emLiftSeg(m, i, title) {
  const s = emSegments(m)[i];
  if (!s || emSegIsGap(m, i)) return false;
  if (!m.removed.some((r, k) => k !== i && !r && !emSegIsGap(m, k))) return false;
  emEnsureParts(m, title);
  emSplitPartAt(m, s.start);
  emSplitPartAt(m, s.end);
  const k = emPartAt(m, (s.start + s.end) / 2);
  const groups = emGroups(m), order = groups.slice();
  order[k] = emGapGroup(m, groups[k].part.len);
  emLayGroups(m, groups, emNormGroups(m, order));
  return true;
}

function emSplitOverlay(o, at, newId) {
  if (!o || !(at - o.from >= EM_OV_MIN - EM_EPS) || !(o.to - at >= EM_OV_MIN - EM_EPS)) return null;
  const b = JSON.parse(JSON.stringify(o));
  b.id = newId;
  b.from = at;
  if (Number.isFinite(o.off)) b.off = Math.round((o.off + (at - o.from)) * 1000) / 1000;
  if (Array.isArray(o.keys) && o.keys.length) {
    const cut = emKeyAt(o.keys, at, !!o.smooth);
    o.keys = [...o.keys.filter((k) => k.t < at - 1e-6), cut];
    b.keys = [{ ...cut }, ...b.keys.filter((k) => k.t > at + 1e-6)];
  }
  o.to = at;
  return b;
}
function emKeyAt(keys, at, smooth) {
  const L = keys.slice().sort((a, b) => a.t - b.t), n = L.length;
  const pick = (k) => ({ ...k, t: at });
  if (at <= L[0].t) return pick(L[0]);
  if (at >= L[n - 1].t) return pick(L[n - 1]);
  let i = 0;
  while (i < n - 2 && at >= L[i + 1].t) i++;
  const a = L[i], b = L[i + 1], span = b.t - a.t;
  let u = span > 1e-9 ? Math.min(1, Math.max(0, (at - a.t) / span)) : 1;
  if (smooth) u = u * u * (3 - 2 * u);
  const out = { ...a, t: at };
  for (const f of Object.keys(a)) if (f !== "t" && typeof a[f] === "number" && typeof b[f] === "number") out[f] = a[f] + (b[f] - a[f]) * u;
  return out;
}

function emNewParts(D, starts, titles, end) {
  const list = [], names = Array.isArray(titles) ? titles : [];
  (Array.isArray(starts) ? starts : []).forEach((x, k) => {
    x = +x;
    if (!Number.isFinite(x)) return;
    const prev = list[list.length - 1];
    if (!prev && Math.abs(x - D) < 0.25) x = D;
    if (prev ? x >= prev.src + EM_MIN_SEG : x >= D - 0.25) { if (x <= end - EM_MIN_SEG) list.push({ src: x, k }); }
  });
  if (!list.length && end - D >= EM_MIN_SEG) list.push({ src: D, k: 0 });
  return list.map((p, j) => ({ src: p.src, len: (j + 1 < list.length ? list[j + 1].src : end) - p.src, title: typeof names[p.k] === "string" && names[p.k] ? names[p.k] : `Clip ${p.k + 1}` }));
}
function emAppendTo(o, D, parts, firstTitle) {
  if (!Array.isArray(o.parts) || !o.parts.length) o.parts = [{ src: 0, len: D, title: firstTitle }];
  let at = o.parts.reduce((n, p) => n + p.len, 0);
  for (const p of parts) {
    o.cuts.push(at);
    o.removed.push(false);
    o.colors.push(emNoColor());
    o.blank.push(false);
    for (const r of o.audio) r.gains.push(1);
    o.parts.push({ src: p.src, len: p.len, title: p.title });
    at += p.len;
  }
  return at;
}

function emAddParts(m, starts, titles, end, firstTitle) {
  const D = Number.isFinite(m.source) ? m.source : m.duration;
  end = +end;
  if (!Number.isFinite(end) || end - D < EM_MIN_SEG) return false;
  const parts = emNewParts(D, starts, titles, end);
  if (!parts.length) return false;
  const first = typeof firstTitle === "string" && firstTitle ? firstTitle : "Clip 1";
  const fix = (json) => {
    try { const s = JSON.parse(json); emAppendTo(s, D, parts, first); return JSON.stringify(s); } catch { return null; }
  };
  m.undo = m.undo.map(fix).filter(Boolean);
  m.redo = m.redo.map(fix).filter(Boolean);
  m.bounds = [...(Array.isArray(m.bounds) ? m.bounds : [0]), ...parts.map((p) => p.src)];
  m.duration = emAppendTo(m, D, parts, first);
  if (Number.isFinite(m.source)) m.source = end;
  return true;
}

const EM_CLIP_V = 1;
function emClipOrigin(ctx, src) {
  const S = ctx && Array.isArray(ctx.sources) && ctx.sources.length ? ctx.sources : null;
  if (!S) return ctx && typeof ctx.clip === "string" && ctx.clip ? { clip: ctx.clip, local: Math.max(0, src), dur: Infinity } : null;
  const s = S[emSourceAt(S, src)];
  if (!s || s.blank || s.draft || typeof s.clip !== "string" || !s.clip) return null;
  return { clip: s.clip, local: Math.max(0, src - (+s.start || 0)), dur: +s.duration || 0 };
}
const emClipPart = (p) => { const c = JSON.parse(JSON.stringify(p)); delete c.group; return c; };
function emClipCopy(m, pick, ctx) {
  pick = pick || {};
  const L = emPieceList(m), all = (x) => x === "all";
  const pi = all(pick.pieces) ? L.map((p) => p.i) : Array.isArray(pick.pieces) ? [...new Set(pick.pieces)] : [];
  const pieces = [];
  for (const i of pi.sort((a, b) => a - b)) {
    const p = L[i];
    if (!p || p.gap || emNoFootage(m)) continue;
    const part = emClipPart(m.parts ? m.parts[i] : { src: 0, len: m.duration, title: m.clipTitle || "" });
    const seg = emSegmentAt(m, p.at + p.len / 2), o = emClipOrigin(ctx, part.src);
    pieces.push({ at: p.at, end: p.at + p.len, part, color: { ...(m.colors[seg] || emNoColor()) }, blank: !!m.blank[seg], clip: o ? o.clip : null, local: o ? o.local : null });
  }
  const rows = m.audio.filter((r) => r.kind === "file" && (all(pick.files) || (Array.isArray(pick.files) && pick.files.includes(r.id))));
  const lanes = {};
  const files = rows.map((r) => {
    const row = JSON.parse(JSON.stringify(r));
    delete row.gains; delete row.group;
    const L0 = emLaneOf(m, r.lane);
    if (L0 && !lanes[r.lane]) lanes[r.lane] = { title: L0.title || "", kind: L0.kind === "track" ? "track" : "lane", volume: Number.isFinite(L0.volume) ? L0.volume : 1, muted: !!L0.muted };
    return { at: r.offset, end: emRowEnd(m, r), row };
  });
  const ovs = (m.overlays || []).filter((o) => all(pick.overlays) || (Array.isArray(pick.overlays) && pick.overlays.includes(o.id))).map((o) => { const c = JSON.parse(JSON.stringify(o)); delete c.group; return c; });
  if (!pieces.length && !files.length && !ovs.length) return null;
  const starts = [...pieces.map((p) => p.at), ...files.map((f) => f.at), ...ovs.map((o) => o.from)];
  const ends = [...pieces.map((p) => p.end), ...files.map((f) => f.end), ...ovs.map((o) => o.to)];
  const t0 = pick.all ? 0 : Math.max(0, Math.min(...starts)), t1 = Math.max(...ends);
  const marks = pick.marks ? emMarkList(m).filter((k) => k.t >= t0 - EM_EPS && k.t <= t1 + EM_EPS).map((k) => ({ rel: k.t - t0, name: k.name })) : [];
  for (const o of ovs) { o.from -= t0; o.to -= t0; if (Array.isArray(o.keys)) for (const k of o.keys) if (k && Number.isFinite(k.t)) k.t -= t0; }
  return {
    v: EM_CLIP_V, from: ctx && ctx.id ? String(ctx.id) : "", fromClip: ctx && ctx.clip ? String(ctx.clip) : "", len: t1 - t0,
    pieces: pieces.map((p) => ({ rel: p.at - t0, part: p.part, color: p.color, blank: p.blank, clip: p.clip, local: p.local })),
    files: files.map((f) => ({ rel: f.at - t0, row: f.row })), lanes, overlays: ovs, marks,
  };
}
function emClipOk(c) {
  return !!c && typeof c === "object" && c.v === EM_CLIP_V && ["pieces", "files", "overlays", "marks"].every((k) => Array.isArray(c[k])) && Number.isFinite(c.len)
    && (c.pieces.length + c.files.length + c.overlays.length + c.marks.length) > 0;
}
const emClipCount = (c) => ({ pieces: c.pieces.length, files: c.files.length, overlays: c.overlays.length, marks: c.marks.length });
function emClipSrcIn(c, x, ctx) {
  const part = x && x.part;
  if (!part || !Number.isFinite(+part.src) || !(+part.len > 0)) return null;
  if (c.from && ctx && ctx.id && c.from === String(ctx.id)) return +part.src;
  if (typeof x.clip !== "string" || !x.clip || !Number.isFinite(+x.local)) return null;
  const foot = emFootLen(part);
  const S = ctx && Array.isArray(ctx.sources) && ctx.sources.length ? ctx.sources : null;
  if (S) {
    const s = S.find((q) => q && q.clip === x.clip && !q.blank && !q.draft && !q.missing);
    if (!s || +x.local + foot > (+s.duration || 0) + 1e-3) return null;
    return (+s.start || 0) + +x.local;
  }
  return ctx && ctx.clip === x.clip ? +x.local : null;
}
function emClipNeeds(c, ctx) {
  if (!emClipOk(c) || !ctx || !Array.isArray(ctx.sources) || !ctx.sources.length || (c.from && c.from === String(ctx.id))) return [];
  const out = [];
  for (const x of c.pieces) if (typeof x.clip === "string" && x.clip && emClipSrcIn(c, x, ctx) === null && !ctx.sources.some((s) => s && s.clip === x.clip) && !out.includes(x.clip)) out.push(x.clip);
  return out;
}
function emClipMovePart(part, src) {
  const p = emClipPart(part), d = src - p.src;
  p.src = src;
  if (Array.isArray(p.vel)) p.vel = p.vel.map((k) => ({ ...k, t: Math.round((k.t + d) * 1e4) / 1e4 }));
  if (p.freeze) return emFreezePart(p);
  return p;
}
function emInsertPieces(m, at, items, title) {
  const list = (items || []).filter((x) => x && x.part && x.part.len > 0).sort((a, b) => a.rel - b.rel);
  if (!list.length) return false;
  at = Math.max(0, Number.isFinite(+at) ? +at : 0);
  emPiecify(m);
  emEnsureParts(m, title);
  emKeepSource(m);
  const p = emPieceList(m)[emPieceAt(m, at)];
  if (p && !p.gap) { if (at - p.at < EM_MIN_SEG - EM_EPS) at = p.at; else if (p.at + p.len - at < EM_MIN_SEG - EM_EPS) at = p.at + p.len; }
  if (p && !p.gap && at > p.at + EM_EPS && at < p.at + p.len - EM_EPS) emSplitPartAt(m, at);
  const groups = emGroups(m), order = groups.slice();
  let k = 0, acc = 0;
  while (k < order.length && acc + order[k].part.len <= at + EM_EPS) acc += order[k++].part.len;
  const ins = [];
  let cur = 0;
  for (const x of list) {
    const rel = Math.max(cur, +x.rel || 0);
    if (rel - cur >= 0.01) ins.push(emGapGroup(m, rel - cur));
    const color = emNoColor(), from = x.color && typeof x.color === "object" ? x.color : {};
    for (const key of EM_COLOR_KEYS) if (Number.isFinite(from[key]) && (!(key in EM_COLOR_ZERO) || from[key] !== 0)) color[key] = from[key];
    ins.push({ p: null, part: x.part, cuts: [], segs: [{ removed: false, color, blank: !!x.blank, gains: m.audio.map(() => 1) }] });
    cur = rel + x.part.len;
  }
  if (k >= order.length) {
    if (at - acc > EM_EPS) ins.unshift(emGapGroup(m, at - acc));
    order.push(...ins);
  } else if (order[k].part.gap) {
    const G = order[k], lead = at - acc, rest = G.part.len - lead - cur;
    order.splice(k, 1, ...(lead > EM_EPS ? [emGapGroup(m, lead)] : []), ...ins, ...(rest > EM_EPS ? [emGapGroup(m, rest)] : []));
  } else order.splice(k, 0, ...ins);
  emLayGroups(m, groups, emNormGroups(m, order));
  return true;
}
function emClipPaste(m, c, at, ctx) {
  if (!emClipOk(c)) return null;
  at = Math.max(0, Number.isFinite(+at) ? +at : 0);
  const out = { pieces: 0, files: 0, overlays: 0, marks: 0, skipped: 0 };
  const items = [];
  for (const x of c.pieces) {
    const src = emClipSrcIn(c, x, ctx);
    if (src === null) { out.skipped++; continue; }
    const part = emClipMovePart(x.part, src);
    if (ctx && Array.isArray(ctx.sources) && c.from !== String(ctx.id)) {
      const s = ctx.sources.find((q) => q && q.clip === x.clip && !q.blank && !q.missing);
      if (s && typeof s.title === "string" && s.title) part.title = s.title;
    }
    items.push({ rel: +x.rel || 0, part, color: x.color, blank: x.blank });
  }
  if (items.length && emInsertPieces(m, at, items, m.clipTitle)) out.pieces = items.length;
  const laneFor = new Map();
  for (const f of c.files) {
    const r = f && f.row;
    if (!r || typeof r.path !== "string" || !r.path || !Number.isFinite(+r.length) || !(+r.length > 0) || !Number.isFinite(+r.trimStart) || !Number.isFinite(+r.fileDuration)) continue;
    let lane = laneFor.get(r.lane);
    if (!lane) {
      const info = c.lanes && c.lanes[r.lane];
      const same = c.from && ctx && c.from === String(ctx.id) ? emLaneOf(m, r.lane) : null;
      const track = info && info.kind === "track" ? m.audio.find((x) => x.kind === "track" && x.title === info.title) : null;
      if (same) lane = same.id;
      else if (track) lane = track.id;
      else { const L = emNewLane(m, info ? info.title : r.title || ""); if (info && info.kind === "lane") { L.volume = Math.min(EM_MAX_GAIN, Math.max(0, +info.volume || 0)); L.muted = !!info.muted; } lane = L.id; }
      laneFor.set(r.lane, lane);
    }
    const row = { ...JSON.parse(JSON.stringify(r)), id: emNewId("f"), kind: "file", offset: at + Math.max(0, +f.rel || 0), gains: m.removed.map(() => 1), lane, through: true };
    delete row.group;
    if (row.clip === "" && c.fromClip && !(ctx && c.from === String(ctx.id))) row.clip = c.fromClip;
    m.audio.push(row);
    out.files++;
  }
  for (const o0 of c.overlays) {
    if (!emOverlayOk(o0)) continue;
    const o = JSON.parse(JSON.stringify(o0));
    o.id = emNewId("o");
    delete o.group;
    o.from += at;
    o.to += at;
    if (Array.isArray(o.keys)) for (const k of o.keys) if (k && Number.isFinite(k.t)) k.t += at;
    (m.overlays ||= []).push(o);
    out.overlays++;
  }
  for (const k of c.marks) if (k && Number.isFinite(+k.rel) && emAddMark(m, at + Math.max(0, +k.rel), k.name) >= 0) out.marks++;
  return out;
}

function emAddSources(m, end, firstTitle) {
  const D = Number.isFinite(m.source) ? m.source : m.duration;
  end = +end;
  if (!Number.isFinite(end) || end <= D + EM_EPS) return false;
  const first = typeof firstTitle === "string" && firstTitle ? firstTitle : "Clip 1";
  const fix = (json) => { try { const s = JSON.parse(json); emAppendTo(s, D, [], first); return JSON.stringify(s); } catch { return null; } };
  m.undo = m.undo.map(fix).filter(Boolean);
  m.redo = m.redo.map(fix).filter(Boolean);
  if (!m.parts) emAppendTo(m, D, [], first);
  m.source = end;
  return true;
}

const EM_STATE_V = 1;
function emStateSave(m, joins, undo) {
  const s = {
    v: EM_STATE_V, duration: Number.isFinite(m.source) ? m.source : m.duration, joins: Array.isArray(joins) ? joins.slice() : [],
    cuts: m.cuts, removed: m.removed, colors: m.colors, blank: m.blank, speed: m.speed,
    audio: m.audio.map((r) => (r.kind === "track" ? { id: r.id, kind: "track", index: r.index, title: r.title, volume: r.volume, muted: r.muted, gains: r.gains } : r)),
    parts: m.parts, marks: m.marks || [], ...(emMarksNamed(m) ? { mark_names: m.markNames.slice() } : {}),
    overlays: m.overlays || [], fadeIn: m.fadeIn || 0, fadeOut: m.fadeOut || 0,
    canvas: m.canvas || null,
    ...(m.rotation ? { rotation: { deg: m.rotation.deg, fill: !!m.rotation.fill } } : {}),
    gone: emTracksGone(m).map((x) => x.title),
    ...(m.rowsMode ? { rows_mode: m.rowsMode } : {}),
    ...(m.lanes && m.lanes.length ? { lanes: m.lanes } : {}),
  };
  if (undo) { s.undo = m.undo.slice(); s.redo = m.redo.slice(); }
  return JSON.parse(JSON.stringify(s));
}

function emStateOk(s) {
  const num = (x) => typeof x === "number" && Number.isFinite(x);
  if (!s || typeof s !== "object" || s.v !== EM_STATE_V || !num(s.duration) || s.duration <= 0) return false;
  const D = s.duration, n = Array.isArray(s.cuts) ? s.cuts.length + 1 : 0;
  const T = Array.isArray(s.parts) && s.parts.length && s.parts.every((p) => p && num(p.len)) ? s.parts.reduce((a, p) => a + p.len, 0) : D;
  if (!n || !s.cuts.every((c, i) => num(c) && c > 0 && c < T && (i === 0 || c > s.cuts[i - 1]))) return false;
  if (!Array.isArray(s.removed) || s.removed.length !== n || !s.removed.some((r) => !r)) return false;
  if (!Array.isArray(s.blank) || s.blank.length !== n) return false;
  if (!Array.isArray(s.colors) || s.colors.length !== n || !s.colors.every((c) => c && typeof c === "object" && EM_COLOR_KEYS.every((k) => num(c[k]) || (k in EM_COLOR_ZERO && c[k] == null)))) return false;
  if (!num(s.speed) || s.speed < 0.25 || s.speed > 4) return false;
  if (!Array.isArray(s.joins) || !s.joins.every(num)) return false;
  if (!Array.isArray(s.audio) || !s.audio.every((r) => r && (r.kind === "track" || r.kind === "file") && Array.isArray(r.gains) && r.gains.length === n && r.gains.every(num) && num(r.volume)
    && (r.kind === "track" || (typeof r.path === "string" && r.path && num(r.offset) && num(r.trimStart) && num(r.length) && num(r.fileDuration) && typeof r.id === "string")))) return false;
  if (s.parts != null) {
    if (!Array.isArray(s.parts) || s.parts.length < 1 || !s.parts.every((p) => p && num(p.src) && num(p.len) && p.len > 0 && typeof p.title === "string"
      && (p.speed == null || (num(p.speed) && p.speed >= EM_SPEED_MIN - 1e-6 && p.speed <= EM_SPEED_MAX + 1e-6))
      && (p.vel == null || (Array.isArray(p.vel) && p.vel.length <= 200 && p.vel.every((k) => k && num(k.t) && num(k.s) && k.s >= EM_SPEED_MIN && k.s <= EM_SPEED_MAX))))) return false;
    const clips = s.parts.filter((p) => !p.gap);
    const rowLen = Math.abs(T - D) < 1e-3;
    if (!clips.length && !s.parts.every((p) => p.gap)) return false;
    if (!clips.every((p) => p.src >= -1e-3 && (rowLen || p.src + emFootLen(p) <= D + 1e-3))) return false;
  }
  if (s.overlays != null && !(Array.isArray(s.overlays) && s.overlays.every(emOverlayOk))) return false;
  if ((s.fadeIn != null && !(num(s.fadeIn) && s.fadeIn >= 0)) || (s.fadeOut != null && !(num(s.fadeOut) && s.fadeOut >= 0))) return false;
  if (s.canvas != null && !emCanvasOk(s.canvas)) return false;
  if (s.rotation != null && !emRotOk(s.rotation)) return false;
  return true;
}

const emRotOk = (r) => !!r && typeof r === "object" && typeof r.deg === "number" && Number.isFinite(r.deg) && Math.abs(r.deg) <= 3600;
function emRotNorm(deg) {
  let d = ((((+deg || 0) % 360) + 360) % 360);
  if (d > 180) d -= 360;
  d = Math.round(d * 100) / 100;
  return d === -180 ? 180 : d;
}
function emRotSplit(r) {
  if (!emRotOk(r)) return { q: 0, rest: 0 };
  const d = ((r.deg % 360) + 360) % 360, q = Math.round(d / 90);
  let rest = d - q * 90;
  if (Math.abs(rest) < 0.01) rest = 0;
  return { q: ((q % 4) + 4) % 4, rest };
}
const emRotOn = (m) => { const s = emRotSplit(m?.rotation); return s.q !== 0 || s.rest !== 0; };
const emRotSize = (r, w, h) => (emRotSplit(r).q % 2 ? { w: h, h: w } : { w, h });
function emRotZoom(r, w, h) {
  const { rest } = emRotSplit(r);
  if (!r?.fill || !rest) return 1;
  const a = (Math.abs(rest) * Math.PI) / 180, W = Math.max(1, w), H = Math.max(1, h);
  return Math.max((W * Math.cos(a) + H * Math.sin(a)) / W, (W * Math.sin(a) + H * Math.cos(a)) / H);
}
function emCanvasOk(c) {
  const num = (x) => typeof x === "number" && Number.isFinite(x);
  return !!c && typeof c === "object" && num(c.width) && num(c.height) && c.width >= 16 && c.height >= 16 && c.width <= 4096 && c.height <= 4096 && typeof c.background === "string"
    && Array.isArray(c.pieces) && c.pieces.every((p) => p && typeof p === "object" && ["sx", "sy", "sw", "sh", "x", "y", "w", "h"].every((k) => num(p[k])) && p.sw > 0 && p.sh > 0 && p.w > 0 && p.h > 0);
}
function emCanvasOpts(c) {
  const r5 = (x) => Math.round(x * 100000) / 100000;
  return { width: Math.round(c.width), height: Math.round(c.height), background: c.background, pieces: c.pieces.map((p) => ({ sx: r5(p.sx), sy: r5(p.sy), sw: r5(p.sw), sh: r5(p.sh), x: r5(p.x), y: r5(p.y), w: r5(p.w), h: r5(p.h), ...(Number.isFinite(p.r) && p.r ? { r: Math.round(p.r * 100) / 100 } : {}) })) };
}
const EM_OVERLAY_KINDS = ["text", "mask", "rect", "ellipse", "line", "arrow", "pen", "blur", "image", "gif", "video", "shake", "adjust", "color"];
const emOverlayOk = (o) => !!o && typeof o === "object" && EM_OVERLAY_KINDS.includes(o.kind) && typeof o.id === "string" && Number.isFinite(o.from) && Number.isFinite(o.to);

function emStateSrcLen(s, draftLen) {
  const D = s.duration;
  if (!Array.isArray(s.parts) || !s.parts.length) return D;
  const T = s.parts.reduce((a, p) => a + p.len, 0);
  const foot = Math.max(0, ...s.parts.filter((p) => !p.gap).map((p) => p.src + emFootLen(p)));
  if (Math.abs(T - D) >= 1e-3) return D;
  if (foot > D + 1e-3) return foot;
  if (D > draftLen + 0.5 && foot <= draftLen + 1e-3) return draftLen;
  return D;
}
const emZoomOk = (z) => !!z && typeof z === "object" && Number.isFinite(z.z) && z.z >= 1 && z.z <= 5 && Number.isFinite(z.cx) && z.cx >= 0 && z.cx <= 1 && Number.isFinite(z.cy) && z.cy >= 0 && z.cy <= 1;
function emStateLoad(m, s) {
  if (typeof s === "string") { try { s = JSON.parse(s); } catch { return false; } }
  if (!emStateOk(s)) return false;
  { const D = emStateSrcLen(s, m.duration); if (D !== s.duration) s = { ...s, duration: D }; }
  if (s.duration > m.duration + 0.5) return false;
  const n = s.cuts.length + 1;
  const saved = s.audio.filter((r) => r.kind === "track");
  const used = new Set();
  const find = (row) => {
    let k = saved.findIndex((r, i) => !used.has(i) && r.title && r.title === row.title);
    if (k < 0) k = saved.findIndex((r, i) => !used.has(i) && !r.title && r.index === row.index);
    if (k >= 0) used.add(k);
    return k >= 0 ? saved[k] : null;
  };
  const laneIds = new Map();
  const tracks = m.audio.filter((r) => r.kind === "track").map((row) => {
    const old = find(row);
    if (old) laneIds.set(old.id, row.id);
    return { ...row, volume: old ? Math.min(EM_MAX_GAIN, Math.max(0, old.volume)) : 1, muted: old ? !!old.muted : false, gains: old ? old.gains.slice() : Array(n).fill(1) };
  });
  const gone = Array.isArray(s.gone) ? s.gone.filter((x) => typeof x === "string") : [];
  for (let i = tracks.length - 1; i >= 0; i--) if (gone.includes(tracks[i].title)) tracks.splice(i, 1);
  const sameTracks = used.size === saved.length && tracks.length === saved.length;
  const files = s.audio.filter((r) => r.kind === "file").map((r) => ({ ...r, gains: r.gains.slice(), ...(laneIds.has(r.lane) ? { lane: laneIds.get(r.lane) } : {}) }));
  const whole = Array.isArray(s.parts) && s.parts.length === 1 && !s.parts[0].gap && !s.parts[0].freeze && !s.parts[0].noSound && !s.parts[0].group && emPartSp(s.parts[0]) === 1 && !emHasVel(s.parts[0]) && !(s.parts[0].fin > 0) && !(s.parts[0].fout > 0) && !emAfClean(s.parts[0].af) && !emZoomOk(s.parts[0].zm) && !emOverOk(s.parts[0].over) && Math.abs(s.parts[0].src) < 1e-6 && Math.abs(s.parts[0].len - s.duration) < 1e-3;
  m.parts = Array.isArray(s.parts) && s.parts.length >= 1 && !whole ? s.parts.map((p) => (p.gap ? { src: -1, len: p.len, title: "", gap: true } : p.freeze === true ? emFreezePart(p) : { src: p.src, len: p.len, title: p.title, ...(p.noSound ? { noSound: true } : {}), ...(typeof p.group === "string" ? { group: p.group } : {}), ...(emPartSp(p) !== 1 ? { speed: p.speed } : {}), ...(!p.gap && emVelClean(p.vel) ? { vel: emVelClean(p.vel) } : {}), ...(Number.isFinite(p.fin) && p.fin >= 0.01 ? { fin: p.fin } : {}), ...(Number.isFinite(p.fout) && p.fout >= 0.01 ? { fout: p.fout } : {}), ...(emOverOk(p.over) ? { over: { ...p.over } } : {}), ...(emAfClean(p.af) ? { af: emAfClean(p.af) } : {}), ...(emZoomOk(p.zm) ? { zm: { ...(typeof p.zm.p === "string" ? { p: p.zm.p } : {}), z: p.zm.z, cx: p.zm.cx, cy: p.zm.cy } } : {}) })) : null;
  m.duration = m.parts ? m.parts.reduce((a, p) => a + p.len, 0) : s.duration;
  if (m.parts) m.source = s.duration;
  else delete m.source;
  m.cuts = s.cuts.slice();
  m.removed = s.removed.map((r) => !!r);
  m.colors = s.colors.map((c) => ({ ...emNoColor(), ...c }));
  m.blank = s.blank.map((b) => !!b);
  m.speed = s.speed;
  m.audio = [...tracks, ...files];
  m.overlays = Array.isArray(s.overlays) ? JSON.parse(JSON.stringify(s.overlays)) : [];
  m.fadeIn = +s.fadeIn || 0;
  m.fadeOut = +s.fadeOut || 0;
  m.canvas = s.canvas ? JSON.parse(JSON.stringify(s.canvas)) : null;
  m.rotation = emRotOk(s.rotation) ? { deg: emRotNorm(s.rotation.deg), fill: !!s.rotation.fill } : null;
  m.lanes = Array.isArray(s.lanes) ? JSON.parse(JSON.stringify(s.lanes)).filter((L) => L && typeof L.id === "string") : [];
  emSetMarks(m, s.marks, s.mark_names);
  if (s.rows_mode === "roles" || s.rows_mode === "titles") m.rowsMode = s.rows_mode; else delete m.rowsMode;
  const keep = (list) => (sameTracks && Array.isArray(list) ? list.filter((x) => typeof x === "string").map((json) => {
    try {
      const o = JSON.parse(json);
      o.audio = o.audio.map((r) => { if (r.kind !== "track") return laneIds.has(r.lane) ? { ...r, lane: laneIds.get(r.lane) } : r; const now = tracks.find((x) => x.title === r.title && (r.title || x.index === r.index)); return now ? { ...r, id: now.id, index: now.index, path: now.path } : r; });
      return JSON.stringify(o);
    } catch { return null; }
  }).filter(Boolean) : []);
  m.undo = keep(s.undo);
  m.redo = keep(s.redo);
  if (Array.isArray(s.joins) && s.joins.length) m.bounds = [0, ...s.joins.filter((x) => x > EM_EPS && x < s.duration - EM_EPS)];
  emPiecify(m);
  emRowsThrough(m);
  emNormLanes(m);
  return true;
}

function emKept(m) {
  return emMemo(m, "kept", () => {
    const out = [];
    for (const s of emSegments(m)) {
      if (s.removed) continue;
      const last = out[out.length - 1];
      if (last && Math.abs(last.end - s.start) < EM_EPS) last.end = s.end;
      else out.push({ start: s.start, end: s.end });
    }
    return out;
  });
}

const emKeptDuration = (m) => emKept(m).reduce((n, r) => n + (r.end - r.start), 0);
const emOutDuration = (m) => emKeptDuration(m) / (m.speed || 1);

function emSrcToOut(m, t) {
  let out = 0;
  for (const r of emKept(m)) {
    if (t <= r.start) break;
    out += Math.min(t, r.end) - r.start;
  }
  if (t > m.duration) out += t - m.duration;
  return out;
}

function emOutToSrc(m, out) {
  const kept = emKept(m);
  for (const r of kept) {
    const len = r.end - r.start;
    if (out <= len + EM_EPS) return r.start + Math.max(0, out);
    out -= len;
  }
  if (out > EM_EPS) return m.duration + out;
  return kept.length ? kept[kept.length - 1].end : 0;
}

function emPlayable(m, t) {
  for (const r of emKept(m)) {
    if (t < r.start - EM_EPS) return r.start;
    if (t < r.end - EM_EPS) return t;
  }
  return null;
}

const emSameColor = (a, b = emNoColor()) => EM_COLOR_KEYS.every((k) => Math.abs((a?.[k] ?? emColorDef(k)) - (b?.[k] ?? emColorDef(k))) < 0.005);

const emColorAt = (m, t) => m.colors[emSegmentAt(m, t)] || emNoColor();
const emBlankAt = (m, t) => !!m.blank[emSegmentAt(m, t)];

function emSetColor(m, segs, change) {
  const list = segs == null ? m.colors.map((_, i) => i) : segs;
  let any = false;
  for (const i of list) {
    if (i < 0 || i >= m.colors.length) continue;
    for (const k of EM_COLOR_KEYS) {
      if (!(k in change) || !Number.isFinite(+change[k])) continue;
      if (k in EM_COLOR_ZERO) { const [lo, hi] = EM_COLOR_ZERO[k], x = Math.min(hi, Math.max(lo, +change[k])); if (Math.abs(x) > 1e-9) m.colors[i][k] = x; else delete m.colors[i][k]; }
      else m.colors[i][k] = +change[k];
    }
    any = true;
  }
  return any;
}

function emSetBlank(m, i, on) {
  if (i < 0 || i >= m.blank.length) return false;
  m.blank[i] = !!on;
  return true;
}

function emPieces(m) {
  const out = [];
  for (const s of emSegments(m)) {
    if (s.removed) continue;
    const last = out[out.length - 1];
    if (last && Math.abs(last.end - s.start) < EM_EPS && last.blank === !!m.blank[s.i] && emSameColor(last.color, m.colors[s.i])) last.end = s.end;
    else out.push({ start: s.start, end: s.end, color: { ...m.colors[s.i] }, blank: !!m.blank[s.i] });
  }
  return out;
}

const EM_MARK_NAME_MAX = 80;
const emMarkCleanName = (x) => (typeof x === "string" ? x.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, EM_MARK_NAME_MAX) : "");
const emMarksNamed = (m) => Array.isArray(m.markNames) && m.markNames.length === (m.marks || []).length && m.markNames.some((x) => x);
const emMarkName = (m, i) => (emMarksNamed(m) ? m.markNames[i] || "" : "");
const emMarkList = (m) => (m.marks || []).map((t, i) => ({ t, name: emMarkName(m, i) }));
function emMarkNamesSet(m, names) {
  if (names.some((x) => x)) m.markNames = names; else delete m.markNames;
}
function emAddMark(m, sec, name) {
  if (!Number.isFinite(+sec)) return -1;
  const at = Math.max(0, +sec);
  const marks = (m.marks ||= []);
  if (marks.some((x) => Math.abs(x - at) < EM_MARK_GAP - EM_EPS)) return -1;
  const names = marks.map((_, j) => emMarkName(m, j));
  let i = 0;
  while (i < marks.length && marks[i] < at) i++;
  marks.splice(i, 0, at);
  names.splice(i, 0, emMarkCleanName(name));
  emMarkNamesSet(m, names);
  return i;
}
function emRemoveMark(m, i) {
  if (!m.marks || !(i >= 0 && i < m.marks.length)) return false;
  const names = m.marks.map((_, j) => emMarkName(m, j));
  m.marks.splice(i, 1);
  names.splice(i, 1);
  emMarkNamesSet(m, names);
  return true;
}
function emMoveMark(m, i, sec) {
  if (!m.marks || !(i >= 0 && i < m.marks.length) || !Number.isFinite(+sec)) return -1;
  const at = Math.max(0, +sec);
  if (m.marks.some((x, j) => j !== i && Math.abs(x - at) < EM_MARK_GAP - EM_EPS)) return -1;
  const name = emMarkName(m, i);
  emRemoveMark(m, i);
  return emAddMark(m, at, name);
}
function emRenameMark(m, i, name) {
  if (!m.marks || !(i >= 0 && i < m.marks.length)) return false;
  const want = emMarkCleanName(name);
  if (emMarkName(m, i) === want) return false;
  const names = m.marks.map((_, j) => emMarkName(m, j));
  names[i] = want;
  emMarkNamesSet(m, names);
  return true;
}
function emSetMarks(m, list, names) {
  const num = (x) => (typeof x === "number" ? x : typeof x === "string" ? parseFloat(x) : NaN);
  const nm = Array.isArray(names) ? names : [];
  const ok = (Array.isArray(list) ? list : []).map((x, k) => (x && typeof x === "object" ? { t: num(x.t), name: emMarkCleanName(x.name) } : { t: num(x), name: emMarkCleanName(nm[k]) }))
    .filter((x) => Number.isFinite(x.t) && x.t >= 0).sort((a, b) => a.t - b.t);
  const out = [];
  for (const x of ok) if (!out.length || x.t - out[out.length - 1].t >= EM_MARK_GAP - EM_EPS) out.push(x);
  m.marks = out.map((x) => x.t);
  emMarkNamesSet(m, out.map((x) => x.name));
  return m.marks.length;
}
function emMarkNear(m, sec, tol) {
  let best = -1, dist = tol;
  (m.marks || []).forEach((x, i) => { const d = Math.abs(x - sec); if (d <= dist) { dist = d; best = i; } });
  return best;
}
function emNextMark(m, sec) {
  for (const x of m.marks || []) if (x > sec + 0.01) return x;
  return null;
}
function emPrevMark(m, sec) {
  const list = m.marks || [];
  for (let i = list.length - 1; i >= 0; i--) if (list[i] < sec - EM_MARK_BACK) return list[i];
  return null;
}

const emRow = (m, id) => m.audio.find((r) => r.id === id) || null;

const emRowEnd = (m, row) => (row.kind !== "file" ? m.duration : emOutToSrc(m, emSrcToOut(m, row.offset) + row.length));
const emRowFileAt = (m, row, t) => row.trimStart + (emSrcToOut(m, t) - emSrcToOut(m, row.offset));
const emRowCovers = (row, t, m) => row.kind !== "file" || (t >= row.offset - EM_EPS && emRowFileAt(m, row, t) - row.trimStart < row.length - EM_EPS);
function emEnd(m) {
  let end = m.duration || 0;
  for (const o of m.overlays || []) if (Number.isFinite(o?.to) && o.to > end) end = o.to;
  for (const r of m.audio || []) if (r.kind === "file") { const e = emRowEnd(m, r); if (e > end) end = e; }
  return end;
}
const emTail = (m) => Math.max(0, emEnd(m) - (m.duration || 0));
const emResultDuration = (m) => emSrcToOut(m, emEnd(m)) / (m.speed || 1);
function emRowsThrough(m) {
  let any = false;
  for (const r of m.audio || []) if (r.kind === "file" && !r.through) { r.through = true; any = true; }
  return any;
}
const emTrackRow = (m, title) => m.audio.find((r) => r.kind === "track" && r.title === title) || null;

const emHasDesktop = (s) => emRoleStream(s?.tracksAll || s?.tracks || [], "desktop", s) >= 0;
function emGameHidden(m, row, i) {
  if (!row || row.kind !== "track") return false;
  const isGame = row.title === "Game";
  // In a project each clip answers for itself: one with every program on its own track has no Desktop that holds them.
  const src = emIsProject(m) && (isGame || m.sources.some((s) => s.inDesktop?.includes(row.title))) ? m.sources[emSegSource(m, i)] : null;
  if (src && !emHasDesktop(src)) return false;
  const inDesktop = src ? src.inDesktop : m.inDesktop;
  if (!isGame) {
    if (!(Array.isArray(inDesktop) && inDesktop.includes(row.title))) return false;
    const d = emTrackRow(m, "Desktop");
    return !!d && !d.muted && (d.gains[i] ?? 1) > 0.005;
  }
  if (m.gameApart) return false;
  const d = emTrackRow(m, "Desktop");
  return !!d && !d.muted && (d.gains[i] ?? 1) > 0.005;
}

function emRowHint(m, row) {
  if (row && row.kind === "file") return "Plays on through every cut in the video";
  if (!row || row.kind !== "track") return "";
  if (row.role === "other" && row.title === "Other") return "Every program without a track of its own, and Windows' sounds";
  if (m.gameApart && row.title === "Game") return "Only the game's sound. The desktop sound of this clip does not hold it";
  if (m.gameApart && row.title === "Desktop") return "What the recorded output device played. The game played on another device and is on its own row";
  if (Array.isArray(m.inDesktop) && m.inDesktop.includes(row.title) && emTrackRow(m, "Desktop")) return "Only this program's sound. Desktop already includes it, so it is heard only where Desktop is muted";
  if (row.title === "Game" && emTrackRow(m, "Desktop")) return "Only the game's sound. Desktop already includes it, so Game is heard only where Desktop is muted";
  if (row.title === "Desktop" && emTrackRow(m, "Game")) return "Everything the PC played, the game included. Mute it and keep Game on to drop voice chat and music";
  return "";
}

function emGainAt(m, row, t) {
  if (row.muted || !emRowCovers(row, t, m)) return 0;
  const i = emSegmentAt(m, t);
  if (emGameHidden(m, row, i)) return 0;
  if (row.kind === "file") { const L = emLaneOf(m, row.lane); if (L && L.muted) return 0; return row.volume * (L ? L.volume : 1) * (row.gains[i] ?? 1); }
  if (emSegNoSound(m, i)) return 0;
  return row.volume * row.gains[i];
}

function emSetGain(m, id, i, gain) {
  const row = emRow(m, id);
  if (!row || i < 0 || i >= row.gains.length) return false;
  row.gains[i] = Math.min(EM_MAX_GAIN, Math.max(0, +gain || 0));
  return true;
}

function emIsSolo(m, id, i) {
  const row = emRow(m, id), T = m.audio.filter((r) => r.kind === "track");
  return !!row && row.kind === "track" && T.length > 1 && row.gains[i] > 0 && T.every((r) => r === row || r.gains[i] === 0);
}

function emSolo(m, id, i) {
  const row = emRow(m, id), T = m.audio.filter((r) => r.kind === "track");
  if (!row || row.kind !== "track" || i < 0 || i >= row.gains.length || T.length < 2) return false;
  const undo = emIsSolo(m, id, i);
  for (const r of T) if (r !== row) r.gains[i] = undo ? 1 : 0;
  if (!undo && row.gains[i] === 0) row.gains[i] = 1;
  return true;
}

function emAddFile(m, info, at = 0) {
  const n = m.audio.filter((r) => r.kind === "file").length + 1;
  const offset = Math.max(0, +at || 0);
  const room = emKeptDuration(m) - emSrcToOut(m, offset);
  const row = {
    id: emNewId("f"),
    kind: "file",
    path: info.path,
    title: info.title || `Audio ${n}`,
    volume: 1,
    muted: false,
    gains: m.removed.map(() => 1),
    offset,
    trimStart: 0,
    through: true,
    length: Math.max(EM_MIN_SEG, room >= EM_MIN_SEG ? Math.min(info.duration, room) : info.duration),
    fileDuration: info.duration,
  };
  m.audio.push(row);
  row.lane = emNewLane(m, row.title).id;
  return row;
}

function emRemoveRow(m, id) {
  const li = (m.lanes || []).findIndex((L) => L.id === id);
  if (li >= 0) { m.lanes.splice(li, 1); m.audio = m.audio.filter((r) => !(r.kind === "file" && r.lane === id)); emTidyGroups(m); return true; }
  const at = m.audio.findIndex((r) => r.id === id);
  if (at < 0) return false;
  const row = m.audio[at];
  m.audio.splice(at, 1);
  if (row.kind === "track") for (const c of m.audio) if (c.kind === "file" && c.lane === id) c.lane = emNewLane(m, row.title).id;
  if (row.kind === "file") emDropEmptyLanes(m);
  emTidyGroups(m);
  return true;
}
const emTracksGone = (m) => (m.tracks0 || []).filter((x) => !m.audio.some((r) => r.kind === "track" && r.index === x.index));

function emPlaceFile(m, id, change) {
  const row = emRow(m, id);
  if (!row || row.kind !== "file") return false;
  let { offset, trimStart, length } = { ...row, ...change };
  trimStart = Math.min(Math.max(0, trimStart), Math.max(0, row.fileDuration - EM_MIN_SEG));
  length = Math.min(Math.max(EM_MIN_SEG, length), row.fileDuration - trimStart);
  offset = Math.max(0, offset);
  Object.assign(row, { offset, trimStart, length });
  return true;
}

function emSlipFile(m, id, delta) {
  const row = emRow(m, id);
  if (!row || row.kind !== "file" || !Number.isFinite(delta)) return false;
  const lo = Number.isFinite(row.fileLo) ? row.fileLo : 0, hi = Math.max(lo, (Number.isFinite(row.fileHi) ? row.fileHi : row.fileDuration) - row.length);
  const next = Math.round(Math.min(hi, Math.max(lo, row.trimStart + delta)) * 1000) / 1000;
  if (Math.abs(next - row.trimStart) < 1e-9) return false;
  row.trimStart = next;
  return true;
}

let emIdSeq = 0;
const emNewId = (p) => `${p}${Date.now().toString(36)}${(emIdSeq++).toString(36)}`;
const emLaneOf = (m, id) => (id ? (m.lanes || []).find((L) => L.id === id) || m.audio.find((r) => r.kind === "track" && r.id === id) || null : null);
function emNewLane(m, title) {
  const L = { id: emNewId("L"), kind: "lane", title: String(title || ""), volume: 1, muted: false };
  (m.lanes ||= []).push(L);
  return L;
}
function emDropEmptyLanes(m) {
  if (!m.lanes) return;
  m.lanes = m.lanes.filter((L) => m.audio.some((r) => r.kind === "file" && r.lane === L.id));
}
function emNormLanes(m) {
  m.lanes = Array.isArray(m.lanes) ? m.lanes : [];
  for (const r of m.audio) {
    if (r.kind !== "file" || emLaneOf(m, r.lane)) continue;
    const L = emNewLane(m, r.title);
    L.volume = Number.isFinite(r.volume) ? r.volume : 1;
    L.muted = !!r.muted;
    r.volume = 1;
    r.muted = false;
    r.lane = L.id;
  }
  emDropEmptyLanes(m);
  emClipLevels(m);
}
function emClipLevels(m) {
  let any = false;
  for (const r of m.audio.slice()) {
    if (r.kind !== "file" || !Array.isArray(r.gains) || r.gains.every((g) => Math.abs(g - 1) < 0.005)) continue;
    const a = r.offset, b = emRowEnd(m, r);
    const segs = emSegments(m).filter((s) => !s.removed && s.end > a + EM_EPS && s.start < b - EM_EPS);
    const level = (s) => (Number.isFinite(r.gains[s.i]) ? r.gains[s.i] : 1);
    const parts = [{ row: r, g: segs.length ? level(segs[0]) : 1 }];
    let cur = r;
    for (let k = 1; k < segs.length; k++) {
      const g = level(segs[k]);
      if (Math.abs(g - parts[parts.length - 1].g) < 0.005) continue;
      if (!emSplitClip(m, cur.id, segs[k].start)) continue;
      cur = m.audio[m.audio.indexOf(cur) + 1];
      parts.push({ row: cur, g });
    }
    for (const p of parts) {
      const x = p.row;
      if (p.g <= 0.005) x.muted = true;
      else x.volume = Math.min(EM_MAX_GAIN, (Number.isFinite(x.volume) ? x.volume : 1) * p.g);
      x.gains = x.gains.map(() => 1);
    }
    any = true;
  }
  return any;
}
const emLanes = (m) => [
  ...m.audio.filter((r) => r.kind === "track").map((r) => ({ id: r.id, kind: "track", title: r.title, muted: !!r.muted, volume: r.volume })),
  ...(m.lanes || []).map((L) => ({ id: L.id, kind: "lane", title: L.title, muted: !!L.muted, volume: L.volume })),
];
const emClipFile = (r) => [Number.isFinite(r.fileLo) ? r.fileLo : 0, Number.isFinite(r.fileHi) ? r.fileHi : r.fileDuration];
function emClipList(m) {
  return m.audio.filter((r) => r.kind === "file").map((r) => {
    const [flo, fhi] = emClipFile(r), len = emRowEnd(m, r) - r.offset;
    return { id: r.id, lane: r.lane, at: r.offset, len, path: r.path, stream: r.stream || 0, title: r.title, group: r.group || null, lo: r.offset - (r.trimStart - flo), hi: r.offset + (fhi - r.trimStart) };
  });
}
function emMoveClip(m, id, to) {
  const r = emRow(m, id);
  if (!r || r.kind !== "file" || !to) return false;
  if (to.lane !== undefined && to.lane !== r.lane) {
    if (to.lane === "new") r.lane = emNewLane(m, r.title).id;
    else if (emLaneOf(m, to.lane)) r.lane = to.lane;
    else return false;
  }
  if (Number.isFinite(to.at)) r.offset = Math.max(0, to.at);
  emDropEmptyLanes(m);
  return true;
}
function emTrimClip(m, id, side, time) {
  const r = emRow(m, id);
  if (!r || r.kind !== "file" || !Number.isFinite(time)) return null;
  const [flo, fhi] = emClipFile(r), end = r.offset + r.length;
  if (side === "start") {
    const at = Math.max(0, r.offset - (r.trimStart - flo), Math.min(end - EM_MIN_SEG, time));
    r.trimStart += at - r.offset;
    r.length = end - at;
    r.offset = at;
  } else if (side === "end") r.length = Math.min(Math.max(fhi - r.trimStart, r.length), Math.max(EM_MIN_SEG, Math.min(fhi - r.trimStart, time - r.offset)));
  else return null;
  return { at: r.offset, len: r.length };
}
function emSplitClip(m, id, time) {
  const r = emRow(m, id);
  if (!r || r.kind !== "file" || time - r.offset < EM_MIN_SEG - EM_EPS || r.offset + r.length - time < EM_MIN_SEG - EM_EPS) return false;
  const d = time - r.offset, b = { ...r, id: emNewId("f"), gains: r.gains.slice(), offset: time, trimStart: r.trimStart + d, length: r.length - d };
  r.length = d;
  m.audio.splice(m.audio.indexOf(r) + 1, 0, b);
  return true;
}
function emRemoveClip(m, id) {
  const i = m.audio.findIndex((r) => r.id === id && r.kind === "file");
  if (i < 0) return false;
  m.audio.splice(i, 1);
  emDropEmptyLanes(m);
  emTidyGroups(m);
  return true;
}
const emSegNoSound = (m, i) => !!m.parts && !!m.parts[emPartAt(m, emSegments(m)[i] ? (emSegments(m)[i].start + emSegments(m)[i].end) / 2 : -1)]?.noSound;
function emTidyGroups(m) {
  const n = new Map(), all = [...(m.parts || []), ...m.audio.filter((r) => r.kind === "file")];
  for (const x of all) if (x.group) n.set(x.group, (n.get(x.group) || 0) + 1);
  for (const x of all) if (x.group && n.get(x.group) < 2) delete x.group;
}
function emItemOf(m, it) {
  if (!it) return null;
  if (it.clip || (it.row && it.row !== "video")) { const r = emRow(m, it.clip || it.row); return r && r.kind === "file" ? { row: r } : null; }
  if (it.row === "video" && Number.isInteger(it.seg)) {
    const s = emSegments(m)[it.seg];
    if (!s) return null;
    emEnsureParts(m);
    const p = m.parts[emPartAt(m, (s.start + s.end) / 2)];
    return p && !p.gap ? { part: p } : null;
  }
  return null;
}
function emUngroup(m, sels) {
  emPiecify(m);
  const made = [];
  const segs = emSegments(m);
  const pieces = new Set();
  for (const s of sels || []) {
    const x = emItemOf(m, s.row === "video" ? s : { clip: s.row });
    if (x?.row) { delete x.row.group; continue; }
    if (s.row && s.row !== "video") {
      const sg = segs[s.seg];
      if (!sg) continue;
      const y = emItemOf(m, { row: "video", seg: s.seg });
      if (y?.part) pieces.add(y.part);
    } else if (x?.part) pieces.add(x.part);
  }
  for (const part of pieces) {
    delete part.group;
    if (part.noSound || part.freeze || emPartSp(part) !== 1 || emHasVel(part)) continue;
    const P = emParts(m).find((q) => m.parts[q.i] === part);
    if (!P) continue;
    const i = emSegmentAt(m, P.at + P.len / 2);
    const lim = emLimits(m, P.src, P.len);
    for (const row of m.audio.filter((r) => r.kind === "track")) {
      if (row.muted || !(row.volume > 0.005) || !((row.gains[i] ?? 1) > 0.005) || emGameHidden(m, row, i)) continue;
      const own = emOverOk(part.over) && Number.isInteger(part.over[row.title]) ? part.over[row.title] : null;
      let path = m.clipPath || "", stream = own ?? row.index, trim = P.src, fileDur = emKeepSource(m), flo = lim.lo, fhi = lim.hi, clip = "";
      if (Array.isArray(m.sources) && m.sources.length) {
        const k = emSourceAt(m.sources, P.src + P.len / 2), src = m.sources[k];
        const st = own ?? (row.role ? emRowStream(src, row) : -1);
        const tr = row.role ? (st >= 0 ? { index: st } : null) : (src?.tracks || []).find((x) => (x.title || `Track ${x.index + 1}`) === row.title);
        if (!src || src.missing || !tr) continue;
        path = src.path; stream = tr.index; trim = P.src - src.start; fileDur = src.duration; flo = 0; fhi = src.duration; clip = src.clip || "";
      }
      const r = { id: emNewId("f"), kind: "file", path, stream, clip, title: row.title, volume: row.gains[i] ?? 1, muted: false, gains: m.removed.map(() => 1),
        offset: P.at, trimStart: trim, length: P.len, through: true, fileDuration: fileDur, fileLo: flo, fileHi: fhi, lane: row.id };
      m.audio.push(r);
      made.push(r.id);
    }
    part.noSound = true;
  }
  emTidyGroups(m);
  return made;
}
function emGroup(m, items) {
  emPiecify(m);
  const things = [], hadParts = !!m.parts;
  for (const it of items || []) { const x = emItemOf(m, it); const o = x?.part || x?.row; if (o && !things.includes(o)) things.push(o); }
  if (things.length < 2) { if (!hadParts) m.parts = null; return null; }
  const id = emNewId("g");
  for (const o of things) o.group = id;
  emTidyGroups(m);
  return id;
}
function emGroupOf(m, item) {
  const x = emItemOf(m, item), o = x?.part || x?.row;
  if (!o) return [];
  if (!o.group) return [x.part ? { row: "video", seg: item.seg } : { clip: o.id }];
  const out = [];
  emParts(m).forEach((p) => { if (m.parts[p.i].group === o.group) out.push({ row: "video", seg: emSegmentAt(m, p.at + p.len / 2) }); });
  for (const r of m.audio) if (r.kind === "file" && r.group === o.group) out.push({ clip: r.id });
  return out;
}

const EM_OV_MIN = 0.1;
function emMoveOverlay(o, dt) {
  if (!o || !Number.isFinite(dt)) return 0;
  const d = Math.max(dt, -o.from);
  if (Math.abs(d) < 1e-9) return 0;
  o.from += d;
  o.to += d;
  if (Array.isArray(o.keys)) for (const k of o.keys) if (k && Number.isFinite(k.t)) k.t += d;
  return d;
}
function emMoveOverlays(m, ids, dt, maxStart = Infinity) {
  const want = new Set(ids || []), L = (m?.overlays || []).filter((o) => o && want.has(o.id) && Number.isFinite(o.from) && Number.isFinite(o.to));
  if (!L.length || !Number.isFinite(dt)) return 0;
  const lo = -Math.min(...L.map((o) => o.from)), hi = Number.isFinite(maxStart) ? Math.max(0, maxStart - Math.max(...L.map((o) => o.from))) : Infinity;
  const d = Math.min(hi, Math.max(lo, dt));
  if (Math.abs(d) < 1e-9) return 0;
  for (const o of L) emMoveOverlay(o, d);
  return d;
}
const emOvMaxLen = (o) => (Number.isFinite(o?.mlen) && !o.loop ? Math.max(EM_OV_MIN, o.mlen - (Number.isFinite(o.off) ? o.off : 0)) : Infinity);
function emTrimOverlay(o, side, at) {
  if (!o || !Number.isFinite(at)) return false;
  const f0 = o.from, t0 = o.to, off = Number.isFinite(o.off) ? o.off : null;
  if (side === "left") {
    let from = Math.max(0, Math.min(at, o.to - EM_OV_MIN));
    if (off !== null && off + (from - f0) < 0) from = f0 - off;
    o.from = from;
    if (off !== null) o.off = Math.max(0, Math.round((off + (from - f0)) * 1000) / 1000);
  } else if (side === "right") {
    o.to = Math.min(Math.max(at, o.from + EM_OV_MIN), o.from + emOvMaxLen(o));
  } else return false;
  return Math.abs(o.from - f0) > 1e-9 || Math.abs(o.to - t0) > 1e-9;
}

const emAudioUntouched = (m) => !emTracksGone(m).length && !(m.parts || []).some((p) => p.noSound || p.af) && m.audio.every((r) => r.kind === "track" && !r.muted && Math.abs(r.volume - 1) < 0.005 && r.gains.every((g, i) => m.removed[i] || Math.abs(g - 1) < 0.005));
const emIsPlainCut = (m) => !emHasLayers(m) && !m.canvas && !emRotOn(m) && emKept(m).length === 1 &&(!m.parts || emSrcSpans(m, emKept(m)[0].start, emKept(m)[0].end).length === 1) && Math.abs(m.speed - 1) < 0.005 && emPieces(m).every((p) => !p.blank && emSameColor(p.color)) && emAudioUntouched(m);
function emChanged(m) {
  if (!emIsPlainCut(m) || m.removed.some((r) => r)) return true;
  if (!m.parts) return false;
  const k = emKept(m)[0], x = k ? emSrcSpans(m, k.start, k.end)[0] : null;
  if (!x || !Number.isFinite(m.source)) return true;
  return x.src > 0.0005 || x.src + x.len * (x.speed || 1) < m.source - 0.0005;
}

const emRound = (x) => Math.round(x * 1000) / 1000;

const EM_ROLE_TITLES = {
  desktop: ["Desktop", "Desktop audio", "All PC Audio", "PC Audio", "System", "System Audio", "Computer", "Game + Desktop"],
  mic: ["Microphone", "Mic", "Mic audio", "Voice", "Input"],
  game: ["Game", "Game audio"],
  mix: ["Mix", "All Audio", "Master", "Full Mix"],
};
const EM_ROLES = [["desktop", "Desktop"], ["mic", "Mic"], ["game", "Game"], ["clip", "Clip audio"]];
const emRoleKey = (title) => String(title ?? "").toLowerCase().replace(/[\s_\-]+/g, "");
const EM_ROLE_KEYS = Object.entries(EM_ROLE_TITLES).map(([role, list]) => [role, new Set(list.map(emRoleKey))]);
function emTrackRole(title) {
  const k = emRoleKey(title);
  for (const [role, keys] of EM_ROLE_KEYS) if (keys.has(k)) return role;
  return "";
}
const emRoleOfName = (title) => (EM_ROLES.find((r) => r[1] === title) || [""])[0];
let emKnownGames = new Set();
const emGameKey = (s) => String(s ?? "").toLowerCase().replace(/\s+audio\s*$/, "").replace(/\s+/g, " ").trim();
function emSetKnownGames(list) { emKnownGames = new Set((Array.isArray(list) ? list : []).map(emGameKey).filter((x) => x && x !== "desktop")); }
const emUntitled = (title) => { const s = String(title ?? "").trim(); return !s || /^track\s*\d+$/i.test(s); };
function emTrackRoleIn(x, game) {
  const r = emTrackRole(x?.title);
  if (r) return r;
  const k = emGameKey(x?.title);
  return k && ((game && k === emGameKey(game)) || emKnownGames.has(k)) ? "game" : "";
}
function emRoleStream(tracks, role, opt) {
  const game = opt?.game || "";
  const L = (Array.isArray(tracks) ? tracks : []).filter((x) => x && Number.isFinite(+x.index)).slice().sort((a, b) => a.index - b.index);
  if (role === "game") { const real = L.find((x) => emTrackRole(x.title) === "game") || L.find((x) => emTrackRoleIn(x, game) === "game"); return real ? +real.index : -1; }
  const find = (r) => L.find((x) => emTrackRoleIn(x, game) === r);
  if (role === "desktop" || role === "mic") { const x = find(role); return x ? +x.index : -1; }
  const hasRoles = !!(find("desktop") || find("mic") || find("game"));
  const clipSt = hasRoles ? -1 : (find("mix") ? +find("mix").index : L.length ? +L[0].index : -1);
  if (role === "clip") return clipSt;
  if (role === "other") {
    const used = new Set(["desktop", "mic", "game"].map((r) => emRoleStream(L, r, opt)).concat([clipSt]));
    const x = L.find((y) => !used.has(+y.index) && !emUntitled(y.title) && emTrackRoleIn(y, game) !== "mix" && emRoleKey(y.title) === emRoleKey(opt?.title));
    return x ? +x.index : -1;
  }
  return -1;
}
function emOtherTitles(tracks, game) {
  const L = (Array.isArray(tracks) ? tracks : []).filter((x) => x && Number.isFinite(+x.index));
  return L.filter((x) => emRoleStream(L, "other", { game, title: x.title }) === +x.index).sort((a, b) => a.index - b.index).map((x) => x.title);
}
const emRowStream = (s, row) => emRoleStream(s?.tracksAll || s?.tracks || [], row?.role || emRoleOfName(row?.title) || "other", { game: s?.game || "", title: row?.title });
function emRoleRows(sources) {
  const S = (Array.isArray(sources) ? sources : []).map((s) => ({ clip: String(s?.clip ?? s?.id ?? ""), tracks: s?.tracksAll || s?.tracks || [], game: s?.game || "" }));
  const rows = EM_ROLES.filter(([role]) => S.some((s) => emRoleStream(s.tracks, role, s) >= 0)).map(([role, title]) => ({ role, title }));
  const taken = new Set(rows.map((r) => emRoleKey(r.title)));
  for (const s of S) for (const title of emOtherTitles(s.tracks, s.game)) { const k = emRoleKey(title); if (!taken.has(k)) { taken.add(k); rows.push({ role: "other", title }); } }
  return { rows, map: S.map((s) => ({ clip: s.clip, streams: rows.map((r) => emRoleStream(s.tracks, r.role, { game: s.game, title: r.title })) })) };
}
const emRowsMode = (m) => (m && m.rowsMode === "roles" ? "roles" : "titles");
const emOverOk = (o) => !!o && typeof o === "object" && !Array.isArray(o) && Object.values(o).every((x) => Number.isInteger(x) && x >= 0);
function emRoleTrackRows(tracks, n, game) {
  const L = Array.isArray(tracks) ? tracks : [];
  const out = [];
  const roles = [...EM_ROLES.map((r) => [r[0], ""]), ...emOtherTitles(L, game).map((title) => ["other", title])];
  for (const [role, title] of roles) {
    const s = emRoleStream(L, role, { game, title });
    const x = s >= 0 ? L.find((y) => +y.index === s) : null;
    if (x) out.push({ id: `t${x.index}`, kind: "track", index: x.index, title: x.title || `Track ${x.index + 1}`, path: x.path || "", volume: 1, muted: false, gains: Array(n).fill(1), role });
  }
  return out;
}
function emNewRoles(duration, tracks, game) {
  const m = emNew(duration, []);
  m.clipGame = game || "";
  m.audio = emRoleTrackRows(tracks, m.removed.length, m.clipGame);
  m.tracks0 = m.audio.map((r) => ({ index: r.index, title: r.title }));
  m.tracksAll = (Array.isArray(tracks) ? tracks : []).map((x) => ({ index: x.index, title: x.title, path: x.path || "" }));
  m.rowsMode = "roles";
  return m;
}
const emRowSources = (m) => (Array.isArray(m.sources) && m.sources.length ? m.sources : [{ clip: m.clipId || "", start: 0, duration: Number.isFinite(m.source) ? m.source : m.duration, tracksAll: m.tracksAll || [], game: m.clipGame || "" }]);
const emIsProject = (m) => Array.isArray(m.sources) && m.sources.length > 0;
function emSegSource(m, i) {
  const s = emSegments(m)[i];
  if (!s || emSegIsGap(m, i)) return -1;
  if (!emIsProject(m)) return 0;
  return emSourceAt(m.sources, emToSrc(m, (s.start + s.end) / 2));
}
const emRowLevel = (r, i) => (!r || r.muted ? 0 : r.volume * (r.gains[i] ?? 1));
function emTitleRowOf(m, S, stream) {
  if (!emIsProject(m)) return m.audio.find((r) => r.kind === "track" && r.index === stream) || null;
  const tr = (S.tracksAll || S.tracks || []).find((x) => +x.index === stream);
  const title = tr ? tr.title || `Track ${tr.index + 1}` : null;
  return title ? m.audio.find((r) => r.kind === "track" && r.title === title) || null : null;
}
function emPartOfSeg(m, i) {
  const s = emSegments(m)[i];
  if (!s) return null;
  emEnsureParts(m);
  return m.parts[emPartAt(m, (s.start + s.end) / 2)] || null;
}
function emRelane(m, oldRows, newRows) {
  for (const r of m.audio) {
    if (r.kind !== "file") continue;
    const old = oldRows.find((x) => x.id === r.lane);
    if (!old) continue;
    const role = old.role || emTrackRole(old.title) || "";
    const to = newRows.find((x) => emRoleKey(x.title) === emRoleKey(old.title)) || (role ? newRows.find((x) => (x.role || emTrackRole(x.title)) === role) : null) || newRows.find((x) => x.role === "clip") || newRows[0];
    if (to) r.lane = to.id;
  }
}
function emSimplifyRows(m) {
  if (emRowsMode(m) === "roles") return null;
  const S = emRowSources(m);
  if (S.some((s) => !s.missing && !Array.isArray(s.tracksAll || s.tracks))) return null;
  emPiecify(m);
  if (!m.rowsMode && !Array.isArray(m.tracks0Base)) m.tracks0Base = m.tracks0;
  const oldRows = m.audio.filter((r) => r.kind === "track");
  const { rows } = emRoleRows(S.map((s) => (s.missing ? { ...s, tracksAll: [] } : s)));
  const n = m.removed.length, project = emIsProject(m);
  const made = rows.map((x, k) => {
    const st = project ? -1 : emRowStream(S[0], x);
    const tr = project ? null : (S[0].tracksAll || []).find((y) => +y.index === st);
    return project ? { id: `t${k}`, kind: "track", index: k, title: x.title, path: "", volume: 1, muted: false, gains: Array(n).fill(1), role: x.role }
      : { id: `t${st}`, kind: "track", index: st, title: tr?.title || x.title, path: tr?.path || oldRows.find((r) => r.index === st)?.path || "", volume: 1, muted: false, gains: Array(n).fill(1), role: x.role };
  });
  const used = new Set(m.audio.filter((r) => r.kind !== "track").map((r) => r.id));
  for (const r of made) { let id = r.id, j = 1; while (used.has(id)) id = `${r.id}_${j++}`; r.id = id; used.add(id); }
  let mixesDropped = false, kept = 0;
  const over = [];
  for (let i = 0; i < n; i++) {
    const k = emSegSource(m, i);
    if (k < 0) continue;
    const src = S[k], tracks = src.tracksAll || src.tracks || [];
    const lvl = (stream) => (stream >= 0 ? Math.min(EM_MAX_GAIN, emRowLevel(emTitleRowOf(m, src, stream), i)) : 0);
    for (const r of made.filter((x) => x.role === "other")) { const st = emRowStream(src, r); if (st >= 0) r.gains[i] = lvl(st); }
    const own = made.filter((r) => r.role !== "clip" && r.role !== "other").map((r) => ({ r, st: emRowStream(src, r) })).filter((x) => x.st >= 0);
    for (const x of own) x.r.gains[i] = lvl(x.st);
    if (own.length) {
      const mix = tracks.find((t) => emTrackRole(t.title) === "mix"), ml = mix ? lvl(+mix.index) : 0;
      const heard = own.some((x) => x.r.gains[i] > 0.005);
      if (ml > 0.005 && heard) mixesDropped = true;
      if (ml > 0.005 && !heard) { own[0].r.gains[i] = ml; over.push([i, own[0].r.title, +mix.index]); kept++; }
    } else {
      const row = made.find((r) => r.role === "clip"), st = emRowStream(src, { role: "clip" });
      if (!row || st < 0) continue;
      row.gains[i] = lvl(st);
      if (row.gains[i] <= 0.005) {
        const mine = new Set(made.filter((x) => x.role === "other").map((x) => emRowStream(src, x)));
        const other = tracks.slice().sort((a, b) => a.index - b.index).find((t) => +t.index !== st && !mine.has(+t.index) && lvl(+t.index) > 0.005);
        if (other) { row.gains[i] = lvl(+other.index); over.push([i, row.title, +other.index]); kept++; }
      }
    }
  }
  const before = oldRows.length;
  emRelane(m, oldRows, made);
  m.audio = [...made, ...m.audio.filter((r) => r.kind !== "track")];
  m.tracks0 = made.map((r) => ({ index: r.index, title: r.title }));
  if (project) m.trackTitles = made.map((r) => r.title);
  m.rowsMode = "roles";
  for (const [i, title, stream] of over) { const p = emPartOfSeg(m, i); if (p) p.over = { ...(p.over || {}), [title]: stream }; }
  return { before, after: made.length, mixesDropped, kept };
}
function emEveryTrack(m) {
  if (emRowsMode(m) !== "roles") return null;
  const S = emRowSources(m);
  if (S.some((s) => !s.missing && !Array.isArray(s.tracksAll || s.tracks))) return null;
  emPiecify(m);
  const oldRows = m.audio.filter((r) => r.kind === "track"), n = m.removed.length, project = emIsProject(m);
  let made;
  if (project) {
    const titles = emTrackTitles(S.map((s) => emShownTracks(s.tracksAll || s.tracks || [])));
    made = titles.map((title, k) => ({ id: `t${k}`, kind: "track", index: k, title, path: "", volume: 1, muted: false, gains: Array(n).fill(0) }));
  } else {
    made = emShownTracks(S[0].tracksAll || []).map((x) => ({ id: `t${x.index}`, kind: "track", index: x.index, title: x.title || `Track ${x.index + 1}`, path: x.path || "", volume: 1, muted: false, gains: Array(n).fill(0) }));
  }
  const used = new Set(m.audio.filter((r) => r.kind !== "track").map((r) => r.id));
  for (const r of made) { let id = r.id, j = 1; while (used.has(id)) id = `${r.id}_${j++}`; r.id = id; used.add(id); }
  const titleOf = (tracks, st) => { const x = tracks.find((y) => +y.index === st); return x ? x.title || `Track ${x.index + 1}` : null; };
  for (let i = 0; i < n; i++) {
    const k = emSegSource(m, i);
    if (k < 0) { for (const r of made) r.gains[i] = 1; continue; }
    const tracks = S[k].tracksAll || S[k].tracks || [], part = emPartOfSegNoMake(m, i);
    for (const r of oldRows) {
      if (!r.role) continue;
      const st = part?.over && Number.isInteger(part.over[r.title]) ? part.over[r.title] : project ? emRowStream(S[k], r) : r.index;
      if (st < 0) continue;
      const to = project ? made.find((x) => x.title === titleOf(tracks, st)) : made.find((x) => x.index === st);
      if (to) to.gains[i] = Math.min(EM_MAX_GAIN, emRowLevel(r, i));
    }
  }
  emRelane(m, oldRows, made);
  m.audio = [...made, ...m.audio.filter((r) => r.kind !== "track")];
  m.tracks0 = made.map((r) => ({ index: r.index, title: r.title }));
  if (project) m.trackTitles = made.map((r) => r.title);
  for (const p of m.parts || []) delete p.over;
  m.rowsMode = "titles";
  return { before: oldRows.length, after: made.length };
}
function emRowsAreShown(m) {
  if (!Array.isArray(m.tracksAll) || !m.tracksAll.length) return true;
  const shown = emShownTracks(m.tracksAll).map((x) => +x.index).sort((a, b) => a - b).join(",");
  const rows = m.audio.filter((r) => r.kind === "track").map((r) => +r.index).sort((a, b) => a - b).join(",");
  return shown === rows && !(m.parts || []).some((p) => emOverOk(p.over));
}
const emPartOfSegNoMake =(m, i) => { const s = emSegments(m)[i]; return s && m.parts ? m.parts[emPartAt(m, (s.start + s.end) / 2)] || null : null; };
function emRowOpts(m) {
  if (emRowsMode(m) !== "roles") return {};
  const out = {}, project = emIsProject(m);
  if (project) {
    const titles = Array.isArray(m.trackTitles) ? m.trackTitles : [];
    out.track_map = m.sources.map((s) => ({ clip: String(s.clip ?? ""), streams: titles.map((title) => {
      const row = m.audio.find((r) => r.kind === "track" && r.title === title);
      return s.missing ? -1 : emRowStream(s, row || { title, role: emRoleOfName(title) || "other" });
    }) }));
  }
  const over = [];
  for (const p of emParts(m)) {
    const part = m.parts[p.i];
    if (p.gap || !emOverOk(part?.over)) continue;
    for (const [title, stream] of Object.entries(part.over)) {
      const row = m.audio.find((r) => r.kind === "track" && r.title === title);
      if (!row) continue;
      for (const x of emSrcSpans(m, p.at, p.end)) if (!x.gap) over.push({ row: row.index, start: emRound(x.src), end: emRound(x.src + x.len * (x.speed || 1)), stream });
    }
  }
  if (over.length) out.track_over = over;
  return out;
}

function emToOpts(m) {
  const segs = emSegments(m);
  const pieces = emPieces(m);
  const pics = m.parts ? pieces.filter((p) => emSrcSpans(m, p.start, p.end).some((x) => !x.gap || x.still !== undefined)) : pieces;
  const uniform = pics.every((p) => emSameColor(p.color, pics[0].color));
  const srcGapOf = (a, b) => (m.parts ? emSrcSpans(m, a, b).map((x) => (x.gap ? { gap: x.len, ...(x.still !== undefined ? { still: x.still } : {}) } : { start: x.src, end: x.src + x.len * (x.speed || 1), ...(x.speed || x.vel ? { speed: x.speed || 1 } : {}) })) : [{ start: a, end: b }]);
  const srcOf = (a, b) => srcGapOf(a, b).filter((x) => !x.gap);
  const gainOf = (r, i) => (emGameHidden(m, r, i) || (r.kind === "track" && emSegNoSound(m, i)) ? 0 : r.gains[i]);
  const laneVol = (r) => (r.kind === "file" ? emLaneOf(m, r.lane)?.volume ?? 1 : 1), laneMuted = (r) => r.kind === "file" && !!emLaneOf(m, r.lane)?.muted;
  const regionsOf = (r) => segs.filter((s) => !s.removed && Math.abs(gainOf(r, s.i) - 1) >= 0.005)
    .flatMap((s) => srcOf(s.start, s.end).map((x) => ({ start: emRound(x.start), end: emRound(x.end), gain: emRound(gainOf(r, s.i)) })));
  const entries = (r) => {
    const e = {
      source: r.kind,
      index: r.kind === "track" ? r.index : 0,
      path: r.kind === "file" ? r.path : "",
      ...(r.kind === "file" && r.stream > 0 ? { stream: r.stream } : {}),
      offset: r.kind === "file" ? emRound(r.offset) : 0,
      trim_start: r.kind === "file" ? emRound(r.trimStart) : 0,
      length: r.kind === "file" ? emRound(r.length) : 0,
      volume: emRound(r.volume * laneVol(r)),
      regions: regionsOf(r),
    };
    if (r.kind === "track" && m.parts) {
      const tf = [];
      for (const p of emParts(m)) {
        const part = m.parts[p.i];
        if (p.gap || !part || part.noSound || !part.af || !part.af[r.title]) continue;
        const f = emTrackFade(part, r.title, p.len), at = (rel) => emRound(emPartSrcAt(part, rel));
        if (f.fi > 0 && at(f.fi) > at(0)) tf.push({ start: at(0), end: at(f.fi), from: 0, to: 1 });
        if (f.fo > 0 && at(p.len) > at(p.len - f.fo)) tf.push({ start: at(p.len - f.fo), end: at(p.len), from: 1, to: 0 });
      }
      if (tf.length) e.fades = tf.slice(0, 200);
    }
    const fd = r.kind === "file" ? emFadePair(r.fin, r.fout, r.length) : { fi: 0, fo: 0 };
    const ramps = (d) => [
      ...(fd.fi > 0 ? [{ start: emRound(r.offset + d), end: emRound(r.offset + fd.fi + d), from: 0, to: 1 }] : []),
      ...(fd.fo > 0 ? [{ start: emRound(r.offset + r.length - fd.fo + d), end: emRound(r.offset + r.length + d), from: 1, to: 0 }] : []),
    ];
    const withRamps = (x, d) => (fd.fi > 0 || fd.fo > 0 ? { ...x, ramps: ramps(d) } : x);
    if (r.kind === "file") {
      const k0 = emSrcToOut(m, r.offset);
      return [withRamps({ ...e, through: true, offset: emRound(k0), length: emRound(Math.max(0, r.length)),
        regions: segs.filter((s) => !s.removed && Math.abs(gainOf(r, s.i) - 1) >= 0.005).map((s) => ({ start: emRound(emSrcToOut(m, s.start)), end: emRound(emSrcToOut(m, s.end)), gain: emRound(gainOf(r, s.i)) })) }, k0 - r.offset)];
    }
    return [withRamps(e, 0)];
  };
  const asRecorded = emAudioUntouched(m) && (emRowsMode(m) !== "roles" || (!emIsProject(m) && emRowsAreShown(m)));
  const audio = asRecorded
    ? []
    : m.audio.filter((r) => !r.muted && !laneMuted(r) && r.volume * laneVol(r) > 0.005 && segs.some((s) => !s.removed && gainOf(r, s.i) > 0.005)).flatMap(entries);
  const segments = [];
  for (const p of pieces) for (const x of srcGapOf(p.start, p.end)) {
    if (x.still !== undefined) {
      segments.push({ gap: emRound(x.gap), still: Math.round(x.still * 1e6) / 1e6, ...(uniform ? {} : { color: emColorOut(p.color) }), ...(p.blank ? { blank: true } : {}) });
    } else if (x.gap) {
      const last = segments[segments.length - 1];
      if (last && last.gap !== undefined && last.still === undefined) last.gap = emRound(last.gap + x.gap);
      else segments.push({ gap: emRound(x.gap) });
    } else {
      const rs = x.speed ? (v) => Math.round(v * 1e6) / 1e6 : emRound;
      segments.push({ start: rs(x.start), end: rs(x.end), ...(uniform ? {} : { color: emColorOut(p.color) }), ...(p.blank ? { blank: true } : {}), ...(x.speed ? { speed: x.speed } : {}) });
    }
  }
  const ranges = segments.filter((s) => s.gap === undefined);
  const ordered = segments.length !== ranges.length || ranges.some((s, i) => i > 0 && s.start < ranges[i - 1].end - 0.0005);
  const tail = emRound(emTail(m) / (m.speed || 1));
  return {
    ...(tail > 0 ? { tail } : {}),
    ...(Array.isArray(m.trackTitles) ? { track_titles: m.trackTitles.slice() } : {}),
    start: 0,
    end: 0,
    speed: m.speed,
    color: emColorOut(uniform && pics.length ? pics[0].color : emNoColor()),
    tracks: !audio.length && !asRecorded ? [{ index: 0, volume: 0 }] : [],
    segments,
    ...(ordered ? { ordered: true } : {}),
    audio,
    ...emLayerOpts(m),
    ...emRowOpts(m),
    ...(m.canvas ? { canvas: emCanvasOpts(m.canvas) } : {}),
    ...(emRotOn(m) ? { rotation: { deg: emRotNorm(m.rotation.deg), fill: !!m.rotation.fill } } : {}),
    ...(m.canvas && m.canvas.pieces.some((p) => Array.isArray(p.keys) && p.keys.length) && typeof kfPieceTrack === "function"
      ? { canvas_tracks: m.canvas.pieces.map((p) => (Array.isArray(p.keys) && p.keys.length ? kfPieceTrack(m, p) : [])) } : {}),
  };
}

function emOutRange(m, from, to) {
  const sp = m.speed || 1, E = emEnd(m);
  const a = emSrcToOut(m, Math.max(0, Math.min(E, +from || 0))) / sp;
  const b = emSrcToOut(m, Math.max(0, Math.min(E, +to || 0))) / sp;
  return b - a > 0.001 ? { from: emRound(a), to: emRound(b) } : null;
}
function emLayerOpts(m) {
  const out = {}, r4 = (x) => Math.round(x * 10000) / 10000, total = emOutDuration(m);
  const blurs = (m.overlays || []).filter((o) => o.kind === "blur").map((o) => {
    const r = emOutRange(m, o.from, o.to);
    const track = r && Array.isArray(o.keys) && o.keys.length && typeof kfOvTrack === "function" ? kfOvTrack(m, o) : null;
    return r && { x: r4(o.x), y: r4(o.y), w: r4(o.w), h: r4(o.h), from: r.from, to: r.to, strength: r4(o.strength), ...(track && track.length ? { track } : {}),
      ...(o.round > 0 ? { round: r4(o.round) } : {}), ...(o.soft > 0 ? { soft: r4(o.soft) } : {}) };
  }).filter(Boolean);
  if (blurs.length) out.blurs = blurs;
  if (m.fadeIn > 0) out.fade_in = emRound(Math.min(m.fadeIn, total / 2));
  if (m.fadeOut > 0) out.fade_out = emRound(Math.min(m.fadeOut, total / 2));
  const sp = m.speed || 1, cf = [];
  for (const p of m.parts ? emParts(m) : []) {
    if (p.gap || !(p.fin > 0 || p.fout > 0)) continue;
    const o = emOutRange(m, p.at, p.end), f = emFadePair(p.fin, p.fout, p.len);
    if (o && (f.fi > 0 || f.fo > 0)) cf.push({ from: o.from, to: o.to, fade_in: emRound(Math.min(f.fi / sp, o.to - o.from)), fade_out: emRound(Math.min(f.fo / sp, o.to - o.from)) });
  }
  if (cf.length) out.clip_fades = cf.slice(0, 400);
  if (typeof fxExportOpts === "function") Object.assign(out, fxExportOpts(m));
  return out;
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { EM_MIN_SEG, EM_MAX_GAIN, EM_EPS, emNew, emSegments, emSegmentAt, emSnapshot, emUndo, emRedo, emSplit, emJoin, emMoveCut, emSetRemoved, emTrimBounds, emSetTrimStart, emSetTrimEnd, emKept, emKeptDuration, emOutDuration, emSrcToOut, emOutToSrc, emPlayable, EM_COLOR_KEYS, emNoColor, emSameColor, emColorAt, emBlankAt, emSetColor, emSetBlank, emPieces, EM_MARK_GAP, EM_MARK_BACK, emAddMark, emRemoveMark, emSetMarks, emMoveMark, emRenameMark, emMarkName, emMarkList, emMarksNamed, emMarkNear, emNextMark, emPrevMark, emRow, emRowCovers, emTrackRow, emGameHidden, emRowHint, emGainAt, emSetGain, emIsSolo, emSolo, emAddFile, emRemoveRow, emPlaceFile, emAudioUntouched, emIsPlainCut, emChanged, emToOpts, emRotOk, emRotNorm, emRotSplit, emRotOn, emRotSize, emRotZoom,
    emSetParts, emParts, emPartAt, emToSrc, emFromSrc, emSrcSpans, emMovePart, emCutLocked, emLockedTimes, emState, emRestore,
    emAddParts, emNewParts, emStateSave, emStateOk, emStateLoad, EM_STATE_V, emTrimPeek,
    emSourceAt, emProjToFile, emShownTracks, emTrackTitles, emJoinPeaks,
    emPieceList, emPieceAt, emSplitAt, emRemovePiece, emTrimPiece, emPieceToItem, emPiecify, emNeedsPieces, emClipBounds, emLimits,
    emHasGaps, emGapAt, emSegIsGap, emKeepSource, emEnsureParts, emSplitPartAt, emPlacePart, emPutBeside, emCloseGap, emCloseGaps, emSetGapLen, emInsertGap, emLiftSeg, emSplitOverlay, emKeyAt, emGroups, emNormGroups, emLayGroups,
    emGapStats, EM_FREEZE_LEN, EM_FREEZE_MAX, emFreezePart, emFreezeAt, emFreezeSrc, emInsertFreeze, emSetFreezeLen,
    EM_SPEED_MIN, EM_SPEED_MAX, emPartSp, emFootLen, emSetPieceSpeed, emPieceSpeed, emClipLevels,
    emHasVel, emVelClean, emVelAt, emVelSteps, emPartSteps, emVelFit, emVelSrcExact, emPartSrcAt, emPartRelAt, emPartRate, emPartCut, emSetPieceVel, emFadePair, emFadeLevel, emPieceFadeAt, emSetPieceFade, emSetRowFade, emRowFadeAt, emAfClean, emTrackFade, emSetTrackFade, emTrackFadeAt,
    EM_ROLE_TITLES, EM_ROLES, emTrackRole, emRoleOfName, emTrackRoleIn, emSetKnownGames, emUntitled, emOtherTitles, emRowStream, emRoleStream, emRoleRows, emRowsMode, emNewRoles, emRoleTrackRows, emSimplifyRows, emEveryTrack, emRowOpts, emRowsAreShown, emOverOk,
    emUngroup, emGroup, emGroupOf, emClipList, emMoveClip, emTrimClip, emSplitClip, emRemoveClip, emLanes, emLaneOf, emNewLane, emNormLanes, emDropEmptyLanes, emSegNoSound, emTidyGroups,
    emRowEnd, emRowFileAt, emEnd, emTail, emResultDuration, emRowsThrough, emSlipFile, emMoveOverlay, emMoveOverlays, emTrimOverlay, emOvMaxLen, EM_OV_MIN, emTracksGone, emRemoveRow, emHasLayers, emOutRange, emLayerOpts, emOverlayOk, EM_OVERLAY_KINDS, emCanvasOk, emCanvasOpts,
    EM_CLIP_V, emClipOrigin, emClipCopy, emClipOk, emClipCount, emClipSrcIn, emClipNeeds, emClipMovePart, emInsertPieces, emClipPaste, emAddSources };
}
