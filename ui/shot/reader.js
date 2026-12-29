import { newCanvas, paint } from "./render.js";

/** Windows reads larger letters better, and takes no picture above this. */
const MOST = 2500, WANTED = 1600;

/** Reads the text in a part of the picture, with what Windows brings. */
export class Reader {
  constructor(ed) { Object.assign(this, { ed, text: "", note: "", languages: null, lang: "", turn: 0 }); }
  async load() {
    if (this.languages) return;
    this.languages = [];
    this.languages = await invoke("shot_text_languages");
    if (!this.ed.over) this.ed.panel.show();
  }
  /** The parts are read as they are shown: what is hidden there stays unread. */
  async read(part) {
    const { ed } = this, mine = ++this.turn, k = Math.min(MOST / Math.max(part.w, part.h), Math.max(1, Math.min(3, WANTED / Math.max(part.w, part.h))));
    const c = newCanvas(Math.max(1, Math.floor(part.w * k)), Math.max(1, Math.floor(part.h * k))), x = c.getContext("2d", { willReadFrequently: true });
    x.fillStyle = "#fff";
    x.fillRect(0, 0, c.width, c.height);
    paint(x, ed.shownDoc, { ...ed.env, once: {} }, part, k);
    const body = new Uint8Array(x.getImageData(0, 0, c.width, c.height).data.buffer);
    try {
      const { text, missing } = await T.core.invoke("shot_text", body, { headers: { "x-width": String(c.width), "x-height": String(c.height), "x-lang": this.lang } });
      if (mine !== this.turn || ed.over) return;
      this.text = text;
      this.note = missing ? t("Text recognition is not installed in Windows. Add a language with it in Windows Settings.") : text ? "" : t("No text found");
      if (text) await navigator.clipboard.writeText(text).then(() => flash(t("Text copied")), (e) => console.warn("Glint: the text was read but not copied", e));
    } catch (e) { fail(e); }
    if (ed.tool === "read" && !ed.over) ed.panel.show();
  }
  panel(panel) {
    if (!this.languages) this.load().catch((e) => console.error("Glint: the languages could not be read", e));
    const all = this.languages || [], own = window.GLINT_LANGS[glintLang], without = all.length && !all.some((l) => l.tag.toLowerCase().startsWith(glintLang));
    const note = this.note || (without ? t("Text recognition for {language} is not installed in Windows.", { language: own.name }) : "");
    return (all.length > 1 ? panel.select(t("Language"), [["", t("Automatic")], ...all.map((l) => [l.tag, l.name])], { get: () => this.lang, set: (v) => { this.lang = v; } }) : "")
      + (this.text ? `<textarea class="field sx-read" readonly spellcheck="false" aria-label="${esc(t("Text"))}">${esc(this.text)}</textarea>${panel.button(t("Copy"), "", () => navigator.clipboard.writeText(this.text).then(() => flash(t("Text copied")), fail))}` : "")
      + (note ? `<div class="sx-none">${esc(note)}</div>` : "");
  }
}
