"use strict";

const GLINT_NEW = [];
const NT_KEY = "glint.newtag";
let ntOn = false;
let ntVer = "";
let ntBegun = false;
let ntObs = null;
let ntQueued = false;

function ntDecide(rec, prevSeen, version, launch) {
  if (!version || !launch) return { show: false, rec: rec || null };
  if (rec && rec.version === version) return { show: !!rec.show && rec.launch === launch, rec };
  const show = !!prevSeen && prevSeen !== version;
  return { show, rec: { version, launch, show } };
}

function ntRules() {
  return GLINT_NEW.filter((r) => r.since === ntVer).concat([{ where: `.wn-rel[data-ver="${ntVer}"] .wn-grp-new li > .wn-txt`, place: "start" }]);
}

function ntApply() {
  ntQueued = false;
  if (!ntOn) return;
  const word = t("New");
  for (const r of ntRules()) {
    let list;
    try { list = document.querySelectorAll(r.where); } catch { continue; }
    for (const el of list) {
      const have = el.querySelector(":scope > .nt-tag");
      if (have) { if (have.textContent !== word) have.textContent = word; continue; }
      const tag = document.createElement("span");
      tag.className = r.place === "corner" ? "nt-tag nt-corner" : "nt-tag";
      tag.textContent = word;
      if (r.place === "corner" && getComputedStyle(el).position === "static") el.classList.add("nt-host");
      if (r.place === "start") el.prepend(tag); else el.append(tag);
    }
  }
}

function ntWatch() {
  if (ntObs || typeof MutationObserver === "undefined") return;
  ntObs = new MutationObserver(() => { if (!ntQueued) { ntQueued = true; setTimeout(ntApply, 0); } });
  ntObs.observe(document.body, { childList: true, subtree: true });
  ntApply();
}

async function ntStartup() {
  if (ntBegun || typeof S === "undefined" || !S.version || typeof wnPrevSeen === "undefined") return;
  ntBegun = true;
  let launch = "";
  try { launch = String((await invoke("launch_id")) || ""); } catch {}
  let rec = null;
  try { rec = JSON.parse(localStorage.getItem(NT_KEY) || "null"); } catch {}
  const d = ntDecide(rec, wnPrevSeen, S.version, launch);
  try { if (d.rec && d.rec !== rec) localStorage.setItem(NT_KEY, JSON.stringify(d.rec)); } catch {}
  ntVer = S.version;
  ntOn = d.show;
  if (ntOn) ntWatch();
}

ntStartup();
