import { canvasSize, clampRect, layerById, LENSES, moveLayer, straightenDoc, visibleRect, withLayer } from "./doc.js";
import { fitRatio, RATIOS, ratioValue } from "./crop.js";
import { sizeText } from "./text.js";
import { bubbleTail, COLORS, layerIcon, layerName, outlineFor, shadowFor, unit } from "./tools.js";
import { pictureHtml } from "./page.js";
import { colorRows, usedColor } from "./colors.js";
import { ICONS } from "./icons.js";

const round = (v, d = 1) => Math.round(v * 10 ** d) / 10 ** d;

/** The right side: settings of the tool or of the selected layer, and the list of layers. */
export class Panel {
  constructor(ed, root) {
    this.ed = ed;
    this.body = root.querySelector(".sx-set");
    this.list = root.querySelector(".sx-layers");
    this.fields = new Map();
    this.body.addEventListener("input", (e) => this.changed(e, false));
    this.body.addEventListener("change", (e) => this.changed(e, true));
    this.body.addEventListener("click", (e) => this.clicked(e));
    this.list.addEventListener("click", (e) => this.listClicked(e));
    this.list.addEventListener("dblclick", (e) => { const row = e.target.closest("[data-layer]"); if (row && !e.target.closest("button, input")) this.rename(row); });
    this.list.addEventListener("pointerdown", (e) => this.dragRow(e));
  }

  field(spec) {
    const id = `f${this.fields.size}`;
    this.fields.set(id, spec);
    return id;
  }
  slider(label, { get, set, min, max, step = 1, unit: u = "" }) {
    const id = this.field({ kind: "slider", get, set, u }), v = get();
    return `<label class="sx-row sx-slide"><span>${esc(label)}</span><output data-out="${id}">${round(v, 2)}${u}</output><input type="range" class="range" data-f="${id}" min="${min}" max="${max}" step="${step}" value="${v}" aria-label="${esc(label)}"></label>`;
  }
  toggle(label, { get, set }) {
    const id = this.field({ kind: "toggle", get, set });
    return `<label class="sx-row"><span>${esc(label)}</span><span class="switch"><input type="checkbox" data-f="${id}"${get() ? " checked" : ""}><i></i></span></label>`;
  }
  choice(label, options, { get, set }) {
    const id = this.field({ kind: "choice", get, set }), now = get();
    return `<div class="sx-row sx-stack"><span>${esc(label)}</span><div class="sx-chips" role="group" aria-label="${esc(label)}">${options.map(([v, name, icon]) => `<button type="button" class="chip${v === now ? " active" : ""}" data-f="${id}" data-val="${esc(String(v))}" aria-pressed="${v === now}"${icon ? ` title="${esc(name)}" aria-label="${esc(name)}"` : ""}>${icon || esc(name)}</button>`).join("")}</div></div>`;
  }
  color(label, { get, set, none = false }) {
    const id = this.field({ kind: "color", get, set, label }), now = get();
    const own = now && !COLORS.includes(now);
    return `<div class="sx-row sx-stack"><span>${esc(label)}</span><div class="sx-colors">${none ? `<button type="button" class="sx-color none${now ? "" : " on"}" data-f="${id}" data-val="" title="${esc(t("None"))}" aria-label="${esc(t("None"))}"></button>` : ""}${COLORS.map((c) => `<button type="button" class="sx-color${c === now ? " on" : ""}" data-f="${id}" data-val="${c}" style="--c:${c}" title="${esc(c)}" aria-label="${esc(c)}"></button>`).join("")}<button type="button" class="sx-color pick${own ? " on" : ""}" data-f="${id}" data-pick style="--c:${own ? esc(now) : "transparent"}" title="${esc(t("Pick a color"))}" aria-label="${esc(t("Pick a color"))}">${own ? "" : ICONS.plus}</button></div></div>`;
  }
  select(label, options, { get, set }) {
    const id = this.field({ kind: "select", get, set }), now = get();
    return `<label class="sx-row"><span>${esc(label)}</span><select class="field" data-f="${id}">${options.map(([v, name]) => `<option value="${esc(v)}"${v === now ? " selected" : ""}>${esc(name)}</option>`).join("")}</select></label>`;
  }
  font(label, { get, set }) {
    const id = this.field({ kind: "select", get, set });
    if (!FONTS.sys) fontSystemList().then(() => { if (this.body.isConnected) this.show(); });
    return `<label class="sx-row"><span>${esc(label)}</span><select class="field" data-f="${id}">${fontOptionsHtml(get())}</select></label>`;
  }
  /** Width and height, for a crop of an exact size. */
  size(get, set) {
    const now = get(), one = (axis, label) => {
      const id = this.field({ kind: "number", get: () => get()[axis], set: (v) => set({ ...get(), [axis]: v }) });
      return `<input type="number" class="field sx-num" data-f="${id}" min="1" max="99999" step="1" value="${now[axis]}" aria-label="${esc(label)}" title="${esc(label)}">`;
    };
    return `<div class="sx-row"><span>${esc(t("Size"))}</span><span class="sx-size">${one("w", t("Width"))}×${one("h", t("Height"))}</span></div>`;
  }
  button(label, icon, run, { wide = true, off = () => false } = {}) {
    const id = this.field({ kind: "button", run, off });
    return `<button type="button" class="btn sm${wide ? " wide" : ""}" data-f="${id}"${off() ? " disabled" : ""}>${icon || ""}<span>${esc(label)}</span></button>`;
  }

  changed(e, end) {
    const spec = this.fields.get(e.target.dataset?.f);
    if (!spec || !["slider", "toggle", "select", "number"].includes(spec.kind) || (spec.kind !== "slider" && !end)) return;
    const v = spec.kind === "toggle" ? e.target.checked : spec.kind === "select" ? e.target.value : +e.target.value;
    if (spec.kind === "number" && !(v >= 1)) return void (e.target.value = spec.get());
    if (spec.kind === "slider") this.body.querySelector(`[data-out="${e.target.dataset.f}"]`).textContent = `${round(v, 2)}${spec.u}`;
    spec.set(v);
    if (end) this.ed.keep();
    if (end && spec.kind !== "slider") this.show();
    else if (end) for (const [id, f] of this.fields) if (f.off) this.body.querySelector(`[data-f="${id}"]`).disabled = f.off();
  }
  clicked(e) {
    const b = e.target.closest("button[data-f]"), spec = b && this.fields.get(b.dataset.f);
    if (!spec || b.disabled) return;
    if (spec.kind === "button") return void spec.run();
    if ("pick" in b.dataset) return this.pick(b, spec);
    spec.set(b.dataset.val === "" ? null : b.dataset.val);
    this.ed.keep();
    this.show();
  }
  pick(b, spec) {
    const was = spec.get();
    cpOpen("", b, { name: spec.label, hex: was || "#ffffff", reset: was || "#ffffff", onPreview: (hex) => { if (hex !== spec.get()) spec.set(hex); }, onKeep: (hex) => { usedColor(hex); spec.set(hex); this.ed.keep(); this.show(); }, onCancel: () => { if (spec.get() !== was) spec.set(was); this.ed.drop(); this.show(); } });
    colorRows(this.ed, spec, () => this.show());
  }

  show() {
    const { ed } = this;
    this.fields.clear();
    this.after = null;
    const layer = ed.sel.length === 1 ? layerById(ed.doc, ed.sel[0]) : null, tool = ed.toolNow;
    let title, html;
    if (tool.id === "crop") [title, html] = [tool.name(), this.crop()];
    else if (layer) [title, html] = [layerName(layer), this.layer(layer)];
    else if (ed.sel.length > 1) [title, html] = [t("{n} layers", { n: ed.sel.length }), this.many()];
    else if (tool.id === "read") [title, html] = [tool.name(), ed.reader.panel(this)];
    else if (tool.id === "select" || tool.id === "drop") [title, html] = [t("Picture"), pictureHtml(this)];
    else [title, html] = [tool.name(), this.style(tool.id)];
    const same = this.shownAs === title + ed.tab, at = this.body.scrollTop;
    this.shownAs = title + ed.tab;
    this.body.innerHTML = `<h3 class="sx-h">${esc(title)}</h3>${html}`;
    this.body.scrollTop = same ? at : 0;
    this.after?.();
    this.showLayers();
    // The control that was used is gone now, and with it the focus.
    ed.writing?.el.focus({ preventScroll: true });
  }

  turns() {
    return `<div class="sx-pair">${this.button(t("Turn left"), ICONS.rotL, () => this.ed.turn(-1))}${this.button(t("Turn right"), ICONS.rotR, () => this.ed.turn(1))}</div>`;
  }
  crop() {
    const { ed } = this, names = { free: t("Free"), orig: t("Original") }, [w, h] = canvasSize(ed.doc);
    const setRatio = (key) => {
      ed.cropKey = key;
      const ratio = ratioValue(key, w, h);
      if (ratio) ed.live({ ...ed.doc, crop: fitRatio(ed.doc.crop || { x: 0, y: 0, w, h }, ratio) });
    };
    const setSize = (to) => {
      const c = visibleRect(ed.doc);
      ed.cropKey = "free";
      ed.live({ ...ed.doc, crop: clampRect({ x: c.x + (c.w - to.w) / 2, y: c.y + (c.h - to.h) / 2, w: to.w, h: to.h }, w, h, 1) });
    };
    let from = null;
    const straighten = (v) => { from ||= ed.doc; ed.live(straightenDoc(from, v)); };
    return this.choice(t("Shape"), RATIOS.map(([k]) => [k, names[k] || k]), { get: () => ed.cropKey, set: setRatio })
      + this.size(() => visibleRect(ed.doc), setSize)
      + this.slider(t("Straighten"), { min: -45, max: 45, step: 0.5, unit: "°", get: () => ed.doc.view.angle, set: straighten })
      + this.turns()
      + `<div class="sx-pair">${this.button(t("Mirror"), ICONS.flipX, () => ed.flip("x"))}${this.button(t("Upside down"), ICONS.flipY, () => ed.flip("y"))}</div>`
      + this.button(t("Reset"), "", () => { ed.cropKey = "free"; ed.set({ ...straightenDoc(ed.doc, 0), crop: null }); }, { off: () => !ed.doc.crop && !ed.doc.view.angle });
  }
  align() {
    const names = [["left", t("Align left"), ICONS.aLeft], ["center", t("Center horizontally"), ICONS.aCenter], ["right", t("Align right"), ICONS.aRight], ["top", t("Align top"), ICONS.aTop], ["middle", t("Center vertically"), ICONS.aMiddle], ["bottom", t("Align bottom"), ICONS.aBottom]];
    return `<div class="sx-row sx-stack"><span>${esc(t("Align"))}</span><div class="sx-aligns">${names.map(([how, name, icon]) => { const id = this.field({ kind: "button", run: () => this.ed.align(how) }); return `<button type="button" class="sx-btn" data-f="${id}" title="${esc(name)}" aria-label="${esc(name)}">${icon}</button>`; }).join("")}</div></div>`;
  }
  ends() { return `<div class="sx-pair">${this.button(t("Duplicate"), ICONS.double, () => this.ed.duplicate())}${this.button(t("Delete"), ICONS.trash, () => this.ed.remove())}</div>`; }
  many() { return this.align() + this.ends(); }

  /** What the settings of a kind of layer read and write: the layer when there is one, or what the next one gets. */
  bind(type, l) {
    const { ed } = this, u = unit(ed.doc), style = ed.style[type];
    const put = (patch, next) => {
      Object.assign(style, next);
      ed.styleChanged();
      if (l) ed.live(withLayer(ed.doc, l.id, (now) => (type === "text" ? sizeText({ ...now, ...patch(now) }) : { ...now, ...patch(now) })));
      else {
        const w = type === "text" && ed.writing;
        if (w) { w.layer = sizeText({ ...w.layer, ...patch(w.layer) }); ed.placeWriting(); }
        ed.stage.draw();
      }
    };
    const now = () => (l && layerById(ed.doc, l.id)) || l;
    return { u, style, put, now };
  }
  opacity(l) {
    if (!l || LENSES.has(l.type)) return "";
    const { ed } = this;
    return this.slider(t("Opacity"), { min: 5, max: 100, unit: " %", get: () => Math.round((layerById(ed.doc, l.id)?.opacity ?? 1) * 100), set: (v) => ed.live(withLayer(ed.doc, l.id, { opacity: v / 100 })) });
  }
  layer(l) { return (l.locked ? "" : this.style(l.type === "pen" && l.marker ? "marker" : l.type, l) + this.opacity(l) + this.align()) + this.ends(); }

  /** The settings of one kind of layer. Each one reads and writes the layer, or without one what the next gets. */
  style(type, l = null) {
    const { u, style, put, now } = this.bind(type, l), { ed } = this;
    const own = (key, next = key) => ({ get: () => (l ? now()[key] : style[next]), set: (v) => put(() => ({ [key]: v }), { [next]: v }) });
    const sized = (key, next, least = 0) => ({ get: () => (l ? round((now()[key] || 0) / u) : style[next]), set: (v) => put(() => ({ [key]: Math.max(least, v * u) }), { [next]: v }) });
    const color = (label, key, next = key, more) => this.color(label, { ...own(key, next), ...more });
    const thickness = (max = 20) => this.slider(t("Thickness"), { min: 1, max, step: 0.5, ...sized("sw", "size", 1) });
    const shadow = () => this.toggle(t("Shadow"), { get: () => (l ? !!now().shadow : style.shadow), set: (v) => put(() => ({ shadow: shadowFor(ed.doc, v) }), { shadow: v }) });
    const shape = () => this.choice(t("Shape"), [["ellipse", t("Round"), ICONS.round], ["rect", t("Square"), ICONS.square]], own("shape"));
    switch (type) {
      case "pen": return color(t("Color"), "stroke") + thickness() + shadow();
      case "marker": return color(t("Color"), "stroke") + thickness(60) + (l ? "" : this.slider(t("Opacity"), { min: 10, max: 100, unit: " %", get: () => Math.round(style.opacity * 100), set: (v) => put(null, { opacity: v / 100 }) }));
      case "eraser": return this.slider(t("Size"), { min: 2, max: 80, ...sized("size", "size") });
      case "arrow": return color(t("Color"), "stroke") + thickness()
        + this.choice(t("Ends"), [[0, t("None"), ICONS.line], [1, t("One arrow"), ICONS.arrow], [2, t("Two arrows"), ICONS.arrowTwo]], { get: () => (l ? now().heads ?? 1 : style.heads), set: (v) => put(() => ({ heads: +v }), { heads: +v }) })
        + shadow();
      case "rect": case "ellipse": return color(t("Outline"), "stroke", "stroke", { none: true }) + color(t("Fill"), "fill", "fill", { none: true }) + thickness()
        + (type === "rect" ? this.slider(t("Rounded corners"), { min: 0, max: 100, ...sized("radius", "radius") }) : "") + shadow();
      case "text": return this.words(l, own);
      case "step": return color(t("Color"), "color") + this.slider(t("Size"), { min: 6, max: 80, get: () => (l ? round(now().w / 2 / u) : style.size), set: (v) => put((x) => ({ x: x.x + x.w / 2 - v * u, y: x.y + x.h / 2 - v * u, w: v * 2 * u, h: v * 2 * u }), { size: v }) })
        + this.slider(t("Start at"), { min: 1, max: 50, get: () => ed.doc.stepsFrom || 1, set: (v) => ed.live({ ...ed.doc, stepsFrom: v }) }) + shadow();
      case "hide": {
        const mode = l ? now().mode : style.mode;
        return this.choice(t("Type"), [["solid", t("Solid box")], ["pixelate", t("Pixelate")], ["blur", t("Blur")]], own("mode"))
          + (mode === "solid" ? color(t("Color"), "color") : this.slider(t("Strength"), { min: 1, max: 6, step: 0.5, ...own("strength") }));
      }
      case "spot": return shape() + this.slider(t("Darkness"), { min: 10, max: 100, unit: " %", get: () => Math.round((l ? now().dim : style.dim) * 100), set: (v) => put(() => ({ dim: v / 100 }), { dim: v / 100 }) })
        + this.slider(t("Soft edge"), { min: 0, max: 60, ...sized("soft", "soft") }) + ((l ? now().shape : style.shape) === "rect" ? this.slider(t("Rounded corners"), { min: 0, max: 100, ...sized("radius", "radius") }) : "");
      case "mag": return shape() + this.slider(t("Zoom"), { min: 1.5, max: 10, step: 0.5, unit: "×", ...own("zoom") }) + color(t("Outline"), "stroke") + this.slider(t("Thickness"), { min: 1, max: 20, step: 0.5, ...sized("sw", "line", 1) }) + this.toggle(t("Connecting line"), own("link"));
      case "image": return (l ? this.slider(t("Rounded corners"), { min: 0, max: 100, ...sized("radius", "radius") }) : "") + shadow() + (l ? this.button(t("Save as watermark"), ICONS.image, () => ed.pictures.keepMark(l)) : "") + ed.pictures.marksHtml((spec) => this.field(spec));
    }
    return "";
  }
  words(l, own) {
    const { u, style, put, now } = this.bind("text", l), { ed } = this;
    const words = (x, box) => ({ box, outline: box ? null : x.outline });
    return (l ? this.button(t("Edit text"), ICONS.text, () => ed.write(l.id)) : "")
      + this.color(t("Color"), { get: () => (l ? now().color : style.color), set: (v) => put((x) => ({ color: v, outline: x.outline ? outlineFor(v) : null }), { color: v }) })
      + this.slider(t("Size"), { min: 8, max: 120, get: () => (l ? round(now().px / u, 0) : style.size), set: (v) => put(() => ({ px: v * u }), { size: v }) })
      + this.font(t("Font"), { get: () => (l ? now().font : style.font), set: (v) => { fontLoad(v).then(() => ed.refont()); put(() => ({ font: v }), { font: v }); } })
      + this.choice(t("Alignment"), [["left", t("Left"), ICONS.left], ["center", t("Center"), ICONS.center], ["right", t("Right"), ICONS.right]], own("align"))
      + this.toggle(t("Outline"), { get: () => (l ? !!now().outline : style.outline), set: (v) => put((x) => ({ outline: v ? outlineFor(x.color) : null }), { outline: v }) })
      + this.toggle(t("Shadow"), { get: () => (l ? !!now().shadow : style.shadow), set: (v) => put(() => ({ shadow: shadowFor(ed.doc, v) }), { shadow: v }) })
      + this.color(t("Background"), { none: true, get: () => (l ? now().box : style.box), set: (v) => put((x) => ({ ...words(x, v), ...(v ? {} : { tail: null }) }), { box: v, ...(v ? {} : { bubble: false }) }) })
      + this.toggle(t("Speech bubble"), { get: () => (l ? !!now().tail : style.bubble), set: (v) => put((x) => (v ? { ...words(x, x.box || "#111111"), tail: bubbleTail(x) } : { tail: null }), { bubble: v }) });
  }

  cropSize() {
    const r = visibleRect(this.ed.doc);
    this.body.querySelectorAll(".sx-num").forEach((n, i) => { if (n !== document.activeElement) n.value = i ? r.h : r.w; });
  }

  showLayers() {
    const { ed } = this;
    if (this.renaming) return;
    const layers = [...ed.doc.layers].reverse(), now = JSON.stringify(layers.map((l) => [l.id, l.type, layerName(l), !!l.hidden, !!l.locked]));
    // The rows stay the same ones, or a double click would hit two different ones.
    if (now === this.listed) {
      for (const row of this.list.querySelectorAll("[data-layer]")) { const on = ed.sel.includes(row.dataset.layer); row.classList.toggle("on", on); row.setAttribute("aria-selected", on); }
      return;
    }
    this.listed = now;
    this.list.innerHTML = layers.length ? layers.map((l) => {
      const name = layerName(l), eye = l.hidden ? t("Show") : t("Hide"), lock = l.locked ? t("Unlock") : t("Lock");
      return `<div class="sx-layer${ed.sel.includes(l.id) ? " on" : ""}${l.hidden ? " off" : ""}" data-layer="${l.id}" role="option" aria-selected="${ed.sel.includes(l.id)}"><span class="sx-li">${ICONS[layerIcon(l)] || ICONS.rect}</span><span class="sx-ln">${esc(name)}</span><button type="button" data-l="lock" class="${l.locked ? "on" : ""}" title="${esc(lock)}" aria-label="${esc(lock)}">${l.locked ? ICONS.lock : ICONS.unlock}</button><button type="button" data-l="hide" class="${l.hidden ? "on" : ""}" title="${esc(eye)}" aria-label="${esc(eye)}">${l.hidden ? ICONS.eyeOff : ICONS.eye}</button></div>`;
    }).join("") : `<div class="sx-none">${esc(t("No layers"))}</div>`;
  }
  listClicked(e) {
    const row = e.target.closest("[data-layer]"), b = e.target.closest("[data-l]"), { ed } = this;
    if (!row) return;
    const id = row.dataset.layer;
    if (!b) return;
    ed.writeDone();
    if (!layerById(ed.doc, id)) return;
    const key = b.dataset.l === "hide" ? "hidden" : "locked";
    ed.set(withLayer(ed.doc, id, (l) => ({ [key]: !l[key] })));
    if (key === "hidden" && layerById(ed.doc, id).hidden) ed.select(ed.sel.filter((x) => x !== id));
  }
  rename(row) {
    const { ed } = this, l = layerById(ed.doc, row.dataset.layer), at = row.querySelector(".sx-ln");
    if (!l) return;
    const input = Object.assign(document.createElement("input"), { className: "field sx-name", value: layerName(l), maxLength: 60, spellcheck: false });
    this.renaming = true;
    at.replaceWith(input);
    input.focus();
    input.select();
    const done = (keep) => {
      if (!this.renaming) return;
      this.renaming = false;
      this.listed = "";
      const name = input.value.trim();
      if (keep && name !== layerName(l) && layerById(ed.doc, l.id)) ed.set(withLayer(ed.doc, l.id, { name }));
      this.showLayers();
    };
    input.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Enter") done(true); else if (e.key === "Escape") done(false); });
    input.addEventListener("blur", () => done(true));
  }
  dragRow(e) {
    const row = e.target.closest("[data-layer]"), { ed } = this;
    if (!row || e.button || e.target.closest("button, input")) return;
    const id = row.dataset.layer, y0 = e.clientY;
    ed.pickLayer(id, e);
    let going = false, to = -1;
    const rows = () => [...this.list.querySelectorAll("[data-layer]")];
    const stop = new AbortController(), on = (el, name, fn) => el.addEventListener(name, fn, { signal: AbortSignal.any([stop.signal, ed.stop.signal]) });
    const move = (ev) => {
      if (!(ev.buttons & 1)) return drop();
      if (!going && Math.abs(ev.clientY - y0) < 5) return;
      if (!going) this.list.setPointerCapture(ev.pointerId);
      going = true;
      const all = rows(), at = all.findIndex((r) => { const b = r.getBoundingClientRect(); return ev.clientY < b.top + b.height / 2; });
      to = at < 0 ? all.length : at;
      all.forEach((r, i) => { r.classList.toggle("before", i === to); r.classList.toggle("after", to === all.length && i === all.length - 1); r.classList.toggle("moving", r.dataset.layer === id); });
    };
    const drop = () => { stop.abort(); rows().forEach((r) => r.classList.remove("before", "after", "moving")); };
    const up = () => {
      drop();
      if (!going) return;
      this.listed = "";
      const n = ed.doc.layers.length, from = n - 1 - ed.doc.layers.findIndex((l) => l.id === id);
      const place = to > from ? to - 1 : to;
      ed.set(moveLayer(ed.doc, id, n - 1 - place));
      this.showLayers();
    };
    on(window, "pointermove", move);
    on(window, "pointerup", up);
    on(window, "pointercancel", drop);
    on(window, "blur", drop);
  }
}
