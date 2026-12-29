import { ICONS } from "./icons.js";

const KEY = "glint.shot.colors", MOST = 8;
const read = () => { try { const v = JSON.parse(localStorage.getItem(KEY)); return { recent: v.recent || [], saved: v.saved || [] }; } catch { return { recent: [], saved: [] }; } };
const write = (v) => { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch {} };

export function usedColor(hex) {
  const v = read();
  write({ ...v, recent: [hex, ...v.recent.filter((c) => c !== hex)].slice(0, MOST) });
}

/** Adds the eyedropper and the recent and saved colors to Glint's color picker. */
export function colorRows(ed, spec, done) {
  const box = document.querySelector(".cpk");
  if (!box) return;
  const el = Object.assign(document.createElement("div"), { className: "sx-cpk" });
  const swatch = (c) => `<button type="button" class="sx-color" data-c="${esc(c)}" style="--c:${esc(c)}" title="${esc(c)}" aria-label="${esc(c)}"></button>`;
  const typed = () => glintNormHex(box.querySelector(".cpk-hex").value) || "";
  const show = () => {
    const { recent, saved } = read(), now = typed(), has = saved.includes(now);
    el.innerHTML = `<button type="button" class="btn sm" data-do="drop">${ICONS.drop}<span>${esc(t("Eyedropper"))}</span></button>
      ${recent.length ? `<span>${esc(t("Recent"))}</span><div class="sx-colors">${recent.map(swatch).join("")}</div>` : ""}
      <span>${esc(t("Saved"))}</span><div class="sx-colors">${saved.map(swatch).join("")}<button type="button" class="sx-color pick" data-do="save" data-hex="${now}"${now ? "" : " disabled"} title="${esc(has ? t("Remove this color") : t("Save this color"))}" aria-label="${esc(has ? t("Remove this color") : t("Save this color"))}">${has ? ICONS.minus : ICONS.plus}</button></div>`;
  };
  show();
  box.querySelector(".cpk-foot").before(el);
  for (const name of ["input", "keyup"]) box.addEventListener(name, (e) => { if (!el.contains(e.target)) show(); });
  box.addEventListener("pointerup", () => setTimeout(() => { if (el.isConnected) show(); }));
  el.addEventListener("click", (e) => {
    const c = e.target.closest("[data-c]"), b = e.target.closest("[data-do]");
    if (c) { cpSetHex(c.dataset.c, null, "color"); show(); }
    else if (b?.dataset.do === "save") { const v = read(), { hex } = b.dataset; write({ ...v, saved: v.saved.includes(hex) ? v.saved.filter((x) => x !== hex) : [...v.saved, hex].slice(-16) }); show(); }
    else if (b?.dataset.do === "drop") { cpClose(false); ed.pickColor((picked) => { usedColor(picked); spec.set(picked); ed.keep(); done(); }); }
  });
  const r = box.getBoundingClientRect();
  if (r.bottom > innerHeight - 8) box.style.top = `${Math.max(8, innerHeight - r.height - 8)}px`;
}
