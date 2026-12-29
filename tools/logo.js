"use strict";
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const root = path.join(__dirname, "..");
const svgFile = path.join(root, "src-tauri", "icons", "logo.svg");
const svg = fs.readFileSync(svgFile, "utf8");
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

function points(d) {
  const out = [];
  let at = [0, 0];
  for (const [, op, args] of d.matchAll(/([MLlz])([^MLlz]*)/g)) {
    const n = (args.match(/-?(?:\d+\.?\d*|\.\d+)/g) || []).map(Number);
    if (op === "z") continue;
    if (n.length % 2) throw new Error(`logo.svg: only M, L, l and z are read, not "${op}${args}"`);
    for (let i = 0; i < n.length; i += 2) { at = op === "l" ? [at[0] + n[i], at[1] + n[i + 1]] : [n[i], n[i + 1]]; out.push(at); }
  }
  return out;
}
const view = /viewBox="([^"]+)"/.exec(svg)[1].split(/\s+/).map(Number);
const drawn = [...svg.matchAll(/<path fill="(#[0-9a-f]{6})" d="([^"]+)"/g)].map(([, fill, d]) => ({ color: rgb(fill), pts: points(d) }));

const DRAWN_ON_THE_PIXEL_GRID = {
  16: { big: { x: 6.5, y: 9.5, reach: 6.5, body: 1.65 }, small: { x: 12.5, y: 3.5, reach: 3.5, body: 0.9 } },
  20: { big: { x: 8.5, y: 11.5, reach: 8.5, body: 2.05 }, small: { x: 16.5, y: 3.5, reach: 3.5, body: 0.9 } },
  24: { big: { x: 10.5, y: 13.5, reach: 10.5, body: 2.5 }, small: { x: 19.5, y: 4.5, reach: 4.5, body: 1.1 } },
  32: { big: { x: 13.5, y: 18.5, reach: 13.5, body: 3.15 }, small: { x: 26.5, y: 5.5, reach: 5.5, body: 1.35 } },
};
const star = ({ x, y, reach: r, body: w }) => [[x, y - r], [x + w, y - w], [x + r, y], [x + w, y + w], [x, y + r], [x - w, y + w], [x - r, y], [x - w, y - w]];

function shapes(n, part = 1) {
  const fitted = part === 1 && DRAWN_ON_THE_PIXEL_GRID[n];
  if (fitted) return [fitted.big, fitted.small].map((s) => ({ color: drawn[0].color, pts: star(s) }));
  const k = (n * part) / view[2], off = (n * (1 - part)) / 2;
  return drawn.map((s) => ({ color: s.color, pts: s.pts.map(([x, y]) => [(x - view[0]) * k + off, (y - view[1]) * k + off]) }));
}

const SUB = 16;
function paintOnTransparent(w, h, list) {
  const out = Buffer.alloc(w * h * 4);
  for (const { color, pts } of list) {
    const cover = new Float64Array(w * h);
    for (let row = 0; row < h * SUB; row++) {
      const y = (row + 0.5) / SUB, xs = [];
      pts.forEach(([x1, y1], i) => {
        const [x2, y2] = pts[(i + 1) % pts.length];
        if ((y1 <= y) !== (y2 <= y)) xs.push(x1 + ((y - y1) * (x2 - x1)) / (y2 - y1));
      });
      xs.sort((a, b) => a - b);
      for (let i = 0; i + 1 < xs.length; i += 2) {
        for (let x = Math.max(0, Math.floor(xs[i])); x < Math.min(w, Math.ceil(xs[i + 1])); x++) {
          cover[Math.floor(row / SUB) * w + x] += Math.max(0, Math.min(x + 1, xs[i + 1]) - Math.max(x, xs[i])) / SUB;
        }
      }
    }
    cover.forEach((a, i) => {
      a = Math.min(1, a);
      const under = out[i * 4 + 3] / 255, all = a + under * (1 - a);
      if (a < 0.002) return;
      for (let c = 0; c < 3; c++) out[i * 4 + c] = Math.round((color[c] * a + out[i * 4 + c] * under * (1 - a)) / all);
      out[i * 4 + 3] = Math.round(all * 255);
    });
  }
  return out;
}
const logo = (n) => paintOnTransparent(n, n, shapes(n));

function png(px, w, h) {
  const part = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]), len = Buffer.alloc(4), crc = Buffer.alloc(4);
    len.writeUInt32BE(data.length); crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head.set([8, 6, 0, 0, 0], 8);
  const rows = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) px.copy(rows, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), part("IHDR", head), part("IDAT", zlib.deflateSync(rows, { level: 9 })), part("IEND", Buffer.alloc(0))]);
}

function ico(sizes) {
  const images = sizes.map((n) => {
    const px = logo(n);
    if (n >= 256) return png(px, n, n);
    const mask = Math.ceil(n / 32) * 4 * n, out = Buffer.alloc(40 + n * n * 4 + mask);
    out.writeUInt32LE(40, 0); out.writeInt32LE(n, 4); out.writeInt32LE(n * 2, 8); out.writeUInt16LE(1, 12); out.writeUInt16LE(32, 14);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const from = (y * n + x) * 4, to = 40 + ((n - 1 - y) * n + x) * 4;
      out.set([px[from + 2], px[from + 1], px[from], px[from + 3]], to);
      if (px[from + 3] < 128) out[40 + n * n * 4 + (n - 1 - y) * Math.ceil(n / 32) * 4 + (x >> 3)] |= 0x80 >> (x & 7);
    }
    return out;
  });
  const head = Buffer.alloc(6 + 16 * sizes.length);
  head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
  let at = head.length;
  images.forEach((img, i) => {
    const e = 6 + 16 * i, side = sizes[i] % 256;
    head.set([side, side, 0, 0, 1, 0, 32, 0], e);
    head.writeUInt32LE(img.length, e + 8); head.writeUInt32LE(at, e + 12);
    at += img.length;
  });
  return Buffer.concat([head, ...images]);
}

function centeredOnTile(w, h, part) {
  const n = Math.min(w, h), dx = (w - n) / 2, dy = (h - n) / 2;
  if (w === h && part === 1) return png(logo(n), n, n);
  return png(paintOnTransparent(w, h, shapes(n, part).map((s) => ({ ...s, pts: s.pts.map(([x, y]) => [x + dx, y + dy]) }))), w, h);
}

function files() {
  const out = { "src-tauri/icons/icon.ico": ico([16, 20, 24, 32, 40, 48, 64, 256]), "src-tauri/icons/icon.png": png(logo(256), 256, 256), "docs/images/icon.png": png(logo(256), 256, 256), "website/favicon.svg": Buffer.from(svg) };
  for (const n of [32, 128, 256]) out[`src-tauri/icons/${n}x${n}.png`] = png(logo(n), n, n);
  for (const scale of [1, 2]) {
    for (const [name, w, h, part] of [["StoreLogo", 50, 50, 1], ["Square44x44Logo", 44, 44, 1], ["Square150x150Logo", 150, 150, 0.6], ["Wide310x150Logo", 310, 150, 0.6]]) out[`store/assets/${name}.scale-${scale}00.png`] = centeredOnTile(w * scale, h * scale, part);
  }
  for (const n of [16, 24, 32, 48, 256]) for (const form of ["", "_altform-unplated", "_altform-lightunplated"]) out[`store/assets/Square44x44Logo.targetsize-${n}${form}.png`] = png(logo(n), n, n);
  for (const [name, n] of [["3-tile-300x300", 300], ["4-tile-150x150", 150], ["5-tile-71x71", 71]]) out[`store/art/${name}.png`] = png(logo(n), n, n);
  return out;
}

function showOnDarkAndLight(to, draw = logo) {
  const sizes = [16, 20, 24, 32, 48], big = 8, pad = 16;
  const width = sizes.reduce((s, n) => s + n * big + n + pad * 3, 0), rowH = 48 * big + pad * 2;
  const px = Buffer.alloc(width * rowH * 2 * 4);
  [[28, 28, 30], [238, 242, 248]].forEach((bg, row) => {
    for (let y = row * rowH; y < (row + 1) * rowH; y++) for (let x = 0; x < width; x++) px.set([...bg, 255], (y * width + x) * 4);
    let left = pad;
    for (const n of sizes) {
      const img = draw(n);
      for (const [k, x0] of [[1, left], [big, left + n + pad]]) {
        for (let y = 0; y < n * k; y++) for (let x = 0; x < n * k; x++) {
          const s = (Math.floor(y / k) * n + Math.floor(x / k)) * 4, t = ((row * rowH + pad + y) * width + x0 + x) * 4, a = img[s + 3] / 255;
          for (let c = 0; c < 3; c++) px[t + c] = Math.round(img[s + c] * a + bg[c] * (1 - a));
        }
      }
      left += n + n * big + pad * 3;
    }
  });
  fs.writeFileSync(to, png(px, width, rowH * 2));
}

module.exports = { show: showOnDarkAndLight, png };
if (require.main === module) {
  const at = process.argv.indexOf("--show");
  if (at > 0) showOnDarkAndLight(process.argv[at + 1]);
  else {
    const old = Object.entries(files()).filter(([name, data]) => !fs.existsSync(path.join(root, name)) || !fs.readFileSync(path.join(root, name)).equals(data));
    if (process.argv.includes("--check")) {
      console.log(old.length ? `Out of date, run node tools/logo.js:\n${old.map(([n]) => `  ${n}`).join("\n")}` : "The logo files are up to date.");
      process.exit(old.length ? 1 : 0);
    }
    for (const [name, data] of old) fs.writeFileSync(path.join(root, name), data);
    console.log(`${old.length} files written`);
  }
}
