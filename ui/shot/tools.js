import { addLayer, boundsOf, canvasSize, clampRect, erase, hitTop, layerById, newId, shiftLayer, simpler, snapBox, withLayer, withLayers } from "./doc.js";
import { cropHandles, dragHandle, dragNew } from "./crop.js";
import { boxFrom, pulled, straight } from "./change.js";
import { pageRect } from "./frame.js";
import { darkColor, sizeText } from "./text.js";

/** Sizes follow the picture, so an arrow looks the same on 1080p and on 4K. */
export const unit = (doc) => Math.max(...canvasSize(doc)) / 1000;
const round = (v) => Math.round(v * 100) / 100;

export const COLORS = ["#ff3b30", "#ff9500", "#ffcc00", "#34c759", "#0a84ff", "#af52de", "#ffffff", "#111111"];
export const START = {
  pen: { stroke: "#ff3b30", size: 4.5, shadow: false },
  marker: { stroke: "#ffcc00", size: 16, opacity: 0.45 },
  eraser: { size: 14 },
  arrow: { stroke: "#ff3b30", size: 4.5, heads: 1, shadow: true },
  rect: { stroke: "#ff3b30", fill: null, size: 4.5, radius: 0, shadow: true },
  ellipse: { stroke: "#ff3b30", fill: null, size: 4.5, shadow: true },
  text: { color: "#ffffff", size: 25, font: "", align: "left", outline: true, shadow: false, box: null, bubble: false },
  step: { color: "#ff3b30", size: 18, shadow: true },
  hide: { mode: "solid", strength: 1, color: "#111111" },
  spot: { shape: "rect", dim: 0.6, soft: 0, radius: 8 },
  mag: { shape: "ellipse", zoom: 3, size: 220, stroke: "#ffffff", line: 4, link: true },
  image: { shadow: false },
};

const inside = (doc, x, y) => { const [w, h] = canvasSize(doc), p = pageRect(doc); return [Math.min(Math.max(x, Math.min(0, p.x)), Math.max(w, p.x + p.w)), Math.min(Math.max(y, Math.min(0, p.y)), Math.max(h, p.y + p.h))]; };
export const shadowFor = (doc, on, size = 4.5) => (on ? { color: "rgba(0,0,0,.45)", blur: round(unit(doc) * size), dy: round(unit(doc) * size * 0.25) } : null);

/** A drag that ends in one step of the history. */
const drag = (ed, change) => ({
  move: (e, x, y) => { const next = change(e, x, y); if (next) ed.live(next); },
  up: () => { ed.guides = []; ed.keep(); },
});

function selectDown(ed, e, x, y) {
  const near = 6 / ed.stage.view.s, held = ed.stage.handleAt(e);
  if (held) return pullHandle(ed, held);
  const hit = hitTop(ed.doc, x, y, near);
  if (!hit) return marquee(ed, e, x, y);
  if (e.shiftKey) {
    ed.select(ed.sel.includes(hit.id) ? ed.sel.filter((id) => id !== hit.id) : [...ed.sel, hit.id]);
    return null;
  }
  if (!ed.sel.includes(hit.id)) ed.select([hit.id]);
  return moveSelected(ed, x, y, hit.id);
}

function marquee(ed, e, x0, y0) {
  const had = e.shiftKey ? ed.sel : [];
  if (!e.shiftKey) ed.select([]);
  return {
    move: (_, x, y) => { ed.marquee = boxFrom(x0, y0, x, y); ed.stage.draw(); },
    up: () => {
      const m = ed.marquee;
      ed.marquee = null;
      if (!m) return;
      const caught = ed.doc.layers.filter((l) => { const b = boundsOf([l]); return !l.hidden && !l.locked && b.x < m.x + m.w && b.x + b.w > m.x && b.y < m.y + m.h && b.y + b.h > m.y; });
      ed.select([...new Set([...had, ...caught.map((l) => l.id)])]);
    },
  };
}

function moveSelected(ed, x0, y0, hit) {
  const from = ed.doc, ids = ed.sel.filter((id) => !layerById(from, id)?.locked), start = boundsOf(from.layers.filter((l) => ids.includes(l.id)));
  let going = false;
  const d = drag(ed, (e, x, y) => {
    let dx = x - x0, dy = y - y0;
    if (!going && Math.hypot(dx, dy) * ed.stage.view.s < 3) return null;
    going = true;
    if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
    [dx, dy] = [Math.round(dx), Math.round(dy)];
    ed.guides = [];
    if (!e.altKey) {
      const s = snapBox(from, { ...start, x: start.x + dx, y: start.y + dy }, ids, 6 / ed.stage.view.s);
      dx += s.dx;
      dy += s.dy;
      ed.guides = s.guides;
    }
    return withLayers(from, ids, (l) => shiftLayer(l, dx, dy));
  });
  return { ...d, up: () => { d.up(); if (!going && ed.sel.length > 1) ed.select([hit]); } };
}

function pullHandle(ed, held) {
  const from = ed.doc;
  return drag(ed, (e, x, y) => withLayer(from, held.layer.id, () => pulled(held.layer, held.name, x, y, { keep: e.shiftKey, snap: e.shiftKey })));
}

/** Draws a new layer from corner to corner, or from end to end. */
const drawn = (make, big) => (ed, e, x0, y0) => {
  const held = ed.stage.handleAt(e);
  if (held) return pullHandle(ed, held);
  const from = ed.doc, id = newId();
  [x0, y0] = inside(from, x0, y0);
  let layer = null;
  ed.select([]);
  return {
    move: (ev, x, y) => {
      [x, y] = inside(from, x, y);
      layer = { id, ...make(ed, ev, x0, y0, x, y) };
      ed.live(addLayer(from, layer));
    },
    up: () => {
      if (!layer || !big(layer, ed.stage.view.s)) return ed.drop();
      ed.keep();
      ed.select([id]);
    },
  };
};
const bigBox = (l, s) => l.w * s >= 4 && l.h * s >= 4;
const thick = (ed, size) => Math.max(1, round(unit(ed.doc) * size));

const shape = (type) => drawn((ed, e, x0, y0, x, y) => {
  const s = ed.style[type];
  return { type, ...boxFrom(x0, y0, x, y, e.shiftKey), stroke: s.stroke, fill: s.fill, sw: thick(ed, s.size), ...(s.radius ? { radius: round(unit(ed.doc) * s.radius) } : {}), shadow: shadowFor(ed.doc, s.shadow) };
}, bigBox);

const stroke = (kind) => (ed, e, x0, y0) => {
  const from = ed.doc, id = newId(), s = ed.style[kind], pts = [inside(from, x0, y0)], sw = thick(ed, s.size);
  const base = { id, type: "pen", stroke: s.stroke, sw, ...(kind === "marker" ? { marker: true, opacity: s.opacity } : { shadow: shadowFor(from, s.shadow) }) };
  const lead = [...pts[0]];
  ed.select([]);
  const show = (lines) => ed.live(addLayer(from, { ...base, lines }));
  show([pts]);
  return {
    move: (ev, x, y) => {
      [x, y] = inside(from, x, y);
      if (ev.shiftKey) {
        pts.length = 1;
        pts.end = null;
        pts.push(straight(...pts[0], x, y));
        [lead[0], lead[1]] = pts[1];
        return show([[...pts]]);
      }
      // The line follows the mouse on a short lead, which takes the shake out of it.
      for (const c of ev.getCoalescedEvents?.().length ? ev.getCoalescedEvents() : [ev]) {
        const [cx, cy] = inside(from, ...ed.stage.point(c));
        lead[0] += (cx - lead[0]) * 0.6;
        lead[1] += (cy - lead[1]) * 0.6;
        const last = pts.at(-1);
        if (Math.hypot(lead[0] - last[0], lead[1] - last[1]) * ed.stage.view.s >= 1.5) pts.push([...lead]);
      }
      show([[...pts, [x, y]]]);
      pts.end = [x, y];
    },
    up: () => {
      if (pts.end && pts.length > 1) pts.push(pts.end);
      show([simpler(pts, 0.35 / ed.stage.view.s).map((p) => p.map(round))]);
      ed.keep();
    },
  };
};

function eraserDown(ed, e, x0, y0) {
  let doc = ed.doc, at = [x0, y0];
  const reach = () => (unit(doc) * ed.style.eraser.size) / 2;
  const wipe = (x, y) => {
    const layers = doc.layers.map((l) => (l.type === "pen" && !l.hidden && !l.locked ? erase(l, ...at, x, y, reach()) : l)).filter((l) => l.type !== "pen" || l.lines.length);
    at = [x, y];
    if (layers.length === doc.layers.length && layers.every((l, i) => l === doc.layers[i])) return;
    doc = { ...doc, layers };
    ed.live(doc);
  };
  wipe(x0, y0);
  return { move: (_, x, y) => { wipe(x, y); eraserHover(ed, _, x, y); }, up: () => ed.keep() };
}
function eraserHover(ed, _, x, y) { ed.mouse = [x, y]; ed.stage.draw(); }

function cropDown(ed, e, x, y) {
  const doc = ed.doc, [w, h] = canvasSize(doc), c = doc.crop || { x: 0, y: 0, w, h }, near = 12 / ed.stage.view.s, ratio = ed.cropRatio;
  const whole = (r) => (r.x === 0 && r.y === 0 && r.w === w && r.h === h ? null : r);
  const set = (r) => ({ ...doc, crop: whole(r) });
  const held = cropHandles(c, ratio).find(([, hx, hy]) => Math.abs(hx - x) <= near && Math.abs(hy - y) <= near);
  if (held) return drag(ed, (_, px, py) => set(dragHandle(c, held[0], px, py, ratio, w, h)));
  if (doc.crop && x > c.x && x < c.x + c.w && y > c.y && y < c.y + c.h) return drag(ed, (_, px, py) => set(clampRect({ ...c, x: c.x + px - x, y: c.y + py - y }, w, h)));
  const ax = Math.min(Math.max(x, 0), w), ay = Math.min(Math.max(y, 0), h);
  return drag(ed, (_, px, py) => (Math.hypot(px - ax, py - ay) * ed.stage.view.s < 4 ? null : set(dragNew(ax, ay, px, py, ratio, w, h))));
}

export const outlineFor = (color) => (darkColor(color) ? "rgba(255,255,255,.9)" : "rgba(0,0,0,.75)");
export const bubbleTail = (l) => [l.x + l.w * 0.2, l.y + l.h + l.px * 1.3];
export function newText(ed, x, y) {
  const s = ed.style.text, px = Math.max(12, round(unit(ed.doc) * s.size)), box = s.box || (s.bubble ? "#111111" : null);
  const l = sizeText({ id: newId(), type: "text", x, y: y - px * 0.6, text: "", px, font: s.font, color: s.color, align: s.align, outline: s.outline && !box ? outlineFor(s.color) : null, box, shadow: shadowFor(ed.doc, s.shadow), w: 0, h: 0 });
  return s.bubble ? { ...l, tail: bubbleTail(l) } : l;
}

function stepDown(ed, e, x, y) {
  const held = ed.stage.handleAt(e);
  if (held) return pullHandle(ed, held);
  const hit = hitTop(ed.doc, x, y, 0);
  if (hit?.type === "step") { ed.select([hit.id]); return moveSelected(ed, x, y, hit.id); }
  const s = ed.style.step, r = Math.max(8, round(unit(ed.doc) * s.size)), id = newId();
  const seq = 1 + Math.max(0, ...ed.doc.layers.filter((l) => l.type === "step").map((l) => l.seq));
  ed.set(addLayer(ed.doc, { id, type: "step", seq, x: x - r, y: y - r, w: r * 2, h: r * 2, color: s.color, shadow: shadowFor(ed.doc, s.shadow) }));
  ed.select([id]);
  return moveSelected(ed, x, y, id);
}

/** A click picks the spot and the inset finds its own place; a drag puts the inset where the mouse is let go. */
function magDown(ed, e, x0, y0) {
  const held = ed.stage.handleAt(e);
  if (held) return pullHandle(ed, held);
  const from = ed.doc, id = newId(), s = ed.style.mag, size = round(unit(from) * s.size), page = pageRect(from);
  [x0, y0] = inside(from, x0, y0);
  const make = (cx, cy) => ({ id, type: "mag", shape: s.shape, zoom: s.zoom, stroke: s.stroke, sw: thick(ed, s.line), link: s.link, radius: s.shape === "rect" ? round(size * 0.06) : 0, from: [x0, y0], x: cx - size / 2, y: cy - size / 2, w: size, h: size });
  const beside = () => { const off = size * 0.75, right = x0 + off + size / 2 < page.x + page.w, up = y0 - off - size / 2 > page.y; return make(x0 + (right ? off : -off), y0 + (up ? -off : off)); };
  ed.select([]);
  ed.live(addLayer(from, beside()));
  return {
    move: (_, x, y) => { ed.live(addLayer(from, Math.hypot(x - x0, y - y0) * ed.stage.view.s < 8 ? beside() : make(...inside(from, x, y)))); },
    up: () => { ed.keep(); ed.select([id]); },
  };
}

function readDown(ed, e, x0, y0) {
  ed.select([]);
  return {
    move: (_, x, y) => { ed.marquee = boxFrom(x0, y0, x, y); ed.stage.draw(); },
    up: () => {
      const m = ed.marquee;
      ed.marquee = null;
      ed.stage.draw();
      if (m && m.w * ed.stage.view.s > 6 && m.h * ed.stage.view.s > 6) ed.reader.read(m);
    },
  };
}

export const TOOLS = [
  { id: "select", key: "V", name: () => t("Select"), cursor: "default", down: selectDown },
  { id: "crop", key: "C", name: () => t("Crop"), cursor: "crosshair", down: cropDown },
  { id: "pen", key: "B", name: () => t("Pen"), cursor: "crosshair", down: stroke("pen") },
  { id: "marker", key: "H", name: () => t("Highlighter"), cursor: "crosshair", down: stroke("marker") },
  {
    id: "eraser", name: () => t("Eraser"), cursor: "none", down: eraserDown, hover: eraserHover,
    overlay: (x, stage, ed) => {
      if (!ed.mouse) return;
      x.beginPath();
      x.arc(...stage.toScreen(...ed.mouse), Math.max(2, (unit(ed.doc) * ed.style.eraser.size * stage.view.s) / 2), 0, Math.PI * 2);
      stage.twoTone(x);
    },
  },
  {
    id: "arrow", key: "A", name: () => t("Arrow"), cursor: "crosshair",
    down: drawn((ed, e, x0, y0, x, y) => {
      const s = ed.style.arrow;
      if (e.shiftKey) [x, y] = straight(x0, y0, x, y);
      return { type: "arrow", x1: x0, y1: y0, x2: x, y2: y, stroke: s.stroke, sw: thick(ed, s.size), heads: s.heads, shadow: shadowFor(ed.doc, s.shadow) };
    }, (l, s) => Math.hypot(l.x2 - l.x1, l.y2 - l.y1) * s >= 6),
  },
  { id: "rect", key: "R", name: () => t("Rectangle"), cursor: "crosshair", down: shape("rect") },
  { id: "ellipse", key: "E", name: () => t("Ellipse"), cursor: "crosshair", down: shape("ellipse") },
  {
    id: "text", key: "T", name: () => t("Text"), cursor: "text",
    down: (ed, e, x, y) => {
      const held = ed.stage.handleAt(e);
      if (held) return pullHandle(ed, held);
      const hit = hitTop(ed.doc, x, y, 0);
      if (hit?.type === "text") { ed.select([hit.id]); ed.write(hit.id); return null; }
      const r = pageRect(ed.doc);
      if (x >= r.x && y >= r.y && x <= r.x + r.w && y <= r.y + r.h) ed.writeNew(newText(ed, x, y));
      return null;
    },
  },
  { id: "step", key: "N", name: () => t("Step"), cursor: "crosshair", down: stepDown },
  {
    id: "hide", key: "P", name: () => t("Hide"), cursor: "crosshair",
    down: drawn((ed, e, x0, y0, x, y) => ({ type: "hide", mode: ed.style.hide.mode, strength: ed.style.hide.strength, color: ed.style.hide.color, ...boxFrom(x0, y0, x, y, e.shiftKey) }), bigBox),
  },
  {
    id: "spot", key: "S", name: () => t("Spotlight"), cursor: "crosshair",
    down: drawn((ed, e, x0, y0, x, y) => { const s = ed.style.spot, u = unit(ed.doc); return { type: "spot", shape: s.shape, dim: s.dim, soft: round(u * s.soft), radius: round(u * s.radius), ...boxFrom(x0, y0, x, y, e.shiftKey) }; }, bigBox),
  },
  { id: "mag", name: () => t("Magnifier"), cursor: "crosshair", down: magDown },
  { id: "read", name: () => t("Copy text"), cursor: "crosshair", down: readDown },
  { id: "image", name: () => t("Picture"), run: (ed) => ed.pictures.choose() },
  { id: "drop", key: "I", name: () => t("Eyedropper"), run: (ed) => ed.pickColor() },
];
export const toolById = (id) => TOOLS.find((x) => x.id === id);

const NAMES = {
  arrow: (l) => (l.heads === 0 ? t("Line") : t("Arrow")), rect: () => t("Rectangle"), ellipse: () => t("Ellipse"), text: () => t("Text"), step: () => t("Step"), pen: (l) => (l.marker ? t("Highlighter") : t("Pen")),
  hide: (l) => ({ solid: t("Solid box"), blur: t("Blur") })[l.mode] || t("Pixelate"), spot: () => t("Spotlight"), mag: () => t("Magnifier"), image: () => t("Picture"),
};
export const layerName = (l) => l.name || (l.type === "text" && l.text.trim().split("\n")[0].slice(0, 40)) || NAMES[l.type]?.(l) || l.type;
export const layerIcon = (l) => (l.type === "pen" && l.marker ? "marker" : l.type);
