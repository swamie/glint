"use strict";

const CV_MIN = 0.03;
const CV_SRC_MIN = 0.02;
const CV_COLORS = ["#3b82f6", "#f59e0b", "#10b981", "#ef4444", "#a855f7", "#06b6d4", "#ec4899", "#84cc16"];
const CV_SHAPES = [
  ["9:16", [[720, 1280], [1080, 1920], [1440, 2560], [2160, 3840]]],
  ["1:1", [[720, 720], [1080, 1080], [1440, 1440], [2160, 2160]]],
  ["4:5", [[720, 900], [1080, 1350], [1440, 1800], [2160, 2700]]],
  ["16:9", [[1280, 720], [1920, 1080], [2560, 1440], [3840, 2160]]],
];
const cvShapeName = (id) => (id === "9:16" ? t("9:16 vertical (TikTok, Shorts, Reels)") : id === "1:1" ? t("1:1 square") : id === "4:5" ? t("4:5 portrait") : id === "16:9" ? t("16:9 wide") : id);
const cvLayoutName = (k) => (k === "fill" ? t("Fill") : k === "fit" ? t("Whole picture") : k === "three" ? t("Gameplay and two strips") : k === "two" ? t("Gameplay and one strip") : k);
const cvLayoutHint = (k) => (k === "fill" ? t("The middle of the picture fills the canvas")
  : k === "fit" ? t("The whole picture, with the background above and below")
    : k === "three" ? t("The gameplay in the middle, a zoomed strip above (kill feed) and below (health bar)")
      : k === "two" ? t("The gameplay on top and one zoomed strip below") : "");

const cvClamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const cvEven = (x) => cvClamp(Math.round((+x || 0) / 2) * 2, 16, 4096);
let cvSeq = 0;
const cvNewId = () => `p${Date.now().toString(36)}${(cvSeq++).toString(36)}`;

function cvShapeOf(C) {
  const hit = CV_SHAPES.find(([, sizes]) => sizes.some(([w, h]) => w === C.width && h === C.height));
  return hit ? hit[0] : "custom";
}

function cvCrop(a, src, ax, ay, wide) {
  let sw = cvClamp(wide, CV_SRC_MIN, 1), sh = (sw * src.w) / a / src.h;
  if (sh > 1) { sh = 1; sw = Math.min(1, (a * src.h) / src.w); }
  return { sx: (1 - sw) * ax, sy: (1 - sh) * ay, sw, sh };
}

const cvLayoutsFor = (C) => (C.height / C.width >= 1.2 ? ["fill", "fit", "three", "two"] : ["fill", "fit"]);

function cvLayout(kind, C, src) {
  const band = (y, h, ax, ay, wide) => ({ ...cvCrop(C.width / (h * C.height), src, ax, ay, wide), x: 0, y, w: 1, h });
  if (kind === "three") return [band(0, 0.24, 1, 0, 0.36), band(0.24, 0.5, 0.5, 0.5, 1), band(0.74, 0.26, 0, 1, 0.3)];
  if (kind === "two") return [band(0, 0.7, 0.5, 0.5, 1), band(0.7, 0.3, 0.5, 1, 0.4)];
  if (kind === "fit") {
    const a = src.w / src.h;
    let w = 1, h = C.width / a / C.height;
    if (h > 1) { h = 1; w = (C.height * a) / C.width; }
    return [{ sx: 0, sy: 0, sw: 1, sh: 1, x: (1 - w) / 2, y: (1 - h) / 2, w, h }];
  }
  return [band(0, 1, 0.5, 0.5, 1)];
}

function cvRefit(p, C, src) {
  const a = (p.w * C.width) / (p.h * C.height);
  const ax = p.sw < 0.999 ? cvClamp(p.sx / (1 - p.sw), 0, 1) : 0.5, ay = p.sh < 0.999 ? cvClamp(p.sy / (1 - p.sh), 0, 1) : 0.5;
  const area = Math.max(1, p.sw * src.w * p.sh * src.h);
  let wpx = Math.sqrt(area * a), hpx = wpx / a;
  const k = Math.min(1, src.w / wpx, src.h / hpx);
  wpx *= k;
  hpx *= k;
  const sw = wpx / src.w, sh = hpx / src.h;
  return { ...p, sw, sh, sx: (1 - sw) * ax, sy: (1 - sh) * ay };
}

function cvZoom(p, f) {
  const hi = Math.min(1 / p.sw, 1 / p.sh), lo = Math.min(hi, Math.max(CV_SRC_MIN / p.sw, CV_SRC_MIN / p.sh));
  f = cvClamp(f, lo, hi);
  const sw = p.sw * f, sh = p.sh * f;
  return { ...p, sw, sh, sx: cvClamp(p.sx + (p.sw - sw) / 2, 0, 1 - sw), sy: cvClamp(p.sy + (p.sh - sh) / 2, 0, 1 - sh) };
}

function cvResultDrag(p0, handle, dx, dy) {
  const p = { ...p0 };
  if (handle === "move") {
    p.x = cvClamp(p0.x + dx, CV_MIN - p0.w, 1 - CV_MIN);
    p.y = cvClamp(p0.y + dy, CV_MIN - p0.h, 1 - CV_MIN);
    return p;
  }
  const kx = p0.w / p0.sw, ky = p0.h / p0.sh;
  if (handle.length === 2) {
    const fx = (p0.w + (handle[1] === "e" ? dx : -dx)) / p0.w, fy = (p0.h + (handle[0] === "s" ? dy : -dy)) / p0.h;
    const f = cvClamp(Math.max(fx, fy), CV_MIN / Math.min(p0.w, p0.h), 8 / Math.max(p0.w, p0.h));
    p.w = p0.w * f;
    p.h = p0.h * f;
    if (handle[1] === "w") p.x = p0.x + p0.w - p.w;
    if (handle[0] === "n") p.y = p0.y + p0.h - p.h;
    return p;
  }
  if (handle === "e") { p.w = cvClamp(p0.w + dx, CV_MIN, (1 - p0.sx) * kx); p.sw = p.w / kx; }
  else if (handle === "w") { p.w = cvClamp(p0.w - dx, CV_MIN, (p0.sx + p0.sw) * kx); p.sw = p.w / kx; p.x = p0.x + p0.w - p.w; p.sx = p0.sx + p0.sw - p.sw; }
  else if (handle === "s") { p.h = cvClamp(p0.h + dy, CV_MIN, (1 - p0.sy) * ky); p.sh = p.h / ky; }
  else if (handle === "n") { p.h = cvClamp(p0.h - dy, CV_MIN, (p0.sy + p0.sh) * ky); p.sh = p.h / ky; p.y = p0.y + p0.h - p.h; p.sy = p0.sy + p0.sh - p.sh; }
  return p;
}

function cvSourceDrag(p0, handle, dx, dy) {
  const p = { ...p0 };
  if (handle === "move") {
    p.sx = cvClamp(p0.sx + dx, 0, 1 - p0.sw);
    p.sy = cvClamp(p0.sy + dy, 0, 1 - p0.sh);
    return p;
  }
  const kx = p0.w / p0.sw, ky = p0.h / p0.sh;
  if (handle.length === 2) {
    const east = handle[1] === "e", south = handle[0] === "s";
    const fx = (p0.sw + (east ? dx : -dx)) / p0.sw, fy = (p0.sh + (south ? dy : -dy)) / p0.sh;
    const hi = Math.min((east ? 1 - p0.sx : p0.sx + p0.sw) / p0.sw, (south ? 1 - p0.sy : p0.sy + p0.sh) / p0.sh);
    const f = cvClamp(Math.max(fx, fy), Math.min(hi, CV_SRC_MIN / Math.min(p0.sw, p0.sh)), hi);
    p.sw = p0.sw * f;
    p.sh = p0.sh * f;
    if (!east) p.sx = p0.sx + p0.sw - p.sw;
    if (!south) p.sy = p0.sy + p0.sh - p.sh;
    return p;
  }
  if (handle === "e") { p.sw = cvClamp(p0.sw + dx, CV_SRC_MIN, 1 - p0.sx); p.w = p.sw * kx; }
  else if (handle === "w") { p.sw = cvClamp(p0.sw - dx, CV_SRC_MIN, p0.sx + p0.sw); p.sx = p0.sx + p0.sw - p.sw; p.w = p.sw * kx; p.x = p0.x + p0.w - p.w; }
  else if (handle === "s") { p.sh = cvClamp(p0.sh + dy, CV_SRC_MIN, 1 - p0.sy); p.h = p.sh * ky; }
  else if (handle === "n") { p.sh = cvClamp(p0.sh - dy, CV_SRC_MIN, p0.sy + p0.sh); p.sy = p0.sy + p0.sh - p.sh; p.h = p.sh * ky; p.y = p0.y + p0.h - p.h; }
  return p;
}

function cvCropDrag(p0, handle, dx, dy) {
  if (handle === "move") return { ...p0, sx: cvClamp(p0.sx + dx, 0, 1 - p0.sw), sy: cvClamp(p0.sy + dy, 0, 1 - p0.sh) };
  const min = CV_SRC_MIN * 2;
  let x0 = p0.sx, y0 = p0.sy, x1 = p0.sx + p0.sw, y1 = p0.sy + p0.sh;
  if (handle.includes("w")) x0 = cvClamp(x0 + dx, 0, x1 - min);
  if (handle.includes("e")) x1 = cvClamp(x1 + dx, x0 + min, 1);
  if (handle.includes("n")) y0 = cvClamp(y0 + dy, 0, y1 - min);
  if (handle.includes("s")) y1 = cvClamp(y1 + dy, y0 + min, 1);
  return { ...p0, sx: x0, sy: y0, sw: x1 - x0, sh: y1 - y0 };
}
function cvCropFit(C, src) {
  const p = C.pieces[0];
  if (!p) return C;
  C.width = cvEven(p.sw * src.w);
  C.height = cvEven(p.sh * src.h);
  Object.assign(p, { x: 0, y: 0, w: 1, h: 1 });
  return C;
}

function cvRotOf(p) {
  const r = +p?.r;
  if (!Number.isFinite(r)) return 0;
  const d = ((((r + 180) % 360) + 360) % 360) - 180;
  return Math.abs(d) < 0.01 ? 0 : Math.round(d * 100) / 100;
}
const cvRad = (p) => (cvRotOf(p) * Math.PI) / 180;

function cvCorners(p, C) {
  const W = C.width, H = C.height, cx = (p.x + p.w / 2) * W, cy = (p.y + p.h / 2) * H, hw = (p.w * W) / 2, hh = (p.h * H) / 2;
  const a = cvRad(p), c = Math.cos(a), s = Math.sin(a);
  return [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(([x, y]) => [cx + x * c - y * s, cy + x * s + y * c]);
}

function cvPiecesBox(C, src) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const keyed = (p) => (Array.isArray(p.keys) && p.keys.length && typeof kfPieceBoxes === "function" ? p.keys.map((k) => ({ ...p, ...kfPieceBoxes(k, C, src) })) : []);
  for (const p of C.pieces || []) {
    for (const q of [p, ...keyed(p)]) {
      for (const [x, y] of cvCorners(q, C)) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    }
  }
  return x1 > x0 && y1 > y0 ? { x0, y0, x1, y1 } : null;
}

function cvScaleTo(C, w, h) {
  const k = w / C.width;
  C.width = w;
  C.height = h;
  for (const p of C.pieces) if (Array.isArray(p.keys)) p.keys = p.keys.map((key) => ({ ...key, zoom: key.zoom * k }));
  return C;
}

function cvTrim(C, src) {
  const b = cvPiecesBox(C, src);
  if (!b) return C;
  const bw = b.x1 - b.x0, bh = b.y1 - b.y0, k = Math.min(1, 4096 / bw, 4096 / bh);
  const nw = cvEven(bw * k), nh = cvEven(bh * k);
  if (nw === C.width && nh === C.height && Math.abs(b.x0) < 0.5 && Math.abs(b.y0) < 0.5) return C;
  const W = C.width, H = C.height;
  const fit = (q) => ({ ...q, x: (q.x * W - b.x0) / bw, y: (q.y * H - b.y0) / bh, w: (q.w * W) / bw, h: (q.h * H) / bh });
  C.pieces = C.pieces.map((p) => {
    const q = fit(p);
    if (Array.isArray(p.keys)) q.keys = p.keys.map((key) => ({ ...fit(key), zoom: (key.zoom * nw) / bw }));
    return q;
  });
  C.width = nw;
  C.height = nh;
  return C;
}

function cvResultDragTurned(p0, handle, dx, dy, C) {
  const a = cvRad(p0);
  if (!a || handle === "move") return cvResultDrag(p0, handle, dx, dy);
  const W = C.width, H = C.height, c = Math.cos(a), s = Math.sin(a);
  const px = dx * W, py = dy * H;
  const q = cvResultDrag(p0, handle, (px * c + py * s) / W, (-px * s + py * c) / H);
  const ax = handle.includes("e") ? 0 : handle.includes("w") ? 1 : 0.5, ay = handle.includes("s") ? 0 : handle.includes("n") ? 1 : 0.5;
  const pin = (p) => {
    const ox = (ax - 0.5) * p.w * W, oy = (ay - 0.5) * p.h * H;
    return [(p.x + p.w / 2) * W + ox * c - oy * s, (p.y + p.h / 2) * H + ox * s + oy * c];
  };
  const [x0, y0] = pin(p0), [x1, y1] = pin(q);
  q.x += (x0 - x1) / W;
  q.y += (y0 - y1) / H;
  return q;
}

function cvTurnDrag(r0, mx, my, ax, ay, bx, by, step, free) {
  const d = (Math.atan2(by - my, bx - mx) - Math.atan2(ay - my, ax - mx)) * (180 / Math.PI);
  let r = cvRotOf({ r: r0 + d });
  if (step) r = cvRotOf({ r: Math.round(r / 15) * 15 });
  else if (!free) { const q = Math.round(r / 90) * 90; if (Math.abs(r - q) < 4) r = cvRotOf({ r: q }); }
  return r;
}

function cvPlaceNew(b, C, src, pieces) {
  const a = (b.sw * src.w) / (b.sh * src.h);
  let w = 1, h = C.width / a / C.height;
  if (h > 1) { h = 1; w = (C.height * a) / C.width; }
  const taken = (pieces || []).map((p) => [cvClamp(p.y, 0, 1), cvClamp(p.y + p.h, 0, 1)]).filter(([y0, y1]) => y1 - y0 > 0.001).sort((p, q) => p[0] - q[0]);
  let best = [0, 0], at = 0;
  for (const [y0, y1] of [...taken, [1, 1]]) {
    if (y0 - at > best[1] - best[0]) best = [at, y0];
    at = Math.max(at, y1);
  }
  const y = best[1] - best[0] > 0.001 ? cvClamp(best[0] + (best[1] - best[0] - h) / 2, 0, Math.max(0, 1 - h)) : (1 - h) / 2;
  return { sx: b.sx, sy: b.sy, sw: b.sw, sh: b.sh, x: (1 - w) / 2, y, w, h };
}

function cvSnap(v, targets, tol) {
  let best = v, d = tol;
  for (const x of targets) { const e = Math.abs(x - v); if (e < d) { d = e; best = x; } }
  return best;
}

function cvSnapBox(start, size, targets, tol) {
  let best = start, d = tol;
  for (const o of [0, size / 2, size]) {
    const raw = start + o, hit = cvSnap(raw, targets, tol), e = Math.abs(hit - raw);
    if (hit !== raw && e < d) { d = e; best = hit - o; }
  }
  return best;
}

function cvNorm(c) {
  if (!c || typeof c !== "object" || !Array.isArray(c.pieces)) return null;
  const n = (x, d) => (typeof x === "number" && Number.isFinite(x) ? x : d);
  const pieces = c.pieces.map((p) => {
    if (!p || typeof p !== "object") return null;
    const sw = cvClamp(n(p.sw, 1), CV_SRC_MIN, 1), sh = cvClamp(n(p.sh, 1), CV_SRC_MIN, 1);
    const w = cvClamp(n(p.w, 1), 0.005, 8), h = cvClamp(n(p.h, 1), 0.005, 8);
    const keys = Array.isArray(p.keys) && typeof kfNormPiece === "function" ? kfNormPiece(p) : [];
    return { id: typeof p.id === "string" && p.id ? p.id : cvNewId(), sx: cvClamp(n(p.sx, 0), 0, 1 - sw), sy: cvClamp(n(p.sy, 0), 0, 1 - sh), sw, sh, x: cvClamp(n(p.x, 0), -4, 4), y: cvClamp(n(p.y, 0), -4, 4), w, h, ...(cvRotOf(p) ? { r: cvRotOf(p) } : {}), ...(keys.length ? { keys, smooth: !!p.smooth } : {}) };
  }).filter(Boolean);
  const bg = typeof c.background === "string" && (c.background === "blur" || c.background === "black" || c.background === "none" || /^#[0-9a-f]{6}$/i.test(c.background)) ? c.background : "black";
  return { width: cvEven(c.width), height: cvEven(c.height), background: bg, pieces, ...(c.crop === true && pieces.length === 1 ? { crop: true } : {}) };
}

function cvThumb(C, pieces) {
  const W = 30, H = Math.round((30 * C.height) / C.width), k = Math.min(1, 44 / H);
  const boxes = pieces.map((p, i) => `<rect x="${(p.x * W).toFixed(1)}" y="${(p.y * H).toFixed(1)}" width="${(p.w * W).toFixed(1)}" height="${(p.h * H).toFixed(1)}" fill="${CV_COLORS[i % CV_COLORS.length]}" fill-opacity=".75" stroke="rgba(0,0,0,.45)" stroke-width=".8"${cvRotOf(p) ? ` transform="rotate(${cvRotOf(p)} ${((p.x + p.w / 2) * W).toFixed(1)} ${((p.y + p.h / 2) * H).toFixed(1)})"` : ""}/>`).join("");
  return `<svg class="cv-thumb" viewBox="0 0 ${W} ${H}" width="${Math.round(W * k)}" height="${Math.round(H * k)}" aria-hidden="true"><rect width="${W}" height="${H}" rx="2" fill="rgba(255,255,255,.1)"/>${boxes}</svg>`;
}

function cvPic(m, c, v) {
  const k = c || {}, w = (k.virtual ? k.width : v?.videoWidth) || k.width || 1920, h = (k.virtual ? k.height : v?.videoHeight) || k.height || 1080;
  return typeof emRotOn === "function" && emRotOn(m) ? emRotSize(m.rotation, w, h) : { w, h };
}

function cvTurnFrame(v, r, rc, cap = 2560) {
  if (!v.videoWidth || !v.videoHeight || v.readyState < 2) return false;
  cvTurn(v, v.videoWidth, v.videoHeight, r, rc, v.paused, cap);
  return true;
}
function cvTurn(img, vw, vh, r, rc, fine, cap = 2560) {
  const T = emRotSize(r, vw, vh), k = Math.min(1, cap / Math.max(T.w, T.h));
  const W = Math.max(2, Math.round(T.w * k)), H = Math.max(2, Math.round(T.h * k));
  if (rc.width !== W || rc.height !== H) { rc.width = W; rc.height = H; }
  const g = rc.getContext("2d"), z = emRotZoom(r, W, H) * k;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = "#000";
  g.fillRect(0, 0, W, H);
  g.imageSmoothingQuality = fine ? "high" : "low";
  g.translate(W / 2, H / 2);
  g.rotate((emRotNorm(r.deg) * Math.PI) / 180);
  g.scale(z, z);
  g.drawImage(img, -vw / 2, -vh / 2, vw, vh);
  g.setTransform(1, 0, 0, 1, 0, 0);
}
const CV_BG_ZOOM = 1.12;
function cvDrawPiece(ctx, img, fw, fh, p, a, W, H) {
  if (!a) { ctx.drawImage(img, p.sx * fw, p.sy * fh, p.sw * fw, p.sh * fh, p.x * W, p.y * H, p.w * W, p.h * H); return; }
  ctx.save();
  ctx.translate((p.x + p.w / 2) * W, (p.y + p.h / 2) * H);
  ctx.rotate(a);
  ctx.drawImage(img, p.sx * fw, p.sy * fh, p.sw * fw, p.sh * fh, (-p.w * W) / 2, (-p.h * H) / 2, p.w * W, p.h * H);
  ctx.restore();
}

function cvGate(fn) {
  let ev = null, raf = 0;
  const run = () => { raf = 0; const e = ev; ev = null; if (e) fn(e); };
  const g = (e) => { ev = e; if (!raf) raf = requestAnimationFrame(run); };
  g.flush = () => { if (raf) { cancelAnimationFrame(raf); raf = 0; } run(); };
  return g;
}

function cvMount(root, c, P) {
  const box = root.querySelector(".player"), pane = root.querySelector(".v-edit");
  let v = P.v || box?.querySelector("video");
  if (!box || !v || !pane) return null;
  // The blurred background is an element of its own under the pieces: a small canvas of the clip, blurred and
  // darkened by CSS. (Blurring inside the pieces' canvas with ctx.filter, on a canvas too small for the browser
  // to keep on the graphics card, copied every video frame back to memory: the preview stuttered badly.)
  v.insertAdjacentHTML("afterend", `<div class="cv-bgw" hidden><canvas class="cv-bg"></canvas></div><canvas class="cv-view" hidden></canvas>`);
  box.querySelector(".p-audio").insertAdjacentHTML("beforebegin", `<div class="cv-layer" hidden></div>`);
  const view = box.querySelector(".cv-view"), layer = box.querySelector(".cv-layer");
  const bgw = box.querySelector(".cv-bgw"), bg = bgw.querySelector(".cv-bg");
  bg.style.transform = `scale(${CV_BG_ZOOM})`;
  const hasFrames = typeof v.requestVideoFrameCallback === "function";
  const panel = document.createElement("section");
  panel.className = "e-sec e-cv";
  pane.insertBefore(panel, pane.querySelector(".e-ov") || pane.querySelector(".e-export"));
  const bar = box.querySelector(".ov-bar");
  bar?.insertAdjacentHTML("afterbegin", `<button type="button" class="ov-tool cv-tool" data-cv-arrange hidden title="${esc(t("Arrange the canvas pieces"))}" aria-label="${esc(t("Arrange the canvas pieces"))}" aria-pressed="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3h10v18H7zM7 9h10M7 15h10"/></svg></button><span class="ov-sep cv-sep" hidden></span>`);
  const barBtn = bar?.querySelector("[data-cv-arrange]"), barSep = bar?.querySelector(".cv-sep");

  const st = {
    editing: false, arrange: false, view: "result", draw: false, sel: null, custom: false,
    W: 0, H: 0, drag: null, band: null, lastPanel: "", lastLayer: "", lastT: -1, dirty: true, dead: false, wheel: null,
    drawAt: 0, bgAt: 0, bgDirty: true, bgSig: "",
  };
  const m = () => P.model;
  const turned = () => typeof emRotOn === "function" && emRotOn(m());
  let autoC = null;
  function autoCanvas() {
    const mm = m();
    if (!mm || mm.canvas || !turned()) return null;
    const s = src();
    if (!autoC || autoC.width !== s.w || autoC.height !== s.h) autoC = { auto: true, width: s.w, height: s.h, background: "black", pieces: [{ id: "cv-turned", sx: 0, sy: 0, sw: 1, sh: 1, x: 0, y: 0, w: 1, h: 1 }] };
    return autoC;
  }
  const cv = () => m()?.canvas || autoCanvas();
  const src = () => cvPic(m(), c, v);
  const turnCv = document.createElement("canvas");
  function frameSrc() {
    if (!turned()) return { img: v, fw: v.videoWidth || src().w, fh: v.videoHeight || src().h };
    return cvTurnFrame(v, m().rotation, turnCv) ? { img: turnCv, fw: turnCv.width, fh: turnCv.height } : null;
  }
  const piece = (id) => cv()?.pieces.find((p) => p.id === id) || null;
  const shown = (p, tm = P.time()) => (p && kfHas(p) ? kfPieceAt(p, tm, cv(), src()) : p);
  const on = () => st.editing && !!cv();
  const srcView = () => on() && st.arrange && st.view === "source";

  function begin() {
    const mm = m();
    const tx = { before: emState(mm), undo: mm.undo.slice(), redo: mm.redo.slice() };
    emSnapshot(mm);
    return tx;
  }
  function finish(tx) {
    const mm = m();
    if (!mm || !tx) return false;
    if (mm.canvas?.background === "none" && !mm.canvas.crop) cvTrim(mm.canvas, src());
    if (emState(mm) === tx.before) { mm.undo = tx.undo; mm.redo = tx.redo; refresh(); return false; }
    P.edSync("canvas");
    return true;
  }
  const change = (fn) => { if (!m()) return false; const tx = begin(); fn(m()); return finish(tx); };
  const withIds = (pieces) => pieces.map((p) => ({ id: cvNewId(), ...p }));

  function place() {
    const br = box.getBoundingClientRect(), vr = typeof fxRect === "function" ? fxRect(v) : v.getBoundingClientRect(), C = cv(), s = src();
    if (!vr.width || !vr.height || !C) return false;
    const aw = srcView() ? s.w : C.width, ah = srcView() ? s.h : C.height;
    const k = Math.min(vr.width / aw, vr.height / ah), W = aw * k, H = ah * k;
    const left = vr.left - br.left + (vr.width - W) / 2, top = vr.top - br.top + (vr.height - H) / 2;
    Object.assign(st, { W, H });
    const css = { left: `${left}px`, top: `${top}px`, width: `${W}px`, height: `${H}px` };
    Object.assign(layer.style, css);
    if (!srcView() || turned()) {
      Object.assign(view.style, css);
      const dpr = window.devicePixelRatio || 1;
      const pw = Math.max(2, Math.min(aw, Math.round(W * dpr))), ph = Math.max(2, Math.round((pw * ah) / aw));
      if (view.width !== pw || view.height !== ph) { view.width = pw; view.height = ph; }
      Object.assign(bgw.style, css);
      const bw = Math.max(160, Math.ceil(Math.sqrt((24000 * C.width) / C.height))), bh = Math.max(2, Math.round((bw * C.height) / C.width));
      if (bg.width !== bw || bg.height !== bh) { bg.width = bw; bg.height = bh; st.bgDirty = true; }
      styleBg();
    }
    return true;
  }
  function styleBg() {
    const C = cv();
    if (!C) return;
    const blur = C.background === "blur";
    const color = !blur && /^#[0-9a-f]{6}$/i.test(C.background) ? C.background : "#000";
    const look = v.style.filter && v.style.filter !== "none" ? `${v.style.filter} ` : "";
    const css = blur ? `${look}blur(${(0.02 * st.H).toFixed(2)}px) brightness(0.7)` : "";
    const sig = `${blur}|${color}|${css}`;
    if (sig === st.bgSig) return;
    st.bgSig = sig;
    bg.hidden = !blur;
    bgw.style.background = color;
    bg.style.filter = css;
    st.bgDirty = true;
  }

  function draw() {
    if (st.dead || !on() || (srcView() && !turned()) || (P.waits && P.waits())) return;
    const C = cv(), s = src(), W = view.width, H = view.height;
    const ctx = view.getContext("2d");
    const tnow = performance.now();
    st.dirty = false;
    st.lastT = v.currentTime;
    st.drawAt = tnow;
    const fr = v.readyState >= 2 ? frameSrc() : null, ready = !!fr;
    if (srcView()) {
      ctx.clearRect(0, 0, W, H);
      if (ready) ctx.drawImage(fr.img, 0, 0, W, H);
      return;
    }
    if (C.background === "blur" && ready && (st.bgDirty || tnow - st.bgAt > 32)) {
      const bw = bg.width, bh = bg.height, k = Math.max(bw / s.w, bh / s.h), dw = s.w * k, dh = s.h * k;
      bg.getContext("2d").drawImage(fr.img, (bw - dw) / 2, (bh - dh) / 2, dw, dh);
      st.bgAt = tnow;
      st.bgDirty = false;
    }
    ctx.clearRect(0, 0, W, H);
    if (!ready) return;
    ctx.imageSmoothingQuality = v.paused ? "high" : "low";
    const tm = P.lookTime ? P.lookTime() : P.time();
    const { img, fw, fh } = fr;
    for (const p0 of C.pieces) {
      const p = typeof zmPieceNow === "function" && !C.auto ? zmPieceNow(m(), p0, tm, C, src()) : shown(p0, tm);
      cvDrawPiece(ctx, img, fw, fh, p, cvRad(p0), W, H);
    }
  }
  const onFrameOf = (x) => { const f = () => { if (st.dead) return; if (x === v) draw(); x.requestVideoFrameCallback(f); }; return f; };
  const vidsAll = () => [...box.querySelectorAll("video")];
  if (hasFrames) for (const x of vidsAll()) x.requestVideoFrameCallback(onFrameOf(x));
  const onSeeked = (e) => { if (e && e.target !== v) return; st.dirty = true; st.bgDirty = true; draw(); };
  const hook = (x, on) => { for (const ev of ["seeked", "loadeddata", "pause"]) (on ? x.addEventListener : x.removeEventListener).call(x, ev, onSeeked); };
  for (const x of vidsAll()) hook(x, true);
  const unVideo = typeof P.onVideo === "function" ? P.onVideo((nv) => { v = nv; st.dirty = true; st.bgDirty = true; if (on()) { place(); draw(); } }) : null;

  const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
  const rectOf = (p) => (st.view === "source" ? { x: p.sx, y: p.sy, w: p.sw, h: p.sh } : p);
  const boxCss = (r, deg = 0) => `left:${(r.x * 100).toFixed(3)}%;top:${(r.y * 100).toFixed(3)}%;width:${(r.w * 100).toFixed(3)}%;height:${(r.h * 100).toFixed(3)}%${deg ? `;transform:rotate(${deg}deg)` : ""}`;
  function renderLayer() {
    const show = on() && st.arrange;
    layer.hidden = !show;
    box.classList.toggle("cv-arranging", show);
    box.classList.toggle("cv-src", srcView());
    layer.classList.toggle("drawing", show && st.draw);
    layer.classList.toggle("crop", show && !!cv().crop && st.view === "source");
    if (!show) { st.lastLayer = ""; layer.innerHTML = ""; return; }
    const tm = P.time();
    const html = cv().pieces.map((p, i) => `<div class="cv-box${p.id === st.sel ? " on" : ""}${kfHas(p) ? " kf-moving" : ""}" data-cv-id="${esc(p.id)}" style="--cvc:${CV_COLORS[i % CV_COLORS.length]};${boxCss(rectOf(shown(p, tm)), st.view === "source" ? 0 : cvRotOf(p))}"><b>${i + 1}</b>${p.id === st.sel ? HANDLES.map((h) => `<i class="cv-h cv-h-${h}" data-cv-h="${h}"></i>`).join("") + (st.view === "source" || cv().crop ? "" : `<i class="cv-h cv-h-rot" data-cv-h="rot" title="${esc(t("Rotate (Shift: 15° steps)"))}"></i>`) : ""}</div>`).join("")
      + (st.band ? `<div class="cv-band" style="${boxCss(st.band)}"></div>` : "");
    if (html !== st.lastLayer) { st.lastLayer = html; layer.innerHTML = html; }
  }

  function refresh() {
    if (st.dead) return;
    const active = on();
    view.hidden = !active || (srcView() && !turned());
    bgw.hidden = !active || srcView();
    box.classList.toggle("cv-on", active && (!srcView() || turned()));
    st.bgDirty = true;
    if (barBtn) { barBtn.hidden = barSep.hidden = !active || !!cv()?.auto; barBtn.classList.toggle("on", st.arrange); barBtn.setAttribute("aria-pressed", String(st.arrange)); }
    if (active) { place(); st.dirty = true; draw(); }
    renderLayer();
    renderPanel();
  }

  function setArrange(yes, viewName) {
    yes = !!yes && on() && !cv().auto;
    if (yes && !st.arrange) { P.ov?.setTool?.("select"); P.ov?.select?.(null); }
    st.arrange = yes;
    if (viewName) st.view = viewName;
    if (!yes) { st.draw = false; st.band = null; st.drag = null; st.view = "result"; }
    refresh();
    P.ov?.sync("canvas");
  }
  function select(id) {
    st.sel = id && piece(id) ? id : null;
    renderLayer();
    renderPanel();
  }
  function removePiece(id) {
    if (!piece(id)) return false;
    if (st.sel === id) st.sel = null;
    return change((mm) => { mm.canvas.pieces = mm.canvas.pieces.filter((p) => p.id !== id); });
  }

  const at = (e) => { const r = layer.getBoundingClientRect(); return { fx: (e.clientX - r.left) / (r.width || 1), fy: (e.clientY - r.top) / (r.height || 1) }; };
  layer.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !on()) return;
    e.preventDefault();
    e.stopPropagation();
    if (cv().crop && st.view !== "source") return;
    const q = at(e);
    if (st.draw) {
      st.drag = { kind: "new", x0: cvClamp(q.fx, 0, 1), y0: cvClamp(q.fy, 0, 1) };
      st.band = { x: st.drag.x0, y: st.drag.y0, w: 0, h: 0 };
    } else {
      const el = e.target.closest?.(".cv-box");
      if (!el) return select(null);
      const id = el.dataset.cvId, handle = e.target.closest?.("[data-cv-h]")?.dataset.cvH || "move";
      if (st.sel !== id) select(id);
      const tm = P.time();
      st.drag = { kind: "piece", id, handle, x0: q.fx, y0: q.fy, p0: { ...shown(piece(id), tm) }, own: { ...piece(id) }, tm, tx: begin() };
    }
    try { layer.setPointerCapture(e.pointerId); } catch {}
    box.classList.add("cv-dragging");
    renderLayer();
  });
  function snapTargets(id, axis) {
    const out = [0, 0.5, 1];
    for (const p of cv().pieces) if (p.id !== id) out.push(axis === "x" ? p.x : p.y, axis === "x" ? p.x + p.w : p.y + p.h);
    return out;
  }
  const dragG = cvGate((e) => {
    const d = st.drag;
    if (!d) return;
    const q = at(e);
    if (d.kind === "new") {
      const x1 = cvClamp(q.fx, 0, 1), y1 = cvClamp(q.fy, 0, 1);
      st.band = { x: Math.min(d.x0, x1), y: Math.min(d.y0, y1), w: Math.abs(x1 - d.x0), h: Math.abs(y1 - d.y0) };
      return renderLayer();
    }
    const p = piece(d.id);
    if (!p) return;
    let dx = q.fx - d.x0, dy = q.fy - d.y0;
    let next;
    if (st.view === "source") next = cv().crop ? cvCropDrag(d.p0, d.handle, dx, dy) : cvSourceDrag(d.p0, d.handle, dx, dy);
    else if (d.handle === "rot") {
      const C = cv(), p0 = d.p0, mx = (p0.x + p0.w / 2) * C.width, my = (p0.y + p0.h / 2) * C.height;
      next = { ...p0, r: cvTurnDrag(cvRotOf(p0), mx, my, d.x0 * C.width, d.y0 * C.height, q.fx * C.width, q.fy * C.height, e.shiftKey, e.altKey) };
      const deg = panel.querySelector('[data-cv="prot"]');
      if (deg) deg.value = String(next.r);
    } else {
      const turnedP = !!cvRotOf(d.p0);
      if (!e.altKey && (!turnedP || d.handle === "move")) {
        const tx = 7 / (st.W || 1), ty = 7 / (st.H || 1), p0 = d.p0;
        if (d.handle === "move") {
          dx = cvSnapBox(p0.x + dx, p0.w, snapTargets(d.id, "x"), tx) - p0.x;
          dy = cvSnapBox(p0.y + dy, p0.h, snapTargets(d.id, "y"), ty) - p0.y;
        } else if (d.handle === "e") dx = cvSnap(p0.x + p0.w + dx, snapTargets(d.id, "x"), tx) - p0.x - p0.w;
        else if (d.handle === "w") dx = cvSnap(p0.x + dx, snapTargets(d.id, "x"), tx) - p0.x;
        else if (d.handle === "s") dy = cvSnap(p0.y + p0.h + dy, snapTargets(d.id, "y"), ty) - p0.y - p0.h;
        else if (d.handle === "n") dy = cvSnap(p0.y + dy, snapTargets(d.id, "y"), ty) - p0.y;
      }
      next = cvResultDragTurned(d.p0, d.handle, dx, dy, cv());
    }
    Object.assign(p, !cv().crop && kfHas(d.own) ? { ...kfPieceSet(d.own, d.tm, next, cv(), src()), r: cvRotOf(next) } : next);
    if (cv().crop) { cvCropFit(cv(), src()); const sz = panel.querySelector(".cv-size"); if (sz) sz.textContent = `${cv().width} × ${cv().height}`; }
    st.dirty = true;
    draw();
    renderLayer();
  });
  layer.addEventListener("pointermove", (e) => { if (st.drag) dragG(e); });
  const dragEnd = (e) => {
    dragG.flush();
    const d = st.drag;
    box.classList.remove("cv-dragging");
    if (!d) return;
    st.drag = null;
    try { layer.releasePointerCapture(e.pointerId); } catch {}
    if (d.kind === "new") {
      const b = st.band;
      st.band = null;
      st.draw = false;
      if (b && b.w >= CV_SRC_MIN && b.h >= CV_SRC_MIN) {
        const id = cvNewId();
        change((mm) => { mm.canvas.pieces.push({ id, ...cvPlaceNew({ sx: b.x, sy: b.y, sw: b.w, sh: b.h }, mm.canvas, src(), mm.canvas.pieces) }); });
        st.sel = id;
        st.view = "result";
        refresh();
        P.ov?.sync("canvas");
      } else refresh();
      return;
    }
    finish(d.tx);
  };
  layer.addEventListener("pointerup", dragEnd);
  layer.addEventListener("pointercancel", dragEnd);
  layer.addEventListener("dblclick", (e) => {
    const el = e.target.closest?.(".cv-box");
    if (!el || st.draw) return;
    st.sel = el.dataset.cvId;
    setArrange(true, st.view === "source" ? "result" : "source");
  });
  layer.addEventListener("wheel", (e) => {
    const el = e.target.closest?.(".cv-box"), p = el && piece(el.dataset.cvId);
    if (!p || st.view !== "result" || st.drag || cv().crop) return;
    e.preventDefault();
    if (!st.wheel) st.wheel = { tx: begin(), timer: 0 };
    clearTimeout(st.wheel.timer);
    const tm = P.time(), z = cvZoom(shown(p, tm), e.deltaY > 0 ? 1.06 : 1 / 1.06);
    Object.assign(p, kfHas(p) ? kfPieceSet(p, tm, z, cv(), src()) : z);
    st.dirty = true;
    draw();
    st.wheel.timer = setTimeout(() => { const w = st.wheel; st.wheel = null; finish(w.tx); }, 350);
  }, { passive: false });

  const presets = () => (Array.isArray(S.settings?.canvas_presets) ? S.settings.canvas_presets : []);
  function renderPanel() {
    if (st.dead) return;
    const mm = m(), C = mm?.canvas || null;
    let html = `<div class="e-title">${esc(t("Canvas"))}</div>`;
    if (!mm) html += `<div class="small">${esc(t("Loading…"))}</div>`;
    else {
      const r = mm.rotation, deg = emRotOn(mm) ? emRotNorm(r.deg) : 0, rest = emRotSplit(r).rest;
      const RL = "M4 4v5h5M4.6 9A8 8 0 1 1 4 13", RR = "M20 4v5h-5M19.4 9A8 8 0 1 0 20 13";
      const ib = (act, path, label) => `<button type="button" class="btn sm cv-turn" data-cv-act="${act}" title="${esc(label)}" aria-label="${esc(label)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg></button>`;
      html += `<div class="cv-row cv-rot"><span>${esc(t("Rotation"))}</span>${ib("rot-left", RL, t("Rotate left 90°"))}${ib("rot-right", RR, t("Rotate right 90°"))}<input type="number" class="ov-num" min="-180" max="180" step="1" data-cv="deg" value="${deg}" aria-label="${esc(t("Angle"))}"><span class="ov-dash">°</span>${deg ? `<button type="button" class="btn sm" data-cv-act="rot-reset">${esc(t("Reset"))}</button>` : ""}</div>`;
      html += `<input type="range" class="cv-rot-range" min="-180" max="180" step="0.5" data-cv="degr" value="${deg}" aria-label="${esc(t("Angle"))}">`;
      if (rest) html += `<label class="cv-row cv-check"><input type="checkbox" data-cv="fill"${r.fill ? " checked" : ""}><span>${esc(t("Zoom to fill"))}</span></label>`;
      const shape = !C ? "off" : C.crop ? "crop" : st.custom ? "custom" : cvShapeOf(C);
      const opt = (val, label, cur) => `<option value="${esc(val)}"${val === cur ? " selected" : ""}>${esc(label)}</option>`;
      html += `<label class="cv-row"><span>${esc(t("Shape"))}</span><select data-cv="shape">${opt("off", t("Same as the clip"), shape)}${opt("crop", t("Crop to a part of the picture"), shape)}${CV_SHAPES.map(([id]) => opt(id, cvShapeName(id), shape)).join("")}${opt("custom", t("Custom size"), shape)}</select></label>`;
      if (!C) {
        html += `<div class="small">${esc(t("Pick a shape for a vertical video."))}</div>`;
        html += `<div class="ov-btns"><button type="button" class="btn sm" data-cv-act="transform">${esc(t("Transform"))}</button></div>`;
      }
      else if (C.crop) {
        html += `<div class="cv-row"><span>${esc(t("Size"))}</span><b class="cv-size">${C.width} × ${C.height}</b></div>`;
        html += `<div class="seg cv-views" role="group" aria-label="${esc(t("What the player shows"))}"><button type="button" class="${srcView() ? "on" : ""}" data-cv-view="source">${esc(t("Choose the part"))}</button><button type="button" class="${srcView() ? "" : "on"}" data-cv-view="result">${esc(t("See the result"))}</button></div>`;
        html += `<div class="small">${esc(t("Drag the box, its edges or its corners. What is outside is cut away."))}</div>`;
      } else {
        if (shape === "custom") {
          html += `<div class="cv-row"><span>${esc(t("Size"))}</span><input type="number" class="ov-num" min="16" max="4096" step="2" data-cv="w" value="${C.width}" aria-label="${esc(t("Width"))}"><span class="ov-dash">×</span><input type="number" class="ov-num" min="16" max="4096" step="2" data-cv="h" value="${C.height}" aria-label="${esc(t("Height"))}"></div>`;
        } else {
          const sizes = CV_SHAPES.find(([id]) => id === shape)[1];
          html += `<label class="cv-row"><span>${esc(t("Size"))}</span><select data-cv="size">${sizes.map(([w, h], i) => opt(`${w}x${h}`, `${w} × ${h}${i === 1 ? ` (${t("usual")})` : ""}`, `${C.width}x${C.height}`)).join("")}</select></label>`;
        }
        const s = src();
        html += `<div class="cv-row"><span>${esc(t("Layout"))}</span><div class="cv-layouts">${cvLayoutsFor(C).map((k) => `<button type="button" class="cv-lay" data-cv-layout="${k}" title="${esc(`${cvLayoutName(k)}: ${cvLayoutHint(k)}`)}" aria-label="${esc(cvLayoutName(k))}">${cvThumb(C, cvLayout(k, C, s))}</button>`).join("")}</div></div>`;
        const bgKind = C.background === "blur" || C.background === "black" || C.background === "none" ? C.background : "color";
        html += `<label class="cv-row"><span>${esc(t("Background"))}</span><select data-cv="bg">${opt("blur", t("The clip, blurred"), bgKind)}${opt("black", t("Black"), bgKind)}${opt("color", t("A color"), bgKind)}${opt("none", t("None (fit canvas to picture)"), bgKind)}</select>${bgKind === "color" ? `<input type="color" class="ov-pick" data-cv="bgcolor" value="${esc(C.background)}" aria-label="${esc(t("Background color"))}">` : ""}</label>`;
        html += `<div class="ov-btns"><button type="button" class="btn sm${st.arrange && !st.draw ? " on" : ""}" data-cv-act="arrange" aria-pressed="${st.arrange && !st.draw}">${esc(st.arrange ? t("Done arranging") : t("Arrange the pieces"))}</button><button type="button" class="btn sm${st.draw ? " on" : ""}" data-cv-act="add" aria-pressed="${st.draw}">${esc(t("Add a piece"))}</button></div>`;
        if (st.draw) html += `<div class="small">${esc(t("Drag a box on the clip's picture around what the new piece should show."))}</div>`;
        else if (st.arrange) {
          html += `<div class="seg cv-views" role="group" aria-label="${esc(t("What the player shows"))}"><button type="button" class="${st.view === "result" ? "on" : ""}" data-cv-view="result">${esc(t("The canvas"))}</button><button type="button" class="${st.view === "source" ? "on" : ""}" data-cv-view="source">${esc(t("The clip's picture"))}</button></div>`;
          html += `<div class="small">${esc(st.view === "result"
            ? t("Drag a piece to move it, a corner to resize it, an edge to crop it. The mouse wheel zooms.")
            : t("Drag a box to choose what its piece shows. A corner zooms, an edge crops."))}</div>`;
        }
        if (st.arrange && C.pieces.length) {
          html += `<div class="ov-list cv-list" role="list">${C.pieces.map((p, i) => `<div role="listitem" class="ov-item${p.id === st.sel ? " on" : ""}" data-cv-pick="${esc(p.id)}"><span class="cv-dot" style="background:${CV_COLORS[i % CV_COLORS.length]}"></span><span class="ov-in">${esc(t("Piece {n}", { n: i + 1 }))}</span>${i < C.pieces.length - 1 ? `<button type="button" class="cv-mini" data-cv-front="${esc(p.id)}" title="${esc(t("Bring to the front"))}" aria-label="${esc(t("Bring to the front"))}">↑</button>` : ""}<button type="button" class="cv-mini" data-cv-del="${esc(p.id)}" title="${esc(t("Remove this piece"))}" aria-label="${esc(t("Remove this piece"))}">×</button></div>`).join("")}</div>`;
        }
        const sp = st.arrange && !st.draw ? piece(st.sel) : null;
        if (sp) {
          const now = shown(sp), pr = cvRotOf(sp), sc = Math.round((100 * now.w * C.width) / Math.max(1e-9, now.sw * s.w));
          html += `<div class="cv-row cv-rot cv-prot"><span>${esc(t("Rotation"))}</span>${ib("prot-left", RL, t("Rotate left 90°"))}${ib("prot-right", RR, t("Rotate right 90°"))}<input type="number" class="ov-num" min="-180" max="180" step="1" data-cv="prot" value="${pr}" aria-label="${esc(t("Rotation"))}"><span class="ov-dash">°</span>${pr ? `<button type="button" class="btn sm" data-cv-act="prot-reset">${esc(t("Reset"))}</button>` : ""}</div>`;
          html += `<div class="cv-row cv-pscale"><span>${esc(t("Scale"))}</span><input type="number" class="ov-num" min="1" max="2000" step="1" data-cv="pscale" value="${sc}" aria-label="${esc(t("Scale"))}"><span class="ov-dash">%</span></div>`;
          const D = mm.duration || 1, tm = P.time();
          html += `<div class="ov-when kf-piece"><div class="cv-row"><span>${esc(t("Piece {n}", { n: C.pieces.indexOf(sp) + 1 }))}</span></div>`
            + `<div class="ov-rbar kf-bar" title="${esc(t("Drag here to scrub. Drag a diamond to move its keyframe"))}"><div class="ov-rnow" style="left:${cvClamp((tm / D) * 100, 0, 100)}%"></div>${kfDiamonds(sp.keys, D, tm)}</div>`
            + `${kfControls(sp.keys, tm, sp.smooth)}</div>`;
        }
      }
      const mine = presets();
      if ((mine.length || C) && !C?.crop) {
        html += `<div class="cv-row cv-mine"><span>${esc(t("My layouts"))}</span><div class="cv-chips">${mine.map((p) => `<span class="cv-chip"><button type="button" data-cv-preset="${esc(p.id)}" title="${esc(`${p.canvas?.width} × ${p.canvas?.height}`)}">${esc(p.name)}</button><button type="button" class="cv-mini" data-cv-unsave="${esc(p.id)}" title="${esc(t("Delete this layout"))}" aria-label="${esc(t("Delete this layout"))}">×</button></span>`).join("")}${C ? `<button type="button" class="btn sm" data-cv-act="save">${esc(t("Save this layout…"))}</button>` : ""}</div></div>`;
      }
    }
    const busy = document.activeElement?.matches?.(".e-cv input:not([type=color]), .e-cv select");
    if (html !== st.lastPanel && !busy) { st.lastPanel = html; panel.innerHTML = html; }
  }

  function setSize(w, h) {
    w = cvEven(w);
    h = cvEven(h);
    change((mm) => {
      const s = src();
      if (mm.canvas?.background === "none") mm.canvas.background = "black";
      if (!mm.canvas) {
        const C = { width: w, height: h, background: "blur", pieces: [] };
        C.pieces = withIds(cvLayout("fill", C, s));
        mm.canvas = C;
      } else {
        delete mm.canvas.crop;
        const C0 = { width: mm.canvas.width, height: mm.canvas.height };
        mm.canvas.width = w;
        mm.canvas.height = h;
        mm.canvas.pieces = mm.canvas.pieces.map((p) => kfPieceRefit(cvRefit(p, mm.canvas, s), C0, mm.canvas, s));
      }
    });
  }
  function applyPreset(id) {
    const saved = presets().find((p) => p.id === id), C = cvNorm(saved?.canvas);
    if (!C) return;
    const s = src();
    C.pieces = C.pieces.map((p) => ({ ...cvRefit(p, C, s), id: cvNewId() }));
    st.custom = cvShapeOf(C) === "custom";
    st.sel = null;
    change((mm) => { mm.canvas = C; });
  }
  async function savePreset() {
    const C = cv();
    if (!C) return;
    const name = await askText(t("Name this layout"), "", t("Save"));
    if (!name || st.dead || !cv()) return;
    const now = cv();
    const entry = { id: cvNewId(), name, canvas: { width: now.width, height: now.height, background: now.background, pieces: now.pieces.map(({ id, keys, smooth, ...rest }) => rest) } };
    S.settings.canvas_presets = [...presets().filter((p) => p.name !== name), entry];
    saveSettings();
    st.lastPanel = "";
    renderPanel();
    flash(t("Layout saved. It is under “My layouts” in every clip."));
  }
  async function unsavePreset(id) {
    const saved = presets().find((p) => p.id === id);
    if (!saved || !(await ask(t("Delete the layout “{name}”?", { name: saved.name }), t("Delete")))) return;
    S.settings.canvas_presets = presets().filter((p) => p.id !== id);
    saveSettings();
    st.lastPanel = "";
    renderPanel();
  }

  function keyAction(act, value) {
    const p = piece(st.sel), tm = P.time(), C = cv();
    if (!p || !C) return;
    if (act === "prev" || act === "next") {
      const to = act === "prev" ? kfPrev(p.keys, tm) : kfNext(p.keys, tm);
      if (to !== null) P.seek(to, false, true);
      refresh();
      return;
    }
    change(() => {
      const now = shown(p, tm);
      if (act === "add") p.keys = kfPut(p.keys, tm, kfPieceKey(now, C, src()));
      else if (act === "smooth") p.smooth = !!value;
      else if (act === "remove") {
        const keys = kfDrop(p.keys || [], tm);
        if (keys.length) p.keys = keys;
        else {
          Object.assign(p, { sx: now.sx, sy: now.sy, sw: now.sw, sh: now.sh, x: now.x, y: now.y, w: now.w, h: now.h });
          delete p.keys;
          delete p.smooth;
        }
      }
    });
  }
  const keySig = (tm) => { const p = st.arrange ? piece(st.sel) : null; return p ? `${kfIndexAt(p.keys, tm)}|${kfPrev(p.keys, tm)}|${kfNext(p.keys, tm)}` : ""; };
  panel.addEventListener("pointerdown", (e) => {
    const bar = e.target.closest?.(".kf-bar");
    if (!bar || e.button !== 0 || !m()) return;
    e.preventDefault();
    const dia = e.target.closest("[data-kf-t]"), r = bar.getBoundingClientRect(), D = m().duration || 0;
    const timeAt = (x) => cvClamp((x - r.left) / (r.width || 1), 0, 1) * D;
    P.seek(dia ? +dia.dataset.kfT : timeAt(e.clientX), false, !!dia);
    refresh();
    const p = dia ? piece(st.sel) : null;
    let at = dia ? +dia.dataset.kfT : 0, tx = null;
    const move = cvGate((ev) => {
      if (st.dead || !m()) return;
      if (!p) return P.seek(timeAt(ev.clientX), false, false);
      if (!tx) { if (Math.abs(ev.clientX - e.clientX) < 3) return; tx = begin(); }
      const now = kfRetime(p.keys, at, timeAt(ev.clientX), D);
      if (now === at) return;
      at = now;
      P.seek(at, false, true);
      st.dirty = true;
      draw();
      renderLayer();
      st.lastPanel = "";
      renderPanel();
    });
    const up = () => {
      for (const ev of ["pointermove", "pointerup", "pointercancel"]) window.removeEventListener(ev, ev === "pointermove" ? move : up, true);
      move.flush();
      if (tx) finish(tx); else refresh();
    };
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
  });

  panel.addEventListener("mousedown", (e) => { if (e.target.closest("button")) e.preventDefault(); });
  panel.addEventListener("click", (e) => {
    const kb = e.target.closest("button[data-kf]");
    if (kb) { keyAction(kb.dataset.kf); return; }
    const b = e.target.closest("button, [data-cv-pick]");
    if (!b || !m()) return;
    const d = b.dataset;
    if (d.cvLayout) { st.sel = null; change((mm) => { mm.canvas.pieces = withIds(cvLayout(d.cvLayout, mm.canvas, src())); }); }
    else if (d.cvAct === "arrange") setArrange(!st.arrange || st.draw, "result");
    else if (d.cvAct === "add") { if (st.draw) { st.draw = false; refresh(); P.ov?.sync("canvas"); } else { st.draw = true; st.sel = null; setArrange(true, "source"); } }
    else if (d.cvAct === "save") savePreset();
    else if (d.cvAct === "rot-left") rotateBy(-90);
    else if (d.cvAct === "rot-right") rotateBy(90);
    else if (d.cvAct === "rot-reset") change((mm) => turnTo(mm, 0));
    else if (d.cvAct === "transform") transform();
    else if (d.cvAct === "prot-left") turnPiece((r) => r - 90);
    else if (d.cvAct === "prot-right") turnPiece((r) => r + 90);
    else if (d.cvAct === "prot-reset") turnPiece(() => 0);
    else if (d.cvView) { st.draw = false; if (cv()?.crop && d.cvView === "result") setArrange(false); else setArrange(true, d.cvView); }
    else if (d.cvFront) change((mm) => { const p = mm.canvas.pieces.find((x) => x.id === d.cvFront); if (p) mm.canvas.pieces = [...mm.canvas.pieces.filter((x) => x !== p), p]; });
    else if (d.cvDel) removePiece(d.cvDel);
    else if (d.cvPreset) applyPreset(d.cvPreset);
    else if (d.cvUnsave) unsavePreset(d.cvUnsave);
    else if (d.cvPick) select(d.cvPick);
  });
  panel.addEventListener("change", (e) => {
    const el = e.target, k = el.dataset?.cv;
    if (el.dataset?.kf === "smooth") { el.blur(); keyAction("smooth", el.checked); return; }
    if (!k || !m()) return;
    if (k === "deg" || k === "degr" || k === "fill") {
      if (k === "fill") change((mm) => turnTo(mm, mm.rotation?.deg || 0, el.checked));
      else if (st.rotTx) { const tx = st.rotTx; st.rotTx = null; turnTo(m(), +el.value); finish(tx); }
      else change((mm) => turnTo(mm, +el.value));
      el.blur?.();
      st.lastPanel = "";
      renderPanel();
      return;
    }
    if (k === "shape") {
      if (el.value === "off") { st.custom = false; st.sel = null; change((mm) => { mm.canvas = null; }); setArrange(false); }
      else if (el.value === "crop") startCrop();
      else if (el.value === "custom") { st.custom = true; const C = cv(); if (!C) setSize(1080, 1920); else if (C.crop) setSize(C.width, C.height); else { st.lastPanel = ""; renderPanel(); } }
      else { st.custom = false; const [w, h] = CV_SHAPES.find(([id]) => id === el.value)[1][1]; setSize(w, h); }
    } else if (k === "size") { const [w, h] = el.value.split("x").map(Number); setSize(w, h); }
    else if ((k === "w" || k === "h") && cv()?.background === "none") {
      const C = cv(), w = k === "w" ? cvEven(el.value) : cvEven((cvEven(el.value) * C.width) / C.height), h = k === "h" ? cvEven(el.value) : cvEven((w * C.height) / C.width);
      if (Math.max(w, h) <= 4096 && Math.min(w, h) >= 16) change((mm) => cvScaleTo(mm.canvas, w, h));
    } else if (k === "w" || k === "h") { const C = cv(); if (C) setSize(k === "w" ? el.value : C.width, k === "h" ? el.value : C.height); }
    else if (k === "bg") { if (el.value === "none") st.custom = true; change((mm) => { mm.canvas.background = el.value === "color" ? "#101418" : el.value; }); }
    else if (k === "prot") turnPiece(() => +el.value);
    else if (k === "pscale") scalePiece(+el.value / 100);
    else if (k === "bgcolor" && /^#[0-9a-f]{6}$/i.test(el.value)) change((mm) => { mm.canvas.background = el.value; });
    el.blur?.();
    st.lastPanel = "";
    renderPanel();
  });
  panel.addEventListener("input", (e) => {
    if (e.target.dataset?.cv !== "degr" || !m()) return;
    if (!st.rotTx) st.rotTx = begin();
    turnTo(m(), +e.target.value);
    const num = panel.querySelector('[data-cv="deg"]');
    if (num) num.value = String(emRotNorm(+e.target.value));
    refresh();
    P.ov?.sync("canvas");
  });

  function turnTo(mm, deg, fill) {
    if (!mm) return;
    const s0 = src(), d = emRotNorm(deg);
    const keep = fill === undefined ? (mm.rotation ? !!mm.rotation.fill : true) : !!fill;
    mm.rotation = d ? { deg: d, fill: keep } : null;
    const s1 = src();
    if (mm.canvas && (s0.w !== s1.w || s0.h !== s1.h)) {
      if (mm.canvas.crop) cvCropFit(mm.canvas, s1);
      else mm.canvas.pieces = mm.canvas.pieces.map((p) => cvRefit(p, mm.canvas, s1));
    }
  }
  function transform() {
    if (!m() || m().canvas) return false;
    const id = cvNewId();
    st.custom = false;
    change((mm) => { const s = src(); mm.canvas = { width: cvEven(s.w), height: cvEven(s.h), background: "black", pieces: [{ id, sx: 0, sy: 0, sw: 1, sh: 1, x: 0, y: 0, w: 1, h: 1 }] }; });
    st.sel = id;
    setArrange(true, "result");
    return true;
  }
  function turnPiece(fn) {
    const p0 = piece(st.sel);
    if (!p0 || !Number.isFinite(fn(cvRotOf(p0)))) return false;
    return change(() => { const p = piece(st.sel), r = cvRotOf({ r: fn(cvRotOf(p)) }); if (r) p.r = r; else delete p.r; });
  }
  function scalePiece(f) {
    const p0 = piece(st.sel);
    if (!p0 || !(f > 0)) return false;
    return change(() => {
      const p = piece(st.sel), C = cv(), s = src(), tm = P.time(), now = shown(p, tm);
      const k = cvClamp((f * now.sw * s.w) / Math.max(1e-9, now.w * C.width), 0.01, 100);
      const w = cvClamp(now.w * k, 0.005, 8), h = cvClamp(now.h * k, 0.005, 8);
      const next = { ...now, w, h, x: cvClamp(now.x + (now.w - w) / 2, -4, 4), y: cvClamp(now.y + (now.h - h) / 2, -4, 4) };
      Object.assign(p, kfHas(p) ? { ...kfPieceSet(p, tm, next, C, s), r: p.r } : next);
      if (!cvRotOf(p)) delete p.r;
    });
  }
  function rotateBy(delta) {
    const mm = m();
    if (!mm) return false;
    const now = emRotOn(mm) ? emRotNorm(mm.rotation.deg) : 0;
    return change((x) => turnTo(x, now + delta));
  }

  function startCrop() {
    if (!m()) return false;
    if (!cv()?.crop) {
      st.custom = false;
      change((mm) => {
        const id = cvNewId();
        mm.canvas = cvCropFit({ width: 16, height: 16, background: "black", crop: true, pieces: [{ id, sx: 0.1, sy: 0.1, sw: 0.8, sh: 0.8, x: 0, y: 0, w: 1, h: 1 }] }, src());
        st.sel = id;
      });
    }
    setArrange(true, "source");
    st.lastPanel = "";
    renderPanel();
    return true;
  }
  panel.addEventListener("keydown", (e) => { if (["w", "h", "deg", "prot", "pscale"].includes(e.target.dataset?.cv) && (e.code === "Enter" || e.code === "NumpadEnter")) e.target.blur(); });
  const onBar = (e) => {
    if (e.target.closest("[data-cv-arrange]")) setArrange(!st.arrange, "result");
    else if (st.arrange && e.target.closest("[data-ov-tool]")) setArrange(false);
  };
  bar?.addEventListener("click", onBar);

  const ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => { if (on()) { place(); st.dirty = true; draw(); } }) : null;
  ro?.observe(box);
  for (const x of vidsAll()) x.addEventListener("loadedmetadata", () => { if (x === v && on()) refresh(); });

  return {
    paint() {
      if (st.dead || !on()) return;
      if (view.style.filter !== v.style.filter) view.style.filter = v.style.filter;
      styleBg();
      if (st.dirty || (v.currentTime !== st.lastT && performance.now() - st.drawAt > (hasFrames ? 50 : 0))) draw();
      if (st.arrange && !st.drag && cv().pieces.some(kfHas)) renderLayer();
      const tm = P.time(), nowEl = panel.querySelector(".kf-bar .ov-rnow");
      if (nowEl) nowEl.style.left = `${cvClamp((tm / (m()?.duration || 1)) * 100, 0, 100)}%`;
      const sig = keySig(tm);
      if (sig !== st.keySig) { st.keySig = sig; renderPanel(); }
    },
    sync(what) {
      if (st.dead) return;
      const mm = m();
      if (mm && what === "load" && mm.canvas) { mm.canvas = cvNorm(mm.canvas); if (mm.canvas) st.custom = cvShapeOf(mm.canvas) === "custom"; }
      if (st.sel && !piece(st.sel)) st.sel = null;
      if (!cv() && st.arrange) { st.arrange = false; st.draw = false; st.view = "result"; }
      refresh();
    },
    setEdit(yes) {
      st.editing = !!yes;
      if (!yes) { st.arrange = false; st.draw = false; st.view = "result"; st.sel = null; }
      refresh();
    },
    command(cmd) {
      if (!st.arrange) return false;
      if (cmd === "remove") return st.sel ? (removePiece(st.sel), true) : false;
      if (cmd === "escape") {
        if (st.draw) { st.draw = false; st.band = null; st.drag = null; setArrange(true, "result"); }
        else if (st.sel) select(null);
        else setArrange(false);
        return true;
      }
      return false;
    },
    size() { const C = cv(); return C && st.editing ? { width: C.width, height: C.height } : null; },
    crop: () => (m()?.canvas && !m().canvas.crop ? (setArrange(true, "result"), true) : startCrop()),
    rotate: (delta) => rotateBy(delta),
    destroy() {
      st.dead = true;
      clearTimeout(st.wheel?.timer);
      ro?.disconnect();
      for (const x of vidsAll()) hook(x, false);
      unVideo?.();
      bar?.removeEventListener("click", onBar);
      box.classList.remove("cv-on", "cv-arranging", "cv-src", "cv-dragging");
      view.remove();
      bgw.remove();
      layer.remove();
      panel.remove();
      barBtn?.remove();
      barSep?.remove();
    },
    _st: st, setArrange, setSize,
  };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { CV_SHAPES, CV_MIN, CV_SRC_MIN, cvShapeOf, cvRotOf, cvCorners, cvPiecesBox, cvScaleTo, cvTrim, cvResultDragTurned, cvTurnDrag, cvCrop, cvLayoutsFor, cvLayout, cvRefit, cvZoom, cvResultDrag, cvSourceDrag, cvCropDrag, cvCropFit, cvPlaceNew, cvSnap, cvSnapBox, cvNorm, cvEven };
}
