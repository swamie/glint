"use strict";

const MP = { pics: {}, fails: {}, at: 0, busy: false, pop: null, popFor: null };
const MP_FRESH_MS = 30000;
const MP_PIC_WIDTH = 320;

const mpMons = () => (typeof S !== "undefined" && Array.isArray(S.monitors) ? S.monitors : []);

function mpLayout(mons, boxW, boxH, pad = 6, gap = 2) {
  const list = (mons || []).filter((m) => m && m.width > 0 && m.height > 0);
  if (!list.length) return { scale: 0, rects: [] };
  const x0 = Math.min(...list.map((m) => m.x || 0)), y0 = Math.min(...list.map((m) => m.y || 0));
  const x1 = Math.max(...list.map((m) => (m.x || 0) + m.width)), y1 = Math.max(...list.map((m) => (m.y || 0) + m.height));
  const bw = x1 - x0, bh = y1 - y0;
  const scale = Math.max(0, Math.min((boxW - 2 * pad) / bw, (boxH - 2 * pad) / bh));
  const ox = (boxW - bw * scale) / 2, oy = (boxH - bh * scale) / 2;
  const rects = list.map((m) => {
    const x = ox + ((m.x || 0) - x0) * scale, y = oy + ((m.y || 0) - y0) * scale;
    const w = m.width * scale, h = m.height * scale;
    const g = Math.min(gap, w / 4, h / 4);
    return { index: m.index, x: Math.round((x + g) * 10) / 10, y: Math.round((y + g) * 10) / 10, w: Math.round((w - 2 * g) * 10) / 10, h: Math.round((h - 2 * g) * 10) / 10 };
  });
  return { scale, rects };
}

function mpLabel(m) {
  const base = t("Monitor {n}", { n: m.index + 1 }) + ` · ${m.width}×${m.height} · ${m.hz} Hz`;
  return m.primary ? `${base} · ${t("main")}` : base;
}

function mpSelect(opts, mons) {
  const attrs = opts.set ? `data-set="${esc(opts.set)}" data-num` : `data-kb="${esc(opts.kb)}" data-kbf="monitor"`;
  const sp = opts.special ? `<option value="${esc(opts.special.value)}"${opts.value === opts.special.value ? " selected" : ""}>${esc(opts.special.label)}</option>` : "";
  return `<select class="mp-src" hidden data-native tabindex="-1" aria-hidden="true" ${attrs}>${sp}${mons.map((m) => `<option value="${m.index}"${opts.value === m.index ? " selected" : ""}>${esc(mpLabel(m))}</option>`).join("")}</select>`;
}

function mpMap(mons, value, boxW, boxH, live) {
  const { rects } = mpLayout(mons, boxW, boxH);
  const tip = t("A game in exclusive fullscreen can look black here.");
  const cells = rects.map((r) => {
    const m = mons.find((x) => x.index === r.index);
    const on = m.index === value;
    const pic = MP.pics[m.index];
    const small = r.w < 92 || r.h < 52;
    return `<button type="button" class="mp-mon${on ? " on" : ""}${m.primary ? " main" : ""}${small ? " small" : ""}" role="radio" aria-checked="${on}" tabindex="${on ? 0 : -1}"
        data-mp-pick="${m.index}" title="${esc(mpLabel(m) + " · " + m.name)}" aria-label="${esc(mpLabel(m))}"
        style="left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px">
        ${live ? `<img class="mp-pic" data-mon="${m.index}" alt=""${pic && !MP.fails[m.index] ? ` src="${esc(pic)}"` : " hidden"}>` : ""}
        <span class="mp-num">${m.index + 1}</span>
        ${m.primary ? `<span class="mp-main" title="${esc(t("Main monitor"))}">★</span>` : ""}
        ${small ? "" : `<span class="mp-info">${m.width}×${m.height} · ${m.hz} Hz</span>`}
      </button>`;
  }).join("");
  return `<div class="mp-map"${live ? " data-live" : ""} role="radiogroup" aria-label="${esc(t("Monitor"))}" title="${esc(tip)}" style="width:${boxW}px;height:${boxH}px">${cells}</div>`;
}

function monPick(opts) {
  const mons = mpMons();
  const value = Number.isInteger(opts.value) ? opts.value : -1;
  const sel = mpSelect({ ...opts, value }, mons);
  const special = opts.special ? `<button type="button" class="mp-special${value === opts.special.value ? " on" : ""}" role="radio" aria-checked="${value === opts.special.value}" data-mp-pick="${esc(opts.special.value)}">${esc(opts.special.label)}</button>` : "";
  setTimeout(() => { mpRefocus(); mpWake(); }, 0);
  if (opts.inline) {
    const cur = mons.find((m) => m.index === value);
    return `<div class="mp mp-inline ${esc(opts.cls || "")}" title="${esc(opts.title || "")}">${sel}${mpMap(mons, value, 300, 150, true)}${special}
      <div class="mp-cap">${esc(cur ? mpLabel(cur) : opts.special && value === opts.special.value ? opts.special.label : "")}</div></div>`;
  }
  const cur = mons.find((m) => m.index === value);
  const label = cur ? t("Monitor {n}", { n: cur.index + 1 }) + ` · ${cur.width}×${cur.height}` : opts.special ? opts.special.label : "";
  const mini = mpLayout(mons, 34, 20, 1, 1).rects.map((r) => `<i class="${r.index === value ? "on" : ""}" style="left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px"></i>`).join("");
  const data = esc(JSON.stringify({ value, special: opts.special || null }));
  return `<div class="mp mp-compact ${esc(opts.cls || "")}">${sel}<button type="button" class="field mp-btn" data-mp-open="${data}" aria-haspopup="dialog" title="${esc(opts.title || "")}">
      <span class="mp-mini" aria-hidden="true">${mini}</span><span class="mp-btn-text">${esc(label)}</span>
      <svg class="mp-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m7 10 5 5 5-5"/></svg></button></div>`;
}

function mpChoose(root, value) {
  const sel = root && root.querySelector("select.mp-src");
  if (!sel) return;
  if (String(sel.value) !== String(value)) {
    MP.refocus = { key: sel.dataset.set ? "set:" + sel.dataset.set : "kb:" + sel.dataset.kb, value: String(value), inPop: !!MP.popFor };
    sel.value = String(value);
    sel.dispatchEvent(new Event("input", { bubbles: true }));
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  }
}

function mpRefocus() {
  const r = MP.refocus;
  if (!r) return;
  MP.refocus = null;
  const sel = [...document.querySelectorAll("select.mp-src")].find((s) => (s.dataset.set ? "set:" + s.dataset.set : "kb:" + s.dataset.kb) === r.key);
  const root = sel && sel.closest(".mp");
  if (!root) return;
  const target = r.inPop ? root.querySelector(".mp-btn") : root.querySelector(`[data-mp-pick="${CSS.escape(r.value)}"]`);
  target?.focus({ preventScroll: true });
}

function mpClosePop(refocus = false) {
  if (MP.pop) { MP.pop.remove(); MP.pop = null; }
  if (MP.popFor) { MP.popFor.setAttribute("aria-expanded", "false"); if (refocus) MP.popFor.focus?.(); MP.popFor = null; }
}

function mpOpenPop(btn) {
  mpClosePop();
  let o = {};
  try { o = JSON.parse(btn.dataset.mpOpen || "{}"); } catch { o = {}; }
  const mons = mpMons();
  const pop = document.createElement("div");
  pop.className = "mp-pop";
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", t("Choose a monitor"));
  const special = o.special ? `<button type="button" class="mp-special${o.value === o.special.value ? " on" : ""}" data-mp-pick="${esc(o.special.value)}">${esc(o.special.label)}</button>` : "";
  pop.innerHTML = `<div class="mp-pop-head">${esc(t("Choose a monitor"))}</div>${mpMap(mons, o.value, 340, 170, true)}${special}`;
  document.body.appendChild(pop);
  pop.__mpRoot = btn.closest(".mp");
  MP.pop = pop;
  MP.popFor = btn;
  btn.setAttribute("aria-expanded", "true");
  const r = btn.getBoundingClientRect(), pw = pop.offsetWidth, ph = pop.offsetHeight;
  const left = Math.max(8, Math.min(window.innerWidth - pw - 8, r.left + r.width / 2 - pw / 2));
  const below = r.bottom + 6 + ph < window.innerHeight - 8;
  pop.style.left = `${left}px`;
  pop.style.top = `${below ? r.bottom + 6 : Math.max(8, r.top - ph - 6)}px`;
  (pop.querySelector(".mp-mon.on, .mp-special.on") || pop.querySelector("[data-mp-pick]"))?.focus();
  mpWake();
}

function mpVisibleMaps() {
  if (typeof document === "undefined" || document.visibilityState !== "visible") return [];
  return [...document.querySelectorAll(".mp-map[data-live]")].filter((m) => m.isConnected && m.offsetParent !== null);
}

function mpShow(i) {
  for (const img of document.querySelectorAll(`.mp-pic[data-mon="${i}"]`)) {
    if (MP.fails[i] || !MP.pics[i]) { img.hidden = true; continue; }
    if (img.getAttribute("src") !== MP.pics[i]) img.setAttribute("src", MP.pics[i]);
    img.hidden = false;
  }
}

async function mpWake() {
  if (MP.busy || typeof invoke !== "function") return;
  const maps = mpVisibleMaps();
  if (!maps.length) return;
  const wanted = [...new Set(maps.flatMap((m) => [...m.querySelectorAll(".mp-pic")].map((i) => +i.dataset.mon)))];
  const fresh = Date.now() - MP.at < MP_FRESH_MS;
  const todo = fresh ? wanted.filter((i) => !(i in MP.pics) && !(i in MP.fails)) : wanted;
  if (!todo.length) return;
  MP.busy = true;
  try {
    for (const i of todo) {
      try {
        MP.pics[i] = await invoke("monitor_preview", { index: i, width: MP_PIC_WIDTH });
        MP.fails[i] = false;
      } catch {
        MP.fails[i] = true;
      }
      mpShow(i);
    }
    if (!fresh) MP.at = Date.now();
  } finally {
    MP.busy = false;
  }
}

if (typeof document !== "undefined") {
  document.addEventListener("click", (e) => {
    const open = e.target.closest?.("[data-mp-open]");
    if (open) { e.preventDefault(); return MP.popFor === open ? mpClosePop(true) : mpOpenPop(open); }
    const pick = e.target.closest?.("[data-mp-pick]");
    if (pick) {
      const inPop = pick.closest(".mp-pop");
      const root = inPop ? inPop.__mpRoot : pick.closest(".mp");
      const v = Number(pick.dataset.mpPick);
      mpChoose(root, v);
      if (inPop) mpClosePop(true);
      return;
    }
    if (MP.pop && !e.target.closest?.(".mp-pop")) mpClosePop();
  });
  document.addEventListener("keydown", (e) => {
    if (MP.pop && e.key === "Escape") { e.preventDefault(); e.stopPropagation(); return mpClosePop(true); }
    const mon = e.target.closest?.(".mp-mon, .mp-special");
    if (!mon) return;
    const scope = mon.closest(".mp-pop") || mon.closest(".mp");
    const items = [...scope.querySelectorAll(".mp-mon, .mp-special")];
    const at = items.indexOf(mon);
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (step) {
      e.preventDefault();
      const next = items[(at + step + items.length) % items.length];
      for (const it of items) it.tabIndex = it === next ? 0 : -1;
      next.focus();
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      (e.key === "Home" ? items[0] : items[items.length - 1]).focus();
    }
  }, true);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") mpWake(); });
  window.addEventListener("focus", () => mpWake());
  window.addEventListener("resize", () => { if (MP.pop) mpClosePop(); });
}
