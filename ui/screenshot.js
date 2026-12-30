const SHOT_ICON = '<svg viewBox="0 0 24 24"><path d="M4 8.5A1.500 1.500 0 0 1 5.500 7h2.200l1.500-2h5.600l1.500 2h2.200A1.500 1.500 0 0 1 20 8.500v9A1.500 1.500 0 0 1 18.500 19h-13A1.500 1.500 0 0 1 4 17.500z"/><circle cx="12" cy="12.800" r="3.300"/></svg>';


function shotIsClip(c) {
  return !!c && (c.kind === "shot" || /\.(png|jpe?g|webp)$/i.test(c.path || ""));
}

const SHOT_FORMATS = () => [["png", t("PNG (best quality)")], ["jpg", t("JPG (smaller files)")]];

function shotDone(c) {
  if (c && c.id && typeof S !== "undefined" && Array.isArray(S.clips) && !S.clips.some((x) => x.id === c.id)) {
    S.clips.push(c);
    if (typeof render === "function" && !S.open) render();
  }
  shotBar(c);
}

function shotBar(c) {
  if (typeof document === "undefined") return;
  document.getElementById("shot-done")?.remove();
  const bar = document.createElement("div");
  bar.id = "shot-done";
  bar.className = "flash shot-done";
  bar.setAttribute("role", "status");
  const btn = (act, label) => `<button type="button" class="btn sm" data-shot-act="${act}">${esc(t(label))}</button>`;
  bar.innerHTML = `<span>${esc(t("Screenshot saved"))}</span>${c && c.id ? (S.open ? "" : btn("open", "Open")) + btn("copy", "Copy") : ""}`;
  document.body.append(bar);
  const timer = setTimeout(() => bar.remove(), 8000);
  bar.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-shot-act]");
    if (!b) return;
    clearTimeout(timer);
    bar.remove();
    try {
      if (b.dataset.shotAct === "open") openClip(c.id);
      else { await invoke("copy_clip", { id: c.id }); flash(t("Screenshot copied. Paste it anywhere.")); }
    } catch (err) { fail(err); }
  });
}

const SHOT_SCREENS = () => [["mouse", t("The monitor the mouse is on")], ["clip", t("The same screen as the Clip key")], ["all", t("All monitors in one picture")]];

async function shotTake(monitor) {
  try { shotDone(await invoke("screenshot_now", Number.isInteger(monitor) ? { monitor } : {})); }
  catch (e) { if (typeof fail === "function") fail(e); }
}

function shotMenu(x, y) {
  if (typeof mItem !== "function") return false;
  const mons = (typeof S === "object" && S.monitors) || [];
  menuIds = [];
  document.getElementById("menu").innerHTML = (mons.length > 1
    ? `<div class="menu-head">${esc(t("Screenshot of"))}</div>`
      + mons.map((m) => mItem("shot-mon", typeof monShort === "function" ? monShort(m) : t("Monitor {n}", { n: m.index + 1 }), ICON.monitor, String(m.index))).join("")
      + mItem("shot-mon", t("All monitors in one picture"), ICON.image, "-2") + "<hr>"
    : "")
    + mItem("shot-hide", t("Remove from top bar"), ICON.x);
  placeMenu(x, y);
  return true;
}

function shotHide() {
  S.settings.shot_button = false;
  saveSettings();
  flash(t("Screenshot button removed. Turn it back on in Settings, Interface."));
}

async function shotFromPlayer() {
  const P = S.player;
  const at = P && typeof P.frameNow === "function" ? P.frameNow() : null;
  if (!at) return flash(t("There is no picture here to screenshot."));
  try { shotDone(await invoke("screenshot_at", { id: at.id, at: at.at, path: at.path || null })); }
  catch (e) { if (typeof fail === "function") fail(e); }
}

function shotView(c) {
  if (S.player && typeof projFlush === "function") projFlush(S.player);
  if (S.player) { S.player.destroy(); S.player = null; }
  S.open = c.id;
  const m = document.getElementById("modal");
  if (typeof edUnloadMedia === "function") edUnloadMedia(m);
  m.hidden = false;
  const L = (s) => esc(t(s));
  const I = (k) => (typeof ICON === "object" && ICON[k]) || "";
  // An edit that replaced its original has the same path, and the page would show the picture it still has of it.
  const file = fileSrc(c.path), src = file.startsWith("data:") ? file : `${file}${file.includes("?") ? "&" : "?"}v=${encodeURIComponent(c.id)}`;
  const size = typeof fmtSize === "function" ? ` · ${fmtSize(c.size)}` : "";
  m.innerHTML = `
    <div class="viewer shot-viewer">
      <div class="v-main"><div class="player shot-stage"><img src="${esc(src)}" alt="${esc(c.title)}" draggable="false"></div></div>
      <div class="v-side">
        <div class="v-pane v-info">
          <div class="v-title v-draft-title shot-v-title"><span class="tag tag-shot">${L("Shot")}</span>${esc(c.title)}</div>
          <div class="v-meta"><b>${esc(c.game)}</b> · ${new Date(c.created).toLocaleString()}<br>${c.width}×${c.height}${size}<br>${L("Screenshot")}</div>
          <button class="btn primary wide" data-v="copy">${I("copy")}<span>${L("Copy to clipboard")}</span></button>
          <div class="small">${L("Copies the picture. Paste it into Discord, a chat or a document.")}</div>
          ${typeof seOpen === "function" ? `<button class="btn wide" data-v="shot-edit">${typeof SE_ICON === "object" ? SE_ICON.edit : ""}<span>${L("Edit")}</span></button>` : "" }
          <div class="v-sep"></div>
          <button class="btn wide" data-v="fav">${I("star")}<span>${L(c.favorite ? "Remove favorite" : "Add to favorites")}</span></button>
          <button class="btn wide" data-v="reveal">${I("folder")}<span>${L("Show in folder")}</span></button>
          <button class="btn wide danger" data-v="delete">${I("trash")}<span>${L("Delete")}</span></button>
          <span style="flex:1"></span>
          <button class="btn wide" data-v="close">${L("Close")}</button>
        </div>
      </div>
    </div>`;
  if (typeof viewerNeighbours === "function") {
    const near = viewerNeighbours(c.id);
    const arrow = (act, to, label, key, path) => (to ? `<button class="v-nav v-nav-${act}" data-v="${act}" data-sfx="tap" title="${esc(`${t(label)} (${key})`)}" aria-label="${L(label)}"><svg viewBox="0 0 24 24"><path d="${path}"/></svg></button>` : "");
    m.insertAdjacentHTML("beforeend", arrow("prev", near.prev, "Previous clip", "Page Up", "m15 5-7 7 7 7") + arrow("next", near.next, "Next clip", "Page Down", "m9 5 7 7-7 7"));
  }
  m.onmousemove = null;
}
