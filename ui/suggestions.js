"use strict";

const SG_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.200 17h5.600M10 20h4"/><path d="M8.900 14.200a5.800 5.800 0 1 1 6.200 0c-.6.4-.9 1-.9 1.600V17H9.800v-1.200c0-.6-.3-1.200-.9-1.600z"/></svg>';
const SG_X = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
const SG_MIN = 10;
const SG_MAX = 4000;
const SG_NAME_MAX = 100;
const SG_SHOTS = 3;
const SG_SHOT_BYTES = 1024 * 1024;
const SG_SHOT_SIDE = 2560;
const SG_INTRO_KEY = "glint.suggestIntro";

const sgEmpty = () => ({ text: "", name: "", shots: [] });
let sgDraft = sgEmpty();
let sgCur = null;
let sgOpening = false;
let sgSending = false;
let sgAdding = false;
let sgIntroEl = null;
let sgBegun = false;

const sgReady = (text) => { const n = String(text ?? "").trim().length; return n >= SG_MIN && n <= SG_MAX; };

function sgPreview(draft, info) {
  const name = draft.name.trim();
  const lines = [`Suggestion · Glint ${info.version}`, "", draft.text.trim() || "…", ""];
  if (name) lines.push(`Name for credit: ${name}`);
  if (draft.shots.length) lines.push(`Screenshots: ${draft.shots.length}`);
  lines.push(`Glint: ${info.version} · language ${info.language}`);
  return lines.join("\n");
}

function sgErrText(msg) {
  const m = String(msg ?? "");
  if (m.startsWith("Could not reach Discord")) return t("Could not reach Discord. Check the internet connection and try again.");
  if (/HTTP 429|^Discord is busy/.test(m)) return t("Discord is busy right now. Try again in a minute.");
  if (m.startsWith("Wait a moment")) return t("Wait a moment before sending another suggestion.");
  return t(m);
}

async function sgShrink(file) {
  const pic = await createImageBitmap(file);
  try {
    let scale = Math.min(1, SG_SHOT_SIDE / Math.max(pic.width, pic.height));
    for (; scale > 0.05; scale *= 0.7) {
      const cv = document.createElement("canvas");
      cv.width = Math.max(1, Math.round(pic.width * scale));
      cv.height = Math.max(1, Math.round(pic.height * scale));
      const ctx = cv.getContext("2d");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, cv.width, cv.height);
      ctx.drawImage(pic, 0, 0, cv.width, cv.height);
      for (const q of [0.92, 0.8, 0.65]) {
        const url = cv.toDataURL("image/jpeg", q);
        if ((url.length - url.indexOf(",")) * 0.75 <= SG_SHOT_BYTES) return url;
      }
    }
  } finally { pic.close(); }
  throw new Error("too big");
}

async function sgAdd(files) {
  const dlg = sgCur;
  const list = [...files].filter((f) => f.type.startsWith("image/"));
  if (!dlg || dlg.mode !== "form" || sgSending || sgAdding) return;
  let msg = list.length < files.length ? t("Only pictures can be added.") : "";
  sgAdding = true;
  sgSync(dlg);
  for (const f of list) {
    if (sgDraft.shots.length >= SG_SHOTS) { msg = t("You can add up to {n} screenshots.", { n: SG_SHOTS }); break; }
    try { sgDraft.shots.push(await sgShrink(f)); } catch { msg = t("That picture could not be opened."); }
  }
  sgAdding = false;
  if (sgCur && sgCur.mode === "form") { sgShots(sgCur); sgShowErr(sgCur, msg); sgSync(sgCur); }
}

function sgRender() {
  const slot = document.getElementById("sg-slot");
  if (!slot) return;
  let btn = slot.querySelector(".sg-btn");
  if (!btn) {
    slot.innerHTML = `<button type="button" class="btn bug-btn sg-btn" aria-haspopup="dialog" aria-expanded="false">${SG_ICON}</button>`;
    btn = slot.firstElementChild;
    btn.addEventListener("click", sgOpen);
  }
  const tip = t("Suggest an idea");
  if (btn.title !== tip) { btn.title = tip; btn.setAttribute("aria-label", tip); }
  btn.setAttribute("aria-expanded", String(!!sgCur));
}

async function sgOpen() {
  if (sgCur || sgOpening || document.querySelector(".bug-dlg")) return;
  sgOpening = true;
  let info;
  try { info = await invoke("feedback_info"); } catch (e) { fail(e); return; } finally { sgOpening = false; }
  if (sgCur || document.querySelector(".bug-dlg")) return;
  sgIntroDone();
  const root = document.createElement("div");
  root.className = "bug-dlg sg-dlg";
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  root.setAttribute("aria-labelledby", "sg-title");
  root.innerHTML = `<div class="bug-box"><div class="bug-head sg-head">${SG_ICON}<h2 id="sg-title">${esc(t("Suggest an idea"))}</h2></div><div class="bug-main"></div></div>`;
  const dlg = { root, info, mode: "form", downOnBack: false };

  dlg.onKey = (e) => {
    if (e.isComposing) return;
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); sgClose(); }
    else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.stopPropagation(); sgSend(); }
  };
  dlg.onFocus = (e) => { if (sgCur === dlg && !root.contains(e.target)) sgFocusFirst(dlg); };
  window.addEventListener("keydown", dlg.onKey, true);
  document.addEventListener("focusin", dlg.onFocus, true);

  root.addEventListener("keydown", (e) => {
    if (e.key !== "Tab") return;
    e.preventDefault();
    const list = bugFocusables(root);
    const next = bugCycle(list.indexOf(document.activeElement), list.length, e.shiftKey);
    if (next >= 0) list[next].focus();
  });
  root.addEventListener("mousedown", (e) => { dlg.downOnBack = e.target === root; });
  root.addEventListener("click", (e) => {
    if (e.target === root) {
      if (dlg.downOnBack && !(dlg.mode === "form" && (sgDraft.text.trim() || sgDraft.shots.length))) sgClose();
      return;
    }
    const b = e.target.closest("[data-sg]");
    if (!b || b.disabled) return;
    if (b.dataset.sg === "send") sgSend();
    else if (b.dataset.sg === "add") root.querySelector(".sg-file").click();
    else if (b.dataset.sg === "remove") { sgDraft.shots.splice(+b.dataset.i, 1); sgShots(dlg); sgShowErr(dlg, ""); sgSync(dlg); root.querySelector(".sg-add").focus({ preventScroll: true }); }
    else sgClose();
  });
  root.addEventListener("input", (e) => {
    if (e.target.matches(".sg-text")) sgDraft.text = e.target.value;
    else if (e.target.matches(".sg-name")) sgDraft.name = e.target.value;
    else return;
    sgSync(dlg);
  });
  root.addEventListener("change", (e) => {
    if (!e.target.matches(".sg-file")) return;
    const files = [...e.target.files];
    e.target.value = "";
    sgAdd(files);
  });
  root.addEventListener("paste", (e) => {
    const files = [...(e.clipboardData?.files || [])];
    if (files.length) { e.preventDefault(); sgAdd(files); }
  });
  root.addEventListener("dragover", (e) => { e.preventDefault(); e.stopPropagation(); });
  root.addEventListener("drop", (e) => { e.preventDefault(); e.stopPropagation(); if (e.dataTransfer?.files.length) sgAdd(e.dataTransfer.files); });

  const fs = document.fullscreenElement;
  (fs && !(fs instanceof HTMLMediaElement) ? fs : document.body).appendChild(root);
  sgCur = dlg;
  sgShow(dlg);
  sgRender();
}

function sgClose() {
  const dlg = sgCur;
  if (!dlg) return;
  sgCur = null;
  window.removeEventListener("keydown", dlg.onKey, true);
  document.removeEventListener("focusin", dlg.onFocus, true);
  dlg.root.remove();
  sgRender();
  if (!document.fullscreenElement) document.querySelector("#sg-slot .sg-btn")?.focus({ preventScroll: true });
}

function sgFocusFirst(dlg) {
  dlg.root.querySelector(dlg.mode === "form" ? ".sg-text" : '[data-sg="close"]')?.focus({ preventScroll: true });
}

function sgShow(dlg) {
  const main = dlg.root.querySelector(".bug-main");
  if (dlg.mode === "done") {
    main.innerHTML = `<div class="bug-done sg-done">${SG_ICON}<p>${esc(t("Thanks for your idea!"))}</p></div>
      <div class="bug-row"><button type="button" class="btn primary" data-sg="close">${esc(t("Close"))}</button></div>`;
  } else {
    main.innerHTML = `<p class="bug-sub">${esc(t("Your idea goes to the Glint developers on Discord. Nothing is sent until you press Send."))}</p>
      <label class="bug-lab" for="sg-text">${esc(t("Your idea"))}</label>
      <textarea id="sg-text" class="field bug-text sg-text" rows="6" maxlength="${SG_MAX}" spellcheck="true"></textarea>
      <div class="bug-meta"><span class="bug-hint sg-hint"></span><span class="bug-count sg-count"></span></div>
      <label class="bug-lab" for="sg-name">${esc(t("Your name (optional)"))}</label>
      <input id="sg-name" class="field bug-contact sg-name" type="text" maxlength="${SG_NAME_MAX}" spellcheck="false" autocomplete="off" aria-describedby="sg-credit">
      <p class="sg-note" id="sg-credit">${esc(t("We use it to credit you if your idea is added."))}</p>
      <div class="bug-lab">${esc(t("Screenshots (optional, up to {n})", { n: SG_SHOTS }))}</div>
      <div class="sg-shots"><div class="sg-list"></div><button type="button" class="btn sg-add" data-sg="add">${esc(t("Add screenshots"))}</button><span class="sg-paste">${esc(t("or press Ctrl+V to paste one"))}</span></div>
      <input class="sg-file" type="file" accept="image/*" multiple hidden>
      <details class="bug-sent sg-sent"><summary>${esc(t("Included data"))}</summary>
        <pre class="bug-pre sg-preview" tabindex="0"></pre>
      </details>
      <div class="bug-err" role="alert" hidden></div>
      <div class="bug-row"><button type="button" class="btn" data-sg="cancel">${esc(t("Cancel"))}</button><button type="button" class="btn primary bug-send sg-send" data-sg="send"></button></div>`;
    dlg.root.querySelector(".sg-text").value = sgDraft.text;
    dlg.root.querySelector(".sg-name").value = sgDraft.name;
    dlg.sendKey = "";
    sgShots(dlg);
    sgSync(dlg);
  }
  sgFocusFirst(dlg);
}

function sgShots(dlg) {
  dlg.root.querySelector(".sg-list").innerHTML = sgDraft.shots.map((src, i) => {
    const tip = esc(t("Remove screenshot {n}", { n: i + 1 }));
    return `<div class="sg-shot"><img src="${src}" alt="${esc(t("Screenshot {n}", { n: i + 1 }))}"><button type="button" class="sg-del" data-sg="remove" data-i="${i}" title="${tip}" aria-label="${tip}">${SG_X}</button></div>`;
  }).join("");
}

function sgSync(dlg) {
  if (dlg.mode !== "form") return;
  const r = dlg.root, n = sgDraft.text.length, ready = sgReady(sgDraft.text), busy = sgSending || sgAdding;
  const count = r.querySelector(".sg-count");
  count.textContent = `${n} / ${SG_MAX}`;
  count.classList.toggle("bug-near", n > SG_MAX - 200);
  r.querySelector(".sg-hint").textContent = ready || !n ? "" : t("Write a few more words");
  r.querySelector(".sg-preview").textContent = sgPreview(sgDraft, dlg.info);
  for (const el of r.querySelectorAll(".sg-text, .sg-name")) el.readOnly = sgSending;
  for (const el of r.querySelectorAll(".sg-del")) el.disabled = busy;
  r.querySelector(".sg-add").disabled = busy || sgDraft.shots.length >= SG_SHOTS;
  const send = r.querySelector(".sg-send");
  send.disabled = busy || !ready;
  const key = sgSending ? "sending" : "send";
  if (dlg.sendKey !== key) {
    dlg.sendKey = key;
    send.innerHTML = sgSending ? `<i class="bug-spin" aria-hidden="true"></i>${esc(t("Sending"))}` : esc(t("Send"));
  }
}

function sgShowErr(dlg, msg) {
  const el = dlg.root.querySelector(".bug-err");
  el.textContent = msg;
  el.hidden = !msg;
}

async function sgSend() {
  const dlg = sgCur;
  if (!dlg || dlg.mode !== "form" || sgSending || sgAdding || !sgReady(sgDraft.text)) return;
  sgSending = true;
  sgShowErr(dlg, "");
  sgSync(dlg);
  let error = null;
  try { await invoke("send_suggestion", { text: sgDraft.text.trim(), name: sgDraft.name.trim(), shots: sgDraft.shots }); } catch (e) { error = sgErrText(e?.message ?? e); }
  sgSending = false;
  if (error === null) sgDraft = sgEmpty();
  if (!sgCur) { flash(error ?? t("Thanks for your idea!"), error !== null); return; }
  if (error === null) { sgCur.mode = "done"; sgShow(sgCur); return; }
  sgShowErr(sgCur, error);
  sgSync(sgCur);
  if (!sgCur.root.contains(document.activeElement)) sgCur.root.querySelector(".sg-send").focus({ preventScroll: true });
}

function sgIntroPlace() {
  const r = document.querySelector("#sg-slot .sg-btn")?.getBoundingClientRect();
  if (!r || !sgIntroEl) return;
  const left = Math.max(8, Math.min(r.left - 16, window.innerWidth - sgIntroEl.offsetWidth - 8));
  sgIntroEl.style.top = `${Math.round(r.bottom + 10)}px`;
  sgIntroEl.style.left = `${Math.round(left)}px`;
  sgIntroEl.style.setProperty("--tip", `${Math.round(r.left + r.width / 2 - left)}px`);
}

function sgIntroDone() {
  try { localStorage.setItem(SG_INTRO_KEY, "1"); } catch {}
  if (!sgIntroEl) return;
  window.removeEventListener("resize", sgIntroPlace);
  sgIntroEl.remove();
  sgIntroEl = null;
}

function sgIntroShow() {
  if (sgIntroEl) return;
  const el = document.createElement("div");
  el.className = "sg-intro";
  el.setAttribute("role", "region");
  el.setAttribute("aria-label", t("Suggest an idea"));
  el.innerHTML = `<p>${esc(t("This is a new Suggestions button. We are always looking to appeal to our userbase and improve Glint as much as possible. If you have any ideas, please submit them here."))}</p>
    <div class="bug-row"><button type="button" class="btn sm" data-sg-intro="later">${esc(t("Not now"))}</button><button type="button" class="btn sm primary" data-sg-intro="open">${esc(t("Suggest an idea"))}</button></div>`;
  el.addEventListener("click", (e) => {
    const act = e.target.closest("[data-sg-intro]")?.dataset.sgIntro;
    if (act === "later") sgIntroDone();
    else if (act === "open") sgOpen();
  });
  document.body.append(el);
  sgIntroEl = el;
  sgIntroPlace();
  window.addEventListener("resize", sgIntroPlace);
}

function sgStartup() {
  if (sgBegun || typeof wnPrevSeen === "undefined") return;
  sgBegun = true;
  try {
    if (localStorage.getItem(SG_INTRO_KEY)) return;
    if (!wnPrevSeen) { localStorage.setItem(SG_INTRO_KEY, "1"); return; }
  } catch { return; }
  const go = () => {
    if (sgCur || tourCur || tourBusy()) { setTimeout(go, 1000); return; }
    let done = null;
    try { done = localStorage.getItem(SG_INTRO_KEY); } catch {}
    if (!done) sgIntroShow();
  };
  setTimeout(go, 700);
}

sgRender();
