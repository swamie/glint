import { newId } from "./doc.js";
import { FILTERS, keepFilters, ownFilters } from "./filters.js";
import { cardRect, frameOf, outSize, SIZES, sizeOf } from "./frame.js";
import { ICONS } from "./icons.js";
import { ADJUST, autoAdjust, FROM_ZERO } from "./look.js";
import { paint } from "./render.js";

const NAMES = {
  exposure: () => t("Exposure"), contrast: () => t("Contrast"), highlights: () => t("Highlights"), shadows: () => t("Shadows"), saturation: () => t("Saturation"), vibrance: () => t("Vibrance"),
  temperature: () => t("Temperature"), tint: () => t("Tint"), sharpness: () => t("Sharpness"), vignette: () => t("Vignette"), grain: () => t("Grain"),
};
const GRADIENTS = [["#7a4fd0", "#1b2233"], ["#ff7a59", "#8a2be2"], ["#0a84ff", "#34c7b9"], ["#ffcc00", "#ff3b30"], ["#f5f7fa", "#b8c6db"], ["#232526", "#5b6467"]];
const THUMB = [76, 46];

/** Settings of the picture itself, shown while no layer is selected. */
export function pictureHtml(panel) {
  const { ed } = panel, tabs = [["size", t("Size")], ["adjust", t("Adjust")], ["filters", t("Filters")], ["background", t("Background")], ["templates", t("Templates")]];
  const tab = { size, adjust, filters, background, templates }[ed.tab];
  return `<div class="sx-chips sx-tabs" role="tablist">${tabs.map(([id, name]) => { const f = panel.field({ kind: "button", run: () => { ed.tab = id; panel.show(); } }); return `<button type="button" role="tab" class="chip${id === ed.tab ? " active" : ""}" data-f="${f}" data-part="${id}" aria-selected="${id === ed.tab}">${esc(name)}</button>`; }).join("")}</div>${tab(panel, ed)}`;
}

function size(panel, ed) {
  const { w, h } = outSize(ed.doc);
  return `<div class="sx-row"><span>${esc(t("Pixels"))}</span><span class="sx-dim">${w} × ${h}</span></div>`
    + panel.choice(t("Shape"), SIZES.map((s) => [s.id, s.name ? s.name() : s.id]), { get: () => sizeOf(ed.doc).id, set: (id) => ed.live({ ...ed.doc, size: id === "original" ? null : id }) })
    + panel.turns();
}

function adjust(panel, ed) {
  const put = (more) => {
    const all = Object.fromEntries(Object.entries({ ...ed.doc.adjust, ...more }).filter(([, v]) => v));
    ed.live({ ...ed.doc, adjust: Object.keys(all).length ? all : null });
  };
  return `<div class="sx-pair">${panel.button(t("Auto"), ICONS.auto, () => { put({ exposure: 0, contrast: 0, highlights: 0, shadows: 0, vibrance: 0, ...autoAdjust(ed.env.src) }); ed.keep(); panel.show(); })}${panel.button(t("Reset"), "", () => { ed.set({ ...ed.doc, adjust: null }); }, { off: () => !ed.doc.adjust })}</div>`
    + ADJUST.map((k) => panel.slider(NAMES[k](), { min: FROM_ZERO.has(k) ? 0 : -100, max: 100, get: () => ed.doc.adjust?.[k] || 0, set: (v) => put({ [k]: v }) })).join("");
}

function filters(panel, ed) {
  const own = ownFilters(), now = ed.doc.filter, all = [{ id: "", name: () => t("None") }, ...FILTERS, ...own.map((f) => ({ ...f, name: () => f.name, own: true }))];
  const use = (f) => ed.live({ ...ed.doc, filter: f.id ? { id: f.id, look: f.look, strength: now?.strength ?? 1 } : null });
  const cards = all.map((f) => {
    const on = f.id === (now?.id || ""), id = panel.field({ kind: "button", run: () => { use(f); ed.keep(); panel.show(); } });
    const drop = f.own ? panel.field({ kind: "button", run: () => { keepFilters(ownFilters().filter((x) => x.id !== f.id)); panel.show(); } }) : "";
    return `<span class="sx-filter${on ? " on" : ""}"><button type="button" data-f="${id}" aria-pressed="${on}" title="${esc(f.name())}"><canvas data-thumb="${esc(f.id)}"></canvas><span>${esc(f.name())}</span></button>${drop ? `<button type="button" class="sx-x" data-f="${drop}" title="${esc(t("Delete"))}" aria-label="${esc(t("Delete"))}">${ICONS.x}</button>` : ""}</span>`;
  }).join("");
  panel.after = () => drawThumbs(panel, ed, all);
  const keep = async () => {
    const name = (await askText(t("Filter name"), "", t("Save")))?.trim();
    if (!name || ed.over) return;
    const f = { id: newId(), name, look: joined(ed.doc) };
    try { keepFilters([...ownFilters(), f]); } catch (e) { return fail(e); }
    ed.set({ ...ed.doc, adjust: null, filter: { id: f.id, look: f.look, strength: 1 } });
  };
  return (now ? panel.slider(t("Strength"), { min: 0, max: 100, unit: " %", get: () => Math.round(ed.doc.filter.strength * 100), set: (v) => ed.live({ ...ed.doc, filter: { ...ed.doc.filter, strength: v / 100 } }) }) : "")
    + `<div class="sx-filters">${cards}</div>` + panel.button(t("Save as filter"), ICONS.plus, keep, { off: () => !now && !ed.doc.adjust });
}
/** Adjustments and filter as one look. */
function joined(doc) {
  const look = { ...doc.adjust };
  for (const [k, v] of Object.entries(doc.filter?.look || {})) look[k] = Array.isArray(v) ? v.map((x) => x * doc.filter.strength) : Math.min(100, Math.max(-100, (look[k] || 0) + v * doc.filter.strength));
  return look;
}
function drawThumbs(panel, ed, all) {
  const k = window.devicePixelRatio || 1, bare = { ...ed.doc, layers: [], frame: null }, r = cardRect(bare), scale = Math.max((THUMB[0] * k) / r.w, (THUMB[1] * k) / r.h);
  for (const c of panel.body.querySelectorAll("[data-thumb]")) {
    const f = all.find((x) => x.id === c.dataset.thumb);
    [c.width, c.height] = THUMB.map((v) => Math.round(v * k));
    paint(c.getContext("2d"), { ...bare, filter: f.id ? { id: f.id, look: f.look, strength: 1 } : null }, ed.env, { x: r.x + (r.w - c.width / scale) / 2, y: r.y + (r.h - c.height / scale) / 2 }, scale);
  }
}

function background(panel, ed) {
  const f = frameOf(ed.doc), put = (more) => ed.live({ ...ed.doc, frame: { ...frameOf(ed.doc), ...more } });
  const own = (key) => ({ get: () => frameOf(ed.doc)[key], set: (v) => put({ [key]: v }) });
  const kind = (v) => {
    if (v === "picture" && !ed.pictures.all.has(f.asset)) return ed.pictures.chooseBackground();
    put({ kind: v });
  };
  const swatches = () => `<div class="sx-row sx-stack"><span>${esc(t("Presets"))}</span><div class="sx-grads">${GRADIENTS.map(([a, b]) => `<button type="button" class="sx-grad${a === f.color && b === f.color2 ? " on" : ""}" data-f="${panel.field({ kind: "button", run: () => { put({ color: a, color2: b }); ed.keep(); panel.show(); } })}" style="--a:${a};--b:${b}" aria-label="${a} ${b}"></button>`).join("")}</div></div>`;
  return panel.choice(t("Type"), [["none", t("None")], ["color", t("Color")], ["gradient", t("Gradient")], ["blur", t("Blur")], ["picture", t("Picture")]], { get: () => f.kind, set: kind })
    + (f.kind === "none" ? "" : (f.kind === "picture" ? panel.button(t("Choose picture"), ICONS.image, () => ed.pictures.chooseBackground()) : "")
      + (f.kind === "gradient" ? swatches() : "")
      + (f.kind === "color" || f.kind === "gradient" ? panel.color(t("Color"), own("color")) : "")
      + (f.kind === "gradient" ? panel.color(t("Second color"), own("color2")) + panel.slider(t("Angle"), { min: 0, max: 360, step: 5, unit: "°", ...own("angle") }) : "")
      + panel.slider(t("Padding"), { min: 0, max: 30, step: 0.5, unit: " %", ...own("pad") })
      + panel.slider(t("Rounded corners"), { min: 0, max: 100, ...own("radius") })
      + panel.toggle(t("Shadow"), own("shadow")));
}

function templates(panel, ed) {
  const all = ed.templates.all;
  if (!all && !ed.templates.loading) ed.templates.load().then(() => { if (!ed.over) panel.show(); }).catch((e) => console.error("Glint: the templates could not be read", e));
  const rows = (all || []).map((x) => `<span class="sx-tpl"><button type="button" class="btn sm wide" data-f="${panel.field({ kind: "button", run: () => ed.templates.use(x).catch(fail) })}"><span>${esc(x.name)}</span></button><button type="button" class="sx-x" data-f="${panel.field({ kind: "button", run: () => ed.templates.drop(x).catch(fail) })}" title="${esc(t("Delete"))}" aria-label="${esc(t("Delete"))}">${ICONS.x}</button></span>`).join("");
  const d = ed.doc, empty = !d.filter && !d.size && frameOf(d).kind === "none" && !d.layers.some((l) => l.mark);
  return `<div class="sx-tpls">${rows}</div>` + panel.button(t("Save as template"), ICONS.plus, () => ed.templates.keep().catch(fail), { off: () => empty }) + ed.pictures.marksHtml((spec) => panel.field(spec));
}
