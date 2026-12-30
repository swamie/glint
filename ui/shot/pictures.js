import { addLayer, layerById, newId, withLayer } from "./doc.js";
import { cardRect, frameOf } from "./frame.js";
import { shadowFor } from "./tools.js";

const MOST_SIDE = 4096, MARK_SIDE = 1024;
const store = {
  put: (name, bytes) => T.core.invoke("shot_store_put", bytes, { headers: { "x-name": name } }),
  get: async (name) => new Blob([await T.core.invoke("shot_store_get", { name })]),
  list: (kind) => invoke("shot_store_list", { kind }),
  drop: (name) => invoke("shot_store_delete", { name }),
};
const toBlob = (c, type = "image/png") => new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error(t("The picture could not be made.")))), type, 0.95));

/** The browser makes no bitmap of an SVG file, so that one is drawn first. */
async function drawnSvg(blob) {
  const url = URL.createObjectURL(blob), img = new Image();
  try {
    img.src = url;
    await img.decode();
    const w = img.naturalWidth || 300, h = img.naturalHeight || 150, k = Math.min(MOST_SIDE, Math.max(MARK_SIDE, w, h)) / Math.max(w, h);
    const c = Object.assign(document.createElement("canvas"), { width: Math.round(w * k), height: Math.round(h * k) });
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    return await toBlob(c);
  } finally { URL.revokeObjectURL(url); }
}

/** Pictures that are put on the screenshot, and the logos kept as watermarks. */
export class Pictures {
  constructor(ed) {
    this.ed = ed;
    this.all = new Map();
    this.marks = null;
  }
  end() {
    for (const a of this.all.values()) a.src.close?.();
    this.all.clear();
    for (const m of this.marks || []) URL.revokeObjectURL(m.url);
    this.marks = null;
  }
  choose(then = (f) => this.add(f), multiple = true) {
    const input = Object.assign(document.createElement("input"), { type: "file", accept: "image/png,image/jpeg,image/webp,image/gif,image/bmp,image/svg+xml", multiple });
    input.onchange = () => { for (const f of input.files) then(f); };
    input.click();
  }
  chooseBackground() {
    this.choose(async (file) => {
      const made = await this.open(file);
      if (made) this.ed.set({ ...this.ed.doc, frame: { ...frameOf(this.ed.doc), kind: "picture", asset: made.asset } });
    }, false);
  }
  async addPath(path, at) {
    const name = path.split(/[\\/]/).pop();
    // Glint reads from a network share only what the player chose, and this call tells it.
    await invoke("editor_media_info", { path }).catch(() => {});
    const answer = await fetch(fileSrc(path)).catch(() => null);
    if (!answer?.ok) return flash(t("{name} could not be opened as a picture", { name }), true);
    return this.add(new File([await answer.blob()], name, { type: /\.svg$/i.test(name) ? "image/svg+xml" : answer.headers.get("content-type") || "" }), at);
  }
  async open(blob) {
    let src;
    const { name = t("Picture") } = blob;
    try {
      if (blob.type === "image/svg+xml") blob = await drawnSvg(blob);
      src = await createImageBitmap(blob);
    } catch { return flash(t("{name} could not be opened as a picture", { name }), true); }
    const { ed } = this;
    if (Math.max(src.width, src.height) > MOST_SIDE) {
      // The large file would go to the disk with every change. What is shown is what is kept.
      const k = MOST_SIDE / Math.max(src.width, src.height), c = Object.assign(document.createElement("canvas"), { width: Math.max(1, Math.round(src.width * k)), height: Math.max(1, Math.round(src.height * k)) }), x = c.getContext("2d");
      x.imageSmoothingQuality = "high";
      x.drawImage(src, 0, 0, c.width, c.height);
      src.close();
      blob = await toBlob(c, /^image\/(jpeg|webp)$/.test(blob.type) ? blob.type : "image/png");
      c.width = 0;
      src = await createImageBitmap(blob);
    }
    await ed.locked;
    if (ed.over) return void src.close();
    const asset = newId();
    this.all.set(asset, { src, blob });
    return { asset, src };
  }
  /** `at` is the middle of the picture, in the canvas. */
  async add(blob, at, { mark = false } = {}) {
    const made = await this.open(blob);
    if (!made) return;
    const { asset, src } = made, { ed } = this, page = cardRect(ed.doc), id = newId(), room = mark ? 0.16 : 0.5;
    const k = mark ? Math.min((page.w * room) / src.width, (page.h * room) / src.height) : Math.min(1, (page.w * room) / src.width, (page.h * room) / src.height);
    const w = src.width * k, h = src.height * k, gap = Math.max(page.w, page.h) * 0.02;
    const [cx, cy] = mark ? [page.x + page.w - gap - w / 2, page.y + page.h - gap - h / 2] : at || [page.x + page.w / 2, page.y + page.h / 2];
    ed.writeDone();
    ed.use("select");
    ed.set(addLayer(ed.doc, { id, type: "image", asset, x: cx - w / 2, y: cy - h / 2, w, h, shadow: shadowFor(ed.doc, ed.style.image.shadow), ...(mark ? { mark: true } : {}) }));
    ed.select([id]);
    return id;
  }

  async loadMarks() {
    this.loading ||= (async () => {
      const read = await Promise.allSettled((await store.list("mark")).map(async (name) => ({ name, blob: await store.get(name) })));
      for (const r of read) if (r.reason) console.error("Glint: a watermark could not be read", r.reason);
      if (!this.ed.over) this.marks = read.filter((r) => r.value).map(({ value }) => ({ ...value, url: URL.createObjectURL(value.blob) }));
    })();
    await this.loading;
    return this.marks;
  }
  async keepMark(l) {
    try {
      const { src } = this.all.get(l.asset), k = Math.min(1, MARK_SIDE / Math.max(src.width, src.height)), c = Object.assign(document.createElement("canvas"), { width: Math.max(1, Math.round(src.width * k)), height: Math.max(1, Math.round(src.height * k)) });
      const x = c.getContext("2d");
      x.imageSmoothingQuality = "high";
      x.drawImage(src, 0, 0, c.width, c.height);
      const blob = await toBlob(c), name = `mark-${newId()}`;
      await this.loadMarks();
      await store.put(name, new Uint8Array(await blob.arrayBuffer()));
      if (this.ed.over) return;
      this.marks.push({ name, blob, url: URL.createObjectURL(blob) });
      // From now on it goes along when a template is saved.
      if (layerById(this.ed.doc, l.id)) this.ed.set(withLayer(this.ed.doc, l.id, { mark: true }));
      this.ed.panel.show();
      flash(t("Watermark saved"));
    } catch (e) { fail(e); }
  }
  marksHtml(field) {
    if (!this.marks) { if (!this.loading) this.loadMarks().then(() => { if (this.marks?.length && !this.ed.over) this.ed.panel.show(); }).catch((e) => console.error("Glint: the watermarks could not be read", e)); return ""; }
    if (!this.marks.length) return "";
    return `<div class="sx-row sx-stack"><span>${esc(t("Watermarks"))}</span><div class="sx-marks">${this.marks.map((m) => {
      const add = field({ kind: "button", run: () => this.add(m.blob, null, { mark: true }) }), drop = field({ kind: "button", run: () => this.dropMark(m) });
      return `<span class="sx-mark"><button type="button" data-f="${add}" title="${esc(t("Add"))}" aria-label="${esc(t("Add"))}"><img src="${m.url}" alt=""></button><button type="button" class="sx-x" data-f="${drop}" title="${esc(t("Delete"))}" aria-label="${esc(t("Delete"))}"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button></span>`;
    }).join("")}</div></div>`;
  }
  async dropMark(m) {
    try {
      await store.drop(m.name);
      URL.revokeObjectURL(m.url);
      this.marks = this.marks.filter((x) => x !== m);
      this.ed.panel.show();
    } catch (e) { fail(e); }
  }
}
export { store };
