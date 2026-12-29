import { visibleRect } from "./doc.js";

/** Pixel sizes from the help pages of YouTube and Discord. X names none, 1600 x 900 is what its guides agree on. */
export const SIZES = [
  { id: "original", name: () => t("Original") },
  { id: "16:9", ratio: 16 / 9 }, { id: "1:1", ratio: 1 }, { id: "4:5", ratio: 4 / 5 }, { id: "9:16", ratio: 9 / 16 },
  { id: "youtube", name: () => t("YouTube thumbnail"), w: 1280, h: 720 },
  { id: "discord", name: () => t("Discord banner"), w: 960, h: 540 },
  { id: "x", name: () => t("X post"), w: 1600, h: 900 },
];
export const sizeOf = (doc) => SIZES.find((s) => s.id === doc.size) || SIZES[0];
const shapeOf = (s) => s.ratio || (s.w ? s.w / s.h : 0);

const MOST_PIXELS = 50e6, MOST_SIDE = 16000;
export const FRAME = { kind: "none", pad: 6, radius: 20, shadow: true, color: "#7a4fd0", color2: "#1b2233", angle: 135, asset: null };
export const frameOf = (doc) => ({ ...FRAME, ...doc.frame });
export const hasBackground = (doc) => frameOf(doc).kind !== "none";

/** What is saved, in the canvas: the picture, the space around it and the chosen shape. Without a background the shape cuts. */
export function pageRect(doc) {
  const r = visibleRect(doc), f = frameOf(doc), shape = shapeOf(sizeOf(doc));
  if (f.kind === "none") return shape ? cut(r, shape) : r;
  const pad = Math.round((Math.max(r.w, r.h) * f.pad) / 100);
  let w = r.w + pad * 2, h = r.h + pad * 2;
  if (shape) { if (w / h < shape) w = Math.round(h * shape); else h = Math.round(w / shape); }
  return { x: r.x - Math.floor((w - r.w) / 2), y: r.y - Math.floor((h - r.h) / 2), w, h };
}
function cut(r, shape) {
  const w = Math.max(1, Math.round(Math.min(r.w, r.h * shape))), h = Math.max(1, Math.round(Math.min(r.h, r.w / shape)));
  return { x: r.x + Math.floor((r.w - w) / 2), y: r.y + Math.floor((r.h - h) / 2), w, h };
}
/** The part of the page that shows the screenshot. */
export const cardRect = (doc) => (hasBackground(doc) ? visibleRect(doc) : pageRect(doc));

/** The size of the file in pixels, and how much of it one canvas pixel gets. */
export function outSize(doc) {
  const s = sizeOf(doc), p = pageRect(doc);
  if (s.w) return { w: s.w, h: s.h, scale: Math.max(s.w / p.w, s.h / p.h) };
  // A tall background around a picture of several monitors would be larger than a canvas can be.
  const by = hasBackground(doc) ? Math.min(1, Math.sqrt(MOST_PIXELS / (p.w * p.h)), MOST_SIDE / Math.max(p.w, p.h)) : 1;
  if (by === 1) return { w: p.w, h: p.h, scale: 1 };
  const w = Math.round(p.w * by), h = Math.round(p.h * by);
  return { w, h, scale: Math.max(w / p.w, h / p.h) };
}
