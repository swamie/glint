import { addLayer, alignLayers, canvasSize, copyLayers, flipDoc, History, layerById, newDoc, newId, removeLayers, shiftLayer, turnDoc, withLayer, withLayers } from "./doc.js";
import { usedColor } from "./colors.js";
import { ratioValue } from "./crop.js";
import { ICONS } from "./icons.js";
import { openExport } from "./export.js";
import { loadPicture, sendMade, sendPicture } from "./io.js";
import { Panel } from "./panel.js";
import { Looks } from "./look.js";
import { Pictures } from "./pictures.js";
import { paint } from "./render.js";
import { AutoSave, unpackEdit } from "./saved.js";
import { Reader } from "./reader.js";
import { Stage } from "./stage.js";
import { Templates } from "./templates.js";
import { fontOf, padOf, sizeText } from "./text.js";
import { START, TOOLS, toolById } from "./tools.js";

const STYLE_KEY = "glint.shot.style";
/** The color of a kind of layer that the eyedropper changes. */
const COLOR_OF = { text: "color", step: "color", hide: "color", pen: "stroke", marker: "stroke", arrow: "stroke", rect: "stroke", ellipse: "stroke", mag: "stroke" };
const NUDGE_JOIN = 1000;
/** Layers that were copied, also for another screenshot. */
let copied = null;

function readStyle() {
  let had = {};
  try { had = JSON.parse(localStorage.getItem(STYLE_KEY)) || {}; } catch {}
  return Object.fromEntries(Object.entries(START).map(([k, v]) => [k, { ...v, ...(had[k] && typeof had[k] === "object" ? had[k] : {}) }]));
}

const button = (act, label, icon, key = "", more = "") => `<button type="button" class="sx-btn${more}" data-sx="${act}" title="${esc(key ? `${label} (${key})` : label)}" aria-label="${esc(label)}">${icon}</button>`;

function frameHtml(c) {
  return `<div class="viewer sx-ed">
    <header class="sx-bar" data-tauri-drag-region="deep">
      <div class="sx-left"><button type="button" class="btn sm" data-sx="close">${ICONS.back}<span>${esc(t("Back"))}</span></button>${button("undo", t("Undo"), ICONS.undo, "Ctrl+Z")}${button("redo", t("Redo"), ICONS.redo, "Ctrl+Shift+Z")}</div>
      <div class="sx-title">${esc(c.title)}</div>
      <div class="sx-right">
        ${button("compare", t("Compare"), ICONS.compare)}
        <button type="button" class="btn sm" data-sx="copy">${ICONS.copy}<span>${esc(t("Copy"))}</span></button>
        <button type="button" class="btn sm primary" data-sx="save">${esc(t("Save copy"))}</button>
        ${button("more", t("More"), ICONS.more)}
      </div>
    </header>
    <nav class="sx-tools" role="toolbar" aria-label="${esc(t("Tools"))}">${TOOLS.map((x) => `<button type="button" class="sx-tool" data-tool="${x.id}" title="${esc(x.key ? `${x.name()} (${x.key})` : x.name())}" aria-label="${esc(x.name())}">${ICONS[x.id]}</button>`).join("")}</nav>
    <div class="sx-stage" tabindex="-1"><canvas class="sx-pic"></canvas><canvas class="sx-top"></canvas><div class="sx-wait">${esc(t("Loading…"))}</div>
      <div class="sx-zoom">${button("out", t("Zoom out"), ICONS.minus)}<button type="button" class="sx-pct" data-sx="actual" title="${esc(t("Actual size"))} (Ctrl+1)">100%</button>${button("in", t("Zoom in"), ICONS.plus)}${button("fit", t("Fit"), ICONS.fit, "Ctrl+0")}</div>
    </div>
    <aside class="sx-side"><div class="sx-set"></div><h3 class="sx-h sx-lh">${esc(t("Layers"))}</h3><div class="sx-layers" role="listbox" aria-label="${esc(t("Layers"))}"></div></aside>
  </div>`;
}

export class Editor {
  constructor(clip, modal, host) {
    Object.assign(this, { clip, modal, host, hist: null, draft: null, sel: [], tool: "select", cropKey: "free", busy: false, comparing: false, dragging: null, guides: [], marquee: null, mouse: null, picking: null, lastTool: "arrow", tab: "size" });
    this.pictures = new Pictures(this);
    this.env = { src: null, skip: null, bare: false, assets: this.pictures.all, look: new Looks() };
    this.templates = new Templates(this);
    this.auto = new AutoSave(this);
    this.reader = new Reader(this);
    this.style = readStyle();
    modal.innerHTML = frameHtml(clip);
    this.root = modal.firstElementChild;
    const win = document.querySelector(".topbar .winctl");
    if (win) this.root.querySelector(".sx-right").append(win.cloneNode(true));
    this.hist = new History(newDoc(1, 1));
    this.stage = new Stage(this, this.root.querySelector(".sx-stage"));
    this.panel = new Panel(this, this.root);
    this.listen();
    this.buttons();
  }
  get doc() { return this.draft || this.hist.doc; }
  get shownDoc() { return this.comparing ? { ...this.doc, layers: [], adjust: null, filter: null, frame: null, size: null } : this.doc; }
  get toolNow() { return toolById(this.tool); }
  get cursor() { return this.panning ? "grab" : this.picking ? "crosshair" : this.toolNow.cursor; }
  get dirty() { return !!this.writing || this.hist.dirty; }
  /** Not to be left without a word: unsaved, being saved, or about to be kept. */
  get pending() { return this.dirty || this.busy || this.auto.waiting; }
  get cropRatio() { return ratioValue(this.cropKey, ...canvasSize(this.doc)); }

  async load() {
    try {
      let kept = null;
      try { kept = await this.kept(); } catch (e) {
        console.error("Glint: the layers of this screenshot could not be opened", e);
        if (this.over) return;
        if (!this.clip.path) throw e;
        const plain = await ask(t("The layers of this screenshot could not be opened. They are not deleted. Open the picture without them?"), t("Open without layers"));
        if (this.over) return;
        if (!plain) return void this.host.leave();
      }
      if (this.over) return kept?.src.close();
      if (kept) this.auto.opened(kept);
      const src = kept?.src || (await loadPicture(this.clip.path));
      if (this.over) return src.close?.();
      this.env.src = src;
      this.plain = newDoc(src.width, src.height);
      this.hist = new History(kept?.doc || this.plain);
      if (kept?.draft && kept.doc) this.hist.saved = null;
      this.auto.kept = this.hist.doc;
      const fonts = this.doc.layers.filter((l) => l.type === "text").map((l) => fontLoad(l.font));
      if (fonts.length) Promise.all(fonts).then(() => { if (!this.over) this.refont(); });
      this.root.querySelector(".sx-wait").remove();
      this.stage.fit();
      this.panel.show();
      this.buttons();
    } catch (e) {
      console.error("Glint: the screenshot could not be opened", e);
      const wait = this.root.querySelector(".sx-wait");
      if (wait) wait.textContent = t("The screenshot could not be opened.");
    }
  }
  /** What Glint kept of an earlier edit of this screenshot: its layers and the picture they lie on. */
  async kept() {
    const had = await invoke("shot_edit_open", { id: this.clip.id });
    if (!had || this.over) return null;
    if (had.changed && (await ask(t("Another program has changed this picture since it was edited here. Which one do you want to open?"), t("Changed picture"), t("Earlier edit")))) return null;
    const src = await createImageBitmap(new Blob([await T.core.invoke("shot_original", { name: had.name })])), doc = await unpackEdit(had.doc, this.pictures.all);
    if (doc && (doc.src.w !== src.width || doc.src.h !== src.height)) throw new Error("the original has another size");
    return { ...had, src, doc };
  }
  end() {
    cpClose(false);
    this.dialog?.();
    this.auto.end();
    this.over = true;
    this.menuOpen?.();
    this.stop.abort();
    this.stage.end();
    this.pictures.end();
    this.env.look.end();
    this.env.src?.close?.();
    this.env.src = null;
    this.hist = new History(newDoc(1, 1));
    this.draft = null;
    this.root.remove();
  }

  set(doc) {
    this.pickEnd();
    this.draft = null;
    if (this.hist.set(doc)) this.changed();
  }
  live(doc) {
    this.draft = doc;
    this.placeWriting();
    this.stage.draw();
    if (this.tool === "crop") this.panel.cropSize();
  }
  keep() {
    const doc = this.draft;
    this.draft = null;
    if (doc && this.hist.set(doc)) this.changed(false);
  }
  drop() {
    this.draft = null;
    this.stage.draw();
  }
  changed(all = true) {
    this.sel = this.sel.filter((id) => layerById(this.doc, id));
    this.auto.touch();
    if (all) this.panel.show(); else this.panel.showLayers();
    this.placeWriting();
    this.buttons();
    this.stage.draw();
  }
  styleChanged() { try { localStorage.setItem(STYLE_KEY, JSON.stringify(this.style)); } catch {} }

  select(ids) {
    this.pickEnd();
    this.sel = ids;
    this.panel.show();
    this.stage.draw();
  }
  pickLayer(id) {
    this.pickEnd();
    this.writeDone();
    if (this.tool === "crop") this.use("select");
    this.select([id]);
  }
  use(id) {
    const run = toolById(id).run;
    if (run) return void (this.env.src && run(this));
    this.pickEnd();
    if (id === this.tool) return;
    if (COLOR_OF[id]) this.lastTool = id;
    this.writeDone();
    const crops = this.tool === "crop" || id === "crop", refit = this.stage.fitted;
    this.tool = id;
    this.env.bare = id === "crop";
    if (id === "crop") this.sel = [];
    if (crops && refit) this.stage.fit();
    this.panel.show();
    this.buttons();
    this.stage.draw();
  }
  undo(redo) {
    this.pickEnd();
    this.writeDone();
    this.draft = this.nudged = null;
    const before = this.stage.shown;
    if (!(redo ? this.hist.redo() : this.hist.undo())) return;
    this.changed();
    if (this.stage.fitted && JSON.stringify(before) !== JSON.stringify(this.stage.shown)) this.stage.fit();
  }
  turn(dir) {
    if (!this.env.src) return;
    this.writeDone();
    this.set(turnDoc(this.doc, dir));
    this.stage.fit();
  }
  flip(axis) {
    this.writeDone();
    this.set(flipDoc(this.doc, axis));
  }
  align(how) { this.set(alignLayers(this.doc, this.sel.filter((id) => !layerById(this.doc, id).locked), how)); }
  /** An arrow key that is held or pressed again soon moves in one step of the history. */
  nudge(dx, dy) {
    const now = performance.now(), last = this.nudged, sel = this.sel.join();
    const doc = withLayers(this.doc, this.sel.filter((id) => !layerById(this.doc, id).locked), (l) => shiftLayer(l, dx, dy));
    if (last && last.doc === this.hist.doc && last.sel === sel && now - last.at < NUDGE_JOIN) {
      this.pickEnd();
      this.draft = null;
      this.hist.extend(doc);
      this.changed(false);
    } else this.set(doc);
    this.nudged = { doc: this.hist.doc, sel, at: now };
  }
  copyLayers() {
    const layers = this.doc.layers.filter((l) => this.sel.includes(l.id));
    copied = { layers, assets: layers.filter((l) => l.asset).map((l) => [l.asset, this.pictures.all.get(l.asset)?.blob]) };
    // So that the next Ctrl+V means these and not a picture that was copied before.
    navigator.clipboard?.writeText(layers.map((l) => l.text || "").filter(Boolean).join("\n") || "Glint").catch(() => {});
  }
  async paste() {
    if (!copied) return;
    for (const [id, blob] of copied.assets) if (blob && !this.pictures.all.has(id)) this.pictures.all.set(id, { blob, src: await createImageBitmap(blob) });
    if (this.over) return;
    const by = Math.round(Math.max(...canvasSize(this.doc)) / 80), top = Math.max(0, ...this.doc.layers.filter((l) => l.type === "step").map((l) => l.seq));
    const made = copied.layers.map((l, i) => ({ ...shiftLayer(l, by, by), id: newId(), ...(l.type === "step" ? { seq: top + i + 1 } : {}) }));
    this.set({ ...this.doc, layers: [...this.doc.layers, ...made] });
    copied = { ...copied, layers: made };
    this.use("select");
    this.select(made.map((l) => l.id));
  }

  /** The next click takes a color out of the picture. */
  pickColor(then) {
    this.writeDone();
    const l = this.sel.length === 1 ? layerById(this.doc, this.sel[0]) : null, kind = l ? (l.marker ? "marker" : l.type) : COLOR_OF[this.tool] ? this.tool : this.lastTool, key = COLOR_OF[kind];
    this.picking = then || ((hex) => {
      usedColor(hex);
      if (key) this.style[kind][key] = hex;
      this.styleChanged();
      if (l && !l.locked && key) this.set(withLayer(this.doc, l.id, { [key]: hex }));
      this.panel.show();
    });
    this.buttons();
  }
  pickEnd() {
    if (!this.picking) return;
    this.picking = null;
    this.mouse = null;
    this.buttons();
    this.stage.draw();
  }
  colorAt(x, y) {
    const one = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }), ctx = one.getContext("2d", { willReadFrequently: true });
    paint(ctx, this.shownDoc, this.env, { x: Math.floor(x), y: Math.floor(y) }, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    return a ? `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}` : null;
  }
  duplicate() {
    this.writeDone();
    if (!this.sel.length) return;
    const { doc, ids } = copyLayers(this.doc, this.sel, Math.round(Math.max(...canvasSize(this.doc)) / 80));
    this.set(doc);
    this.select(ids);
  }
  remove() {
    this.pickEnd();
    const ids = this.sel.filter((id) => !layerById(this.doc, id)?.locked);
    if (!ids.length) return;
    this.writeDone(true);
    this.set(removeLayers(this.doc, ids));
  }
  refont() {
    const layers = this.doc.layers.map((l) => { const s = l.type === "text" ? sizeText(l) : l; return s.w === l.w && s.h === l.h ? l : s; });
    if (layers.some((l, i) => l !== this.doc.layers[i])) {
      // The same edit in its right size, not a change.
      const { hist } = this, was = hist.doc;
      hist.doc = { ...was, layers };
      if (hist.saved === was) hist.saved = hist.doc;
      if (this.auto.kept === was) this.auto.kept = hist.doc;
    }
    this.stage.draw();
  }

  writeNew(layer) {
    this.select([]);
    this.writeIn(layer, true);
  }
  write(id) {
    if (this.writing?.layer.id === id) return this.writing.el.focus({ preventScroll: true });
    this.writeDone();
    const l = layerById(this.doc, id);
    if (l && !l.locked) this.writeIn(l, false);
  }
  /** Words are typed in a field that lies on the picture and looks like them. */
  writeIn(layer, fresh) {
    this.writeDone();
    const el = Object.assign(document.createElement("textarea"), { className: "sx-write", spellcheck: false, value: layer.text });
    el.setAttribute("aria-label", t("Text"));
    this.writing = { el, layer, fresh };
    this.env.skip = layer.id;
    this.stage.root.append(el);
    this.placeWriting();
    el.addEventListener("input", () => this.placeWriting());
    el.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Escape") { e.preventDefault(); this.writeDone(true); } else if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); this.writeDone(); }
    });
    el.focus({ preventScroll: true });
    el.select();
    this.stage.draw();
  }
  /** Longer words grow away from the side they are aligned to. */
  reflow(l, text) {
    const s = sizeText({ ...l, text }), grown = s.w - l.w;
    return { ...s, x: l.align === "center" ? l.x - grown / 2 : l.align === "right" ? l.x - grown : l.x };
  }
  /** The text as it is now, with what the panel changed in the meantime. */
  written(text = this.writing.el.value) {
    const { layer, fresh } = this.writing, now = fresh ? layer : layerById(this.doc, layer.id);
    return now && this.reflow(now, text);
  }
  placeWriting() {
    const w = this.writing, l = w && this.written();
    if (!l) return;
    const { s } = this.stage.view, [x, y] = this.stage.toScreen(l.x, l.y), pad = padOf(l) * s;
    Object.assign(w.el.style, { left: `${x}px`, top: `${y}px`, width: `${l.w * s + 4}px`, height: `${l.h * s}px`, padding: `${pad}px`, font: fontOf(l, l.px * s), lineHeight: "1.2", color: l.color, textAlign: l.align, transform: l.rot ? `rotate(${l.rot}deg)` : "" });
  }
  writeDone(drop = false) {
    const w = this.writing;
    if (!w) return;
    const text = w.el.value.replace(/\s+$/, ""), layer = this.written(text);
    this.writing = null;
    this.env.skip = null;
    w.el.remove();
    if (!drop && layer) {
      if (w.fresh && text.trim()) { this.set(addLayer(this.doc, layer)); this.select([layer.id]); }
      else if (!w.fresh && !text.trim()) this.set(removeLayers(this.doc, [layer.id]));
      else if (!w.fresh && text !== layerById(this.doc, layer.id).text) this.set(withLayer(this.doc, layer.id, layer));
    }
    this.stage.draw();
  }

  zoomed() {
    const pct = this.root.querySelector(".sx-pct");
    if (pct) pct.textContent = `${Math.round(this.stage.view.s * this.stage.dpr * 100)}%`;
    this.placeWriting();
  }
  buttons() {
    const at = (act) => this.root.querySelector(`[data-sx="${act}"]`), ready = !!this.env.src && !this.busy;
    at("undo").disabled = !!this.locked || !this.hist.past.length;
    at("redo").disabled = !!this.locked || !this.hist.future.length;
    for (const act of ["copy", "more", "compare", "save"]) at(act).disabled = !ready;
    for (const b of this.root.querySelectorAll("[data-tool]")) { const on = b.dataset.tool === (this.picking ? "drop" : this.tool); b.classList.toggle("on", on); b.setAttribute("aria-pressed", on); }
    this.stage.root.style.cursor = this.cursor;
  }

  listen() {
    this.stop = new AbortController();
    const signal = this.stop.signal, on = (el, name, fn, more) => el.addEventListener(name, fn, { signal, ...more });
    const { root } = this.stage;
    on(this.root, "click", (e) => this.click(e));
    on(root, "pointerdown", (e) => this.down(e));
    // The browser would give the focus to the stage after a click and take it from a new text.
    on(root, "mousedown", (e) => { if (!e.target.closest("textarea")) e.preventDefault(); });
    // A mouse click on a button leaves the keyboard where it was: in the text, or free for the shortcuts.
    // Other fields, such as a layer's name, are finished by losing it.
    on(this.root, "mousedown", (e) => { if (e.target.closest("button") && !document.activeElement?.matches("input:not([type=range]):not([type=checkbox])")) e.preventDefault(); });
    on(root, "pointermove", (e) => this.move(e));
    for (const name of ["pointerup", "pointercancel"]) on(root, name, (e) => this.up(e));
    on(root, "dblclick", (e) => { const l = this.sel.length === 1 && layerById(this.doc, this.sel[0]); if (l?.type === "text" && !e.target.closest("textarea, button")) this.write(l.id); });
    on(root, "wheel", (e) => this.wheel(e), { passive: false });
    on(root, "pointerleave", () => { if (this.mouse) { this.mouse = null; this.stage.draw(); } });
    on(document, "paste", (e) => this.pasted(e));
    T.event.listen("tauri://drag-drop", ({ payload }) => this.dropped(payload)).then((off) => { if (this.over) off(); else signal.addEventListener("abort", off); });
    on(root, "contextmenu", (e) => e.preventDefault());
    const compare = this.root.querySelector('[data-sx="compare"]');
    const show = (yes) => { if (this.comparing !== yes) { this.comparing = yes; compare.classList.toggle("on", yes); this.stage.draw(); } };
    on(compare, "pointerdown", (e) => { compare.setPointerCapture(e.pointerId); show(true); });
    for (const name of ["pointerup", "pointercancel", "blur"]) on(compare, name, () => show(false));
    on(compare, "keydown", (e) => { if (e.code === "Space" || e.code === "Enter") { e.preventDefault(); show(true); } });
    on(compare, "keyup", () => show(false));
    on(window, "keyup", (e) => { if (e.code === "Space") this.space(false); });
    on(window, "blur", () => { this.space(false); this.up(); });
  }
  pasted(e) {
    if (e.target.closest?.("input, textarea") || !this.env.src || this.locked) return;
    const file = [...(e.clipboardData?.files || [])].find((f) => f.type.startsWith("image/"));
    e.preventDefault();
    if (file) this.pictures.add(file); else this.paste();
  }
  dropped(payload) {
    const files = (payload?.paths || []).filter((p) => /\.(png|jpe?g|webp|gif|bmp|svg)$/i.test(p)), k = this.stage.dpr, at = this.stage.point({ clientX: (payload?.position?.x || 0) / k, clientY: (payload?.position?.y || 0) / k });
    if (this.env.src) files.forEach((p) => this.pictures.addPath(p, at));
  }
  space(on) {
    if (this.panning === on) return;
    this.panning = on;
    this.stage.root.style.cursor = this.cursor;
  }
  down(e) {
    if (e.target.closest("textarea, .sx-zoom") || !this.env.src || this.dragging) return;
    this.writeDone();
    this.stage.root.focus({ preventScroll: true });
    if (e.button === 1 || (e.button === 0 && this.panning)) {
      e.preventDefault();
      let { clientX: x, clientY: y } = e;
      this.dragging = { move: (ev) => { this.stage.pan(ev.clientX - x, ev.clientY - y); x = ev.clientX; y = ev.clientY; }, up: () => {} };
      this.stage.root.style.cursor = "grabbing";
    } else if (e.button === 0 && this.picking) {
      const hex = this.colorAt(...this.stage.point(e)), then = this.picking;
      this.pickEnd();
      if (hex) then(hex);
    } else if (e.button === 0) {
      this.dragging = this.toolNow.down(this, e, ...this.stage.point(e));
    }
    if (this.dragging) try { this.stage.root.setPointerCapture(e.pointerId); } catch {}
  }
  move(e) {
    if (this.dragging) return this.dragging.move(e, ...this.stage.point(e));
    if (this.picking) { this.mouse = this.stage.point(e); return this.stage.draw(); }
    this.toolNow.hover?.(this, e, ...this.stage.point(e));
  }
  up() {
    const d = this.dragging;
    if (!d) return;
    this.dragging = null;
    d.up();
    this.stage.root.style.cursor = this.cursor;
    this.panel.show();
  }
  wheel(e) {
    e.preventDefault();
    if (!this.env.src) return;
    const b = this.stage.root.getBoundingClientRect(), k = b.width / this.stage.root.clientWidth || 1;
    const step = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
    this.stage.zoomTo(this.stage.view.s * Math.exp(-Math.max(-240, Math.min(240, step)) / 500), (e.clientX - b.left) / k, (e.clientY - b.top) / k);
  }

  click(e) {
    const tool = e.target.closest("[data-tool]");
    if (tool) return this.use(tool.dataset.tool);
    const b = e.target.closest("[data-sx]");
    if (!b || b.disabled) return;
    this.act(b.dataset.sx, b);
  }
  act(name, b) {
    switch (name) {
      case "close": return void this.host.leave();
      case "undo": return this.undo(false);
      case "redo": return this.undo(true);
      case "in": return this.stage.zoomStep(1);
      case "out": return this.stage.zoomStep(-1);
      case "actual": return this.stage.actual();
      case "fit": return this.stage.fit();
      case "copy": return void this.copy();
      case "save": return void this.save("copy");
      case "more": return this.menu(b);
      case "replace": return void this.save("replace");
      case "save-as": return void this.save("file");
      case "export": this.writeDone(); this.keep(); return openExport(this);
    }
  }
  menu(anchor) {
    if (this.menuOpen) return this.menuOpen();
    const el = document.createElement("div");
    el.className = "menu sx-menu";
    el.setAttribute("role", "menu");
    el.innerHTML = [["export", t("Export…")], ["save-as", t("Save as…")], ...(this.clip.path ? [["replace", t("Replace original")]] : [])].map(([act, label]) => `<button type="button" role="menuitem" data-sx="${act}">${esc(label)}</button>`).join("");
    this.root.append(el);
    const r = anchor.getBoundingClientRect(), box = this.root.getBoundingClientRect(), k = box.width / this.root.offsetWidth || 1;
    el.style.top = `${(r.bottom - box.top) / k + 4}px`;
    el.style.right = `${(box.right - r.right) / k}px`;
    const away = (e) => { if (!anchor.contains(e.target)) setTimeout(() => this.menuOpen?.()); };
    this.menuOpen = () => { this.menuOpen = null; el.remove(); window.removeEventListener("click", away, true); };
    window.addEventListener("click", away, true);
    el.firstElementChild.focus();
  }

  /** `closes`: the editor closes after it, so nothing may be drawn that would not be in the saved picture. */
  async work(run, closes) {
    if (this.busy || !this.env.src) return;
    this.writeDone();
    this.keep();
    this.busy = true;
    let free;
    if (closes) this.lock(new Promise((r) => { free = r; }));
    this.buttons();
    try { return await run(); } catch (e) { fail(e); } finally {
      this.busy = false;
      if (closes) this.lock(null);
      free?.();
      if (!this.over) this.buttons();
    }
  }
  lock(until) {
    this.locked = until;
    if (until) { this.up(); this.keep(); }
    for (const el of this.root.querySelectorAll(".sx-tools, .sx-stage, .sx-side")) el.inert = !!until;
  }
  copy() { return this.save("clipboard"); }
  /** `made` is a picture that the export dialog has ready. */
  save(mode, made = null) {
    return this.work(async () => {
      // The saved picture takes the draft over, and with it the layers. A draft from before is not the picture that is saved.
      let layers = "", lost = false;
      if (mode !== "clipboard" && mode !== "file") {
        try { await this.auto.now(true); layers = this.auto.own; } catch (e) {
          if (mode === "replace") throw e;
          console.error("Glint: the layers could not be kept", e);
          lost = true;
        }
      }
      const meta = await (made ? sendMade(made, mode, this.clip.id, layers) : sendPicture(this, mode, layers));
      if (mode === "clipboard") return flash(t("Screenshot copied. Paste it anywhere."));
      if (!meta) return;
      if (mode === "file") return flash(t("Saved as “{title}”", { title: meta.title }));
      if (lost || (layers && !meta.layers && this.doc !== this.plain)) return this.host.savedFlat(meta);
      this.hist.saved = this.hist.doc;
      this.host.saved(this, meta, mode === "replace");
    }, mode !== "clipboard" && mode !== "file");
  }

  key(e) {
    const typing = e.target.closest?.("input:not([type=range]):not([type=checkbox]), textarea"), ctrl = e.ctrlKey || e.metaKey;
    if (typing || this.locked) return true;
    // Wherever the focus went, the next letter still belongs to the text. It lands in the field that has the focus by then.
    const plain = !ctrl && !e.altKey, shift = e.shiftKey, list = e.target.closest?.("select"), own = e.target.closest?.("button, input[type=checkbox]") && ["Space", "Enter"].includes(e.code);
    if (this.writing && plain && !own && (e.key.length === 1 || ["Process", "Dead"].includes(e.key) || ["Backspace", "Delete", "Enter", "NumpadEnter"].includes(e.code))) {
      e.stopImmediatePropagation();
      if (/Enter$/.test(e.code) && !shift) { e.preventDefault(); this.writeDone(); } else this.writing.el.focus({ preventScroll: true });
      return true;
    }
    if (list && plain && !["Escape", "Backspace", "Delete"].includes(e.code)) return true;
    if (e.code === "Space" && !e.target.closest?.("button")) { e.preventDefault(); this.space(true); return true; }
    const run = this.shortcut(e, ctrl);
    if (run) { e.preventDefault(); run(); }
    return true;
  }
  shortcut(e, ctrl) {
    const { code, shiftKey: shift } = e;
    if (code === "Escape") return () => this.escape();
    if (e.altKey) return null;
    if (ctrl) return {
      KeyZ: () => this.undo(shift), KeyY: () => this.undo(true), KeyS: () => this.save("copy"), KeyC: () => (this.sel.length ? this.copyLayers() : this.copy()), KeyA: () => { this.use("select"); this.select(this.doc.layers.filter((l) => !l.locked && !l.hidden).map((l) => l.id)); },
      KeyD: () => this.duplicate(), Digit0: () => this.stage.fit(), Digit1: () => this.stage.actual(), Equal: () => this.stage.zoomStep(1), Minus: () => this.stage.zoomStep(-1),
    }[code];
    if (code === "Delete" || code === "Backspace") return () => this.remove();
    const arrow = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[code], far = shift ? 10 : 1;
    if (arrow) return this.sel.length && !this.writing && !e.target.closest?.("input, .sx-layers") ? () => this.nudge(arrow[0] * far, arrow[1] * far) : null;
    const tool = !shift && !this.writing && TOOLS.find((x) => `Key${x.key}` === code);
    return tool ? () => this.use(tool.id) : null;
  }
  escape() {
    if (this.menuOpen) return this.menuOpen();
    if (this.dragging) { this.dragging = null; this.guides = []; this.marquee = null; return this.drop(); }
    if (this.picking) return this.pickEnd();
    if (this.writing) return this.writeDone(true);
    if (this.sel.length) return this.select([]);
    if (this.tool !== "select") return this.use("select");
    this.host.leave();
  }
}
