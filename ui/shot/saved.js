const url = (blob) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(r.error); r.readAsDataURL(blob); });
export const blobOf = async (data) => (await fetch(data)).blob();

/** The pictures of `ids` as text. Each one is turned into text once. */
export async function packed(ids, assets) {
  const out = {};
  for (const id of ids) {
    const a = assets.get(id);
    if (a) out[id] = a.text ||= await url(a.blob);
  }
  return out;
}

const used = (doc) => [...new Set([...doc.layers.map((l) => l.asset), doc.frame?.asset].filter(Boolean))];

export async function packEdit(doc, assets) {
  return new TextEncoder().encode(JSON.stringify({ doc, pictures: await packed(used(doc), assets) }));
}

/** The document of a kept edit, with its pictures put into `assets`. Null for a picture that has none yet. */
export async function unpackEdit(text, assets) {
  const { doc, pictures } = JSON.parse(text);
  if (!doc) return null;
  if (doc.v !== 1 || !Array.isArray(doc.layers)) throw new Error("this edit is from another version");
  await Promise.all(Object.entries(pictures || {}).map(async ([id, data]) => { const blob = await blobOf(data); assets.set(id, { blob, text: data, src: await createImageBitmap(blob) }); }));
  return doc;
}

const WAIT = 700;
/** Keeps the open edit in Glint's own folder while it goes on. */
export class AutoSave {
  constructor(ed) { Object.assign(this, { ed, timer: 0, kept: null, line: Promise.resolve(), from: "", own: "", told: false }); }
  /** The edit goes on from what was opened: a draft of its own, or a saved edit that stays as it is. */
  opened({ draft, name }) { this[draft ? "own" : "from"] = name; }
  touch() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.now().catch((e) => this.failed(e)), WAIT);
  }
  /** Said once, until it works again. */
  failed(e) {
    console.error("Glint: the edit could not be kept", e);
    if (!this.told && !this.over) flash(t("This edit cannot be kept: {why}", { why: t(String(e?.message ?? e)) }), true);
    this.told = true;
  }
  /** One after the other, so that an older state never lands on a newer one. */
  now(force = false) {
    clearTimeout(this.timer);
    return (this.line = this.line.catch(() => {}).then(async () => {
      const { ed } = this, { doc } = ed.hist;
      if (this.over || (doc === this.kept && !force) || !ed.env.src) return;
      if (doc !== ed.plain && (ed.dirty || force)) await this.put(await packEdit(doc, ed.pictures.all));
      else if (ed.clip.path) await this.dropOwn();
      // The draft of a pasted picture also holds the picture, so only its layers go.
      else await this.put(new TextEncoder().encode("{}"));
      this.kept = doc;
      this.told = false;
    }));
  }
  async put(bytes) { this.own = await T.core.invoke("shot_draft_put", bytes, { headers: { "x-id": this.ed.clip.id, "x-from": this.own || this.from } }); }
  /** Only the draft of this edit: another one that could not be opened stays. */
  async dropOwn() {
    if (this.own) await invoke("shot_draft_drop", { id: this.ed.clip.id, name: this.own });
    this.own = "";
  }
  /** Something is not on the disk yet as it is on the screen. */
  get waiting() { return !this.over && !!this.ed.env.src && this.ed.hist.doc !== this.kept; }
  /** The edit is thrown away. */
  drop() {
    this.end();
    return this.line.catch(() => {}).then(() => this.dropOwn()).catch((e) => console.error("Glint: the edit could not be thrown away", e));
  }
  end() { this.over = true; clearTimeout(this.timer); }
}
