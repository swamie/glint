import { newId } from "./doc.js";
import { frameOf, pageRect } from "./frame.js";
import { store } from "./pictures.js";
import { blobOf, packed } from "./saved.js";


/** Where a watermark sits: how far from the nearest corner, as a part of the page. */
function pinned(l, page) {
  const side = Math.max(page.w, page.h), right = l.x + l.w / 2 > page.x + page.w / 2, low = l.y + l.h / 2 > page.y + page.h / 2;
  return { right, low, dx: (right ? page.x + page.w - l.x - l.w : l.x - page.x) / side, dy: (low ? page.y + page.h - l.y - l.h : l.y - page.y) / side, w: l.w / side, h: l.h / side };
}
function placed(at, page) {
  const side = Math.max(page.w, page.h), w = at.w * side, h = at.h * side;
  return { x: at.right ? page.x + page.w - w - at.dx * side : page.x + at.dx * side, y: at.low ? page.y + page.h - h - at.dy * side : page.y + at.dy * side, w, h };
}

/** Background, size, filter and watermarks under one name. Each template is one file that holds its own pictures. */
export async function packTemplate(doc, assets, name) {
  const page = pageRect(doc), frame = doc.frame && frameOf(doc);
  const marks = doc.layers.filter((l) => l.mark && !l.hidden);
  const pictures = await packed([...marks.map((l) => l.asset), ...(frame?.kind === "picture" ? [frame.asset] : [])], assets);
  return { v: 1, name, frame: frame?.kind === "none" ? null : frame, size: doc.size || null, filter: doc.filter || null, marks: marks.map((l) => ({ layer: { ...l, x: 0, y: 0 }, at: pinned(l, page) })), pictures };
}

/** The document with the template on it. The watermarks of the one before go, everything else stays. */
export async function applyTemplate(doc, tpl, assets) {
  const ids = new Map();
  for (const [id, data] of Object.entries(tpl.pictures)) {
    const blob = await blobOf(data), own = newId();
    assets.set(own, { blob, src: await createImageBitmap(blob) });
    ids.set(id, own);
  }
  const next = { ...doc, size: tpl.size, filter: tpl.filter, frame: tpl.frame && { ...tpl.frame, asset: ids.get(tpl.frame.asset) || null }, layers: doc.layers.filter((l) => !l.mark) };
  const page = pageRect(next);
  const marks = tpl.marks.map(({ layer, at }) => {
    const l = { ...layer, id: newId(), asset: ids.get(layer.asset), ...placed(at, page) }, k = l.w / (layer.w || 1);
    return { ...l, ...(l.shadow ? { shadow: { ...l.shadow, blur: l.shadow.blur * k, dy: l.shadow.dy * k } } : {}), ...(l.radius ? { radius: l.radius * k } : {}) };
  });
  return { ...next, layers: [...next.layers, ...marks] };
}

export class Templates {
  constructor(ed) { this.ed = ed; this.all = null; }
  load() { return (this.loading ||= loadTemplates().then((all) => { this.all = all; })); }
  async keep() {
    const { ed } = this, name = (await askText(t("Template name"), "", t("Save")))?.trim();
    if (!name || ed.over) return;
    await this.load();
    const tpl = await packTemplate(ed.doc, ed.pictures.all, name), file = `tpl-${newId()}`;
    await store.put(file, new TextEncoder().encode(JSON.stringify(tpl)));
    this.all = [...this.all, { ...tpl, file }];
    ed.panel.show();
    flash(t("Template saved"));
  }
  async use(tpl) {
    const { ed } = this, doc = ed.doc, next = await applyTemplate(doc, tpl, ed.pictures.all);
    if (!ed.over && ed.doc === doc) ed.set(next);
  }
  async drop(tpl) {
    await store.drop(tpl.file);
    this.all = this.all.filter((x) => x !== tpl);
    this.ed.panel.show();
  }
}

export async function loadTemplates() {
  const read = async (file) => { try { return { ...JSON.parse(await (await store.get(file)).text()), file }; } catch (e) { console.error("Glint: a template could not be read", file, e); return null; } };
  return (await Promise.all((await store.list("tpl")).map(read))).filter(Boolean);
}
