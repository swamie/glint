import { boxOf, corners, HIDES, canvasSize, turnPoint, layerById, bendPoint } from "./doc.js";
import { pageRect } from "./frame.js";
import { newCanvas, paint, paintPicture } from "./render.js";
import { cropHandles } from "./crop.js";

const PAD = 28, FOOT = 54;
export const ZOOMS = [0.05, 0.1, 0.25, 0.33, 0.5, 0.67, 1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32];
const GRID_FROM = 10;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/** The picture area: zoom, pan and drawing. Knows nothing about tools. */
export class Stage {
  constructor(ed, root) {
    this.ed = ed;
    this.root = root;
    this.pic = root.querySelector(".sx-pic");
    this.top = root.querySelector(".sx-top");
    this.view = { s: 1, ox: 0, oy: 0 };
    this.fitted = true;
    this.frame = 0;
    this.watch = new ResizeObserver(() => { if (this.fitted) this.fit(); else this.draw(); });
    this.watch.observe(root);
  }
  end() {
    this.watch.disconnect();
    cancelAnimationFrame(this.frame);
    this.frame = -1;
    this.pic.width = this.top.width = 0;
    this.keepPicture(null);
  }
  get size() { return [Math.max(1, this.root.clientWidth), Math.max(1, this.root.clientHeight)]; }
  /** The part of the canvas that is on screen: all of it while the crop is changed. */
  get shown() {
    const [w, h] = canvasSize(this.ed.doc);
    return this.ed.tool === "crop" ? { x: 0, y: 0, w, h } : pageRect(this.ed.doc);
  }
  fit() {
    if (!this.ed.env.src) return;
    const [w, h] = this.size, r = this.shown, s = clamp(Math.min((w - PAD * 2) / r.w, (h - PAD - FOOT) / r.h), 0.01, 4);
    this.view = { s, ox: (w - r.w * s) / 2 - r.x * s, oy: PAD + (h - PAD - FOOT - r.h * s) / 2 - r.y * s };
    this.fitted = true;
    this.fitFor = [r.w, r.h, r.x, r.y].join();
    this.moved();
  }
  zoomTo(s, x, y) {
    const [w, h] = this.size, v = this.view;
    x ??= w / 2;
    y ??= h / 2;
    s = clamp(s, ZOOMS[0], ZOOMS[ZOOMS.length - 1]);
    this.view = { s, ox: x - ((x - v.ox) / v.s) * s, oy: y - ((y - v.oy) / v.s) * s };
    this.fitted = false;
    this.keepNear();
  }
  zoomStep(dir) {
    const list = dir > 0 ? ZOOMS : [...ZOOMS].reverse(), s = this.view.s * this.dpr;
    const next = list.find((z) => (dir > 0 ? z > s * 1.01 : z < s * 0.99));
    if (next) this.zoomTo(next / this.dpr);
  }
  actual() { this.zoomTo(1 / this.dpr); }
  pan(dx, dy) {
    this.view = { ...this.view, ox: this.view.ox + dx, oy: this.view.oy + dy };
    this.fitted = false;
    this.keepNear();
  }
  /** Some of the picture always stays in sight. */
  keepNear() {
    const [w, h] = this.size, v = this.view, r = this.shown, rest = 60;
    v.ox = clamp(v.ox, rest - (r.x + r.w) * v.s, w - rest - r.x * v.s);
    v.oy = clamp(v.oy, rest - (r.y + r.h) * v.s, h - rest - r.y * v.s);
    this.moved();
  }
  moved() {
    this.ed.zoomed();
    this.draw();
  }
  get dpr() { return window.devicePixelRatio || 1; }
  /** From the mouse to the canvas. */
  point(e) {
    const b = this.root.getBoundingClientRect(), k = b.width / this.root.clientWidth || 1;
    return [((e.clientX - b.left) / k - this.view.ox) / this.view.s, ((e.clientY - b.top) / k - this.view.oy) / this.view.s];
  }
  toScreen(x, y) { return [x * this.view.s + this.view.ox, y * this.view.s + this.view.oy]; }

  draw() {
    if (this.frame === 0) this.frame = requestAnimationFrame(() => { this.frame = 0; this.drawNow(); });
  }
  drawNow() {
    const { ed, pic, top, dpr } = this, [w, h] = this.size, now = this.shown;
    if (this.fitted && !ed.dragging && this.fitFor !== [now.w, now.h, now.x, now.y].join()) this.fit();
    const { view } = this;
    const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
    for (const c of [pic, top]) if (c.width !== pw || c.height !== ph) { c.width = pw; c.height = ph; }
    const ctx = pic.getContext("2d");
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, pw, ph);
    if (ed.env.src) {
      const k = view.s * dpr, r = ed.comparing && ed.tool !== "crop" ? pageRect(ed.shownDoc) : now;
      ctx.save();
      ctx.beginPath();
      ctx.rect(Math.round((r.x * view.s + view.ox) * dpr), Math.round((r.y * view.s + view.oy) * dpr), Math.round(r.w * k), Math.round(r.h * k));
      ctx.clip();
      const doc = ed.shownDoc, env = { ...ed.env, sharp: k >= 2 }, at = { x: -view.ox / view.s, y: -view.oy / view.s };
      paint(ctx, doc, { ...env, ready: { for: ctx, canvas: this.picture(doc, env, at, k, pw, ph) } }, at, k);
      ctx.restore();
    }
    this.drawTop();
  }
  picture(doc, env, at, k, w, h) {
    const behind = doc.frame?.kind === "blur" ? doc.layers.filter((l) => HIDES.has(l.type)) : [];
    const need = [doc.src, doc.view, doc.crop, doc.adjust, doc.filter, doc.frame, doc.size, env.bare, env.src, at.x, at.y, k, w, h, ...behind], had = this.kept;
    if (had && need.length === had.need.length && need.every((x, i) => x === had.need[i])) return had.canvas;
    this.keepPicture({ need, canvas: newCanvas(w, h) });
    paintPicture(this.kept.canvas.getContext("2d"), doc, env, at, k);
    return this.kept.canvas;
  }
  keepPicture(now) {
    if (this.kept) this.kept.canvas.width = 0;
    this.kept = now;
  }
  drawTop() {
    const { ed, dpr, view } = this, x = this.top.getContext("2d");
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.clearRect(0, 0, this.top.width, this.top.height);
    if (!ed.env.src || ed.comparing) return;
    x.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (view.s * dpr >= GRID_FROM) this.drawGrid(x);
    if (ed.tool === "crop") this.drawCrop(x);
    for (const id of ed.sel) {
      const l = layerById(ed.doc, id);
      if (l && !l.hidden) this.drawSelected(x, l);
    }
    ed.toolNow.overlay?.(x, this, ed);
    if (ed.picking && ed.mouse) this.drawLoupe(x, ed);
    if (ed.marquee) this.drawBox(x, ed.marquee);
    for (const [axis, at] of ed.guides) this.drawGuide(x, axis, at);
  }
  drawGrid(x) {
    const r = this.shown, [w, h] = this.size, { s } = this.view, [x0, y0] = this.toScreen(r.x, r.y), [x1, y1] = this.toScreen(r.x + r.w, r.y + r.h);
    x.beginPath();
    for (let i = Math.max(0, Math.ceil(-x0 / s)); x0 + i * s <= Math.min(w, x1); i++) { x.moveTo(x0 + i * s, Math.max(0, y0)); x.lineTo(x0 + i * s, Math.min(h, y1)); }
    for (let i = Math.max(0, Math.ceil(-y0 / s)); y0 + i * s <= Math.min(h, y1); i++) { x.moveTo(Math.max(0, x0), y0 + i * s); x.lineTo(Math.min(w, x1), y0 + i * s); }
    x.strokeStyle = "rgba(128,128,128,.35)";
    x.lineWidth = 1 / this.dpr;
    x.stroke();
  }
  drawCrop(x) {
    const { ed } = this, [w, h] = canvasSize(ed.doc), c = ed.doc.crop || { x: 0, y: 0, w, h };
    const [X0, Y0] = this.toScreen(0, 0), [X1, Y1] = this.toScreen(w, h), [x0, y0] = this.toScreen(c.x, c.y), cw = c.w * this.view.s, ch = c.h * this.view.s;
    x.fillStyle = "rgba(0,0,0,.6)";
    x.beginPath();
    x.rect(X0, Y0, X1 - X0, Y1 - Y0);
    x.rect(x0, y0, cw, ch);
    x.fill("evenodd");
    x.strokeStyle = "rgba(255,255,255,.35)";
    x.lineWidth = 1;
    x.beginPath();
    for (const f of [1 / 3, 2 / 3]) {
      x.moveTo(x0 + cw * f, y0); x.lineTo(x0 + cw * f, y0 + ch);
      x.moveTo(x0, y0 + ch * f); x.lineTo(x0 + cw, y0 + ch * f);
    }
    x.stroke();
    x.strokeStyle = "#fff";
    x.lineWidth = 1.5;
    x.strokeRect(x0, y0, cw, ch);
    for (const [, hx, hy] of cropHandles(c, ed.cropRatio)) this.drawHandle(x, ...this.toScreen(hx, hy));
  }
  drawSelected(x, l) {
    const pts = corners(boxOf(l)).map((p) => this.toScreen(...p));
    if (l.type !== "arrow" && !((l.type === "rect" || l.type === "ellipse") && l.stroke)) {
      x.beginPath();
      pts.forEach((p, i) => (i ? x.lineTo(...p) : x.moveTo(...p)));
      x.closePath();
      this.twoTone(x);
    }
    if (this.ed.sel.length === 1 && !l.locked) {
      const all = this.handles(l), turn = all.find((q) => q.name === "turn");
      if (turn) { const [ax, ay] = this.toScreen(...turn.from); x.beginPath(); x.moveTo(ax, ay); x.lineTo(...turn.at); this.twoTone(x); }
      for (const q of all) this.drawHandle(x, ...q.at, ["turn", "tail", "from"].includes(q.name) || l.type === "arrow");
    }
  }
  drawBox(x, b) {
    const [x0, y0] = this.toScreen(b.x, b.y);
    x.beginPath();
    x.rect(x0, y0, b.w * this.view.s, b.h * this.view.s);
    x.fillStyle = "rgba(120,180,255,.18)";
    x.fill();
    this.twoTone(x);
  }
  drawLoupe(x, ed) {
    const [mx, my] = this.toScreen(...ed.mouse), hex = ed.colorAt(...ed.mouse), [w] = this.size, right = mx + 90 < w;
    if (!hex) return;
    x.beginPath();
    x.roundRect(right ? mx + 14 : mx - 96, my + 14, 82, 26, 6);
    x.fillStyle = "#fff";
    x.fill();
    x.strokeStyle = "rgba(0,0,0,.5)";
    x.lineWidth = 1;
    x.stroke();
    x.fillStyle = hex;
    x.fillRect((right ? mx + 14 : mx - 96) + 5, my + 19, 16, 16);
    x.fillStyle = "#111";
    x.font = "600 12px sans-serif";
    x.textBaseline = "middle";
    x.fillText(hex, (right ? mx + 14 : mx - 96) + 27, my + 27.5);
  }
  drawGuide(x, axis, at) {
    const [w, h] = this.size, p = Math.round(axis === "x" ? at * this.view.s + this.view.ox : at * this.view.s + this.view.oy) + 0.5;
    x.beginPath();
    x.moveTo(...(axis === "x" ? [p, 0] : [0, p]));
    x.lineTo(...(axis === "x" ? [p, h] : [w, p]));
    x.lineWidth = 1;
    x.strokeStyle = "#ff3bd4";
    x.stroke();
  }
  /** Dark and light, so that it can be seen on any picture. */
  twoTone(x) {
    x.lineWidth = 3;
    x.strokeStyle = "rgba(0,0,0,.45)";
    x.stroke();
    x.lineWidth = 1.5;
    x.strokeStyle = "#fff";
    x.stroke();
  }
  drawHandle(x, px, py, round) {
    x.beginPath();
    if (round) x.arc(px, py, 5, 0, Math.PI * 2);
    else x.rect(px - 4.5, py - 4.5, 9, 9);
    x.fillStyle = "#fff";
    x.fill();
    x.lineWidth = 1;
    x.strokeStyle = "rgba(0,0,0,.6)";
    x.stroke();
  }
  /** Where a layer can be held: `at` on the screen, `to` in the canvas. */
  handles(l) {
    const on = (name, x, y, more) => ({ name, to: [x, y], at: this.toScreen(x, y), ...more });
    if (l.type === "arrow") return [on("a", l.x1, l.y1), on("b", l.x2, l.y2), on("bend", ...bendPoint(l))];
    if (l.type === "pen") return [];
    const b = boxOf(l), cx = b.x + b.w / 2, cy = b.y + b.h / 2, place = (x, y) => (b.rot ? turnPoint(x, y, cx, cy, b.rot) : [x, y]);
    const names = [["nw", 0, 0], ["ne", 1, 0], ["se", 1, 1], ["sw", 0, 1]];
    if (!["text", "step", "mag", "image"].includes(l.type)) names.push(["n", 0.5, 0], ["e", 1, 0.5], ["s", 0.5, 1], ["w", 0, 0.5]);
    const list = names.map(([n, fx, fy]) => on(n, ...place(b.x + b.w * fx, b.y + b.h * fy)));
    if (l.type !== "step" && l.type !== "mag") list.push(on("turn", ...place(cx, b.y - 24 / this.view.s), { from: place(cx, b.y) }));
    if (l.tail) list.push(on("tail", ...l.tail));
    if (l.from) list.push(on("from", ...l.from));
    return list;
  }
  handleAt(e) {
    if (this.ed.sel.length !== 1) return null;
    const l = layerById(this.ed.doc, this.ed.sel[0]);
    if (!l || l.locked || l.hidden) return null;
    const [sx, sy] = this.toScreen(...this.point(e));
    const near = this.handles(l).map((q) => ({ ...q, d: Math.hypot(q.at[0] - sx, q.at[1] - sy) })).filter((q) => q.d <= 10).sort((a, b) => a.d - b.d)[0];
    return near ? { ...near, layer: l } : null;
  }
}
