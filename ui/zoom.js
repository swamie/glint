"use strict";

const ZM_MAX = 5;
const ZM_PRESET = 0.5;
const zmEven = (x) => Math.max(16, Math.min(4096, Math.round((+x || 0) / 2) * 2));
const zmNear = (a, b) => Math.abs(a - b) < 1e-4;

function zmNewCanvas(src, id) {
  return { width: zmEven(src.w), height: zmEven(src.h), background: "black", pieces: [{ id: id || `z${Date.now().toString(36)}`, sx: 0, sy: 0, sw: 1, sh: 1, x: 0, y: 0, w: 1, h: 1 }] };
}
function zmIsPlain(C, src) {
  if (!C || C.crop || !Array.isArray(C.pieces) || C.pieces.length !== 1) return false;
  const p = C.pieces[0];
  return C.width === zmEven(src.w) && C.height === zmEven(src.h) && !(Array.isArray(p.keys) && p.keys.length)
    && zmNear(p.x, 0) && zmNear(p.y, 0) && zmNear(p.w, 1) && zmNear(p.h, 1) && zmNear(p.sx, 0) && zmNear(p.sy, 0) && zmNear(p.sw, 1) && zmNear(p.sh, 1);
}
function zmPieceIndex(C, selId) {
  if (!C || !C.pieces.length) return -1;
  const i = C.pieces.findIndex((p) => p.id === selId);
  if (i >= 0) return i;
  let best = 0;
  C.pieces.forEach((p, k) => { if (p.w * p.h > C.pieces[best].w * C.pieces[best].h) best = k; });
  return best;
}
const zmFit = (p, C, src) => Math.max((p.w * C.width) / src.w, (p.h * C.height) / src.h);
const zmValues = (p, tm, C, src) => (kfHas(p) ? kfValues(p.keys, tm, !!p.smooth, KF_CV_FIELDS) : kfPieceKey(p, C, src));
const zmPct = (p, tm, C, src) => zmValues(p, tm, C, src).zoom / zmFit(p, C, src);
function zmWith(p, tm, C, src, change) {
  const v = zmValues(p, tm, C, src), fit = zmFit(p, C, src);
  const pct = Number.isFinite(change.pct) ? Math.min(ZM_MAX, Math.max(1, change.pct)) : v.zoom / fit;
  const boxes = kfPieceBoxes({ ...v, zoom: pct * fit, cx: Number.isFinite(change.cx) ? change.cx : v.cx, cy: Number.isFinite(change.cy) ? change.cy : v.cy }, C, src);
  return kfHas(p) ? kfPieceSet(p, tm, boxes, C, src) : { ...p, ...boxes };
}
function zmAddKey(p, tm, C, src) {
  return { ...p, keys: kfPut(p.keys, tm, zmValues(p, tm, C, src)), smooth: kfHas(p) ? !!p.smooth : true };
}
function zmDropKey(p, tm, C, src) {
  if (!kfHas(p)) return p;
  const keys = kfDrop(p.keys, tm);
  if (keys.length) return { ...p, keys };
  const { keys: _k, smooth: _s, ...rest } = { ...p, ...kfPieceBoxes(zmValues(p, tm, C, src), C, src) };
  return rest;
}
function zmPreset(p, tm, C, src, kind, pt) {
  const v = zmValues(p, tm, C, src), fit = zmFit(p, C, src);
  const to = kind === "in" ? { ...v, zoom: 2 * fit, cx: pt ? pt.x : v.cx, cy: pt ? pt.y : v.cy } : { ...v, zoom: fit };
  const b = kfPieceBoxes(to, C, src);
  let keys = kfPut(p.keys, tm, v);
  keys = kfPut(keys, tm + ZM_PRESET, kfPieceKey(b, C, src));
  return { ...p, keys, smooth: kfHas(p) ? !!p.smooth : true };
}
function zmReset(m, src, selId) {
  const C = m.canvas;
  if (!C) return false;
  const i = zmPieceIndex(C, selId);
  if (i < 0) return false;
  const p = C.pieces[i], v = zmValues(p, 0, C, src), fit = zmFit(p, C, src);
  const { keys: _k, smooth: _s, ...rest } = p;
  C.pieces[i] = { ...rest, ...kfPieceBoxes({ ...v, x: p.x, y: p.y, w: p.w, h: p.h, zoom: fit, cx: 0.5, cy: 0.5 }, C, src) };
  if (zmIsPlain(C, src) && !zmAnyClip(m)) m.canvas = null;
  return true;
}
const zmClipOk = (z) => !!z && Number.isFinite(z.z) && z.z >= 1 && z.z <= ZM_MAX && Number.isFinite(z.cx) && Number.isFinite(z.cy);
const zmClipAt = (m, i) => { const part = m && m.parts && i >= 0 ? m.parts[i] : null; return part && !part.gap && zmClipOk(part.zm) ? part.zm : null; };
const zmAnyClip = (m) => !!(m && Array.isArray(m.parts) && m.parts.some((p) => p && !p.gap && zmClipOk(p.zm)));
const zmClipFor = (z, p, C) => (z.p ? z.p === p.id : C.pieces[zmPieceIndex(C, null)] === p);
function zmShownValues(m, p, tm, C, src, i) {
  const own = zmValues(p, tm, C, src);
  const z = zmClipAt(m, i === undefined && m && m.parts && typeof emPartAt === "function" ? emPartAt(m, tm) : i);
  if (!z || !zmClipFor(z, p, C)) return own;
  return { ...own, zoom: z.z * zmFit(p, C, src), cx: Math.min(1, Math.max(0, z.cx)), cy: Math.min(1, Math.max(0, z.cy)) };
}
function zmPieceNow(m, p, tm, C, src) {
  if (!zmAnyClip(m)) return kfHas(p) ? kfPieceAt(p, tm, C, src) : p;
  return { ...p, ...kfPieceBoxes(zmShownValues(m, p, tm, C, src), C, src) };
}
const zmPieceHasClips = (m, p, C) => !!(m && C && Array.isArray(m.parts) && m.parts.some((q) => q && !q.gap && zmClipOk(q.zm) && zmClipFor(q.zm, p, C)));
function zmPieceTrack(m, p, C, src) {
  const out = [], P = emParts(m), keyed = kfHas(p);
  const val = (v) => kfRound({ x: v.x, y: v.y, w: v.w, h: v.h, cx: v.cx, cy: v.cy, z: v.zoom });
  for (const q of P) {
    if (q.gap || !(q.end - q.at > 1e-6)) continue;
    const z = zmClipAt(m, q.i), mine = z && zmClipFor(z, p, C);
    const at = (tl) => Math.min(q.end - 1e-6, Math.max(q.at, tl));
    const keys = !mine && keyed ? p.keys : [{ t: q.at }];
    out.push(...kfOutTrack(m, keys, !mine && keyed && !!p.smooth, (tl) => val(zmShownValues(m, p, at(tl), C, src, q.i)), q.at, q.end));
  }
  if (typeof emEnd === "function" && emEnd(m) > m.duration + 1e-6) out.push(...kfOutTrack(m, keyed ? p.keys : [{ t: m.duration }], keyed && !!p.smooth, (tl) => val(zmValues(p, tl, C, src)), m.duration, emEnd(m)));
  return out;
}

const zmSrcPoint = (q, fx, fy) => ({ x: Math.min(1, Math.max(0, q.sx + ((fx - q.x) / q.w) * q.sw)), y: Math.min(1, Math.max(0, q.sy + ((fy - q.y) / q.h) * q.sh)) });

function zmMount(root, c, P) {
  const box = root.querySelector(".player"), v = box?.querySelector("video"), pane = root.querySelector(".v-edit");
  if (!box || !v || !pane) return null;
  const sec = document.createElement("section");
  sec.className = "e-sec e-zoom";
  const after = pane.querySelector(".e-speed-sec");
  if (after) after.after(sec); else pane.insertBefore(sec, pane.querySelector(".e-export"));
  const st = { sig: "", gest: null, pan: null, dead: false, scope: null };
  const m = () => P.model;
  const src = () => cvPic(P.model, c, v);
  const selId = () => P.cv?._st?.sel || null;
  const tm = () => P.time();
  const piece = () => { const C = m()?.canvas; const i = zmPieceIndex(C, selId()); return i >= 0 ? C.pieces[i] : null; };
  const emptyCanvas = () => { const C = m()?.canvas; return !!C && !C.pieces.length; };
  const clips = () => { const mm = m(); return mm && Array.isArray(mm.parts) ? mm.parts.filter((q) => q && !q.gap).length : 0; };
  const clipIdx = () => { const mm = m(); if (!mm || !mm.parts) return -1; const i = emPartAt(mm, tm()); return i >= 0 && mm.parts[i] && !mm.parts[i].gap ? i : -1; };
  const scope = () => {
    if (clips() < 2) return "all";
    if (st.scope) return st.scope;
    try { const x = localStorage.getItem("glint.zoomScope"); if (x === "all" || x === "clip") return x; } catch {}
    return "clip";
  };
  const clipMode = () => scope() === "clip" && clipIdx() >= 0;
  const pct = () => {
    const mm = m(), C = mm?.canvas, p = piece();
    if (!p) return 1;
    return clipMode() ? zmShownValues(mm, p, tm(), C, src()).zoom / zmFit(p, C, src()) : zmPct(p, tm(), C, src());
  };
  function editClip(fn, live) {
    if (!live) flushLive();
    const mm = m(), i = clipIdx();
    if (!mm || i < 0 || emptyCanvas()) return false;
    if (!live || !st.gest) { st.gest = live ? { before: emState(mm) } : null; emSnapshot(mm); }
    if (!mm.canvas) mm.canvas = zmNewCanvas(src(), typeof cvNewId === "function" ? cvNewId() : undefined);
    const C = mm.canvas, p = C.pieces[zmPieceIndex(C, selId())], part = mm.parts[i], s0 = src();
    const v0 = zmShownValues(mm, p, tm(), C, s0, i);
    const next = fn({ z: v0.zoom / zmFit(p, C, s0), cx: v0.cx, cy: v0.cy }, p, C, s0);
    if (next && next.z > 1.001) part.zm = { p: p.id, z: Math.round(Math.min(ZM_MAX, next.z) * 1000) / 1000, cx: Math.round(Math.min(1, Math.max(0, next.cx)) * 10000) / 10000, cy: Math.round(Math.min(1, Math.max(0, next.cy)) * 10000) / 10000 };
    else delete part.zm;
    if (zmIsPlain(C, s0) && !zmAnyClip(mm)) mm.canvas = null;
    P.edSync("canvas");
    if (!live) render();
    return true;
  }

  function edit(fn, live) {
    if (!live) flushLive();
    const mm = m();
    if (!mm || emptyCanvas()) return false;
    if (!live || !st.gest) { st.gest = live ? { before: emState(mm) } : null; emSnapshot(mm); }
    if (!mm.canvas) mm.canvas = zmNewCanvas(src(), typeof cvNewId === "function" ? cvNewId() : undefined);
    const C = mm.canvas, i = zmPieceIndex(C, selId());
    C.pieces[i] = fn(C.pieces[i], C, src());
    if (zmIsPlain(C, src()) && !zmAnyClip(mm)) mm.canvas = null;
    P.edSync("canvas");
    if (!live) render();
    return true;
  }
  let pendFn = null, pendRaf = 0;
  function liveEdit(fn) {
    pendFn = fn;
    if (!pendRaf) pendRaf = requestAnimationFrame(() => { pendRaf = 0; flushLive(); });
  }
  function flushLive() {
    if (pendRaf) { cancelAnimationFrame(pendRaf); pendRaf = 0; }
    const fn = pendFn;
    pendFn = null;
    if (fn) (fn.clip ? editClip(fn, true) : edit(fn, true));
  }
  function endGesture() {
    flushLive();
    const mm = m(), g = st.gest;
    st.gest = null;
    if (mm && g && emState(mm) === g.before) mm.undo.pop();
    render();
  }

  function render() {
    if (st.dead) return;
    const mm = m();
    const title = `<div class="e-title">${esc(t("Zoom"))}</div>`;
    if (!mm) { const h = `${title}<div class="small">${esc(t("Loading…"))}</div>`; if (st.html !== h) { st.html = h; sec.innerHTML = h; } return; }
    const p = piece(), now = tm(), keys = p?.keys || [], val = Math.round(pct() * 100), many = clips() >= 2, cm = clipMode();
    const ci = clipIdx(), part = ci >= 0 ? mm.parts[ci] : null, own = ci >= 0 && !!zmClipAt(mm, ci);
    const off = emptyCanvas() ? " disabled" : "";
    const nth = ci >= 0 ? mm.parts.slice(0, ci + 1).filter((q) => !q.gap).length : 0;
    st.sig = keySig();
    const scopeHtml = many ? `<div class="e-chips zm-scope" role="group" aria-label="${esc(t("What the zoom applies to"))}">
        <button type="button" class="e-chip zm-sc${scope() === "clip" ? " on" : ""}" data-zm="scope-clip" aria-pressed="${scope() === "clip"}">${esc(t("This clip only"))}</button>
        <button type="button" class="e-chip zm-sc${scope() === "all" ? " on" : ""}" data-zm="scope-all" aria-pressed="${scope() === "all"}">${esc(t("Whole video"))}</button></div>
      <div class="small zm-which" style="margin:6px 0 8px">${esc(cm ? t("Clip {n}: {title}. The other clips keep their own zoom.", { n: nth, title: part?.title || "" }) : scope() === "clip" ? t("Put the playhead on a clip to zoom it.") : t("Every clip, with keyframes if you add them."))}</div>` : "";
    const html = `${title}${scopeHtml}
      <div class="e-line zm-line"><input type="range" class="zm-range" min="100" max="${ZM_MAX * 100}" step="5" value="${val}"${off} aria-label="${esc(t("Zoom amount"))}">
        <input type="number" class="field zm-num" min="100" max="${ZM_MAX * 100}" step="10" value="${val}"${off} aria-label="${esc(t("Zoom amount"))}"><span class="small">%</span></div>
      ${cm ? "" : typeof kfControls === "function" ? kfControls(keys, now, !!p?.smooth) : ""}
      <div class="e-line"><button type="button" class="btn sm" data-zm="reset"${cm ? (own ? "" : " disabled") : p && (keys.length || val !== 100) ? "" : " disabled"}>${esc(cm ? t("Reset this clip") : t("Reset zoom"))}</button>
        <span class="small zm-hint">${esc(val > 100 ? t("Drag on the picture to move the zoom.") : t("Right-click the picture to zoom in there."))}</span></div>`;
    if (html === st.html && sec.querySelector(".zm-range")) {
      for (const f of sec.querySelectorAll(".zm-range, .zm-num")) if (f.value !== String(val)) f.value = String(val);
      return;
    }
    st.html = html;
    sec.innerHTML = html;
  }
  const keySig = () => { const p = piece(), now = tm(); return `${scope()}|${clipIdx()}|${emptyCanvas()}|${Math.round(pct() * 100)}|${p ? (p.keys || []).map((k) => k.t).join(",") : ""}|${p?.smooth ? 1 : 0}|${p && p.keys ? kfIndexAt(p.keys, now) : -1}|${p && p.keys ? `${kfPrev(p.keys, now)}|${kfNext(p.keys, now)}` : ""}`; };

  sec.addEventListener("input", (e) => {
    const el = e.target;
    if (!el.classList.contains("zm-range") && !el.classList.contains("zm-num")) return;
    const x = +el.value;
    if (!Number.isFinite(x)) return;
    if (clipMode()) { const fn = (cur) => ({ ...cur, z: x / 100 }); fn.clip = true; liveEdit(fn); }
    else liveEdit((p, C, s) => zmWith(p, tm(), C, s, { pct: x / 100 }));
    const other = sec.querySelector(el.classList.contains("zm-range") ? ".zm-num" : ".zm-range");
    if (other) other.value = String(Math.round(x));
  });
  sec.addEventListener("change", (e) => { if (e.target.classList.contains("zm-range") || e.target.classList.contains("zm-num")) { endGesture(); e.target.blur(); } });
  // Typed and typed back: the box sends no "change".
  sec.addEventListener("focusout", (e) => { if (st.gest && e.target.classList.contains("zm-num")) endGesture(); });
  sec.addEventListener("click", (e) => {
    const b = e.target.closest("[data-kf], [data-zm]");
    if (!b || b.disabled || !m()) return;
    const k = b.dataset.kf || b.dataset.zm, p = piece(), now = tm();
    if (k === "scope-clip" || k === "scope-all") {
      st.scope = k === "scope-clip" ? "clip" : "all";
      try { localStorage.setItem("glint.zoomScope", st.scope); } catch {}
      render();
      return;
    }
    if (k === "reset" && clipMode()) return editClip(() => null);
    if (k === "prev" || k === "next") { const x = p?.keys ? (k === "prev" ? kfPrev(p.keys, now) : kfNext(p.keys, now)) : null; if (x !== null) P.seek(x, false, true); return; }
    if (k === "add") return edit((q, C, s) => zmAddKey(q, now, C, s));
    if (k === "remove") return edit((q, C, s) => zmDropKey(q, now, C, s));
    if (k === "smooth") return edit((q) => (kfHas(q) ? { ...q, smooth: !!b.checked } : q));
    if (k === "reset") { const mm = m(); emSnapshot(mm); zmReset(mm, src(), selId()); P.edSync("canvas"); render(); }
  });

  const picRect = () => (box.querySelector(".ov-layer") || v).getBoundingClientRect();
  const open = () => P.editing && !sec.classList.contains("ws-fold") && !!m();
  box.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || !open() || pct() <= 1.001) return;
    if (e.target.closest(".p-ui, .ov-bar, button, input, .cv-layer:not([hidden]) *") || P.cv?._st?.arrange) return;
    if (P.ov?._st && (P.ov._st.tool !== "select" || P.ov._st.sel || P.ov._st.crop)) return;
    const r = picRect();
    if (!(e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom)) return;
    const C = m().canvas, p = piece(), cm = clipMode();
    const q = zmPieceNow(m(), p, tm(), C, src()), v0 = cm ? zmShownValues(m(), p, tm(), C, src()) : zmValues(p, tm(), C, src());
    st.pan = { x: e.clientX, y: e.clientY, W: r.width, H: r.height, cx: v0.cx, cy: v0.cy, q, cm };
    e.preventDefault();
    e.stopPropagation();
    const move = (ev) => {
      const d = st.pan;
      if (!d) return;
      const fx = (ev.clientX - d.x) / d.W, fy = (ev.clientY - d.y) / d.H;
      const cx = d.cx - (fx / d.q.w) * d.q.sw, cy = d.cy - (fy / d.q.h) * d.q.sh;
      if (d.cm) { const fn = (cur) => ({ ...cur, cx, cy }); fn.clip = true; liveEdit(fn); }
      else liveEdit((pp, CC, s) => zmWith(pp, tm(), CC, s, { cx, cy }));
    };
    const up = () => { window.removeEventListener("mousemove", move); window.removeEventListener("mouseup", up); st.pan = null; endGesture(); };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }, true);

  return {
    paint() { if (!st.dead && !st.gest && keySig() !== st.sig) render(); },
    sync() { if (!st.gest) render(); },
    menuHtml(item) {
      if (!m() || !P.editing) return "";
      return item("zm-in", "M11 4a7 7 0 1 1 0 14a7 7 0 1 1 0-14zM16.2 16.2 21 21M8 11h6M11 8v6", t("Zoom in here"))
        + (pct() > 1.001 ? item("zm-out", "M11 4a7 7 0 1 1 0 14a7 7 0 1 1 0-14zM16.2 16.2 21 21M8 11h6", t("Zoom out")) : "") + "<hr>";
    },
    menuAct(act, x, y) {
      if (act !== "zm-in" && act !== "zm-out") return false;
      const r = picRect(), fx = Math.min(1, Math.max(0, (x - r.left) / (r.width || 1))), fy = Math.min(1, Math.max(0, (y - r.top) / (r.height || 1))), now = tm();
      if (clipMode()) {
        const mm = m(), C = mm.canvas, p = piece();
        const pt = C && p ? zmSrcPoint(zmPieceNow(mm, p, now, C, src()), fx, fy) : { x: fx, y: fy };
        editClip((cur) => (act === "zm-in" ? { z: Math.max(2, cur.z * 1.5 > ZM_MAX ? ZM_MAX : cur.z * 1.5), cx: pt.x, cy: pt.y } : null));
        return true;
      }
      edit((p, C, s) => {
        const q = kfHas(p) ? kfPieceAt(p, now, C, s) : p;
        return zmPreset(p, now, C, s, act === "zm-in" ? "in" : "out", zmSrcPoint(q, fx, fy));
      });
      return true;
    },
    destroy() { st.dead = true; if (pendRaf) cancelAnimationFrame(pendRaf); pendRaf = 0; pendFn = null; sec.remove(); },
  };
}
