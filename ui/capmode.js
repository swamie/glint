"use strict";

const CAP_ICON_GAME = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7.600 6.500h8.800a4.200 4.200 0 0 1 4.100 3.400l.9 4.900a2.600 2.600 0 0 1-4.500 2.200L15.400 15H8.600l-1.500 2a2.600 2.600 0 0 1-4.500-2.200l.9-4.900a4.200 4.200 0 0 1 4.100-3.400z"/><path d="M8.300 9.300v3.400M6.600 11h3.400M15.300 10h.01M17.400 12h.01"/></svg>';
const CAP_ICON_DESK = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="12.500" rx="2"/><path d="M8.500 20.500h7M12 16.500v4"/></svg>';
const CAP_ICON_APP = '<svg viewBox="0 0 24 24"><rect x="3.500" y="4.500" width="17" height="15" rx="2"/><path d="M3.500 8.500h17"/></svg>';

const capIsGame = () => typeof S !== "undefined" && !!S.settings && S.settings.capture_mode === "game";

function capWhyText(why) {
  const main = capWhyMain(why);
  const more = main ? capWhyMore(why) : "";
  return more ? `${main}. ${more}` : main;
}

function capWhyMore(why) {
  return [capWhyDetail(why.detail), why.excluded ? t("{game} asks Windows to hide its window from screen capture, so the picture may be black or show what is behind the game", { game: why.game || t("the game") }) : ""].filter(Boolean).join(" ");
}

function capWhyDetail(detail) {
  switch (detail) {
    case "setting_dda": return t("Desktop Duplication records whole monitors. Choose Auto or Graphics Capture under Capture to record only the game's window.");
    case "no_gfxcapture": return t("This ffmpeg has no window capture. Update ffmpeg under Settings → Components.");
    case "no_ffmpeg": return t("ffmpeg was not found. Install it under Settings → Components.");
    case "windows10": return t("Windows 10 cannot hide the yellow capture border, so the Auto capture method uses Desktop Duplication.");
    case "border": return t("Windows' Screenshot borders setting does not let apps hide the yellow border, so the Auto capture method uses Desktop Duplication.");
    case "wayland": return t("A Wayland desktop shares whole screens only, so the game's monitor is recorded.");
    case "no_picture": return t("Its window's capture ran 12 seconds without a picture.");
    case "refused": return t("ffmpeg could not capture its window.");
    default: return "";
  }
}

function capWhyMain(why) {
  if (!why || !why.code || why.code === "desktop") return "";
  const game = why.game || t("the game");
  const n = (why.monitor || 0) + 1;
  switch (why.code) {
    case "window": return t("GAME: recording {game}", { game });
    case "minimized": return t("GAME: {game} is minimized; keeping its last picture", { game });
    case "exclusive": return t("GAME: {game} runs in exclusive fullscreen; recording its monitor {n} instead", { game, n });
    case "window_failed": return t("GAME: {game}'s window gave no picture; recording its monitor {n} instead", { game, n });
    case "no_window_capture": return t("GAME: window capture is not available on this PC; recording {game}'s monitor {n}", { game, n });
    case "hidden": return t("GAME: {game}'s window is hidden; paused", { game });
    case "paused_away": return t("GAME: {game} is not in front; its monitor is not recorded meanwhile", { game });
    case "waiting_window": return t("GAME: waiting for {game}'s window", { game });
    case "waiting_pick": return t("GAME: waiting for {game} (your pick)", { game });
    case "auto_off": return t("GAME: detection is off and no game is picked");
    default: return t("GAME: waiting for a game");
  }
}

function capEvText(code) {
  switch (code) {
    case "pick": return t("your pick");
    case "handoff": return t("started from your pick");
    case "marked": return t("marked as a game");
    case "known": return t("known game");
    case "minecraft":
    case "java": return "Minecraft";
    case "seen": return t("played before");
    case "folder": return t("game folder");
    case "fullscreen": return t("fullscreen");
    case "gamewindow": return t("game window");
    case "front": return t("in front for a while");
    case "library:steam": return t("Steam library");
    case "library:epic": return t("Epic library");
    case "library:riot": return t("Riot library");
    case "library:xbox": return t("Xbox app library");
    case "library:gog": return t("GOG library");
    case "library:ubisoft": return t("Ubisoft library");
    case "library:blizzard": return t("Battle.net library");
    case "library:ea": return t("EA app library");
    default: return "";
  }
}
const capEvList = (codes) => (codes || []).map(capEvText).filter(Boolean).join(" · ");
const capWarns = (why) => !!why && (CAP_WARN.includes(why.code) || (!!why.excluded && !!why.code && why.code !== "desktop"));
const CAP_WARN = ["exclusive", "window_failed", "no_window_capture", "hidden", "paused_away", "waiting_window", "waiting_pick"];

function capReason() {
  const st = (typeof S !== "undefined" && S.status) || {};
  if (!capIsGame() || !st.recording) return "";
  const why = st.capture_why;
  if (why && why.code && capWarns(why)) return capWhyText(why);
  if (st.capture_target === "waiting") return why && why.code && why.code !== "window" ? capWhyText(why) : t("Now: waiting for a game");
  return "";
}

const capAttr = (el, name, value) => { if (el.getAttribute(name) !== value) el.setAttribute(name, value); };

function capRender() {
  const slot = document.getElementById("capmode-slot");
  if (!slot || typeof S === "undefined" || !S.settings) return;
  let pill = slot.querySelector(".cm-pill");
  if (!pill) {
    slot.innerHTML = `<div class="cm-pill">
      <div class="cm-halves" role="radiogroup">
        <span class="cm-thumb" aria-hidden="true"></span>
        <button type="button" class="cm-half" role="radio" data-cm="game">${CAP_ICON_GAME}<span class="cm-label"></span></button>
        <button type="button" class="cm-half" role="radio" data-cm="desktop">${CAP_ICON_DESK}<span class="cm-label"></span></button>
      </div>
      <button type="button" class="cm-more" data-cm-menu data-sfx="tap" aria-haspopup="menu"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 10 5 5 5-5"/></svg></button>
    </div>`;
    pill = slot.querySelector(".cm-pill");
  }
  const more = pill.querySelector(".cm-more");
  if (more) { capAttr(more, "aria-label", t("Choose the game")); capAttr(more, "aria-expanded", String(capMenuOpen())); }
  const game = capIsGame();
  pill.classList.toggle("is-game", game);
  pill.classList.toggle("waiting", game && !!S.status?.recording && S.status?.capture_target === "waiting");
  pill.classList.toggle("cm-warn", game && !!S.status?.recording && capWarns(S.status?.capture_why));
  capAttr(pill.querySelector(".cm-halves") || pill, "aria-label", t("Capture mode"));
  for (const b of pill.querySelectorAll(".cm-half")) {
    const on = (b.dataset.cm === "game") === game;
    const label = b.dataset.cm === "game" ? t("Game") : t("Desktop");
    const lab = b.querySelector(".cm-label");
    if (lab.textContent !== label) lab.textContent = label;
    capAttr(b, "aria-checked", String(on));
    capAttr(b, "aria-label", label);
    if (b.tabIndex !== (on ? 0 : -1)) b.tabIndex = on ? 0 : -1;
    const sfx = on ? "none" : b.dataset.cm === "game" ? "on" : "off";
    if (b.dataset.sfx !== sfx) b.dataset.sfx = sfx;
    if (b.hasAttribute("title")) b.removeAttribute("title");
  }
  if (capTip.el && !capTip.el.hidden && capTip.for?.isConnected) capTipFill(capTip.for);
  const on = pill.querySelector('.cm-half[aria-checked="true"]'), thumb = pill.querySelector(".cm-thumb");
  if (on && thumb && on.offsetWidth > 0) {
    const w = `${on.offsetWidth}px`, tr = `translateX(${on.offsetLeft}px)`;
    if (thumb.style.width !== w) thumb.style.width = w;
    if (thumb.style.transform !== tr) thumb.style.transform = tr;
  }
}

const CAP_TIP_MS = 350;
const capTip = { el: null, for: null, timer: 0 };
const capMenuOpen = () => typeof document !== "undefined" && !!document.getElementById("menu")?.classList.contains("cm-menu") && !document.getElementById("menu").hidden;

function capTipTexts(target) {
  if (target.matches(".cm-more")) return [t("Choose the game"), ""];
  const isGame = target.dataset.cm === "game";
  return [isGame ? t("Game") : t("Desktop"), isGame ? capReason() : ""];
}

function capTipFill(target) {
  const [main, why] = capTipTexts(target);
  const el = capTip.el;
  let a = el.firstElementChild, b = a && a.nextElementSibling;
  if (!a) { a = document.createElement("span"); a.className = "cm-tip-main"; el.append(a); }
  if (!b) { b = document.createElement("span"); b.className = "cm-tip-why"; el.append(b); }
  if (a.textContent !== main) a.textContent = main;
  if (b.textContent !== why) b.textContent = why;
  b.hidden = !why;
  el.classList.toggle("cm-tip-warn", !!why);
  capTipPlace(target);
}

function capTipPlace(target) {
  const el = capTip.el, r = target.getBoundingClientRect();
  const w = el.offsetWidth, vw = window.innerWidth;
  el.style.left = `${Math.round(Math.max(6, Math.min(r.left + r.width / 2 - w / 2, vw - w - 6)))}px`;
  el.style.top = `${Math.round(r.bottom + 6)}px`;
}

function capTipShow(target) {
  clearTimeout(capTip.timer);
  capTip.timer = 0;
  if (!target.isConnected) return;
  if (!capTip.el) {
    capTip.el = document.createElement("div");
    capTip.el.className = "cm-tip";
    capTip.el.id = "cm-tip";
    capTip.el.setAttribute("role", "tooltip");
    capTip.el.hidden = true;
    document.body.appendChild(capTip.el);
  }
  if (capTip.for && capTip.for !== target) capTip.for.removeAttribute("aria-describedby");
  capTip.for = target;
  capTip.el.hidden = false;
  capTipFill(target);
  target.setAttribute("aria-describedby", "cm-tip");
}

function capTipHide() {
  clearTimeout(capTip.timer);
  capTip.timer = 0;
  if (capTip.for) capTip.for.removeAttribute("aria-describedby");
  capTip.for = null;
  if (capTip.el) capTip.el.hidden = true;
}

function capTipLater(target) {
  if (capTip.for === target && !capTip.el.hidden) return;
  clearTimeout(capTip.timer);
  if (capTip.el && !capTip.el.hidden) return capTipShow(target);
  capTip.timer = setTimeout(() => capTipShow(target), CAP_TIP_MS);
}

function capModeSet(mode) {
  if (typeof S === "undefined" || !S.settings || (mode !== "game" && mode !== "desktop")) return;
  if (S.settings.capture_mode === mode) return;
  S.settings.capture_mode = mode;
  saveSettings();
}

function capStatusText(st) {
  if (!st || st.capture_mode !== "game" || !st.recording || st.error) return "";
  const why = st.capture_why;
  if (why && why.code && (why.code !== "window" || why.excluded)) {
    const hint = why.code === "auto_off" ? t("Automatic detection is off: right-click GAME to pick the game")
      : why.code === "waiting" ? t("Glint records the game as soon as one starts")
      : why.code === "waiting_pick" ? t("Right-click GAME to change the pick")
      : "";
    const dot = st.capture_target === "waiting" ? '<span class="cm-wait-dot" aria-hidden="true"></span>' : "";
    const info = st.capture_target === "screen" || st.capture_target === "screen_failed" ? ` · ${st.width}×${st.height} @ ${st.fps} fps` : "";
    const more = capWhyMore(why);
    return `${dot}<b>${esc(capWhyMain(why))}</b>${more ? ` · ${esc(more)}` : ""}${hint ? ` · ${esc(hint)}` : ""}${info}`;
  }
  if (st.capture_target === "waiting") {
    const hint = S.settings && !S.settings.game_auto && !S.settings.game_pick
      ? t("Automatic detection is off: right-click GAME to pick the game")
      : t("Glint records the game as soon as one starts");
    return `<span class="cm-wait-dot" aria-hidden="true"></span><b>${esc(t("Waiting for a game"))}</b> · ${esc(hint)}`;
  }
  if (st.capture_target === "screen" || st.capture_target === "screen_failed") {
    const why = st.capture_target === "screen" ? t("window capture is not available here") : t("its window could not be captured");
    const info = `${st.width}×${st.height} @ ${st.fps} fps`;
    return `<b>${esc(t("Clipping"))}</b> ${esc(st.game || "")} · ${esc(t("whole screen"))} (${esc(why)}) · ${info}`;
  }
  return "";
}

const capItem = (act, label, icon, arg = "", cls = "", extra = "", attrs = "") =>
  `<button type="button" data-capm="${act}" data-arg="${esc(arg)}" class="${cls}"${attrs}>${icon || "<svg></svg>"}<span>${esc(label)}</span>${extra}</button>`;

const capIcons = new Map();
const capIcoAttr = (p) => (p && p.path && /[\\/]/.test(p.path) ? ` data-ico="${esc(p.path)}"` : "");

function capIcoSwap(btn) {
  const url = capIcons.get(btn.dataset.ico);
  if (!url || btn.querySelector(".cm-ico")) return;
  const svg = btn.querySelector("svg");
  if (!svg) return;
  const img = document.createElement("img");
  img.className = "cm-ico";
  img.alt = "";
  img.draggable = false;
  img.src = url;
  svg.replaceWith(img);
}

async function capFillIcons(root) {
  const btns = [...root.querySelectorAll("[data-ico]")];
  const want = [...new Set(btns.map((b) => b.dataset.ico).filter((p) => p && !capIcons.has(p)))];
  btns.forEach(capIcoSwap);
  if (!want.length) return;
  let got = null;
  try { got = await invoke("program_icons", { paths: want }); } catch (e) { console.warn("Glint: program_icons failed", e); }
  for (const p of want) capIcons.set(p, (got && got[p]) || "");
  for (const b of btns) if (b.isConnected) capIcoSwap(b);
}

async function capOpenMenu(x, y) {
  let data;
  try { data = await invoke("game_menu"); } catch (e) { return typeof fail === "function" ? fail(e) : console.warn("Glint: game_menu failed", e); }
  if (!data) return;
  if (typeof menuIds !== "undefined") menuIds = [];
  const cur = data.current;
  const head = cur ? t("Game: {game}", { game: cur.name }) : t("No game found");
  const rows = (data.programs || []).map((p) => {
    const tag = p.current ? `<i class="cm-tag">${esc(data.mode === "game" ? t("recording") : t("detected"))}</i>` : "";
    const label = p.title && p.title !== p.name ? `${p.name} — ${p.title}` : p.name;
    const why = capEvList(p.why);
    const sub = why ? `<small class="cm-why">${esc(why)}</small>` : "";
    const never = p.game && !p.not_game && !p.picked ? `<button type="button" class="cm-never" data-capm="not-game" data-arg="${esc(p.exe)}" title="${esc(t("Never treat this as a game"))}" aria-label="${esc(t("Never treat this as a game"))}">${ICON.x}</button>` : "";
    return `<div class="cm-row">${capItem(p.picked ? "unpick" : "pick", label, p.game ? CAP_ICON_GAME : CAP_ICON_APP, p.path || p.exe, `cm-prog${p.picked ? " on" : ""}${p.not_game ? " cm-not" : ""}${p.current ? " cm-cur" : ""}`, tag + sub, capIcoAttr(p))}${never}</div>`;
  }).join("");
  const whyNow = data.mode === "game" ? capWhyText(data.decision) : "";
  const whyEv = data.mode === "game" ? capEvList(data.decision?.evidence) : "";
  const modeGame = t("Records the game, its sound and your microphone.");
  const modeDesk = t("Records the whole monitor and all sound.");
  const modes = (data.mode === "game" ? [modeGame, modeDesk] : [modeDesk, modeGame]).map((s, i) => `<span class="${i ? "" : "cm-mode-on"}">${esc(s)}</span>`).join("");
  let html = `<div class="menu-head" title="${esc(head)}">${esc(head)}</div>`
    + `<div class="menu-hint cm-modes">${modes}</div>`
    + (whyNow ?`<div class="menu-hint cm-whyline"><b>${esc(t("Why?"))}</b> ${esc(whyNow)}${whyEv ? ` (${esc(whyEv)})` : ""}</div>` : "")
    + capItem(data.auto ? "auto-off" : "auto-on", t("Detect the game automatically"), ICON.refresh, "", data.auto ? "on" : "")
    + "<hr>"
    + `<div class="cm-sub">${esc(t("Pick the game by hand"))}</div>`
    + (rows ? `<div class="cm-list">${rows}</div>` : `<div class="menu-hint">${esc(t("No program with a window is running."))}</div>`)
    + capItem("choose", t("Choose a program…"), ICON.folder || "", "", "cm-choose");
  if (cur && !cur.picked) html += "<hr>" + capItem("not-game", t("This is not a game"), ICON.x, cur.exe, "danger");
  if (data.pick) html += (cur && !cur.picked ? "" : "<hr>") + capItem("unpick", t("Stop using the game I picked"), ICON.x, data.pick);
  if (data.mode !== "game") html += `<div class="menu-hint">${esc(t("Desktop mode uses this to name clips. Switch to GAME to record only the game."))}</div>`;
  $("#menu").innerHTML = html;
  placeMenu(x, y);
  const m = $("#menu");
  m.classList.add("cm-menu");
  const room = window.innerHeight - 16;
  let r = m.getBoundingClientRect();
  if (r.height > room) { m.style.maxHeight = `${room}px`; m.style.overflowY = "auto"; r = m.getBoundingClientRect(); }
  m.style.top = `${Math.max(8, Math.min(y, window.innerHeight - r.height - 8))}px`;
  m.style.left = `${Math.max(8, Math.min(x, window.innerWidth - r.width - 8))}px`;
  capRender();
  capFillIcons(m);
}

let capNoGame = null;

async function capCheckGame() {
  let data;
  try { data = await invoke("game_menu"); } catch (e) { return console.warn("Glint: game_menu failed", e); }
  if (!data || !capIsGame()) return;
  if (data.current || (data.programs || []).some((p) => p.game && !p.not_game)) return;
  await new Promise((r) => setTimeout(r, 0));
  if (!capIsGame()) return;
  const m = $("#menu");
  if (!m.hidden && !m.classList.contains("cm-nogame-pop")) return;
  capNoGame = data;
  capNoGameDraw();
}

function capPlaceUnder(m) {
  const pill = document.querySelector("#capmode-slot .cm-pill");
  const r = pill ? pill.getBoundingClientRect() : { left: 8, bottom: 40 };
  const box = m.getBoundingClientRect();
  m.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - box.width - 8))}px`;
  m.style.top = `${Math.max(8, Math.min(r.bottom + 6, window.innerHeight - box.height - 8))}px`;
}

function capNoGameDraw() {
  const m = $("#menu");
  m.innerHTML = `<div class="cm-nogame"><span>${esc(t("No detected game is currently running"))}</span>`
    + `<button type="button" class="btn sm cm-add" data-cm-add>${esc(t("Add it"))}</button></div>`;
  m.className = "menu ctx cm-menu cm-nogame-pop";
  m.style.cssText = "";
  m.hidden = false;
  capPlaceUnder(m);
}

const capAddRows = (data) => ((data && data.programs) || []).filter((p) => !/^glint(\.exe)?$/i.test(p.exe || ""));

function capAddDraw() {
  const m = $("#menu");
  const rows = capAddRows(capNoGame).map((p) => {
    const label = p.title && p.title !== p.name ? `${p.name} — ${p.title}` : p.name;
    return capItem("add-game", label, CAP_ICON_APP, p.path || p.exe, `cm-prog${p.not_game ? " cm-not" : ""}`, "", `${capIcoAttr(p)} data-find="${esc(`${p.name} ${p.title} ${p.exe}`.toLowerCase())}"`);
  }).join("");
  m.innerHTML = `<div class="menu-head">${esc(t("Add a running program as a game"))}</div>`
    + (rows ? `<input type="search" class="field cm-find" placeholder="${esc(t("Search programs"))}" aria-label="${esc(t("Search programs"))}" spellcheck="false">`
      + `<div class="cm-list" role="group">${rows}</div><div class="menu-hint cm-none" hidden>${esc(t("No program matches."))}</div>`
      : `<div class="menu-hint">${esc(t("No program with a window is running."))}</div>`)
    + "<hr>" + capItem("choose", t("Choose a program…"), ICON.folder || "", "", "cm-choose");
  m.className = "menu ctx cm-menu cm-add-pop";
  m.style.cssText = "";
  m.hidden = false;
  capPlaceUnder(m);
  m.querySelector(".cm-find")?.focus();
  capFillIcons(m);
}

function capAddFilter(q) {
  const m = $("#menu");
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  let shown = 0;
  for (const b of m.querySelectorAll('[data-capm="add-game"]')) {
    const on = words.every((w) => b.dataset.find.includes(w));
    b.hidden = !on;
    shown += on;
  }
  const none = m.querySelector(".cm-none");
  if (none) none.hidden = shown > 0;
}

async function capAddGame(path) {
  const auto = !capNoGame || capNoGame.auto;
  const row = capAddRows(capNoGame).find((p) => (p.path || p.exe) === path);
  try {
    const saved = await invoke("game_mark", { action: auto ? "is-game" : "pick", exe: path });
    if (saved && typeof S !== "undefined") S.settings = saved;
    flash(t("{game} is a game now. Glint records it.", { game: row ? row.name : t("The program") }));
    if (typeof pollStatus === "function") await pollStatus();
    else if (typeof renderChrome === "function") renderChrome();
  } catch (e) { if (typeof fail === "function") fail(e); }
}

async function capMark(action, exe) {
  try {
    if (action === "choose") {
      const chosen = await invoke("game_pick_exe");
      if (!chosen) return;
      if (typeof S !== "undefined") S.settings = chosen;
      flash(t("Glint records this program as the game from now on."));
      if (typeof pollStatus === "function") await pollStatus();
      else if (typeof renderChrome === "function") renderChrome();
      return;
    }
    const saved = await invoke("game_mark", { action, exe });
    if (saved && typeof S !== "undefined") S.settings = saved;
    if (action === "not-game") flash(t("Marked as not a game. Glint will not record it again."));
    else if (action === "pick") flash(t("Glint records this program as the game from now on."));
    if (typeof pollStatus === "function") await pollStatus();
    else if (typeof renderChrome === "function") renderChrome();
  } catch (e) { if (typeof fail === "function") fail(e); }
}

if (typeof document !== "undefined") {
  document.addEventListener("click", (e) => {
    const half = e.target.closest?.("#capmode-slot [data-cm]");
    if (half) {
      capTipHide();
      capModeSet(half.dataset.cm);
      if (half.dataset.cm === "game" && $("#menu").hidden) capCheckGame();
      return;
    }
    if (e.target.closest?.("#menu [data-cm-add]")) { e.stopImmediatePropagation(); return capAddDraw(); }
    if (e.target.closest?.("#menu .cm-find, #menu .menu-head, #menu .cm-nogame > span, #menu .menu-hint")) { e.stopImmediatePropagation(); return; }
    const more = e.target.closest?.("#capmode-slot [data-cm-menu]");
    if (more) { capTipHide(); const r = more.closest(".cm-pill").getBoundingClientRect(); e.stopPropagation(); return capOpenMenu(r.left, r.bottom + 6); }
    const item = e.target.closest?.("#menu [data-capm]");
    if (!item) return;
    if (typeof closeMenu === "function") closeMenu();
    if (item.dataset.capm === "add-game") return capAddGame(item.dataset.arg || "");
    capMark(item.dataset.capm, item.dataset.arg || "");
  });
  document.addEventListener("input", (e) => { if (e.target.matches?.("#menu .cm-find")) capAddFilter(e.target.value); });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || !e.target.matches?.("#menu .cm-find")) return;
    const first = [...document.querySelectorAll('#menu [data-capm="add-game"]')].find((b) => !b.hidden);
    if (first) { e.preventDefault(); first.click(); }
  });
  document.addEventListener("keydown", (e) => {
    const half = e.target.closest?.("#capmode-slot [data-cm]");
    if (!half) return;
    const to = { ArrowLeft: "game", ArrowUp: "game", Home: "game", ArrowRight: "desktop", ArrowDown: "desktop", End: "desktop" }[e.key];
    if (!to) return;
    e.preventDefault();
    capModeSet(to);
    document.querySelector(`#capmode-slot [data-cm="${to}"]`)?.focus();
  });
  document.addEventListener("contextmenu", (e) => {
    if (!e.target.closest?.("#capmode-slot")) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    capTipHide();
    capOpenMenu(e.clientX, e.clientY);
  });
  const capTipTarget = (n) => n?.closest?.("#capmode-slot .cm-half, #capmode-slot .cm-more") || null;
  document.addEventListener("pointerover", (e) => {
    if (e.pointerType === "touch") return;
    const el = capTipTarget(e.target);
    if (el) capTipLater(el);
  });
  document.addEventListener("pointerout", (e) => {
    const el = capTipTarget(e.target);
    if (!el || capTipTarget(e.relatedTarget) === el) return;
    if (capTipTarget(e.relatedTarget)) return;
    if (capTip.for === el && document.activeElement === el && el.matches(":focus-visible")) return;
    capTipHide();
  });
  document.addEventListener("pointerdown", () => { if (capTip.timer || capTip.for) capTipHide(); }, true);
  document.addEventListener("focusin", (e) => {
    const el = capTipTarget(e.target);
    if (el && el.matches(":focus-visible")) capTipShow(el);
  });
  document.addEventListener("focusout", (e) => { if (capTip.for && capTipTarget(e.target) === capTip.for) capTipHide(); });
  window.addEventListener("keydown", (e) => { if (e.key === "Escape" && (capTip.for || capTip.timer)) capTipHide(); }, true);
  window.addEventListener("blur", capTipHide);
  window.addEventListener("scroll", () => { if (capTip.for) capTipHide(); }, true);
  window.addEventListener("resize", () => { if (capTip.for) capTipHide(); });
}
