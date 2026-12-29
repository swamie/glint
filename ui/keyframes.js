"use strict";

const KF_MAX = 200;
const KF_STEP = 1 / 15;
const KF_STEPS_MAX = 12;
const KF_UNIFORM = ["text", "pen", "line", "arrow"];
const KF_OV_FIELDS = ["dx", "dy", "sx", "sy"];
const KF_CV_FIELDS = ["x", "y", "w", "h", "cx", "cy", "zoom"];
const kfClamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const kfFin = (x, d) => (typeof x === "number" && Number.isFinite(x) ? x : d);
const kfR = (x, k = 100000) => Math.round(x * k) / k;

const kfEase = (u) => u * u * (3 - 2 * u);
const kfHas = (o) => !!(o && Array.isArray(o.keys) && o.keys.length);
const kfFps = () => { const f = typeof S !== "undefined" && S && S.player && S.player.clipMeta ? +S.player.clipMeta.fps : 0; return f > 0 && Number.isFinite(f) ? f : 60; };
const kfFrame = (tm) => Math.floor(tm * kfFps() + 0.05);
function kfIndexAt(keys, tm) {
  const f = kfFrame(tm);
  let best = -1, d = Infinity;
  (keys || []).forEach((k, i) => { if (kfFrame(k.t) !== f) return; const e = Math.abs(k.t - tm); if (e < d) { d = e; best = i; } });
  return best;
}
function kfPrev(keys, tm) {
  const f = kfFrame(tm);
  let out = null;
  for (const k of keys || []) if (kfFrame(k.t) < f) out = k.t;
  return out;
}
function kfNext(keys, tm) {
  const f = kfFrame(tm);
  for (const k of keys || []) if (kfFrame(k.t) > f) return k.t;
  return null;
}
function kfValues(keys, tm, smooth, fields) {
  const n = keys.length, pick = (k) => Object.fromEntries(fields.map((f) => [f, k[f]]));
  if (tm <= keys[0].t) return pick(keys[0]);
  if (tm >= keys[n - 1].t) return pick(keys[n - 1]);
  let i = 0;
  while (i < n - 2 && tm >= keys[i + 1].t) i++;
  const a = keys[i], b = keys[i + 1], span = b.t - a.t;
  let u = span > 1e-9 ? kfClamp((tm - a.t) / span, 0, 1) : 1;
  if (smooth) u = kfEase(u);
  return Object.fromEntries(fields.map((f) => [f, a[f] + (b[f] - a[f]) * u]));
}
function kfPut(keys, tm, vals) {
  const list = (keys || []).map((k) => ({ ...k }));
  const i = kfIndexAt(list, tm);
  if (i >= 0) Object.assign(list[i], vals);
  else list.push({ t: Math.max(0, kfR(tm)), ...vals });
  list.sort((a, b) => a.t - b.t);
  return list.slice(0, KF_MAX);
}
function kfRetime(keys, from, to, D) {
  const i = (keys || []).findIndex((k) => Math.abs(k.t - from) < 1e-6);
  if (i < 0) return from;
  const gap = 1 / kfFps(), lo = i > 0 ? keys[i - 1].t + gap : 0, hi = i < keys.length - 1 ? keys[i + 1].t - gap : D;
  if (hi < lo) return from;
  keys[i].t = kfR(kfClamp(to, lo, hi));
  return keys[i].t;
}
const kfDrop = (keys, tm) => { const i = kfIndexAt(keys, tm); return i < 0 ? keys.slice() : keys.filter((_, k) => k !== i); };

function kfNormKeys(keys, fields, lim) {
  if (!Array.isArray(keys)) return [];
  return keys.filter((k) => k && typeof k === "object" && Number.isFinite(k.t)).slice(0, KF_MAX)
    .map((k) => { const o = { t: Math.max(0, k.t) }; for (const f of fields) o[f] = kfClamp(kfFin(k[f], lim[f][2]), lim[f][0], lim[f][1]); return o; })
    .sort((a, b) => a.t - b.t);
}
const KF_OV_LIM = { dx: [-4, 4, 0], dy: [-4, 4, 0], sx: [0.02, 50, 1], sy: [0.02, 50, 1] };
const KF_CV_LIM = { x: [-4, 4, 0], y: [-4, 4, 0], w: [0.005, 8, 1], h: [0.005, 8, 1], cx: [0, 1, 0.5], cy: [0, 1, 0.5], zoom: [0.01, 100, 1] };
function kfNormOv(o) {
  const keys = kfNormKeys(o.keys, KF_OV_FIELDS, KF_OV_LIM);
  if (KF_UNIFORM.includes(o.kind)) for (const k of keys) k.sy = k.sx;
  return keys;
}
const kfNormPiece = (p) => kfNormKeys(p.keys, KF_CV_FIELDS, KF_CV_LIM);

const kfIdentity = () => ({ dx: 0, dy: 0, sx: 1, sy: 1 });
const kfOvT = (o, tm) => (kfHas(o) ? kfValues(o.keys, tm, !!o.smooth, KF_OV_FIELDS) : kfIdentity());
function kfOvMid(o, W, H, measure) {
  const b = ovBBox(o, W, H, measure);
  return [(b.x + b.w / 2) / (W || 1), (b.y + b.h / 2) / (H || 1)];
}
function kfOvBake(o, T, W, H, measure) {
  const [mx, my] = kfOvMid(o, W, H, measure);
  const X = (x) => mx + (x - mx) * T.sx + T.dx, Y = (y) => my + (y - my) * T.sy + T.dy;
  const b = JSON.parse(JSON.stringify(o));
  delete b.keys;
  delete b.smooth;
  if (o.kind === "line" || o.kind === "arrow") Object.assign(b, { x1: X(o.x1), y1: Y(o.y1), x2: X(o.x2), y2: Y(o.y2) });
  else if (o.kind === "pen") b.pts = o.pts.map((p) => [X(p[0]), Y(p[1])]);
  else if (o.kind === "text") Object.assign(b, { x: X(o.x), y: Y(o.y), size: o.size * T.sx });
  else Object.assign(b, { x: X(o.x), y: Y(o.y), w: o.w * T.sx, h: o.h * T.sy });
  if (KF_UNIFORM.includes(o.kind) && b.width !== undefined) b.width = o.width * T.sx;
  return b;
}
const kfOvAt = (o, tm, W, H, measure) => (kfHas(o) ? { ...kfOvBake(o, kfOvT(o, tm), W, H, measure), keys: o.keys, smooth: o.smooth } : o);

const kfOvMoveT = (T, ddx, ddy) => ({ ...T, dx: T.dx + ddx, dy: T.dy + ddy });
function kfOvResizeT(o, T, before, after, handle, W, H, measure) {
  const [mx, my] = kfOvMid(o, W, H, measure);
  if (o.kind === "rect" || o.kind === "ellipse" || o.kind === "blur" || o.kind === "image" || o.kind === "gif" || o.kind === "video") {
    const sx = o.w > 1e-6 ? kfClamp(after.w / o.w, 0.02, 50) : T.sx, sy = o.h > 1e-6 ? kfClamp(after.h / o.h, 0.02, 50) : T.sy;
    return { dx: after.x + (o.w * sx) / 2 - mx, dy: after.y + (o.h * sy) / 2 - my, sx, sy };
  }
  let k = 1, A = [mx, my];
  if (o.kind === "text") { k = before.size > 0 ? after.size / before.size : 1; A = [before.x, before.y]; }
  else if (o.kind === "line" || o.kind === "arrow") {
    const fixed = handle === "p1" ? [before.x2, before.y2] : [before.x1, before.y1];
    const was = handle === "p1" ? [before.x1, before.y1] : [before.x2, before.y2], now = handle === "p1" ? [after.x1, after.y1] : [after.x2, after.y2];
    const len = (p) => Math.hypot((p[0] - fixed[0]) * W, (p[1] - fixed[1]) * H);
    k = len(was) > 0.5 ? len(now) / len(was) : 1;
    A = fixed;
  }
  const s = kfClamp(T.sx * k, 0.02, 50);
  k = s / T.sx;
  return { dx: (1 - k) * (A[0] - mx) + k * T.dx, dy: (1 - k) * (A[1] - my) + k * T.dy, sx: s, sy: s };
}

function kfOvDraw(ctx, list, tm, W, H, skip, measure, videos = null) {
  for (const o of list) {
    if (o.kind === "blur" || o.kind === "shake" || o.kind === "adjust" || o.id === skip) continue;
    const fa = typeof fxFadeAlpha === "function" ? fxFadeAlpha(o, tm) : 1;
    if (fa <= 0.001) continue;
    if (!kfHas(o)) { if (fa < 0.999) { ctx.save(); ctx.globalAlpha = fa; ovDraw(ctx, [o], W, H, skip, tm, videos); ctx.restore(); } else ovDraw(ctx, [o], W, H, skip, tm, videos); continue; }
    const T = kfOvT(o, tm), [mx, my] = kfOvMid(o, W, H, measure);
    ctx.save();
    if (fa < 0.999) ctx.globalAlpha = fa;
    ctx.translate((mx + T.dx) * W, (my + T.dy) * H);
    ctx.scale(T.sx, T.sy);
    ctx.translate(-mx * W, -my * H);
    ovDraw(ctx, [o], W, H, skip, tm, videos);
    ctx.restore();
  }
}

function kfOvPad(o, H) {
  const lw = (o.width || 0) * H;
  return Math.ceil(Math.max(4, lw * 3.5, H * 0.025) + (o.kind === "text" ? o.size * H * 0.35 : 0));
}
function kfOvFrame(o, W, H, measure) {
  const b = ovBBox(o, W, H, measure), pad = kfOvPad(o, H);
  const mx = b.x + b.w / 2, my = b.y + b.h / 2;
  const pw = Math.max(2, 2 * Math.ceil(b.w / 2 + pad)), ph = Math.max(2, 2 * Math.ceil(b.h / 2 + pad));
  return { x: mx - pw / 2, y: my - ph / 2, w: pw, h: ph };
}

function kfPieceKey(p, C, src) {
  return { x: p.x, y: p.y, w: p.w, h: p.h, cx: p.sx + p.sw / 2, cy: p.sy + p.sh / 2, zoom: (p.w * C.width) / Math.max(1e-9, p.sw * src.w) };
}
function kfPieceBoxes(v, C, src) {
  const sw = Math.min(1, (v.w * C.width) / (v.zoom * src.w)), sh = Math.min(1, (v.h * C.height) / (v.zoom * src.h));
  return { x: v.x, y: v.y, w: v.w, h: v.h, sw, sh, sx: kfClamp(v.cx - sw / 2, 0, 1 - sw), sy: kfClamp(v.cy - sh / 2, 0, 1 - sh) };
}
function kfPieceAt(p, tm, C, src) {
  if (!kfHas(p)) return p;
  return { ...p, ...kfPieceBoxes(kfValues(p.keys, tm, !!p.smooth, KF_CV_FIELDS), C, src) };
}
function kfPieceSet(p, tm, boxes, C, src) {
  const b = { sx: boxes.sx, sy: boxes.sy, sw: boxes.sw, sh: boxes.sh, x: boxes.x, y: boxes.y, w: boxes.w, h: boxes.h };
  return { ...p, ...b, keys: kfPut(p.keys, tm, kfPieceKey(b, C, src)) };
}
function kfPieceRefit(p, C0, C, src) {
  if (!kfHas(p)) return p;
  const keys = p.keys.map((k) => ({ t: k.t, ...kfPieceKey(cvRefit({ ...kfPieceBoxes(k, C0, src) }, C, src), C, src) }));
  return { ...p, keys };
}

function kfOutTrack(m, keys, smooth, valuesAt, from = 0, to = m.duration) {
  const sp = m.speed || 1, out = [], first = keys[0].t, last = keys[keys.length - 1].t;
  const isKey = (x) => keys.some((k) => Math.abs(k.t - x) < 1e-6);
  let at = 0;
  const ranges = emKept(m).map((r) => ({ start: r.start, end: r.end }));
  if (typeof emEnd === "function" && emEnd(m) > m.duration + 1e-6) ranges.push({ start: m.duration, end: emEnd(m) });
  for (const r of ranges) {
    const a = Math.max(r.start, from), b = Math.min(r.end, to);
    const outT = (tl) => kfR((at + tl - r.start) / sp, 10000);
    const push = (tl, e) => out.push({ t: outT(tl), ...valuesAt(tl), ...(e ? { e: true } : {}) });
    if (b - a > 1e-6) {
      const times = [a, ...keys.map((k) => k.t).filter((x) => x > a + 1e-6 && x < b - 1e-6), b];
      for (let i = 0; i < times.length - 1; i++) {
        const t0 = times[i], t1 = times[i + 1];
        const moving = smooth && t0 >= first - 1e-9 && t1 <= last + 1e-9;
        if (moving && !(isKey(t0) && isKey(t1))) {
          const n = Math.min(KF_STEPS_MAX, Math.max(1, Math.ceil((t1 - t0) / sp / KF_STEP)));
          for (let j = 0; j < n; j++) push(t0 + ((t1 - t0) * j) / n, false);
        } else push(t0, moving);
      }
      push(b, false);
    }
    at += r.end - r.start;
  }
  return out;
}
const kfRound = (v) => Object.fromEntries(Object.entries(v).map(([k, x]) => [k, kfR(x)]));
const kfOvTrack = (m, o) => kfOutTrack(m, o.keys, !!o.smooth, (tl) => kfRound(kfOvT(o, tl)), o.from, o.to);
const kfPieceTrack = (m, p) => kfOutTrack(m, p.keys, !!p.smooth, (tl) => { const v = kfValues(p.keys, tl, !!p.smooth, KF_CV_FIELDS); return kfRound({ x: v.x, y: v.y, w: v.w, h: v.h, cx: v.cx, cy: v.cy, z: v.zoom }); });

function kfDiamonds(keys, D, tm) {
  const at = kfIndexAt(keys, tm);
  return (keys || []).map((k, i) => `<i class="kf-dia${i === at ? " on" : ""}" data-kf-t="${k.t}" style="left:${kfClamp((k.t / (D || 1)) * 100, 0, 100)}%" title="${esc(t("Keyframe at {time}", { time: ovFmtTime(k.t) }))}"></i>`).join("");
}
function kfControls(keys, tm, smooth) {
  const has = (keys || []).length > 0, on = kfIndexAt(keys, tm) >= 0;
  const prev = kfPrev(keys, tm), next = kfNext(keys, tm);
  const b = (act, label, icon, dis) => `<button type="button" class="btn sm kf-btn" data-kf="${act}" title="${esc(label)}" aria-label="${esc(label)}"${dis ? " disabled" : ""}>${icon}</button>`;
  return `<div class="kf-row" role="group" aria-label="${esc(t("Keyframes"))}"><span class="kf-label">${esc(t("Keyframes"))}</span>`
    + b("prev", t("Previous keyframe"), "◀", prev === null)
    + `<button type="button" class="btn sm kf-add${on ? " on" : ""}" data-kf="${on ? "remove" : "add"}">${esc(on ? t("Remove this keyframe") : t("Add a keyframe"))}</button>`
    + b("next", t("Next keyframe"), "▶", next === null)
    + `<label class="check kf-smooth" title="${esc(t("Starts and stops gently instead of moving at one speed"))}"><input type="checkbox" data-kf="smooth"${smooth ? " checked" : ""}${has ? "" : " disabled"}><span>${esc(t("Smooth"))}</span></label></div>`
    + (has ? `<div class="small kf-hint">${esc(t("Moving or resizing it on the picture sets a keyframe at the playhead."))}</div>` : "");
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { kfRetime, kfFps, kfFrame, KF_STEP, KF_UNIFORM, kfEase, kfHas, kfIndexAt, kfPrev, kfNext, kfValues, kfPut, kfDrop, kfNormOv, kfNormPiece, kfOvT, kfOvMid, kfOvBake, kfOvAt, kfOvMoveT, kfOvResizeT, kfOvFrame, kfPieceKey, kfPieceBoxes, kfPieceAt, kfPieceSet, kfPieceRefit, kfOutTrack, kfOvTrack, kfPieceTrack };
}
