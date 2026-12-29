"use strict";

const CFA = { st: null, open: false };
const CFA_HIDE = "glint.cfaHidden";

function cfaKnownTexts() {
  return [
    t("Windows Security blocked saving to this folder (Controlled folder access). Allow Glint in Windows Security."),
  ];
}
const CFA_BLOCKED = "Windows Security blocked saving to this folder (Controlled folder access). Allow Glint in Windows Security.";

function cfaHidden() {
  try { return localStorage.getItem(CFA_HIDE) === "1"; } catch { return false; }
}

async function cfaLoad() {
  try { CFA.st = await invoke("cfa_status"); } catch { CFA.st = null; }
  return CFA.st;
}

function cfaPathRow(name, path, allowed) {
  if (!path) return "";
  const state = allowed ? `<b class="cfa-ok">${t("Allowed")}</b>` : `<button class="btn sm" data-cfa="copy" data-path="${esc(path)}">${t("Copy path")}</button>`;
  return `<div class="cfa-path${allowed ? " ok" : ""}"><span class="cfa-name">${esc(name)}</span><span class="path" title="${esc(path)}">${esc(path)}</span>${state}</div>`;
}

function cfaHTML(st, forced) {
  const done = st.glint_allowed && (!st.ffmpeg || st.ffmpeg_allowed);
  const kept = st.seen ? `<p class="cfa-note">${t("Clips that could not be saved there are kept in Glint's own folder and show in the library.")}</p>` : "";
  const hide = forced || done ? "" : `<button class="btn" data-cfa="hide">${t("Don't show again")}</button>`;
  return `<div class="confirm-box cfa-box">
    <h3>${t("Windows Security is blocking Glint's clips")}</h3>
    <p>${t("Controlled folder access blocks apps that are not on its list from Videos and Documents. Glint and ffmpeg are not on it yet.")}</p>
    <ol>
      <li>${t("Click Open Windows Security below, then Allow an app through Controlled folder access.")}</li>
      <li>${t("Click Add an allowed app, then Browse all apps.")}</li>
      <li>${t("Add these two programs, one at a time. Paste the path into the File name box.")}</li>
    </ol>
    ${cfaPathRow("Glint", st.glint, st.glint_allowed)}
    ${cfaPathRow("ffmpeg", st.ffmpeg, st.ffmpeg_allowed)}
    ${done ? `<p class="cfa-note cfa-done">${t("Both are allowed now. Clips save to your clips folder again.")}</p>` : ""}
    ${kept}
    <p class="cfa-note">${t("Or choose a clips folder outside Videos and Documents in Settings.")}</p>
    <div class="confirm-row">${hide}<button class="btn" data-cfa="close">${t("Close")}</button><button class="btn primary" data-cfa="open">${t("Open Windows Security")}</button></div>
  </div>`;
}

function cfaClose() {
  const el = document.getElementById("cfa");
  if (el) el.remove();
  CFA.open = false;
}

function cfaShow(forced) {
  const st = CFA.st;
  if (!st) return;
  let el = document.getElementById("cfa");
  if (!el) {
    el = document.createElement("div");
    el.id = "cfa";
    el.className = "confirm";
    document.body.append(el);
    el.addEventListener("click", async (e) => {
      const b = e.target.closest("[data-cfa]");
      if (!b) { if (e.target === el) cfaClose(); return; }
      if (b.dataset.cfa === "copy") {
        await copyText(b.dataset.path);
        b.textContent = t("Copied");
      } else if (b.dataset.cfa === "open") {
        invoke("cfa_open_settings").catch(fail);
      } else if (b.dataset.cfa === "hide") {
        try { localStorage.setItem(CFA_HIDE, "1"); } catch {}
        cfaClose();
      } else {
        cfaClose();
      }
    });
  }
  el.dataset.forced = forced ? "1" : "";
  el.innerHTML = cfaHTML(st, forced);
  CFA.open = true;
}

async function cfaStartup() {
  const st = await cfaLoad();
  if (st && st.needed && !cfaHidden()) cfaShow(false);
}

async function cfaBlocked() {
  if (await cfaLoad()) cfaShow(true);
}

function cfaOnError(text) {
  if (text === CFA_BLOCKED) cfaBlocked();
}

window.addEventListener("focus", async () => {
  if (!CFA.open) return;
  const forced = document.getElementById("cfa")?.dataset.forced === "1";
  if ((await cfaLoad()) && CFA.open) cfaShow(forced);
});
document.addEventListener("keydown", (e) => { if (CFA.open && e.code === "Escape") cfaClose(); });
window.addEventListener("load", () => {
  T.event.listen("cfa-blocked", cfaBlocked);
  cfaStartup();
});
