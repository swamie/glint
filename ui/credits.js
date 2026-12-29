"use strict";

let credDlg = null;

function credGroupTitle(id) {
  return {
    app: t("Inside Glint"),
    tools: t("Programs Glint runs"),
    plugins: t("Subtitles plugin"),
    keystrokes: t("Keystrokes plugin"),
    ideas: t("Methods and looks"),
    web: t("Website"),
  }[id] || id;
}

function credSource() {
  const version = /^\d+\.\d+\.\d+$/.exec(S.version || "");
  return `https://github.com/swamie/glint${version ? `/tree/v${version[0]}` : ""}`;
}

const credShort = (url) => String(url || "").replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");

function credItemHTML(c) {
  return `<li><span class="cred-name">${esc(c.name)}</span><span class="cred-by">${esc(c.by)}</span><span class="cred-lic">${esc(c.licence)}</span><span class="cred-url">${esc(credShort(c.url))}</span></li>`;
}

function creditsFooter() {
  if (!window.GLINT_CREDITS) return "";
  return `<p class="cred-foot">${t("Glint is free software under the GNU GPL, version 3.")} <button type="button" class="cred-link" data-cred="open" data-sfx="open">${t("Credits and source code")}</button></p>`;
}

function credClose() {
  if (!credDlg) return;
  document.removeEventListener("keydown", credDlg.onKey, true);
  credDlg.root.remove();
  credDlg = null;
}

function credLoadText(root) {
  const pre = root.querySelector(".cred-text");
  if (!pre || pre.dataset.asked) return;
  pre.dataset.asked = "1";
  fetch("THIRD_PARTY_LICENSES.txt").then((r) => (r.ok ? r.text() : Promise.reject())).then(
    (text) => { pre.textContent = text; },
    () => { pre.textContent = t("The licence texts could not be loaded. They are also at glintclip.com/credits."); },
  );
}

function credOpen() {
  credClose();
  const data = window.GLINT_CREDITS || { groups: [], components: [], crates: [] };
  const groups = data.groups.map((g) => {
    const items = data.components.filter((c) => c.group === g.id);
    return items.length ? `<h3>${esc(credGroupTitle(g.id))}</h3><ul class="cred-list">${items.map(credItemHTML).join("")}</ul>` : "";
  }).join("");
  const root = document.createElement("div");
  root.className = "cred-dlg";
  root.innerHTML = `<div class="cred-page" role="dialog" aria-modal="true" aria-label="${esc(t("Credits"))}">
    <button type="button" class="cred-x" data-cred="close" data-sfx="close" title="${esc(t("Close"))}" aria-label="${esc(t("Close"))}">✕</button>
    <div class="cred-scroll" tabindex="0">
      <h2>${t("Credits")}</h2>
      <h3>Glint</h3>
      <p class="cred-note">Copyright (C) 2026 the Glint developers. ${t("Glint is free software. You may copy, share and change it under the GNU General Public License, version 3. It comes without any warranty. The licence text is at the end of this page, under Open source licences.")}</p>
      <p class="cred-note">${t("Source code of this version:")} <span class="cred-url">${esc(credSource())}</span></p>
      <h3>${t("Other people's work")}</h3>
      <p class="cred-note">${t("Glint uses these projects. Thank you to everyone who made them.")}</p>
      ${groups}
      <details class="cred-more">
        <summary>${t("Open source licences")}</summary>
        <p class="cred-note">${t("{n} Rust libraries are built into Glint. The full licence texts follow the list, with the GNU General Public License at the end.", { n: data.crates.length })}</p>
        <table class="cred-crates"><tbody>${data.crates.map(([name, ver, lic, url]) => `<tr><td>${esc(name)} <i>${esc(ver)}</i></td><td>${esc(lic)}</td><td>${esc(credShort(url))}</td></tr>`).join("")}</tbody></table>
        <pre class="cred-text">${t("Loading…")}</pre>
      </details>
    </div>
  </div>`;
  const onKey = (e) => { if (e.code === "Escape") { e.preventDefault(); e.stopPropagation(); credClose(); } };
  root.addEventListener("click", (e) => { if (e.target.closest('[data-cred="close"]')) credClose(); });
  root.querySelector(".cred-more").addEventListener("toggle", (e) => { if (e.target.open) credLoadText(root); });
  document.addEventListener("keydown", onKey, true);
  document.body.appendChild(root);
  credDlg = { root, onKey };
  root.querySelector(".cred-scroll").focus();
}

document.addEventListener("click", (e) => {
  if (e.target.closest?.('[data-cred="open"]')) credOpen();
});
