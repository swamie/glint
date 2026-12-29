"use strict";

const TOUR_KEY = "glint.tourDone";
const TOUR_KEY_WAIT_MS = 15000;
let tourCur = null;
let tourBegun = false;

function tourSteps() {
  const kb = quickBind();
  const length = fmtLen(quickSecs());
  const keys = kb ? comboText(kb) : "";
  const lib = () => { if (S.page !== "library") goPage("library"); };
  return [
    {
      before: lib,
      find: () => $("#btn-clip"),
      title: t("Save a clip"),
      text: kb
        ? t("{keys} saves the last {length} of your screen.", { length, keys })
        : t("This button saves the last {length} of your screen. Give it a key in Keybinds.", { length }),
      body: tourTryHtml,
      shown: tourTryWait,
    },
    {
      before: lib,
      find: () => $("#capmode-slot .cm-pill"),
      title: t("Capture mode"),
      body: () => `<div class="tour-opts" role="radiogroup" aria-label="${esc(t("Capture mode"))}">${tourRadio("game", t("Game capture"))}${tourRadio("desktop", t("Desktop capture"))}</div>
        <div class="tour-opts tour-opts-more">${tourTick("mic", t("Microphone"))}</div>`,
    },
    {
      before: lib,
      find: () => ["#btn-toggle", "#btn-shot"].map((id) => $(id)).filter((b) => b && !b.hidden),
      title: t("Pause and screenshot"),
      text: t("Pause stops clipping."),
      more: () => ($("#btn-shot").hidden ? "" : t("The camera takes a screenshot.")),
    },
    {
      before: lib,
      find: () => $('#side-main [data-page="library"]'),
      title: t("Library"),
      text: t("Clips and screenshots are saved here."),
      more: () => t("Folder: {folder}", { folder: S.settings.clips_dir }),
    },
    {
      before: lib,
      title: t("Tray"),
      text: S.settings.close_to_tray === false
        ? t("Closing the window quits Glint.")
        : t("Glint keeps clipping in the tray when you close the window."),
      body: () => `<div class="tour-opts">${tourTick("autostart", IS_LINUX ? t("Start when you sign in") : t("Start with Windows"))}</div>`,
    },
  ];
}

const tourTick = (key, label) => `<label class="check"><input type="checkbox" data-tour-set="${esc(key)}"${S.settings[key] ? " checked" : ""}><span>${esc(label)}</span></label>`;
const tourRadio = (mode, label) => `<label class="check"><input type="radio" name="tour-mode" data-tour-mode="${mode}"${(S.settings.capture_mode === "game") === (mode === "game") ? " checked" : ""}><span>${esc(label)}</span></label>`;

function tourTryHtml() {
  const c = tourCur;
  const kb = quickBind();
  const saveButton = kb ? "" : `<button class="btn sm" data-tour="clip">${esc(t("Save a clip"))}</button>`;
  const said = {
    wait: kb ? `<span class="tour-wait">${esc(t("Waiting for {keys}", { keys: comboText(kb) }))}</span>` : saveButton,
    late: `<span>${esc(t("No key press yet. Try holding Fn, or pick another key."))}</span><button class="btn sm" data-tour="keys">${esc(t("Change the key"))}</button>`,
    saved: `<b class="tour-ok">${esc(t("Clip saved"))}</b>`,
    failed: `<span class="tour-bad">${esc(t("That did not work: {why}", { why: t(c.why) }))}</span>${saveButton}`,
  };
  return `<div class="tour-try" role="status">${said[c.tried]}</div>`;
}

function tourTried(state, why = "") {
  const c = tourCur;
  if (!c || c.tried === "saved") return;
  clearTimeout(c.tryTimer);
  Object.assign(c, { tried: state, why });
  const box = $(".tour-try", c.card);
  if (!box) return;
  box.outerHTML = tourTryHtml();
  tourLayout();
}

function tourTryWait() {
  const c = tourCur;
  clearTimeout(c.tryTimer);
  if (c.tried === "wait" && quickBind()) c.tryTimer = setTimeout(() => tourTried("late"), TOUR_KEY_WAIT_MS);
}

function tourSaved(id) {
  const isClip = () => S.clips.some((x) => x.id === id && x.kind === "clip");
  let looks = 0;
  const look = () => { if (isClip()) tourTried("saved"); else if (tourCur && ++looks < 50) setTimeout(look, 100); };
  if (id) look();
}

function tourPlace(r, cw, ch, vw, vh, sideFirst) {
  const gap = 14, pad = 12;
  const fits = {
    bottom: r.bottom + gap + ch <= vh - pad,
    top: r.top - gap - ch >= pad,
    right: r.right + gap + cw <= vw - pad,
    left: r.left - gap - cw >= pad,
  };
  const order = sideFirst ? ["right", "left", "bottom", "top"] : ["bottom", "top", "right", "left"];
  const side = order.find((s) => fits[s]) || "bottom";
  const clampTo = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  let x, y;
  if (side === "bottom" || side === "top") {
    x = r.left + r.width / 2 - cw / 2;
    y = side === "bottom" ? r.bottom + gap : r.top - gap - ch;
  } else {
    x = side === "right" ? r.right + gap : r.left - gap - cw;
    y = r.top + r.height / 2 - ch / 2;
  }
  return { side, x: clampTo(x, pad, Math.max(pad, vw - cw - pad)), y: clampTo(y, pad, Math.max(pad, vh - ch - pad)) };
}

function tourAround(els) {
  const all = els.map((el) => el.getBoundingClientRect());
  if (!all.length) return null;
  const left = Math.min(...all.map((r) => r.left)), top = Math.min(...all.map((r) => r.top));
  const right = Math.max(...all.map((r) => r.right)), bottom = Math.max(...all.map((r) => r.bottom));
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

const TOUR_GAP = 2;

function tourCorner(els) {
  const radii = els.map((el) => parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0);
  return Math.max(...radii) + TOUR_GAP;
}

function tourLayout() {
  const c = tourCur;
  if (!c) return;
  const step = c.steps[c.i];
  const els = [step.find?.()].flat().filter((el) => el?.isConnected);
  const vw = window.innerWidth, vh = window.innerHeight;
  const cw = c.card.offsetWidth, ch = c.card.offsetHeight;
  const r = tourAround(els);
  if (!r || (!r.width && !r.height)) {
    c.root.classList.add("tour-mid");
    c.hole.hidden = true;
    c.card.style.left = `${Math.round((vw - cw) / 2)}px`;
    c.card.style.top = `${Math.round((vh - ch) / 2)}px`;
    return;
  }
  c.root.classList.remove("tour-mid");
  const m = TOUR_GAP;
  c.hole.hidden = false;
  c.hole.style.left = `${r.left - m}px`;
  c.hole.style.top = `${r.top - m}px`;
  c.hole.style.width = `${r.width + m * 2}px`;
  c.hole.style.height = `${r.height + m * 2}px`;
  c.hole.style.borderRadius = `${tourCorner(els)}px`;
  const box = { left: r.left - m, top: r.top - m, right: r.right + m, bottom: r.bottom + m, width: r.width + m * 2, height: r.height + m * 2 };
  const at = tourPlace(box, cw, ch, vw, vh, !!els[0].closest(".side"));
  c.card.style.left = `${Math.round(at.x)}px`;
  c.card.style.top = `${Math.round(at.y)}px`;
}

function tourShow(i) {
  const c = tourCur;
  if (!c) return;
  c.i = Math.max(0, Math.min(c.steps.length - 1, i));
  const step = c.steps[c.i];
  try { step.before?.(); } catch {}
  const last = c.i === c.steps.length - 1;
  c.card.innerHTML = `
    <div class="tour-count">${esc(t("{n} of {total}", { n: c.i + 1, total: c.steps.length }))}</div>
    <h3 id="tour-title">${esc(step.title)}</h3>
    ${[step.text, step.more?.()].filter(Boolean).map((line) => `<p>${esc(line)}</p>`).join("")}
    ${step.body?.() || ""}
    <div class="tour-row">
      ${last ? "" : `<button class="tour-skip" data-tour="skip">${esc(t("Skip the tour"))}</button>`}
      <span class="sp"></span>
      ${c.i ? `<button class="btn sm" data-tour="back">${esc(t("Back"))}</button>` : ""}
      <button class="btn sm primary" data-tour="next">${esc(last ? t("Finish") : t("Next"))}</button>
    </div>`;
  tourLayout();
  $('[data-tour="next"]', c.card).focus({ preventScroll: true });
  step.shown?.();
}

function tourStart() {
  if (tourCur || typeof S === "undefined" || !S.settings || tourBusy()) return false;
  if (!$("#menu").hidden) closeMenu();
  const root = document.createElement("div");
  root.className = "tour";
  root.innerHTML = `<div class="tour-hole" hidden></div><div class="tour-card" role="dialog" aria-modal="true" aria-labelledby="tour-title"></div>`;
  const c = (tourCur = { root, hole: root.firstChild, card: root.lastChild, steps: [], i: 0, back: document.activeElement, page: S.page, cat: S.setCat, tried: "wait", why: "", off: [] });
  c.steps = tourSteps().filter((s) => { if (!s.find) return true; try { s.before?.(); return [s.find()].flat().some(Boolean); } catch { return false; } });
  root.addEventListener("click", (e) => {
    const b = e.target.closest("[data-tour]");
    e.stopPropagation();
    if (!b) return;
    if (b.dataset.tour === "skip") return tourEnd();
    if (b.dataset.tour === "back") return tourShow(c.i - 1);
    if (b.dataset.tour === "clip") return invoke("clip_now", { seconds: quickSecs() }).catch((why) => tourTried("failed", String(why)));
    if (b.dataset.tour === "keys") { tourEnd(); return goPage("keybinds"); }
    return c.i === c.steps.length - 1 ? tourEnd() : tourShow(c.i + 1);
  });
  root.addEventListener("change", (e) => {
    e.stopPropagation();
    if (e.target.dataset?.tourMode) return capModeSet(e.target.dataset.tourMode);
    const key = e.target.dataset?.tourSet;
    if (!key) return;
    S.settings[key] = e.target.checked;
    saveSettings(true);
  });
  for (const ev of ["pointerdown", "mousedown", "contextmenu", "dblclick", "wheel"]) root.addEventListener(ev, (e) => { e.stopPropagation(); if (ev === "contextmenu") e.preventDefault(); });
  c.onKey = (e) => {
    const bind = S.settings?.keybinds?.some((k) => k.key && k.key === e.code);
    if (bind) return;
    e.stopImmediatePropagation();
    if (e.code === "Tab") {
      const f = $$("input:not([type=radio]), input[type=radio]:checked, button", c.card);
      const at = f.indexOf(document.activeElement);
      e.preventDefault();
      f[(at + (e.shiftKey ? -1 : 1) + f.length) % f.length]?.focus();
      return;
    }
    if (e.code === "Escape") { e.preventDefault(); return tourEnd(); }
    if (e.code === "ArrowRight") { e.preventDefault(); return c.i === c.steps.length - 1 ? undefined : tourShow(c.i + 1); }
    if (e.code === "ArrowLeft") { e.preventDefault(); return tourShow(c.i - 1); }
    if (e.code === "Enter" || e.code === "Space" || e.code === "NumpadEnter") return;
    if (document.activeElement?.dataset.tourMode && /^Arrow(Up|Down)$/.test(e.code)) return;
    e.preventDefault();
  };
  window.addEventListener("keydown", c.onKey, true);
  c.onResize = () => tourLayout();
  window.addEventListener("resize", c.onResize);
  c.timer = setInterval(tourLayout, 250);
  const hear = (event, act) => T.event.listen(event, ({ payload } = {}) => { if (tourCur === c) act(payload); }).then((off) => (tourCur === c ? c.off.push(off) : off()));
  hear("clips-changed", tourSaved);
  hear("clip-failed", (why) => tourTried("failed", String(why)));
  document.body.appendChild(root);
  tourShow(0);
  return true;
}

function tourEnd() {
  const c = tourCur;
  if (!c) return;
  tourCur = null;
  clearInterval(c.timer);
  clearTimeout(c.tryTimer);
  c.off.forEach((off) => off());
  window.removeEventListener("keydown", c.onKey, true);
  window.removeEventListener("resize", c.onResize);
  c.root.remove();
  try { localStorage.setItem(TOUR_KEY, "1"); } catch {}
  if (c.page && S.page !== c.page) goPage(c.page, c.cat || "");
  if (c.back && c.back.isConnected && c.back !== document.body) c.back.focus?.({ preventScroll: true });
}

function tourBusy() {
  return !$("#modal").hidden || !$("#confirm").hidden || !!document.querySelector(".wn-dlg, .bug-dlg") || !!document.fullscreenElement;
}

function tourDecide(done, prevSeen, automated) {
  return !done && prevSeen === "" && !automated;
}

function tourStartup() {
  if (tourBegun || typeof wnPrevSeen === "undefined") return;
  tourBegun = true;
  let done = true;
  try { done = localStorage.getItem(TOUR_KEY) === "1"; } catch { return; }
  const forced = /[?&]tour\b/.test(location.search);
  if (!tourDecide(done, wnPrevSeen, navigator.webdriver && !forced)) return;
  let tries = 0;
  const go = () => {
    if (tourCur) return;
    if (tourBusy() || !S.settings) { if (++tries < 120) setTimeout(go, 1000); return; }
    tourStart();
  };
  setTimeout(go, 700);
}

if (typeof wnStarted !== "undefined" && wnStarted) tourStartup();
