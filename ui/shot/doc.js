import { cardRect } from "./frame.js";

const RAD = Math.PI / 180;
let counter = 0;
export const newId = () => `l${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 5)}`;

export const UPRIGHT = new Set(["text", "step", "image", "mag"]);
export const LINES = new Set(["arrow", "pen"]);
export const HIDES = new Set(["hide"]);
/** Layers that show or cover what lies under them. They have no opacity of their own. */
export const LENSES = new Set(["hide", "spot", "mag"]);

export const newDoc = (w, h) => ({ v: 1, src: { w, h }, view: { turn: 0, flipX: false, flipY: false, angle: 0 }, crop: null, layers: [] });

export const canvasSize = (doc) => (doc.view.turn % 180 ? [doc.src.h, doc.src.w] : [doc.src.w, doc.src.h]);

/** How much a picture that is turned by a few degrees has to grow so that no corner is empty. */
export function coverScale(w, h, angle) {
  const a = Math.abs(angle * RAD), s = Math.sin(a), c = Math.cos(a);
  return Math.max(c + (h / w) * s, c + (w / h) * s);
}

export const visibleRect = (doc) => {
  const [w, h] = canvasSize(doc);
  return doc.crop ? clampRect(doc.crop, w, h, 1) : { x: 0, y: 0, w, h };
};

export function clampRect(r, w, h, min = 8) {
  let x = Math.round(r.x), y = Math.round(r.y), rw = Math.round(r.w), rh = Math.round(r.h);
  rw = Math.min(Math.max(rw, min), w);
  rh = Math.min(Math.max(rh, min), h);
  x = Math.min(Math.max(x, 0), w - rw);
  y = Math.min(Math.max(y, 0), h - rh);
  return { x, y, w: rw, h: rh };
}

export const layerById = (doc, id) => doc.layers.find((l) => l.id === id) || null;
export const withLayer = (doc, id, patch) => ({ ...doc, layers: doc.layers.map((l) => (l.id === id ? { ...l, ...(typeof patch === "function" ? patch(l) : patch) } : l)) });
export const withLayers = (doc, ids, change) => ({ ...doc, layers: doc.layers.map((l) => (ids.includes(l.id) ? change(l) : l)) });
export const addLayer = (doc, layer) => ({ ...doc, layers: [...doc.layers, layer] });
export const removeLayers = (doc, ids) => ({ ...doc, layers: doc.layers.filter((l) => !ids.includes(l.id)) });

/** `to` counts from the bottom, as `layers` does. */
export function moveLayer(doc, id, to) {
  const from = doc.layers.findIndex((l) => l.id === id);
  if (from < 0) return doc;
  const layers = [...doc.layers], [one] = layers.splice(from, 1);
  layers.splice(Math.min(Math.max(to, 0), layers.length), 0, one);
  return layers.every((l, i) => l === doc.layers[i]) ? doc : { ...doc, layers };
}

export function copyLayers(doc, ids, by = 0) {
  let top = Math.max(0, ...doc.layers.map((l) => l.seq || 0));
  const made = doc.layers.filter((l) => ids.includes(l.id)).map((l) => ({ ...shiftLayer(l, by, by), id: newId(), ...(l.type === "step" ? { seq: ++top } : {}) }));
  return { doc: { ...doc, layers: [...doc.layers, ...made] }, ids: made.map((l) => l.id) };
}

export function boxOf(l) {
  if (LINES.has(l.type)) {
    const pts = linePoints(l), xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const x = Math.min(...xs), y = Math.min(...ys);
    return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y, rot: 0 };
  }
  return { x: l.x, y: l.y, w: l.w, h: l.h, rot: l.rot || 0 };
}

export function linePoints(l) {
  return l.type === "pen" ? l.lines.flat() : [[l.x1, l.y1], ...(l.bend ? [bendPoint(l)] : []), [l.x2, l.y2]];
}

/** The middle of the arrow. `bend` is how far it lies beside the straight line, as a part of the length. */
export function bendPoint(l) {
  const dx = l.x2 - l.x1, dy = l.y2 - l.y1;
  return [(l.x1 + l.x2) / 2 - dy * (l.bend || 0), (l.y1 + l.y2) / 2 + dx * (l.bend || 0)];
}

export function turnPoint(x, y, cx, cy, deg) {
  const s = Math.sin(deg * RAD), c = Math.cos(deg * RAD), dx = x - cx, dy = y - cy;
  return [cx + dx * c - dy * s, cy + dx * s + dy * c];
}

export function corners(b) {
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
  return [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]].map(([x, y]) => (b.rot ? turnPoint(x, y, cx, cy, b.rot) : [x, y]));
}

export function boundsOf(layers) {
  const pts = layers.flatMap((l) => corners(boxOf(l)));
  if (!pts.length) return null;
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]), x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** How far a layer is painted outside its own box. */
export function reach(l) {
  const line = (l.sw || 0) * (l.type === "arrow" ? 4 : 1);
  const tail = l.tail ? Math.max(Math.abs(l.tail[0] - l.x - l.w / 2), Math.abs(l.tail[1] - l.y - l.h / 2)) : 0;
  return line + tail + (l.px || 0) * 0.5;
}

/** Whether anything of a layer, its shadow included, can lie in the box `b`. */
export function touches(l, b) {
  if (l.type === "spot" || l.type === "mag") return true;
  const a = boundsOf([l]), more = reach(l) + (l.shadow ? l.shadow.blur * 2 + Math.abs(l.shadow.dy || 0) : 0) + 2;
  return a.x - more < b.x + b.w && a.x + a.w + more > b.x && a.y - more < b.y + b.h && a.y + a.h + more > b.y;
}

export function shiftLayer(l, dx, dy) {
  if (l.type === "pen") return { ...l, lines: l.lines.map((pts) => pts.map(([x, y]) => [x + dx, y + dy])) };
  if (l.type === "arrow") return { ...l, x1: l.x1 + dx, y1: l.y1 + dy, x2: l.x2 + dx, y2: l.y2 + dy };
  const moved = { ...l, x: l.x + dx, y: l.y + dy };
  if (l.tail) moved.tail = [l.tail[0] + dx, l.tail[1] + dy];
  return moved;
}

/** Every layer follows the picture when that is turned, mirrored or straightened. Words and pictures stay upright. */
function follow(l, point, { swap = false, spin = 0, mirror = false, grow = 1 }) {
  const size = (v) => v * grow;
  if (l.type === "pen") return { ...l, lines: l.lines.map((pts) => pts.map(([x, y]) => point(x, y))), sw: size(l.sw) };
  if (l.type === "arrow") {
    const [x1, y1] = point(l.x1, l.y1), [x2, y2] = point(l.x2, l.y2);
    return { ...l, x1, y1, x2, y2, sw: size(l.sw), ...(l.bend ? { bend: mirror ? -l.bend : l.bend } : {}) };
  }
  const [cx, cy] = point(l.x + l.w / 2, l.y + l.h / 2), upright = UPRIGHT.has(l.type);
  const w = size(swap && !upright ? l.h : l.w), h = size(swap && !upright ? l.w : l.h);
  const out = { ...l, x: cx - w / 2, y: cy - h / 2, w, h };
  if (!upright) out.rot = tidyAngle(mirror ? -(l.rot || 0) : (l.rot || 0) + spin);
  if (l.px) out.px = size(l.px);
  if (l.sw) out.sw = size(l.sw);
  if (l.radius) out.radius = size(l.radius);
  if (l.tail) out.tail = point(...l.tail);
  if (l.from) out.from = point(...l.from);
  return out;
}

export function tidyAngle(a) {
  const r = ((a % 360) + 540) % 360 - 180;
  return Math.abs(r) < 1e-9 ? 0 : r;
}

export function turnDoc(doc, dir) {
  const [w, h] = canvasSize(doc);
  const point = (x, y) => (dir > 0 ? [h - y, x] : [y, w - x]);
  const rect = (r) => {
    const [ax, ay] = point(r.x, r.y), [bx, by] = point(r.x + r.w, r.y + r.h);
    return { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(bx - ax), h: Math.abs(by - ay) };
  };
  const v = doc.view, swapped = { ...v, turn: (v.turn + (dir > 0 ? 90 : 270)) % 360, flipX: v.flipY, flipY: v.flipX };
  return { ...doc, view: swapped, crop: doc.crop ? rect(doc.crop) : null, layers: doc.layers.map((l) => follow(l, point, { swap: true })) };
}

export function flipDoc(doc, axis) {
  const [w, h] = canvasSize(doc), x = axis === "x";
  const point = (px, py) => (x ? [w - px, py] : [px, h - py]);
  const crop = doc.crop ? (x ? { ...doc.crop, x: w - doc.crop.x - doc.crop.w } : { ...doc.crop, y: h - doc.crop.y - doc.crop.h }) : null;
  const view = { ...doc.view, [x ? "flipX" : "flipY"]: !doc.view[x ? "flipX" : "flipY"], angle: -doc.view.angle || 0 };
  return { ...doc, view, crop, layers: doc.layers.map((l) => follow(l, point, { mirror: true })) };
}

export function straightenDoc(doc, angle) {
  const [w, h] = canvasSize(doc), was = doc.view.angle, cx = w / 2, cy = h / 2;
  if (angle === was) return doc;
  const grow = coverScale(w, h, angle) / coverScale(w, h, was);
  const point = (x, y) => { const [a, b] = turnPoint(x, y, cx, cy, angle - was); return [cx + (a - cx) * grow, cy + (b - cy) * grow]; };
  return { ...doc, view: { ...doc.view, angle }, layers: doc.layers.map((l) => follow(l, point, { spin: angle - was, grow })) };
}

/** Numbered circles count in the order they were set, so one that is deleted leaves no gap. */
export function stepNumbers(doc) {
  const steps = doc.layers.filter((l) => l.type === "step").sort((a, b) => a.seq - b.seq);
  return new Map(steps.map((l, i) => [l.id, (doc.stepsFrom || 1) + i]));
}

function segmentDistance(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
  const at = len ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / len)) : 0;
  return Math.hypot(px - ax - dx * at, py - ay - dy * at);
}

export function curvePoints(l, parts = 24) {
  if (l.type === "pen" || !l.bend) return linePoints(l);
  const [mx, my] = bendPoint(l), qx = 2 * mx - (l.x1 + l.x2) / 2, qy = 2 * my - (l.y1 + l.y2) / 2;
  return Array.from({ length: parts + 1 }, (_, i) => {
    const at = i / parts, u = 1 - at;
    return [u * u * l.x1 + 2 * u * at * qx + at * at * l.x2, u * u * l.y1 + 2 * u * at * qy + at * at * l.y2];
  });
}

export function hits(l, x, y, near) {
  if (LINES.has(l.type)) {
    const reach = Math.max(near, l.sw / 2 + near / 2);
    return (l.type === "pen" ? l.lines : [curvePoints(l)]).some((pts) => (pts.length === 1 ? Math.hypot(x - pts[0][0], y - pts[0][1]) <= reach : pts.some((p, i) => i > 0 && segmentDistance(x, y, ...pts[i - 1], ...p) <= reach)));
  }
  const cx = l.x + l.w / 2, cy = l.y + l.h / 2, [px, py] = l.rot ? turnPoint(x, y, cx, cy, -l.rot) : [x, y];
  const inside = (by) => px >= l.x - by && px <= l.x + l.w + by && py >= l.y - by && py <= l.y + l.h + by;
  if (!inside(near)) return false;
  if ((l.type === "rect" || l.type === "ellipse") && !l.fill) {
    const edge = Math.max(near, (l.sw || 0) / 2 + near / 2);
    if (l.type === "rect") return !(px > l.x + edge && px < l.x + l.w - edge && py > l.y + edge && py < l.y + l.h - edge);
    const d = Math.hypot((px - cx) / (l.w / 2 || 1), (py - cy) / (l.h / 2 || 1));
    return Math.abs(d - 1) * Math.min(l.w, l.h) / 2 <= edge;
  }
  if (l.shape === "ellipse" || l.type === "step") return Math.hypot((px - cx) / (l.w / 2 + near), (py - cy) / (l.h / 2 + near)) <= 1;
  return true;
}

/** Takes the part of a drawn line that lies within `reach` of the way from (ax, ay) to (bx, by). */
export function erase(l, ax, ay, bx, by, reach) {
  const step = Math.max(1, reach / 3), lines = [];
  let cut = false;
  for (const pts of l.lines) {
    let part = [];
    const end = () => { if (part.length > 1 || (part.length && pts.length === 1)) lines.push(part); part = []; };
    const put = (p) => { if (segmentDistance(p[0], p[1], ax, ay, bx, by) <= reach + l.sw / 2) { cut = true; end(); } else part.push(p); };
    pts.forEach((p, i) => {
      if (i) {
        const q = pts[i - 1], far = Math.hypot(p[0] - q[0], p[1] - q[1]), n = Math.ceil(far / step);
        const close = segmentDistance((p[0] + q[0]) / 2, (p[1] + q[1]) / 2, ax, ay, bx, by) <= reach + l.sw / 2 + far;
        if (close) for (let k = 1; k < n; k++) put([q[0] + ((p[0] - q[0]) * k) / n, q[1] + ((p[1] - q[1]) * k) / n]);
      }
      put(p);
    });
    end();
  }
  return cut ? { ...l, lines } : l;
}

/** Fewer points for the same line. */
export function simpler(pts, by) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length), open = [[0, pts.length - 1]];
  keep[0] = keep[pts.length - 1] = 1;
  while (open.length) {
    const [a, b] = open.pop();
    let far = by, at = 0;
    for (let i = a + 1; i < b; i++) { const d = segmentDistance(...pts[i], ...pts[a], ...pts[b]); if (d > far) { far = d; at = i; } }
    if (at) { keep[at] = 1; open.push([a, at], [at, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

export const ALIGN = {
  left: (b, all) => [all.x - b.x, 0], center: (b, all) => [all.x + all.w / 2 - b.x - b.w / 2, 0], right: (b, all) => [all.x + all.w - b.x - b.w, 0],
  top: (b, all) => [0, all.y - b.y], middle: (b, all) => [0, all.y + all.h / 2 - b.y - b.h / 2], bottom: (b, all) => [0, all.y + all.h - b.y - b.h],
};
/** One layer is lined up with the picture, several with each other. */
export function alignLayers(doc, ids, how) {
  const chosen = doc.layers.filter((l) => ids.includes(l.id)), all = chosen.length > 1 ? boundsOf(chosen) : cardRect(doc);
  return withLayers(doc, ids, (l) => { const [dx, dy] = ALIGN[how](boundsOf([l]), all); return dx || dy ? shiftLayer(l, dx, dy) : l; });
}

/** The nearest line that an edge or the middle of `b` can be drawn to, for each direction. */
export function snapBox(doc, b, ids, near) {
  const page = cardRect(doc), others = doc.layers.filter((l) => !ids.includes(l.id) && !l.hidden).map((l) => boundsOf([l]));
  const one = (at, size) => {
    const lines = [page, ...others].flatMap((r) => [r[at], r[at] + r[size] / 2, r[at] + r[size]]);
    let best = null;
    for (const line of lines) for (const f of [0, 0.5, 1]) {
      const off = line - (b[at] + b[size] * f);
      if (Math.abs(off) <= near && (!best || Math.abs(off) < Math.abs(best.off))) best = { off, line };
    }
    return best;
  };
  const x = one("x", "w"), y = one("y", "h");
  return { dx: x?.off || 0, dy: y?.off || 0, guides: [...(x ? [["x", x.line]] : []), ...(y ? [["y", y.line]] : [])] };
}

export const hitTop = (doc, x, y, near) => [...doc.layers].reverse().find((l) => !l.hidden && !l.locked && hits(l, x, y, near)) || null;

const LIMIT = 200;

/** Keeps the documents themselves. A change makes a new one that shares every layer it did not touch. */
export class History {
  constructor(doc) { this.doc = doc; this.past = []; this.future = []; this.saved = doc; }
  set(doc) {
    if (doc === this.doc) return false;
    this.past.push(this.doc);
    if (this.past.length > LIMIT) this.past.shift();
    this.future = [];
    this.doc = doc;
    return true;
  }
  /** Goes on with the last step instead of making a new one. */
  extend(doc) { this.doc = doc; }
  undo() { return this.step(this.past, this.future); }
  redo() { return this.step(this.future, this.past); }
  step(from, to) {
    if (!from.length) return false;
    to.push(this.doc);
    this.doc = from.pop();
    return true;
  }
  get dirty() { return this.doc !== this.saved; }
}
