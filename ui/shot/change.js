import { boxOf, turnPoint, tidyAngle } from "./doc.js";
import { sizeText } from "./text.js";

const EDGE = { n: [0, -1], s: [0, 1], e: [1, 0], w: [-1, 0], nw: [-1, -1], ne: [1, -1], se: [1, 1], sw: [-1, 1] };

/** A layer whose handle `name` is dragged to (x, y). */
export function pulled(l, name, x, y, { keep = false, snap = false } = {}) {
  if (l.type === "arrow") {
    if (name === "bend") {
      const dx = l.x2 - l.x1, dy = l.y2 - l.y1, len = dx * dx + dy * dy || 1;
      const off = ((x - (l.x1 + l.x2) / 2) * -dy + (y - (l.y1 + l.y2) / 2) * dx) / len;
      return { ...l, bend: Math.abs(off) < 0.03 ? 0 : Math.max(-1.5, Math.min(1.5, off)) };
    }
    const [ax, ay] = name === "a" ? [l.x2, l.y2] : [l.x1, l.y1];
    if (snap) [x, y] = straight(ax, ay, x, y);
    return name === "a" ? { ...l, x1: x, y1: y } : { ...l, x2: x, y2: y };
  }
  if (name === "tail" || name === "from") return { ...l, [name]: [x, y] };
  const b = boxOf(l), cx = b.x + b.w / 2, cy = b.y + b.h / 2;
  if (name === "turn") {
    const a = (Math.atan2(y - cy, x - cx) * 180) / Math.PI + 90, near = Math.round(a / 45) * 45;
    return { ...l, rot: tidyAngle(snap ? Math.round(a / 15) * 15 : Math.abs(a - near) < 3 ? near : a) };
  }
  const [ex, ey] = EDGE[name], [px, py] = turnPoint(x, y, cx, cy, -b.rot);
  const fx = ex > 0 ? b.x : ex < 0 ? b.x + b.w : cx, fy = ey > 0 ? b.y : ey < 0 ? b.y + b.h : cy;
  let w = ex ? Math.max(1, (px - fx) * ex) : b.w, h = ey ? Math.max(1, (py - fy) * ey) : b.h;
  if (((l.type === "image" ? !keep : keep) || l.type === "text" || l.type === "step" || l.type === "mag") && ex && ey) {
    const grow = Math.max(w / b.w, h / b.h);
    w = b.w * grow;
    h = b.h * grow;
  }
  let out = { ...l, w, h };
  if (l.type === "text") out = sizeText({ ...l, px: Math.max(6, (l.px * w) / b.w) });
  if (l.type === "step") out.w = out.h = Math.max(w, h);
  // The side across stays where it is, also in a layer that is turned.
  const [ox, oy] = turnPoint(fx, fy, cx, cy, b.rot);
  const nx = ex ? fx + (ex * out.w) / 2 : cx, ny = ey ? fy + (ey * out.h) / 2 : cy;
  const [mx, my] = turnPoint(nx, ny, fx, fy, b.rot);
  return { ...out, x: ox + (mx - fx) - out.w / 2, y: oy + (my - fy) - out.h / 2 };
}

export function straight(ax, ay, x, y) {
  const a = Math.round(Math.atan2(y - ay, x - ax) / (Math.PI / 4)) * (Math.PI / 4), d = Math.hypot(x - ax, y - ay);
  return [ax + Math.cos(a) * d, ay + Math.sin(a) * d];
}

export const boxFrom = (ax, ay, x, y, square) => {
  let w = Math.abs(x - ax), h = Math.abs(y - ay);
  if (square) w = h = Math.max(w, h);
  return { x: x < ax ? ax - w : ax, y: y < ay ? ay - h : ay, w, h };
};
