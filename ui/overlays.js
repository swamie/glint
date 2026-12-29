"use strict";

const OV_KINDS = ["text", "mask", "rect", "ellipse", "line", "arrow", "pen", "blur", "image", "gif", "video", "shake", "adjust", "color"];
const OV_COLOR_PATH = "M4 4h16v16H4zM4 4l16 16M12 4l8 8M4 12l8 8";
const OV_MASK_PATH = "M3 5h18v14H3zM6.5 9h5M9 9v6M13 9l2 6 2.5-6";
const ovIsMask = (o) => !!o && o.kind === "mask";
const ovHasWords = (o) => !!o && (o.kind === "text" || o.kind === "mask");
function ovMakeColor(at, D, color = "#ffffff", len = 0.4) {
  const from = ovClamp(+at || 0, 0, Math.max(0, D - OV_MIN_SPAN)), to = Math.min(Math.max(D, from + OV_MIN_SPAN), from + Math.max(OV_MIN_SPAN, len));
  return { id: ovNewId(), kind: "color", from, to, color: ovColorOk(color) ? color : "#ffffff", opacity: 1, fout: Math.round(Math.min(0.3, (to - from) * 0.75) * 100) / 100 };
}
const ovIsFx = (o) => !!o && (o.kind === "shake" || o.kind === "adjust");
const OV_GLOW_LIM = [0.04, 0.6, 0.25];
const ovIsGlow = (o) => !!o && o.kind === "color" && o.glow > 0;
function ovGlowPx(x, y, aspect, size) {
  const dx = Math.min(x, 1 - x) * aspect, dy = Math.min(y, 1 - y), sz = Math.max(1e-3, size);
  const comb = (p, q) => 1 - (1 - p) * (1 - q), fall = (d, z, k) => Math.max(0, 1 - d / z) ** k;
  const bump = (u, at, wd) => Math.exp(-(((u - at) / wd) ** 2));
  const h = comb(fall(dx, sz, 1.8), fall(dy, sz, 1.8));
  const r = comb(fall(dx, sz * 0.09, 1.5), fall(dy, sz * 0.09, 1.5));
  const gl = comb((bump(x, 0.24, 0.12) + 0.7 * bump(x, 0.76, 0.09)) * fall(dy, sz * 0.3, 2.2), (bump(y, 0.3, 0.1) + 0.7 * bump(y, 0.7, 0.08)) * fall(dx, sz * 0.3, 2.2));
  return { a: comb(comb(0.9 * h, r), gl), w: Math.min(0.95, 0.85 * r + 0.9 * gl) };
}
const ovGlowAlpha = (x, y, aspect, size) => ovGlowPx(x, y, aspect, size).a;
const OV_GLOW_CACHE = new Map();
function ovGlowMask(W, H, color, size) {
  const mw = 480, mh = Math.max(8, Math.min(1200, Math.round((mw * H) / Math.max(1, W))));
  const key = `${mw}x${mh}|${color}|${Math.round(size * 1000)}`;
  let cv = OV_GLOW_CACHE.get(key);
  if (cv) return cv;
  if (typeof document === "undefined") return null;
  cv = document.createElement("canvas");
  cv.width = mw;
  cv.height = mh;
  const g = cv.getContext("2d"), img = g.createImageData(mw, mh), d = img.data;
  const hex = /^#[0-9a-f]{6}$/i.test(color) ? color : "#ffffff", r = parseInt(hex.slice(1, 3), 16), gg = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16);
  const aspect = mw / mh;
  for (let j = 0; j < mh; j++) for (let i = 0; i < mw; i++) {
    const k = (j * mw + i) * 4;
    const px = ovGlowPx((i + 0.5) / mw, (j + 0.5) / mh, aspect, size);
    d[k] = Math.round(r + (255 - r) * px.w); d[k + 1] = Math.round(gg + (255 - gg) * px.w); d[k + 2] = Math.round(b + (255 - b) * px.w);
    d[k + 3] = Math.round(255 * px.a);
  }
  g.putImageData(img, 0, 0);
  if (OV_GLOW_CACHE.size >= 8) OV_GLOW_CACHE.delete(OV_GLOW_CACHE.keys().next().value);
  OV_GLOW_CACHE.set(key, cv);
  return cv;
}
const OV_MEDIA_PATHS = {
  image: "M4 5h16v14H4zM4 15l5-5 4 4 3-3 4 4M15 9.5a1.5 1.5 0 1 0 0-.01",
  gif: "M4 5h16v14H4zM8 10H6.5v4H8v-1.5M11 10v4M14 14v-4h2.5M14 12h2",
  video: "M4 6h11v12H4zM15 10l5-3v10l-5-3",
};
const OV_ADD_PATH = "M4 5h11M4 5v14h16v-6M4 15l5-5 4 4M18 3v6M15 6h6";
const OV_TOOLS = [
  ["select", "M5 3l13 8-6 1.5L9 19z"],
  ["text", "M5 6V4h14v2M12 4v16M9 20h6"],
  ["rect", "M4 6h16v12H4z"],
  ["ellipse", "M12 5c4.4 0 8 3.1 8 7s-3.6 7-8 7-8-3.1-8-7 3.6-7 8-7z"],
  ["line", "M5 19 19 5"],
  ["arrow", "M5 19 19 5M10 5h9v9"],
  ["pen", "M4 20c3-1 4-4 6-7s4-6 7-8l2 2c-2 3-5 5-8 7s-6 3-7 6z"],
  ["blur", "M4 4h16v16H4zM8 8h2v2H8zM14 8h2v2h-2zM11 11h2v2h-2zM8 14h2v2H8zM14 14h2v2h-2z"],
];
const ovName = (k) => ({ select: t("Select"), text: t("Text"), mask: t("Text mask"), rect: t("Rectangle"), ellipse: t("Ellipse"), line: t("Line"), arrow: t("Arrow"), pen: t("Pen"), blur: t("Blur box"), drawing: t("Drawing"), image: t("Picture"), gif: t("GIF"), video: t("Clip"), shake: t("Shake"), adjust: t("Color adjustment"), color: t("Color block") })[k] || k;
function ovItemLabel(o) {
  if (!o) return "";
  if (o.xf) return typeof xfName === "function" ? xfName(typeof o.xk === "string" ? o.xk : "fade") : t("Crossfade");
  if (ovIsGlow(o)) return t("Impact glow");
  if (ovHasWords(o) && String(o.text || "").trim()) return String(o.text).trim().split("\n")[0].slice(0, 40);
  if (OV_MEDIA_PATHS[o.kind] && (o.title || o.path)) return String(o.title || String(o.path).split(/[\\/]/).pop()).slice(0, 60);
  return ovName(o.kind === "pen" ? "drawing" : o.kind);
}
const ovKindPath = (kind) => (kind === "color" ? OV_COLOR_PATH : kind === "mask" ? OV_MASK_PATH : "") || OV_MEDIA_PATHS[kind] || (typeof FX_PATHS !== "undefined" && FX_PATHS[kind]) || OV_TOOLS.find((q) => q[0] === kind)?.[1] || "";
const OV_COLORS = ["#ffffff", "#111111", "#ff3b30", "#ff9500", "#ffcc00", "#34c759", "#0a84ff", "#af52de"];
const OV_MASK_COLORS = OV_COLORS.map((c) => (c === "#111111" ? "#000000" : c));
const ovColorName = (c) => ({ "#ffffff": t("White"), "#111111": t("Black"), "#000000": t("Black"), "#ff3b30": t("Red"), "#ff9500": t("Orange"), "#ffcc00": t("Yellow"), "#34c759": t("Green"), "#0a84ff": t("Blue"), "#af52de": t("Purple") })[c] || c;
const ovCaps = (kind) => (kind === "text" ? ["color", "font", "size", "align", "outline"] : kind === "mask" ? ["font", "size", "spacing", "align", "italic", "color", "opacity", "invert"] : kind === "rect" || kind === "ellipse" ? ["color", "width", "fill"]
  : kind === "line" || kind === "arrow" || kind === "pen" ? ["color", "width"] : kind === "blur" ? ["strength", "round", "soft"] : kind === "color" ? ["color", "opacity"]
  : kind === "image" ? ["opacity", "crop"] : kind === "gif" || kind === "video" ? ["opacity", "loop", "crop"] : []);
const OV_ADDS = [
  ["text", "M5 6V4h14v2M12 4v16M9 20h6"],
  ["mask", OV_MASK_PATH],
  ["shape", "M3 4h11v11H3zM15.5 9.2a6 6 0 1 1-6.3 6.3"],
  ["blur", "M4 4h16v16H4zM8 8h2v2H8zM14 8h2v2h-2zM11 11h2v2h-2zM8 14h2v2H8zM14 14h2v2h-2z"],
  ["media", OV_ADD_PATH],
  ["color", OV_COLOR_PATH],
];
const ovAddName = (k) => ({ text: t("Text"), mask: t("Text mask"), shape: t("Shape"), blur: t("Blur box"), media: t("Picture, GIF or clip"), color: t("Color block") })[k] || k;
const OV_PLUS_PATH = "M12 5v14M5 12h14";
const OV_DUP_PATH = "M8 8h12v12H8zM4 16V4h12";
const OV_DEL_PATH = "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13";
const OV_X_PATH = "M6 6l12 12M18 6 6 18";
const OV_MORE_PATH = "M5 12h.01M12 12h.01M19 12h.01";
const OV_MANY_PATH = "M4 8h12v12H4zM8 8V4h12v12h-4";
const OV_PICK_PATH = "M14.5 5.5l4 4M16 4l1-1a2.1 2.1 0 0 1 3 3l-1 1M17.5 8.5 9 17l-4 1 1-4 8.5-8.5";
const OV_FONT_FAMILY = '"Segoe UI", system-ui, sans-serif';
const OV_LINE_H = 1.2;
const OV_WIDTH_UNIT = 1 / 720;
const OV_MIN_SPAN = 0.1;
const OV_STYLE_KEY = "glint.ov.style";
const OV_DEFAULT_STYLE = { color: "#ffffff", width: 4, size: 7, fill: "none", outline: true, strength: 6, round: 0, soft: 0, font: "", align: "left" };
const OV_ALIGNS = ["left", "center", "right"];
const OV_ALIGN_PATHS = { left: "M4 6h16M4 10h10M4 14h16M4 18h10", center: "M4 6h16M7 10h10M4 14h16M7 18h10", right: "M4 6h16M10 10h10M4 14h16M10 18h10" };
const ovAlignOff = (o) => (o.align === "center" ? 0.5 : o.align === "right" ? 1 : 0);
const ovFontId = (x) => (typeof fontId === "function" ? fontId(x) : "");
const ovClamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const ovNum = (x, d) => (Number.isFinite(+x) ? +x : d);
const ovColorOk = (c) => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c);
const ovNewId = () => "o" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

function ovStyleLoad() {
  let s = {};
  try { s = JSON.parse(localStorage.getItem(OV_STYLE_KEY) || "{}") || {}; } catch { s = {}; }
  return {
    color: ovColorOk(s.color) ? s.color : OV_DEFAULT_STYLE.color,
    width: ovClamp(Math.round(ovNum(s.width, OV_DEFAULT_STYLE.width)), 1, 24),
    size: ovClamp(Math.round(ovNum(s.size, OV_DEFAULT_STYLE.size)), 2, 20),
    fill: ["none", "solid", "half"].includes(s.fill) ? s.fill : "none",
    outline: s.outline !== false,
    strength: ovClamp(Math.round(ovNum(s.strength, OV_DEFAULT_STYLE.strength)), 1, 10),
    round: ovClamp(Math.round(ovNum(s.round, 0)), 0, 100),
    soft: ovClamp(Math.round(ovNum(s.soft, 0)), 0, 100),
    font: ovFontId(s.font),
    align: OV_ALIGNS.includes(s.align) ? s.align : "left",
  };
}
function ovStyleSave(s) { try { localStorage.setItem(OV_STYLE_KEY, JSON.stringify(s)); } catch {} }

const ovStrength = (level) => ovClamp(level, 1, 10) * 0.005;
const ovLevel = (strength) => ovClamp(Math.round(strength / 0.005), 1, 10);

function ovMake(kind, st, a, b, dur) {
  const base = { id: ovNewId(), kind, from: 0, to: Math.max(OV_MIN_SPAN, +dur || 0) };
  const box = () => ({ x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(b[0] - a[0]), h: Math.abs(b[1] - a[1]) });
  switch (kind) {
    case "text": return { ...base, x: a[0], y: a[1], text: "", color: st.color, size: st.size / 100, outline: st.outline, ...(ovFontId(st.font) ? { font: ovFontId(st.font) } : {}), ...(st.align === "center" || st.align === "right" ? { align: st.align } : {}) };
    case "mask": return { ...base, x: a[0], y: a[1], text: "", ...OV_MASK_DEFAULT, align: "center" };
    case "rect": case "ellipse": return { ...base, ...box(), color: st.color, width: st.width * OV_WIDTH_UNIT, fill: st.fill };
    case "line": case "arrow": return { ...base, x1: a[0], y1: a[1], x2: b[0], y2: b[1], color: st.color, width: st.width * OV_WIDTH_UNIT };
    case "pen": return { ...base, pts: [[a[0], a[1]]], color: st.color, width: st.width * OV_WIDTH_UNIT };
    case "blur": return { ...base, ...box(), strength: ovStrength(st.strength), ...(st.round > 0 ? { round: st.round / 100 } : {}), ...(st.soft > 0 ? { soft: st.soft / 100 } : {}) };
  }
  return null;
}

function ovNorm(o) {
  if (!o || typeof o !== "object" || !OV_KINDS.includes(o.kind) || typeof o.id !== "string") return null;
  if (ovIsFx(o)) return typeof fxNorm === "function" ? fxNorm(o) : null;
  const f = (x, d = 0) => ovClamp(ovNum(x, d), -0.5, 1.5);
  const out = { id: o.id, kind: o.kind, from: Math.max(0, ovNum(o.from, 0)), to: Math.max(0, ovNum(o.to, 0)) };
  if (o.kind !== "blur") for (const k of ["fin", "fout"]) { const x = ovClamp(ovNum(o[k], 0), 0, 10); if (x > 0.004) out[k] = x; }
  if (o.xf && (o.kind === "video" || o.kind === "color")) {
    out.xf = true;
    for (const k of ["xk", "xg", "xd"]) if (typeof o[k] === "string" && o[k].length <= 40) out[k] = o[k];
    for (const k of ["xat", "xl"]) if (Number.isFinite(o[k])) out[k] = Math.max(0, o[k]);
  }
  if (o.kind === "mask") return ovMaskNorm(o, out, f);
  if (OV_MEDIA_PATHS[o.kind]) {
    Object.assign(out, { x: f(o.x), y: f(o.y), w: ovClamp(ovNum(o.w, 0.25), 0.001, 4), h: ovClamp(ovNum(o.h, 0.25), 0.001, 4) });
    if (typeof medNorm === "function") medNorm(o, out);
    const keys = Array.isArray(o.keys) && typeof kfNormOv === "function" ? kfNormOv(o) : [];
    if (keys.length) Object.assign(out, { keys, smooth: !!o.smooth });
    return out;
  }
  if (o.kind !== "blur") { out.color = ovColorOk(o.color) ? o.color : "#ffffff"; }
  if (o.kind === "color") {
    out.opacity = ovClamp(ovNum(o.opacity, 1), 0.05, 1);
    if (+o.glow > 0) { out.glow = ovClamp(ovNum(+o.glow, OV_GLOW_LIM[2]), OV_GLOW_LIM[0], OV_GLOW_LIM[1]); if (typeof o.preset === "string" && /^[a-z]{1,12}$/.test(o.preset)) out.preset = o.preset; }
    return out;
  }
  if (o.kind === "text") {
    Object.assign(out, { x: f(o.x), y: f(o.y), text: String(o.text ?? ""), size: ovClamp(ovNum(o.size, 0.07), 0.01, 0.5), outline: o.outline !== false });
    if (o.align === "center" || o.align === "right") out.align = o.align;
    if (typeof o.tag === "string" && /^[a-z0-9-]{1,40}$/.test(o.tag)) out.tag = o.tag;
    if (ovFontId(o.font)) out.font = ovFontId(o.font);
  }
  else if (o.kind === "line" || o.kind === "arrow") Object.assign(out, { x1: f(o.x1), y1: f(o.y1), x2: f(o.x2), y2: f(o.y2), width: ovClamp(ovNum(o.width, 4 / 720), 0.0005, 0.1) });
  else if (o.kind === "pen") Object.assign(out, { pts: Array.isArray(o.pts) ? o.pts.filter((p) => Array.isArray(p) && p.length >= 2).map((p) => [f(p[0]), f(p[1])]) : [], width: ovClamp(ovNum(o.width, 4 / 720), 0.0005, 0.1) });
  else {
    Object.assign(out, { x: f(o.x), y: f(o.y), w: ovClamp(ovNum(o.w, 0.1), 0, 2), h: ovClamp(ovNum(o.h, 0.1), 0, 2) });
    if (o.kind === "blur") {
      out.strength = ovClamp(ovNum(o.strength, 0.03), 0.001, 0.2);
      const rd = ovClamp(ovNum(o.round, 0), 0, 1), sf = ovClamp(ovNum(o.soft, 0), 0, 1);
      if (rd > 0) out.round = rd;
      if (sf > 0) out.soft = sf;
    }
    else Object.assign(out, { width: ovClamp(ovNum(o.width, 4 / 720), 0, 0.1), fill: ["none", "solid", "half"].includes(o.fill) ? o.fill : "none" });
  }
  const keys = Array.isArray(o.keys) && typeof kfNormOv === "function" ? kfNormOv(o) : [];
  if (keys.length) Object.assign(out, { keys, smooth: !!o.smooth });
  return out;
}

function ovMaskNorm(o, out, f) {
  Object.assign(out, { x: f(o.x), y: f(o.y), text: String(o.text ?? ""), size: ovClamp(ovNum(o.size, OV_MASK_DEFAULT.size), 0.01, 0.8), color: ovColorOk(o.color) ? o.color : OV_MASK_DEFAULT.color, opacity: ovClamp(ovNum(o.opacity, 1), 0.05, 1) });
  const spacing = ovClamp(ovNum(o.spacing, 0), OV_MASK_SPACING[0], OV_MASK_SPACING[1]);
  if (Math.abs(spacing) > 1e-4) out.spacing = Math.round(spacing * 1000) / 1000;
  if (o.align === "center" || o.align === "right") out.align = o.align;
  if (ovFontId(o.font)) out.font = ovFontId(o.font);
  if (o.italic) out.italic = true;
  if (o.invert) out.invert = true;
  if (o.anim === "zoom") { out.anim = "zoom"; delete out.fin; delete out.fout; }
  return out;
}

const ovVisibleAt = (o, now) => now >= o.from - 1e-6 && now <= o.to + 1e-6;

const ovFont = (px, font) => `700 ${px}px ${typeof fontCss === "function" ? fontCss(font) : OV_FONT_FAMILY}`;
const ovLines = (o) => String(o.text || "").split("\n");

function ovTextBox(o, W, H, measure) {
  if (o.kind === "mask") return ovMaskLayout(o, W, H).box;
  const px = o.size * H, lines = ovLines(o);
  const w = Math.max(px * 0.5, ...lines.map((l) => measure(l, px, o.font)));
  return { x: o.x * W - w * ovAlignOff(o), y: o.y * H, w, h: lines.length * px * OV_LINE_H };
}

function ovBBox(o, W, H, measure) {
  switch (o.kind) {
    case "text": case "mask": return ovTextBox(o, W, H, measure);
    case "line": case "arrow": {
      const x = Math.min(o.x1, o.x2) * W, y = Math.min(o.y1, o.y2) * H;
      return { x, y, w: Math.abs(o.x2 - o.x1) * W, h: Math.abs(o.y2 - o.y1) * H };
    }
    case "pen": {
      if (!o.pts.length) return { x: 0, y: 0, w: 0, h: 0 };
      const xs = o.pts.map((p) => p[0] * W), ys = o.pts.map((p) => p[1] * H);
      const x = Math.min(...xs), y = Math.min(...ys);
      return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
    }
    case "color": return { x: 0, y: 0, w: W, h: H };
    default: return { x: o.x * W, y: o.y * H, w: o.w * W, h: o.h * H };
  }
}

function ovSegDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
  const k = len ? ovClamp(((px - ax) * dx + (py - ay) * dy) / len, 0, 1) : 0;
  return Math.hypot(px - (ax + k * dx), py - (ay + k * dy));
}

function ovHit(o, W, H, px, py, tol, measure) {
  if (o.xf || ovIsFx(o) || o.kind === "color") return false;
  const lw = (o.width || 0) * H / 2;
  if (o.kind === "line" || o.kind === "arrow") return ovSegDist(px, py, o.x1 * W, o.y1 * H, o.x2 * W, o.y2 * H) <= tol + lw;
  if (o.kind === "pen") {
    const p = o.pts;
    if (p.length === 1) return Math.hypot(px - p[0][0] * W, py - p[0][1] * H) <= tol + lw;
    for (let i = 1; i < p.length; i++) if (ovSegDist(px, py, p[i - 1][0] * W, p[i - 1][1] * H, p[i][0] * W, p[i][1] * H) <= tol + lw) return true;
    return false;
  }
  const b = ovBBox(o, W, H, measure);
  return px >= b.x - tol - lw && px <= b.x + b.w + tol + lw && py >= b.y - tol - lw && py <= b.y + b.h + tol + lw;
}

function ovHitTop(list, now, W, H, px, py, tol, measure) {
  for (let i = list.length - 1; i >= 0; i--) if (ovVisibleAt(list[i], now) && ovHit(list[i], W, H, px, py, tol, measure)) return list[i];
  return null;
}

function ovHandles(o, W, H, measure) {
  if (ovIsFx(o) || o.kind === "color") return [];
  if (o.kind === "line" || o.kind === "arrow") return [{ k: "p1", x: o.x1 * W, y: o.y1 * H }, { k: "p2", x: o.x2 * W, y: o.y2 * H }];
  if (o.kind === "pen") return [];
  const b = ovBBox(o, W, H, measure);
  if (ovHasWords(o)) return o.align === "right" ? [{ k: "sw", x: b.x, y: b.y + b.h }] : [{ k: "se", x: b.x + b.w, y: b.y + b.h }];
  return [{ k: "nw", x: b.x, y: b.y }, { k: "ne", x: b.x + b.w, y: b.y }, { k: "sw", x: b.x, y: b.y + b.h }, { k: "se", x: b.x + b.w, y: b.y + b.h }];
}

const OV_SNAP_KEY = "glint.ov.snap";
const ovSnapOn = () => { try { return localStorage.getItem(OV_SNAP_KEY) !== "0"; } catch { return true; } };
const ovSnapSet = (on) => { try { localStorage.setItem(OV_SNAP_KEY, on ? "1" : "0"); } catch {} };
const OV_SAFE = 0.05;
const OV_SNAP_TOL = 6;
const OV_GUIDE = "#ff3fd0";
const OV_SNAP_PATH = "M6 3v8a6 6 0 0 0 12 0V3h-4v8a2 2 0 0 1-4 0V3zM6 7h4M14 7h4";
function ovSnapLines(W, H, others) {
  const x = [0, W * OV_SAFE, W / 2, W * (1 - OV_SAFE), W], y = [0, H * OV_SAFE, H / 2, H * (1 - OV_SAFE), H];
  for (const b of others || []) { x.push(b.x, b.x + b.w / 2, b.x + b.w); y.push(b.y, b.y + b.h / 2, b.y + b.h); }
  return { x, y };
}
function ovSnap1(feats, lines, tol) {
  let best = null;
  for (const f of feats) for (const l of lines) { const d = l - f; if (Math.abs(d) <= tol && (!best || Math.abs(d) < Math.abs(best))) best = d; }
  if (best === null) return { d: 0, hit: [] };
  const hit = [];
  for (const l of lines) if (feats.some((f) => Math.abs(f + best - l) < 0.5) && !hit.some((h) => Math.abs(h - l) < 0.5)) hit.push(l);
  return { d: best, hit };
}
function ovSnapBox(b, lines, tol) {
  const sx = ovSnap1([b.x, b.x + b.w / 2, b.x + b.w], lines.x, tol), sy = ovSnap1([b.y, b.y + b.h / 2, b.y + b.h], lines.y, tol);
  return { dx: sx.d, dy: sy.d, gx: sx.hit, gy: sy.hit };
}
function ovSnapPt(x, y, lines, tol) {
  const sx = ovSnap1([x], lines.x, tol), sy = ovSnap1([y], lines.y, tol);
  return { dx: sx.d, dy: sy.d, gx: sx.hit, gy: sy.hit };
}

function ovMoved(o0, dx, dy) {
  const o = JSON.parse(JSON.stringify(o0));
  if (o.kind === "line" || o.kind === "arrow") { o.x1 += dx; o.y1 += dy; o.x2 += dx; o.y2 += dy; }
  else if (o.kind === "pen") o.pts = o.pts.map((p) => [p[0] + dx, p[1] + dy]);
  else if (o.kind !== "color") { o.x += dx; o.y += dy; }
  return o;
}

function ovResized(o0, k, x, y, W, H, measure) {
  const o = JSON.parse(JSON.stringify(o0));
  if (o.kind === "line" || o.kind === "arrow") {
    if (k === "p1") { o.x1 = x; o.y1 = y; } else { o.x2 = x; o.y2 = y; }
    return o;
  }
  if (ovHasWords(o)) {
    const lines = ovLines(o).length, b = ovTextBox(o, W, H, measure);
    const byH = (y - o.y) / (lines * OV_LINE_H);
    const byW = b.w > 0 ? o.size * (o.align === "right" ? ((o.x - x) * W) / b.w : ((x - o.x) * W) / (o.align === "center" ? b.w / 2 : b.w)) : byH;
    o.size = ovClamp(Math.max(byH, byW), 0.015, o.kind === "mask" ? 0.8 : 0.5);
    return o;
  }
  if (OV_MEDIA_PATHS[o.kind] && typeof medResized === "function") return medResized(o0, k, x, y, W, H);
  const L = o.x, T = o.y, R = o.x + o.w, B = o.y + o.h;
  const ax = k.includes("w") ? R : L, ay = k.includes("n") ? B : T;
  o.x = Math.min(ax, x); o.y = Math.min(ay, y);
  o.w = Math.abs(x - ax); o.h = Math.abs(y - ay);
  return o;
}

function ovGroups(m) {
  const out = [];
  for (const o of m.overlays || []) {
    if (o.kind === "blur" || ovIsFx(o) || (ovHasWords(o) && !String(o.text || "").trim()) || (o.kind === "pen" && !o.pts.length)) continue;
    if (ovIsGlow(o)) continue;
    if (OV_MEDIA_PATHS[o.kind]) { out.push({ items: [o], media: true }); continue; }
    const r = emOutRange(m, o.from, o.to);
    if (!r) continue;
    if (ovIsMask(o) && ovMaskZooms(o)) { out.push({ items: [o], from: r.from, to: r.to, maskZoom: true }); continue; }
    if (Array.isArray(o.keys) && o.keys.length) { out.push({ items: [o], from: r.from, to: r.to, moving: true, fade: typeof fxFadeOpts === "function" ? fxFadeOpts(m, o, r) : {} }); continue; }
    const fade = typeof fxFadeOpts === "function" ? fxFadeOpts(m, o, r) : {};
    const fsig = `${fade.fade_in || 0}|${fade.fade_out || 0}`;
    const last = out[out.length - 1];
    if (last && !last.moving && !last.media && last.from === r.from && last.to === r.to && (last.fsig || "0|0") === fsig) last.items.push(o);
    else out.push({ items: [o], from: r.from, to: r.to, ...(fsig !== "0|0" ? { fade, fsig } : {}) });
  }
  const lights = [];
  for (const o of m.overlays || []) {
    if (!ovIsGlow(o)) continue;
    const r = emOutRange(m, o.from, o.to);
    if (r) lights.push({ items: [o], from: r.from, to: r.to, light: true, fade: typeof fxFadeOpts === "function" ? fxFadeOpts(m, o, r) : {} });
  }
  return [...lights, ...out];
}

function ovFadeAlpha(m, now) {
  const fi = +m.fadeIn || 0, fo = +m.fadeOut || 0;
  if (!(fi > 0 || fo > 0)) return 0;
  const total = typeof emResultDuration === "function" ? emResultDuration(m) : emOutDuration(m), half = total / 2;
  const at = emSrcToOut(m, now) / (m.speed || 1);
  let a = 0;
  if (fi > 0) a = Math.max(a, 1 - at / Math.min(fi, half));
  if (fo > 0) a = Math.max(a, 1 - (total - at) / Math.min(fo, half));
  return ovClamp(a, 0, 1);
}

function ovFmtTime(sec) {
  const s = Math.max(0, Math.round((+sec || 0) * 10) / 10), mins = Math.floor(s / 60), rest = s - mins * 60;
  return `${mins}:${rest < 10 ? "0" : ""}${rest.toFixed(1)}`;
}
function ovParseTime(text) {
  const s = String(text || "").trim().replace(",", ".");
  const m = /^(?:(\d+):)?(\d+(?:\.\d*)?|\.\d+)$/.exec(s);
  if (!m) return null;
  return (m[1] ? +m[1] * 60 : 0) + +m[2];
}

function ovSpan(from, to, dur, keep) {
  const D = Math.max(OV_MIN_SPAN, dur);
  let a = ovClamp(+from || 0, 0, D), b = ovClamp(+to || 0, 0, D);
  if (b - a < OV_MIN_SPAN) {
    if (keep === "to") a = Math.max(0, b - OV_MIN_SPAN), b = Math.max(b, a + OV_MIN_SPAN);
    else b = Math.min(D, a + OV_MIN_SPAN), a = Math.min(a, b - OV_MIN_SPAN);
  }
  return { from: a, to: b };
}

function ovDraw(ctx, list, W, H, skip, tm = 0, videos = null) {
  for (const o of list) {
    if (o.kind === "blur" || ovIsFx(o) || o.id === skip) continue;
    if (OV_MEDIA_PATHS[o.kind]) { if (typeof medDraw === "function") medDraw(ctx, o, W, H, tm, videos); continue; }
    if (o.kind === "mask") { ovMaskDraw(ctx, o, W, H, tm); continue; }
    ctx.save();
    const ga = ctx.globalAlpha;
    const lw = Math.max(1, (o.width || 0) * H);
    ctx.strokeStyle = o.color;
    ctx.fillStyle = o.color;
    ctx.lineWidth = lw;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    if (o.kind === "text") {
      const px = o.size * H;
      if (typeof fontReady === "function") fontReady(o.font);
      ctx.font = ovFont(px, o.font);
      ctx.textBaseline = "top";
      ctx.textAlign = o.align === "center" || o.align === "right" ? o.align : "left";
      ovLines(o).forEach((line, i) => {
        const x = o.x * W, y = o.y * H + i * px * OV_LINE_H + px * 0.08;
        if (o.outline) {
          ctx.strokeStyle = "rgba(0, 0, 0, 0.85)";
          ctx.lineWidth = Math.max(2, px * 0.16);
          ctx.strokeText(line, x, y);
        }
        ctx.fillText(line, x, y);
      });
    } else if (o.kind === "color") {
      ctx.globalAlpha = ga * ovClamp(ovNum(o.opacity, 1), 0, 1);
      const glow = o.glow > 0 ? ovGlowMask(W, H, o.color, o.glow) : null;
      if (glow) { ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high"; ctx.drawImage(glow, 0, 0, W, H); }
      else ctx.fillRect(0, 0, W, H);
    } else if (o.kind === "rect" || o.kind === "ellipse") {
      ctx.beginPath();
      if (o.kind === "rect") ctx.rect(o.x * W, o.y * H, o.w * W, o.h * H);
      else ctx.ellipse((o.x + o.w / 2) * W, (o.y + o.h / 2) * H, Math.max(0.5, (o.w * W) / 2), Math.max(0.5, (o.h * H) / 2), 0, 0, Math.PI * 2);
      if (o.fill !== "none") { ctx.globalAlpha = ga * (o.fill === "half" ? 0.45 : 1); ctx.fill(); ctx.globalAlpha = ga; }
      if (o.width > 0) ctx.stroke();
    } else if (o.kind === "line" || o.kind === "arrow") {
      const x1 = o.x1 * W, y1 = o.y1 * H, x2 = o.x2 * W, y2 = o.y2 * H;
      const ang = Math.atan2(y2 - y1, x2 - x1), head = Math.max(lw * 3.2, H * 0.02);
      const len = Math.hypot(x2 - x1, y2 - y1);
      const back = o.kind === "arrow" ? Math.min(len, head * 0.7) : 0;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2 - Math.cos(ang) * back, y2 - Math.sin(ang) * back);
      ctx.stroke();
      if (o.kind === "arrow" && len > 0.5) {
        ctx.beginPath();
        ctx.moveTo(x2, y2);
        ctx.lineTo(x2 - head * Math.cos(ang - 0.45), y2 - head * Math.sin(ang - 0.45));
        ctx.lineTo(x2 - head * Math.cos(ang + 0.45), y2 - head * Math.sin(ang + 0.45));
        ctx.closePath();
        ctx.lineWidth = Math.max(1, lw * 0.5);
        ctx.fill();
        ctx.stroke();
      }
    } else if (o.kind === "pen" && o.pts.length) {
      const p = o.pts.map((q) => [q[0] * W, q[1] * H]);
      ctx.beginPath();
      ctx.moveTo(p[0][0], p[0][1]);
      if (p.length === 1) ctx.lineTo(p[0][0] + 0.01, p[0][1]);
      for (let i = 1; i < p.length - 1; i++) ctx.quadraticCurveTo(p[i][0], p[i][1], (p[i][0] + p[i + 1][0]) / 2, (p[i][1] + p[i + 1][1]) / 2);
      if (p.length > 1) ctx.lineTo(p[p.length - 1][0], p[p.length - 1][1]);
      ctx.stroke();
    }
    ctx.restore();
  }
}

const ovMeasure = (() => {
  let ctx = null;
  const cache = new Map();
  if (typeof fontOnLoad === "function") fontOnLoad(() => cache.clear());
  return (text, px, font) => {
    const key = `${px.toFixed(2)}|${font || ""}|${text}`;
    if (cache.has(key)) return cache.get(key);
    if (!ctx) ctx = (typeof document !== "undefined" ? document.createElement("canvas").getContext("2d") : null);
    const w = ctx ? (ctx.font = ovFont(px, font), ctx.measureText(text).width) : text.length * px * 0.55;
    if (cache.size > 2000) cache.clear();
    cache.set(key, w);
    return w;
  };
})();

const OV_MASK_ANIMS = ["none", "zoom", "fade"];
const OV_MASK_ZOOM = [1, 1.3];
const OV_MASK_FADE = 0.5;
const OV_MASK_BAND_SCALE = 2;
const OV_MASK_SMALL_BAND = 4;
const OV_MASK_SPACING = [-0.2, 1];
const OV_MASK_DEFAULT = { font: "glint:montserrat", size: 0.3, italic: true, color: "#000000", opacity: 1 };
const ovMaskAnim = (o) => (o.anim === "zoom" ? "zoom" : o.fin > 0 || o.fout > 0 ? "fade" : "none");
const ovMaskZooms = (o) => o.anim === "zoom";
const ovMaskScaleAt = (o, progress) => (ovMaskZooms(o) ? OV_MASK_ZOOM[0] + (OV_MASK_ZOOM[1] - OV_MASK_ZOOM[0]) * ovClamp(progress, 0, 1) : 1);
const ovMaskProgress = (o, tm) => (o.to - o.from > 1e-6 ? (tm - o.from) / (o.to - o.from) : 0);
const ovMaskFont = (px, o) => `${o.italic ? "italic " : ""}${ovFont(px, o.font)}`;

const ovMaskMeasure = (() => {
  let ctx = null;
  const cache = new Map();
  if (typeof fontOnLoad === "function") fontOnLoad(() => cache.clear());
  return (text, px, font, gap) => {
    const key = `${font}|${gap.toFixed(2)}|${text}`;
    if (cache.has(key)) return cache.get(key);
    if (!ctx) ctx = typeof document !== "undefined" ? document.createElement("canvas").getContext("2d") : null;
    let w = text.length * (px * 0.6 + gap);
    if (ctx) { ctx.font = font; ctx.letterSpacing = `${gap}px`; w = ctx.measureText(text).width; }
    if (text) w -= gap;
    if (cache.size > 2000) cache.clear();
    cache.set(key, w);
    return w;
  };
})();

function ovMaskSetAnim(o, anim) {
  delete o.anim;
  delete o.fin;
  delete o.fout;
  if (anim === "zoom") o.anim = "zoom";
  else if (anim === "fade") o.fin = o.fout = Math.round(Math.min(OV_MASK_FADE, (o.to - o.from) / 3) * 100) / 100;
}

function ovMaskLayout(o, W, H) {
  const px = o.size * H, gap = (o.spacing || 0) * px, font = ovMaskFont(px, o), off = ovAlignOff(o);
  const widths = ovLines(o).map((line) => Math.max(0, ovMaskMeasure(line, px, font, gap)));
  const w = Math.max(px * 0.5, ...widths), h = widths.length * px * OV_LINE_H;
  const box = { x: o.x * W - w * off, y: o.y * H, w, h };
  const lines = ovLines(o).map((text, i) => ({ text, x: o.x * W - widths[i] * off, y: box.y + i * px * OV_LINE_H + px * 0.08 }));
  return { px, gap, font, box, lines, ax: ovClamp(box.x + w / 2, 0, W), ay: ovClamp(box.y + h / 2, 0, H) };
}

function ovMaskBand(L, W, H) {
  const s = OV_MASK_ZOOM[1], pad = L.px * 0.3, b = L.box;
  const x0 = Math.max(0, Math.floor((L.ax + (b.x - pad - L.ax) * s) / 2) * 2), y0 = Math.max(0, Math.floor((L.ay + (b.y - pad - L.ay) * s) / 2) * 2);
  const x1 = Math.min(W, Math.ceil((L.ax + (b.x + b.w + pad - L.ax) * s) / 2) * 2), y1 = Math.min(H, Math.ceil((L.ay + (b.y + b.h + pad - L.ay) * s) / 2) * 2);
  return { x: x0, y: y0, w: Math.max(2, x1 - x0), h: Math.max(2, y1 - y0) };
}

function ovMaskLetters(ctx, L, fill) {
  ctx.font = L.font;
  ctx.letterSpacing = `${L.gap}px`;
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  ctx.fillStyle = fill;
  for (const line of L.lines) ctx.fillText(line.text, line.x, line.y);
}

function ovMaskPaint(ctx, o, W, H) {
  const L = ovMaskLayout(o, W, H);
  ctx.save();
  ctx.globalAlpha = ovClamp(ovNum(o.opacity, 1), 0, 1);
  if (o.invert) ovMaskLetters(ctx, L, o.color);
  else {
    ctx.fillStyle = o.color;
    ctx.fillRect(0, 0, W, H);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "destination-out";
    ovMaskLetters(ctx, L, "#fff");
  }
  ctx.restore();
  return L;
}

const OV_MASK_FIELDS = ["text", "x", "y", "size", "spacing", "font", "italic", "align", "color", "opacity", "invert"];
const OV_MASK_PICS = new Map();
let ovMaskFontGen = 0;
if (typeof fontOnLoad === "function") fontOnLoad(() => { ovMaskFontGen++; });
function ovMaskPictureFresh(e, o, W, H, k) {
  if (!e || e.W !== W || e.H !== H || e.k !== k || e.gen !== ovMaskFontGen) return false;
  for (const f of OV_MASK_FIELDS) if (e.o[f] !== o[f]) return false;
  return true;
}
function ovMaskPicture(o, W, H, k) {
  let e = OV_MASK_PICS.get(o.id);
  if (ovMaskPictureFresh(e, o, W, H, k)) return e;
  if (typeof document === "undefined") return null;
  if (!e) {
    if (OV_MASK_PICS.size >= 8) OV_MASK_PICS.delete(OV_MASK_PICS.keys().next().value);
    const cv = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(1, 1) : document.createElement("canvas");
    e = { cv, o: {} };
    OV_MASK_PICS.set(o.id, e);
  }
  const pw = Math.max(1, Math.round(W * k)), ph = Math.max(1, Math.round(H * k));
  if (e.cv.width !== pw || e.cv.height !== ph) { e.cv.width = pw; e.cv.height = ph; }
  const g = e.cv.getContext("2d");
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, pw, ph);
  g.setTransform(pw / W, 0, 0, ph / H, 0, 0);
  e.L = ovMaskPaint(g, o, W, H);
  for (const f of OV_MASK_FIELDS) e.o[f] = o[f];
  e.W = W; e.H = H; e.k = k; e.gen = ovMaskFontGen;
  return e;
}

function ovMaskDraw(ctx, o, W, H, tm) {
  const k = ovClamp(ctx.canvas ? ctx.canvas.width / Math.max(1, W) : 1, 1, 4);
  const pic = ovMaskPicture(o, W, H, k);
  if (!pic) return;
  const s = ovMaskScaleAt(o, ovMaskProgress(o, tm));
  ctx.save();
  if (s !== 1) { ctx.translate(pic.L.ax, pic.L.ay); ctx.scale(s, s); ctx.translate(-pic.L.ax, -pic.L.ay); }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "low";
  ctx.drawImage(pic.cv, 0, 0, W, H);
  ctx.restore();
}

function ovMaskZoomExport(o, W, H, from, to) {
  const L = ovMaskLayout(o, W, H), full = { x: 0, y: 0, w: W, h: H };
  const band = o.invert ? ovMaskBand(L, W, H) : full;
  const k = band.w * band.h * OV_MASK_SMALL_BAND <= W * H ? OV_MASK_BAND_SCALE : 1;
  const cv = document.createElement("canvas");
  cv.width = band.w * k;
  cv.height = band.h * k;
  const g = cv.getContext("2d");
  g.fillStyle = o.invert ? "#000" : "#fff";
  g.fillRect(0, 0, cv.width, cv.height);
  g.setTransform(k, 0, 0, k, -band.x * k, -band.y * k);
  ovMaskLetters(g, L, o.invert ? "#fff" : "#000");
  const r6 = (x) => Math.round(x * 1e6) / 1e6;
  const zoom = [[r6(from), ovMaskScaleAt(o, 0)], [r6(to), ovMaskScaleAt(o, 1)]];
  return { cv, mask: { x: r6(band.x / W), y: r6(band.y / H), w: r6(band.w / W), h: r6(band.h / H), ax: r6((L.ax - band.x) / band.w), ay: r6((L.ay - band.y) / band.h), color: o.color, opacity: ovClamp(ovNum(o.opacity, 1), 0, 1), zoom } };
}

if (typeof window !== "undefined") {
  window.addEventListener("keydown", (e) => {
    if (!e.target?.classList?.contains("ov-edit")) return;
    if (e.code === "Escape" || ((e.code === "Enter" || e.code === "NumpadEnter") && !e.shiftKey)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      e.target.dispatchEvent(new CustomEvent("ov-key", { detail: e.code === "Escape" ? "cancel" : "commit" }));
    }
  }, true);
}

function ovGate(fn) {
  let ev = null, raf = 0;
  const run = () => { raf = 0; const e = ev; ev = null; if (e) fn(e); };
  const g = (e) => { ev = e; if (!raf) raf = requestAnimationFrame(run); };
  g.flush = () => { if (raf) { cancelAnimationFrame(raf); raf = 0; } run(); };
  return g;
}

function ovMount(root, c, P) {
  const box = root.querySelector(".player"), v = box?.querySelector("video"), pane = root.querySelector(".v-edit");
  if (!box || !v || !pane) return null;
  const svg = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;

  box.querySelector(".p-audio").insertAdjacentHTML("beforebegin", `
    <div class="ov-layer" hidden>
      <div class="ov-blurs"></div>
      <canvas class="ov-art"></canvas>
      <div class="ov-fade"></div>
      <canvas class="ov-ui"></canvas>
      <textarea class="ov-edit" hidden spellcheck="false" rows="1" aria-label="${esc(t("Text"))}"></textarea>
    </div>
    <div class="ov-bar" hidden role="toolbar" aria-label="${esc(t("Text and drawing"))}">
      ${OV_TOOLS.map(([k, d]) => `<button type="button" class="ov-tool" data-ov-tool="${k}" title="${esc(ovName(k))}" aria-label="${esc(ovName(k))}" aria-pressed="false">${svg(d)}</button>`).join("")}
      <span class="ov-sep"></span>
      <button type="button" class="ov-tool" data-ov-add title="${esc(t("Add a picture, GIF or clip"))}" aria-label="${esc(t("Add a picture, GIF or clip"))}">${svg(OV_ADD_PATH)}</button>
      <button type="button" class="ov-tool" data-ov-mask title="${esc(t("Add a text mask"))}" aria-label="${esc(t("Add a text mask"))}">${svg(OV_MASK_PATH)}</button>
      <span class="ov-sep"></span>
      <button type="button" class="ov-tool" data-ov-snap title="${esc(t("Snapping (hold Alt to move freely)"))}" aria-label="${esc(t("Snapping"))}" aria-pressed="false">${svg(OV_SNAP_PATH)}</button>
      <span class="ov-sep"></span>
      <button type="button" class="ov-tool ov-del" data-ov-del title="${esc(t("Delete the selected item"))}" aria-label="${esc(t("Delete the selected item"))}" disabled>${svg("M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13")}</button>
    </div>
    <div class="med-offer" hidden role="status"></div>`);
  const layer = box.querySelector(".ov-layer"), bar = box.querySelector(".ov-bar"), offer = box.querySelector(".med-offer");
  const art = layer.querySelector(".ov-art"), ui = layer.querySelector(".ov-ui"), fadeEl = layer.querySelector(".ov-fade");
  const blursEl = layer.querySelector(".ov-blurs"), editor = layer.querySelector(".ov-edit");
  // Impact glows are light, laid on the picture with a screen blend (as the export's `light` overlays): a canvas of
  // their own under the other items, outside the overlay layer (its z-index would keep the blend from the video).
  const glowCv = document.createElement("canvas");
  glowCv.className = "ov-glow";
  glowCv.hidden = true;
  layer.before(glowCv);
  const exportSec = pane.querySelector(".e-export");
  const panel = document.createElement("section");
  panel.className = "e-sec e-ov";
  const fadeSec = document.createElement("section");
  fadeSec.className = "e-sec e-fade";
  pane.insertBefore(panel, exportSec);
  pane.insertBefore(fadeSec, exportSec);

  const st = {
    tool: "select", sel: null, style: ovStyleLoad(),
    W: 0, H: 0, left: 0, top: 0, dpr: 1,
    shown: "", dirty: true, drag: null, typing: null, rdrag: null, slide: null,
    lastPanel: "", lastFade: "", editing: false, dead: false,
    crop: null,
    snap: ovSnapOn(), guides: null,
  };
  const onMedia = () => { if (!st.dead) { st.dirty = true; redraw(); } };
  const videos = typeof medVideoSet === "function" ? medVideoSet(() => { if (!st.dead && st.editing) { st.dirty = true; redraw(); } }) : null;
  const playing = () => (typeof P.playing === "function" ? P.playing() : !v.paused);
  const isMedia = (o) => !!o && !!OV_MEDIA_PATHS[o.kind];
  const m = () => P.model;
  const list = () => m()?.overlays || [];
  const item = (id) => list().find((o) => o.id === id) || null;
  const dur = () => m()?.duration || P.duration();
  const tol = () => 6;
  const snapLines = (id, tm) => ovSnapLines(st.W || 1, st.H || 1, shownAt(tm).filter((o) => o.id !== id && ovVisibleAt(o, tm) && !o.xf && !ovIsFx(o) && !ovIsGlow(o) && o.kind !== "color")
    .map((o) => ovBBox(o, st.W || 1, st.H || 1, ovMeasure)));

  function begin() {
    const mm = m();
    const tx = { before: edState(mm), undo: mm.undo.slice(), redo: mm.redo.slice() };
    emSnapshot(mm);
    return tx;
  }
  function finish(tx, what = "overlay") {
    const mm = m();
    if (!mm || !tx) return false;
    if (edState(mm) === tx.before) { mm.undo = tx.undo; mm.redo = tx.redo; redraw(); renderPanel(); return false; }
    P.edSync(what);
    return true;
  }
  const change = (fn) => { if (!m()) return false; const tx = begin(); fn(m()); return finish(tx); };

  function place() {
    const br = box.getBoundingClientRect(), vr = typeof fxRect === "function" ? fxRect(v) : v.getBoundingClientRect();
    const cs = P.cv?.size?.();
    const vw = cs ? cs.width : (c.virtual ? c.width : v.videoWidth) || c.width || 16, vh = cs ? cs.height : (c.virtual ? c.height : v.videoHeight) || c.height || 9;
    if (!vr.width || !vr.height) return false;
    const k = Math.min(vr.width / vw, vr.height / vh), W = vw * k, H = vh * k;
    const left = vr.left - br.left + (vr.width - W) / 2, top = vr.top - br.top + (vr.height - H) / 2;
    const dpr = window.devicePixelRatio || 1;
    if (Math.abs(W - st.W) < 0.5 && Math.abs(H - st.H) < 0.5 && Math.abs(left - st.left) < 0.5 && Math.abs(top - st.top) < 0.5 && dpr === st.dpr) return false;
    Object.assign(st, { W, H, left, top, dpr });
    Object.assign(layer.style, { left: `${left}px`, top: `${top}px`, width: `${W}px`, height: `${H}px` });
    Object.assign(glowCv.style, { left: `${left}px`, top: `${top}px`, width: `${W}px`, height: `${H}px` });
    for (const cv of [art, ui, glowCv]) { cv.width = Math.max(1, Math.round(W * dpr)); cv.height = Math.max(1, Math.round(H * dpr)); }
    st.dirty = true;
    return true;
  }
  const ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => { if (st.editing && place()) redraw(); }) : null;
  ro?.observe(box);
  ro?.observe(v);
  v.addEventListener("loadedmetadata", () => { if (st.editing) { place(); redraw(); } });
  const fontOff = typeof fontOnLoad === "function" ? fontOnLoad(() => { if (!st.dead) { st.dirty = true; redraw(); if (st.typing) styleEditor(); } }) : null;

  const now = () => P.time();
  const atTime = (o, tm) => (o && kfHas(o) && !ovIsFx(o) ? kfOvAt(o, tm, st.W || 1, st.H || 1, ovMeasure) : o);
  const shownAt = (tm) => list().map((o) => atTime(o, tm));
  function quiet() {
    const dragging = !!(st.editing && st.drag && st.drag.kind !== "click");
    box.classList.toggle("ov-quiet", !!(st.editing && (st.sel || st.crop || st.typing || dragging)));
    box.classList.toggle("ov-dragging", dragging);
  }
  const lookOf = (o, tm) => (typeof xfLook === "function" ? xfLook(m(), o, tm, cvPic(m(), P.clipMeta || c, v)) : null);
  const dressed = (o, tm) => { const look = lookOf(o, tm); return look ? { ...o, look } : o; };
  function redraw() {
    P.tl?.wake();
    quiet();
    if (st.dead || !st.editing) return;
    place();
    const mm = m(), tm = now(), W = st.W, H = st.H;
    const shown = mm ? list().filter((o) => ovVisibleAt(o, tm)).map((o) => dressed(o, tm)) : [];
    st.shown = shown.map((o) => o.id).join(",");
    st.dirty = false;
    const media = shown.filter(isMedia);
    for (const o of media) if (o.kind !== "video" && typeof medLoad === "function") medLoad(o, onMedia);
    const soon = mm ? list().filter((o) => o.kind === "video" && o.from > tm && o.from - tm < 1.5) : [];
    videos?.sync(media.filter((o) => o.kind === "video"), tm, playing(), (typeof P.tlRate === "function" ? P.tlRate() : v.playbackRate) || 1, soon);
    st.moving = shown.some((o) => kfHas(o) || o.fin > 0 || o.fout > 0 || ovMaskZooms(o)) || media.some((o) => o.kind !== "image") || soon.length > 0;
    st.lastT = tm;
    const ctx = art.getContext("2d");
    ctx.setTransform(st.dpr, 0, 0, st.dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    kfOvDraw(ctx, shown.filter((o) => !ovIsGlow(o)), tm, W, H, st.typing?.id, ovMeasure, videos);
    const glows = shown.filter(ovIsGlow), gx = glowCv.getContext("2d");
    gx.setTransform(st.dpr, 0, 0, st.dpr, 0, 0);
    gx.clearRect(0, 0, W, H);
    glowCv.hidden = !glows.length;
    if (glows.length) {
      gx.globalCompositeOperation = "screen";
      kfOvDraw(gx, glows, tm, W, H, null, ovMeasure, null);
      gx.globalCompositeOperation = "source-over";
    }
    const blurs = shown.filter((o) => o.kind === "blur").map((o) => atTime(o, tm));
    while (blursEl.children.length > blurs.length) blursEl.lastChild.remove();
    while (blursEl.children.length < blurs.length) blursEl.appendChild(document.createElement("div"));
    blurs.forEach((o, i) => {
      const d = blursEl.children[i];
      Object.assign(d.style, { left: `${o.x * W}px`, top: `${o.y * H}px`, width: `${o.w * W}px`, height: `${o.h * H}px` });
      const f = `blur(${(o.strength * H).toFixed(2)}px)`;
      d.style.backdropFilter = f;
      d.style.webkitBackdropFilter = f;
      const mk = typeof medWantsMask === "function" && medWantsMask(o) ? `url("${medMaskUrl(o.w * W, o.h * H, +o.round || 0, +o.soft || 0)}")` : "";
      if (d._mk !== mk) {
        d._mk = mk;
        for (const p of ["maskImage", "webkitMaskImage"]) d.style[p] = mk || "none";
        for (const p of ["maskSize", "webkitMaskSize"]) d.style[p] = mk ? "100% 100%" : "";
      }
    });
    drawUi();
    paintFade(tm);
  }
  function drawUi() {
    const ctx = ui.getContext("2d"), W = st.W, H = st.H;
    ctx.setTransform(st.dpr, 0, 0, st.dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    drawSel(ctx, W, H);
    if (st.guides) drawGuides(ctx, W, H);
  }
  function drawSel(ctx, W, H) {
    const draft = st.drag?.kind === "draw" ? item(st.drag.id) : null;
    const o = atTime(item(st.sel), now());
    if (!o && !draft && !st.sel) return;
    const accent = (st.drag && st.accent) || (st.accent = getComputedStyle(root).getPropertyValue("--accent").trim() || "#3b82f6");
    if (draft && draft.kind === "blur") { const b = ovBBox(draft, W, H, ovMeasure); ctx.setLineDash([5, 4]); ctx.strokeStyle = "#fff"; ctx.lineWidth = 1; ctx.strokeRect(b.x + 0.5, b.y + 0.5, b.w, b.h); ctx.setLineDash([]); }
    for (const id of selIds().slice(1)) {
      const x = atTime(item(id), now());
      if (!x || !ovVisibleAt(x, now()) || x.kind === "color" || ovIsFx(x)) continue;
      const b = ovBBox(x, W, H, ovMeasure);
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = accent;
      ctx.strokeRect(b.x - 4, b.y - 4, b.w + 8, b.h + 8);
      ctx.setLineDash([]);
    }
    if (!o || !ovVisibleAt(o, now())) return;
    if (st.crop === o.id && isMedia(o)) {
      medDrawCropped(ctx, o, W, H, now(), videos);
      const F = medFullBox(o);
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 1;
      ctx.strokeStyle = "rgba(255,255,255,.55)";
      ctx.strokeRect(F.x * W + 0.5, F.y * H + 0.5, F.w * W, F.h * H);
      ctx.setLineDash([]);
      ctx.lineWidth = 2;
      ctx.strokeStyle = accent;
      ctx.strokeRect(o.x * W, o.y * H, o.w * W, o.h * H);
      for (const h of medCropHandles(o, W, H)) {
        ctx.fillStyle = "#fff";
        ctx.beginPath();
        if (h.k.length === 2) ctx.rect(h.x - 6, h.y - 6, 12, 12);
        else if (h.k === "n" || h.k === "s") ctx.rect(h.x - 9, h.y - 3, 18, 6);
        else ctx.rect(h.x - 3, h.y - 9, 6, 18);
        ctx.fill();
        ctx.stroke();
      }
      return;
    }
    const b = ovBBox(o, W, H, ovMeasure), pad = 4;
    ctx.setLineDash([5, 4]);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "rgba(0,0,0,.6)";
    ctx.strokeRect(b.x - pad, b.y - pad, b.w + pad * 2, b.h + pad * 2);
    ctx.setLineDash([5, 4]);
    ctx.lineDashOffset = 4;
    ctx.strokeStyle = accent;
    ctx.strokeRect(b.x - pad, b.y - pad, b.w + pad * 2, b.h + pad * 2);
    ctx.setLineDash([]);
    for (const h of ovHandles(o, W, H, ovMeasure)) {
      ctx.fillStyle = "#fff";
      ctx.strokeStyle = accent;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.rect(h.x - 5, h.y - 5, 10, 10);
      ctx.fill();
      ctx.stroke();
    }
  }
  function drawGuides(ctx, W, H) {
    const g = st.guides, path = () => {
      ctx.beginPath();
      for (const x of g.x) { const X = Math.round(x) + 0.5; ctx.moveTo(X, 0); ctx.lineTo(X, H); }
      for (const y of g.y) { const Y = Math.round(y) + 0.5; ctx.moveTo(0, Y); ctx.lineTo(W, Y); }
    };
    path();
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = "rgba(0,0,0,.5)";
    ctx.stroke();
    path();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = OV_GUIDE;
    ctx.stroke();
  }
  function paintFade(tm) {
    const mm = m();
    const a = mm ? ovFadeAlpha(mm, tm) : 0;
    const s = a > 0.001 ? a.toFixed(3) : "0";
    if (fadeEl.style.opacity !== s) fadeEl.style.opacity = s;
  }

  const at = (e) => { const r = layer.getBoundingClientRect(); return { px: e.clientX - r.left, py: e.clientY - r.top }; };
  const frac = (p) => [p.px / (st.W || 1), p.py / (st.H || 1)];
  function setTool(k) {
    if (!OV_TOOLS.some((x) => x[0] === k)) return;
    commitText();
    st.tool = k;
    for (const b of bar.querySelectorAll("[data-ov-tool]")) { const on = b.dataset.ovTool === k; b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); }
    layer.classList.toggle("drawing", k !== "select");
    box.classList.toggle("ov-drawing", k !== "select");
    renderPanel();
  }
  function select(id) {
    if (st.sel === id) return;
    if (st.crop && st.crop !== id) endCrop();
    st.sel = id;
    try { P.tl?.overlaySel?.(id); } catch (e) { console.warn("Glint: overlaySel failed", e); }
    if (id && P.selection?.().sels.length && typeof P.tl?.run === "function") { try { P.tl.run("clearSel"); } catch (e) { console.warn("Glint: clearSel failed", e); } }
    bar.querySelector("[data-ov-del]").disabled = !id;
    quiet();
    drawUi();
    renderPanel();
    try { P.fx?.onSelect?.(id); } catch (e) { console.warn("Glint: the effects did not follow the selection", e); }
  }

  layer.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !m() || st.typing) return;
    const p = at(e), pt = frac(p), mm = m(), tm = now();
    if (st.crop) {
      const own = item(st.crop), shown = atTime(own, tm);
      const h = own && ovVisibleAt(own, tm) ? medCropHandles(shown, st.W, st.H).find((q) => Math.abs(q.x - p.px) <= 9 && Math.abs(q.y - p.py) <= 9) : null;
      if (h) {
        st.drag = { kind: "crop", handle: h.k, id: own.id, tx: begin(), x: p.px, y: p.py, moved: false, base: JSON.parse(JSON.stringify(own)), tm };
        layer.setPointerCapture(e.pointerId);
        return;
      }
      if (shown && ovHit(shown, st.W, st.H, p.px, p.py, 0, ovMeasure)) return;
      endCrop();
    }
    if (st.tool === "select") {
      const o = atTime(item(st.sel), tm);
      const h = o && ovVisibleAt(o, tm) ? ovHandles(o, st.W, st.H, ovMeasure).find((q) => Math.abs(q.x - p.px) <= 7 && Math.abs(q.y - p.py) <= 7) : null;
      const hit = h ? o : ovHitTop(shownAt(tm), tm, st.W, st.H, p.px, p.py, tol(), ovMeasure);
      if (!hit) { select(null); st.drag = { kind: "click", x: p.px, y: p.py }; layer.setPointerCapture(e.pointerId); return; }
      if (!h && (e.shiftKey || e.ctrlKey || e.metaKey) && st.sel && typeof P.tl?.overlaySetSel === "function") {
        const L = selIds(), next = L.includes(hit.id) ? L.filter((x) => x !== hit.id) : [...L, hit.id];
        if (!next.length) select(null);
        else { try { P.tl.overlaySetSel(next, L.includes(hit.id) ? (st.sel === hit.id ? next[next.length - 1] : st.sel) : hit.id); } catch (err) { console.warn("Glint: overlaySetSel failed", err); } }
        redraw();
        renderPanel();
        return;
      }
      select(hit.id);
      const own = item(hit.id), keyed = kfHas(own);
      st.drag = { kind: h ? "resize" : "move", handle: h?.k, id: hit.id, start: pt, orig: JSON.parse(JSON.stringify(hit)), tx: begin(), x: p.px, y: p.py, moved: false,
        keyed, tm, base: keyed ? JSON.parse(JSON.stringify(own)) : null, T0: keyed ? kfOvT(own, tm) : null, lines: snapLines(hit.id, tm) };
    } else if (st.tool === "text") {
      startText(pt);
      e.preventDefault();
      return;
    } else {
      const tx = begin();
      const o = ovMake(st.tool, st.style, pt, pt, typeof emNewItemLen === "function" ? emNewItemLen(mm) : mm.duration);
      mm.overlays.push(o);
      select(o.id);
      st.drag = { kind: "draw", id: o.id, start: pt, tx, x: p.px, y: p.py, moved: false };
    }
    layer.setPointerCapture(e.pointerId);
    redraw();
  });
  layer.addEventListener("pointermove", (e) => {
    if (!st.drag) { hover(e); return; }
    dragG(e);
  });
  const dragG = ovGate((e) => {
    const d = st.drag;
    if (!d) return;
    const p = at(e), pt = frac(p);
    if (!d.moved && Math.hypot(p.px - d.x, p.py - d.y) < 3) return;
    d.moved = true;
    if (d.kind === "click") return;
    const mm = m(), i = mm.overlays.findIndex((o) => o.id === d.id);
    if (i < 0) return;
    const cur = mm.overlays[i];
    let next = cur;
    st.guides = null;
    if (d.lines && st.snap && !e.altKey && (d.kind === "move" || (d.kind === "resize" && d.orig.kind !== "text"))) {
      const W = st.W || 1, H = st.H || 1;
      let s;
      if (d.kind === "move") { const b = ovBBox(d.orig, W, H, ovMeasure); s = ovSnapBox({ ...b, x: b.x + (pt[0] - d.start[0]) * W, y: b.y + (pt[1] - d.start[1]) * H }, d.lines, OV_SNAP_TOL); }
      else s = ovSnapPt(p.px, p.py, d.lines, OV_SNAP_TOL);
      pt[0] += s.dx / W;
      pt[1] += s.dy / H;
      if (s.gx.length || s.gy.length) st.guides = { x: s.gx, y: s.gy };
    }
    if (d.kind === "crop") {
      const b0 = d.base, T = kfOvT(b0, d.tm), mx = b0.x + b0.w / 2, my = b0.y + b0.h / 2;
      const q = kfHas(b0) ? medUnmove(pt, T, mx, my) : pt;
      next = medCropDrag(b0, d.handle, q[0], q[1]);
      if (kfHas(b0)) next.keys = medCropKeys(b0.keys, b0, next);
      mm.overlays[i] = next;
      redraw();
      return;
    }
    if (d.keyed && (d.kind === "move" || d.kind === "resize")) {
      let T = d.kind === "move" ? kfOvMoveT(d.T0, pt[0] - d.start[0], pt[1] - d.start[1])
        : kfOvResizeT(d.base, d.T0, d.orig, ovResized(d.orig, d.handle, pt[0], pt[1], st.W, st.H, ovMeasure), d.handle, st.W, st.H, ovMeasure);
      if (KF_UNIFORM.includes(cur.kind)) T = { ...T, sy: T.sx };
      next = { ...cur, keys: kfPut(d.base.keys, d.tm, T) };
    } else if (d.kind === "move") next = ovMoved(d.orig, pt[0] - d.start[0], pt[1] - d.start[1]);
    else if (d.kind === "resize") next = ovResized(d.orig, d.handle, pt[0], pt[1], st.W, st.H, ovMeasure);
    else if (cur.kind === "pen") {
      const last = cur.pts[cur.pts.length - 1];
      if (Math.hypot((pt[0] - last[0]) * st.W, (pt[1] - last[1]) * st.H) >= 2) cur.pts.push([pt[0], pt[1]]);
    } else if (cur.kind === "line" || cur.kind === "arrow") { cur.x2 = pt[0]; cur.y2 = pt[1]; }
    else Object.assign(cur, { x: Math.min(d.start[0], pt[0]), y: Math.min(d.start[1], pt[1]), w: Math.abs(pt[0] - d.start[0]), h: Math.abs(pt[1] - d.start[1]) });
    if (next !== cur) mm.overlays[i] = next;
    redraw();
  });
  const endDrag = (e) => {
    dragG.flush();
    const d = st.drag;
    if (!d) return;
    st.drag = null;
    st.guides = null;
    quiet();
    try { layer.releasePointerCapture(e.pointerId); } catch {}
    if (d.kind === "click") { if (!d.moved && e.type === "pointerup") P.toggle(); return; }
    const o = item(d.id);
    if (d.kind === "draw" && o) {
      const dw = 0.18, dh = 0.18 * (st.W / (st.H || 1));
      if (!d.moved) {
        if (o.kind === "line" || o.kind === "arrow") Object.assign(o, { x1: d.start[0] - dw / 2, x2: d.start[0] + dw / 2 });
        else if (o.kind === "pen") {}
        else Object.assign(o, { x: d.start[0] - dw / 2, y: d.start[1] - dh / 4, w: dw, h: dh / 2 });
      } else if ((o.kind === "rect" || o.kind === "ellipse" || o.kind === "blur") && (o.w * st.W < 4 || o.h * st.H < 4)) {
        o.w = Math.max(o.w, 4 / (st.W || 1));
        o.h = Math.max(o.h, 4 / (st.H || 1));
      }
      if (o.kind !== "pen") setTool("select");
    }
    finish(d.tx);
    redraw();
    renderPanel();
  };
  layer.addEventListener("pointerup", endDrag);
  layer.addEventListener("pointercancel", endDrag);
  layer.addEventListener("dblclick", (e) => {
    if (!m() || st.typing) return;
    const p = at(e);
    const hit = ovHitTop(shownAt(now()), now(), st.W, st.H, p.px, p.py, tol(), ovMeasure);
    if (hit?.kind === "text") { e.preventDefault(); editText(hit.id); }
    else if (ovIsMask(hit)) { e.preventDefault(); select(hit.id); focusContent(); }
    else if (!hit && st.tool === "select") P.fullscreen();
  });
  function addMedia(info) {
    if (!m() || !info?.path) return null;
    commitText();
    const cs = P.cv?.size?.();
    const pw = cs ? cs.width : (c.virtual ? c.width : v.videoWidth) || c.width || 16, ph = cs ? cs.height : (c.virtual ? c.height : v.videoHeight) || c.height || 9;
    const o = medMake(info, now(), pw, ph);
    change((mm) => { mm.overlays.push(o); });
    setTool("select");
    select(o.id);
    redraw();
    if (info.kind === "video" && info.audio) offerSound(info, o.id);
    return o.id;
  }
  function offerSound(info, id) {
    clearTimeout(st.offerTimer);
    offer.innerHTML = `<span>${esc(t("This clip has sound. It is not heard on the picture."))}</span><button type="button" class="btn sm" data-med-sound>${esc(t("Add its sound too"))}</button><button type="button" class="med-x" data-med-x aria-label="${esc(t("Close"))}">×</button>`;
    offer.hidden = false;
    offer.onclick = async (e) => {
      if (e.target.closest("[data-med-x]")) { offer.hidden = true; return; }
      if (!e.target.closest("[data-med-sound]")) return;
      offer.hidden = true;
      const o = item(id);
      if (!o || typeof P.addFileRow !== "function") return;
      try {
        const a = await invoke("editor_audio_info", { path: info.path });
        if (st.dead || !item(id)) return;
        const was = P.time();
        if (Math.abs(was - o.from) > 0.01) P.seek(o.from, false, true);
        P.addFileRow(a);
        flash(t("Added {name} as a new audio track", { name: a.title || o.title }));
      } catch (err) { flash(String(err?.message ?? err), true); }
    };
    st.offerTimer = setTimeout(() => { offer.hidden = true; }, 12000);
  }
  function startCrop(id) {
    const o = item(id);
    if (!isMedia(o)) return false;
    commitText();
    if (st.tool !== "select") setTool("select");
    if (!ovVisibleAt(o, now())) P.seek(o.from, false, true);
    select(id);
    st.crop = id;
    box.classList.add("ov-cropping");
    drawUi();
    renderPanel();
    return true;
  }
  function endCrop() {
    if (!st.crop) return;
    st.crop = null;
    box.classList.remove("ov-cropping");
    drawUi();
    renderPanel();
  }
  function resetCrop(id) {
    const o = item(id);
    if (!isMedia(o)) return;
    change((mm) => {
      const i = mm.overlays.findIndex((x) => x.id === id), n = medCropReset(o);
      if (kfHas(o)) n.keys = medCropKeys(o.keys, o, n);
      mm.overlays[i] = n;
    });
    redraw();
    renderPanel();
  }
  function addColor() {
    const mm = m();
    if (!mm) return null;
    const o = ovMakeColor(now(), Math.max(dur(), typeof emEnd === "function" ? emEnd(mm) : 0));
    change((x) => { x.overlays = [...(x.overlays || []), o]; });
    if (st.tool !== "select") setTool("select");
    select(o.id);
    redraw();
    return o.id;
  }
  function addNew(kind) {
    const mm = m();
    if (!mm) return null;
    commitText();
    if (kind === "media") { medPick(); return null; }
    if (kind === "color") return addColor();
    const len = typeof emNewItemLen === "function" ? emNewItemLen(mm) : mm.duration, W = st.W || 16, H = st.H || 9;
    let o;
    if (kind === "text" || kind === "mask") {
      o = { ...ovMake(kind, st.style, [0.5, 0.5], [0.5, 0.5], len), text: kind === "mask" ? t("TITLE") : t("Text") };
      const b = ovTextBox({ ...o, x: 0 }, W, H, ovMeasure);
      o.x = 0.5 + ((ovAlignOff(o) - 0.5) * b.w) / W;
      o.y = 0.5 - b.h / H / 2;
    } else {
      const w = 0.3, h = Math.min(0.5, (0.2 * W) / H);
      o = ovMake(kind === "blur" ? "blur" : "rect", st.style, [0.5 - w / 2, 0.5 - h / 2], [0.5 + w / 2, 0.5 + h / 2], len);
    }
    if (!o) return null;
    change((x) => { x.overlays.push(o); });
    if (st.tool !== "select") setTool("select");
    select(o.id);
    redraw();
    renderPanel();
    if (kind === "text" || kind === "mask") focusContent();
    return o.id;
  }
  function focusContent() {
    const ta = panel.querySelector("[data-ov-text]");
    if (!ta) return;
    if (!ta.offsetParent) { try { root.__wsSetTab?.("overlays", false); } catch {} }
    ta.focus();
    ta.select();
  }
  const copyOf = (o) => (ovIsFx(o) || o.kind === "color" ? { ...JSON.parse(JSON.stringify(o)), id: ovNewId(), from: o.to, to: o.to + (o.to - o.from), ...(Array.isArray(o.keys) ? { keys: o.keys.map((k) => ({ ...k, t: k.t + (o.to - o.from) })) } : {}) } : { ...ovMoved(o, 0.03, 0.03), id: ovNewId() });
  function duplicate(id) {
    const o = item(id);
    if (!o || !m()) return null;
    const copy = copyOf(o);
    change((mm) => { mm.overlays.splice(mm.overlays.findIndex((x) => x.id === id) + 1, 0, copy); });
    select(copy.id);
    redraw();
    return copy.id;
  }
  function duplicateSel() {
    const ids = selIds();
    if (!ids.length || !m()) return false;
    commitText();
    if (ids.length === 1) return !!duplicate(ids[0]);
    const made = [];
    change((mm) => {
      for (const id of ids) {
        const i = mm.overlays.findIndex((x) => x.id === id);
        if (i < 0) continue;
        const cp = copyOf(mm.overlays[i]);
        mm.overlays.splice(i + 1, 0, cp);
        made.push(cp.id);
      }
    });
    if (!made.length) return false;
    select(made[0]);
    try { P.tl?.overlaySetSel?.(made, made[0]); } catch (e) { console.warn("Glint: overlaySetSel failed", e); }
    redraw();
    renderPanel();
    return true;
  }
  function removeSel() {
    if (!st.sel) return false;
    if (selIds().length > 1 && typeof P.tl?.run === "function") { try { if (P.tl.run("remove")) return true; } catch (e) { console.warn("Glint: timeline remove failed", e); } }
    return deleteSel();
  }
  function remove(id) {
    if (!item(id)) return false;
    if (st.sel === id) select(null);
    if (st.crop === id) endCrop();
    change((mm) => { mm.overlays = mm.overlays.filter((o) => o.id !== id); });
    redraw();
    return true;
  }
  function restack(id, top) {
    const o = item(id);
    if (!o) return;
    change((mm) => { const rest = mm.overlays.filter((x) => x !== o); mm.overlays = top ? [...rest, o] : [o, ...rest]; });
    redraw();
  }
  layer.addEventListener("contextmenu", (e) => {
    if (!m() || st.typing || typeof medOpenMenu !== "function") return;
    e.preventDefault();
    e.stopPropagation();
    const p = at(e), tm = now();
    const hit = ovHitTop(shownAt(tm), tm, st.W, st.H, p.px, p.py, tol(), ovMeasure);
    if (hit) select(hit.id);
    const it = (act, path, label, cls = "") => `<button data-med="${act}" class="${cls}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg><span>${esc(label)}</span></button>`;
    const CROP = "M7 3v14h14M3 7h14v14";
    let html = "";
    if (hit) {
      html += `<div class="menu-head">${esc(ovItemLabel(hit))}</div>`;
      if (isMedia(hit)) html += it("crop", CROP, t("Crop"));
      html += it("front", "M8 8h12v12H8zM4 4h12v2M4 4v12h2", t("Bring to front")) + it("back", "M4 4h12v12H4zM20 8v12H8", t("Send to back"))
        + it("dup", "M8 8h12v12H8zM4 16V4h12", t("Duplicate")) + it("del", "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13", t("Delete"), "danger") + "<hr>";
    } else if (typeof P.cv?.crop === "function") {
      html += it("crop-clip", CROP, t("Crop"));
      if (typeof P.cv?.rotate === "function") html += it("rot-left", "M4 4v5h5M4.6 9A8 8 0 1 1 4 13", t("Rotate left 90°")) + it("rot-right", "M20 4v5h-5M19.4 9A8 8 0 1 0 20 13", t("Rotate right 90°"));
      html += "<hr>";
    }
    if (P.zm?.menuHtml) html += P.zm.menuHtml(it);
    html += it("add", OV_ADD_PATH, t("Add a picture, GIF or clip"));
    const mx = e.clientX, my = e.clientY;
    medOpenMenu(html, e.clientX, e.clientY, (act) => {
      if (P.zm?.menuAct?.(act, mx, my)) return;
      if (act === "crop" && hit) startCrop(hit.id);
      else if (act === "crop-clip") P.cv?.crop?.();
      else if (act === "rot-left") P.cv?.rotate?.(-90);
      else if (act === "rot-right") P.cv?.rotate?.(90);
      else if (act === "front" && hit) restack(hit.id, true);
      else if (act === "back" && hit) restack(hit.id, false);
      else if (act === "dup" && hit) duplicate(hit.id);
      else if (act === "del" && hit) remove(hit.id);
      else if (act === "add") medPick();
    });
  });

  function hover(e) {
    if (st.crop && m()) {
      const p = at(e), own = atTime(item(st.crop), now());
      const h = own ? medCropHandles(own, st.W, st.H).find((q) => Math.abs(q.x - p.px) <= 9 && Math.abs(q.y - p.py) <= 9) : null;
      const cur = !h ? "" : h.k === "n" || h.k === "s" ? "ns-resize" : h.k === "e" || h.k === "w" ? "ew-resize" : h.k === "nw" || h.k === "se" ? "nwse-resize" : "nesw-resize";
      if (layer.style.cursor !== cur) layer.style.cursor = cur;
      return;
    }
    if (st.tool !== "select" || !m()) { layer.style.cursor = ""; return; }
    const p = at(e), tm = now(), o = atTime(item(st.sel), tm);
    const h = o && ovVisibleAt(o, tm) ? ovHandles(o, st.W, st.H, ovMeasure).find((q) => Math.abs(q.x - p.px) <= 7 && Math.abs(q.y - p.py) <= 7) : null;
    const cur = h ? (h.k === "nw" || h.k === "se" ? "nwse-resize" : h.k === "ne" || h.k === "sw" ? "nesw-resize" : "crosshair")
      : ovHitTop(shownAt(tm), tm, st.W, st.H, p.px, p.py, tol(), ovMeasure) ? "move" : "";
    if (layer.style.cursor !== cur) layer.style.cursor = cur;
  }

  function startText(pt) {
    const mm = m(), tx = begin();
    const o = ovMake("text", st.style, pt, pt, typeof emNewItemLen === "function" ? emNewItemLen(mm) : mm.duration);
    o.y = Math.max(0, pt[1] - (o.size * OV_LINE_H) / 2);
    mm.overlays.push(o);
    select(o.id);
    openEditor(o, tx, true);
  }
  function editText(id) {
    const o = item(id);
    if (!o) return;
    select(id);
    openEditor(o, begin(), false);
  }
  function openEditor(o, tx, fresh) {
    st.typing = { id: o.id, tx, fresh, old: o.text };
    editor.hidden = false;
    editor.value = o.text;
    styleEditor();
    redraw();
    const focus = () => { if (st.typing?.id === o.id && document.activeElement !== editor) { editor.focus(); editor.select(); } };
    focus();
    setTimeout(focus, 0);
  }
  function styleEditor() {
    const o = st.typing && atTime(item(st.typing.id), now());
    if (!o) return;
    const px = o.size * st.H;
    const width = Math.max(px * 2, ...ovLines({ text: editor.value || " " }).map((l) => ovMeasure(l, px, o.font))) + px;
    Object.assign(editor.style, {
      left: `${o.x * st.W - width * ovAlignOff(o)}px`, top: `${o.y * st.H}px`, font: ovFont(px, o.font), lineHeight: `${px * OV_LINE_H}px`, color: o.color,
      textAlign: o.align === "center" || o.align === "right" ? o.align : "left",
      width: `${width}px`,
      height: `${ovLines({ text: editor.value || " " }).length * px * OV_LINE_H + 4}px`,
      textShadow: o.outline ? "0 0 3px #000, 0 0 3px #000" : "none",
    });
  }
  editor.addEventListener("input", () => {
    const o = st.typing && item(st.typing.id);
    if (!o) return;
    o.text = editor.value;
    styleEditor();
    const ta = panel.querySelector("[data-ov-text]");
    if (ta && document.activeElement !== ta && o.id === st.sel) ta.value = editor.value;
    if (o.id === st.sel) nameLive(o);
  });
  editor.addEventListener("ov-key", (e) => (e.detail === "cancel" ? cancelText() : commitText()));
  editor.addEventListener("blur", (e) => { const toPanel = !!e.relatedTarget?.matches?.("[data-ov-text]"); st.hold = toPanel; try { commitText(toPanel); } finally { st.hold = false; } });
  function closeEditor() {
    editor.hidden = true;
    if (document.activeElement === editor) editor.blur();
  }
  function commitText(keepEmpty = false) {
    const ty = st.typing;
    if (!ty) return;
    st.typing = null;
    closeEditor();
    const mm = m(), o = item(ty.id);
    if (mm && o && !o.text.trim() && !keepEmpty) { mm.overlays = mm.overlays.filter((x) => x.id !== o.id); if (st.sel === o.id) select(null); }
    finish(ty.tx);
    if (st.tool === "text") setTool("select");
    redraw();
  }
  function cancelText() {
    const ty = st.typing;
    if (!ty) return;
    st.typing = null;
    closeEditor();
    const mm = m(), o = item(ty.id);
    if (mm && o) {
      if (ty.fresh) { mm.overlays = mm.overlays.filter((x) => x.id !== o.id); select(null); }
      else o.text = ty.old;
    }
    finish(ty.tx);
    if (st.tool === "text") setTool("select");
    redraw();
  }

  bar.addEventListener("mousedown", (e) => e.preventDefault());
  bar.addEventListener("pointerdown", (e) => e.stopPropagation());
  bar.addEventListener("click", (e) => {
    const b = e.target.closest("[data-ov-tool], [data-ov-del], [data-ov-add], [data-ov-mask], [data-ov-snap]");
    if (!b) return;
    if (b.hasAttribute("data-ov-snap")) { st.snap = !st.snap; ovSnapSet(st.snap); snapBtn(); }
    else if (b.hasAttribute("data-ov-mask")) addNew("mask");
    else if (b.dataset.ovTool) setTool(b.dataset.ovTool);
    else if (b.hasAttribute("data-ov-add")) medPick();
    else removeSel();
  });
  for (const b of bar.querySelectorAll("[data-ov-tool]")) { const on = b.dataset.ovTool === st.tool; b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); }
  const snapBtn = () => { const b = bar.querySelector("[data-ov-snap]"); b.classList.toggle("on", st.snap); b.setAttribute("aria-pressed", String(st.snap)); };
  snapBtn();
  function deleteSel() {
    const id = st.sel;
    if (!id || !m()) return false;
    if (st.crop === id) endCrop();
    select(null);
    change((mm) => { mm.overlays = mm.overlays.filter((o) => o.id !== id); });
    redraw();
    return true;
  }

  const editable = (o) => !!o && !ovIsFx(o) && !ovIsGlow(o);
  function selIds() {
    if (!st.sel || !item(st.sel)) return [];
    let L = [];
    try { L = P.tl?.overlaySelections?.() || []; } catch { L = []; }
    return L.includes(st.sel) ? [st.sel, ...L.filter((id) => id !== st.sel && item(id))] : [st.sel];
  }
  const targets = () => selIds().map(item).filter(editable);
  const picH = () => { const cs = P.cv?.size?.(); return Math.round(cs ? cs.height : (c.virtual ? c.height : v.videoHeight) || c.height || 1080) || 1080; };
  const ovSizeMax = (kind) => (kind === "mask" ? 80 : 20);
  const outText = (k, x) => (k === "spacing" ? `${x}%` : k === "size" ? t("{n} px", { n: Math.round((x / 100) * picH()) }) : ["round", "soft", "opacity"].includes(k) ? `${x}%` : String(x));
  const sizeTip = (x) => t("{pct}% of the video height", { pct: x });
  function shownStyle(o) {
    const s = st.style;
    if (!o) return s;
    return {
      color: o.color || s.color,
      width: o.width !== undefined ? ovClamp(Math.round(o.width / OV_WIDTH_UNIT), 1, 24) : s.width,
      size: o.size !== undefined ? ovClamp(Math.round(o.size * 100), 2, ovSizeMax(o.kind)) : s.size,
      fill: o.fill || s.fill,
      outline: o.outline !== undefined ? o.outline : s.outline,
      strength: o.strength !== undefined ? ovLevel(o.strength) : s.strength,
      round: o.kind === "blur" ? Math.round((+o.round || 0) * 100) : s.round,
      soft: o.kind === "blur" ? Math.round((+o.soft || 0) * 100) : s.soft,
      font: ovHasWords(o) ? ovFontId(o.font) : s.font,
      align: ovHasWords(o) ? (o.align === "center" || o.align === "right" ? o.align : "left") : s.align,
    };
  }
  const group = (title, body, cls = "") => (body ? `<div class="ov-group${cls ? ` ${cls}` : ""}"><div class="ov-gt">${esc(title)}</div>${body}</div>` : "");
  const hbtn = (act, label, path, cls = "") => `<button type="button" class="ov-hbtn${cls ? ` ${cls}` : ""}" data-ov-act="${act}" title="${esc(label)}" aria-label="${esc(label)}">${svg(path)}</button>`;
  const headHtml = (icon, name, kindName, btns) => `<div class="ov-headwrap"><div class="ov-head"><span class="ov-hicon">${svg(icon)}</span><span class="ov-hname"><small data-ov-hkind${kindName && kindName !== name ? "" : " hidden"}>${esc(kindName)}</small><b data-ov-hname title="${esc(name)}">${esc(name)}</b></span>${btns}</div></div>`;
  const selBtns = () => hbtn("dup", t("Duplicate"), OV_DUP_PATH, "ov-hfull") + hbtn("delete", t("Delete"), OV_DEL_PATH, "ov-hfull") + hbtn("more", t("More"), OV_MORE_PATH, "ov-hmore") + hbtn("deselect", t("Deselect"), OV_X_PATH, "ov-hfull");
  function styleHtml(caps, s, o) {
    let html = "";
    const has = (k) => caps.includes(k);
    const slider = (key, label, min, max, value, tip = "") => `<div class="e-sliders ov-style"><label class="e-slider"${tip ? ` title="${esc(tip)}"` : ""}><span>${esc(label)}</span><input type="range" min="${min}" max="${max}" step="1" value="${value}" data-ov-input="${key}"><output>${esc(outText(key, value))}</output></label></div>`;
    if (has("color")) {
      const swatches = ovIsMask(o) ? OV_MASK_COLORS : OV_COLORS, cur = String(s.color).toLowerCase(), custom = !swatches.includes(cur);
      html += `<div class="ov-row"><span>${esc(ovIsMask(o) ? t("Background") : t("Color"))}</span><div class="ov-swatches">${swatches.map((col) => `<button type="button" class="ov-sw${col === cur ? " on" : ""}" data-ov-color="${col}" style="--sw:${col}" aria-label="${esc(ovColorName(col))}" title="${esc(ovColorName(col))}"></button>`).join("")}<label class="ov-pick${custom ? " on" : ""}" style="--sw:${esc(s.color)}" title="${esc(t("Custom color"))}"><input type="color" data-ov-input="color" value="${esc(s.color)}" aria-label="${esc(t("Custom color"))}">${svg(OV_PICK_PATH)}</label></div></div>`;
    }
    if (has("font") && typeof fontOptionsHtml === "function") { if (!FONTS.sys) fontSystemList().then(() => { if (!st.dead) renderPanel(); });html += `<label class="ov-row ov-fontrow"><span>${esc(t("Font"))}</span><select class="ov-font" data-ov-input="font" aria-label="${esc(t("Font"))}">${fontOptionsHtml(s.font)}</select></label>`; }
    if (has("size")) html += slider("size", t("Size"), 2, ovSizeMax(o ? o.kind : st.tool), s.size, sizeTip(s.size));
    if (has("spacing") && o) html += slider("spacing", t("Letter spacing"), OV_MASK_SPACING[0] * 100, OV_MASK_SPACING[1] * 100, Math.round((+o.spacing || 0) * 100));
    if (has("align")) {
      const alignName = { left: t("Align left"), center: t("Center"), right: t("Align right") };
      html += `<div class="ov-row"><span>${esc(t("Alignment"))}</span><div class="ov-align" role="group" aria-label="${esc(t("Alignment"))}">${OV_ALIGNS.map((a) => `<button type="button" class="ov-al${s.align === a ? " on" : ""}" data-ov-align="${a}" aria-pressed="${s.align === a}" aria-label="${esc(alignName[a])}" title="${esc(alignName[a])}">${svg(OV_ALIGN_PATHS[a])}</button>`).join("")}</div></div>`;
    }
    if (has("italic") && o) html += `<label class="check ov-row"><input type="checkbox" data-ov-input="italic"${o.italic ? " checked" : ""}><span>${esc(t("Italic"))}</span></label>`;
    if (has("outline")) html += `<label class="check ov-row ov-olrow"><input type="checkbox" data-ov-input="outline"${s.outline ? " checked" : ""}><span>${esc(t("Outline"))}</span><span class="ov-olprev${s.outline ? " on" : ""}" style="color:${esc(s.color)}" aria-hidden="true">Aa</span></label>`;
    if (has("width")) html += slider("width", t("Thickness"), 1, 24, s.width);
    if (has("fill")) html += `<label class="ov-row"><span>${esc(t("Fill"))}</span><select data-ov-input="fill">${[["none", t("None")], ["solid", t("Solid")], ["half", t("See-through")]].map(([k, lab]) => `<option value="${k}"${s.fill === k ? " selected" : ""}>${esc(lab)}</option>`).join("")}</select></label>`;
    if (has("strength")) html += slider("strength", t("Strength"), 1, 10, s.strength);
    if (has("round")) html += slider("round", t("Round corners"), 0, 100, s.round);
    if (has("soft")) html += slider("soft", t("Soft edge"), 0, 100, s.soft);
    if (has("opacity") && o) { const op = Math.round(ovClamp(ovNum(o.opacity, 1), 0, 1) * 100); html += slider("opacity", ovIsMask(o) ? t("Background opacity") : t("Opacity"), 5, 100, op); }
    if (has("invert") && o) html += `<label class="check ov-row" title="${esc(t("The letters are filled and the video shows around them"))}"><input type="checkbox" data-ov-input="invert"${o.invert ? " checked" : ""}><span>${esc(t("Fill outside"))}</span></label>`;
    if (has("loop") && o) html += `<label class="check ov-row"><input type="checkbox" data-ov-input="loop"${o.loop ? " checked" : ""}><span>${esc(t("Loop"))}</span></label>`;
    if (has("crop") && o) {
      const cropped = ["l", "t", "r", "b"].some((k) => (o.crop?.[k] || 0) > 1e-6);
      html += `<div class="ov-btns">${st.crop === o.id
        ? `<button type="button" class="btn sm on" data-ov-act="cropDone">${esc(t("Done"))}</button>`
        : `<button type="button" class="btn sm" data-ov-act="crop">${esc(t("Crop"))}</button>`}
        <button type="button" class="btn sm" data-ov-act="cropReset"${cropped ? "" : " disabled"}>${esc(t("Reset crop"))}</button></div>`;
      if (st.crop === o.id) html += `<div class="small">${esc(t("Drag an edge or a corner inward to crop, then press Done."))}</div>`;
    }
    return html;
  }
  function timingHtml(o, D) {
    const pct = (x) => `${ovClamp((x / D) * 100, 0, 100)}%`;
    return `<div class="ov-row ov-shows"><span>${esc(t("Shows from"))}</span>
        <input class="ov-time" data-ov-time="from" value="${esc(ovFmtTime(o.from))}" aria-label="${esc(t("Starts at"))}" title="${esc(t("Starts at"))}">
        <span class="ov-dash">${esc(t("to"))}</span>
        <input class="ov-time" data-ov-time="to" value="${esc(ovFmtTime(o.to))}" aria-label="${esc(t("Ends at"))}" title="${esc(t("Ends at"))}"></div>
      <div class="ov-rbar" aria-hidden="true"><div class="ov-rsel" style="left:${pct(o.from)};width:${pct(o.to - o.from)}"><i data-ov-end="from"></i><i data-ov-end="to"></i></div><div class="ov-rnow" style="left:${pct(now())}"></div>${kfDiamonds(o.keys, D, now())}</div>
      ${o.kind === "color" ? `<div class="ov-row"><span>${esc(t("Length"))}</span><input type="number" class="ov-num" min="0.1" max="600" step="0.1" data-ov-len value="${Math.round((o.to - o.from) * 100) / 100}" aria-label="${esc(t("Length"))}"><span class="small">${esc(t("s"))}</span></div>` : ""}
      <div class="ov-btns">
        <button type="button" class="btn sm" data-ov-act="fromNow">${esc(t("From the playhead"))}</button>
        <button type="button" class="btn sm" data-ov-act="toNow">${esc(t("Until the playhead"))}</button>
        <button type="button" class="btn sm" data-ov-act="whole">${esc(t("Whole clip"))}</button>
      </div>`;
  }
  function maskAnimHtml(o) {
    const cur = ovMaskAnim(o), name = { none: t("None"), zoom: t("Zoom in"), fade: t("Fade in and out") };
    return `<label class="ov-row"><span>${esc(t("Animation"))}</span><select data-ov-input="anim" aria-label="${esc(t("Animation"))}">${OV_MASK_ANIMS.map((k) => `<option value="${k}"${k === cur ? " selected" : ""}>${esc(name[k])}</option>`).join("")}</select></label>`
      + (cur === "fade" ? fadeRowHtml(o) : "");
  }
  const fadeRowHtml = (o) => `<div class="ov-row ov-ifade" title="${esc(t("0 is off."))}"><span>${esc(t("Fade in / out"))}</span>
        <input type="number" class="ov-num" min="0" max="10" step="0.1" data-ov-ifade="fin" value="${Math.round((+o.fin || 0) * 100) / 100}" aria-label="${esc(t("Fade in"))}">
        <input type="number" class="ov-num" min="0" max="10" step="0.1" data-ov-ifade="fout" value="${Math.round((+o.fout || 0) * 100) / 100}" aria-label="${esc(t("Fade out"))}"><span class="small">${esc(t("s"))}</span></div>`;
  function animHtml(o) {
    if (ovIsMask(o)) return maskAnimHtml(o);
    return (o.kind === "blur" ? "" : fadeRowHtml(o)) + (o.kind === "color" ? "" : kfControls(o.keys, now(), o.smooth));
  }
  function renderPanel() {
    if (st.dead) return;
    const mm = m(), T = mm ? targets() : [], o = T[0] || null, D = dur();
    let html = `<div class="e-title">${esc(t("Text and drawing"))}</div>`;
    if (!mm) html += `<div class="small">${esc(t("Loading…"))}</div>`;
    else if (T.length > 1) {
      const caps = ovCaps(o.kind).filter((k) => k !== "crop" && T.every((x) => ovCaps(x.kind).includes(k)));
      html += headHtml(OV_MANY_PATH, t("{n} overlays", { n: T.length }), "", selBtns());
      html += group(t("Style"), styleHtml(caps, shownStyle(o), o)) || `<div class="small">${esc(t("These overlays have no settings in common."))}</div>`;
    }
    else if (o) {
      const kindName = ovName(o.kind === "pen" ? "drawing" : o.kind), name = ovItemLabel(o);
      html += headHtml(ovKindPath(o.kind), name, kindName, selBtns());
      if (ovHasWords(o)) html += group(t("Content"), `<textarea class="ov-content" data-ov-text rows="2" spellcheck="false" aria-label="${esc(t("Text"))}">${esc(o.text)}</textarea>`);
      html += group(t("Timing"), timingHtml(o, D), "ov-timing");
      html += group(t("Style"), styleHtml(ovCaps(o.kind), shownStyle(o), o));
      html += group(t("Animation"), animHtml(o));
    }
    else if (st.tool !== "select") {
      const k = st.tool;
      html += headHtml(ovKindPath(k), ovName(k), t("Tool"), hbtn("toolDone", t("Back to Select"), OV_X_PATH));
      html += `<div class="small">${esc(k === "text" ? t("Click on the picture to type a text.") : k === "pen" ? t("Draw on the picture with the mouse.") : t("Drag on the picture to draw it."))}</div>`;
      html += group(t("Style"), styleHtml(ovCaps(k), shownStyle(null), null));
    }
    else {
      html += `<div class="ov-empty">${esc(t("Select an overlay to edit it"))}</div>`;
      html += group(t("Add overlay"), `<div class="ov-adds">${OV_ADDS.map(([k, d]) => `<button type="button" class="ov-add" data-ov-new="${k}">${svg(d)}<span>${esc(ovAddName(k))}</span>${svg(OV_PLUS_PATH)}</button>`).join("")}</div>`);
      const L = list().filter(editable);
      if (L.length) html += group(t("Overlays"), `<div class="ov-list" role="list">${L.slice().reverse().map((x) => `<button type="button" role="listitem" class="ov-item" data-ov-pick="${esc(x.id)}"><span class="ov-ik">${svg(ovKindPath(x.kind))}</span><span class="ov-in">${esc(ovItemLabel(x))}</span><span class="ov-it">${esc(ovFmtTime(x.from))}–${esc(ovFmtTime(x.to))}</span></button>`).join("")}</div>`);
    }
    const busy = st.hold || st.slide || st.rdrag || document.activeElement?.matches?.(".e-ov input:not([type=range]):not([type=checkbox]):not([type=color]), .e-ov select, .e-ov textarea");
    if (html !== st.lastPanel && !busy) { st.lastPanel = html; panel.innerHTML = html; }
    renderFade();
  }
  function nameLive(o) {
    const b = panel.querySelector("[data-ov-hname]"), n = ovItemLabel(o);
    if (b && b.textContent !== n) { b.textContent = n; b.title = n; }
    const k = panel.querySelector("[data-ov-hkind]");
    if (k) k.hidden = !k.textContent || k.textContent === n;
  }
  function renderFade() {
    const mm = m();
    const val = (x) => (Math.round((+x || 0) * 10) / 10).toString();
    const html = `<div class="e-title">${esc(t("Fade"))}</div>
      <div class="ov-fades">
        <label class="ov-row"><span>${esc(t("Fade in"))}</span><input type="number" class="ov-num" min="0" max="10" step="0.1" data-ov-fade="fadeIn" value="${val(mm?.fadeIn)}" ${mm ? "" : "disabled"}><span class="small">${esc(t("s"))}</span></label>
        <label class="ov-row"><span>${esc(t("Fade out"))}</span><input type="number" class="ov-num" min="0" max="10" step="0.1" data-ov-fade="fadeOut" value="${val(mm?.fadeOut)}" ${mm ? "" : "disabled"}><span class="small">${esc(t("s"))}</span></label>
      </div>
      <div class="small">${esc(t("Fades from and to black, with the sound. 0 is off."))}</div>`;
    if (html === st.lastFade || fadeSec.contains(document.activeElement)) return;
    st.lastFade = html;
    fadeSec.innerHTML = html;
  }

  function setStyle(key, value, live) {
    const T = targets(), o = T[0];
    if (!o) {
      st.style[key] = value;
      ovStyleSave(st.style);
      if (!live) renderPanel();
      return;
    }
    const apply = (x) => {
      if (key === "color" && x.kind !== "blur") x.color = value;
      else if (key === "width" && x.width !== undefined) x.width = value * OV_WIDTH_UNIT;
      else if (key === "size" && ovHasWords(x)) x.size = value / 100;
      else if (key === "strength" && x.kind === "blur") x.strength = ovStrength(value);
      else if (key === "fill" && x.fill !== undefined) x.fill = value;
      else if (key === "outline" && x.kind === "text") x.outline = !!value;
      else if (key === "align" && ovHasWords(x) && OV_ALIGNS.includes(value) && (x.align || "left") !== value) {
        const b = ovTextBox(x, st.W, st.H, ovMeasure);
        x.x = (b.x + b.w * (value === "center" ? 0.5 : value === "right" ? 1 : 0)) / (st.W || 1);
        if (value === "left") delete x.align; else x.align = value;
      }
      else if (key === "font" && ovHasWords(x)) { const f = ovFontId(value); if (f) x.font = f; else delete x.font; }
      else if ((key === "round" || key === "soft") && x.kind === "blur") { if (value > 0) x[key] = value / 100; else delete x[key]; }
      else if (key === "opacity" && (isMedia(x) || x.kind === "color" || ovIsMask(x))) x.opacity = ovClamp(value / 100, isMedia(x) ? 0 : 0.05, 1);
      else if (key === "spacing" && ovIsMask(x)) { const sp = ovClamp(value / 100, OV_MASK_SPACING[0], OV_MASK_SPACING[1]); if (sp) x.spacing = sp; else delete x.spacing; }
      else if ((key === "italic" || key === "invert") && ovIsMask(x)) { if (value) x[key] = true; else delete x[key]; }
      else if (key === "anim" && ovIsMask(x)) ovMaskSetAnim(x, value);
      else if (key === "loop" && isMedia(x) && x.kind !== "image") x.loop = !!value;
    };
    if (key in OV_DEFAULT_STYLE && !T.every(ovIsMask)) { st.style[key] = value; ovStyleSave(st.style); }
    if (live) {
      if (!st.slide) st.slide = begin();
      T.forEach(apply);
      redraw();
      return;
    }
    if (st.slide) { const tx = st.slide; st.slide = null; T.forEach(apply); finish(tx); }
    else change(() => T.forEach(apply));
    redraw();
    renderPanel();
  }
  function setTimes(from, to, keep) {
    const o = item(st.sel);
    if (!o) return;
    let D = Math.max(dur(), o.to, (+from || 0) + OV_MIN_SPAN, +to || 0);
    if (isMedia(o) && o.kind !== "image" && !o.loop && +o.mlen > 0) D = Math.min(D, Math.max(o.from, +from || 0) + Math.max(OV_MIN_SPAN, o.mlen - (+o.off || 0)));
    const r = ovSpan(from, to, D, keep);
    if (Math.abs(r.from - o.from) < 1e-6 && Math.abs(r.to - o.to) < 1e-6) { renderPanel(); return; }
    change(() => { o.from = r.from; o.to = r.to; });
    redraw();
    renderPanel();
  }

  function keyAction(act, value) {
    const o = item(st.sel), tm = now();
    if (!o) return;
    if (act === "prev" || act === "next") {
      const to = act === "prev" ? kfPrev(o.keys, tm) : kfNext(o.keys, tm);
      if (to !== null) P.seek(to, false, true);
      redraw();
      renderPanel();
      return;
    }
    change(() => {
      if (act === "add") o.keys = kfPut(o.keys, tm, kfOvT(o, tm));
      else if (act === "smooth") o.smooth = !!value;
      else if (act === "remove") {
        const T = kfOvT(o, tm), keys = kfDrop(o.keys || [], tm);
        if (keys.length) o.keys = keys;
        else {
          const flat = kfOvBake(o, T, st.W || 1, st.H || 1, ovMeasure);
          for (const k of Object.keys(o)) if (!(k in flat)) delete o[k];
          Object.assign(o, flat);
        }
      }
    });
    redraw();
    renderPanel();
  }
  const keySig = (tm) => { const o = item(st.sel); return o ? `${kfIndexAt(o.keys, tm)}|${kfPrev(o.keys, tm)}|${kfNext(o.keys, tm)}` : ""; };

  panel.addEventListener("mousedown", (e) => { if (e.target.closest("button")) e.preventDefault(); });
  panel.addEventListener("click", (e) => {
    const nb = e.target.closest("[data-ov-new]");
    if (nb) { addNew(nb.dataset.ovNew); return; }
    const kb = e.target.closest("button[data-kf]");
    if (kb) { keyAction(kb.dataset.kf); return; }
    const b = e.target.closest("[data-ov-color], [data-ov-align], [data-ov-act], [data-ov-pick]");
    if (!b) return;
    const d = b.dataset, o = item(st.sel);
    if (d.ovColor) setStyle("color", d.ovColor);
    else if (d.ovAlign) { setStyle("align", d.ovAlign); if (st.typing) styleEditor(); }
    else if (d.ovPick) {
      const x = item(d.ovPick);
      if (!x) return;
      if (!ovVisibleAt(x, now())) P.seek(x.from, false, true);
      select(x.id);
      if (st.tool !== "select") setTool("select");
      redraw();
    } else if (d.ovAct === "delete") removeSel();
    else if (d.ovAct === "dup") duplicateSel();
    else if (d.ovAct === "deselect") { select(null); redraw(); }
    else if (d.ovAct === "toolDone") setTool("select");
    else if (d.ovAct === "more" && typeof medOpenMenu === "function") {
      e.stopPropagation();
      const it = (act, path, label, cls = "") => `<button data-med="${act}" class="${cls}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg><span>${esc(label)}</span></button>`;
      const r = b.getBoundingClientRect();
      medOpenMenu(it("dup", OV_DUP_PATH, t("Duplicate")) + it("del", OV_DEL_PATH, t("Delete"), "danger") + "<hr>" + it("none", OV_X_PATH, t("Deselect")), r.left, r.bottom + 4, (act) => {
        if (act === "dup") duplicateSel();
        else if (act === "del") removeSel();
        else if (act === "none") { select(null); redraw(); }
      });
    }
    else if (o && d.ovAct === "crop") startCrop(o.id);
    else if (d.ovAct === "cropDone") endCrop();
    else if (o && d.ovAct === "cropReset") resetCrop(o.id);
    else if (o && d.ovAct === "fromNow") setTimes(now(), o.to, "from");
    else if (o && d.ovAct === "toNow") setTimes(o.from, now(), "to");
    else if (o && d.ovAct === "whole") setTimes(0, dur(), "from");
  });
  panel.addEventListener("focusin", (e) => { if (e.target.matches?.("[data-ov-text]") && st.typing) commitText(true); });
  function textDone() {
    const p = st.ptx;
    if (!p) return;
    st.ptx = null;
    const mm = m(), o = item(p.id);
    if (mm && o && !String(o.text).trim()) { mm.overlays = mm.overlays.filter((x) => x.id !== o.id); if (st.sel === o.id) select(null); }
    finish(p.tx);
    redraw();
    renderPanel();
  }
  panel.addEventListener("focusout", (e) => { if (e.target.matches?.("[data-ov-text]")) { textDone(); renderPanel(); } });
  panel.addEventListener("input", (e) => {
    if (e.target.matches?.("[data-ov-text]")) {
      const o = item(st.ptx?.id || st.sel);
      if (!ovHasWords(o)) return;
      if (!st.ptx) st.ptx = { id: o.id, tx: begin() };
      o.text = e.target.value;
      nameLive(o);
      st.dirty = true;
      redraw();
      return;
    }
    const k = e.target.dataset?.ovInput;
    if (!k) return;
    if (e.target.type === "range") {
      const x = +e.target.value;
      const out = e.target.parentElement.querySelector("output");
      if (out) out.textContent = outText(k, x);
      if (k === "size") e.target.parentElement.title = sizeTip(x);
      setStyle(k, x, true);
    } else if (k === "color") setStyle("color", e.target.value, true);
  });
  panel.addEventListener("change", (e) => {
    if (e.target.matches?.("[data-ov-text]")) return;
    const k = e.target.dataset?.ovInput, tk = e.target.dataset?.ovTime, fk = e.target.dataset?.ovIfade;
    if (e.target.hasAttribute?.("data-ov-len")) {
      const o = item(st.sel), x = ovNum(String(e.target.value).replace(",", "."), NaN);
      e.target.blur();
      if (!o || !(x > 0)) { if (o) e.target.value = String(Math.round((o.to - o.from) * 100) / 100); return; }
      setTimes(o.from, o.from + x, "from");
      return;
    }
    if (fk) {
      const o = item(st.sel), x = ovClamp(Math.round(ovNum(e.target.value, 0) * 100) / 100, 0, 10);
      e.target.value = String(x);
      e.target.blur();
      if (!o || Math.abs((+o[fk] || 0) - x) < 1e-9) return;
      change(() => { if (x > 0) o[fk] = x; else delete o[fk]; });
      redraw();
      return;
    }
    if (e.target.dataset?.kf === "smooth") { e.target.blur(); keyAction("smooth", e.target.checked); return; }
    if (k) {
      const x = e.target.type === "checkbox" ? e.target.checked : e.target.type === "range" ? +e.target.value : e.target.value;
      if (e.target.type === "range" || e.target.type === "checkbox" || e.target.type === "color") e.target.blur();
      setStyle(k, x, false);
    } else if (tk) {
      const o = item(st.sel), sec = ovParseTime(e.target.value);
      if (!o) return;
      if (sec === null) { flash(t("Type a time like 1:05.5 or 65.5")); e.target.value = ovFmtTime(o[tk]); return; }
      e.target.blur();
      if (tk === "from") setTimes(sec, o.to, "from"); else setTimes(o.from, sec, "to");
    }
  });
  panel.addEventListener("keydown", (e) => { if ((e.target.dataset?.ovTime || e.target.dataset?.ovIfade || e.target.hasAttribute?.("data-ov-len")) && (e.code === "Enter" || e.code === "NumpadEnter")) e.target.blur(); });
  panel.addEventListener("pointerdown", (e) => {
    const dia = e.target.closest?.("[data-kf-t]");
    if (dia && e.button === 0) {
      e.preventDefault();
      P.seek(+dia.dataset.kfT, false, true);
      redraw();
      renderPanel();
      const own = item(st.sel), bar = dia.closest(".ov-rbar"), r = bar?.getBoundingClientRect(), D = dur();
      if (!own || !r) return;
      let at = +dia.dataset.kfT, tx = null;
      const move = ovGate((ev) => {
        if (st.dead || !item(own.id)) return;
        if (!tx) { if (Math.abs(ev.clientX - e.clientX) < 3) return; tx = begin(); }
        const now2 = kfRetime(own.keys, at, ovClamp(((ev.clientX - r.left) / (r.width || 1)) * D, 0, D), D);
        if (now2 === at) return;
        at = now2;
        P.seek(at, false, true);
        st.lastPanel = "";
        redraw();
        renderPanel();
      });
      const up = () => {
        for (const ev of ["pointermove", "pointerup", "pointercancel"]) window.removeEventListener(ev, ev === "pointermove" ? move : up, true);
        move.flush();
        if (tx) finish(tx);
      };
      window.addEventListener("pointermove", move, true);
      window.addEventListener("pointerup", up, true);
      window.addEventListener("pointercancel", up, true);
      return;
    }
    if (e.target.closest?.(".ov-rnow") && e.button === 0) {
      e.preventDefault();
      const r = e.target.closest(".ov-rbar").getBoundingClientRect(), D = dur();
      const move = ovGate((ev) => { if (!st.dead) P.seek(ovClamp(((ev.clientX - r.left) / (r.width || 1)) * D, 0, D), false, false); });
      const up = () => { for (const ev of ["pointermove", "pointerup", "pointercancel"]) window.removeEventListener(ev, ev === "pointermove" ? move : up, true); move.flush(); };
      window.addEventListener("pointermove", move, true);
      window.addEventListener("pointerup", up, true);
      window.addEventListener("pointercancel", up, true);
      return;
    }
    const rb = e.target.closest(".ov-rbar"), o = item(st.sel);
    if (!rb || !o || e.button !== 0) return;
    e.preventDefault();
    const r = rb.getBoundingClientRect(), D = dur(), secAt = (x) => ovClamp(((x - r.left) / r.width) * D, 0, D);
    const end = e.target.dataset?.ovEnd || (e.target.closest(".ov-rsel") ? "move" : Math.abs(secAt(e.clientX) - o.from) < Math.abs(secAt(e.clientX) - o.to) ? "from" : "to");
    st.rdrag = { end, x0: secAt(e.clientX), from: o.from, to: o.to, tx: begin(), id: o.id, rb, secAt };
    rb.setPointerCapture(e.pointerId);
    rangeMove(e);
  });
  function rangeMove(e) {
    const d = st.rdrag, o = d && item(d.id);
    if (!o) return;
    const s = d.secAt(e.clientX), D = dur();
    let r;
    if (d.end === "move") { const len = d.to - d.from, a = ovClamp(d.from + (s - d.x0), 0, D - len); r = { from: a, to: a + len }; }
    else r = ovSpan(d.end === "from" ? s : o.from, d.end === "to" ? s : o.to, D, d.end);
    o.from = r.from;
    o.to = r.to;
    const sel = d.rb.querySelector(".ov-rsel");
    sel.style.left = `${(o.from / D) * 100}%`;
    sel.style.width = `${((o.to - o.from) / D) * 100}%`;
    for (const inp of panel.querySelectorAll("[data-ov-time]")) inp.value = ovFmtTime(o[inp.dataset.ovTime]);
    redraw();
  }
  const rangeG = ovGate(rangeMove);
  panel.addEventListener("pointermove", (e) => { if (st.rdrag) rangeG(e); });
  const rangeEnd = () => { rangeG.flush(); const d = st.rdrag; if (!d) return; st.rdrag = null; finish(d.tx); redraw(); renderPanel(); };
  panel.addEventListener("pointerup", rangeEnd);
  panel.addEventListener("pointercancel", rangeEnd);

  fadeSec.addEventListener("change", (e) => {
    const k = e.target.dataset?.ovFade;
    if (!k || !m()) return;
    const x = ovClamp(Math.round(ovNum(e.target.value, 0) * 10) / 10, 0, 10);
    e.target.value = String(x);
    e.target.blur();
    if (Math.abs((m()[k] || 0) - x) < 1e-9) return;
    change((mm) => { mm[k] = x; });
    paintFade(now());
  });
  fadeSec.addEventListener("keydown", (e) => { if (e.target.dataset?.ovFade && (e.code === "Enter" || e.code === "NumpadEnter")) e.target.blur(); });

  return {
    paint(tm) {
      if (!st.editing || st.dead) return;
      const mm = m();
      const shown = mm ? list().filter((o) => ovVisibleAt(o, tm)).map((o) => o.id).join(",") : "";
      if (shown !== st.shown || st.dirty || (st.moving && tm !== st.lastT)) redraw();
      else paintFade(tm);
      const nowEl = panel.querySelector(".ov-rnow");
      if (nowEl) nowEl.style.left = `${ovClamp((tm / dur()) * 100, 0, 100)}%`;
      const sig = keySig(tm);
      if (sig !== st.keySig) { st.keySig = sig; renderPanel(); }
    },
    sync(what) {
      if (st.dead) return;
      const mm = m();
      if (mm && what === "load") mm.overlays = (mm.overlays || []).map(ovNorm).filter(Boolean);
      if (st.sel && !item(st.sel)) select(null);
      if (st.crop && !item(st.crop)) endCrop();
      if (st.typing && !item(st.typing.id)) { st.typing = null; closeEditor(); }
      videos?.prune(new Set(list().map((o) => o.id)));
      st.dirty = true;
      redraw();
      renderPanel();
    },
    setEdit(on) {
      st.editing = !!on;
      layer.hidden = bar.hidden = !on;
      if (!on) glowCv.hidden = true;
      if (!on) { commitText(); endCrop(); select(null); setTool("select"); videos?.sync([], 0, false); offer.hidden = true; }
      else { place(); redraw(); renderPanel(); }
      quiet();
    },
    command(cmd) {
      if (cmd === "remove" && st.sel) return removeSel();
      if (cmd === "duplicate") return st.sel && !st.typing ? duplicateSel() : false;
      if (cmd === "escape") {
        if (st.typing) { cancelText(); return true; }
        if (st.crop) { endCrop(); return true; }
        if (st.tool !== "select") { setTool("select"); return true; }
        if (st.sel) { select(null); return true; }
      }
      return false;
    },
    tlSelected() { if (st.sel) select(null); },
    selsChanged() { if (st.dead) return; drawUi(); renderPanel(); },
    fadeGain(tm) { const mm = m(); return mm && st.editing ? 1 - ovFadeAlpha(mm, tm) : 1; },
    async exportPngs() {
      commitText();
      const mm = m();
      if (!mm) return [];
      if (typeof fontsReadyFor === "function") await fontsReadyFor(mm.overlays);
      const cs = P.cv?.size?.();
      const W = cs ? cs.width : (c.virtual ? c.width : v.videoWidth) || c.width || 1920, H = cs ? cs.height : (c.virtual ? c.height : v.videoHeight) || c.height || 1080;
      const out = [];
      for (const g of ovGroups(mm)) {
        if (g.media) {
          const o = g.items[0];
          out.push(...medExportEntries(mm, o, kfHas(o) ? kfOvTrack(mm, o) : null, lookOf(o)));
          continue;
        }
        if (g.maskZoom) {
          const z = ovMaskZoomExport(g.items[0], W, H, g.from, g.to);
          const data = z.cv.toDataURL("image/png");
          z.cv.width = z.cv.height = 0;
          out.push({ png: await invoke("editor_overlay_png", { data }), from: g.from, to: g.to, mask: z.mask });
          continue;
        }
        if (g.moving) {
          const o = g.items[0], f = kfOvFrame(o, W, H, ovMeasure);
          const cv = document.createElement("canvas");
          cv.width = f.w;
          cv.height = f.h;
          const ctx = cv.getContext("2d");
          ctx.translate(-f.x, -f.y);
          ovDraw(ctx, [o], W, H);
          const data = cv.toDataURL("image/png");
          cv.width = cv.height = 0; // its pixels go back now, not when the browser collects the canvas
          const png = await invoke("editor_overlay_png", { data });
          const r6 = (x) => Math.round(x * 1e6) / 1e6;
          out.push({ png, from: g.from, to: g.to, x: r6(f.x / W), y: r6(f.y / H), w: r6(f.w / W), h: r6(f.h / H), track: kfOvTrack(mm, o), ...(g.fade || {}) });
          continue;
        }
        const cv = document.createElement("canvas");
        cv.width = W;
        cv.height = H;
        if (g.light) { const gx = cv.getContext("2d"); gx.fillStyle = "#000"; gx.fillRect(0, 0, W, H); }
        ovDraw(cv.getContext("2d"), g.items, W, H);
        const data = cv.toDataURL("image/png");
        cv.width = cv.height = 0;
        const png = await invoke("editor_overlay_png", { data });
        out.push({ png, from: g.from, to: g.to, ...(g.fade || {}), ...(g.light ? { light: true } : {}) });
      }
      return out;
    },
    select(id) { if (id === null || item(id)) { if (id && st.tool !== "select") setTool("select"); select(id); redraw(); } },
    remove,
    duplicate,
    crop: startCrop,
    addMedia,
    destroy() {
      st.dead = true;
      OV_MASK_PICS.clear();
      OV_GLOW_CACHE.clear();
      box.classList.remove("ov-quiet", "ov-dragging");
      fontOff?.();
      ro?.disconnect();
      videos?.destroy();
      clearTimeout(st.offerTimer);
      offer.remove();
      layer.remove();
      glowCv.remove();
      bar.remove();
      panel.remove();
      fadeSec.remove();
    },
    _st: st, setTool,
  };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { ovItemLabel, ovKindPath, OV_KINDS, OV_GLOW_LIM, ovIsGlow, ovGlowAlpha, ovGlowPx, OV_WIDTH_UNIT, OV_MIN_SPAN, ovMake, ovNorm, ovVisibleAt, ovBBox, ovHit, ovHitTop, ovHandles, ovMoved, ovResized, ovGroups, ovFadeAlpha, ovFmtTime, ovParseTime, ovSpan, ovStrength, ovLevel, ovSegDist, ovTextBox, OV_ALIGNS, ovSnapLines, ovSnap1, ovSnapBox, ovSnapPt, OV_SAFE, ovCaps };
}
