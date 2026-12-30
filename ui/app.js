"use strict";
const T = window.__TAURI__;
const invoke = (cmd, args) => T.core.invoke(cmd, args);
const fileSrc = (p) => T.core.convertFileSrc(p, window.GLINT_FILES);

const PREVIEWS = new Map();
const PREVIEW_ASKED = new Set();
const PREVIEW_MAKING = new Set();
const previewTell = (p) => window.dispatchEvent(new CustomEvent("glint-preview", { detail: { path: p } }));
const PREVIEW_LINUX = /Linux/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent);
function playSrc(p) {
  if (!p) return fileSrc(p);
  const pv = PREVIEWS.get(p);
  if (pv) return fileSrc(pv);
  if (!PREVIEW_ASKED.has(p)) {
    PREVIEW_ASKED.add(p);
    invoke("clip_preview", { path: p }).then((r) => { if (r) previewReady(p, r); }).catch(() => {});
  }
  return fileSrc(p);
}
function videosMoved(from, to) {
  const bare = (u) => String(u || "").replace(/[?&]v=[^&]*$/, "");
  const tagged = (u) => { const tag = String(u || "").slice(bare(u).length); return tag ? to + (to.includes("?") ? tag.replace(/^\?/, "&") : tag.replace(/^&/, "?")) : to; };
  for (const v of document.querySelectorAll("video")) {
    const cur = v.getAttribute("src") || v.src;
    if (bare(cur) !== from && bare(v.src) !== from) continue;
    const at = v.currentTime, paused = v.paused;
    if (bare(v.dataset.url) === from) v.dataset.url = tagged(v.dataset.url);
    const started = v.readyState >= 2 && (at > 0 || v.played.length > 0);
    if (paused && started) v.autoplay = false;
    v.src = tagged(cur);
    v.addEventListener("loadedmetadata", () => {
      try { if (at > 0) v.currentTime = at; } catch { }
      if (!paused) v.play().catch(() => {});
    }, { once: true });
  }
}
function previewReady(p, pv) {
  if (!p || !pv) return;
  PREVIEWS.set(p, pv);
  videosMoved(fileSrc(p), fileSrc(pv));
  PREVIEW_MAKING.delete(p);
  previewTell(p);
}
function previewsForget() { PREVIEWS.clear(); PREVIEW_ASKED.clear(); }
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const S = {
  settings: null, monitors: [], status: {}, clips: [], ffmpeg: null, blur: null,
  page: "library", tab: "all", q: "", sort: "new", made: "all", size: "m",
  dupes: "off", dupeExact: [], dupeScanning: false,
  show: "all",
  sounds: [],
  hardware: null,
  games: [],
  gamesOpen: false,
  folders: [],
  folder: null,
  sel: new Set(),
  anchor: null,
  jobs: {},
  open: null,
  capturing: null,
};

const ICON = {
  library: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m10 9 5 3-5 3z"/></svg>',
  star: '<svg viewBox="0 0 24 24"><path d="m12 3 2.7 5.6 6.1.8-4.5 4.2 1.1 6-5.4-3-5.4 3 1.1-6L3.2 9.4l6.1-.8z"/></svg>',
  blur: '<svg viewBox="0 0 24 24"><circle cx="15.500" cy="12" r="6"/><path d="M11.500 6a6 6 0 0 0 0 12" opacity=".6"/><path d="M7.500 6a6 6 0 0 0 0 12" opacity=".3"/></svg>',
  keys: '<svg viewBox="0 0 24 24"><rect x="2.500" y="6" width="19" height="12" rx="2"/><path d="M6.500 10h1M10 10h1M13.500 10h1M17 10h.5M7 14h10"/></svg>',
  rec: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.500"/><circle cx="12" cy="12" r="3" fill="currentColor"/></svg>',
  gear: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 0 0-.1-1.300l2-1.500-2-3.400-2.300 1a7 7 0 0 0-2.200-1.300L14 3h-4l-.4 2.500a7 7 0 0 0-2.200 1.300l-2.300-1-2 3.400 2 1.500a7 7 0 0 0 0 2.600l-2 1.500 2 3.400 2.300-1a7 7 0 0 0 2.200 1.300L10 21h4l.4-2.500a7 7 0 0 0 2.200-1.300l2.300 1 2-3.400-2-1.500c.1-.4.1-.8.1-1.300z"/></svg>',
  copy: '<svg viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>',
  paste: '<svg viewBox="0 0 24 24"><rect x="5" y="4.500" width="14" height="16" rx="2"/><path d="M9 4.500V4a1.500 1.500 0 0 1 1.500-1.500h3A1.500 1.500 0 0 1 15 4v.500M9 11h6M9 15h4"/></svg>',
  flag: '<svg viewBox="0 0 24 24"><path d="M6 21V4M6 4h11l-2.500 4L17 12H6"/></svg>',
  cut: '<svg viewBox="0 0 24 24"><circle cx="6" cy="6" r="2.500"/><circle cx="6" cy="18" r="2.500"/><path d="M8 7.500 20 18M8 16.500 20 6"/></svg>',
  folder: '<svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>',
  refresh: '<svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 1 0-2.300 6.300M20 5v6h-6"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="m5 12.500 4.500 4.500L19 7.500"/></svg>',
  edit: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16zM13.500 6.500l4 4"/></svg>',
  globe: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.500"/><path d="M3.500 12h17M12 3.500c2.600 2.400 3.900 5.200 3.900 8.500s-1.300 6.100-3.900 8.500c-2.600-2.400-3.900-5.200-3.900-8.500s1.300-6.100 3.900-8.500z"/></svg>',
  monitor: '<svg viewBox="0 0 24 24"><rect x="3" y="4.500" width="18" height="12" rx="2"/><path d="M9 20h6M12 16.500V20"/></svg>',
  image: '<svg viewBox="0 0 24 24"><rect x="3.500" y="4.500" width="17" height="15" rx="2"/><circle cx="9" cy="10" r="1.600"/><path d="m5 18 5-5 3 3 2.500-2.500L20 18"/></svg>',
  game: '<svg viewBox="0 0 24 24"><rect x="2.500" y="7" width="19" height="10" rx="5"/><path d="M7 10.500v3M5.500 12h3M15.500 11h.01M18 13h.01"/></svg>',
  compress: '<svg viewBox="0 0 24 24"><path d="M4 14h6v6M20 10h-6V4M14 10l6.500-6.500M3.500 20.500 10 14"/></svg>',
  rules: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="7" height="6" rx="1.500"/><rect x="14" y="14" width="7" height="6" rx="1.500"/><path d="M10 7h4a3 3 0 0 1 3 3v4"/></svg>',
  warn: '<svg viewBox="0 0 24 24"><path d="M12 3.500 2.500 20h19z"/><path d="M12 9.500v5M12 17.500h.01"/></svg>',
  funnel: '<svg viewBox="0 0 24 24"><path d="M3.500 5h17l-6.500 7.700V19l-4-2v-4.300z"/></svg>',
  chevDown: '<svg viewBox="0 0 24 24"><path d="m7 10 5 5 5-5"/></svg>',
  window: '<svg viewBox="0 0 24 24"><rect x="3" y="4.500" width="18" height="15" rx="2"/><path d="M3 9.200h18"/></svg>',
  mic: '<svg viewBox="0 0 24 24"><rect x="9" y="3.500" width="6" height="11" rx="3"/><path d="M5.500 11.500a6.500 6.500 0 0 0 13 0M12 18v2.500"/></svg>',
  box: '<svg viewBox="0 0 24 24"><path d="M12 3.500 19.500 7.700v8.600L12 20.500l-7.500-4.200V7.700z"/><path d="M4.500 7.700 12 12l7.500-4.300M12 12v8.500"/></svg>',
  link: '<svg viewBox="0 0 24 24"><path d="M10 14a4 4 0 0 0 5.700 0l3-3A4 4 0 0 0 13 5.300l-1 1M14 10a4 4 0 0 0-5.700 0l-3 3A4 4 0 0 0 11 18.700l1-1"/></svg>',
  palette: '<svg viewBox="0 0 24 24"><path d="M12 3.500a8.500 8.500 0 1 0 0 17c1.400 0 2-.9 2-1.900 0-1.700-1.300-2.100-.2-3.300.9-1 3.100.4 5.100-1.300 1.300-1.100 1.600-2.700 1.600-3.500 0-3.900-3.800-7-8.500-7z"/><circle cx="8" cy="11" r="1" fill="currentColor"/><circle cx="11" cy="7.500" r="1" fill="currentColor"/><circle cx="15.500" cy="8.500" r="1" fill="currentColor"/></svg>',
  sound: '<svg viewBox="0 0 24 24"><path d="M4 9.500v5h3.500l4.500 4v-13l-4.500 4zM15.500 9a4 4 0 0 1 0 6M18 6.500a7.500 7.500 0 0 1 0 11"/></svg>',
  plugSet: '<svg viewBox="0 0 24 24"><path d="M9 3v5M15 3v5M6.500 8h11v3.500a5.500 5.500 0 0 1-11 0zM12 17v4"/></svg>',
  info: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.500"/><path d="M12 11v5.500M12 7.700v.1"/></svg>',
};
const COMPRESS_MB = [10, 20, 50, 500]; // "Compress for Discord" sizes; Discord's upload limits are 10 MB free, 50 MB Nitro Basic, 500 MB Nitro

const PICON = {
  play: '<svg viewBox="0 0 24 24"><path d="M7 4.5v15l12.5-7.5z" fill="currentColor" stroke="none"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" fill="currentColor" stroke="none"/></svg>',
  vol: '<svg viewBox="0 0 24 24"><path d="M4 9.5v5h3.5l4.500 4v-13l-4.500 4z" fill="currentColor" stroke="none"/><path d="M15.5 9a4.200 4.200 0 0 1 0 6M18 6.500a7.800 7.800 0 0 1 0 11"/></svg>',
  mute: '<svg viewBox="0 0 24 24"><path d="M4 9.5v5h3.5l4.500 4v-13l-4.500 4z" fill="currentColor" stroke="none"/><path d="m16 9.500 5 5M21 9.500l-5 5"/></svg>',
  full: '<svg viewBox="0 0 24 24"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>',
  libwin: '<svg viewBox="0 0 24 24"><path d="M7 7V5.500a1.500 1.500 0 0 1 1.500-1.500h11a1.500 1.500 0 0 1 1.500 1.500v9a1.500 1.500 0 0 1-1.500 1.500H18"/><rect x="3" y="8" width="14" height="12" rx="1.500"/><path d="M3 12h14M7.500 12v8M12.500 12v8"/></svg>',
  loop: '<svg viewBox="0 0 24 24"><path d="m17 3 3 3-3 3M4 11V9a3 3 0 0 1 3-3h13M7 21l-3-3 3-3M20 13v2a3 3 0 0 1-3 3H4"/></svg>',
  back: '<svg viewBox="0 0 24 24"><path d="m11 6-6 6 6 6M19 6l-6 6 6 6"/></svg>',
  fwd: '<svg viewBox="0 0 24 24"><path d="m13 6 6 6-6 6M5 6l6 6-6 6"/></svg>',
};

const fmtClock = (s) => { s = Math.max(0, Math.floor(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtDur = (s) => { s = Math.max(0, Math.round(s)); const m = Math.floor(s / 60); return `${m}:${String(s % 60).padStart(2, "0")}`; };
const fmtDurMs = (s) => { s = Math.round(s * 10) / 10; const m = Math.floor(s / 60); return `${m}:${(s % 60).toFixed(1).padStart(4, "0")}`; };
const fmtLen = (s) => (s >= 60 ? (s % 60 ? t("{m} min {s}s", { m: Math.floor(s / 60), s: Math.round(s % 60) }) : t("{n} min", { n: s / 60 })) : t("{n}s", { n: s }));
const fmtSize = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(b >= 1e8 ? 0 : 1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);
function timeAgo(ms) {
  const s = (Date.now() - ms) / 1000;
  if (s < 60) return t("Just now");
  if (s < 3600) return t("{n} min ago", { n: Math.floor(s / 60) });
  if (s < 86400) { const n = Math.floor(s / 3600); return n === 1 ? t("1 hour ago") : t("{n} hours ago", { n }); }
  if (s < 86400 * 30) { const n = Math.floor(s / 86400); return n === 1 ? t("1 day ago") : t("{n} days ago", { n }); }
  return new Date(ms).toLocaleDateString();
}
function comboParts(k) {
  if (!k.key) return [];
  return [k.ctrl && "Ctrl", k.shift && "Shift", k.alt && "Alt", k.win && "Win", keyLabel(k.key)].filter(Boolean);
}
const comboText = (k) => comboParts(k).join(" + ");
const comboHtml = (k) => comboParts(k).map((p) => `<kbd>${esc(p)}</kbd>`).join("");
const hue = (s) => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };

let flashTimer;
function flash(msg, bad = false, ms = bad ? 5000 : 2200) {
  const el = $("#flash");
  el.textContent = msg;
  el.className = "flash" + (bad ? " bad" : "");
  el.hidden = false;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => (el.hidden = true), ms);
  if (bad && typeof sfxPlay === "function") sfxPlay("error");
}
const sfx = (name) => { if (typeof sfxPlay === "function") sfxPlay(name); };
const fail = (e) => {
  const text = String(e?.message ?? e);
  if (typeof cfaOnError === "function") cfaOnError(text);
  flash(t(text), true);
};

function ask(message, okLabel, noLabel = t("Cancel")) {
  return new Promise((resolve) => {
    okLabel = okLabel || t("OK");
    const el = $("#confirm");
    el.innerHTML = `<div class="confirm-box"><p>${esc(message)}</p><div class="confirm-row"><button class="btn" data-c="no">${esc(noLabel)}</button><button class="btn solid-danger" data-c="yes">${esc(okLabel)}</button></div></div>`;
    el.hidden = false;
    const done = (yes) => { el.hidden = true; el.innerHTML = ""; el.onclick = null; askKey = null; resolve(yes); };
    askKey = (e) => { if (e.code === "Enter" || e.code === "NumpadEnter") done(true); else if (e.code === "Escape") done(false); };
    el.onclick = (e) => { const b = e.target.closest("[data-c]"); if (b) done(b.dataset.c === "yes"); else if (e.target === el) done(false); };
  });
}
let askKey = null;

function askQuit(busy) {
  return ask(busy === 1
    ? t("A render, compression or export is still running. Quitting Glint stops it and its result is lost. Quit anyway?")
    : t("{n} renders, compressions or exports are still running. Quitting Glint stops them and their results are lost. Quit anyway?", { n: busy }), t("Quit Glint"));
}

const quitEnds = () => Promise.race([invoke("quit_ends"), new Promise((r) => setTimeout(r, 1500))]).catch(() => null);
const restartEnds = (u) => [
  u.stream && t("You are live. Restarting Glint ends the stream."),
  u.recording && t("A recording is running. Restarting Glint ends it and keeps what was recorded so far."),
  u.jam && t("You are in a Music Jam. Restarting Glint takes you out of it."),
  u.renders === 1 && t("A render, compression or export is still running. Restarting Glint stops it and its result is lost."),
  u.renders > 1 && t("{n} renders, compressions or exports are still running. Restarting Glint stops them and their results are lost.", { n: u.renders }),
].filter(Boolean).join("\n");
async function restartWith(command, agreed = {}) {
  for (let now; (now = await invoke(command, { agreed })); agreed = now) {
    if (!(await ask(`${restartEnds(now)}\n${t("Restart Glint now?")}`, t("Restart Glint")))) return false;
  }
  return true;
}
function rendersRunning() {
  const rows = jobsRows().filter(jobsActive), exports = rows.filter((r) => r.exportId).length;
  return rows.length - exports + Math.max(exports, edExportsRunning.size);
}
const unsavedEdit = () => !!SE?.pending || (!!S.open && edUnsaved(S.player));
async function closeEditOk() {
  if (!(await sePause())) return false;
  if (!S.open || !edUnsaved(S.player)) return true;
  if (!(await edLeaveOk())) return false;
  closeClip();
  return true;
}
function saveNow() {
  const P = S.player;
  const saved = Promise.allSettled([flushSettings(), P ? projFlush(P) : null]).then(() => true);
  return Promise.race([saved, new Promise((r) => setTimeout(r, 1500, false))]);
}
async function closeQuestions(how) {
  ddClose(false);
  const open = $("#confirm");
  if (!open.hidden) {
    open.dispatchEvent(new KeyboardEvent("keydown", { code: "Escape", key: "Escape", bubbles: true }));
    await new Promise((r) => setTimeout(r, 0));
  }
  cpClose(true);
  exsCloseDialog();
  const quits = how === "quit" || S.settings?.close_to_tray === false;
  const { stream, recording, renders = 0 } = (quits && (await quitEnds())) || {};
  const busy = quits ? Math.max(renders, rendersRunning()) : 0;
  if (!stream && !recording && !busy && !unsavedEdit()) return true;
  if (how) invoke("win_action", { action: "front" });
  const full = document.fullscreenElement;
  if (full && !full.contains(open)) await document.exitFullscreen().catch(() => {});
  if (stream && !(await ask(t("You are live. Quitting Glint ends the stream. Quit anyway?"), t("Quit Glint")))) return false;
  if (recording && !(await ask(t("A recording is running. Quitting Glint ends it and keeps what was recorded so far. Quit anyway?"), t("Quit Glint")))) return false;
  return (!busy || (await askQuit(busy))) && closeEditOk();
}
async function closeWindow(how) {
  const quiet = how === "update" || how === "hold-over";
  try {
    document.activeElement?.blur?.();
    if (how === "update" && edExportsRunning.size) return;
    if (how === "hold-over") await Promise.allSettled([...edExportsRunning]);
    if (quiet ? unsavedEdit() : !(await closeQuestions(how))) return;
    const saved = await saveNow();
    if (quiet && !saved) return;
    S.player?.stop();
  } catch (e) {
    console.error("Glint: the last steps before closing failed", e);
    if (quiet) return;
  }
  if (quiet) return invoke("win_action", { action: how === "update" ? "update-ready" : how });
  S.away = true;
  const stay = how !== "quit" && S.settings?.close_to_tray !== false && edExportsRunning.size;
  return invoke("win_action", { action: how === "quit" ? "quit" : stay ? "close-after-export" : "close" });
}
window.addEventListener("focus", () => { S.away = false; });

function askText(message, value = "", okLabel) {
  return new Promise((resolve) => {
    okLabel = okLabel || t("OK");
    const el = $("#confirm");
    el.innerHTML = `<div class="confirm-box"><p>${esc(message)}</p><input class="field ask-input" type="text" maxlength="60" spellcheck="false" value="${esc(value)}"><div class="confirm-row"><button class="btn" data-c="no">${t("Cancel")}</button><button class="btn primary" data-c="yes">${esc(okLabel)}</button></div></div>`;
    el.hidden = false;
    const input = $(".ask-input", el);
    input.focus();
    input.select();
    const done = (yes) => { const v = input.value.trim(); el.hidden = true; el.innerHTML = ""; el.onclick = null; askKey = null; resolve(yes && v ? v : null); };
    askKey = (e) => { if (e.code === "Enter" || e.code === "NumpadEnter") done(true); else if (e.code === "Escape") done(false); else return "pass"; };
    el.onclick = (e) => { const b = e.target.closest("[data-c]"); if (b) done(b.dataset.c === "yes"); else if (e.target === el) done(false); };
  });
}

function askDuration(secs) {
  return new Promise((resolve) => {
    const el = $("#confirm");
    secs = clamp(Math.round(+secs || 30), 5, 3600);
    el.innerHTML = `<div class="confirm-box"><p>${esc(t("How far back should this key clip?"))}</p>
      <div class="dur-row"><label><input class="field" type="number" min="0" max="60" step="1" data-dur="m" value="${Math.floor(secs / 60)}"><span>${esc(t("minutes"))}</span></label>
        <label><input class="field" type="number" min="0" max="59" step="1" data-dur="s" value="${secs % 60}"><span>${esc(t("seconds"))}</span></label></div>
      <div class="small dur-note">${esc(t("From 5 seconds to 60 minutes. Longer clips use more memory or disk."))}</div>
      <div class="confirm-row"><button class="btn" data-c="no">${t("Cancel")}</button><button class="btn primary" data-c="yes">${esc(t("Set length"))}</button></div></div>`;
    el.hidden = false;
    const num = (k) => Math.max(0, Math.floor(+$(`[data-dur="${k}"]`, el).value || 0));
    const total = () => num("m") * 60 + num("s");
    const ok = () => total() >= 5 && total() <= 3600;
    const paint = () => { $(".dur-note", el).classList.toggle("bad", !ok()); $('[data-c="yes"]', el).disabled = !ok(); };
    const done = (yes) => { const v = total(); if (yes && !ok()) return; el.hidden = true; el.innerHTML = ""; el.onclick = null; el.oninput = null; askKey = null; resolve(yes ? v : null); };
    askKey = (e) => { if (e.code === "Enter" || e.code === "NumpadEnter") done(true); else if (e.code === "Escape") done(false); else return "pass"; };
    el.oninput = paint;
    el.onclick = (e) => { const b = e.target.closest("[data-c]"); if (b) done(b.dataset.c === "yes"); else if (e.target === el) done(false); };
    const first = $('[data-dur="m"]', el);
    first.focus();
    first.select();
    paint();
  });
}

function askFolder() {
  return new Promise((resolve) => {
    const el = $("#confirm");
    let color = "";
    const swatches = () => `<button type="button" class="fc-sw fc-none${color ? "" : " on"}" data-nf="" title="${esc(t("No color"))}" aria-label="${esc(t("No color"))}"></button>`
      + FOLDER_COLORS.map(([hex, label]) => `<button type="button" class="fc-sw${color === hex ? " on" : ""}" data-nf="${hex}" style="background:${hex}" title="${esc(t(label))}" aria-label="${esc(t(label))}"></button>`).join("");
    el.innerHTML = `<div class="confirm-box"><p>${esc(t("Name the new folder"))}</p>
      <input class="field ask-input" type="text" maxlength="60" spellcheck="false" value="">
      <div class="small nf-label">${esc(t("Color (if you want one)"))}</div>
      <div class="nf-colors">${swatches()}</div>
      <div class="confirm-row"><button class="btn" data-c="no">${t("Cancel")}</button><button class="btn primary" data-c="yes">${esc(t("Create folder"))}</button></div></div>`;
    el.hidden = false;
    const input = $(".ask-input", el);
    input.focus();
    const done = (yes) => { const v = input.value.trim(); el.hidden = true; el.innerHTML = ""; el.onclick = null; askKey = null; resolve(yes && v ? { name: v, color } : null); };
    askKey = (e) => { if (e.code === "Enter" || e.code === "NumpadEnter") done(true); else if (e.code === "Escape") done(false); else return "pass"; };
    el.onclick = (e) => {
      const sw = e.target.closest("[data-nf]");
      if (sw) { color = sw.dataset.nf; $(".nf-colors", el).innerHTML = swatches(); return input.focus(); }
      const b = e.target.closest("[data-c]");
      if (b) done(b.dataset.c === "yes"); else if (e.target === el) done(false);
    };
  });
}

let saveTimer = 0;
async function sendSettings() {
  saveTimer = 0;
  try { S.status = await invoke("save_settings", { settings: S.settings }); renderChrome(); } catch (e) { fail(e); }
  startupCheck();
}
function flushSettings() {
  if (!saveTimer) return null;
  clearTimeout(saveTimer);
  return sendSettings();
}
async function startupCheck() {
  if (!S.store) return;
  let now = "";
  try { now = S.settings.autostart ? await invoke("startup_state") : ""; } catch (e) { console.error("Glint: startup_state failed", e); }
  if (now === S.startup) return;
  S.startup = now;
  if (S.page === "settings" && !S.open) render();
}
function saveSettings(rerender = false) {
  if (typeof plugBeforeSave === "function") plugBeforeSave();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(sendSettings, 200);
  if (rerender) render();
  else renderChrome();
}
function setPath(obj, path, value) {
  const parts = path.split(".");
  const last = parts.pop();
  parts.reduce((o, p) => o[p], obj)[last] = value;
}
const getPath = (obj, path) => path.split(".").reduce((o, p) => o?.[p], obj);

const clipBinds = () => S.settings.keybinds.filter((k) => k.action === "clip");
const quickSecs = () => { const secs = clipBinds().map((k) => k.seconds); return secs.length ? Math.min(...secs, 3600) || 30 : 30; };
const maxSecs = () => Math.max(30, ...clipBinds().map((k) => k.seconds), ...S.settings.keybinds.filter((k) => kbHolds(k) && k.hold_action === "clip").map((k) => k.hold_seconds));
const quickBind = () => {
  const secs = quickSecs();
  const same = clipBinds().filter((k) => k.key && Math.min(k.seconds, 3600) === secs);
  return same.find((k) => kbMon(k) === -1 || kbMon(k) === capMon().index) || same[0] || null;
};
const monName = (m) => t("Monitor {n}", { n: (m.index || 0) + 1 });
const monShort = (m) => `${monName(m)} · ${m.width}×${m.height}`;
const CAP_MON_KEYS = { fps: "monitor_fps", height: "monitor_height" };
const capOwnKey = (map, mon) => { const id = String(mon?.id || "").toLowerCase(); return id && map ? Object.keys(map).find((k) => k.toLowerCase() === id) : undefined; };
function capGet(key, settings = S.settings, mon = capMon()) {
  const map = settings[CAP_MON_KEYS[key]];
  if (!CAP_MON_KEYS[key]) return getPath(settings, key);
  const own = capOwnKey(map, mon);
  const v = own !== undefined ? map[own] : settings[key];
  if (key === "fps") return mon?.hz ? Math.max(5, Math.min(v, Math.max(60, mon.hz))) : v;
  return mon?.height && v >= mon.height ? 0 : v;
}
function capSet(key, value) {
  const name = CAP_MON_KEYS[key], mon = capMon();
  if (!name || !mon.id) return setPath(S.settings, key, value);
  const map = S.settings[name] || (S.settings[name] = {});
  const own = capOwnKey(map, mon);
  if (own !== undefined) delete map[own];
  map[mon.id] = value;
}
const capMon = () => S.monitors.find((m) => m.index === S.settings.monitor) || S.monitors[0] || { index: 0, name: "", width: 0, height: 0 };

const uiPref = (key, def) => { try { const v = localStorage.getItem(key); return v === null ? def : v === "1"; } catch { return def; } };
const setUiPref = (key, on) => { try { localStorage.setItem(key, on ? "1" : "0"); } catch {} };
S.sideMin = uiPref("glint.sideMin", false);
S.foldersOpen = uiPref("glint.foldersOpen", false);
S.gamesOpen = uiPref("glint.gameChipsOpen", false);
S.folderChipsOpen = uiPref("glint.folderChipsOpen", false);
S.filtersOpen = uiPref("glint.filtersOpen", false);

const PRESSABLE = "button, a, summary, label, select, input[type=range], [role=button], [data-hold]";
let pressEl = null;
let renderOwed = false;
let navPressAt = -1e9;
const typedIn = () => {
  const el = document.activeElement;
  return el?.matches?.("#view input:not([type=checkbox], [type=radio], [type=range], [type=color]), #view textarea") && el.value !== el.defaultValue ? el : null;
};
const lateRender = () => setTimeout(render);
/** Draws the page again, but not over text the user is typing: then it waits until they leave the field. */
function renderAfterTyping() {
  const el = typedIn();
  if (!el) return render();
  renderChrome();
  el.addEventListener("blur", lateRender, { once: true });
}
const pressHolds = (root) => !!(pressEl && pressEl.isConnected && root && root.contains(pressEl));
const keepHtml = (sel) => ({
  set innerHTML(html) {
    const el = $(sel);
    if (!el || el.__html === html) return;
    if (pressHolds(el)) { renderOwed = true; return; }
    el.__html = html;
    el.innerHTML = html;
  },
});
document.addEventListener("pointerdown", (e) => {
  pressEl = e.button === 0 ? e.target.closest?.(PRESSABLE) || null : null;
}, true);
{
  const pressEnd = () => {
    if (!pressEl) return;
    pressEl = null;
    if (renderOwed) { renderOwed = false; setTimeout(() => { if (!pressEl) render(); else renderOwed = true; }, 0); }
  };
  document.addEventListener("pointerup", pressEnd, true);
  document.addEventListener("pointermove", (e) => { if (!(e.buttons & 1)) pressEnd(); }, true);
  document.addEventListener("pointercancel", pressEnd, true);
  window.addEventListener("blur", pressEnd);
}

function chromeText(el, text) {
  if (!el) return;
  const s = String(text ?? "");
  const n = el.firstChild;
  if (n && n.nodeType === 3 && el.childNodes.length === 1) { if (n.data !== s) n.data = s; return; }
  if (el.textContent !== s) el.textContent = s;
}
function chromeHtml(el, html) {
  if (!el) return;
  if (el.__chHtml === html && el.innerHTML === el.__chSer) return;
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  if (!chromeMorph(el, tpl.content)) el.replaceChildren(...tpl.content.childNodes);
  el.__chHtml = html;
  el.__chSer = el.innerHTML;
}
function chromeShape(a, b) {
  if (a.nodeType !== b.nodeType || a.nodeName !== b.nodeName || a.childNodes.length !== b.childNodes.length) return false;
  for (let i = 0; i < a.childNodes.length; i++) if (!chromeShape(a.childNodes[i], b.childNodes[i])) return false;
  return true;
}
function chromeMorph(el, frag) {
  if (el.childNodes.length !== frag.childNodes.length) return false;
  for (let i = 0; i < frag.childNodes.length; i++) if (!chromeShape(el.childNodes[i], frag.childNodes[i])) return false;
  const patch = (a, b) => {
    if (a.nodeType === 3 || a.nodeType === 8) { if (a.data !== b.data) a.data = b.data; return; }
    if (a.nodeType !== 1) return;
    for (const at of [...a.attributes]) if (!b.hasAttribute(at.name)) a.removeAttribute(at.name);
    for (const at of b.attributes) if (a.getAttribute(at.name) !== at.value) a.setAttribute(at.name, at.value);
    for (let i = 0; i < a.childNodes.length; i++) patch(a.childNodes[i], b.childNodes[i]);
  };
  for (let i = 0; i < frag.childNodes.length; i++) patch(el.childNodes[i], frag.childNodes[i]);
  return true;
}
const chromeAttr = (el, name, value) => { if (el && el.getAttribute(name) !== value) el.setAttribute(name, value); };

// CSS centering of the text box can sit the letters a pixel high: every font carries different space
// above and below its capitals, the browser paints a line of text from a whole screen pixel (it rounds), and
// the 20px keycap sits on a half pixel in the top bar. So it is worked out here in screen pixels (CSS px times
// the display scale and the interface size), for the font the app really got (Geist, Segoe UI, a fallback):
//   - the name's size makes its capitals a whole number of pixels tall, even or odd like the keycap's height,
//     so the space above and below them can be equal (at 100 %: 8px capitals in the 20px keycap, 6 and 6);
//   - its line starts a whole number of pixels below the keycap's top, so both round the same way, and that
//     number puts the baseline exactly where the capitals are centered.
const KC = { watched: false, dpr: 0 };
function snapPauseIcon() {
  const ico = $("#btn-toggle .tg-ico");
  if (!ico) return;
  const D = window.devicePixelRatio || 1;
  const frame = ico.parentElement.getBoundingClientRect(), centred = (size, room) => size + ((Math.round(room * D) - size) & 1);
  const bar = Math.max(1, Math.round(2 * D)), w = centred(2 * bar + Math.round(4 * D), frame.width), h = centred(Math.round(10 * D), frame.height);
  const l = bar / 2, r = w - l, m = h / 2, b = h - l;
  const d = S.status?.recording
    ? `M${l} ${l}L${l} ${m}L${l} ${b}ZM${r} ${l}L${r} ${m}L${r} ${b}Z`
    : `M${l} ${l}L${r} ${m}L${l} ${b}ZM${r} ${m}L${r} ${m}L${r} ${m}Z`;
  const path = ico.firstElementChild;
  if (path.getAttribute("d") !== d) path.setAttribute("d", d);
  ico.setAttribute("viewBox", `0 0 ${w} ${h}`);
  ico.style.cssText = `width:${w / D}px;height:${h / D}px;stroke-width:${bar}`;
  const box = ico.getBoundingClientRect();
  ico.style.left = `${Math.round(box.left * D) / D - box.left}px`;
  ico.style.top = `${Math.round(box.top * D) / D - box.top}px`;
}
function fitKeycap() {
  const btn = $("#btn-clip");
  if (!btn) return;
  let done = false;
  try {
    const D = KC.dpr = window.devicePixelRatio || 1;
    const H = Math.round(20 * D);
    const probe = document.createElement("kbd");
    probe.className = "kc";
    probe.style.cssText = "position:absolute;visibility:hidden;pointer-events:none;height:auto;border:0";
    probe.innerHTML = '<span style="position:static">H<i style="display:inline-block;width:0;height:0;vertical-align:baseline"></i></span>';
    btn.appendChild(probe);
    const line = probe.firstChild, mark = line.lastChild, cs = getComputedStyle(probe);
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.font = `${cs.fontWeight} 100px ${cs.fontFamily}`;
    const capEm = ctx.measureText("H").actualBoundingBoxAscent / 100;
    if (capEm > 0.5 && capEm < 0.9) {
      let cap = Math.round(8.2 * D);
      if ((H - cap) % 2) cap += cap < 8.2 * D ? 1 : -1;
      const fs = cap / D / capEm, base = (H + cap) / 2;
      for (const extra of [0, 1, 2]) {
        const lh = (H + extra) / D;
        line.style.cssText = `position:static;font-size:${fs}px;line-height:${lh}px`;
        const box = line.getBoundingClientRect(), b = (mark.getBoundingClientRect().top - box.top) * D;
        if (!box.height) break;
        if (Math.abs(b - Math.round(b)) > 0.05 && extra < 2) continue;
        btn.style.setProperty("--kc-fs", fs.toFixed(3) + "px");
        btn.style.setProperty("--kc-lh", lh.toFixed(4) + "px");
        btn.style.setProperty("--kc-top", ((base - Math.round(b)) / D - 1).toFixed(4) + "px");
        done = true;
        break;
      }
    }
    probe.remove();
  } catch { }
  if (!done) { KC.dpr = 0; for (const v of ["--kc-fs", "--kc-lh", "--kc-top"]) btn.style.removeProperty(v); }
}
function kcWatch() {
  KC.watched = true;
  fitKeycap();
  document.fonts?.ready?.then(fitKeycap);
  window.addEventListener("resize", () => { if ((window.devicePixelRatio || 1) !== KC.dpr) fitKeycap(); snapPauseIcon(); });
}

function renderChrome() {
  if (!S.settings) return;
  for (const el of $$("[data-i18n]")) chromeText(el, t(el.dataset.i18n));
  for (const el of $$("[data-i18n-ph]")) { const ph = t(el.dataset.i18nPh); if (el.placeholder !== ph) el.placeholder = ph; }
  if (typeof updRender === "function") updRender();
  if (typeof jobsRender === "function") jobsRender();
  if (typeof capRender === "function") capRender();
  if (typeof plugTopbarRender === "function") plugTopbarRender();
  if (typeof sfxFromSettings === "function") sfxFromSettings(S.settings);
  document.documentElement.style.setProperty("--nav-op", String(clamp(+S.settings.nav_opacity || 60, 20, 100) / 100));
  $("#app").classList.toggle("side-min", S.sideMin);
  chromeAttr($("#side-toggle"), "title", S.sideMin ? t("Show the sidebar") : t("Hide the sidebar"));
  chromeAttr($("#side-toggle"), "aria-label", $("#side-toggle").title);
  chromeAttr($("#search"), "title", t("Search clips and games"));
  const navItem = (id, label, icon, count) =>
    `<button class="nav-item${S.page === id ? " active" : ""}" data-page="${id}" data-hover title="${label}">${ICON[icon]}<span class="label">${label}</span>${count ? `<span class="badge">${count}</span>` : ""}</button>`;
  const inFolder = S.page === "library" && !!S.folder;
  const folderList = S.folders.map((f) => {
    const n = S.clips.filter((c) => c.folder === f).length;
    return fcDeco(`<button class="nav-item small${inFolder && S.folder === f ? " active" : ""}" data-folder="${esc(f)}" data-hover title="${esc(f)}">${folderIcon(f)}<span class="label">${esc(f)}</span>${n ? `<span class="badge">${n}</span>` : ""}</button>`, f);
  }).join("") + `<button class="nav-item small ghost" data-act="folder-new" data-hover>${ICON.plus}<span class="label">${t("New folder")}</span></button>`;
  keepHtml("#nav-general").innerHTML =
    navItem("library", t("Library"), "library", S.clips.length).replace(' active"', S.folder ? '"' : ' active"') +
    navItem("favorites", t("Favorites"), "star", S.clips.filter((c) => c.favorite).length) +
    navItem("rendered", t("Rendered"), "blur", S.clips.filter((c) => c.kind === "blur").length) +
    `<button class="nav-item nav-fold${inFolder && (!S.foldersOpen || S.sideMin) ? " active" : ""}" data-act="folders-toggle" data-sfx="tap" data-hover aria-expanded="${S.foldersOpen}" title="${esc(t("Folders"))}">${ICON.folder}<span class="label">${t("Folders")}</span>${S.folders.length ? `<span class="badge">${S.folders.length}</span>` : ""}<svg class="nav-chev" viewBox="0 0 24 24"><path d="m8 10 4 4 4-4"/></svg></button>` +
    `<div class="nav-sub nav-tree" id="nav-folders"${S.foldersOpen ? "" : " hidden"}>${folderList}</div>`;
  const live = typeof plugNavLive === "function" ? plugNavLive(navItem) : "";
  keepHtml("#nav-live").innerHTML = live;
  $(".nav-live-label").hidden = $("#nav-live").hidden = !live;
  keepHtml("#nav-tools").innerHTML =
    (typeof plugNavBuiltin === "function" ? plugNavBuiltin(navItem) : "") +
    navItem("editor", t("Editor"), "edit", Array.isArray(S.projects) ? S.projects.length : 0) +
    navItem("compress", t("Compress"), "compress") +
    navItem("rules", t("Render rules"), "rules", Array.isArray(S.settings.rules) ? S.settings.rules.length : 0) +
    navItem("blur", t("Blur"), "blur") +
    (typeof plugNavHtml === "function" ? plugNavHtml(navItem) : "");
  keepHtml("#nav-foot").innerHTML = navItem("settings", t("Settings"), "gear");
  const inSet = inSettings();
  if ($("#side-main").hidden !== inSet) $("#side-main").hidden = inSet;
  if ($("#side-set").hidden === inSet) $("#side-set").hidden = !inSet;
  chromeAttr($(".set-back"), "title", t("Back to the app"));
  const setQ = $("#set-q");
  if (setQ && document.activeElement !== setQ && setQ.value !== (S.setQ || "")) setQ.value = S.setQ || "";
  setNavRender();

  const st = S.status || {};
  const on = !!st.recording;
  const tgl = $("#btn-toggle");
  const tglState = on ? "on" : "off";
  if (tgl.dataset.state !== tglState) tgl.dataset.state = tglState;
  const pauseKb = (S.settings.keybinds || []).find((k) => k.action === "toggle" && k.key);
  const pauseWord = on ? t("Pause") : t("Resume");
  chromeAttr(tgl, "title", pauseKb ? `${pauseWord} (${comboText(pauseKb)})` : pauseWord);
  chromeAttr(tgl, "aria-label", pauseWord);
  const clipKb = quickBind();
  if (!KC.watched) kcWatch();
  chromeHtml($("#btn-clip .clip-keys"), clipKb ? comboParts(clipKb).map((p) => `<kbd class="kc"><span>${esc(p)}</span></kbd>`).join("") : "");
  if ($("#btn-clip .clip-keys").hidden !== !clipKb) $("#btn-clip .clip-keys").hidden = !clipKb;
  chromeText($("#btn-clip .clip-label"), t("Clip {length}", { length: fmtLen(quickSecs()) }));
  chromeAttr($("#btn-clip"), "title", clipKb
    ? t("{keys} to clip the last {length}", { keys: comboText(clipKb), length: fmtLen(quickSecs()) })
    : t("Clip last {length}", { length: fmtLen(quickSecs()) }));
  if ($("#btn-clip").disabled !== !on) $("#btn-clip").disabled = !on;
  if ($("#btn-shot").disabled !== !on) $("#btn-shot").disabled = !on;
  const shotHidden = S.settings.shot_button === false;
  if ($("#btn-shot").hidden !== shotHidden) $("#btn-shot").hidden = shotHidden;
  const shotKb = (S.settings.keybinds || []).find((k) => k.action === "screenshot" && k.key);
  chromeAttr($("#btn-shot"), "title", shotKb ? t("Screenshot ({keys})", { keys: comboText(shotKb) }) : t("Screenshot"));
  chromeAttr($("#btn-shot"), "aria-label", t("Screenshot"));
  if (typeof recRender === "function") recRender();
  snapPauseIcon();

  const enc = { nvenc: "NVENC", amf: "AMF", qsv: "Quick Sync", x264: "x264 (CPU)" }[st.encoder] || st.encoder || "";
  let state = !on
    ? esc(t("Paused"))
    : st.error
      ? `<b style="color:var(--danger)">${esc(st.error)}</b>${typeof depsErrorExtra === "function" ? depsErrorExtra(st.error) : ""}`
      : (() => {
        const info = `${st.width}×${st.height} @ ${st.fps} fps${enc ? " · " + enc : ""}`;
        return st.game ? t("<b>Clipping</b> {game} · {info}", { game: esc(st.game), info }) : t("<b>Clipping</b> {info}", { info });
      })();
  const capText = typeof capStatusText === "function" ? capStatusText(st) : "";
  if (capText) state = capText;
  if (on && !st.error && IS_LINUX && st.method === "portal" && st.fps > 0 && st.fps_actual > 0 && st.fps_actual < st.fps * 0.6) {
    state += ` · <span class="sb-more bad" title="${esc(t("The desktop only shares about {n} pictures a second with this capture. Install GPU Screen Recorder in Settings, Components: Glint then records games at their full frame rate.", { n: Math.round(st.fps_actual) }))}">${ICON.warn}${esc(t("Low frame rate: install GPU Screen Recorder (Settings, Components)"))}</span>`;
  }
  const caps = Array.isArray(st.captures) ? [...st.captures].sort((a, b) => !!b.primary - !!a.primary) : [];
  if (on && caps.length > 1) {
    const n = caps.length - 1;
    const bad = !st.error && caps.some((c) => !c.primary && c.error);
    const tip = [t("Buffered monitors:"), ...caps.map((c) => `${monName({ index: c.monitor })}  ${c.width}×${c.height} · ${Math.round(c.fps_actual || 0)}/${c.fps || 0} fps${c.primary ? "  " + t("(capture monitor)") : ""}${c.error ? "\n    " + t("Capture problem:") + " " + c.error : ""}`)].join("\n");
    state += ` · <span class="sb-more${bad ? " bad" : ""}" title="${esc(tip)}">${bad ? ICON.warn : ""}${n === 1 ? t("+1 monitor") : t("+{n} monitors", { n })}</span>`;
  }
  chromeHtml($("#sb-state"), state);
  const bufVars = { now: fmtDur(st.buffer_secs || 0), max: fmtDur(st.buffer_max || 0), size: fmtSize(st.buffer_bytes || 0), disk: fmtSize(st.buffer_disk_bytes || 0) };
  chromeHtml($("#sb-buffer"), !on ? "" : st.buffer_disk_bytes ? t("Buffer <b>{now}</b> / {max} · {size} RAM + {disk} disk", bufVars) : t("Buffer <b>{now}</b> / {max} · {size}", bufVars));
  const load = $("#sb-load");
  chromeText(load, on
    ? t("{now}/{max} FPS · CPU {cpu}% · RAM {ram}", { now: Math.round(st.fps_actual || 0), max: st.fps || 0, cpu: (st.cpu_pct || 0).toFixed(1), ram: fmtSize(st.ram_total > 0 ? st.ram_total : (st.ram_app || 0) + (st.ram_ffmpeg || 0)) })
    : "");
  const tip = on && st.ram_total > 0 && st.ram_window > 0 ? ramTip(st) : "";
  if (load) {
    if (load.dataset.tip !== tip) load.dataset.tip = tip;
    load.classList.toggle("has-tip", !!tip);
    ramTipShow(load);
  }
}

function ramTipShow(load) {
  let box = document.getElementById("sb-tip");
  const tip = load.dataset.tip || "";
  if (!load.matches(":hover") || !tip) { box?.remove(); return; }
  if (!box) {
    box = document.createElement("div");
    box.id = "sb-tip";
    box.className = "sb-tip";
    box.setAttribute("role", "tooltip");
    document.body.append(box);
  }
  if (box.textContent !== tip) box.textContent = tip;
  const r = load.getBoundingClientRect();
  const w = box.offsetWidth;
  box.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.right - w)) + "px";
  box.style.top = Math.max(8, r.top - box.offsetHeight - 6) + "px";
}

function ramTip(st) {
  return [
    t("Memory, counted like the Memory column of Task Manager:"),
    "  " + t("Replay buffer: {size}", { size: fmtSize(st.buffer_bytes || 0) }),
    "  " + t("Recording (Glint and ffmpeg): {size}", { size: fmtSize((st.ram_app || 0) + (st.ram_ffmpeg || 0)) }),
    "  " + t("This window: {size}", { size: fmtSize(st.ram_window || 0) }),
    t("The window's share is freed while Glint sits in the tray."),
  ].join("\n");
}

const isGifClip = (c) => !!c && (c.kind === "gif" || /\.gif$/i.test(c.path || ""));
const isShotClip = (c) => !!c && (c.kind === "shot" || /\.(png|jpe?g|webp)$/i.test(c.path || ""));
const isStillClip = (c) => isGifClip(c) || isShotClip(c);
const LIB_SHOW = () => [["all", t("Everything"), null], ["clips", t("Clips only"), (c) => !isStillClip(c)], ["gif", t("GIFs only"), isGifClip], ["shots", t("Screenshots only"), isShotClip]];
function pageClips() {
  let list = S.clips;
  if (S.page === "favorites") list = list.filter((c) => c.favorite);
  if (S.page === "rendered") list = list.filter((c) => c.kind === "blur");
  if (S.page === "library" && S.folder !== null) list = list.filter((c) => (c.folder || "") === S.folder);
  return list;
}
const madePool = () => (S.tab === "all" ? pageClips() : pageClips().filter((c) => c.game === S.tab));
function visibleClips() {
  let list = pageClips();
  if (S.made !== "all") list = list.filter((c) => madeMatch(c, S.made));
  const show = S.show !== "all" && LIB_SHOW().find(([v]) => v === S.show)?.[2];
  if (show) list = list.filter(show);
  const base = list;
  if (S.tab !== "all") list = list.filter((c) => c.game === S.tab);
  const q = S.q.trim().toLowerCase();
  if (q) list = list.filter((c) => c.title.toLowerCase().includes(q) || c.game.toLowerCase().includes(q));
  const by = { new: (a, b) => b.created - a.created, old: (a, b) => a.created - b.created, long: (a, b) => b.duration - a.duration, big: (a, b) => b.size - a.size, name: (a, b) => a.title.localeCompare(b.title) }[S.sort];
  if (S.dupes === "off") return { base, list: [...list].sort(by) };
  const groups = dupeGroupsShown(list, S.dupes === "exact" ? S.dupeExact : dupeMomentGroups(list), S.dupes);
  return { base, list: groups.flat(), dupeGroups: groups };
}
async function setDupes(mode) {
  S.dupes = mode;
  S.sel.clear();
  if (mode !== "exact") return render();
  S.dupeScanning = true;
  render();
  try { S.dupeExact = (await invoke("find_duplicates")) || []; }
  catch (e) { if (S.dupes === "exact") S.dupes = "off"; fail(e); }
  finally { S.dupeScanning = false; render(); }
}
function dupeBarHtml(groups) {
  const extras = dupeExtras(groups);
  return `<div class="dupe-bar"><b>${esc(extras.length === 1 ? t("1 extra copy") : t("{n} extra copies", { n: extras.length }))}</b><span class="muted">${fmtSize(extras.reduce((bytes, c) => bytes + c.size, 0))}</span>
    <button class="btn sm" data-act="dupe-select" title="${esc(t("Selects every copy except one per group. Favorites are kept first."))}">${ICON.check}${esc(t("Select extra copies"))}</button></div>`;
}

const clipMade = (c) => (Array.isArray(c.made) && c.made.length ? c.made : ["trim", "edit", "blur"].includes(c.kind) ? [c.kind] : []);
function madeMatch(c, v) {
  const m = clipMade(c);
  if (v === "orig") return !m.length && (c.kind === "clip" || c.kind === "import");
  if (v === "trimblur") return m.includes("trim") && m.includes("blur");
  return m.includes(v);
}
function madeOptions(list) {
  return [["all", t("Any clip")], ["orig", t("Not edited")], ["trim", t("Trimmed")], ["blur", t("Blurred")], ["trimblur", t("Trimmed and blurred")], ["edit", t("Edited in the editor")]]
    .map(([v, l]) => [v, v === "all" ? l : `${l} (${list.filter((c) => madeMatch(c, v)).length})`]);
}

const fileExt = (path) => (/\.([a-z0-9]{1,8})$/i.exec(String(path || "")) || ["", ""])[1].toLowerCase();
const shownExt = (path) => (S.settings?.card_ext === false ? "" : fileExt(path));
const titleHtml = (title) => `<span class="ctitle" title="${esc(title + "\n" + t("Double-click to rename"))}">${esc(title)}</span>`;
const jobWaits = (job) => !!job && job.state === "running" && (+job.pct || 0) < 1;
const blurWaitText = (stage) => (stage === "prepare" ? t("Getting the clip ready for Blur…") : t("Starting Blur…"));
const CARD_TAGS = ["import", "trim", "edit", "blur", "discord", "upscale", "rule"];
const cardTagLabel = (kind) => ({ import: t("import"), trim: t("trim"), edit: t("edit"), blur: t("blur"), discord: "Discord", upscale: t("upscaled"), rule: t("rule") }[kind] || kind);
const thumbAsked = new Set();
function thumbAsk(id, broken = false) {
  if (!id || thumbAsked.has(id) || typeof invoke !== "function") return;
  thumbAsked.add(id);
  setTimeout(() => invoke("thumb_retry", { id, broken }).catch(() => {}), 0);
}
function sessClip(c) {
  const st = S.status || {};
  return !!(S.settings?.game_tray && st.session_game && c && c.game === st.session_game && c.created >= st.session_start && (c.kind === "clip" || c.kind === "shot"));
}
const sessKey = () => `${S.settings?.game_tray ? 1 : 0}|${S.status?.session_game || ""}|${S.status?.session_start || 0}`;
function sessPaint() {
  const by = new Map(S.clips.map((c) => [c.id, c]));
  for (const el of $$("#view .card")) el.classList.toggle("sess", sessClip(by.get(el.dataset.clip)));
}
function cardHtml(c) {
  const job = S.jobs[c.id], ext = shownExt(c.path);
  if (!c.thumb && !c.draft) thumbAsk(c.id);
  const bg = c.thumb
    ? ""
    : `style="background:linear-gradient(135deg,hsl(${hue(c.game)} 45% 22%),hsl(${(hue(c.game) + 50) % 360} 50% 12%))"`;
  const shot = isShotClip(c);
  const tag = isGifClip(c) ? `<span class="tag tag-gif" title="${esc(t("GIF: no sound"))}">GIF</span>`
    : shot ? `<span class="tag tag-shot" title="${esc(t("Screenshot"))}">${esc(t("Shot"))}</span>`
    : (S.settings.card_tags || []).includes(c.kind) ? `<span class="tag tag-${esc(c.kind)}">${esc(cardTagLabel(c.kind))}</span>` : "";
  return `<article class="card${S.sel.has(c.id) ? " sel" : ""}${sessClip(c) ? " sess" : ""}" data-clip="${c.id}" data-hover>
    <div class="thumb" ${bg}>
      ${c.thumb ? `<img class="thumb-img" src="${esc(fileSrc(c.thumb))}" alt="" draggable="false" decoding="async" loading="lazy" onerror="this.remove();thumbAsk(${esc(JSON.stringify(c.id))},true)" style="${THUMB_IMG_STYLE}">` : `<div class="ph">${esc(c.game.slice(0, 1).toUpperCase())}</div>`}
      <span class="check" title="${esc(t("Select"))}">${ICON.check}</span>
      ${tag}
      ${typeof shareCardBadge === "function" ? shareCardBadge(c) : "" }
      ${c.favorite ? `<span class="star">${ICON.star}</span>` : ""}
      ${shot ? "" : `<span class="dur">${fmtDur(c.duration)}</span>`}
      ${job && job.state === "running" ? `<div class="job${jobWaits(job) ? " wait" : ""}"><i style="width:${job.pct}%"></i></div>` : ""}
    </div>
    <h3>${titleHtml(c.title)}</h3>
    <p><span>${esc(c.game)}</span>${S.folder === null && folderDiffers(c) ? `<span>${esc(c.folder)}</span>` : ""}<span>${timeAgo(c.created)}</span><span>${fmtSize(c.size)}</span>${ext ? `<span class="cext">.${esc(ext)}</span>` : ""}</p>
  </article>`;
}

function cardJobPaint(id) {
  const card = $$("#view .card").find((el) => el.dataset.clip === id);
  const thumb = card?.querySelector(".thumb");
  if (!thumb) return;
  const job = S.jobs[id];
  let bar = thumb.querySelector(":scope > .job");
  if (!(job && job.state === "running")) { bar?.remove(); return; }
  if (!bar) {
    bar = document.createElement("div");
    bar.className = "job";
    bar.appendChild(document.createElement("i"));
    thumb.appendChild(bar);
  }
  bar.classList.toggle("wait", jobWaits(job));
  const w = `${job.pct}%`, i = bar.firstElementChild;
  if (i && i.style.width !== w) i.style.width = w;
}

function gameIcon(name) {
  const g = S.games.find((x) => x.name.toLowerCase() === String(name).toLowerCase());
  if (g?.icon) return `<img src="${fileSrc(g.icon)}" alt="" draggable="false">`;
  if (name === "Desktop") return `<span class="gi" style="background:var(--raised-2)">${ICON.monitor}</span>`;
  if (name === "Imported") return `<span class="gi" style="background:var(--raised-2)">${ICON.folder}</span>`;
  return `<span class="gi" style="background:hsl(${hue(name)} 45% 34%)">${esc(String(name).slice(0, 1).toUpperCase())}</span>`;
}

function gameRowHtml(base) {
  const counts = Object.entries(base.reduce((m, c) => ((m[c.game] = (m[c.game] || 0) + 1), m), {})).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (S.tab !== "all" && !counts.some(([g]) => g === S.tab)) S.tab = "all";
  const chip = (id, label, n, icon, cls = "", fit = "") => `<button class="chip game${cls}${S.tab === id ? " active" : ""}" data-tab="${esc(id)}"${fit} data-hover title="${esc(label)}">${icon}<span>${esc(label)}</span><i>${n}</i></button>`;
  return `<div class="games chiprow${S.gamesOpen ? " open" : ""}">
    ${chip("all", t("All"), base.length, ICON.game, " all")}
    ${counts.map(([g, n]) => chip(g, g, n, gameIcon(g), "", " data-fit")).join("")}
    <button class="chip game more" data-act="games-more" data-fit-more data-sfx="tap" data-hover hidden><span>${S.gamesOpen ? t("Show fewer") : t("{n} more", { n: counts.length })}</span></button>
  </div>`;
}

function folderChipList(folders, clips, cur, showEmptyMain, mainLabel) {
  const counts = {};
  for (const c of clips) counts[c.folder || ""] = (counts[c.folder || ""] || 0) + 1;
  const list = folders.map((f) => ({ id: f, label: f, n: counts[f] || 0 }));
  const main = { id: "", label: mainLabel, n: counts[""] || 0 };
  if (folders.length && (main.n || showEmptyMain || cur === "")) list.push(main);
  return list.sort((a, b) => b.n - a.n || a.label.localeCompare(b.label));
}

function folderRowHtml() {
  if (S.folder && !S.folders.includes(S.folder)) S.folder = null;
  const cur = S.folder === null ? "*" : S.folder;
  const chip = (id, label, n, icon = "", fit = "") => fcDeco(`<button class="chip${cur === id ? " active" : ""}" data-folder="${esc(id)}"${fit} data-hover title="${esc(label)}">${icon}<span>${esc(label)}</span><i>${n}</i></button>`, id === "*" ? "" : id);
  const list = folderChipList(S.folders, S.clips, S.folder, !!S.settings.show_empty_main, t("Main folder"));
  return `<div class="folders chiprow${S.folderChipsOpen ? " open" : ""}">
    ${chip("*", t("All clips"), S.clips.length)}
    ${list.map((f) => chip(f.id, f.label, f.n, f.id ? folderIcon(f.id) : "", " data-fit")).join("")}
    <button class="chip more" data-act="folders-more" data-fit-more data-sfx="tap" data-hover hidden><span>${S.folderChipsOpen ? t("Show fewer") : t("{n} more", { n: list.length })}</span></button>
    <button class="chip ghost" data-act="folder-new" data-hover>${ICON.plus}<span>${t("New folder")}</span></button>
    ${S.folder ? `<span class="sp"></span><button class="btn sm" data-act="folder-rename">${t("Rename")}</button><button class="btn sm danger" data-act="folder-del">${ICON.trash}${t("Delete folder")}</button>` : ""}
  </div>`;
}

function renderLibrary() {
  const titles = { library: [t("Library"), ""], favorites: [t("Favorites"), t("Clips you starred")], rendered: [t("Rendered"), t("Clips finished with Blur")] };
  const [title, sub] = titles[S.page];
  let shown = visibleClips();
  const tabWas = S.tab, folderWas = S.folder;
  const gameRow = gameRowHtml(shown.base);
  if (S.folder && !S.folders.includes(S.folder)) S.folder = null;
  const trail = S.page === "library" && typeof libTrailHtml === "function" ? libTrailHtml(S.folder, S.tab, t("Main folder")) : "";
  if (S.tab !== tabWas || S.folder !== folderWas) shown = visibleClips();
  const { list } = shown;
  const binds = clipBinds().filter((k) => k.key);
  const scanning = S.dupeScanning && S.dupes === "exact";
  const empty = scanning
    ? `<div class="empty"><h2>${t("Looking for exact copies…")}</h2></div>`
    : S.dupes !== "off" && S.clips.length
    ? `<div class="empty"><h2>${t("No duplicates found")}</h2></div>`
    : S.clips.length
    ? `<div class="empty"><h2>${t("Nothing here")}</h2>${t("No clips match this view.")}</div>`
    : `<div class="empty"><h2>${t("No clips yet")}</h2>${t("Press a clip key to save the last {length}.", { length: fmtLen(maxSecs()) })}
        <div class="keys">${binds.map((k) => `<div>${t("{keys} saves the last {length}", { keys: comboHtml(k), length: fmtLen(k.seconds) })}</div>`).join("")}</div>
        <button class="btn empty-tour" data-act="tour" data-sfx="open">${t("Take the tour")}</button></div>`;
  const filtered = S.tab !== "all" || S.folder !== null || S.made !== "all" || S.show !== "all" || S.dupes !== "off";
  const showSel = S.show !== "all" || S.clips.some(isStillClip)
    ? `<select class="field" id="show" aria-label="${esc(t("Show"))}" title="${esc(t("Show"))}">${LIB_SHOW().map(([v, l]) => `<option value="${v}"${S.show === v ? " selected" : ""}>${esc(l)}</option>`).join("")}</select>` : "";
  const filtersTip = S.filtersOpen ? t("Hide filters") : t("Filters");
  $("#view").innerHTML = `
    <div class="page-head lib-head">
      ${S.page === "library" ? `<div class="lib-title"><h1>${title}</h1>${trail}</div>` : `<div><h1>${title}</h1><div class="sub">${sub}</div></div>`}
      <div class="head-actions">
        <button class="btn lib-funnel${S.filtersOpen ? " on" : ""}${filtered ? " has" : ""}" data-act="filters-toggle" data-sfx="tap" aria-expanded="${S.filtersOpen}" title="${esc(filtersTip)}" aria-label="${esc(filtersTip)}">${ICON.funnel}</button>
        <button class="btn primary lib-menu-btn" data-act="lib-menu" aria-haspopup="menu">${ICON.folder}${t("Manage")}${ICON.chevDown}</button>
      </div>
    </div>
    ${S.filtersOpen ? `<div class="toolbar games-bar">
      ${gameRow}
      <select class="field${S.made !== "all" ? " on" : ""}" id="made" title="${esc(t("Show clips by how they were made"))}" aria-label="${esc(t("Show clips by how they were made"))}">
        ${madeOptions(madePool()).map(([v, l]) => `<option value="${v}"${S.made === v ? " selected" : ""}>${esc(l)}</option>`).join("")}
      </select>
      ${showSel}
      <select class="field${S.dupes !== "off" ? " on" : ""}" id="dupes" title="${esc(t("Show duplicate clips"))}" aria-label="${esc(t("Show duplicate clips"))}">
        ${DUPE_MODES().map(([v, l]) => `<option value="${v}"${S.dupes === v ? " selected" : ""}>${esc(l)}</option>`).join("")}
      </select>
      <select class="field" id="sort">
        ${[["new", t("Newest")], ["old", t("Oldest")], ["long", t("Longest")], ["big", t("Largest")], ["name", t("Name")]].map(([v, l]) => `<option value="${v}"${S.sort === v ? " selected" : ""}>${l}</option>`).join("")}
      </select>
      <div class="seg">${["s", "m", "l"].map((z) => `<button data-size="${z}" class="${S.size === z ? "active" : ""}">${z.toUpperCase()}</button>`).join("")}</div>
    </div>
    ${S.page === "library" ? folderRowHtml() : ""}` : ""}
    ${list.length && !scanning ? `${shown.dupeGroups ? dupeBarHtml(shown.dupeGroups) : ""}<div class="grid ${S.size}">${gridCardsHtml(list)}</div>` : empty}`;
  if (typeof libFitRows === "function") libFitRows();
  if (PREVIEW_LINUX && !document.hidden && !S.status?.game) for (const c of list.slice(0, 3)) if (c && /\.(mp4|mkv|mov|ts)$/i.test(c.path || "") && !PREVIEW_ASKED.has(c.path)) playSrc(c.path);
}

const isLib = () => ["library", "favorites", "rendered"].includes(S.page);
const plural = (n) => (n === 1 ? t("1 clip") : t("{n} clips", { n }));

function renderSelBar() {
  const el = $("#selbar");
  if (typeof projSelBar === "function" && projSelBar(el)) return;
  const sel = S.clips.filter((c) => S.sel.has(c.id));
  const on = isLib() && sel.length > 0 && !S.open;
  document.body.classList.toggle("has-sel", on);
  el.hidden = !on;
  if (!on) { if (menuSelBar) closeMenu(); return; }
  const allFav = sel.every((c) => c.favorite);
  el.innerHTML = `<b>${t("{n} selected", { n: sel.length })}</b><span class="muted">${fmtSize(sel.reduce((n, c) => n + c.size, 0))}</span>
    <button class="btn sm" data-act="sel-move">${ICON.folder}${t("Move to")}</button>
    <button class="btn sm" data-act="sel-fav" data-sfx="none">${ICON.star}${allFav ? t("Unfavorite") : t("Favorite")}</button>
    <button class="btn sm" data-act="sel-copy">${ICON.copy}${t("Copy")}</button>
    ${sel.every(isShotClip) ? `<button class="btn sm" data-act="sel-edit">${ICON.edit}${sel.length > 1 ? t("Edit screenshots") : t("Edit")}</button>` : ""}
    <button class="btn sm danger" data-act="sel-del">${ICON.trash}${t("Delete")}</button>
    <button class="icon-btn" data-act="sel-clear" aria-label="${esc(t("Clear selection"))}" title="${esc(t("Clear selection (Esc)"))}">${ICON.x}</button>`;
}
function syncSel() {
  for (const el of $$("#view .card")) el.classList.toggle("sel", S.sel.has(el.dataset.clip));
  renderSelBar();
}
function clearSel() {
  if (!S.sel.size) return;
  S.sel.clear();
  S.anchor = null;
  syncSel();
}
function clickSelect(id, e) {
  const ids = visibleClips().list.map((c) => c.id);
  const from = ids.indexOf(S.anchor);
  if (e.shiftKey && from >= 0) {
    const to = ids.indexOf(id);
    for (const x of ids.slice(Math.min(from, to), Math.max(from, to) + 1)) S.sel.add(x);
  } else {
    if (S.sel.has(id)) S.sel.delete(id);
    else S.sel.add(id);
    S.anchor = id;
  }
  syncSel();
}

function editTitle(id) {
  const c = S.clips.find((k) => k.id === id);
  const card = $$("#view .card").find((el) => el.dataset.clip === id);
  const h = card && cardDraw(card, c).querySelector("h3");
  if (!c || !h || S.renaming) return;
  S.renaming = id;
  const input = document.createElement("input");
  Object.assign(input, { type: "text", className: "title-edit", value: c.title, spellcheck: false, autocomplete: "off", maxLength: 120 });
  input.setAttribute("aria-label", t("Clip name"));
  h.classList.add("editing");
  h.replaceChildren(input);
  input.focus();
  input.select();
  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    const title = input.value.trim();
    const later = S.renderLater;
    S.renaming = null;
    S.renderLater = false;
    h.classList.remove("editing");
    h.innerHTML = titleHtml(save && title ? title : c.title);
    if (!save || !title || title === c.title) return later && render();
    try {
      const meta = await invoke("rename_clip", { id, title });
      const i = S.clips.findIndex((k) => k.id === id);
      if (i >= 0 && meta) S.clips[i] = meta;
      if (meta && meta.id !== id) {
        if (S.sel.has(id)) S.sel = new Set([...S.sel].map((x) => (x === id ? meta.id : x)));
        if (S.anchor === id) S.anchor = meta.id;
      }
    } catch (e) { fail(e); }
    render();
  };
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.code === "Enter" || e.code === "NumpadEnter") { e.preventDefault(); finish(true); }
    else if (e.code === "Escape") { e.preventDefault(); finish(false); }
  });
  input.addEventListener("blur", () => { if (document.hasFocus()) finish(true); });
}
document.addEventListener("dblclick", (e) => {
  const name = e.target.closest("#view .card .ctitle");
  if (name && isLib() && !S.open) editTitle(name.closest(".card").dataset.clip);
});

let menuIds = [];
const mItem = (m, label, icon = "", arg = "", cls = "", sfx = "") => `<button data-m="${m}" data-arg="${esc(arg)}" class="${cls}"${sfx ? ` data-sfx="${sfx}"` : ""}>${icon || "<svg></svg>"}<span>${esc(label)}</span></button>`;
const mSub = (label, icon, inner) => `<div class="has-sub"><button tabindex="-1">${icon}<span>${esc(label)}</span><b class="chev">›</b></button><div class="submenu">${inner}</div></div>`;
let menuSelBar = false;
function closeMenu() { const m = $("#menu"); m.hidden = true; m.innerHTML = ""; m.className = "menu"; m.style.cssText = ""; menuSelBar = false; }

let menuOpener = null;
let menuClicked = { el: null, at: -1e9 };
let menuPressOff = null;
const MENU_OPENER_SEL = "button, a, summary, [role=button], .chip, [data-act]";
window.addEventListener("pointerdown", (e) => {
  const m = $("#menu");
  menuPressOff = e.button === 0 && m && !m.hidden && menuOpener?.isConnected && menuOpener.contains(e.target) ? menuOpener : null;
}, true);
window.addEventListener("click", (e) => {
  const m = $("#menu");
  const opener = menuPressOff || (m && !m.hidden ? menuOpener : null);
  menuPressOff = null;
  if (e.button === 0 && opener?.isConnected && opener.contains(e.target)) {
    e.stopImmediatePropagation();
    e.preventDefault();
    closeMenu();
    return;
  }
  menuClicked = { el: e.target.closest?.(MENU_OPENER_SEL) || null, at: performance.now() };
}, true);
window.addEventListener("contextmenu", () => { menuClicked = { el: null, at: -1e9 }; menuPressOff = null; menuOpener = null; }, true);
new MutationObserver((recs) => {
  const m = $("#menu");
  if (m.hidden) { menuOpener = null; return; }
  if (!recs.some((r) => r.oldValue !== null)) return;
  const c = menuClicked;
  menuOpener = c.el && c.el.isConnected && !m.contains(c.el) && performance.now() - c.at < 2000 ? c.el : null;
}).observe($("#menu"), { attributes: true, attributeFilter: ["hidden"], attributeOldValue: true });
function folderItems(ids) {
  const clips = S.clips.filter((c) => ids.includes(c.id));
  const here = (f) => (clips.length && clips.every((c) => (c.folder || "") === f) ? "on" : "");
  return mItem("move", t("Main folder"), ICON.library, "", here("")) + S.folders.map((f) => fcDeco(mItem("move", f, folderIcon(f), f, here(f)), f)).join("") + "<hr>" + mItem("move-new", t("New folder…"), ICON.plus)
    + mItem("move-out", t("Another drive or folder…"), ICON.folder);
}
function openMoveMenu(anchor) {
  const m = $("#menu");
  if (!m.hidden) return closeMenu();
  menuIds = [...S.sel];
  m.innerHTML = folderItems(menuIds);
  m.hidden = false;
  menuSelBar = true;
  const r = anchor.getBoundingClientRect();
  m.style.left = `${r.left}px`;
  m.style.bottom = `${window.innerHeight - r.top + 8}px`;
}
function openLibMenu(anchor) {
  const m = $("#menu");
  if (!m.hidden) return closeMenu();
  const it = (act, label, icon, key = "", tip = "") => `<button data-act="${act}"${tip ? ` title="${esc(tip)}"` : ""}>${icon}<span>${esc(label)}</span>${key ? `<kbd>${key}</kbd>` : ""}</button>`;
  m.innerHTML = it("open-dir", t("Open folder"), ICON.folder) + it("import", t("Import clips"), ICON.plus) + "<hr>" +
    it("rescan", t("Rescan folder"), ICON.refresh) +
    it("thumbs-missing", t("Refresh thumbnails"), ICON.image, "F5", t("Make missing thumbnails (F5). Ctrl+click or Ctrl+F5 makes all of them again.")) +
    it("thumbs-all", t("Remake all thumbnails"), ICON.image, "Ctrl F5");
  m.className = "menu lib-menu";
  m.hidden = false;
  menuSelBar = false;
  const r = anchor.getBoundingClientRect();
  m.style.top = `${r.bottom + 6}px`;
  m.style.right = `${Math.max(8, window.innerWidth - r.right)}px`;
}
function placeMenu(x, y) {
  const m = $("#menu");
  m.className = "menu ctx";
  m.hidden = false;
  menuSelBar = false;
  const r = m.getBoundingClientRect();
  m.style.left = `${clamp(x, 8, window.innerWidth - r.width - 8)}px`;
  m.style.top = `${clamp(y, 8, window.innerHeight - r.height - 8)}px`;
  m.classList.toggle("flip", x + r.width + 240 > window.innerWidth);
  m.classList.toggle("up", y > window.innerHeight * 0.55);
}
function openClipMenu(id, x, y) {
  const c = S.clips.find((k) => k.id === id);
  if (!c) return closeMenu();
  const many = S.sel.has(id) && S.sel.size > 1;
  menuIds = many ? [...S.sel] : [id];
  if (!many && c.cloud_only && typeof shareCloudMenu === "function") { $("#menu").innerHTML = shareCloudMenu(c); return placeMenu(x, y); }
  const clips = S.clips.filter((k) => menuIds.includes(k.id));
  const vids = clips.filter((k) => !isStillClip(k)), anyGif = vids.length < clips.length;
  const allFav = clips.every((k) => k.favorite);
  const counts = S.clips.reduce((map, k) => ((map[k.game] = (map[k.game] || 0) + 1), map), {});
  const games = Object.keys(counts).sort((a, b) => counts[b] - counts[a]).slice(0, 14);
  const gameItems = games.map((g) => mItem("game", g, "", g, clips.every((k) => k.game === g) ? "on" : "")).join("") + "<hr>" + mItem("game-new", t("New game…"), ICON.plus);
  const sizesMb = typeof compressMenuSizes === "function" ? compressMenuSizes() : COMPRESS_MB;
  const lastMb = sizesMb.includes(+S.settings.compress_mb) ? +S.settings.compress_mb : sizesMb[0];
  const compressItems = [lastMb, ...sizesMb.filter((n) => n !== lastMb)].map((n) => mItem("compress", t("{n} MB", { n }), "", String(n), n === lastMb ? "on" : "", "launch")).join("")
    + (typeof compressOpenPage === "function" ? "<hr>" + mItem("compress-more", t("More options…"), ICON.gear) : "")
    + `<div class="menu-hint">${esc(t("10 MB: free · 50 MB: Nitro Basic · 500 MB: Nitro"))}</div>`;
  $("#menu").innerHTML = (many ? `<div class="menu-head">${t("{n} selected", { n: menuIds.length })}</div>` : mItem("open", t("Open"), PICON.play))
    + mItem("copy", many ? t("Copy files") : t("Copy file"), ICON.copy)
    + mItem("fav", allFav ? t("Remove favorite") : t("Favorite"), ICON.star, "", "", "none")
    + (many ? (typeof nmBulkOpen === "function" ? mItem("rename-many", t("Rename {n} clips…", { n: menuIds.length }), ICON.edit) : "") : mItem("rename", t("Rename…"), ICON.edit))
    + "<hr>" + mSub(t("Game"), ICON.game, gameItems) + mSub(t("Folder"), ICON.folder, folderItems(menuIds)) + "<hr>"
    + (many ? (anyGif ? "" : (typeof joinMenuItem === "function" ? joinMenuItem(clips) : "") + mSub(t("Compress for Discord"), ICON.compress, compressItems)) + (vids.length ? clipMenuExtras(vids) : "") + "<hr>"
      : anyGif ? (isShotClip(c) && typeof seOpen === "function" ? mItem("shot-edit", t("Edit"), ICON.edit) : "") + mItem("reveal", t("Open file location"), ICON.folder) + "<hr>"
      : mItem("edit", t("Open in editor"), ICON.cut) + (S.blur ? mItem("blur", t("Render with Blur"), ICON.blur, "", "", "launch") : "") + mSub(t("Compress for Discord"), ICON.compress, compressItems) + clipMenuExtras(clips) + mItem("reveal", t("Open file location"), ICON.folder) + "<hr>")
    + (many ? mItem("deselect", t("Clear selection"), ICON.x) : mItem("select", S.sel.has(id) ? t("Deselect") : t("Select"), ICON.check))
    + mItem("delete", t("Delete"), ICON.trash, "", "danger");
  placeMenu(x, y);
}
const clipMenuExtras = (clips) => ["gifMenuItem", "upscaleMenuItem", "rulesMenuItem", "shareMenuItem", "plugMenuItem"].map((fn) => (typeof window[fn] === "function" ? window[fn](clips) || "" : "")).join("");
function openGameMenu(name, x, y) {
  menuIds = [];
  $("#menu").innerHTML = mItem("game-filter", t("Show {game} clips", { game: name }), ICON.game, name) + mItem("game-icon", t("Change icon…"), ICON.image, name) + mItem("game-icon-find", t("Find icon again"), ICON.refresh, name);
  placeMenu(x, y);
}

function openFolderMenu(name, x, y) {
  menuIds = [];
  const at = { left: x, right: x, top: y, bottom: y };
  fcMenu = { name, rect: { getBoundingClientRect: () => at } };
  const cur = folderColor(name);
  const swatches = FOLDER_COLORS.map(([hex, label]) => `<button type="button" class="fc-sw${cur === hex ? " on" : ""}" data-m="folder-color" data-arg="${hex}" style="background:${hex}" title="${esc(t(label))}" aria-label="${esc(t(label))}"></button>`).join("");
  const custom = cur && !FOLDER_COLORS.some(([hex]) => hex === cur);
  const colorItems = `<div class="fc-row">${swatches}</div>`
    + mItem("folder-color-custom", t("Custom…"), FC_DOT, "", custom ? "on fc-item" : "fc-item").replace('class="', custom ? `style="--fc:${cur}" class="` : 'class="')
    + mItem("folder-color", t("No color"), ICON.x, "", cur ? "" : "on");
  const colorSub = `<div class="has-sub"><button tabindex="-1" class="fc-item"${cur ? ` style="--fc:${cur}"` : ""}>${FC_DOT}<span>${esc(t("Color"))}</span><b class="chev">›</b></button><div class="submenu">${colorItems}</div></div>`;
  $("#menu").innerHTML = mItem("folder-open", t("Open"), ICON.folder, name) + mItem("folder-rename", t("Rename…"), ICON.edit, name) + colorSub + folderIconSub(name)
    + "<hr>" + mItem("folder-del", t("Delete folder"), ICON.trash, name, "danger");
  placeMenu(x, y);
}

const FOLDER_COLORS = [["#e5484d", "Red"], ["#f76b15", "Orange"], ["#ffc53d", "Yellow"], ["#30a46c", "Green"], ["#12a594", "Teal"], ["#3e63dd", "Blue"], ["#8e4ec6", "Purple"], ["#d6409f", "Pink"]];
const FC_DOT = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="7.5" class="fc-dot"/></svg>';
let fcMenu = null;
function folderColor(name) {
  const map = (S.settings && S.settings.folder_colors) || {};
  const key = Object.keys(map).find((k) => k.toLowerCase() === String(name).toLowerCase());
  return (key && typeof glintNormHex === "function" && glintNormHex(map[key])) || "";
}
function fcInk(hex) {
  return glintInkFor(hex);
}
function fcDeco(html, name) {
  const hex = name ? folderColor(name) : "";
  if (!hex) return html;
  return html.replace(/^<(\w+)([^>]*?) class="/, (_, tag, attrs) => `<${tag}${attrs} style="--fc:${hex};--fc-ink:${fcInk(hex)}" class="fcol `);
}
function fcPaint(name, hex) {
  for (const el of $$("[data-folder], .menu button[data-m='move']")) {
    const f = el.dataset.folder ?? el.dataset.arg;
    if (!f || f.toLowerCase() !== String(name).toLowerCase()) continue;
    el.classList.toggle("fcol", !!hex);
    if (hex) { el.style.setProperty("--fc", hex); el.style.setProperty("--fc-ink", fcInk(hex)); }
    else { el.style.removeProperty("--fc"); el.style.removeProperty("--fc-ink"); }
  }
}
function setFolderColor(name, hex) {
  const map = fcCarry({ ...(S.settings.folder_colors || {}) }, name, null);
  const n = hex && glintNormHex(hex);
  if (n) map[name] = n;
  S.settings.folder_colors = map;
  saveSettings(true);
}
function fcCarry(map, from, to) {
  const key = Object.keys(map).find((k) => k.toLowerCase() === String(from).toLowerCase());
  if (key === undefined) return map;
  const hex = map[key];
  delete map[key];
  if (to) map[to] = hex;
  return map;
}
function folderColorCustom(name, anchor) {
  const cur = folderColor(name);
  if (typeof cpOpen !== "function") return;
  cpOpen("", anchor, {
    name,
    hex: cur || FOLDER_COLORS[5][0],
    reset: cur || FOLDER_COLORS[5][0],
    resetTitle: cur ? t("Back to the color it had") : t("Back to the first color"),
    onPreview: (hex) => fcPaint(name, hex),
    onKeep: (hex) => { if (hex !== cur) setFolderColor(name, hex); else fcPaint(name, cur); },
    onCancel: () => fcPaint(name, cur),
  });
}

const FOLDER_ICONS = [
  ["folder", "Folder", ICON.folder],
  ["game", "Controller", ICON.game],
  ["star", "Star", ICON.star],
  ["heart", "Heart", '<svg viewBox="0 0 24 24"><path d="M12 20 4.600 12.700a4.600 4.600 0 0 1 6.500-6.500l.9.9.9-.9a4.600 4.600 0 0 1 6.500 6.500z"/></svg>'],
  ["fire", "Fire", '<svg viewBox="0 0 24 24"><path d="M12 21c-3.600 0-6-2.500-6-5.800 0-3.400 2.600-5.200 3.600-8.200.4 1.600 1.300 2.700 2.400 3.200.3-2.500 1.400-4.700 3.300-6.700.2 3.300 2.700 5.900 2.700 9.700 0 4.100-2.400 7.800-6 7.800z"/></svg>'],
  ["trophy", "Trophy", '<svg viewBox="0 0 24 24"><path d="M8 4h8v5a4 4 0 0 1-8 0zM8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8 20h8M9.500 17h5v3h-5z"/></svg>'],
  ["crown", "Crown", '<svg viewBox="0 0 24 24"><path d="M4 18h16M4.500 18 3.500 7.500l4.500 4 4-6 4 6 4.500-4-1 10.500"/></svg>'],
  ["skull", "Skull", '<svg viewBox="0 0 24 24"><path d="M12 3.500a7.500 7.500 0 0 0-5 13.100V20h10v-3.400A7.500 7.500 0 0 0 12 3.500zM10.500 20v-2M13.500 20v-2"/><circle cx="9" cy="11.500" r="1.600"/><circle cx="15" cy="11.500" r="1.600"/></svg>'],
  ["ghost", "Ghost", '<svg viewBox="0 0 24 24"><path d="M5 20v-9a7 7 0 0 1 14 0v9l-2.300-1.800L14.300 20 12 18.200 9.700 20l-2.400-1.800z"/><circle cx="9.500" cy="10.500" r="1" fill="currentColor"/><circle cx="14.500" cy="10.500" r="1" fill="currentColor"/></svg>'],
  ["target", "Crosshair", '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="7.500"/><path d="M12 2.500v5M12 16.500v5M2.500 12h5M16.500 12h5"/></svg>'],
  ["sword", "Sword", '<svg viewBox="0 0 24 24"><path d="M20 4h-5l-8.500 8.500 5 5L20 9zM5 14l5 5M7.500 16.500 4 20"/></svg>'],
  ["bolt", "Lightning", '<svg viewBox="0 0 24 24"><path d="M13 2.500 5 13.500h6l-1 8 8-11h-6z"/></svg>'],
  ["gem", "Gem", '<svg viewBox="0 0 24 24"><path d="M6.500 4h11L21 9l-9 11L3 9zM3 9h18M9.500 4 8 9l4 11 4-11-1.500-5"/></svg>'],
  ["flag", "Flag", '<svg viewBox="0 0 24 24"><path d="M5 21V4M5 4h12l-2.500 4L17 12H5"/></svg>'],
  ["music", "Music", '<svg viewBox="0 0 24 24"><path d="M9 18V5.500l11-2v13"/><circle cx="6.500" cy="18" r="2.500"/><circle cx="17.500" cy="16.500" r="2.500"/></svg>'],
  ["camera", "Camera", '<svg viewBox="0 0 24 24"><path d="M4 8h3l1.500-2.500h7L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13" r="3.500"/></svg>'],
  ["film", "Film", ICON.library],
  ["monitor", "Screen", ICON.monitor],
  ["friends", "Friends", '<svg viewBox="0 0 24 24"><circle cx="9" cy="8.500" r="3"/><path d="M3.500 19a5.500 5.500 0 0 1 11 0M15.500 5.700a3 3 0 0 1 0 5.600M17.500 14c1.800.7 3 2.600 3 5"/></svg>'],
  ["smile", "Smile", '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.500"/><path d="M8.500 14a4.500 4.500 0 0 0 7 0M9 9.500h.01M15 9.500h.01"/></svg>'],
];
function folderGame(name) {
  const g = (S.games || []).find((x) => x.name.toLowerCase() === String(name).toLowerCase());
  return g && g.icon ? g : null;
}
function folderIconId(name) {
  const map = (S.settings && S.settings.folder_icons) || {};
  const key = Object.keys(map).find((k) => k.toLowerCase() === String(name).toLowerCase());
  const id = key ? String(map[key]) : "";
  return id === "game-own" || FOLDER_ICONS.some(([i]) => i === id) ? id : "";
}
function folderIcon(name) {
  const id = folderIconId(name);
  if (id === "game-own") {
    const g = folderGame(name);
    if (g) return `<img class="fi-img" src="${fileSrc(g.icon)}" alt="" draggable="false">`;
    return ICON.folder;
  }
  return (FOLDER_ICONS.find(([i]) => i === id) || FOLDER_ICONS[0])[2];
}
function folderIconSub(name) {
  const cur = folderIconId(name) || "folder";
  const cells = FOLDER_ICONS.map(([id, label, svg]) => `<button type="button" class="fi-sw${cur === id ? " on" : ""}" data-m="folder-icon" data-arg="${id === "folder" ? "" : id}" title="${esc(t(label))}" aria-label="${esc(t(label))}">${svg}</button>`).join("");
  const g = folderGame(name);
  const gameItem = g ? mItem("folder-icon", t("{game} icon", { game: g.name }), `<img class="fi-img" src="${fileSrc(g.icon)}" alt="" draggable="false">`, "game-own", cur === "game-own" ? "on" : "") : "";
  const inner = `<div class="fi-row">${cells}</div>` + gameItem + mItem("folder-icon", t("Default icon"), ICON.refresh, "", cur === "folder" ? "on" : "");
  return `<div class="has-sub"><button tabindex="-1">${folderIcon(name)}<span>${esc(t("Icon"))}</span><b class="chev">›</b></button><div class="submenu fi-sub">${inner}</div></div>`;
}
function setFolderIcon(name, id) {
  const map = fcCarry({ ...(S.settings.folder_icons || {}) }, name, null);
  if (id && id !== "folder") map[name] = id;
  S.settings.folder_icons = map;
  saveSettings(true);
}

async function renameFolder(name) {
  const to = await askText(t('Rename the folder "{name}"', { name }), name, t("Rename"));
  if (!to || to === name) return;
  const made = (await invoke("rename_folder", { from: name, to })) || to;
  if (S.folder === name) S.folder = made;
  if (S.settings.folder_colors) fcCarry(S.settings.folder_colors, name, made);
  if (S.settings.folder_icons) fcCarry(S.settings.folder_icons, name, made);
  await refreshClips();
}
async function deleteFolder(name) {
  const n = S.clips.filter((c) => c.folder === name).length;
  if (!(await ask(n ? t('Delete the folder "{name}"? Its {clips} move back to the main folder.', { name, clips: plural(n) }) : t('Delete the empty folder "{name}"?', { name }), t("Delete folder")))) return;
  try {
    await invoke("delete_folder", { name });
    if (S.settings.folder_colors) fcCarry(S.settings.folder_colors, name, null);
    if (S.settings.folder_icons) fcCarry(S.settings.folder_icons, name, null);
    flash(t("Folder deleted"));
  } finally { if (S.folder === name) S.folder = null; await refreshClips(); }
}

async function menuAction(m, arg) {
  const ids = menuIds;
  const id = ids[0];
  const c = S.clips.find((k) => k.id === id);
  const setGame = async (game) => { try { await invoke("set_game", { ids, game }); } finally { await refreshClips(); } };
  switch (m) {
    case "open": return openClip(id);
    case "copy": {
      if (ids.length === 1) { await invoke("copy_clip", { id }); return flash(copiedText()); }
      const n = await invoke("copy_clips", { ids });
      return flash(t("{clips} copied. Paste them anywhere.", { clips: plural(n ?? ids.length) }));
    }
    case "fav": {
      const clips = S.clips.filter((k) => ids.includes(k.id));
      const favorite = !clips.every((k) => k.favorite);
      await invoke("set_favorites", { ids, favorite });
      for (const k of clips) k.favorite = favorite;
      sfx(favorite ? "star" : "off");
      return render();
    }
    case "rename": return editTitle(id);
    case "rename-many": return nmBulkOpen(ids);
    case "compress": return compressIds(ids, +arg || 10);
    case "compress-more": return compressOpenPage(ids);
    case "join": return joinClips(ids);
    case "game": return setGame(arg);
    case "game-new": { const game = await askText(t("Game name"), c?.game || "", t("Set game")); if (game) await setGame(game); return; }
    case "move": return moveIds(ids, arg);
    case "move-new": { const name = await newFolder(); if (name) await moveIds(ids, name); return; }
    case "move-out": return moveOut(ids);
    case "edit": {
      openClip(id);
      const v = $("#modal video");
      const go = () => { if (S.open === id && S.player) S.player.setEdit(true); };
      if (v && v.readyState >= 1) go(); else v?.addEventListener("loadedmetadata", go, { once: true });
      return;
    }
    case "blur":
      S.jobs[id] = { pct: 0, state: "running", message: "" };
      render();
      try { await invoke("blur_clip", { id }); } catch (e) { S.jobs[id] = { pct: 0, state: "error", message: String(e) }; render(); throw e; }
      return;
    case "reveal": return invoke("reveal_clip", { id });
    case "shot-edit": return seOpen(c);
    case "shot-mon": return shotTake(+arg);
    case "shot-hide": return shotHide();
    case "rec-mark": return recMarker();
    case "rec-pause": return recPause();
    case "rec-split": return recSplit();
    case "rec-folder": return invoke("open_recordings_folder").catch(fail);
    case "rec-hide": return recHide();
    case "select": if (S.sel.has(id)) S.sel.delete(id); else S.sel.add(id); S.anchor = id; return syncSel();
    case "deselect": return clearSel();
    case "delete": {
      const used = typeof projUsedNote === "function" ? projUsedNote(ids) : "";
      if (!(await ask((ids.length === 1 ? t('Move "{title}" to the Recycle Bin?', { title: c.title }) : t("Move {clips} to the Recycle Bin?", { clips: plural(ids.length) })) + (used ? " " + used : ""), t("Move to Recycle Bin")))) return;
      try { await invoke("delete_clips", { ids }); sfx("close"); flash(t("{clips} moved to the Recycle Bin", { clips: plural(ids.length) })); } finally { await refreshClips(); }
      return;
    }
    case "game-filter": S.tab = arg; S.sel.clear(); return render();
    case "game-icon": {
      const g = await invoke("pick_game_icon", { game: arg });
      if (!g) return;
      S.games = (await invoke("list_games")) || [];
      return render();
    }
    case "game-icon-find": {
      const g = await invoke("find_game_icon", { game: arg });
      if (!g) return flash(t("No icon for {game} was found on this PC", { game: arg }));
      S.games = (await invoke("list_games")) || [];
      return render();
    }
    case "folder-open": S.page = "library"; S.folder = arg; S.tab = "all"; S.sel.clear(); return render();
    case "folder-rename": return renameFolder(arg);
    case "folder-del": return deleteFolder(arg);
    case "folder-color": return fcMenu && setFolderColor(fcMenu.name, arg);
    case "folder-icon": return fcMenu && setFolderIcon(fcMenu.name, arg);
    case "folder-color-custom": return fcMenu && folderColorCustom(fcMenu.name, fcMenu.rect);
    case "tp-rename": case "tp-dup": case "tp-share": case "tp-del": return prMenuAction(m, arg);
  }
}

async function moveIds(ids, folder) {
  if (!ids.length) return;
  try {
    const n = await invoke("move_clips", { ids, folder });
    for (const id of ids) S.sel.delete(id);
    await refreshClips();
    flash(n ? (folder ? t("Moved {clips} to the folder {folder}", { clips: plural(n), folder }) : t("Moved {clips} to the main folder", { clips: plural(n) })) : ids.length === 1 ? t("That clip is already there") : t("Those clips are already there"));
  } catch (e) { await refreshClips(); fail(e); }
}
const moveSel = (folder) => moveIds([...S.sel], folder);

async function moveOut(ids) {
  if (!ids.length) return;
  const dir = await invoke("pick_move_folder", { id: ids[0] });
  if (!dir) return;
  try {
    const n = await invoke("move_clips_to", { ids, dir });
    for (const id of ids) S.sel.delete(id);
    await refreshClips();
    flash(n ? t("Moved {clips} to {dir}. They stay in your Library", { clips: plural(n), dir }) : ids.length === 1 ? t("That clip is already there") : t("Those clips are already there"));
  } catch (e) { await refreshClips(); fail(e); }
}

async function compressIds(ids, mb) {
  const errors = [];
  for (const id of ids) {
    try {
      const job = await invoke("compress_clip", { id, mb });
      if (job && job.id && typeof jobsSet === "function" && !jobsList.some((j) => j.id === job.id)) jobsSet([...jobsList, job]);
    } catch (e) { errors.push(t(String(e?.message ?? e))); }
  }
  if (errors.length && ids.length === 1) return flash(errors[0], true);
  if (errors.length) return flash(errors.length === ids.length ? errors[0] : t("{n} of the clips were not compressed: {reason}", { n: errors.length, reason: errors[0] }), true);
  flash(ids.length === 1 ? t("Compressing for Discord…") : t("Compressing {clips} for Discord…", { clips: plural(ids.length) }));
}

let textMenu = null;
function textMenuClose() {
  if (!textMenu) return;
  textMenu.el.remove();
  textMenu = null;
}
const isTextBox = (el) => !!el && (el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && /^(text|search|number|url|email|tel|password|)$/.test(el.getAttribute("type") || "")));
function textMenuOpen(input, x, y) {
  textMenuClose();
  if (input !== document.activeElement) input.focus();
  let a = null, b = null;
  try { a = input.selectionStart; b = input.selectionEnd; } catch { }
  const whole = a === null || b === null;
  const hasSel = whole ? String(input.value).length > 0 : b > a;
  const locked = input.readOnly || input.disabled;
  const secret = input.type === "password";
  const item = (act, label, icon, off) => `<button type="button" data-tm="${act}"${off ? ' disabled aria-disabled="true"' : ""}>${icon}<span>${esc(label)}</span></button>`;
  const el = document.createElement("div");
  el.className = "menu ctx text-menu";
  el.setAttribute("role", "menu");
  el.innerHTML = item("cut", t("Cut"), ICON.cut, !hasSel || locked || secret) + item("copy", t("Copy"), ICON.copy, !hasSel || secret) + item("paste", t("Paste"), ICON.paste, locked);
  (document.fullscreenElement || document.body).append(el);
  const r = el.getBoundingClientRect();
  el.style.left = `${clamp(x, 8, window.innerWidth - r.width - 8)}px`;
  el.style.top = `${clamp(y, 8, window.innerHeight - r.height - 8)}px`;
  textMenu = { el, input, whole };
  el.addEventListener("mousedown", (e) => e.preventDefault());
  el.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-tm]");
    if (!btn || btn.disabled) return;
    const act = btn.dataset.tm, m = textMenu;
    textMenuClose();
    textMenuDo(m.input, act, m.whole).catch((err) => console.warn("Glint: the text menu's", act, "failed", err));
  });
}
function textInsert(input, text, whole) {
  if (whole) input.value = text;
  else input.setRangeText(text, input.selectionStart, input.selectionEnd, "end");
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
async function textMenuDo(input, act, whole) {
  if (!input.isConnected) return;
  input.focus();
  const picked = whole ? String(input.value) : input.value.slice(input.selectionStart, input.selectionEnd);
  if (act === "copy" || act === "cut") {
    if (!picked) return;
    try { await navigator.clipboard.writeText(picked); }
    catch { document.execCommand("copy"); }
    if (act === "cut") textInsert(input, "", whole);
    return;
  }
  // Paste: the clipboard is read by the backend (the web view would ask for permission first).
  const text = String((await invoke("clipboard_text")) || "");
  if (!text) return;
  const oneLine = input.tagName === "INPUT" ? text.replace(/\r?\n/g, " ") : text;
  const room = input.maxLength > 0 ? Math.max(0, input.maxLength - (whole ? 0 : input.value.length - picked.length)) : Infinity;
  textInsert(input, oneLine.slice(0, room), whole);
}
window.addEventListener("contextmenu", (e) => {
  textMenuClose();
  const box = e.target.closest?.("input, textarea");
  if (!isTextBox(box)) return;
  e.preventDefault();
  e.stopPropagation();
  closeMenu();
  textMenuOpen(box, e.clientX, e.clientY);
}, true);
window.addEventListener("mousedown", (e) => { if (textMenu && !textMenu.el.contains(e.target)) textMenuClose(); }, true);
window.addEventListener("keydown", (e) => { if (textMenu) { textMenuClose(); if (e.code === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); } } }, true);
window.addEventListener("blur", textMenuClose);
window.addEventListener("resize", textMenuClose);
window.addEventListener("scroll", textMenuClose, true);

document.addEventListener("contextmenu", (e) => {
  if (e.target.closest("input, textarea")) return;
  e.preventDefault();
  const card = e.target.closest("#view .card");
  const folder = e.target.closest("[data-folder]")?.dataset.folder;
  const game = e.target.closest(".chip.game[data-tab]")?.dataset.tab;
  if (card && isLib() && !S.open) openClipMenu(card.dataset.clip, e.clientX, e.clientY);
  else if (game && game !== "all" && !S.open) openGameMenu(game, e.clientX, e.clientY);
  else if (folder && folder !== "*" && !S.open) openFolderMenu(folder, e.clientX, e.clientY);
  else if (!S.open && prMenu(e)) return;
  else if (e.target.closest("#btn-shot") && typeof shotMenu === "function" && shotMenu(e.clientX, e.clientY)) return;
  else if (e.target.closest("#btn-rec") && typeof recMenu === "function" && recMenu(e.clientX, e.clientY)) return;
  else closeMenu();
});
async function newFolder() {
  const want = await askFolder();
  if (!want) return null;
  const made = await invoke("create_folder", { name: want.name });
  S.folders = (await invoke("list_folders")) || [];
  if (want.color) setFolderColor(made || want.name, want.color);
  return made || want.name;
}
async function bulkDelete() {
  const ids = [...S.sel];
  const used = typeof projUsedNote === "function" ? projUsedNote(ids) : "";
  if (!ids.length || !(await ask(t("Move {clips} to the Recycle Bin?", { clips: plural(ids.length) }) + (used ? " " + used : ""), t("Move to Recycle Bin")))) return;
  try {
    const n = await invoke("delete_clips", { ids });
    sfx("close");
    S.sel.clear();
    await refreshClips();
    flash(t("{clips} moved to the Recycle Bin", { clips: plural(n ?? ids.length) }));
  } catch (e) { await refreshClips(); fail(e); }
}

let drag = null;
let suppressClick = false;
const view = $("#view");
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

view.addEventListener("mousedown", (e) => {
  endDrag(false);
  if (e.button !== 0 || !isLib() || S.open || !$(".grid", view)) return;
  if (e.target.closest("button, select, input, .check")) return;
  const vr = view.getBoundingClientRect();
  if (e.clientX - vr.left >= view.clientWidth) return;
  const card = e.target.closest(".card")?.dataset.clip || null;
  const d = (drag = { x: e.clientX, y: e.clientY, cx: e.clientX, cy: e.clientY, card, add: e.ctrlKey || e.shiftKey, mode: null, bitmap: null });
  if (card && typeof dragThumb === "function") dragThumb(S.clips.find((c) => c.id === card)).then((b) => { d.bitmap = b; });
});

const outsideWindow = (x, y) => x <= 0 || y <= 0 || x >= window.innerWidth - 1 || y >= window.innerHeight - 1;

async function dragOut(d) {
  if (typeof dragOutFiles !== "function") return;
  const ids = [...S.sel];
  if (d.card) ids.sort((a, b) => (b === d.card) - (a === d.card));
  const clips = ids.map((id) => S.clips.find((c) => c.id === id)).filter((c) => c && c.path && !c.draft);
  endDrag(false);
  if (!clips.length) return;
  suppressClick = true;
  try { await dragOutFiles(clips, d.bitmap); }
  catch (e) { console.error("Glint: the drag could not start", e); flash(t("Could not drag the clip out of Glint."), true); }
  finally { setTimeout(() => (suppressClick = false), 0); }
}

function endDrag(drop) {
  const d = drag;
  if (!d) return null;
  drag = null;
  clearInterval(d.timer);
  document.body.classList.remove("selecting", "moving-clips");
  d.ghost?.remove();
  d.target?.classList.remove("drop");
  if (d.box) {
    const box = d.box;
    box.classList.add("out");
    setTimeout(() => box.remove(), 170);
  }
  if (d.mode === "box") S.anchor = null;
  return drop ? d : null;
}
window.addEventListener("blur", () => endDrag(false));
document.addEventListener("visibilitychange", () => { if (document.hidden) endDrag(false); });
const winFocus = (e) => document.documentElement.classList.toggle("win-blur", e ? e.type === "blur" : !document.hasFocus());
winFocus();
window.addEventListener("blur", winFocus);
window.addEventListener("focus", winFocus);

const REST_AFTER_MS = 20000;
let resting = false, lastUse = -REST_AFTER_MS;
const mediaPlays = () => $$("video, audio").some((m) => !m.paused && !m.ended);
function restCheck() {
  if (resting || document.hasFocus() || mediaPlays() || performance.now() - lastUse < REST_AFTER_MS) return;
  resting = true;
  invoke("win_action", { action: "rest" }).catch(() => {});
}
function restEnd() {
  if (!resting) return;
  resting = false;
  invoke("win_action", { action: "awake" }).catch(() => {});
}
let restTimer = setInterval(restCheck, REST_AFTER_MS);
function restLater() {
  restEnd();
  clearInterval(restTimer);
  restTimer = setInterval(restCheck, REST_AFTER_MS);
}
window.addEventListener("blur", restLater);
for (const use of ["pointermove", "pointerdown", "wheel"]) window.addEventListener(use, () => { lastUse = performance.now(); if (resting) restLater(); }, { passive: true });
window.addEventListener("focus", () => { clearInterval(restTimer); restEnd(); });
document.addEventListener("play", restEnd, true);
window.addEventListener("pointercancel", () => endDrag(false));
window.addEventListener("lostpointercapture", () => { const d = drag; if (d) setTimeout(() => { if (drag === d) endDrag(false); }, 0); });
document.documentElement.addEventListener("mouseleave", (e) => { if (e.buttons === 0) endDrag(false); else if (drag?.mode === "move" && e.buttons & 1) dragOut(drag); });

function boxUpdate() {
  const vr = view.getBoundingClientRect();
  const x = clamp(drag.cx - vr.left, 0, view.clientWidth);
  const y = clamp(drag.cy - vr.top + view.scrollTop, 0, drag.maxY);
  const l = Math.min(x, drag.ox), r = Math.max(x, drag.ox), tp = Math.min(y, drag.oy), b = Math.max(y, drag.oy);
  if (!drag.box.isConnected) view.append(drag.box);
  Object.assign(drag.box.style, { left: `${l}px`, top: `${tp}px`, width: `${r - l}px`, height: `${b - tp}px` });
  const next = new Set(drag.base);
  for (const c of drag.cards) if (c.l < r && c.r > l && c.t < b && c.b > tp) next.add(c.id);
  S.sel = next;
  syncSel();
}

window.addEventListener("mousemove", (e) => {
  if (!drag) return;
  if (e.buttons === 0) return endDrag(false);
  drag.cx = e.clientX;
  drag.cy = e.clientY;
  if (!drag.mode) {
    if (Math.hypot(drag.cx - drag.x, drag.cy - drag.y) < 6) return;
    for (const el of $$(".marquee, .drag-ghost")) el.remove();
    if (drag.card) {
      if (!S.sel.has(drag.card)) {
        if (!drag.add) S.sel.clear();
        S.sel.add(drag.card);
        S.anchor = drag.card;
        syncSel();
      }
      drag.mode = "move";
      drag.ghost = document.createElement("div");
      drag.ghost.className = "drag-ghost";
      drag.ghost.innerHTML = `${esc(t("Move {clips}", { clips: plural(S.sel.size) }))}<small>${esc(t("Drag out of Glint to drop into another app"))}</small>`;
      document.body.append(drag.ghost);
      document.body.classList.add("moving-clips");
    } else {
      const vr = view.getBoundingClientRect();
      const top = view.scrollTop - vr.top;
      drag.mode = "box";
      drag.base = drag.add ? new Set(S.sel) : new Set();
      drag.ox = drag.x - vr.left;
      drag.oy = drag.y + top;
      drag.maxY = view.scrollHeight;
      drag.cards = $$(".card", view).map((el) => { const r = el.getBoundingClientRect(); return { id: el.dataset.clip, l: r.left - vr.left, r: r.right - vr.left, t: r.top + top, b: r.bottom + top }; });
      drag.box = document.createElement("div");
      drag.box.className = "marquee";
      view.append(drag.box);
      document.body.classList.add("selecting");
      drag.timer = setInterval(() => {
        const r = view.getBoundingClientRect();
        const dy = drag.cy < r.top + 48 ? -Math.ceil((r.top + 48 - drag.cy) / 3) : drag.cy > r.bottom - 48 ? Math.ceil((drag.cy - r.bottom + 48) / 3) : 0;
        if (dy) { view.scrollTop += clamp(dy, -40, 40); boxUpdate(); }
      }, 16);
    }
  }
  if (drag.mode === "box") return boxUpdate();
  if (outsideWindow(drag.cx, drag.cy)) return dragOut(drag);
  drag.ghost.style.transform = `translate(${drag.cx + 14}px, ${drag.cy + 16}px)`;
  const over = document.elementFromPoint(drag.cx, drag.cy)?.closest('[data-folder], [data-act="folder-new"]');
  const target = over && over.dataset.folder !== "*" ? over : null;
  if (target !== drag.target) {
    drag.target?.classList.remove("drop");
    target?.classList.add("drop");
    drag.target = target;
  }
});

window.addEventListener("mouseup", async () => {
  const d = endDrag(true);
  if (!d) return;
  if (!d.mode) {
    if (!d.card && !d.add) clearSel();
    return;
  }
  suppressClick = true;
  setTimeout(() => (suppressClick = false), 0);
  if (d.mode === "box" || !d.target) return;
  try {
    if ("folder" in d.target.dataset) return await moveSel(d.target.dataset.folder);
    const name = await newFolder();
    if (name) await moveSel(name);
  } catch (e) { fail(e); }
});

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return; } catch {}
  const box = document.createElement("textarea");
  box.value = text;
  box.style.cssText = "position:fixed;opacity:0";
  document.body.append(box);
  box.select();
  document.execCommand("copy");
  box.remove();
}

function render() {
  if (pressHolds($("#view"))) { renderOwed = true; return renderChrome(); }
  renderChrome();
  if (!S.settings) return;
  if (S.renaming) { S.renderLater = true; return; }
  const keep = $("#view").scrollTop;
  const pages = { library: renderLibrary, favorites: renderLibrary, rendered: renderLibrary, keybinds: renderKeybinds, recording: renderRecording, blur: renderBlur, settings: renderSettings,
    editor: renderEditorPage, compress: renderCompressPage, rules: renderRulesPage };
  if (pages[S.page]) pages[S.page]();
  else if (!(typeof plugRenderPage === "function" && plugRenderPage(S.page))) { S.page = "library"; renderLibrary(); }
  if (typeof gridCardSize === "function") gridCardSize();
  $("#view").scrollTop = keep;
  gridDrawNear();
  renderSelBar();
  if (typeof sjFlashApply === "function") sjFlashApply();
}

const WIDE_PAGES = ["p:recording:record", "p:stream:stream"];
function goPage(page, setCat = "") {
  endCapture();
  if (page === "settings") {
    if (setCat === "recording" || setCat === "recordings") S.capSide = setCat;
    [page, setCat] = setWhere(setCat);
  }
  if (!SET_PAGES.includes(page)) S.backPage = page;
  S.page = page;
  const wide = WIDE_PAGES.includes(page);
  if (wide && !S.sideMin) S.sideMin = S.sideAutoMin = true;
  else if (!wide && S.sideAutoMin) S.sideMin = S.sideAutoMin = false;
  S.setCat = page === "settings" ? (S.lastSetCat = setCat) : "";
  S.setQ = "";
  if ($("#set-q")) $("#set-q").value = "";
  S.setFrom = null;
  S.tab = "all";
  S.folder = null;
  S.sel.clear();
  if (typeof projSelClear === "function") projSelClear();
  $("#view").scrollTop = 0;
  render();
}
document.addEventListener("pointerdown", (e) => {
  if (e.button !== 0 || !S.settings) return;
  const nav = e.target.closest?.(".side [data-page]");
  if (!nav || !$("#modal").hidden || !$("#confirm").hidden || e.target.closest(".title-edit")) return;
  navPressAt = performance.now();
  pressEl = null;
  if (!$("#menu").hidden) closeMenu();
  goPage(nav.dataset.page, nav.dataset.setcat || "");
});

document.addEventListener("click", async (e) => {
  if (suppressClick) { suppressClick = false; return; }
  if (e.target.closest(".title-edit")) return;
  const el = e.target.closest("[data-page],[data-tab],[data-size],[data-clip],[data-act],[data-v],[data-win],[data-folder],[data-m],[data-corner],[data-theme]");
  if (e.target.id === "modal") return typeof edCloseAsk === "function" ? edCloseAsk() : closeClip();
  if (!$("#menu").hidden && el?.dataset.act !== "sel-move" && !(e.target.closest(".has-sub") && !el?.dataset.m)) setTimeout(closeMenu, 0);
  if (!el) return;
  const d = el.dataset;
  try {
    if (d.win === "close") return await closeWindow();
    if (d.win) return invoke("win_action", { action: d.win });
    if (d.m) return await menuAction(d.m, d.arg || "");
    if (d.page) {
      if (e.detail !== 0 && el.closest(".side") && performance.now() - navPressAt < 700) return;
      return goPage(d.page, d.setcat || "");
    }
    if (d.tab) { S.tab = d.tab; S.sel.clear(); return render(); }
    if (d.size) { S.size = d.size; try { localStorage.setItem("glint.size", d.size); } catch {} return render(); }
    if ("folder" in d) { endCapture(); S.page = "library"; S.folder = d.folder === "*" ? null : d.folder; S.tab = "all"; S.sel.clear(); $("#view").scrollTop = 0; return render(); }
    if (d.theme) return prPickBuiltin(d.theme);
    if (d.clip) {
      if (e.target.closest(".ctitle")) return e.ctrlKey || e.shiftKey ? clickSelect(d.clip, e) : undefined;
      if (S.sel.size || e.ctrlKey || e.shiftKey || e.target.closest(".check")) return clickSelect(d.clip, e);
      return openClip(d.clip);
    }
    if (d.v) return viewerAction(d.v);
    switch (d.act) {
      case "open-dir": return await invoke("open_clips_dir");
      case "rescan": await invoke("rescan_library"); await refreshClips(); return flash(t("Library rescanned"));
      case "thumbs-missing": return thrStart(e.ctrlKey || e.shiftKey ? "all" : "missing");
      case "thumbs-all": return thrStart("all");
      case "sel-clear": return clearSel();
      case "dupe-select": S.sel = new Set(dupeExtras(visibleClips().dupeGroups || []).map((c) => c.id)); return syncSel();
      case "sel-del": return await bulkDelete();
      case "sel-move": return openMoveMenu(el);
      case "lib-menu": return openLibMenu(el);
      case "filters-toggle": S.filtersOpen = !S.filtersOpen; setUiPref("glint.filtersOpen", S.filtersOpen); return render();
      case "tour": return typeof tourStart === "function" && tourStart();
      case "games-more": S.gamesOpen = !S.gamesOpen; setUiPref("glint.gameChipsOpen", S.gamesOpen); return render();
      case "folders-more": S.folderChipsOpen = !S.folderChipsOpen; setUiPref("glint.folderChipsOpen", S.folderChipsOpen); return render();
      case "trail":
        if (d.step === "all") S.folder = null;
        if (d.step !== "game") S.tab = "all";
        S.sel.clear();
        return render();
      case "side-toggle": S.sideMin = !S.sideMin; S.sideAutoMin = false; setUiPref("glint.sideMin", S.sideMin); return renderChrome();
      case "set-back": return goPage(S.backPage || "library");
      case "folders-toggle":
        if (S.sideMin) { S.sideMin = false; S.foldersOpen = true; setUiPref("glint.sideMin", false); } else S.foldersOpen = !S.foldersOpen;
        setUiPref("glint.foldersOpen", S.foldersOpen);
        return renderChrome();
      case "import": return openImport();
      case "whats-new": return typeof wnOpen === "function" && wnOpen();
      case "sel-edit": {
        const list = S.clips.filter((c) => S.sel.has(c.id) && isShotClip(c));
        return list.length > 1 ? seBatch(list) : seOpen(list[0]);
      }
      case "sel-copy": {
        const n = await invoke("copy_clips", { ids: [...S.sel] });
        return flash(t("{clips} copied. Paste them anywhere.", { clips: plural(n ?? S.sel.size) }));
      }
      case "sel-fav": {
        const sel = S.clips.filter((c) => S.sel.has(c.id));
        const favorite = !sel.every((c) => c.favorite);
        await invoke("set_favorites", { ids: sel.map((c) => c.id), favorite });
        for (const c of sel) c.favorite = favorite;
        sfx(favorite ? "star" : "off");
        return render();
      }
      case "folder-new": { const name = await newFolder(); if (name) { S.page = "library"; S.folder = name; S.tab = "all"; render(); } return; }
      case "folder-rename": return await renameFolder(S.folder);
      case "folder-del": return await deleteFolder(S.folder);
      case "kb-add": case "kb-del": case "kb-hold": case "kb-hold-off": case "capture": return await kbAct(d);
      default: return await setAct(d);
    }
  } catch (err) { fail(err); }
});

document.addEventListener("change", (e) => {
  const el = e.target;
  if (el.id === "sort") { S.sort = el.value; return render(); }
  if (el.id === "made") { S.made = el.value; return render(); }
  if (el.id === "dupes") return setDupes(el.value);
  if (el.id === "show") { S.show = el.value; S.sel.clear(); return render(); }
  if (el.dataset.kbf) return kbChange(el);
  setChange(el);
});

window.addEventListener("keydown", (e) => {
  // The web view's own reload, print and find would throw away an open edit or cover the app.
  if (e.code === "F5" || e.code === "F3" || ((e.ctrlKey || e.metaKey) && ["KeyR", "KeyP", "KeyF", "KeyG"].includes(e.code))) e.preventDefault();
  if (askKey) {
    e.stopPropagation();
    if (askKey !== ddKey && (e.code === "Enter" || e.code === "NumpadEnter")) {
      // Held down since before the question came up: not an answer to it.
      if (e.repeat) return e.preventDefault();
      // The button that has the focus is the answer, and it may be Cancel.
      if (e.target.closest?.("#confirm button")) return;
    }
    if (askKey(e) !== "pass") e.preventDefault();
    return;
  }
  if (S.capturing !== null) return kbListen(e);
  if (e.target.closest?.(".title-edit, .bug-dlg")) return;
  if (kbPressed(e)) return;
  if (document.querySelector(".tl-menu, .bug-dlg, .wn-dlg, .xf-pop")) return;
  if (typeof seKey === "function" && seKey(e)) return;
  const inField = e.target.matches?.("input, select, textarea");
  const thr = typeof thrKeyAction === "function" ? thrKeyAction(e, { library: isLib(), open: !!S.open, inField }) : null;
  if (thr) { e.preventDefault(); thrStart(thr); }
  else if (e.ctrlKey && e.code === "KeyK") { e.preventDefault(); $("#search").classList.add("open"); $("#q").focus(); $("#q").select(); }
  else if (isLib() && !S.open && !inField && e.ctrlKey && e.code === "KeyA") { e.preventDefault(); S.sel = new Set([...S.sel, ...visibleClips().list.map((c) => c.id)]); syncSel(); }
  else if (isLib() && !S.open && !inField && e.code === "Delete" && S.sel.size) { e.preventDefault(); bulkDelete(); }
  else if (e.code === "Escape" && !S.open && (S.sel.size || !$("#menu").hidden)) { if (!$("#menu").hidden) closeMenu(); else clearSel(); }
  else if (e.code === "Escape" && S.open) { if (!document.fullscreenElement) (typeof edCloseAsk === "function" ? edCloseAsk : closeClip)(); }
  else if (S.open && S.player && !e.ctrlKey && !e.altKey && !inField && S.player.key(e)) e.preventDefault();
  else if (S.open && !S.player && !inField && (e.code === "PageUp" || e.code === "PageDown")) { e.preventDefault(); viewerAction(e.code === "PageUp" ? "prev" : "next"); }
}, true);

const syncSearch = () => $("#search").classList.toggle("open", document.activeElement === $("#q") || !!$("#q").value);
$("#q").addEventListener("focus", syncSearch);
$("#q").addEventListener("blur", syncSearch);
$("#search").addEventListener("mousedown", () => $("#search").classList.add("open"));
$("#q").addEventListener("input", (e) => {
  syncSearch();
  S.q = e.target.value;
  S.sel.clear();
  const onLib = ["library", "favorites", "rendered"].includes(S.page);
  if (!onLib) S.page = "library";
  clearTimeout(qTimer);
  if (onLib && S.clips.length > 400) qTimer = setTimeout(render, 80);
  else render();
});
let qTimer = 0;
$("#sb-load").addEventListener("mouseenter", (e) => ramTipShow(e.currentTarget));
$("#sb-load").addEventListener("mouseleave", () => document.getElementById("sb-tip")?.remove());
$("#btn-toggle").onclick = async () => { try { S.status = await invoke("toggle_recording"); render(); } catch (e) { fail(e); } };
$("#btn-shot").onclick = () => { if (typeof shotTake === "function") shotTake(); };
$("#btn-clip").onclick = async () => {
  try { await invoke("clip_now", { seconds: quickSecs() }); } catch (e) { fail(e); }
};

let rcRunning = null, rcNext = null;
function refreshClips() {
  if (!rcRunning) {
    rcRunning = refreshClipsNow().finally(() => { rcRunning = null; });
    return rcRunning;
  }
  rcNext ||= rcRunning.catch(() => {}).then(() => { rcNext = null; return refreshClips(); });
  return rcNext;
}
const clipLists = () => Promise.all([invoke("list_clips"), invoke("list_folders"), invoke("list_games")]);
async function refreshClipsNow(lists = clipLists()) {
  const [clips, folders, games] = await lists;
  const hint = rcHint;
  rcHint = false;
  const before = S.clips, foldersBefore = S.folders, gamesBefore = S.games;
  S.clips = (clips || []).filter((c) => !c.draft);
  S.folders = folders || [];
  S.games = games || [];
  const ids = new Set(S.clips.map((c) => c.id));
  for (const id of [...S.sel]) if (!ids.has(id)) S.sel.delete(id);
  if (hint && patchCards(before, foldersBefore, gamesBefore)) return;
  renderAfterTyping();
}
let rcHint = false;
const CARD_KEYS = ["created", "size", "duration", "game", "folder", "favorite", "title", "kind"];
const sameVal = (a, b) => a === b || (a && b && typeof a === "object" && typeof b === "object" && JSON.stringify(a) === JSON.stringify(b));
function patchCards(before, foldersBefore, gamesBefore) {
  const grid = S.page && isLib() ? $("#view .grid") : null;
  if (!grid || S.renaming || pressHolds($("#view")) || before.length !== S.clips.length) return false;
  if (!sameVal(foldersBefore, S.folders) || !sameVal(gamesBefore, S.games)) return false;
  const changed = [];
  for (let i = 0; i < before.length; i++) {
    const a = before[i], b = S.clips[i];
    if (a === b) continue;
    if (a.id !== b.id || !b.id || CARD_KEYS.some((k) => a[k] !== b[k])) return false;
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) if (!sameVal(a[k], b[k])) { changed.push(b); break; }
  }
  for (const c of changed) {
    const el = [...grid.children].find((n) => n.dataset.clip === c.id);
    if (el && !el.classList.contains("shell")) el.outerHTML = cardHtml(c);
  }
  return true;
}
async function refreshState() {
  const st = await invoke("get_state");
  Object.assign(S, { settings: st.settings, monitors: st.monitors, status: st.status, ffmpeg: st.ffmpeg, blur: st.blur, hardware: st.hardware || null, auto: st.auto || null });
  if (typeof plugEnsureSettings === "function") plugEnsureSettings();
  if (!S.sounds.length) S.sounds = (await invoke("list_sounds")) || [];
  await glintLoadLanguage(S.settings.language || "en");
  glintSetLanguage(S.settings.language || "en");
  prMigrate();
  window.applyGlintTheme(S.settings.theme, S.settings.custom_css);
  S.version = st.version;
  S.store = !!st.store;
  startupCheck();
  if (typeof updRender === "function") updRender();
  renderAfterTyping();
}
let keysHiddenTold = "";
function tellKeysHidden() {
  const game = S.status.keys_hidden_in;
  if (!game || game === keysHiddenTold || !document.hasFocus()) return;
  keysHiddenTold = game;
  flash(t("Keybinds do not work in {game}. See Settings → Keybinds.", { game }), true);
}
async function pollStatus() {
  if (document.hidden || !S.settings) return;
  try {
    const key = () => `${S.status.error}|${S.status.encoder_note || ""}|${S.status.keys_hidden_in || ""}|${S.status.max_mbps}|${S.status.recording}|${S.status.width}x${S.status.height}|${S.status.border}|${S.status.method}|${S.status.encoder}`;
    const before = key(), sess = sessKey();
    S.status = await invoke("get_status");
    tellKeysHidden();
    const relabel = await kbLayoutRefresh();
    renderChrome();
    if (sess !== sessKey()) sessPaint();
    if ((before !== key() || relabel) && ["recording", "keybinds", "settings"].includes(S.page) && S.capturing === null && !document.activeElement?.matches?.("#view input, #view select, #view textarea")) render();
  } catch {}
}

T.event.listen("close-asked", ({ payload: how }) => {
  invoke("win_action", { action: "asked" });
  closeWindow(how).catch(fail);
});

// A window closed to the tray waits there with this page loaded and the library drawn (warm.rs). All that
// talks, listens or plays starts when the window is wanted and what may have changed meanwhile is read again.
let pageWaits = true;
const pageWanted = (async () => {
  let wanted;
  const asked = new Promise((r) => { wanted = r; });
  await T.event.listen("window-wanted", () => wanted());
  pageWaits = !!(await invoke("window_waits"));
  if (!pageWaits) return false;
  await asked;
  pageWaits = false;
  restLater();
  try {
    await refreshState();
    await refreshClips();
  } catch (e) { console.error("Glint: the window that waited could not read everything again", e); }
  return true;
})().catch((e) => { pageWaits = false; console.error("Glint: window_waits failed", e); return false; });

(async function init() {
  try { S.size = localStorage.getItem("glint.size") || "m"; } catch {}
  const lists = clipLists();
  lists.catch(() => {});
  await refreshState();
  await refreshClipsNow(lists);
  invoke("win_action", { action: "drawn" });
  await pageWanted;
  if (typeof jobsInit === "function") jobsInit();
  if (typeof wnStartup === "function") wnStartup();
  setInterval(pollStatus, 1000);
  let ccTimer = 0, ccLast = 0, ccFresh = new Set(), ccAllIds = true;
  const ccRun = async () => {
    ccTimer = 0;
    ccLast = Date.now();
    const fresh = ccFresh, allIds = ccAllIds;
    ccFresh = new Set();
    ccAllIds = true;
    rcHint = allIds;
    try { await refreshClips(); } catch (e) { return console.error("Glint: list_clips failed", e); }
    if (S.settings?.sound !== false && [...fresh].some((id) => ["clip", "shot"].includes(S.clips.find((c) => c.id === id)?.kind))) sfx("success");
  };
  T.event.listen("preview-ready", ({ payload: p } = {}) => { if (p) previewReady(p.path, p.preview); });
  T.event.listen("preview-making", ({ payload: p } = {}) => { if (p?.path && !PREVIEWS.has(p.path)) { PREVIEW_MAKING.add(p.path); previewTell(p.path); } });
  T.event.listen("preview-failed", ({ payload: p } = {}) => { if (p?.path && PREVIEW_MAKING.delete(p.path)) previewTell(p.path); });
  T.event.listen("clips-changed", ({ payload: id } = {}) => {
    previewsForget();
    if (!id) ccAllIds = false;
    else if (!S.clips.some((c) => c.id === id)) ccFresh.add(id);
    if (ccTimer) return;
    const wait = ccLast + 250 - Date.now();
    if (wait <= 0) ccRun();
    else ccTimer = setTimeout(ccRun, wait);
  }).then(() => { rcHint = true; return refreshClips(); }).catch((e) => console.error("Glint: list_clips failed", e));
  T.event.listen("clip-compressed", ({ payload: p }) => {
    if (!p || !p.clip) return;
    const i = S.clips.findIndex((c) => c.id === p.clip.id);
    if (i >= 0) S.clips[i] = p.clip; else S.clips.push(p.clip);
    renderAfterTyping();
    sfx("success");
    const size = fmtSize(p.size || p.clip.size || 0);
    flash(p.copied ? t("Compressed to {size} and copied. Paste it into Discord.", { size }) : t("Compressed to {size}. The new clip is in your library.", { size }));
  });
  T.event.listen("export-on-cpu", ({ payload: card } = {}) => flash(t("{card} could not do this export. It goes on with the CPU, which takes longer.", { card }), false, 7000));
  T.event.listen("clip-failed", ({ payload: why } = {}) => fail(why));
  T.event.listen("settings-not-saved", () => flash(t("The settings could not be saved. Is the disk full?"), true));
  T.event.listen("status-changed", pollStatus);
  const stateAgain = () => refreshState().catch((e) => console.warn("Glint: could not refresh the settings", e));
  T.event.listen("settings-changed", stateAgain).then(() => { if (S.settings.unread) stateAgain(); });
  const editLast = async () => {
    const id = await invoke("take_pending_edit");
    if (!id) return;
    await refreshClips();
    if (!S.clips.some((c) => c.id === id)) return;
    if (S.open === id && S.player?.editing) return;
    if (S.open) { await edCloseAsk(); if (S.open) return; }
    const c = S.clips.find((x) => x.id === id);
    if (isShotClip(c)) return seOpen(c);
    openClip(id);
    S.player?.setEdit(true);
  };
  T.event.listen("edit-last", () => editLast().catch((e) => console.error("Glint: edit-last failed", e)));
  editLast().then(seDrafts).catch((e) => console.error("Glint: edit-last failed", e));
  const goPending = async () => {
    const page = await invoke("take_pending_page");
    if (!["library", "editor", "settings"].includes(page)) return;
    if (S.open) { if (typeof edCloseAsk === "function") await edCloseAsk(); else closeClip(); }
    if (S.open) return;
    if (page === "settings" ? !inSettings() : S.page !== page || S.folder) goPage(page);
  };
  T.event.listen("go-page", () => goPending().catch((e) => console.error("Glint: go-page failed", e)));
  goPending().catch((e) => console.error("Glint: go-page failed", e));
  T.event.listen("games-changed", async () => { S.games = (await invoke("list_games")) || []; if (isLib() && !S.open && !S.sel.size) render(); });
  T.event.listen("plain-export-dropped", async ({ payload: p } = {}) => {
    if (!p?.id) return;
    const keep = !!S.exports?.[p.id] || (S.open === p.id && edUnsaved(S.player));
    const shown = S.open === p.id && !keep;
    if (p.dropped) { S.clips = S.clips.filter((c) => c.id !== p.id); delete S.jobs[p.id]; }
    if (shown) closeClip();
    if (!p.dropped) invoke("plain_export_answer", { ask: p.ask, keep }).catch((e) => console.error("Glint: plain_export_answer failed", e));
    if (!shown) return;
    try { await refreshClips(); } catch (e) { console.error("Glint: list_clips failed", e); }
    if (!S.open && p.result && S.clips.some((c) => c.id === p.result)) openClip(p.result);
  });
  T.event.listen("blur-progress", ({ payload: p }) => {
    S.jobs[p.id] = { pct: p.pct, state: p.state, message: p.message, stage: p.stage || "" };
    if (p.state === "done") { delete S.jobs[p.id]; sfx("success"); flash(t("Blur render finished")); }
    if (p.state === "cancelled") delete S.jobs[p.id];
    if (p.state === "error") flash(p.message, true);
    const c = S.clips.find((x) => x.id === p.id);
    if (S.open === p.id && c) chromeHtml($("#v-blur"), blurPanel(c));
    else if (["library", "favorites", "rendered"].includes(S.page) && !S.open) cardJobPaint(p.id);
  });
})().catch(fail);
