"use strict";
const SP = { left: 6000, since: 0, timer: 0, clip: null };
const spAsk = (cmd, args) => window.__TAURI__.core.invoke(cmd, args);
const spEsc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const spAct = (act) => {
  spWait();
  spAsk("shot_preview_act", { act, id: SP.clip?.id || "" }).catch((e) => { console.error("Glint: the screenshot preview failed", act, e); spAsk("shot_preview_act", { act: "close", id: SP.clip?.id || "" }); });
};
/* The time stands still while the mouse is on it. */
function spGo() {
  if (SP.timer) return;
  SP.since = performance.now();
  SP.timer = setTimeout(() => spAct("close"), SP.left);
}
function spWait() {
  if (!SP.timer) return;
  clearTimeout(SP.timer);
  SP.timer = 0;
  SP.left = Math.max(1500, SP.left - (performance.now() - SP.since));
}

(async () => {
  const clip = (SP.clip = await spAsk("shot_preview"));
  if (!clip) return spAct("close");
  const btn = (act, label) => `<button type="button" class="btn sm" data-sp="${act}"><span>${spEsc(label)}</span></button>`;
  const el = document.getElementById("sp"), src = window.__TAURI__.core.convertFileSrc(clip.path, window.GLINT_FILES);
  el.innerHTML = `<div class="sp-pic" data-sp="edit"><img src="${spEsc(src)}" alt="${spEsc(clip.title)}" draggable="false"><button type="button" class="sp-x" data-sp="close" title="${spEsc(t("Close"))}" aria-label="${spEsc(t("Close"))}"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div><div class="sp-row">${btn("edit", t("Edit"))}${btn("copy", t("Copy"))}${btn("delete", t("Delete"))}</div>`;
  el.hidden = false;
  el.addEventListener("click", (e) => { const b = e.target.closest("[data-sp]"); if (b) spAct(b.dataset.sp); });
  document.documentElement.addEventListener("mouseenter", spWait);
  document.documentElement.addEventListener("mouseleave", spGo);
  document.addEventListener("contextmenu", (e) => e.preventDefault());
  spGo();
})().catch((e) => { console.error("Glint: the screenshot preview could not start", e); spAct("close"); });
