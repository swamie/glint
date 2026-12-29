"use strict";
const LT = window.__TAURI__;
const lwInvoke = (cmd, args) => LT.core.invoke(cmd, args);
const lwSrc = (p) => LT.core.convertFileSrc(p, window.GLINT_FILES);
const lw$ = (s) => document.querySelector(s);
const lwEsc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const lwDur = (s) => { s = Math.max(0, Math.round(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const lwHue = (s) => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
const lwPlural = (n) => (n === 1 ? t("1 clip") : t("{n} clips", { n }));
function lwAgo(ms) {
  const s = (Date.now() - ms) / 1000;
  if (s < 60) return t("Just now");
  if (s < 3600) return t("{n} min ago", { n: Math.floor(s / 60) });
  if (s < 86400) { const n = Math.floor(s / 3600); return n === 1 ? t("1 hour ago") : t("{n} hours ago", { n }); }
  if (s < 86400 * 30) { const n = Math.floor(s / 86400); return n === 1 ? t("1 day ago") : t("{n} days ago", { n }); }
  return new Date(ms).toLocaleDateString();
}

const LW = { clips: [], q: "", game: "all", sel: [], anchor: null, press: null, dragging: false, html: "" };

function lwFilter(clips, q, game) {
  q = String(q || "").trim().toLowerCase();
  return (Array.isArray(clips) ? clips : []).filter((c) => c && !c.draft && typeof c.path === "string" && c.path && c.kind !== "gif" && c.kind !== "shot" && !/\.(gif|png|jpe?g|webp)$/i.test(c.path)
    && (game === "all" || !game || c.game === game)
    && (!q || String(c.title).toLowerCase().includes(q) || String(c.game).toLowerCase().includes(q)))
    .sort((a, b) => (b.created || 0) - (a.created || 0));
}
function lwGames(clips) {
  const n = {};
  for (const c of lwFilter(clips, "", "all")) n[c.game] = (n[c.game] || 0) + 1;
  return Object.keys(n).sort((a, b) => n[b] - n[a] || a.localeCompare(b));
}
function lwClick(sel, anchor, ids, id, mods) {
  const from = ids.indexOf(anchor), to = ids.indexOf(id);
  if (mods?.shift && from >= 0 && to >= 0) {
    const range = ids.slice(Math.min(from, to), Math.max(from, to) + 1);
    return { sel: [...(mods.ctrl ? sel.filter((x) => !range.includes(x)) : []), ...range], anchor };
  }
  if (mods?.ctrl) return { sel: sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id], anchor: id };
  return { sel: [id], anchor: id };
}
function lwDragIds(sel, ids, id) {
  const set = sel.includes(id) ? sel : [id];
  return ids.filter((x) => set.includes(x));
}

const lwShown = () => lwFilter(LW.clips, LW.q, LW.game);
const lwById = (id) => LW.clips.find((c) => c.id === id) || null;

let lwFlashTimer;
function lwFlash(msg, bad) {
  const el = lw$("#flash");
  el.textContent = msg;
  el.className = "flash" + (bad ? " bad" : "");
  el.hidden = false;
  clearTimeout(lwFlashTimer);
  lwFlashTimer = setTimeout(() => (el.hidden = true), 3200);
}

function lwCardHtml(c) {
  const on = LW.sel.includes(c.id);
  const bg = c.thumb ? "" : ` style="background-image:linear-gradient(135deg,hsl(${lwHue(c.game)} 45% 22%),hsl(${(lwHue(c.game) + 50) % 360} 50% 12%))"`;
  return `<div class="card lw-card${on ? " sel" : ""}" data-clip="${lwEsc(c.id)}" title="${lwEsc(c.title)}">
    <div class="thumb"${bg}>${c.thumb ? `<img class="thumb-img lw-img" src="${lwEsc(lwSrc(c.thumb))}" alt="" draggable="false" decoding="async" loading="lazy" onerror="this.remove()">` : `<div class="ph">${lwEsc(String(c.game || "?").slice(0, 1).toUpperCase())}</div>`}<span class="dur">${lwDur(c.duration)}</span></div>
    <h3>${lwEsc(c.title)}</h3><p><span>${lwEsc(c.game)}</span><span>${lwEsc(lwAgo(c.created))}</span></p>
  </div>`;
}

function lwRender() {
  const view = lw$("#lw-view"), shown = lwShown();
  const all = new Set(LW.clips.map((c) => c.id));
  LW.sel = LW.sel.filter((id) => all.has(id));
  const sel = lw$("#lw-game"), games = lwGames(LW.clips);
  if (LW.game !== "all" && !games.includes(LW.game)) LW.game = "all";
  const opts = `<option value="all">${lwEsc(t("All games"))}</option>` + games.map((g) => `<option value="${lwEsc(g)}">${lwEsc(g)}</option>`).join("");
  if (sel.__opts !== opts) { sel.innerHTML = opts; sel.__opts = opts; }
  if (sel.value !== LW.game) sel.value = LW.game;
  const html = shown.length ? `<div class="grid s">${shown.map(lwCardHtml).join("")}</div>`
    : `<div class="empty"><p>${lwEsc(lwFilter(LW.clips, "", "all").length ? t("No clips match the search.") : t("No clips in your library yet."))}</p></div>`;
  if (html !== LW.html) {
    const top = view.scrollTop;
    view.innerHTML = html;
    lwCardSize();
    view.scrollTop = top;
    LW.html = html;
  }
  lwPaintFoot();
}
function lwCardSize() {
  const grid = document.querySelector("#lw-view .grid");
  const h = grid?.firstElementChild?.getBoundingClientRect().height || 0;
  if (h > 0) grid.style.setProperty("--card-h", h.toFixed(2) + "px");
}
function lwPaintSel() {
  for (const el of document.querySelectorAll("#lw-view .card")) el.classList.toggle("sel", LW.sel.includes(el.dataset.clip));
  LW.html = "";
  lwPaintFoot();
}
const lwPicked = () => lwShown().map((c) => c.id).filter((id) => LW.sel.includes(id));
function lwPaintFoot() {
  const btn = lw$("#lw-add"), n = lwPicked().length;
  btn.disabled = !n;
  btn.textContent = n > 1 ? t("Add {clips} to the editor", { clips: lwPlural(n) }) : t("Add to the editor");
}

let lwBusy = false, lwAgain = false, lwSoonTimer = 0;
async function lwLoad() {
  if (lwBusy) { lwAgain = true; return; }
  lwBusy = true;
  try {
    const list = await lwInvoke("list_clips");
    LW.clips = Array.isArray(list) ? list : [];
  } catch (e) { console.error("Glint: the library window could not list the clips", e); }
  try { lwRender(); } finally { lwBusy = false; }
  if (lwAgain) { lwAgain = false; lwLoad(); }
}
function lwLoadSoon() {
  if (lwSoonTimer) return;
  lwSoonTimer = setTimeout(() => { lwSoonTimer = 0; lwLoad(); }, 200);
}

async function lwAdd(ids) {
  ids = (ids || []).filter((id) => lwById(id));
  if (!ids.length) return;
  try { await LT.event.emitTo("main", "libwin-add", { ids }); }
  catch (e) { console.error("Glint: could not reach the main window", e); lwFlash(t("Could not reach the editor."), true); }
}

async function lwStartDrag(p) {
  const shown = lwShown().map((c) => c.id);
  const ids = lwDragIds(LW.sel, shown, p.id), clips = ids.map(lwById).filter((c) => c && c.path);
  if (!clips.length) return;
  if (!LW.sel.includes(p.id)) { LW.sel = [p.id]; LW.anchor = p.id; lwPaintSel(); }
  const first = lwById(p.id) || clips[0];
  LW.dragging = true;
  document.body.classList.add("lw-dragging");
  try {
    await dragOutFiles([first, ...clips.filter((c) => c !== first)], p.bitmap || null);
  } catch (e) {
    console.error("Glint: the drag could not start", e);
    lwFlash(t("Could not start the drag. Use \"Add to the editor\" instead."), true);
  } finally {
    LW.dragging = false;
    document.body.classList.remove("lw-dragging");
  }
}

function lwInit() {
  const view = lw$("#lw-view"), q = lw$("#lw-q");
  lw$("#lw-name").textContent = t("Library");
  q.placeholder = t("Search clips and games");
  for (const [k, label] of [["min", "Minimize"], ["max", "Maximize"], ["close", "Close"]]) lw$(`[data-win="${k}"]`).setAttribute("aria-label", t(label));
  document.title = `Glint · ${t("Library")}`;

  q.addEventListener("input", () => { LW.q = q.value; lwRender(); });
  lw$("#lw-game").addEventListener("change", (e) => { LW.game = e.target.value; lwRender(); });
  lw$(".winctl").addEventListener("click", (e) => { const b = e.target.closest("[data-win]"); if (b) lwInvoke("win_action", { action: b.dataset.win }); });
  lw$("#lw-add").addEventListener("click", () => lwAdd(lwPicked()));

  view.addEventListener("mousedown", (e) => {
    LW.press = null;
    if (e.button !== 0 || LW.dragging) return;
    if (e.clientX - view.getBoundingClientRect().left >= view.clientWidth) return;
    const id = e.target.closest(".card")?.dataset.clip || null;
    const p = (LW.press = { id, x: e.clientX, y: e.clientY, ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey, bitmap: null });
    if (id) dragThumb(lwById(id)).then((b) => { if (LW.press === p) p.bitmap = b; });
  });
  window.addEventListener("mousemove", (e) => {
    const p = LW.press;
    if (!p || !p.id) return;
    if (e.buttons === 0) { LW.press = null; return; }
    if (Math.hypot(e.clientX - p.x, e.clientY - p.y) < 6) return;
    LW.press = null;
    lwStartDrag(p);
  });
  window.addEventListener("mouseup", () => {
    const p = LW.press;
    LW.press = null;
    if (!p) return;
    if (!p.id) { if (!p.ctrl && !p.shift) { LW.sel = []; LW.anchor = null; lwPaintSel(); } return; }
    const r = lwClick(LW.sel, LW.anchor, lwShown().map((c) => c.id), p.id, p);
    LW.sel = r.sel;
    LW.anchor = r.anchor;
    lwPaintSel();
  });
  window.addEventListener("blur", () => { LW.press = null; });
  view.addEventListener("dblclick", (e) => { const id = e.target.closest(".card")?.dataset.clip; if (id) lwAdd([id]); });
  document.addEventListener("keydown", (e) => {
    if (e.code === "F5" || e.code === "F3" || ((e.ctrlKey || e.metaKey) && ["KeyR", "KeyP", "KeyG"].includes(e.code))) e.preventDefault();
    if ((e.ctrlKey || e.metaKey) && e.code === "KeyA" && document.activeElement !== q) { e.preventDefault(); LW.sel = lwShown().map((c) => c.id); lwPaintSel(); }
    else if (e.code === "Escape") { if (document.activeElement === q && q.value) { q.value = ""; LW.q = ""; lwRender(); } else if (LW.sel.length) { LW.sel = []; lwPaintSel(); } }
    else if ((e.code === "Enter" || e.code === "NumpadEnter") && document.activeElement !== q && LW.sel.length) lw$("#lw-add").click();
    else if ((e.ctrlKey || e.metaKey) && (e.code === "KeyK" || e.code === "KeyF")) { e.preventDefault(); q.focus(); q.select(); }
  });
  for (const type of ["dragenter", "dragover", "drop"]) document.addEventListener(type, (e) => { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = "none"; });
  document.addEventListener("contextmenu", (e) => e.preventDefault());

  LT.event.listen("clips-changed", () => lwLoadSoon());
  LT.event.listen("libwin-note", ({ payload } = {}) => { if (payload?.text) lwFlash(String(payload.text), !!payload.bad); });
  window.addEventListener("storage", (e) => {
    if (e.key === "glint.lang") return location.reload();
    if (e.key && /^glint\.(theme|css|colors|corners|edits)$/.test(e.key)) { try { window.applyGlintTheme(localStorage.getItem("glint.theme") || "glint", localStorage.getItem("glint.css") || ""); } catch {} }
  });
  setInterval(() => { if (!document.hidden && !LW.dragging) lwRender(); }, 60000);
  lwLoad();
}

if (typeof document !== "undefined" && typeof window !== "undefined" && window.__TAURI__ && document.getElementById("lw")) lwInit();
if (typeof window !== "undefined" && typeof document !== "undefined") window.addEventListener("resize", () => requestAnimationFrame(lwCardSize));
