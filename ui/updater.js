"use strict";

const UPD_SEEN_KEY = "glint.updateSeen";
const UPD_UNDONE_KEY = "glint.updateUndoneTold";
let updInfo = { current: "", latest: "", available: false, error: "", blocked: "", platform: "" };
let updBusy = "";
let updPct = 0;

const updName = (which) => updInfo[`${which}_name`] || verName(updInfo[which]);
const updState = () => updBusy || (updInfo.available ? "new" : updInfo.error ? "error" : "idle");

function updBlockedText() {
  const v = { version: updName("latest"), platform: updInfo.platform || "" };
  if (updInfo.blocked === "no-file") return t("Glint {version} is out, but its {platform} download is not ready yet. Try again in a few minutes", v);
  if (updInfo.blocked === "package") return t("Glint {version} is out. This copy was installed from a package: update it with your system's package manager", v);
  return "";
}

function updSeenVersion() {
  try { return localStorage.getItem(UPD_SEEN_KEY) || ""; } catch { return ""; }
}

function updMarkSeen() {
  if (updInfo.available && updInfo.latest) {
    try { localStorage.setItem(UPD_SEEN_KEY, updInfo.latest); } catch {}
  }
  updRender();
}

function updRender() {
  const logo = $("#ver");
  if (!logo) return;
  const st = updState();
  const unseen = (st === "new" || st === "installing") && updInfo.latest && updSeenVersion() !== updInfo.latest;
  logo.classList.toggle("upd-new", !!unseen);
  const name = S.version ? `Glint v${verName(S.version)}` : "Glint";
  const tip = st === "new" ? `${name}\n${t("Glint {version} is available", { version: updName("latest") })}` : name;
  if (logo.title !== tip) logo.title = tip;
  logo.setAttribute("aria-label", tip.replace("\n", ". "));
  updPanelRender();
  updTellUndone();
  if (typeof bugRender === "function") bugRender();
}

const updSkipped = () => !!updInfo.skipped && updInfo.skipped === updInfo.latest;

function updTellUndone() {
  const el = $("#confirm");
  if (!updInfo.undone_at || !updInfo.skipped || !S.settings || document.hidden || !el?.hidden) return;
  const key = `${updInfo.skipped}@${updInfo.undone_at}`;
  try { if (localStorage.getItem(UPD_UNDONE_KEY) === key) return; } catch { return; }
  const text = t("Glint {version} kept closing right after it started, so Glint {current} is back. {version} is not installed by itself again.", { version: updName("skipped"), current: updName("current") });
  el.innerHTML = `<div class="confirm-box upd-undone" role="alertdialog" aria-modal="true"><p>${esc(text)}</p><div class="confirm-row"><button class="btn primary" data-c="yes">${esc(t("OK"))}</button></div></div>`;
  el.hidden = false;
  const done = () => {
    el.hidden = true;
    el.innerHTML = "";
    el.onclick = null;
    askKey = null;
    try { localStorage.setItem(UPD_UNDONE_KEY, key); } catch {}
  };
  askKey = (e) => { if (["Enter", "NumpadEnter", "Escape"].includes(e.code)) done(); };
  el.onclick = (e) => { if (e.target.closest("[data-c]")) done(); };
}

/** The update row at the top of the Changelog, and the "Check for updates" button in its head. */
function updPanelRender() {
  const dlg = document.querySelector(".wn-dlg");
  if (!dlg) return;
  const st = updState();
  const row = dlg.querySelector(".wn-update");
  const check = dlg.querySelector(".wn-upd-check");
  if (check) {
    const label = st === "checking" ? t("Checking for updates") : t("Check for updates");
    if (check.textContent !== label) check.textContent = label;
    check.disabled = st === "checking" || st === "installing";
    check.hidden = S.store || st === "new" || st === "installing";
    check.title = st === "error" ? t("Could not check for updates: {error}", { error: t(updInfo.error) }) : updBlockedText();
  }
  if (!row) return;
  const show = st === "new" || st === "installing";
  row.hidden = !show;
  if (!show) return;
  const blocked = updBlockedText();
  const pct = Math.round(Math.min(100, Math.max(0, updPct)));
  const text = st === "installing" ? t("Downloading the update: {pct} %", { pct }) : blocked || t("Glint {version} is available", { version: updName("latest") });
  const key = `${st}|${text}|${!!blocked}`;
  if (row.dataset.key !== key) {
    row.dataset.key = key;
    row.innerHTML = `<span class="wn-upd-text">${esc(text)}</span>${st === "new" && !blocked ? `<button type="button" class="btn sm primary" data-upd="install">${esc(t("Update to v{version}", { version: updName("latest") }))}</button>` : ""}`;
  }
  row.style.setProperty("--upd-pct", `${st === "installing" ? pct : 0}%`);
  row.classList.toggle("installing", st === "installing");
}

async function updCheck() {
  if (updBusy) return;
  try {
    updBusy = "checking";
    updRender();
    updInfo = (await invoke("update_check")) || updInfo;
    updBusy = "";
    if (typeof wnCur !== "undefined" && wnCur) updMarkSeen();
    if (updInfo.error) return flash(t(updInfo.error), true);
    if (!updInfo.available && updBlockedText()) return flash(updBlockedText());
    if (!updInfo.available) return flash(t("Glint is up to date (version {version})", { version: updName("current") }));
  } catch (e) {
    fail(e);
  } finally {
    updBusy = "";
    updRender();
  }
}

async function updInstall() {
  if (updBusy || !updInfo.available) return;
  try {
    const agreed = (await quitEnds()) || {};
    const question = updSkipped()
      ? t("Glint {version} kept closing on this PC, so Glint {current} was put back. Install {version} again and restart Glint now?", { version: updName("latest"), current: updName("current") })
      : t("Glint {version} is available (you have {current}). Download it and restart Glint now?", { version: updName("latest"), current: updName("current") });
    if (!(await ask([restartEnds(agreed), question].filter(Boolean).join("\n"), t("Update and restart")))) return;
    if (!(await closeEditOk())) return;
    try { localStorage.setItem(UPD_SEEN_KEY, updInfo.latest); } catch {}
    updBusy = "installing";
    updPct = 0;
    updRender();
    await saveNow();
    if (!(await restartWith("update_install", agreed))) flash(t("Glint {version} is installed. You get it the next time Glint starts.", { version: updName("latest") }));
  } catch (e) {
    fail(e);
  } finally {
    updBusy = "";
    updRender();
  }
}

document.addEventListener("click", (e) => {
  if (e.target.closest?.('.wn-dlg [data-upd="install"]')) updInstall();
  else if (e.target.closest?.(".wn-dlg .wn-upd-check")) updCheck();
});

document.addEventListener("change", async (e) => {
  if (!e.target.matches?.('[data-set="update_early"]') || updBusy) return;
  try {
    await saveNow();
    updInfo = (await invoke("update_check")) || updInfo;
    updRender();
  } catch (err) { console.error("Glint: update_check failed", err); }
});

(async function updInit() {
  updRender();
  const ev = window.__TAURI__?.event;
  if (ev) {
    ev.listen("update-changed", ({ payload }) => {
      if (!payload) return;
      updInfo = payload;
      if (typeof wnCur !== "undefined" && wnCur) updMarkSeen(); else updRender();
    });
    ev.listen("alive-asked", () => { if (S.settings) invoke("win_action", { action: "alive" }); });
    ev.listen("update-progress", ({ payload }) => { updPct = payload?.pct || 0; updRender(); });
  }
  try { updInfo = (await invoke("update_state")) || updInfo; } catch (e) { console.error("Glint: update_state failed", e); }
  updRender();
  document.addEventListener("visibilitychange", updTellUndone);
})();
