import { clampRect } from "./doc.js";

export const RATIOS = [["free", null], ["orig", "orig"], ["16:9", 16 / 9], ["4:3", 4 / 3], ["1:1", 1], ["9:16", 9 / 16]];

export const ratioValue = (key, w, h) => {
  const v = RATIOS.find((r) => r[0] === key)?.[1];
  return v === "orig" ? w / h : v || null;
};

export function fitRatio(r, ratio) {
  if (!ratio) return { ...r };
  let w = r.w, h = w / ratio;
  if (h > r.h) { h = r.h; w = h * ratio; }
  w = Math.max(1, Math.round(w));
  h = Math.max(1, Math.round(h));
  return { x: Math.round(r.x + (r.w - w) / 2), y: Math.round(r.y + (r.h - h) / 2), w, h };
}

export function dragHandle(start, handle, px, py, ratio, w, h) {
  let x0 = start.x, y0 = start.y, x1 = start.x + start.w, y1 = start.y + start.h;
  px = Math.min(Math.max(px, 0), w);
  py = Math.min(Math.max(py, 0), h);
  if (handle.includes("w")) x0 = px;
  if (handle.includes("e")) x1 = px;
  if (handle.includes("n")) y0 = py;
  if (handle.includes("s")) y1 = py;
  let r = { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
  if (ratio && handle.length === 2) {
    const fx = handle.includes("w") ? start.x + start.w : start.x;
    const fy = handle.includes("n") ? start.y + start.h : start.y;
    const left = px < fx, up = py < fy;
    const roomW = left ? fx : w - fx, roomH = up ? fy : h - fy;
    let rw = Math.min(Math.abs(px - fx), roomW), rh = rw / ratio;
    if (Math.abs(py - fy) > rh) { rh = Math.abs(py - fy); rw = rh * ratio; }
    if (rw > roomW) { rw = roomW; rh = rw / ratio; }
    if (rh > roomH) { rh = roomH; rw = rh * ratio; }
    r = { x: left ? fx - rw : fx, y: up ? fy - rh : fy, w: rw, h: rh };
  }
  return clampRect(r, w, h);
}

export const dragNew = (ax, ay, bx, by, ratio, w, h) => dragHandle({ x: ax, y: ay, w: 0, h: 0 }, `${by < ay ? "n" : "s"}${bx < ax ? "w" : "e"}`, bx, by, ratio, w, h);

export function cropHandles(c, ratio) {
  const all = [["nw", c.x, c.y], ["n", c.x + c.w / 2, c.y], ["ne", c.x + c.w, c.y], ["e", c.x + c.w, c.y + c.h / 2], ["se", c.x + c.w, c.y + c.h], ["s", c.x + c.w / 2, c.y + c.h], ["sw", c.x, c.y + c.h], ["w", c.x, c.y + c.h / 2]];
  return ratio ? all.filter(([n]) => n.length === 2) : all;
}
