"use strict";

const WS_KEY = "glint.ws";
const WS_TOP = 46;
const WS_PLAYER_MIN = 200;
const WS_TL_MIN = 148;

function wsLoad() {
  try {
    const o = JSON.parse(localStorage.getItem(WS_KEY) || "{}");
    return o && typeof o === "object" && !Array.isArray(o) ? o : {};
  } catch { return {}; }
}
function wsSave(o) { try { localStorage.setItem(WS_KEY, JSON.stringify(o)); } catch {} }

function wsBounds(w, h) {
  return {
    pool: [180, Math.max(180, Math.min(480, w * 0.24))],
    insp: [280, Math.max(280, w * 0.40)],
    tl: [WS_TL_MIN, Math.max(WS_TL_MIN, h - WS_TOP - WS_PLAYER_MIN)],
  };
}
const wsClamp = (v, [lo, hi]) => Math.round(Math.min(hi, Math.max(lo, v)));
function wsTlFit(root) {
  const area = root.querySelector(".e-tl");
  if (!area) return 0;
  let h = 0;
  for (const ch of area.children) h += ch.classList.contains("tl-body") ? ch.scrollHeight : ch.getBoundingClientRect().height;
  return Math.ceil(h + (area.offsetHeight - area.clientHeight) + 1);
}

function wsSecKey(sec) {
  const own = [...sec.classList].filter((c) => c.startsWith("e-") && c !== "e-sec").sort().join(".");
  if (own) return own;
  const head = sec.firstElementChild;
  return head && head.classList.contains("e-title") ? `t:${head.textContent.trim().slice(0, 40)}` : "";
}

const WS_TABS = [
  ["clip", "Clip", '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 9h18M7 5v4M11 5v4M15 5v4"/></svg>'],
  ["color", "Color", '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M12 3.5v17M12 3.5a8.5 8.5 0 0 1 0 17"/></svg>'],
  ["fx", "Effects", '<svg viewBox="0 0 24 24"><path d="M12 3l1.9 5.6L19.5 10.5l-5.6 1.9L12 18l-1.9-5.6L4.5 10.5l5.6-1.9zM18.5 15.5l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z"/></svg>'],
  ["sound", "Sound", '<svg viewBox="0 0 24 24"><path d="M4 9.5h4l5-4v13l-5-4H4zM16.5 9a4 4 0 0 1 0 6M19 6.5a7.5 7.5 0 0 1 0 11"/></svg>'],
  ["overlays", "Overlays", '<svg viewBox="0 0 24 24"><path d="M5 6h14M12 6v12M8.5 18h7"/></svg>'],
  ["export", "Export", '<svg viewBox="0 0 24 24"><path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19h14"/></svg>'],
];
const WS_FX_CATS = [
  ["shake", "M3 12h2l2-6 3 12 3-12 3 12 2-6h3", "Shake"],
  ["glow", "M3.5 5.5h17v13h-17zM7 9l2 2M17 9l-2 2M7 15l2-2M17 15l-2-2", "Impact glow"],
  ["vel", "M3.5 17a8.5 8.5 0 0 1 17 0M12 17l4.5-5.5", "Velocity"],
  ["adj", "M12 3.5a8.5 8.5 0 1 0 0 17zM12 3.5a8.5 8.5 0 0 1 0 17M12 7v10", "Color adjustment"],
  ["xf", "M3 7h5l8 10h5M3 17h5l8-10h5", "Transitions"],
  ["plug", "M9 3v5M15 3v5M6 8h12v4a6 6 0 0 1-12 0zM12 18v3", "Plugins"],
];
function wsFxCat(el) {
  if (!el.classList?.contains("e-sec")) return "";
  for (const [k] of WS_FX_CATS) if (el.classList.contains(`e-fx-${k}`)) return k;
  return el.classList.contains("e-fx") || (el.classList.contains("e-plug") && el.dataset.tab === "fx") ? "plug" : "";
}
const WS_SEC_TAB = { "e-fx-cats": "fx", "e-speed-sec": "clip", "e-zoom": "clip", "e-cv": "clip", "e-fade": "clip", "e-fx": "fx", "e-color": "color", "e-ov": "overlays", "e-export": "export", "e-draft-note": "export" };
function wsTabOf(el) {
  for (const c of el.classList) if (WS_SEC_TAB[c]) return WS_SEC_TAB[c];
  if (el.classList.contains("e-plug") && ["clip", "color", "fx", "overlays"].includes(el.dataset.tab)) return el.dataset.tab;
  return el.classList.contains("e-sec") ? "clip" : "";
}
function wsTabsMount(root, pane) {
  const strip = document.createElement("div");
  strip.className = "ws-tabs";
  strip.setAttribute("role", "tablist");
  strip.setAttribute("aria-label", t("Edit panel"));
  const head = pane.querySelector(":scope > .e-head");
  pane.insertBefore(strip, head ? head.nextSibling : pane.firstChild);
  let cur = wsLoad().tab || "clip";
  let sig = "";
  const cats = document.createElement("div");
  cats.className = "e-fx-cats";
  cats.setAttribute("role", "tablist");
  cats.setAttribute("aria-label", t("Effects"));
  let fxCur = WS_FX_CATS.some(([k]) => k === wsLoad().fxCat) ? wsLoad().fxCat : "shake", fxSig = "";
  const paintCats = () => {
    const secs = [...pane.children].filter((el) => wsFxCat(el));
    if (!secs.length) { if (cats.parentElement) cats.remove(); return; }
    if (cats.nextElementSibling !== secs[0]) pane.insertBefore(cats, secs[0]);
    const have = WS_FX_CATS.filter(([k]) => secs.some((el) => wsFxCat(el) === k));
    if (!have.some(([k]) => k === fxCur)) fxCur = have[0][0];
    const s = have.map(([k]) => k).join(",");
    if (s !== fxSig) {
      fxSig = s;
      cats.innerHTML = have.map(([k, d, label]) => `<button type="button" role="tab" class="ws-fxcat" data-ws-fx="${k}" title="${esc(t(label))}" aria-label="${esc(t(label))}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg></button>`).join("") + '<span class="ws-fxcat-name" aria-hidden="true"></span>';
    }
    for (const b of cats.querySelectorAll("[data-ws-fx]")) {
      const on = b.dataset.wsFx === fxCur;
      b.setAttribute("aria-selected", String(on));
      b.tabIndex = on ? 0 : -1;
      b.classList.toggle("on", on);
    }
    const name = cats.querySelector(".ws-fxcat-name"), lab = t(WS_FX_CATS.find(([k]) => k === fxCur)?.[2] || "");
    if (name && name.textContent !== lab) name.textContent = lab;
    for (const el of secs) el.classList.toggle("ws-sub-out", wsFxCat(el) !== fxCur);
  };
  const setCat = (k, focus) => {
    if (!WS_FX_CATS.some(([c]) => c === k)) return;
    if (k !== fxCur) {
      fxCur = k;
      const st = wsLoad();
      st.fxCat = k;
      wsSave(st);
      paintCats();
      (pane.closest(".v-side") || pane).scrollTop = 0;
    }
    if (focus) cats.querySelector(`[data-ws-fx="${k}"]`)?.focus();
  };
  root.__wsFxCat = setCat;
  cats.addEventListener("click", (e) => { const b = e.target.closest("[data-ws-fx]"); if (b) setCat(b.dataset.wsFx, false); });
  cats.addEventListener("keydown", (e) => {
    const list = [...cats.querySelectorAll("[data-ws-fx]")], i = list.findIndex((b) => b.dataset.wsFx === fxCur);
    let j = -1;
    if (e.key === "ArrowRight") j = (i + 1) % list.length;
    else if (e.key === "ArrowLeft") j = (i - 1 + list.length) % list.length;
    else if (e.key === "Home") j = 0;
    else if (e.key === "End") j = list.length - 1;
    if (j < 0) return;
    e.preventDefault();
    e.stopPropagation();
    setCat(list[j].dataset.wsFx, true);
  });
  const present = () => {
    const have = new Set();
    for (const el of pane.children) { const k = wsTabOf(el); if (k && el.classList.contains("e-sec")) have.add(k); }
    return WS_TABS.filter(([k]) => have.has(k));
  };
  const paint = () => {
    const tabs = present();
    if (!tabs.some(([k]) => k === cur)) cur = tabs[0]?.[0] || "clip";
    const s = tabs.map(([k]) => k).join(",");
    if (s !== sig) {
      sig = s;
      strip.innerHTML = tabs.map(([k, label, icon]) => `<button type="button" role="tab" class="ws-tab" data-ws-tab="${k}" id="ws-tab-${k}" title="${esc(t(label))}">${icon}<span>${esc(t(label))}</span></button>`).join("");
    }
    for (const b of strip.querySelectorAll("[data-ws-tab]")) {
      const on = b.dataset.wsTab === cur;
      b.setAttribute("aria-selected", String(on));
      b.tabIndex = on ? 0 : -1;
      b.classList.toggle("on", on);
    }
    pane.dataset.wsTab = cur;
    paintCats();
    for (const el of pane.children) {
      const k = wsTabOf(el);
      if (!k) continue;
      el.classList.toggle("ws-out", k !== cur && !el.classList.contains("e-export"));
      if (el.classList.contains("e-sec")) { el.setAttribute("role", "tabpanel"); el.setAttribute("aria-labelledby", `ws-tab-${k}`); }
      if (el.classList.contains("e-sec") && !el.__wsScroll) {
        el.__wsScroll = true;
        el.scrollIntoView = function (...a) { setTab(wsTabOf(this), false); return HTMLElement.prototype.scrollIntoView.apply(this, a); };
      }
    }
  };
  const setTab = (k, focus) => {
    if (!k || k === cur) { if (focus) strip.querySelector(`[data-ws-tab="${k}"]`)?.focus(); return; }
    cur = k;
    const st = wsLoad();
    st.tab = k;
    wsSave(st);
    paint();
    (pane.closest(".v-side") || pane).scrollTop = 0;
    if (focus) strip.querySelector(`[data-ws-tab="${k}"]`)?.focus();
  };
  root.__wsSetTab = setTab;
  strip.addEventListener("click", (e) => { const b = e.target.closest("[data-ws-tab]"); if (b) setTab(b.dataset.wsTab, false); });
  strip.addEventListener("keydown", (e) => {
    const list = [...strip.querySelectorAll("[data-ws-tab]")], i = list.findIndex((b) => b.dataset.wsTab === cur);
    let j = -1;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") j = (i + 1) % list.length;
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") j = (i - 1 + list.length) % list.length;
    else if (e.key === "Home") j = 0;
    else if (e.key === "End") j = list.length - 1;
    if (j < 0) return;
    e.preventDefault();
    e.stopPropagation();
    setTab(list[j].dataset.wsTab, true);
  });
  paint();
  new MutationObserver(paint).observe(pane, { childList: true });
  let ovHad = false;
  const watchOv = () => {
    const ov = pane.querySelector(":scope > .e-ov");
    if (!ov || ov.__wsWatch) return;
    ov.__wsWatch = true;
    new MutationObserver(() => {
      const has = !!ov.querySelector("input, select, textarea");
      if (has && !ovHad && !ov.contains(document.activeElement)) setTab("overlays", false);
      ovHad = has;
    }).observe(ov, { childList: true, subtree: true });
  };
  watchOv();
  new MutationObserver(watchOv).observe(pane, { childList: true });
}

function wsLibMount(root, lib) {
  if (!lib) return;
  if (wsLoad().noHint) root.classList.add("ws-no-hint");
  const head = lib.querySelector(".pj-head");
  if (!head || head.querySelector(".ws-hint-x")) return;
  const x = document.createElement("button");
  x.type = "button";
  x.className = "ws-hint-x";
  x.title = t("Hide this hint");
  x.setAttribute("aria-label", t("Hide this hint"));
  x.innerHTML = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>';
  head.appendChild(x);
  x.addEventListener("click", () => {
    root.classList.add("ws-no-hint");
    const st = wsLoad();
    st.noHint = true;
    wsSave(st);
  });
  const tip = () => { const h = head.querySelector(".pj-hint"); if (h && h.title !== h.textContent.trim()) h.title = h.textContent.trim(); };
  tip();
  new MutationObserver(tip).observe(head, { childList: true, subtree: true, characterData: true });
}

const WS_ICON_POOL ='<svg viewBox="0 0 24 24"><rect x="3" y="4.5" width="18" height="15" rx="2"/><path d="M9 4.5v15"/></svg>';
const WS_ICON_INSP = '<svg viewBox="0 0 24 24"><rect x="3" y="4.5" width="18" height="15" rx="2"/><path d="M15 4.5v15"/></svg>';

function wsSetName(nameEl, text) {
  nameEl.textContent = text;
  nameEl.title = `${text}\n${t("Double-click to rename")}`;
}

function wsEditName(nameEl, { rename, label = t("Clip name"), maxLength = 200 }) {
  if (nameEl.dataset.saving || nameEl.querySelector(".title-edit")) return;
  const oldName = nameEl.textContent;
  const input = document.createElement("input");
  Object.assign(input, { type: "text", className: "title-edit", value: oldName, spellcheck: false, autocomplete: "off", maxLength });
  input.setAttribute("aria-label", label);
  nameEl.classList.add("editing");
  nameEl.replaceChildren(input);
  input.focus();
  input.select();
  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    removalWatch.disconnect();
    document.removeEventListener("pointerdown", saveOnPressOutside, true);
    const newName = input.value.trim();
    const changed = save && newName && newName !== oldName;
    nameEl.classList.remove("editing");
    wsSetName(nameEl, changed ? newName : oldName);
    if (!changed) return;
    nameEl.dataset.saving = "1";
    try { wsSetName(nameEl, await rename(newName)); } catch (e) { wsSetName(nameEl, oldName); fail(e); } finally { delete nameEl.dataset.saving; }
  };
  // A click on the timeline or the picture does not take the focus from the field.
  const saveOnPressOutside = (e) => { if (!nameEl.contains(e.target)) finish(true); };
  document.addEventListener("pointerdown", saveOnPressOutside, true);
  const removalWatch = new MutationObserver(() => { if (!input.isConnected) finish(false); });
  removalWatch.observe(document.body, { childList: true, subtree: true });
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.isComposing) return;
    if (e.code === "Enter" || e.code === "NumpadEnter") { e.preventDefault(); finish(true); }
    else if (e.code === "Escape") { e.preventDefault(); finish(false); }
  });
  // Chromium sends blur while it removes a focused field, before the field is gone.
  input.addEventListener("blur", () => queueMicrotask(() => { if (input.isConnected && document.hasFocus()) finish(true); }));
}

function wsMount(root, opts = {}) {
  if (!root || root.querySelector(":scope > .ws-top")) return;
  const pool = root.querySelector(":scope > .pj-lib");
  const st = wsLoad();
  root.classList.add("ws");
  root.classList.toggle("ws-has-pool", !!pool);
  root.classList.toggle("ws-no-pool", !!st.noPool);
  root.classList.toggle("ws-no-insp", !!st.noInsp);
  for (const k of ["pool", "insp", "tl"]) if (Number.isFinite(st[k])) root.style.setProperty(`--ws-${k}`, `${st[k]}px`);

  const top = document.createElement("div");
  top.className = "ws-top";
  top.setAttribute("data-tauri-drag-region", "");
  const tog = (k, icon, label) => `<button type="button" class="e-ibtn ws-tog" data-ws-tog="${k}" title="${esc(label)}" aria-label="${esc(label)}">${icon}</button>`;
  top.innerHTML = `
    <div class="ws-left" data-tauri-drag-region>${pool ? tog("pool", WS_ICON_POOL, t("Show or hide the library")) : ""}</div>
    <div class="ws-name"${opts.rename ? "" : " data-tauri-drag-region"}></div>
    <div class="ws-right" data-tauri-drag-region>${tog("insp", WS_ICON_INSP, t("Show or hide the edit panel"))}</div>`;
  const left = top.querySelector(".ws-left"), right = top.querySelector(".ws-right"), name = top.querySelector(".ws-name");
  if (opts.rename) {
    wsSetName(name, opts.title || "");
    name.addEventListener("dblclick", () => wsEditName(name, opts));
  } else name.textContent = name.title = opts.title || "";
  const head = root.querySelector(".v-edit > .e-head");
  const moved = head ? [...head.querySelectorAll(":scope > button")] : [];
  for (const b of moved) left.appendChild(b);
  if (!moved.length) left.insertAdjacentHTML("beforeend", `<button class="btn sm" data-v="close">${esc(t("Close"))}</button>`);
  const wc = document.querySelector(".topbar .winctl");
  right.appendChild(wc.cloneNode(true));
  root.prepend(top);

  const gripTip = esc(t("Drag to resize. Double-click to reset."));
  const tlTip = esc(t("Drag to resize. Double-click to show every row."));
  for (const k of ["pool", "insp", "tl"]) {
    if (k === "pool" && !pool) continue;
    root.insertAdjacentHTML("beforeend", `<div class="ws-grip ws-grip-${k}" data-ws-grip="${k}" role="separator" aria-orientation="${k === "tl" ? "horizontal" : "vertical"}" title="${k === "tl" ? tlTip : gripTip}"></div>`);
  }

  const paintTogs = () => {
    for (const b of top.querySelectorAll("[data-ws-tog]")) {
      const off = root.classList.contains(`ws-no-${b.dataset.wsTog}`);
      b.classList.toggle("on", !off);
      b.setAttribute("aria-pressed", String(!off));
    }
  };
  paintTogs();
  const setPane = (k, off) => {
    root.classList.toggle(`ws-no-${k}`, off);
    const cur = wsLoad();
    cur[k === "pool" ? "noPool" : "noInsp"] = off;
    wsSave(cur);
    paintTogs();
  };
  top.addEventListener("click", (e) => {
    const b = e.target.closest("[data-ws-tog]");
    if (b) setPane(b.dataset.wsTog, !root.classList.contains(`ws-no-${b.dataset.wsTog}`));
  });
  if (pool) {
    const head = pool.querySelector(".pj-head");
    if (head && !head.querySelector(".ws-pool-hide")) {
      head.insertAdjacentHTML("beforeend", `<button type="button" class="ws-pool-hide" title="${esc(t("Hide the library"))}" aria-label="${esc(t("Hide the library"))}"><svg viewBox="0 0 24 24"><path d="M14 6l-6 6 6 6"/></svg></button>`);
      head.querySelector(".ws-pool-hide").addEventListener("click", () => setPane("pool", true));
    }
    root.insertAdjacentHTML("beforeend", `<button type="button" class="ws-pool-open" title="${esc(t("Show the library"))}"><svg viewBox="0 0 24 24"><path d="M10 6l6 6-6 6"/></svg><span>${esc(t("Library"))}</span></button>`);
    root.querySelector(":scope > .ws-pool-open").addEventListener("click", () => setPane("pool", false));
  }

  root.addEventListener("change", (e) => {
    if (!e.target.matches?.(".v-info .v-title")) return;
    wsSetName(name, e.target.value);
  });

  root.addEventListener("pointerdown", (e) => {
    const g = e.target.closest?.(".ws-grip");
    if (!g || e.button !== 0) return;
    e.preventDefault();
    const k = g.dataset.wsGrip;
    let v = null;
    const move = (ev) => {
      const r = root.getBoundingClientRect(), b = wsBounds(r.width, r.height);
      const raw = k === "pool" ? ev.clientX - r.left : k === "insp" ? r.right - ev.clientX : r.bottom - ev.clientY;
      v = wsClamp(raw, b[k]);
      root.style.setProperty(`--ws-${k}`, `${v}px`);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      root.classList.remove("ws-dragging");
      delete root.dataset.wsDrag;
      if (v === null) return;
      const cur = wsLoad();
      cur[k] = v;
      wsSave(cur);
    };
    root.classList.add("ws-dragging");
    root.dataset.wsDrag = k;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  });
  root.addEventListener("dblclick", (e) => {
    const g = e.target.closest?.(".ws-grip");
    if (!g) return;
    const k = g.dataset.wsGrip, cur = wsLoad();
    if (k === "tl") {
      const tlEl = root.querySelector(".e-tl"), fit = wsTlFit(root), r = root.getBoundingClientRect(), b = wsBounds(r.width, r.height);
      const now = Math.round(tlEl?.getBoundingClientRect().height || 0), want = wsClamp(fit, b.tl);
      const v = now < want - 2 ? want : Number.isFinite(cur.tlPrev) ? wsClamp(cur.tlPrev, b.tl) : null;
      if (now < want - 2) cur.tlPrev = now; else delete cur.tlPrev;
      if (v === null) { delete cur.tl; root.style.removeProperty("--ws-tl"); }
      else { cur.tl = v; root.style.setProperty("--ws-tl", `${v}px`); }
      wsSave(cur);
      return;
    }
    delete cur[k];
    wsSave(cur);
    root.style.removeProperty(`--ws-${k}`);
  });

  wsLibMount(root, pool);
  const pane = root.querySelector(".v-edit");
  if (!pane) return;
  const applyFolds = () => {
    const folds = wsLoad().fold || {};
    for (const sec of pane.querySelectorAll(":scope > .e-sec")) {
      const key = wsSecKey(sec);
      sec.classList.toggle("ws-fold", !!(key && folds[key]) && !sec.classList.contains("e-export") && !wsFxCat(sec));
    }
  };
  applyFolds();
  new MutationObserver(applyFolds).observe(pane, { childList: true });
  wsTabsMount(root, pane);
  pane.addEventListener("click", (e) => {
    const title = e.target.closest(".e-title");
    const sec = title?.parentElement;
    if (!sec || sec.parentElement !== pane || !sec.classList.contains("e-sec") || sec.firstElementChild !== title) return;
    if (sec.classList.contains("e-export") || wsFxCat(sec)) return;
    if (e.target.closest("button, input, select, textarea, label, a, [role='switch'], [contenteditable]") && e.target !== title) return;
    const key = wsSecKey(sec);
    const fold = !sec.classList.contains("ws-fold");
    sec.classList.toggle("ws-fold", fold);
    if (!key) return;
    const cur = wsLoad();
    cur.fold = cur.fold && typeof cur.fold === "object" ? cur.fold : {};
    if (fold) cur.fold[key] = true; else delete cur.fold[key];
    wsSave(cur);
    if (!fold) fitTab(sec);
  });
  const scroller = () => { let el = pane; while (el && el !== root && !/(auto|scroll)/.test(getComputedStyle(el).overflowY)) el = el.parentElement; return el && el !== root ? el : null; };
  function fitTab(keep) {
    const sc = scroller();
    if (!sc || !root.classList.contains("editing")) return;
    const open = [...pane.querySelectorAll(":scope > .e-sec")].filter((x) => x !== keep && x.offsetHeight > 0 && !x.classList.contains("ws-fold") && !x.classList.contains("e-export") && !wsFxCat(x) && x.firstElementChild?.classList.contains("e-title"));
    if (!keep && open.length) open.shift();
    let cur = null;
    while (sc.scrollHeight > sc.clientHeight + 1 && open.length) {
      const x = open.pop(), k = wsSecKey(x);
      x.classList.add("ws-fold");
      if (k) { cur = cur || wsLoad(); cur.fold = cur.fold && typeof cur.fold === "object" ? cur.fold : {}; cur.fold[k] = true; }
    }
    if (cur) wsSave(cur);
  }
  new MutationObserver(() => requestAnimationFrame(() => fitTab(null))).observe(pane, { attributes: true, attributeFilter: ["data-ws-tab"] });
  setTimeout(() => fitTab(null), 600);
  root.__wsOpenSec = (sec) => {
    if (sec && sec.parentElement === pane && wsFxCat(sec)) { root.__wsFxCat?.(wsFxCat(sec), false); return; }
    if (!sec || sec.parentElement !== pane || !sec.classList.contains("ws-fold")) return;
    sec.querySelector(":scope > .e-title")?.click();
  };
}
