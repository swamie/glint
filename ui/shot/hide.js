import { boundsOf, canvasSize, coverScale, HIDES, touches } from "./doc.js";
import { total } from "./look.js";

const RAD = Math.PI / 180;
const kept = new WeakMap();

/** What may be shown somewhere else in the picture: the picture with everything that hides a part of it, however the layers lie. */
export const shareable = (layers) => layers.filter((l) => HIDES.has(l.type));

/** A picture that is straightened is also larger, and what is hidden in it grows with it. */
const part = (doc, of, strength) => Math.max(4, Math.round((Math.max(...canvasSize(doc)) / of) * coverScale(...canvasSize(doc), doc.view.angle) * Math.max(1, strength ?? 1)));
export const pixelSize = (doc, strength) => part(doc, 90, strength);
export const blurSize = (doc, strength) => part(doc, 70, strength);

/**
 * What lies under a Pixelate or Blur box, as a small picture. Its size depends on the document alone, not on the zoom,
 * so the screen and the saved file show the same blocks. The pixels it was made from are not in it.
 */
export function hiddenPicture(l, box, { doc, env, below }, composite) {
  const around = boundsOf([box]), under = below.slice(0, below.findIndex((x) => x.id === l.id)).filter((x) => !x.hidden && x.id !== env.skip && touches(x, around));
  // A magnifier asks for the same box with fewer layers under it, so more than one answer is kept.
  const need = [env.src, doc.view, doc.adjust, doc.filter, doc.frame, doc.size, env.bare, doc.frame || total(doc, "vignette") ? doc.crop : null, ...(!env.bare && doc.frame?.kind === "blur" ? shareable(doc.layers) : []), null, ...under], had = kept.get(l) || [];
  const same = had.find((h) => h.need.length === need.length && h.need.every((x, i) => x === need[i]));
  if (same) return same.small;
  const blur = l.mode === "blur", size = blur ? blurSize(doc, l.strength) : pixelSize(doc, l.strength), cell = blur ? Math.max(1, size / 3) : size;
  const w = Math.max(1, Math.ceil(box.w / cell)), h = Math.max(1, Math.ceil(box.h / cell));
  const small = Object.assign(document.createElement("canvas"), { width: w, height: h });
  const ctx = small.getContext("2d", { willReadFrequently: true });
  averaged(ctx, w, h, box, cell, (c, k) => composite(c, doc, { ...env, sharp: false }, k, under));
  opaque(ctx, w, h, blur ? 3 : 0);
  kept.set(l, [{ need, small }, ...had].slice(0, 3));
  return small;
}

/** Drawn at up to eight pixels for each cell and then halved: one big step down would read only some of them. */
export function averaged(ctx, w, h, box, cell, draw) {
  let halvings = 0;
  while (halvings < 3 && cell / 2 ** halvings > 2) halvings++;
  const MOST = 4096;
  while (halvings > 0 && Math.max(w, h) * 2 ** halvings > MOST) halvings--;
  let cw = w * 2 ** halvings, ch = h * 2 ** halvings;
  let from = Object.assign(document.createElement("canvas"), { width: cw, height: ch });
  const f = from.getContext("2d");
  f.scale(cw / box.w, ch / box.h);
  if (box.rot) { f.translate(box.w / 2, box.h / 2); f.rotate(-box.rot * RAD); f.translate(-box.w / 2, -box.h / 2); }
  f.translate(-box.x, -box.y);
  draw(f, cw / box.w);
  while (cw > w) {
    const to = Object.assign(document.createElement("canvas"), { width: cw / 2, height: ch / 2 }), t = to.getContext("2d");
    t.imageSmoothingQuality = "low";
    t.drawImage(from, 0, 0, cw / 2, ch / 2);
    from.width = 0;
    [from, cw, ch] = [to, cw / 2, ch / 2];
  }
  ctx.drawImage(from, 0, 0);
  from.width = 0;
}

/** Fills what lay outside the picture from its neighbours, and blurs `rounds` times. */
export function opaque(ctx, w, h, rounds) {
  const img = ctx.getImageData(0, 0, w, h), d = img.data;
  let a = new Float32Array(w * h * 4), b = new Float32Array(w * h * 4);
  for (let i = 0; i < d.length; i += 4) {
    const weight = d[i + 3] / 255;
    a[i] = d[i] * weight; a[i + 1] = d[i + 1] * weight; a[i + 2] = d[i + 2] * weight; a[i + 3] = weight;
  }
  const line = (src, dst, count, length, step, next) => {
    for (let n = 0; n < count; n++) for (let c = 0; c < 4; c++) {
      const at = (i) => n * next + Math.min(length - 1, Math.max(0, i)) * step + c;
      let sum = 0;
      for (let i = -1; i <= 1; i++) sum += src[at(i)];
      for (let i = 0; i < length; i++) {
        dst[at(i)] = sum / 3;
        sum += src[at(i + 2)] - src[at(i - 1)];
      }
    }
  };
  for (let r = 0; r < rounds; r++) {
    line(a, b, h, w, 4, w * 4);
    line(b, a, w, h, w * 4, 4);
  }
  for (let i = 0; i < d.length; i += 4) {
    const weight = a[i + 3] || 1;
    d[i] = a[i] / weight; d[i + 1] = a[i + 1] / weight; d[i + 2] = a[i + 2] / weight; d[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}
