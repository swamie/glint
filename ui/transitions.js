const XF_MIN = 0.1, XF_MAX = 3;
const XF_KINDS = [
  { k: "fade", def: 0.5, foot: true },
  { k: "black", def: 0.6, mid: true },
  { k: "white", def: 0.6, mid: true },
  { k: "flash", def: 0.35, mid: true },
  { k: "zoom", def: 0.4, mid: true, both: true },
  { k: "push", def: 0.35, foot: true, dir: true, both: true },
  { k: "slide", def: 0.4, foot: true, dir: true },
];
const XF_DIRS = ["left", "right", "up", "down"];
const XF_LENS = [0.25, 0.5, 1, 1.5];
const XF_ZOOM = 2;
const xfKind = (k) => XF_KINDS.find((x) => x.k === k) || XF_KINDS[0];
const xfName = (k) => ({ fade: t("Crossfade"), black: t("Dip to black"), white: t("Dip to white"), flash: t("Flash"), zoom: t("Zoom"), push: t("Push"), slide: t("Slide") })[k] || t("Transition");
const xfDirName = (d) => ({ left: t("Left"), right: t("Right"), up: t("Up"), down: t("Down") })[d] || d;
const xfR = (x) => Math.round(x * 1e6) / 1e6;
const xfItemKind = (o) => (o && typeof o.xk === "string" ? o.xk : "fade");
const xfItemAt = (o) => (Number.isFinite(o?.xat) ? o.xat : o?.from);

function xfCuts(m, kind) {
  const L = emPieceList(m), out = [], K = kind ? xfKind(kind) : null;
  for (let i = 0; i + 1 < L.length; i++) {
    const a = L[i], b = L[i + 1];
    if (a.gap || b.gap) continue;
    if (K && (K.foot || K.both) && a.freeze) continue;
    if (K && K.both && b.freeze) continue;
    out.push({ i, at: a.at + a.len });
  }
  return out;
}
const xfItems = (m) => (m.overlays || []).filter((o) => o && o.xf);
function xfGroups(m) {
  const map = new Map();
  for (const o of xfItems(m)) {
    const g = typeof o.xg === "string" ? o.xg : o.id;
    let x = map.get(g);
    if (!x) map.set(g, (x = { g, kind: xfItemKind(o), at: xfItemAt(o), len: Number.isFinite(o.xl) ? o.xl : o.to - o.from, dir: o.xd || "left", from: o.from, to: o.to, items: [] }));
    x.items.push(o);
    x.from = Math.min(x.from, o.from);
    x.to = Math.max(x.to, o.to);
  }
  return [...map.values()].sort((a, b) => a.at - b.at);
}
const xfGroupAt = (m, at) => xfGroups(m).find((g) => Math.abs(g.at - at) < 0.05);
function xfRemoveAt(m, at) {
  const g = xfGroupAt(m, at);
  if (!g) return false;
  const gone = new Set(g.items);
  m.overlays = m.overlays.filter((o) => !gone.has(o));
  return true;
}
function xfClear(m) { m.overlays = (m.overlays || []).filter((o) => !(o && o.xf)); }

const xfId = () => (typeof ovNewId === "function" ? ovNewId() : "o" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7));
const xfVec = (dir) => ({ left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] })[dir] || [-1, 0];

function xfAdd(m, i, d, clip, fileOf, kind = "fade", dir = "left") {
  const K = xfKind(kind);
  if (!XF_DIRS.includes(dir)) dir = "left";
  let L = emPieceList(m), a = L[i], b = L[i + 1];
  if (!a || !b || a.gap || b.gap) return null;
  if ((K.foot || K.both) && a.freeze) return null;
  if (K.both && b.freeze) return null;
  const want = Math.min(XF_MAX, Math.max(XF_MIN, +d || 0));
  let len = K.mid ? Math.min(want, 2 * (a.len - 0.05), 2 * (b.len - 0.05)) : Math.min(want, b.len - 0.1, a.len - 0.1);
  if (!(len >= XF_MIN - 1e-9)) return null;
  len = Math.round(len * 1000) / 1000;
  let at = a.at + a.len;
  xfRemoveAt(m, at);
  if (K.foot) {
    const rate = m.parts ? emPartRate(emParts(m)[a.i], a.src + a.flen) : 1;
    const room = Math.max(0, a.hi - (a.src + a.flen)), need = len * rate - room;
    if (need > 1e-3) {
      const r = emTrimPiece(m, i, "end", at - need / (a.speed || 1));
      if (!r) return null;
      const P = emParts(m);
      if (P[i + 1] && P[i + 1].gap) emCloseGap(m, i + 1);
      L = emPieceList(m);
      a = L[i];
      b = L[i + 1];
      if (!a || !b || a.gap || b.gap) return null;
      at = a.at + a.len;
      xfRemoveAt(m, at);
    }
  }
  const g = xfId(), tag = { xf: true, xk: K.k, xg: g, xat: xfR(at), xl: len, ...(K.dir ? { xd: dir } : {}) };
  const clipItem = (off, from, to) => {
    let info = { off, len: to - from, at: from };
    if (typeof fileOf === "function") { try { info = fileOf(info) || info; } catch {} }
    const path = String(info.path || clip?.path || "");
    if (!path) return null;
    const o0 = Math.max(0, +info.off || 0);
    return {
      id: xfId(), kind: "video", from: xfR(from), to: xfR(to), path, title: xfName(K.k),
      mw: Math.max(1, Math.round(+info.width || +clip?.width || 16)), mh: Math.max(1, Math.round(+info.height || +clip?.height || 9)),
      x: 0, y: 0, w: 1, h: 1, crop: { l: 0, t: 0, r: 0, b: 0 }, opacity: 1,
      off: xfR(o0), mlen: xfR(Math.max(o0 + (to - from), +info.mlen || +clip?.duration || 0)), loop: false, ...tag,
    };
  };
  const colorItem = (color, from, to, fin, fout) => ({ id: xfId(), kind: "color", from: xfR(from), to: xfR(to), color, opacity: 1, fin: xfR(fin), fout: xfR(fout), ...tag });
  const key = (tm, dx, dy, s) => ({ t: xfR(tm), dx, dy, sx: s, sy: s });
  const aEnd = a.src + a.flen, h = len / 2, items = [];
  switch (K.k) {
    case "fade": {
      const it = clipItem(aEnd, at, at + len);
      if (it) items.push(Object.assign(it, { fout: len }));
      break;
    }
    case "black": case "white":
      items.push(colorItem(K.k === "black" ? "#000000" : "#ffffff", at - h, at + h, h, h));
      break;
    case "flash": {
      const up = len * 0.2;
      items.push(colorItem("#ffffff", at - up, at + len - up, up, len - up));
      break;
    }
    case "zoom": {
      const A = clipItem(emToSrc(m, at - h), at - h, at), B = clipItem(b.src, at, at + h);
      if (!A || !B) return null;
      const s1 = 1 + (XF_ZOOM - 1) * 0.25;
      A.keys = [key(at - h, 0, 0, 1), key(at - h / 2, 0, 0, s1), key(at, 0, 0, XF_ZOOM)];
      B.keys = [key(at, 0, 0, XF_ZOOM), key(at + h / 2, 0, 0, s1), key(at + h, 0, 0, 1)];
      A.smooth = B.smooth = false;
      items.push(A, B);
      break;
    }
    case "push": case "slide": {
      const [vx, vy] = xfVec(dir), A = clipItem(aEnd, at, at + len);
      if (!A) return null;
      A.keys = [key(at, 0, 0, 1), key(at + len, vx, vy, 1)];
      A.smooth = true;
      items.push(A);
      if (K.k === "push") {
        const B = clipItem(b.src, at, at + len);
        if (!B) return null;
        B.keys = [key(at, -vx, -vy, 1), key(at + len, 0, 0, 1)];
        B.smooth = true;
        items.push(B);
      }
      break;
    }
  }
  if (!items.length) return null;
  m.overlays = [...items, ...(m.overlays || [])];
  return items[0];
}

function xfLook(m, o, tm, pic) {
  if (!m || !o || !o.xf || o.kind !== "video" || !(o.to > o.from)) return null;
  const kind = xfItemKind(o), k0 = (o.keys || [])[0];
  const held = kind === "fade" || kind === "slide" || (kind === "push" && !(k0 && (k0.dx || k0.dy)));
  const end = held ? o.from - 1e-3 : o.to - 1e-3, at = held ? end : Math.min(end, Math.max(o.from + 1e-3, tm ?? o.from));
  if (at < 0) return null;
  const src = (tl) => emToSrc(m, tl), part = m.parts ? emParts(m)[emPartAt(m, at)] : null;
  if (part && part.gap) return null;
  const len = o.to - o.from, own = !part || part.freeze ? 1 : held ? emPartRate(part, src(at)) : (src(end) - src(o.from + 1e-3)) / (len - 2e-3);
  const room = Number.isFinite(o.mlen) ? (o.mlen - (o.off || 0)) / len : own;
  const rate = xfR(own > 1 ? Math.min(own, Math.max(1, room)) : own);
  const color = emBlankAt(m, at) ? { ...emNoColor(), brightness: 0 } : emColorAt(m, at);
  const C = m.canvas, turned = emRotOn(m), flat = emRotSize(m.rotation, pic.w, pic.h);
  const look = { rate, color, size: flat };
  if (turned) look.rotation = { deg: emRotNorm(m.rotation.deg), fill: !!m.rotation.fill };
  if (C) {
    look.canvas = emCanvasOpts({ ...C, pieces: C.pieces.map((p) => zmPieceNow(m, p, at, C, pic)) });
    const i = part ? part.i : -1, zoomed = (p) => { const z = zmClipAt(m, i); return !!z && zmClipFor(z, p, C); };
    if (!held && C.pieces.some((p) => kfHas(p) && !zoomed(p)))
      look.tracks = C.pieces.map((p) => (kfHas(p) && !zoomed(p) ? kfOutTrack(m, p.keys, !!p.smooth, (tl) => { const v = zmValues(p, tl, C, pic); return kfRound({ x: v.x, y: v.y, w: v.w, h: v.h, cx: v.cx, cy: v.cy, z: v.zoom }); }, o.from, o.to) : []));
  }
  look.dressed = !!C || turned || !emSameColor(color, emNoColor()) || Math.abs((o.mw || 1) * flat.h - (o.mh || 1) * flat.w) > 0.01 * flat.w * (o.mh || 1);
  return look;
}

const xfCss = (color, picH) => edFilterCss(color, picH).replace("url(#e-gamma)", `url(#${edGammaFilter(color.gamma)})`);
const xfScratch = [];
const xfSheet = (i, w, h) => {
  const cv = (xfScratch[i] ||= document.createElement("canvas"));
  w = Math.max(2, Math.round(w));
  h = Math.max(2, Math.round(h));
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; } else cv.getContext("2d").clearRect(0, 0, w, h);
  return cv;
};
function xfPicture(img, sw, sh, look, W, H) {
  const dpr = window.devicePixelRatio || 1, { w, h } = look.size;
  if (Math.abs(sw * h - sh * w) > 0.01 * w * sh) {
    const k = Math.min(1, 1920 / Math.max(w, h)), fit = xfSheet(0, w * k, h * k), g = fit.getContext("2d"), z = Math.min(fit.width / sw, fit.height / sh);
    g.fillStyle = "#000";
    g.fillRect(0, 0, fit.width, fit.height);
    g.drawImage(img, (fit.width - sw * z) / 2, (fit.height - sh * z) / 2, sw * z, sh * z);
    img = fit;
    sw = fit.width;
    sh = fit.height;
  }
  if (look.rotation) {
    const turned = (xfScratch[1] ||= document.createElement("canvas"));
    cvTurn(img, sw, sh, look.rotation, turned, true);
    img = turned;
    sw = turned.width;
    sh = turned.height;
  }
  const out = xfSheet(2, W * dpr, H * dpr), g = out.getContext("2d"), css = xfCss(look.color, out.height);
  g.imageSmoothingQuality = "high";
  if (!look.canvas) {
    g.filter = css;
    g.drawImage(img, 0, 0, out.width, out.height);
    g.filter = "none";
    return out;
  }
  const C = look.canvas, blur = C.background === "blur";
  g.fillStyle = /^#[0-9a-f]{6}$/i.test(C.background) ? C.background : "#000";
  g.fillRect(0, 0, out.width, out.height);
  if (blur) {
    const back = xfSheet(3, out.width / 4, out.height / 4), b = back.getContext("2d"), z = Math.max(back.width / sw, back.height / sh), css4 = xfCss(look.color, back.height);
    b.filter = `${css4 === "none" ? "" : css4} blur(${(0.02 * back.height).toFixed(2)}px) brightness(0.7)`;
    b.drawImage(img, (back.width - sw * z) / 2, (back.height - sh * z) / 2, sw * z, sh * z);
    b.filter = "none";
    const wide = CV_BG_ZOOM * out.width, tall = CV_BG_ZOOM * out.height;
    g.drawImage(back, (out.width - wide) / 2, (out.height - tall) / 2, wide, tall);
  }
  g.filter = css;
  for (const p of C.pieces) cvDrawPiece(g, img, sw, sh, p, ((+p.r || 0) * Math.PI) / 180, out.width, out.height);
  g.filter = "none";
  return out;
}

const xfTile = (k, dir) => `<span class="xf-tile xf-${k}${dir ? ` xf-d-${dir}` : ""}" aria-hidden="true"><i class="a"></i><i class="b"></i><i class="c"></i></span>`;

function xfMount(root, c, P) {
  const pane = root.querySelector(".v-edit");
  if (!pane) return null;
  const sec = document.createElement("section");
  sec.className = "e-sec e-fx e-fx-xf";
  pane.insertBefore(sec, pane.querySelector(".e-export"));
  const st = { dead: false, html: null, kind: "fade", dir: "left", lens: {}, pop: null, drag: null };
  try {
    const s = JSON.parse(localStorage.getItem("glint.xf2") || "null");
    if (s && typeof s === "object") {
      if (XF_KINDS.some((x) => x.k === s.kind)) st.kind = s.kind;
      if (XF_DIRS.includes(s.dir)) st.dir = s.dir;
      if (s.lens && typeof s.lens === "object") for (const K of XF_KINDS) { const x = +s.lens[K.k]; if (x >= XF_MIN && x <= XF_MAX) st.lens[K.k] = x; }
    } else {
      const x = +localStorage.getItem("glint.xf");
      if (x >= XF_MIN && x <= XF_MAX) st.lens.fade = x;
    }
  } catch {}
  const lenOf = (k) => st.lens[k] || xfKind(k).def;
  const save = () => { try { localStorage.setItem("glint.xf2", JSON.stringify({ kind: st.kind, dir: st.dir, lens: st.lens })); } catch {} };
  const m = () => P.model;
  const clipInfo = () => { const k = P.clipMeta || c || {}, v = P.v; return { path: k.path, title: k.title, duration: +k.duration || 0, width: k.width || v?.videoWidth, height: k.height || v?.videoHeight }; };
  const add = (mm, i, k = st.kind, d = lenOf(k), dir = st.dir) => xfAdd(mm, i, d, clipInfo(), P.pieceFile, k, dir);
  const cutIndex = (mm, at, k) => xfCuts(mm, k).find((q) => Math.abs(q.at - at) < 0.05);
  const refresh = () => { try { P.refreshTimeline?.(); } catch {} };
  function putAt(at, k, d, dir) {
    const mm = m();
    if (!mm) return false;
    const cut = cutIndex(mm, at, k);
    if (!cut) { flash(t("This cut cannot take that transition (a gap or a freeze frame is next to it).")); return false; }
    let ok = false;
    P.edit("overlay", (x) => { ok = !!add(x, cut.i, k, d, dir); });
    if (!ok) flash(t("These clips are too short for a transition that long."));
    render();
    refresh();
    return ok;
  }
  function removeAt(at) {
    const mm = m();
    if (!mm || !xfGroupAt(mm, at)) return false;
    P.edit("overlay", (x) => { xfRemoveAt(x, at); });
    render();
    refresh();
    return true;
  }

  function render() {
    if (st.dead) return;
    const mm = m();
    let html = `<div class="e-title">${esc(t("Transitions"))}</div>`;
    if (!mm) html += `<div class="small">${esc(t("Loading…"))}</div>`;
    else {
      const cuts = xfCuts(mm, st.kind).length, have = xfGroups(mm).length, K = xfKind(st.kind), len = lenOf(st.kind);
      html += `<div class="small">${esc(t("Click the diamond on a cut in the timeline, or drag one of these onto it."))}</div>
        <div class="xf-grid" role="listbox" aria-label="${esc(t("Transitions"))}">${XF_KINDS.map((x) => `<button type="button" class="xf-pick${x.k === st.kind ? " on" : ""}" role="option" aria-selected="${x.k === st.kind}" data-xf-kind="${x.k}" title="${esc(t("Click to pick, drag onto a cut to put it there"))}">${xfTile(x.k, x.dir ? st.dir : "")}<span>${esc(xfName(x.k))}</span></button>`).join("")}</div>
        ${K.dir ? `<div class="xf-chips" role="group" aria-label="${esc(t("Direction"))}"><span>${esc(t("Direction"))}</span>${XF_DIRS.map((d) => `<button type="button" class="${d === st.dir ? "on" : ""}" data-xf-dir="${d}" aria-pressed="${d === st.dir}">${esc(xfDirName(d))}</button>`).join("")}</div>` : ""}
        <div class="fx-ctl"><label class="fx-row"><span>${esc(t("Length"))}</span><input type="range" min="${XF_MIN}" max="2" step="0.05" value="${len}" data-xf="len" aria-label="${esc(t("Transition length"))}"><output>${len.toFixed(2)} ${esc(t("s"))}</output></label></div>
        <div class="fx-btns">
          <button type="button" class="btn sm primary" data-xf-act="near"${cuts ? "" : " disabled"} title="${esc(t("On the cut nearest the playhead"))}">${esc(t("At the nearest cut"))}</button>
          <button type="button" class="btn sm" data-xf-act="all"${cuts ? "" : " disabled"}>${esc(t("At every cut"))}</button>
          ${have ? `<button type="button" class="btn sm" data-xf-act="clear">${esc(t("Remove all transitions"))}</button>` : ""}
        </div>
        ${xfCuts(mm).length ? "" : `<div class="small">${esc(t("Split the clip or add another one first: a transition needs two clips that touch."))}</div>`}`;
    }
    if (html !== st.html) { st.html = html; sec.innerHTML = html; }
  }
  sec.addEventListener("input", (e) => {
    if (e.target.dataset?.xf !== "len") return;
    st.lens[st.kind] = Math.min(2, Math.max(XF_MIN, +e.target.value || xfKind(st.kind).def));
    const out = e.target.parentElement.querySelector("output");
    if (out) out.textContent = `${lenOf(st.kind).toFixed(2)} ${t("s")}`;
  });
  sec.addEventListener("change", (e) => {
    if (e.target.dataset?.xf !== "len") return;
    e.target.blur();
    save();
    st.html = null;
    render();
  });
  sec.addEventListener("click", (e) => {
    if (st.drag?.moved) return;
    const pick = e.target.closest("[data-xf-kind]");
    if (pick) { st.kind = pick.dataset.xfKind; save(); return render(); }
    const dir = e.target.closest("[data-xf-dir]");
    if (dir) { st.dir = dir.dataset.xfDir; save(); st.html = null; return render(); }
    const act = e.target.closest("[data-xf-act]")?.dataset.xfAct, mm = m();
    if (!act || !mm) return;
    if (act === "clear") { P.edit("overlay", (x) => xfClear(x)); render(); return refresh(); }
    const cuts = xfCuts(mm, st.kind);
    if (!cuts.length) return;
    if (act === "near") {
      const now = P.time(), cut = cuts.reduce((best, k) => (Math.abs(k.at - now) < Math.abs(best.at - now) ? k : best));
      putAt(cut.at);
      return;
    }
    let n = 0;
    P.edit("overlay", (x) => { for (const k of cuts.slice().reverse()) if (add(x, k.i)) n++; });
    flash(!n ? t("These clips are too short for a transition that long.") : n === 1 ? t("1 transition added.") : t("{n} transitions added.", { n }));
    render();
    refresh();
  });

  const cutUnder = (x, y) => {
    const el = document.elementFromPoint(x, y)?.closest?.("[data-tl-xf-at]");
    return el && root.contains(el) ? el : null;
  };
  sec.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    if (e.target.closest("button")) e.preventDefault();
    const tile = e.target.closest("[data-xf-kind]");
    if (!tile) return;
    st.drag = { k: tile.dataset.xfKind, x: e.clientX, y: e.clientY, moved: false, ghost: null, over: null };
    window.addEventListener("mousemove", onDragMove, true);
    window.addEventListener("mouseup", onDragUp, true);
  });
  function onDragMove(e) {
    const d = st.drag;
    if (!d) return;
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5) return;
    if (!d.moved) {
      d.moved = true;
      d.ghost = document.createElement("div");
      d.ghost.className = "xf-ghost";
      d.ghost.innerHTML = `${xfTile(d.k, xfKind(d.k).dir ? st.dir : "")}<span>${esc(xfName(d.k))}</span>`;
      document.body.appendChild(d.ghost);
      root.classList.add("xf-dragging");
    }
    d.ghost.style.transform = `translate(${e.clientX + 12}px, ${e.clientY + 12}px)`;
    const over = cutUnder(e.clientX, e.clientY);
    if (over !== d.over) { d.over?.classList.remove("drop"); over?.classList.add("drop"); d.over = over; }
  }
  function onDragUp(e) {
    window.removeEventListener("mousemove", onDragMove, true);
    window.removeEventListener("mouseup", onDragUp, true);
    const d = st.drag;
    if (!d) return;
    d.ghost?.remove();
    d.over?.classList.remove("drop");
    root.classList.remove("xf-dragging");
    if (d.moved) {
      const over = cutUnder(e.clientX, e.clientY);
      if (over) { st.kind = d.k; save(); putAt(+over.dataset.tlXfAt, d.k); }
      setTimeout(() => { st.drag = null; }, 0);
    } else st.drag = null;
  }

  function closePop() {
    if (!st.pop) return;
    st.pop.el.remove();
    window.removeEventListener("mousedown", st.pop.onDown, true);
    window.removeEventListener("keydown", st.pop.onKey, true);
    st.pop = null;
  }
  function popHtml(at) {
    const mm = m(), g = mm ? xfGroupAt(mm, at) : null, cur = g?.kind || null, dir = g?.dir || st.dir, len = g ? g.len : null;
    const k = cur || st.kind, K = xfKind(k), L = len ?? lenOf(k);
    const usable = new Set(mm ? XF_KINDS.filter((x) => cutIndex(mm, at, x.k)).map((x) => x.k) : []);
    return `<div class="xf-pop-head">${esc(g ? xfName(cur) : t("Add a transition"))}</div>
      <div class="xf-grid">${XF_KINDS.map((x) => `<button type="button" class="xf-pick${x.k === cur ? " on" : ""}" data-xp-kind="${x.k}"${usable.has(x.k) ? "" : " disabled"}>${xfTile(x.k, x.dir ? dir : "")}<span>${esc(xfName(x.k))}</span></button>`).join("")}</div>
      ${K.dir ? `<div class="xf-chips"><span>${esc(t("Direction"))}</span>${XF_DIRS.map((d) => `<button type="button" class="${d === dir ? "on" : ""}" data-xp-dir="${d}">${esc(xfDirName(d))}</button>`).join("")}</div>` : ""}
      <div class="xf-chips"><span>${esc(t("Length"))}</span>${XF_LENS.map((v) => `<button type="button" class="${Math.abs(v - L) < 0.01 ? "on" : ""}" data-xp-len="${v}">${esc(t("{n} s", { n: v }))}</button>`).join("")}</div>
      ${g ? `<div class="xf-pop-foot"><button type="button" class="btn sm" data-xp-act="remove">${esc(t("Remove transition"))}</button></div>` : ""}`;
  }
  function pick(at, x, y) {
    closePop();
    const el = document.createElement("div");
    el.className = "xf-pop";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-label", t("Transition"));
    (document.fullscreenElement || document.body).appendChild(el);
    const pop = { el, at, x, y };
    const draw = () => {
      el.innerHTML = popHtml(pop.at);
      const r = el.getBoundingClientRect(), W = window.innerWidth, H = window.innerHeight;
      el.style.left = `${Math.max(6, Math.min(W - r.width - 6, pop.x - r.width / 2))}px`;
      el.style.top = `${pop.y - r.height - 14 >= 6 ? pop.y - r.height - 14 : Math.min(H - r.height - 6, pop.y + 14)}px`;
    };
    pop.draw = draw;
    pop.onDown = (e) => { if (!el.contains(e.target) && !e.target.closest?.("[data-tl-xf-at]")) closePop(); };
    pop.onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); closePop(); } };
    el.addEventListener("mousedown", (e) => { e.preventDefault(); e.stopPropagation(); });
    el.addEventListener("click", (e) => {
      const mm = m();
      if (!mm) return;
      const g = xfGroupAt(mm, pop.at);
      const kb = e.target.closest("[data-xp-kind]"), db = e.target.closest("[data-xp-dir]"), lb = e.target.closest("[data-xp-len]"), ab = e.target.closest("[data-xp-act]");
      let k = g?.kind || st.kind, len = g ? g.len : lenOf(k), dir = g?.dir || st.dir;
      if (kb) { k = kb.dataset.xpKind; len = g && g.kind === k ? g.len : lenOf(k); st.kind = k; }
      else if (db) { dir = db.dataset.xpDir; st.dir = dir; if (!g) return void (save(), draw()); }
      else if (lb) { len = +lb.dataset.xpLen; st.lens[k] = len; if (!g) return void (save(), draw()); }
      else if (ab?.dataset.xpAct === "remove") { removeAt(pop.at); return closePop(); }
      else return;
      save();
      if (putAt(pop.at, k, len, dir)) {
        const now = xfGroups(m()).find((q) => Math.abs(q.at - pop.at) < Math.max(0.05, len + 0.05) && q.kind === k);
        if (now) pop.at = now.at;
        try { P.seek?.(Math.max(0, Math.min(now?.from ?? pop.at, pop.at) - 0.6)); } catch {}
      }
      st.html = null;
      render();
      draw();
    });
    window.addEventListener("mousedown", pop.onDown, true);
    window.addEventListener("keydown", pop.onKey, true);
    st.pop = pop;
    draw();
  }

  render();
  return {
    sync() { render(); if (st.pop) { const mm = m(); if (mm && !xfCuts(mm).some((q) => Math.abs(q.at - st.pop.at) < 0.05)) closePop(); else st.pop.draw(); } },
    setEdit() { st.html = null; render(); },
    pick,
    destroy() { st.dead = true; closePop(); st.drag?.ghost?.remove(); sec.remove(); },
  };
}

if (typeof module !== "undefined" && module.exports) module.exports = { XF_MIN, XF_MAX, XF_KINDS, XF_DIRS, xfCuts, xfItems, xfGroups, xfGroupAt, xfLook, xfAdd, xfRemoveAt, xfClear };
