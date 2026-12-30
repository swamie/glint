import { canvasSize, coverScale, curvePoints, bendPoint, boundsOf, reach, stepNumbers, HIDES } from "./doc.js";
import { darkColor, drawText } from "./text.js";
import { averaged, hiddenPicture, opaque, shareable } from "./hide.js";
import { cardRect, frameOf, hasBackground, outSize, pageRect } from "./frame.js";
import { hasLook, total } from "./look.js";

const RAD = Math.PI / 180;
const WHOLE = 24e6;
export const newCanvas = (w, h) => Object.assign(document.createElement("canvas"), { width: Math.max(1, Math.ceil(w)), height: Math.max(1, Math.ceil(h)) });

/**
 * The one way a document becomes a picture. `view` is the part of the canvas to draw ({ x, y, w, h }) and `scale` the
 * pixels per canvas pixel: the screen and the saved file differ in nothing else. With `env.bare` there is no background,
 * for the crop tool and for what is shown a second time.
 */
export function paint(ctx, doc, env, view, scale = 1) {
  ctx.save();
  ctx.setTransform(scale, 0, 0, scale, -view.x * scale, -view.y * scale);
  composite(ctx, doc, env, scale);
  ctx.restore();
}

export function composite(ctx, doc, env, k, layers = doc.layers) {
  if (env.ready?.for === ctx) {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(env.ready.canvas, 0, 0);
    ctx.restore();
  } else drawPicture(ctx, doc, env, k);
  const numbers = stepNumbers(doc);
  for (const l of layers) {
    if (l.hidden || l.id === env.skip) continue;
    drawLayer(ctx, l, { doc, env, k, numbers, below: layers });
  }
}

const framed = (doc, env) => !env.bare && hasBackground(doc);
const isPlain = (doc) => !doc.view.turn && !doc.view.angle && !doc.view.flipX && !doc.view.flipY;

/** The picture alone, as `paint` would draw it. While only layers change, the screen keeps it and hands it over as `env.ready`. */
export function paintPicture(ctx, doc, env, view, scale) {
  ctx.save();
  ctx.setTransform(scale, 0, 0, scale, -view.x * scale, -view.y * scale);
  drawPicture(ctx, doc, env, scale);
  ctx.restore();
}

function drawPicture(ctx, doc, env, k) {
  if (!framed(doc, env)) return drawCard(ctx, doc, env, k);
  drawBackground(ctx, doc, env, k);
  ctx.save();
  cardPath(ctx, doc);
  ctx.clip();
  drawCard(ctx, doc, env, k);
  ctx.restore();
}

const radiusOf = (doc, r) => Math.min((frameOf(doc).radius / 100) * Math.max(r.w, r.h) * 0.2, r.w / 2, r.h / 2);
function cardPath(ctx, doc) {
  const r = cardRect(doc);
  ctx.beginPath();
  ctx.roundRect(r.x, r.y, r.w, r.h, radiusOf(doc, r));
}

function drawBackground(ctx, doc, env, k) {
  const f = frameOf(doc), p = pageRect(doc), cover = (c, w, h) => { const g = Math.max(p.w / w, p.h / h); ctx.drawImage(c, p.x + (p.w - w * g) / 2, p.y + (p.h - h * g) / 2, w * g, h * g); };
  ctx.save();
  ctx.beginPath();
  ctx.rect(p.x, p.y, p.w, p.h);
  ctx.clip();
  ctx.imageSmoothingQuality = "high";
  const own = f.kind === "picture" && env.assets?.get(f.asset)?.src;
  if (own) cover(own, own.width, own.height);
  else if (f.kind === "blur") { const c = blurredCard(doc, env); cover(c, c.width, c.height); } else {
    ctx.fillStyle = f.color;
    if (f.kind === "gradient") {
      const a = (f.angle - 90) * RAD, cx = p.x + p.w / 2, cy = p.y + p.h / 2, half = (Math.abs(p.w * Math.cos(a)) + Math.abs(p.h * Math.sin(a))) / 2;
      ctx.fillStyle = ctx.createLinearGradient(cx - Math.cos(a) * half, cy - Math.sin(a) * half, cx + Math.cos(a) * half, cy + Math.sin(a) * half);
      ctx.fillStyle.addColorStop(0, f.color);
      ctx.fillStyle.addColorStop(1, f.color2);
    }
    ctx.fillRect(p.x, p.y, p.w, p.h);
  }
  if (f.shadow) ctx.drawImage(cardShadow(doc, p), p.x, p.y, p.w, p.h);
  ctx.restore();
}

/** So soft that a small one does for every size, and the same one for the screen and the file. */
function cardShadow(doc, p) {
  const k = 480 / Math.max(p.w, p.h), c = newCanvas(Math.round(p.w * k), Math.round(p.h * k)), x = c.getContext("2d");
  x.filter = "blur(6px)";
  x.setTransform(c.width / p.w, 0, 0, c.height / p.h, (-p.x * c.width) / p.w, 4 - (p.y * c.height) / p.h);
  x.fillStyle = "rgba(0,0,0,.55)";
  cardPath(x, doc);
  x.fill();
  return c;
}

const backs = new WeakMap();
/** A small, very soft copy for behind the picture. It holds nothing of what is hidden. */
function blurredCard(doc, env) {
  const hides = shareable(doc.layers).filter((l) => !l.hidden && l.id !== env.skip), need = [doc.view, doc.crop, doc.adjust, doc.filter, ...hides], had = backs.get(env.src);
  if (had && had.need.length === need.length && need.every((x, i) => x === had.need[i])) return had.canvas;
  const r = cardRect(doc), side = 120 / Math.max(r.w, r.h), w = Math.max(1, Math.round(r.w * side)), h = Math.max(1, Math.round(r.h * side));
  const canvas = newCanvas(w, h), ctx = canvas.getContext("2d", { willReadFrequently: true });
  averaged(ctx, w, h, r, r.w / w, (c, k) => composite(c, doc, { ...env, bare: true, sharp: false, ready: null }, k, hides));
  opaque(ctx, w, h, 14);
  backs.set(env.src, { need, canvas });
  return canvas;
}

let noise = null;
/** Around the middle gray, so that it makes nothing lighter or darker as a whole. The same dots every time. */
function grainTile() {
  if (noise) return noise;
  noise = newCanvas(256, 256);
  const x = noise.getContext("2d"), img = x.createImageData(256, 256);
  let seed = 11;
  const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < img.data.length; i += 4) { img.data[i] = img.data[i + 1] = img.data[i + 2] = 128 + (next() + next() - 1) * 110; img.data[i + 3] = 255; }
  x.putImageData(img, 0, 0);
  return noise;
}

function drawCard(ctx, doc, env, k) {
  drawSource(ctx, doc, env, k);
  const part = (name) => Math.min(100, Math.max(0, total(doc, name))) / 100, vignette = part("vignette"), grain = part("grain"), [w, h] = canvasSize(doc);
  if (!vignette && !grain) return;
  ctx.save();
  if (vignette) {
    const r = cardRect(doc);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    ctx.clip();
    ctx.translate(r.x + r.w / 2, r.y + r.h / 2);
    ctx.scale(r.w / 2, r.h / 2);
    const g = ctx.createRadialGradient(0, 0, 0.45, 0, 0, Math.SQRT2);
    for (const at of [0, 0.25, 0.5, 0.75, 1]) g.addColorStop(at, `rgba(0,0,0,${(vignette * 0.85 * at * at * (3 - 2 * at)).toFixed(4)})`);
    ctx.fillStyle = g;
    const far = 2 * Math.max(w, h);
    ctx.fillRect(-far, -far, far * 2, far * 2);
    ctx.restore();
  }
  if (grain) {
    const dots = ctx.createPattern(grainTile(), "repeat"), size = Math.max(1, Math.max(w, h) / 1920);
    dots.setTransform(new DOMMatrix([size, 0, 0, size, 0, 0]));
    ctx.globalCompositeOperation = "overlay";
    ctx.globalAlpha = grain * 0.6;
    ctx.fillStyle = dots;
    ctx.fillRect(0, 0, w, h);
  }
  ctx.restore();
}

function drawSource(ctx, doc, env, k) {
  const [w, h] = canvasSize(doc), { turn, angle, flipX, flipY } = doc.view, sw = doc.src.w, sh = doc.src.h;
  ctx.save();
  ctx.imageSmoothingEnabled = env.sharp ? false : k !== 1 || angle !== 0;
  ctx.imageSmoothingQuality = "high";
  if (!isPlain(doc)) {
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    ctx.clip();
    if (angle) {
      const grow = coverScale(w, h, angle);
      ctx.translate(w / 2, h / 2);
      ctx.rotate(angle * RAD);
      ctx.scale(grow, grow);
      ctx.translate(-w / 2, -h / 2);
    }
    if (flipX) ctx.transform(-1, 0, 0, 1, w, 0);
    if (flipY) ctx.transform(1, 0, 0, -1, 0, h);
    // Whole numbers instead of rotate(): a quarter turn then moves every pixel exactly.
    if (turn === 90) ctx.transform(0, 1, -1, 0, sh, 0);
    else if (turn === 180) ctx.transform(-1, 0, 0, -1, sw, sh);
    else if (turn === 270) ctx.transform(0, -1, 1, 0, 0, sw);
  }
  ctx.drawImage(hasLook(doc) ? env.look.of(env.src, doc, k * coverScale(w, h, angle), env.once) : env.src, 0, 0, sw, sh);
  ctx.restore();
}

function drawLayer(ctx, l, how) {
  if (HIDES.has(l.type)) return drawHide(ctx, l, how);
  if (l.type === "spot") return drawSpots(ctx, l, how);
  if (l.type === "mag") return drawMagnifier(ctx, l, how);
  const shadow = l.shadow, opacity = l.opacity ?? 1;
  if (!shadow && opacity === 1) return drawBody(ctx, l, how);
  // Drawn aside first, so that a line over a fill neither shows through nor throws a shadow on it.
  const { k } = how, m = ctx.getTransform(), room = reach(l) * k + 2;
  const b = boundsOf([l]), at = [[b.x, b.y], [b.x + b.w, b.y], [b.x, b.y + b.h], [b.x + b.w, b.y + b.h]].map(([x, y]) => m.transformPoint({ x, y }));
  let x0 = Math.floor(Math.min(...at.map((p) => p.x)) - room), y0 = Math.floor(Math.min(...at.map((p) => p.y)) - room);
  let x1 = Math.ceil(Math.max(...at.map((p) => p.x)) + room), y1 = Math.ceil(Math.max(...at.map((p) => p.y)) + room);
  // A line that is cut at the edge of the screen gets slightly other pixels, so up to full size it is drawn whole.
  // The color picker looks at a single pixel.
  if (k > 1 || (x1 - x0) * (y1 - y0) > WHOLE || (ctx.canvas.width === 1 && ctx.canvas.height === 1)) {
    const out = shadow ? (shadow.blur * 2 + Math.abs(shadow.dy || 0)) * k + 2 : 0;
    [x0, y0, x1, y1] = [Math.floor(Math.max(-out, x0)), Math.floor(Math.max(-out, y0)), Math.ceil(Math.min(ctx.canvas.width + out, x1)), Math.ceil(Math.min(ctx.canvas.height + out, y1))];
  }
  if (x1 <= x0 || y1 <= y0) return;
  const aside = newCanvas(x1 - x0, y1 - y0), a = aside.getContext("2d");
  a.setTransform(m.a, m.b, m.c, m.d, m.e - x0, m.f - y0);
  drawBody(a, l, how);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = opacity;
  if (shadow) {
    // A canvas measures shadows in its own pixels, whatever the transform.
    ctx.shadowColor = shadow.color;
    ctx.shadowBlur = shadow.blur * k;
    ctx.shadowOffsetY = (shadow.dy || 0) * k;
  }
  ctx.drawImage(aside, x0, y0);
  ctx.restore();
  aside.width = 0;
}

function drawBody(ctx, l, how) {
  ctx.save();
  if (l.type === "arrow") drawArrow(ctx, l);
  else if (l.type === "pen") drawPen(ctx, l);
  else {
    inBox(ctx, l);
    if (l.type === "rect" || l.type === "ellipse") drawShape(ctx, l);
    else if (l.type === "text") drawText(ctx, l);
    else if (l.type === "step") drawStep(ctx, l, how.numbers.get(l.id));
    else if (l.type === "image") drawImage(ctx, l, how);
  }
  ctx.restore();
}

/** Moves the origin to the top left corner of a layer that may be turned. */
export function inBox(ctx, l) {
  if (l.rot) {
    ctx.translate(l.x + l.w / 2, l.y + l.h / 2);
    ctx.rotate(l.rot * RAD);
    ctx.translate(-l.w / 2, -l.h / 2);
  } else ctx.translate(l.x, l.y);
}

function drawShape(ctx, l) {
  ctx.beginPath();
  if (l.type === "ellipse") ctx.ellipse(l.w / 2, l.h / 2, l.w / 2, l.h / 2, 0, 0, Math.PI * 2);
  else ctx.roundRect(0, 0, l.w, l.h, Math.min(l.radius || 0, l.w / 2, l.h / 2));
  if (l.fill) { ctx.fillStyle = l.fill; ctx.fill(); }
  if (l.stroke && l.sw) {
    ctx.strokeStyle = l.stroke;
    ctx.lineWidth = l.sw;
    ctx.lineJoin = l.radius ? "miter" : "round";
    ctx.stroke();
  }
}

function drawArrow(ctx, l) {
  const pts = curvePoints(l), length = Math.hypot(l.x2 - l.x1, l.y2 - l.y1);
  const head = Math.min(length * 0.6, Math.max(l.sw * 3.6, 12)), heads = l.heads ?? 1;
  ctx.strokeStyle = ctx.fillStyle = l.stroke;
  ctx.lineWidth = l.sw;
  ctx.lineCap = ctx.lineJoin = "round";
  const [start, end] = [[l.x1, l.y1], [l.x2, l.y2]];
  const control = l.bend ? (() => { const [mx, my] = bendPoint(l); return [2 * mx - (l.x1 + l.x2) / 2, 2 * my - (l.y1 + l.y2) / 2]; })() : null;
  const into = (tip, from) => Math.atan2(tip[1] - from[1], tip[0] - from[0]);
  const endAngle = into(end, control || start), startAngle = into(start, control || end);
  const back = (tip, a) => [tip[0] - Math.cos(a) * head * 0.6, tip[1] - Math.sin(a) * head * 0.6];
  const from = heads === 2 ? back(start, startAngle) : start, to = heads ? back(end, endAngle) : end;
  ctx.beginPath();
  ctx.moveTo(...from);
  if (control) for (const p of pts.slice(1, -1)) {
    if ((heads && Math.hypot(p[0] - end[0], p[1] - end[1]) < head * 0.6) || (heads === 2 && Math.hypot(p[0] - start[0], p[1] - start[1]) < head * 0.6)) continue;
    ctx.lineTo(p[0], p[1]);
  }
  ctx.lineTo(...to);
  ctx.stroke();
  const tip = (at, a) => {
    ctx.beginPath();
    ctx.moveTo(...at);
    ctx.lineTo(at[0] - head * Math.cos(a - 0.45), at[1] - head * Math.sin(a - 0.45));
    ctx.lineTo(at[0] - head * Math.cos(a + 0.45), at[1] - head * Math.sin(a + 0.45));
    ctx.closePath();
    ctx.fill();
  };
  if (heads) tip(end, endAngle);
  if (heads === 2) tip(start, startAngle);
}

function drawPen(ctx, l) {
  ctx.strokeStyle = ctx.fillStyle = l.stroke;
  ctx.lineWidth = l.sw;
  ctx.lineCap = ctx.lineJoin = "round";
  for (const pts of l.lines) {
    ctx.beginPath();
    if (pts.length === 1) { ctx.arc(pts[0][0], pts[0][1], l.sw / 2, 0, Math.PI * 2); ctx.fill(); continue; }
    ctx.moveTo(...pts[0]);
    // Through the middles of the points, with the points as the pull: a smooth line without corners.
    for (let i = 1; i < pts.length - 1; i++) ctx.quadraticCurveTo(...pts[i], (pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2);
    ctx.lineTo(...pts.at(-1));
    ctx.stroke();
  }
}

function drawStep(ctx, l, number) {
  const r = l.w / 2, words = String(number), light = darkColor(l.color, 150);
  ctx.beginPath();
  ctx.arc(r, r, r, 0, Math.PI * 2);
  ctx.fillStyle = l.color;
  ctx.fill();
  ctx.lineWidth = r * 0.14;
  ctx.strokeStyle = light ? "#ffffff" : "#111111";
  ctx.beginPath();
  ctx.arc(r, r, r * 0.93, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = ctx.strokeStyle;
  ctx.font = `700 ${r * (words.length > 2 ? 0.78 : words.length > 1 ? 0.98 : 1.16)}px ${FONT_DEFAULT_CSS}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  const m = ctx.measureText(words);
  ctx.fillText(words, r, r + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2);
}

function drawImage(ctx, l, { env }) {
  const picture = env.assets?.get(l.asset)?.src;
  if (!picture) return;
  if (l.radius) { ctx.beginPath(); ctx.roundRect(0, 0, l.w, l.h, Math.min(l.radius, l.w / 2, l.h / 2)); ctx.clip(); }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(picture, 0, 0, l.w, l.h);
}

const outline = (ctx, l) => {
  ctx.beginPath();
  if (l.shape === "ellipse") ctx.ellipse(l.w / 2, l.h / 2, l.w / 2, l.h / 2, 0, 0, Math.PI * 2);
  else ctx.roundRect(0, 0, l.w, l.h, Math.min(l.radius || 0, l.w / 2, l.h / 2));
};

/** All spotlights are one shade with holes, or each would darken what the others light up. */
function drawSpots(ctx, first, { doc, env, k, below }) {
  const spots = below.filter((l) => l.type === "spot" && !l.hidden && l.id !== env.skip);
  if (spots[0]?.id !== first.id) return;
  const m = ctx.getTransform(), { width, height } = ctx.canvas, [w, h] = canvasSize(doc), shade = newCanvas(width, height), s = shade.getContext("2d");
  s.setTransform(m);
  s.fillStyle = `rgba(0,0,0,${Math.max(...spots.map((l) => l.dim))})`;
  if (framed(doc, env)) { cardPath(s, doc); s.fill(); } else s.fillRect(0, 0, w, h);
  s.globalCompositeOperation = "destination-out";
  s.fillStyle = "#000";
  for (const l of spots) {
    s.save();
    if (l.soft) s.filter = `blur(${l.soft * k}px)`;
    inBox(s, l);
    outline(s, l);
    s.fill();
    s.restore();
  }
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(shade, 0, 0);
  ctx.restore();
}

function drawMagnifier(ctx, l, { doc, env, k, below }) {
  const cx = l.x + l.w / 2, cy = l.y + l.h / 2, [fx, fy] = l.from, small = { ...l, x: fx - l.w / 2 / l.zoom, y: fy - l.h / 2 / l.zoom, w: l.w / l.zoom, h: l.h / l.zoom, radius: (l.radius || 0) / l.zoom };
  const edge = (b) => {
    ctx.save();
    ctx.translate(b.x, b.y);
    outline(ctx, b);
    ctx.restore();
  };
  ctx.save();
  ctx.strokeStyle = l.stroke;
  ctx.lineWidth = l.sw;
  if (l.link) {
    // From edge to edge, along the line between the two middles.
    const dx = cx - fx, dy = cy - fy, far = Math.hypot(dx, dy) || 1, half = (b) => (l.shape === "ellipse" ? b.w / 2 : Math.min(b.w / 2 / Math.abs(dx / far || 1e-9), b.h / 2 / Math.abs(dy / far || 1e-9)));
    const a = half(small), z = far - half(l);
    if (z > a) { ctx.beginPath(); ctx.moveTo(fx + (dx / far) * a, fy + (dy / far) * a); ctx.lineTo(fx + (dx / far) * z, fy + (dy / far) * z); ctx.lineWidth = l.sw * 0.7; ctx.stroke(); }
    ctx.lineWidth = l.sw * 0.7;
    edge(small);
    ctx.stroke();
  }
  ctx.save();
  edge(l);
  ctx.clip();
  ctx.fillStyle = "#000";
  ctx.fillRect(l.x, l.y, l.w, l.h);
  ctx.translate(cx, cy);
  ctx.scale(l.zoom, l.zoom);
  ctx.translate(-fx, -fy);
  composite(ctx, doc, { ...env, bare: true, sharp: false, ready: null }, k * l.zoom, shareable(below));
  ctx.restore();
  ctx.lineWidth = l.sw;
  edge(l);
  ctx.stroke();
  ctx.restore();
}

/** Whole pixels, so that no edge of the box lets the picture through. */
const outward = (l) => {
  if (l.rot) return l;
  const x = Math.floor(l.x), y = Math.floor(l.y);
  return { ...l, x, y, w: Math.ceil(l.x + l.w) - x, h: Math.ceil(l.y + l.h) - y };
};

function drawHide(ctx, l, how) {
  const box = outward(l);
  if (box.w < 1 || box.h < 1) return;
  ctx.save();
  const [w, h] = canvasSize(how.doc), p = framed(how.doc, how.env) ? pageRect(how.doc) : { x: 0, y: 0, w, h };
  ctx.beginPath();
  ctx.rect(p.x, p.y, p.w, p.h);
  ctx.clip();
  const small = l.mode === "solid" ? null : hiddenPicture(l, box, how, composite);
  inBox(ctx, box);
  if (!small) {
    ctx.fillStyle = l.color || "#000000";
    ctx.fillRect(0, 0, box.w, box.h);
  } else {
    ctx.imageSmoothingEnabled = l.mode === "blur";
    ctx.imageSmoothingQuality = "medium";
    ctx.drawImage(small, 0, 0, box.w, box.h);
  }
  ctx.restore();
}

/** The finished picture as it is saved. `by` makes it smaller. */
export function finished(doc, env, by = 1) {
  const p = pageRect(doc), full = outSize(doc), w = Math.max(1, Math.round(full.w * by)), h = Math.max(1, Math.round(full.h * by)), out = newCanvas(w, h);
  const scale = by === 1 ? full.scale : Math.max(w / p.w, h / p.h);
  const view = { x: p.x + (p.w - w / scale) / 2, y: p.y + (p.h - h / scale) / 2 };
  paint(out.getContext("2d", { willReadFrequently: false }), doc, { ...env, skip: null, sharp: false, bare: false, once: {} }, view, scale);
  return out;
}
