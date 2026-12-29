import { FORMATS, makePicture, sendMade } from "./io.js";
import { outSize } from "./frame.js";

const KEY = "glint.shot.export", MB = 1e6;
/** What a file may have at most, from the help pages of these sites (December 2026). */
const LIMITS = () => [[0, t("None")], [2, "2 MB (YouTube)"], [5, "5 MB (X)"], [20, "20 MB (Discord)"], [50, "50 MB"]];
const START = { format: "png", quality: 90, scale: 100, limit: 0 };
const read = () => { try { return { ...START, ...JSON.parse(localStorage.getItem(KEY)) }; } catch { return { ...START }; } };

const chips = (name, label, options, now) => `<div class="sx-row sx-stack"><span>${esc(label)}</span><div class="sx-chips" role="group" aria-label="${esc(label)}">${options.map(([v, text]) => `<button type="button" class="chip${v === now ? " active" : ""}" data-x="${name}" data-val="${v}" aria-pressed="${v === now}">${esc(text)}</button>`).join("")}</div></div>`;
const slide = (name, label, min, value) => `<label class="sx-row sx-slide"><span>${esc(label)}</span><output data-out="${name}">${value} %</output><input type="range" class="range" data-x="${name}" min="${min}" max="100" value="${value}" aria-label="${esc(label)}"></label>`;

/** Format, quality and size as one dialog, for the open picture and for several from the library. */
export function formHtml(o, { first = "", formats = FORMATS, limits = true } = {}) {
  return `${first}${chips("format", t("Format"), formats, o.format)}${["jpg", "webp"].includes(o.format) ? slide("quality", t("Quality"), 10, o.quality) : ""}${slide("scale", t("Size"), 10, o.scale)}${limits ? chips("limit", t("Fit under"), LIMITS(), o.limit) : ""}`;
}
export const optionsOf = (o) => ({ format: o.format, quality: o.quality, scale: o.scale / 100, limit: o.limit * MB });

/** `draw(html)` fills the form again, `changed(end)` hears every change. */
export function formEvents(el, o, draw, changed) {
  el.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-x]");
    if (!b) return;
    o[b.dataset.x] = b.dataset.x === "limit" ? +b.dataset.val : b.dataset.val;
    draw();
    changed();
  });
  el.addEventListener("input", (e) => {
    const name = e.target.dataset?.x;
    if (!name || e.target.type !== "range") return;
    o[name] = +e.target.value;
    el.querySelector(`[data-out="${name}"]`).textContent = `${o[name]} %`;
    changed();
  });
}

export function openExport(ed) {
  const o = read(), box = $("#confirm");
  let turn = 0, timer = 0, made = null, busy = false;
  const { doc } = ed;
  box.innerHTML = `<div class="confirm-box sx-dlg" role="dialog" aria-label="${esc(t("Export"))}"><h3>${esc(t("Export"))}</h3><div class="sx-form"></div><div class="sx-row sx-made"><span data-made="size"></span><b data-made="bytes"></b></div>
    <div class="confirm-row"><button type="button" class="btn" data-do="close">${esc(t("Cancel"))}</button><button type="button" class="btn" data-do="clipboard">${esc(t("Copy"))}</button><button type="button" class="btn" data-do="copy">${esc(t("Save copy"))}</button><button type="button" class="btn primary" data-do="file">${esc(t("Save as…"))}</button></div></div>`;
  box.hidden = false;
  const form = box.querySelector(".sx-form"), at = (name) => box.querySelector(`[data-made="${name}"]`), draw = () => { form.innerHTML = formHtml(o); };
  const close = () => {
    turn++;
    clearTimeout(timer);
    box.hidden = true;
    box.innerHTML = "";
    box.onclick = null;
    askKey = null;
    ed.dialog = null;
  };
  const measure = async () => {
    const mine = ++turn, going = () => mine === turn && !ed.over;
    made = null;
    try {
      const next = await makePicture(doc, ed.env, { ...optionsOf(o), measure: true }, going);
      if (!next || !going()) return;
      made = next;
      const over = o.limit && made.size > o.limit * MB;
      at("size").textContent = `${made.w} × ${made.h}${made.format !== "png" && made.quality !== o.quality ? ` · ${t("Quality")} ${made.quality} %` : ""}`;
      at("bytes").textContent = fmtSize(made.size);
      at("bytes").classList.toggle("bad", !!over);
    } catch (e) { if (going()) { at("bytes").textContent = ""; fail(e); } }
  };
  const changed = () => {
    turn++;
    made = null;
    try { localStorage.setItem(KEY, JSON.stringify(o)); } catch {}
    const { w, h } = outSize(doc);
    at("size").textContent = `${Math.max(1, Math.round((w * o.scale) / 100))} × ${Math.max(1, Math.round((h * o.scale) / 100))}`;
    at("bytes").textContent = "…";
    clearTimeout(timer);
    timer = setTimeout(measure, 250);
  };
  const run = async (to) => {
    if (busy) return;
    busy = true;
    try {
      clearTimeout(timer);
      if (!made) await measure();
      const ready = made;
      if (!ready) return;
      close();
      await ed.save(to, ready);
    } finally { busy = false; }
  };
  box.onclick = (e) => {
    const b = e.target.closest("[data-do]");
    if (e.target === box || b?.dataset.do === "close") close();
    else if (b) run(b.dataset.do);
  };
  askKey = (e) => { if (e.code === "Escape") close(); else if (e.code === "Enter" && !e.target.closest?.("button")) run("file"); else return "pass"; };
  draw();
  formEvents(form, o, draw, changed);
  changed();
  ed.dialog = close;
}
export { sendMade };
