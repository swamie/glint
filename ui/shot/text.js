const LINE = 1.2;
let measure = null;
const ruler = () => (measure ||= document.createElement("canvas").getContext("2d"));

export const fontOf = (l, px = l.px) => `700 ${px}px ${fontCss(l.font)}`;
export const padOf = (l) => (l.box ? l.px * 0.35 : l.outline ? l.px / 14 : 0);

/** Sets the size of a text layer from its words. */
export function sizeText(l) {
  const c = ruler();
  c.font = fontOf(l);
  const lines = String(l.text).split("\n"), pad = padOf(l);
  const w = Math.max(l.px * 0.4, ...lines.map((s) => c.measureText(s).width)) + pad * 2, h = lines.length * l.px * LINE + pad * 2;
  return { ...l, w, h };
}

export const darkColor = (hex, under = 90) => {
  const n = parseInt(String(hex).slice(1), 16);
  return ((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000 < under;
};

/** The corner of a speech bubble, from the side that is nearest to where it points. */
function drawTail(ctx, l) {
  const a = (-(l.rot || 0) * Math.PI) / 180, dx = l.tail[0] - l.x - l.w / 2, dy = l.tail[1] - l.y - l.h / 2;
  const x = dx * Math.cos(a) - dy * Math.sin(a), y = dx * Math.sin(a) + dy * Math.cos(a), w = l.w / 2, h = l.h / 2;
  if (Math.abs(x) < w && Math.abs(y) < h) return;
  const side = Math.abs(x) / w > Math.abs(y) / h, foot = Math.min(l.px * 0.55, (side ? h : w) * 0.7), room = (side ? h : w) - foot - l.px * 0.12;
  const at = Math.max(-room, Math.min(room, side ? (y * w) / Math.abs(x) : (x * h) / Math.abs(y)));
  const from = side ? [Math.sign(x) * (w - 1), at - foot, Math.sign(x) * (w - 1), at + foot] : [at - foot, Math.sign(y) * (h - 1), at + foot, Math.sign(y) * (h - 1)];
  ctx.beginPath();
  ctx.moveTo(w + from[0], h + from[1]);
  ctx.lineTo(w + x, h + y);
  ctx.lineTo(w + from[2], h + from[3]);
  ctx.closePath();
  ctx.fill();
}

export function drawText(ctx, l) {
  const pad = padOf(l), lines = String(l.text).split("\n");
  if (l.box) {
    ctx.beginPath();
    ctx.roundRect(0, 0, l.w, l.h, l.px * 0.25);
    ctx.fillStyle = l.box;
    ctx.fill();
    if (l.tail) drawTail(ctx, l);
  }
  ctx.font = fontOf(l);
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = l.align || "left";
  ctx.lineJoin = "round";
  const x = l.align === "center" ? l.w / 2 : l.align === "right" ? l.w - pad : pad;
  const at = (i) => pad + (i + 0.5) * l.px * LINE + l.px * 0.35;
  if (l.outline) {
    ctx.strokeStyle = l.outline;
    ctx.lineWidth = Math.max(2, l.px / 7);
    lines.forEach((s, i) => ctx.strokeText(s, x, at(i)));
  }
  ctx.fillStyle = l.color;
  lines.forEach((s, i) => ctx.fillText(s, x, at(i)));
}
