"use strict";

const BD_KEY = "glint.backdrop";
const BD_MAX_W = 1920, BD_MAX_H = 1080;
const BD_IDLE_MS = 3 * 60 * 1000;

function bdRand(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}
const bdLerp = (a, b, k) => a + (b - a) * k;
const bdMod = (v, m) => ((v % m) + m) % m;
const BD_TAU = Math.PI * 2;

function bdPalette(ctx) {
  const cs = getComputedStyle(document.documentElement);
  const hex = (v, fallback) => {
    const raw = cs.getPropertyValue("--" + v).trim();
    const n = typeof glintNormHex === "function" ? glintNormHex(raw) : "";
    if (n) return n;
    if (raw && ctx) {
      ctx.fillStyle = "#000000";
      ctx.fillStyle = raw;
      const f = String(ctx.fillStyle);
      if (/^#[0-9a-f]{6}$/i.test(f)) return f.toLowerCase();
      const m = f.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/);
      if (m) return glintRgbToHex({ r: +m[1], g: +m[2], b: +m[3] });
    }
    return fallback;
  };
  const bg = hex("bg", "#070a10"), text = hex("text", "#e8edf6"), accent = hex("accent", "#62b6f7"), accent2 = hex("accent-2", "#8ccbff");
  const dark = glintLuminance(bg) < 0.18;
  const hsv = glintRgbToHsv(glintHexToRgb(accent));
  const hue2 = hsv.s < 0.12 ? glintMix(accent, bg, 0.3) : glintRgbToHex(glintHsvToRgb({ h: hsv.h + 42, s: Math.min(1, hsv.s * 0.9), v: Math.max(0.55, hsv.v) }));
  const light = dark ? glintMix(text, "#ffffff", 0.35) : glintMix(text, accent, 0.35);
  return { bg, text, accent, accent2, hue2, dark, light, snow: glintMix(light, accent, dark ? 0.12 : 0.25) };
}

function bdCap(pal, color, want, under = pal.bg) {
  const ok = (a) => glintContrast(pal.text, glintMix(under, color, a)) >= 4.8;
  if (ok(want)) return want;
  let lo = 0, hi = want;
  for (let i = 0; i < 14; i++) { const mid = (lo + hi) / 2; if (ok(mid)) lo = mid; else hi = mid; }
  return lo;
}

function bdDot(color, size = 64) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d");
  const r = size / 2;
  const grad = g.createRadialGradient(r, r, 0, r, r, r);
  const { r: R, g: G, b: B } = glintHexToRgb(color);
  grad.addColorStop(0, `rgba(${R},${G},${B},1)`);
  grad.addColorStop(0.35, `rgba(${R},${G},${B},0.8)`);
  grad.addColorStop(0.7, `rgba(${R},${G},${B},0.25)`);
  grad.addColorStop(1, `rgba(${R},${G},${B},0)`);
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  return c;
}
let bdScratchCtx = null;
function bdScratch() {
  if (!bdScratchCtx) { const c = document.createElement("canvas"); c.width = c.height = 1; bdScratchCtx = c.getContext("2d"); }
  return bdScratchCtx;
}
const bdRgba = (hex, a) => { const { r, g, b } = glintHexToRgb(hex); return `rgba(${r},${g},${b},${a})`; };

class BdSprites {
  constructor(host, k) {
    this.host = host;
    this.k = k;
    this.pools = new Map();
    this.used = new Map();
    this.globalAlpha = 1;
    this.fillStyle = "#000";
    this.bdSprites = true;
  }
  begin() { this.used.clear(); this.globalAlpha = 1; }
  end() {
    for (const [key, pool] of this.pools) for (let i = this.used.get(key) || 0; i < pool.length; i++) this.op(pool[i], 0);
  }
  clearRect() {}
  el(key, make) {
    let pool = this.pools.get(key);
    if (!pool) this.pools.set(key, (pool = []));
    const i = this.used.get(key) || 0;
    this.used.set(key, i + 1);
    if (!pool[i]) {
      const e = make();
      e.className = "bd-sp";
      e.bdT = e.bdO = "";
      this.host.appendChild(e);
      pool[i] = e;
    }
    return pool[i];
  }
  op(e, a) {
    const o = String(Math.round(a * 1000) / 1000);
    if (e.bdO !== o) { e.bdO = o; e.style.opacity = o; }
  }
  place(e, x, y, sx, sy, rot = 0) {
    const k = 1 / this.k;
    const t = `translate(${(x * k).toFixed(2)}px,${(y * k).toFixed(2)}px)` + (rot ? ` rotate(${rot.toFixed(4)}rad)` : "") + ` scale(${(sx * k).toFixed(4)},${(sy * k).toFixed(4)})`;
    if (e.bdT !== t) { e.bdT = t; e.style.transform = t; }
    this.op(e, this.globalAlpha);
  }
  drawImage(img, x, y, w, h) {
    const e = this.el(img, () => {
      const c = document.createElement("canvas");
      c.width = img.width; c.height = img.height;
      c.getContext("2d").drawImage(img, 0, 0);
      return c;
    });
    this.place(e, x, y, w / img.width, h / img.height);
  }
  fillRect(x, y, w, h) {
    const color = String(this.fillStyle);
    const e = this.el(`r|${color}|${w}|${h}`, () => {
      const d = document.createElement("div");
      d.style.width = w + "px"; d.style.height = h + "px"; d.style.background = color;
      return d;
    });
    this.place(e, x, y, 1, 1);
  }
  bdLine(x0, y0, x1, y1, width, color) {
    const len = Math.hypot(x1 - x0, y1 - y0);
    const L = Math.max(2, Math.round(len)), W = Math.max(2, Math.ceil(width) + 2);
    const e = this.el(`l|${color}|${L}|${W}`, () => {
      const c = document.createElement("canvas");
      c.width = L + W; c.height = W;
      const g = c.getContext("2d");
      const grad = g.createLinearGradient(W / 2, 0, W / 2 + L, 0);
      grad.addColorStop(0, bdRgba(color, 0));
      grad.addColorStop(1, bdRgba(color, 1));
      g.strokeStyle = grad; g.lineWidth = width; g.lineCap = "round";
      g.beginPath(); g.moveTo(W / 2, W / 2); g.lineTo(W / 2 + L, W / 2); g.stroke();
      return c;
    });
    const ang = Math.atan2(y1 - y0, x1 - x0), cos = Math.cos(ang), sin = Math.sin(ang);
    const ox = x0 - (cos * W) / 2 + (sin * W) / 2, oy = y0 - (sin * W) / 2 - (cos * W) / 2;
    this.place(e, ox, oy, len / L, 1, ang);
  }
}

function bdMakeSnow({ w, h, u, pal, preview }) {
  const rnd = bdRand(7);
  const area = (w / u) * (h / u);
  const n = preview ? 26 : Math.round(Math.min(90, Math.max(24, area / 34000)));
  const dot = bdDot(pal.snow);
  const layers = [
    { r: [0.9, 1.5], v: [9, 14], a: 0.16, wind: 1.5, sway: [4, 9] },
    { r: [1.6, 2.4], v: [15, 22], a: 0.24, wind: 3, sway: [7, 14] },
    { r: [2.6, 3.8], v: [24, 33], a: 0.32, wind: 5, sway: [10, 20] },
  ].map((l) => ({ ...l, a: bdCap(pal, pal.snow, l.a) }));
  const flakes = [];
  for (let i = 0; i < n; i++) {
    const l = layers[i % 7 < 3 ? 0 : i % 7 < 6 ? 1 : 2];
    const k = preview ? 0.8 : 1;
    flakes.push({
      x0: rnd() * w, y0: rnd() * h,
      r: bdLerp(l.r[0], l.r[1], rnd()) * u * 2.2 * k,
      v: bdLerp(l.v[0], l.v[1], rnd()) * u * k,
      wind: l.wind * u * k * (0.6 + rnd() * 0.8),
      sway: bdLerp(l.sway[0], l.sway[1], rnd()) * u * k,
      om: BD_TAU / bdLerp(6, 13, rnd()), ph: rnd() * BD_TAU,
      a: l.a * (0.75 + rnd() * 0.25),
    });
  }
  return {
    draw(ctx, sec) {
      ctx.clearRect(0, 0, w, h);
      for (const f of flakes) {
        const span = h + 2 * f.r;
        const y = bdMod(f.y0 + f.v * sec, span) - f.r;
        const x = bdMod(f.x0 + f.wind * sec + Math.sin(sec * f.om + f.ph) * f.sway, w + 2 * f.r) - f.r;
        ctx.globalAlpha = f.a;
        ctx.drawImage(dot, x - f.r, y - f.r, 2 * f.r, 2 * f.r);
      }
      ctx.globalAlpha = 1;
    },
  };
}

function bdMakeAurora({ w, h, pal }) {
  const colors = [pal.accent, pal.hue2, pal.accent2];
  const cap = Math.min(...colors.map((c) => bdCap(pal, c, 0.3)));
  const mk = (c) => {
    const { r, g, b } = glintHexToRgb(c);
    const grad = bdScratch().createRadialGradient(0, 0, 0, 0, 0, 1);
    grad.addColorStop(0, `rgba(${r},${g},${b},1)`);
    grad.addColorStop(0.45, `rgba(${r},${g},${b},0.5)`);
    grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
    return grad;
  };
  const bands = [
    { c: mk(colors[0]), x: 0.25, y: 0.18, rx: 0.62, ry: 0.2, rot: -0.16, a: 0.9, p: [70, 95, 41], ph: 0.0 },
    { c: mk(colors[1]), x: 0.72, y: 0.3, rx: 0.55, ry: 0.17, rot: -0.1, a: 0.75, p: [83, 110, 53], ph: 2.1 },
    { c: mk(colors[2]), x: 0.5, y: 0.08, rx: 0.48, ry: 0.13, rot: -0.2, a: 0.55, p: [97, 77, 47], ph: 4.2 },
  ];
  return {
    draw(ctx, sec) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, w, h);
      for (const b of bands) {
        const cx = (b.x + 0.09 * Math.sin((sec * BD_TAU) / b.p[0] + b.ph)) * w;
        const cy = (b.y + 0.05 * Math.sin((sec * BD_TAU) / b.p[1] + b.ph * 1.7)) * h;
        const rot = b.rot + 0.05 * Math.sin((sec * BD_TAU) / b.p[2] + b.ph);
        const breathe = 0.62 + 0.38 * Math.sin((sec * BD_TAU) / b.p[2] + b.ph * 0.7);
        const cos = Math.cos(rot), sin = Math.sin(rot), rx = b.rx * w, ry = b.ry * h * (0.9 + 0.1 * breathe);
        ctx.setTransform(cos * rx, sin * rx, -sin * ry, cos * ry, cx, cy);
        ctx.globalAlpha = cap * b.a * breathe;
        ctx.fillStyle = b.c;
        ctx.fillRect(-1, -1, 2, 2);
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
    },
  };
}

function bdMakeStars({ w, h, u, pal, preview }) {
  const rnd = bdRand(11);
  const area = (w / u) * (h / u);
  const n = preview ? 80 : Math.round(Math.min(320, Math.max(80, area / 9000)));
  const top = bdCap(pal, pal.light, 0.42);
  const stars = [];
  for (let i = 0; i < n; i++) {
    const tw = rnd() < 0.12;
    stars.push({ x: Math.round(rnd() * w), y: Math.round(rnd() * h), s: Math.max(1, Math.round((rnd() < 0.7 ? 1 : 2) * u * (preview ? 1.4 : 1))), a: top * bdLerp(0.4, 0.92, rnd() ** 1.3) * (tw ? 0.78 : 1) , tw, om: BD_TAU / bdLerp(5, 11, rnd()), ph: rnd() * BD_TAU });
  }
  const glow = bdDot(pal.light, 32);
  const WIN = 45, LIFE = 1.3;
  const plans = new Map();
  const plan = (k) => {
    if (plans.has(k)) return plans.get(k);
    const r = bdRand(1000 + k);
    let m = null;
    if (r() <= 0.75) {
      const at = k * WIN + 6 + r() * (WIN - 6 - LIFE);
      const dir = r() < 0.5 ? -1 : 1;
      const ang = 0.5 + r() * 0.25;
      m = { at, x0: (0.15 + r() * 0.7) * w, y0: (0.05 + r() * 0.35) * h, dx: Math.cos(ang) * dir, dy: Math.sin(ang), dist: 420 * u, len: 150 * u, p: 0 };
    }
    plans.set(k, m);
    if (plans.size > 2) plans.delete(plans.keys().next().value);
    return m;
  };
  const meteor = (sec) => {
    const m = plan(Math.floor(sec / WIN));
    if (!m) return null;
    const p = (sec - m.at) / LIFE;
    if (p < 0 || p > 1) return null;
    m.p = p;
    return m;
  };
  return {
    fast: (sec) => !!meteor(sec) || !!meteor(sec + 0.2),
    still(ctx) {
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = pal.light;
      for (const st of stars) if (!st.tw) { ctx.globalAlpha = st.a; ctx.fillRect(st.x, st.y, st.s, st.s); }
      ctx.globalAlpha = 1;
    },
    draw(ctx, sec) {
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = pal.light;
      for (const st of stars) {
        if (ctx.bdSprites && !st.tw) continue;
        let a = st.a;
        if (st.tw) a *= 0.55 + 0.45 * Math.sin(sec * st.om + st.ph);
        ctx.globalAlpha = a;
        ctx.fillRect(st.x, st.y, st.s, st.s);
        if (st.tw && a > top * 0.45) { ctx.globalAlpha = a * 0.35; ctx.drawImage(glow, st.x - 4 * u, st.y - 4 * u, 8 * u + st.s, 8 * u + st.s); }
      }
      const m = preview ? null : meteor(sec);
      if (m) {
        const hx = m.x0 + m.dx * m.dist * m.p, hy = m.y0 + m.dy * m.dist * m.p;
        const tx = hx - m.dx * m.len, ty = hy - m.dy * m.len;
        ctx.globalAlpha = top * 0.8 * Math.sin(Math.PI * m.p);
        if (ctx.bdSprites) { ctx.bdLine(tx, ty, hx, hy, 1.2 * u, pal.light); ctx.globalAlpha = 1; return; }
        const g = ctx.createLinearGradient(tx, ty, hx, hy);
        g.addColorStop(0, bdRgba(pal.light, 0));
        g.addColorStop(1, bdRgba(pal.light, 1));
        ctx.strokeStyle = g;
        ctx.lineWidth = 1.2 * u;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(hx, hy);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    },
  };
}

function bdMakeFireflies({ w, h, u, pal, preview }) {
  const rnd = bdRand(23);
  const area = (w / u) * (h / u);
  const n = preview ? 7 : Math.round(Math.min(13, Math.max(6, area / 180000)));
  const core = glintMix(pal.accent, pal.dark ? "#ffffff" : pal.accent, 0.45);
  const glow = bdDot(pal.accent), dot = bdDot(core, 16);
  const aGlow = bdCap(pal, pal.accent, 0.4) / 2;
  const aCore = bdCap(pal, core, 0.6,glintMix(pal.bg, pal.accent, Math.min(1, aGlow * 2.2)));
  const flies = [];
  for (let i = 0; i < n; i++) {
    flies.push({
      fx: 0.06 + rnd() * 0.88, fy: 0.08 + rnd() * 0.84,
      ax: 0.05 + rnd() * 0.08, ay: 0.04 + rnd() * 0.07, bx: 0.02 + rnd() * 0.03, by: 0.02 + rnd() * 0.03,
      w1: BD_TAU / bdLerp(45, 80, rnd()), w2: BD_TAU / bdLerp(23, 37, rnd()), w3: BD_TAU / bdLerp(36, 62, rnd()), w4: BD_TAU / bdLerp(19, 31, rnd()),
      p: [rnd() * BD_TAU, rnd() * BD_TAU, rnd() * BD_TAU, rnd() * BD_TAU],
      lw: BD_TAU / bdLerp(7, 13, rnd()), lp: rnd() * BD_TAU,
      r: bdLerp(16, 24, rnd()) * u * (preview ? 0.7 : 1),
    });
  }
  return {
    draw(ctx, sec) {
      ctx.clearRect(0, 0, w, h);
      for (const f of flies) {
        const x = (f.fx + f.ax * Math.sin(sec * f.w1 + f.p[0]) + f.bx * Math.sin(sec * f.w2 + f.p[1])) * w;
        const y = (f.fy + f.ay * Math.sin(sec * f.w3 + f.p[2]) + f.by * Math.sin(sec * f.w4 + f.p[3])) * h;
        const s = 0.5 - 0.5 * Math.cos(sec * f.lw + f.lp);
        const lit = s * s * (3 - 2 * s);
        if (lit < 0.02) continue;
        ctx.globalAlpha = aGlow * lit;
        ctx.drawImage(glow, x - f.r, y - f.r, 2 * f.r, 2 * f.r);
        const cr = 3.6 * u * (preview ? 0.8 : 1);
        ctx.globalAlpha = aCore * lit;
        ctx.drawImage(dot, x - cr, y - cr, 2 * cr, 2 * cr);
      }
      ctx.globalAlpha = 1;
    },
  };
}

function bdMakeDrift({ w, h, pal }) {
  const rnd = bdRand(31);
  const color = glintMix(pal.light, pal.accent, 0.3);
  const top = bdCap(pal, color, 0.11);
  const { r, g, b } = glintHexToRgb(color);
  const grad = bdScratch().createLinearGradient(0, 0, 1, 0);
  grad.addColorStop(0, `rgba(${r},${g},${b},0)`);
  grad.addColorStop(0.5, `rgba(${r},${g},${b},1)`);
  grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
  const diag = Math.hypot(w, h);
  const ang = -0.52;
  const bands = [];
  for (let i = 0; i < 6; i++) bands.push({ o: i / 6 + rnd() * 0.06, bw: bdLerp(0.05, 0.12, rnd()), a: bdLerp(0.5, 1, rnd()), om: BD_TAU / bdLerp(40, 70, rnd()), ph: rnd() * BD_TAU });
  const SPEED = 1 / 300;
  return {
    draw(ctx, sec) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = grad;
      const cos = Math.cos(ang), sin = Math.sin(ang);
      for (const bd of bands) {
        const off = (bdMod(bd.o + sec * SPEED, 1) - 0.5) * diag * 1.6;
        const bw = bd.bw * diag;
        const ox = w / 2 + cos * (off - bw / 2) + sin * diag, oy = h / 2 + sin * (off - bw / 2) - cos * diag;
        ctx.setTransform(cos * bw, sin * bw, -sin * 2 * diag, cos * 2 * diag, ox, oy);
        ctx.globalAlpha = top * bd.a * (0.7 + 0.3 * Math.sin(sec * bd.om + bd.ph));
        ctx.fillRect(0, 0, 1, 1);
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
    },
  };
}

window.GLINT_BACKDROPS = [
  { id: "snowfall", get name() { return t("Snowfall"); }, fps: 10, scale: 1, sprites: true, make: bdMakeSnow },
  { id: "aurora", get name() { return t("Aurora"); }, fps: 8, scale: 0.125, make: bdMakeAurora },
  { id: "stars", get name() { return t("Starfield"); }, fps: 6, scale: 1, sprites: true, make: bdMakeStars },
  { id: "fireflies", get name() { return t("Fireflies"); }, fps: 10, scale: 1, sprites: true, make: bdMakeFireflies },
  { id: "drift", get name() { return t("Drift"); }, fps: 8, scale: 0.125, make: bdMakeDrift },
];

const bdFind = (id) => window.GLINT_BACKDROPS.find((x) => x.id === id) || null;

const BD = {
  id: "",
  canvas: null, ctx: null, inst: null, entry: null,
  w: 0, h: 0, pal: null,
  raf: 0, last: 0, clock: 12,
  focused: true, mq: null, mo: null,
  input: 0, idle: false,
};

function bdWanted() {
  try { if (typeof S !== "undefined" && S && S.settings) return String(S.settings.backdrop || ""); } catch {}
  try { return localStorage.getItem(BD_KEY) || ""; } catch { return ""; }
}

function bdCovered() {
  if (document.fullscreenElement) return true;
  const m = document.getElementById("modal");
  return !!(m && !m.hidden && m.querySelector(":scope > .viewer"));
}
function bdDimmed() {
  const m = document.getElementById("modal"), c = document.getElementById("confirm");
  return !!((m && !m.hidden) || (c && !c.hidden) || document.querySelector("body > .imp-back"));
}
const bdReduced = () => !!(BD.mq && BD.mq.matches);
const bdShouldRun = () => !!BD.inst && !document.hidden && BD.focused && !BD.idle && !bdCovered() && !bdDimmed() && !bdReduced();

function bdBuild() {
  if (!BD.entry || !BD.canvas) return;
  const cw = Math.max(1, window.innerWidth), ch = Math.max(1, window.innerHeight);
  const k = Math.min(1, BD_MAX_W / cw, BD_MAX_H / ch) * BD.entry.scale;
  const w = Math.max(1, Math.round(cw * k)), h = Math.max(1, Math.round(ch * k));
  BD.w = w; BD.h = h;
  BD.pal = bdPalette(bdScratch());
  BD.inst = BD.entry.make({ w, h, u: k, pal: BD.pal, preview: false });
  if (BD.entry.sprites) {
    BD.canvas.replaceChildren();
    if (BD.inst.still) {
      const c = document.createElement("canvas");
      c.className = "bd-still";
      c.width = w; c.height = h;
      BD.canvas.appendChild(c);
      BD.inst.still(c.getContext("2d"));
    }
    BD.ctx = new BdSprites(BD.canvas, k);
  } else if (BD.canvas.width !== w || BD.canvas.height !== h) { BD.canvas.width = w; BD.canvas.height = h; }
  bdPaint();
}

function bdPaint() {
  if (BD.ctx.begin) BD.ctx.begin();
  BD.inst.draw(BD.ctx, BD.clock);
  if (BD.ctx.end) BD.ctx.end();
}

// A timer, not requestAnimationFrame: rAF wakes the page at every vsync (280/s on a fast monitor)
// to draw 6 to 10 frames. A 2D canvas needs no rAF, the browser shows the new pixels on the next vsync.
const bdDelay = () => 1000 / (BD.inst.fast && BD.inst.fast(BD.clock) ? 30 : BD.entry.fps);

function bdTick() {
  BD.raf = 0;
  if (!bdShouldRun()) return;
  const now = performance.now();
  if (now - BD.input > BD_IDLE_MS) { BD.idle = true; return; }
  const gap = now - BD.last;
  BD.clock += Math.min(gap, 400) / 1000;
  BD.last = now;
  bdPaint();
  BD.raf = setTimeout(bdTick, Math.max(0, bdDelay() - (performance.now() - now)));
}

function bdUpdate() {
  if (!BD.canvas) return;
  const covered = bdCovered();
  BD.canvas.hidden = covered;
  if (bdShouldRun()) {
    if (!BD.raf) { BD.last = performance.now(); BD.raf = setTimeout(bdTick, bdDelay()); }
  } else if (BD.raf) {
    clearTimeout(BD.raf);
    BD.raf = 0;
  }
}

const bdOnFocus = () => { BD.focused = true; BD.input = performance.now(); BD.idle = false; bdUpdate(); };
const bdOnInput = () => { BD.input = performance.now(); if (BD.idle) { BD.idle = false; bdUpdate(); } };
const bdOnBlur = () => { BD.focused = false; bdUpdate(); };
const bdOnResize = () => { bdBuild(); bdUpdate(); };
const bdOnMotion = () => { if (BD.inst) bdPaint(); bdUpdate(); };
const BD_EVENTS = [[document, "visibilitychange", bdUpdate], [document, "fullscreenchange", bdUpdate], [window, "focus", bdOnFocus], [window, "blur", bdOnBlur], [window, "resize", bdOnResize],
  [window, "pointermove", bdOnInput, { passive: true }], [window, "pointerdown", bdOnInput, { passive: true }], [window, "keydown", bdOnInput, { passive: true }], [window, "wheel", bdOnInput, { passive: true }]];

function bdStart(entry) {
  BD.entry = entry;
  BD.id = entry.id;
  const fresh = !BD.canvas;
  const tag = entry.sprites ? "DIV" : "CANVAS";
  if (BD.canvas && BD.canvas.tagName !== tag) { bdDropLayer(); }
  if (!BD.canvas) {
    const c = document.createElement(tag);
    c.id = "bd-layer";
    c.setAttribute("aria-hidden", "true");
    document.body.insertBefore(c, document.body.firstChild);
    BD.canvas = c;
    BD.ctx = entry.sprites ? null : c.getContext("2d");
  }
  if (fresh) {
    BD.focused = document.hasFocus();
    for (const [el, ev, fn, opt] of BD_EVENTS) el.addEventListener(ev, fn, opt);
    BD.input = performance.now();
    BD.idle = false;
    BD.mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    BD.mq.addEventListener("change", bdOnMotion);
    const m = document.getElementById("modal");
    BD.mo = new MutationObserver(bdUpdate);
    if (m) BD.mo.observe(m, { attributes: true, attributeFilter: ["hidden"], childList: true });
    const cf = document.getElementById("confirm");
    if (cf) BD.mo.observe(cf, { attributes: true, attributeFilter: ["hidden"] });
    BD.mo.observe(document.body, { childList: true });
  }
  document.documentElement.classList.add("bd-on");
  document.documentElement.dataset.backdrop = entry.id;
  bdBuild();
  bdUpdate();
}

function bdDropLayer() {
  if (!BD.canvas) return;
  if (BD.canvas.tagName === "CANVAS") BD.canvas.width = BD.canvas.height = 0;
  BD.canvas.remove();
  BD.canvas = null;
  BD.ctx = null;
}

function bdStop() {
  if (BD.raf) clearTimeout(BD.raf);
  BD.raf = 0;
  for (const [el, ev, fn, opt] of BD_EVENTS) el.removeEventListener(ev, fn, opt);
  if (BD.mq) BD.mq.removeEventListener("change", bdOnMotion);
  if (BD.mo) BD.mo.disconnect();
  bdDropLayer();
  Object.assign(BD, { id: "", canvas: null, ctx: null, inst: null, entry: null, pal: null, mq: null, mo: null });
  document.documentElement.classList.remove("bd-on");
  delete document.documentElement.dataset.backdrop;
}

function bdSync() {
  if (!document.body) return;
  const entry = bdFind(bdWanted());
  try { if (typeof S !== "undefined" && S && S.settings) localStorage.setItem(BD_KEY, entry ? entry.id : ""); } catch {}
  if (!entry) { if (BD.id || BD.canvas) bdStop(); return; }
  if (entry.id !== BD.id || !BD.canvas) bdStart(entry);
}

function bdRepalette() {
  if (BD.inst) { bdBuild(); bdUpdate(); }
  bdPaintTiles();
}

const BD_TILE_W = 128, BD_TILE_H = 72;
let bdTileRun = null;
let bdPickerOn = false;

function bdPickerHtml() {
  bdPickerInit();
  const cur = bdFind(bdWanted());
  const tile = (id, name, inner) => `<button type="button" class="bd-tile${(cur ? cur.id : "") === id ? " active" : ""}" data-bd="${id}" aria-pressed="${(cur ? cur.id : "") === id}">${inner}<span>${esc(name)}</span></button>`;
  const tiles = [tile("", t("None"), `<i class="bd-none"></i>`)]
    .concat(window.GLINT_BACKDROPS.map((b) => tile(b.id, b.name, `<canvas width="${BD_TILE_W}" height="${BD_TILE_H}"></canvas>`)));
  queueMicrotask(bdPaintTiles);
  return `<div class="bd-pick"><div class="txt"><div class="name">${t("Backdrop")}</div></div><div class="bd-tiles">${tiles.join("")}</div></div>`;
}

function bdTileInst(btn) {
  const entry = bdFind(btn.dataset.bd);
  const c = btn.querySelector("canvas");
  if (!entry || !c) return null;
  const ctx = c.getContext("2d");
  return { entry, ctx, inst: entry.make({ w: c.width, h: c.height, u: c.width / 360, pal: bdPalette(ctx), preview: true }) };
}

function bdPaintTiles() {
  for (const btn of document.querySelectorAll("#view .bd-tile[data-bd]")) {
    if (!btn.dataset.bd) continue;
    const ti = bdTileInst(btn);
    if (ti) ti.inst.draw(ti.ctx, 24);
  }
}

function bdTileStop() {
  if (!bdTileRun) return;
  cancelAnimationFrame(bdTileRun.raf);
  bdTileRun = null;
}
function bdTileStart(btn) {
  if (bdTileRun && bdTileRun.el === btn) return;
  bdTileStop();
  const ti = bdTileInst(btn);
  if (!ti) return;
  const run = (bdTileRun = { el: btn, ...ti, raf: 0, last: performance.now(), clock: 24 });
  const step = (now) => {
    if (bdTileRun !== run) return;
    if (!btn.isConnected) return bdTileStop();
    if (now - run.last >= 1000 / 30 - 2) {
      run.clock += (Math.min(now - run.last, 100) / 1000) * (run.entry.scale < 1 ? 6 : 2);
      run.last = now;
      run.inst.draw(run.ctx, run.clock);
    }
    run.raf = requestAnimationFrame(step);
  };
  if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) run.raf = requestAnimationFrame(step);
}

function bdPickerInit() {
  if (bdPickerOn) return;
  bdPickerOn = true;
  const tileOf = (e) => e.target.closest?.("#view .bd-tile[data-bd]");
  document.addEventListener("click", (e) => {
    const btn = tileOf(e);
    if (!btn || typeof S === "undefined" || !S.settings) return;
    const id = btn.dataset.bd;
    if ((S.settings.backdrop || "") === id) return;
    S.settings.backdrop = id;
    bdSync();
    if (typeof saveSettings === "function") saveSettings(true);
  });
  document.addEventListener("pointerover", (e) => { const btn = tileOf(e); if (btn && btn.dataset.bd) bdTileStart(btn); });
  document.addEventListener("pointerout", (e) => { const btn = tileOf(e); if (btn && bdTileRun && bdTileRun.el === btn && !btn.contains(e.relatedTarget) && document.activeElement !== btn) { bdTileStop(); bdPaintTiles(); } });
  document.addEventListener("focusin", (e) => { const btn = tileOf(e); if (btn && btn.dataset.bd) bdTileStart(btn); });
  document.addEventListener("focusout", (e) => { const btn = tileOf(e); if (btn && bdTileRun && bdTileRun.el === btn && !btn.matches(":hover")) { bdTileStop(); bdPaintTiles(); } });
}

(function bdHook() {
  const apply = window.applyGlintTheme;
  if (typeof apply === "function" && !apply.bdWrapped) {
    const wrapped = function (...args) { const r = apply.apply(this, args); try { bdSync(); bdRepalette(); } catch {} return r; };
    wrapped.bdWrapped = true;
    window.applyGlintTheme = wrapped;
  }
  const preview = window.glintPreviewColors;
  if (typeof preview === "function" && !preview.bdWrapped) {
    const wrapped = function (...args) { const r = preview.apply(this, args); try { bdRepalette(); } catch {} return r; };
    wrapped.bdWrapped = true;
    window.glintPreviewColors = wrapped;
  }
  if (document.body) bdSync();
  else document.addEventListener("DOMContentLoaded", bdSync, { once: true });
})();
