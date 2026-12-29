"use strict";

const MED_KINDS = ["image", "gif", "video"];
const MED_STILL_EXT = ["png", "jpg", "jpeg", "bmp", "webp", "jfif"];
const MED_VIDEO_EXT = ["mp4", "m4v", "mkv", "mov", "webm", "avi", "flv", "ts", "m2ts", "mts", "wmv", "3gp"];
const MED_STILL_LEN = 5;
const MED_GIF_FRAMES = 600;
const MED_MIN_CROP = 0.02;
const medClamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const medNum = (x, d) => (Number.isFinite(+x) ? +x : d);
const medR = (x) => Math.round(x * 1e6) / 1e6;

function medExtOf(p) {
  let s = String(p || "");
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = s.split(/[?#]/)[0];
  const m = /\.([a-z0-9]+)$/i.exec(s);
  return m ? m[1].toLowerCase() : "";
}
function medKindOfPath(p) {
  const ext = medExtOf(p);
  if (ext === "gif") return "gif";
  if (MED_STILL_EXT.includes(ext)) return "image";
  if (MED_VIDEO_EXT.includes(ext)) return "video";
  return null;
}
const medBaseName = (p) => String(p || "").split(/[\\/]/).pop().replace(/\.[^.]+$/, "");

function medMake(info, at, picW, picH) {
  const kind = MED_KINDS.includes(info?.kind) ? info.kind : "image";
  const mw = Math.max(1, Math.round(+info.width || 16)), mh = Math.max(1, Math.round(+info.height || 9));
  const pw = Math.max(1, +picW || 16), ph = Math.max(1, +picH || 9);
  let w = 0.5, h = (w * pw * mh) / (mw * ph);
  if (h > 0.5) { h = 0.5; w = (h * ph * mw) / (mh * pw); }
  const len = Math.max(0, +info.duration || 0);
  const span = kind === "image" ? MED_STILL_LEN : kind === "gif" ? (len >= 2 ? len : MED_STILL_LEN) : Math.max(0.1, len);
  const from = Math.max(0, +at || 0);
  const o = {
    id: typeof ovNewId === "function" ? ovNewId() : "o" + Math.random().toString(36).slice(2, 9),
    kind, from: medR(from), to: medR(from + span), path: String(info.path || ""), title: String(info.title || medBaseName(info.path)),
    mw, mh, x: medR((1 - w) / 2), y: medR((1 - h) / 2), w: medR(w), h: medR(h), crop: { l: 0, t: 0, r: 0, b: 0 }, opacity: 1,
  };
  if (kind !== "image") Object.assign(o, { off: 0, mlen: medR(len || span), loop: kind === "gif" });
  return o;
}

function medNorm(o, out) {
  const c = o.crop && typeof o.crop === "object" ? o.crop : {};
  let l = medClamp(medNum(c.l, 0), 0, 0.98), r = medClamp(medNum(c.r, 0), 0, 0.98), tp = medClamp(medNum(c.t, 0), 0, 0.98), b = medClamp(medNum(c.b, 0), 0, 0.98);
  if (l + r > 0.98) { const k = 0.98 / (l + r); l *= k; r *= k; }
  if (tp + b > 0.98) { const k = 0.98 / (tp + b); tp *= k; b *= k; }
  Object.assign(out, {
    path: String(o.path || ""), title: String(o.title || medBaseName(o.path)),
    mw: Math.max(1, Math.round(medNum(o.mw, 16))), mh: Math.max(1, Math.round(medNum(o.mh, 9))),
    crop: { l, t: tp, r, b }, opacity: medClamp(medNum(o.opacity, 1), 0, 1),
  });
  if (o.kind !== "image") Object.assign(out, { off: Math.max(0, medNum(o.off, 0)), mlen: Math.max(0, medNum(o.mlen, 0)), loop: o.kind === "gif" ? o.loop !== false : !!o.loop });
  return out;
}

const medRate = (o) => (o.look && o.look.rate) || 1;
function medTimeAt(o, tm) {
  const x = (+o.off || 0) + (tm - o.from) * medRate(o), len = +o.mlen || 0;
  if (!(len > 0)) return Math.max(0, x);
  if (o.loop) return ((x % len) + len) % len;
  return medClamp(x, 0, Math.max(0, len - 0.001));
}

function medFullBox(o) {
  const c = o.crop || { l: 0, t: 0, r: 0, b: 0 };
  const fw = o.w / Math.max(0.02, 1 - c.l - c.r), fh = o.h / Math.max(0.02, 1 - c.t - c.b);
  return { x: o.x - c.l * fw, y: o.y - c.t * fh, w: fw, h: fh };
}

function medCropHandles(o, W, H) {
  const x0 = o.x * W, y0 = o.y * H, x1 = (o.x + o.w) * W, y1 = (o.y + o.h) * H, xm = (x0 + x1) / 2, ym = (y0 + y1) / 2;
  return [{ k: "nw", x: x0, y: y0 }, { k: "n", x: xm, y: y0 }, { k: "ne", x: x1, y: y0 }, { k: "e", x: x1, y: ym },
    { k: "se", x: x1, y: y1 }, { k: "s", x: xm, y: y1 }, { k: "sw", x: x0, y: y1 }, { k: "w", x: x0, y: ym }];
}

function medCropDrag(o0, k, x, y) {
  const o = JSON.parse(JSON.stringify(o0)), F = medFullBox(o0);
  const minW = F.w * MED_MIN_CROP, minH = F.h * MED_MIN_CROP;
  let L = o0.x, T = o0.y, R = o0.x + o0.w, B = o0.y + o0.h;
  if (k.includes("w")) L = medClamp(x, F.x, R - minW);
  if (k.includes("e")) R = medClamp(x, L + minW, F.x + F.w);
  if (k.includes("n")) T = medClamp(y, F.y, B - minH);
  if (k.includes("s")) B = medClamp(y, T + minH, F.y + F.h);
  const z = (v) => (Math.abs(v) < 1e-7 ? 0 : medR(v));
  o.crop = { l: z((L - F.x) / F.w), t: z((T - F.y) / F.h), r: z((F.x + F.w - R) / F.w), b: z((F.y + F.h - B) / F.h) };
  Object.assign(o, { x: medR(L), y: medR(T), w: medR(R - L), h: medR(B - T) });
  return o;
}

function medCropReset(o0) {
  const o = JSON.parse(JSON.stringify(o0)), F = medFullBox(o0);
  Object.assign(o, { x: medR(F.x), y: medR(F.y), w: medR(F.w), h: medR(F.h), crop: { l: 0, t: 0, r: 0, b: 0 } });
  return o;
}

function medCropKeys(keys, before, after) {
  const dmx = before.x + before.w / 2 - (after.x + after.w / 2), dmy = before.y + before.h / 2 - (after.y + after.h / 2);
  return (keys || []).map((k) => ({ ...k, dx: medR(k.dx + dmx * (1 - k.sx)), dy: medR(k.dy + dmy * (1 - k.sy)) }));
}

const medUnmove = (p, T, mx, my) => [mx + (p[0] - mx - T.dx) / (T.sx || 1), my + (p[1] - my - T.dy) / (T.sy || 1)];

function medResized(o0, k, x, y, W, H) {
  const o = JSON.parse(JSON.stringify(o0));
  const A = (o0.w * W) / Math.max(1e-9, o0.h * H);
  const ax = k.includes("w") ? o0.x + o0.w : o0.x, ay = k.includes("n") ? o0.y + o0.h : o0.y;
  let w = Math.abs(x - ax), h = Math.abs(y - ay);
  if ((w * W) / Math.max(1e-9, h * H) > A) h = (w * W) / (A * H); else w = (h * H * A) / W;
  w = Math.max(w, 4 / Math.max(1, W));
  h = Math.max(h, (w * W) / (A * H));
  o.x = x < ax ? ax - w : ax;
  o.y = y < ay ? ay - h : ay;
  o.w = w;
  o.h = h;
  return o;
}

function medRanges(m) {
  const out = [];
  let at = 0;
  for (const r of emKept(m)) { out.push({ start: r.start, end: r.end, at }); at += r.end - r.start; }
  const D = m.duration || 0, end = typeof emEnd === "function" ? emEnd(m) : D;
  if (end > D + 1e-6) out.push({ start: D, end, at });
  return out;
}

function medOutPieces(m, o, rate = 1) {
  const sp = m.speed || 1, out = [], offAt = (a) => (+o.off || 0) + (a - o.from) * rate;
  for (const r of medRanges(m)) {
    const a = Math.max(r.start, o.from), b = Math.min(r.end, o.to);
    if (b - a < 0.001) continue;
    const from = (r.at + a - r.start) / sp, to = (r.at + b - r.start) / sp;
    const last = out[out.length - 1];
    if (last && Math.abs(last.to - from) < 1e-4 && (o.kind === "image" || Math.abs(last.off + (last.to - last.from) * sp * rate - offAt(a)) < 1e-4)) { last.to = to; continue; }
    out.push({ from, to, off: offAt(a) });
  }
  return out.map((p) => ({ from: medR(p.from), to: medR(p.to), off: medR(p.off) }));
}

function medExportEntries(m, o, track, look = null) {
  const c = o.crop || {}, rate = look?.rate || 1;
  const pieces = medOutPieces(m, o, rate);
  const fade = typeof fxFadeOpts === "function" && pieces.length ? fxFadeOpts(m, o, { from: pieces[0].from, to: pieces[pieces.length - 1].to }) : {};
  return pieces.map((p, i) => ({
    png: "", from: p.from, to: p.to, x: medR(o.x), y: medR(o.y), w: medR(o.w), h: medR(o.h),
    ...(track && track.length ? { track } : {}),
    ...(i === 0 && fade.fade_in ? { fade_in: Math.min(fade.fade_in, p.to - p.from) } : {}),
    ...(i === pieces.length - 1 && fade.fade_out ? { fade_out: Math.min(fade.fade_out, p.to - p.from) } : {}),
    media: {
      path: o.path, kind: o.kind, off: o.kind === "image" ? 0 : p.off, mlen: +o.mlen || 0, loop: !!o.loop, speed: medR((m.speed || 1) * rate),
      crop: { l: +c.l || 0, t: +c.t || 0, r: +c.r || 0, b: +c.b || 0 }, opacity: medClamp(medNum(o.opacity, 1), 0, 1),
      ...(look?.dressed ? { look: { color: look.color, ...(look.canvas ? { canvas: look.canvas } : {}), ...(look.tracks ? { canvas_tracks: look.tracks } : {}), ...(look.rotation ? { rotation: look.rotation } : {}) } } : {}),
    },
  }));
}

function medMaskAlpha(px, py, w, h, round, soft) {
  const ex = Math.min(px, w - px), ey = Math.min(py, h - py);
  let d = Math.min(ex, ey);
  const rx = (round * w) / 2, ry = (round * h) / 2;
  if (rx > 0.5 && ry > 0.5 && ex < rx && ey < ry) {
    const qx = (rx - ex) / rx, qy = (ry - ey) / ry;
    d = Math.min(d, (1 - Math.hypot(qx, qy)) * Math.min(rx, ry));
  }
  const f = (soft * Math.min(w, h)) / 2;
  if (f > 0.5) { const u = medClamp(d / f, 0, 1); return u * u * (3 - 2 * u); }
  return medClamp(d + 0.5, 0, 1);
}
const medWantsMask = (o) => (+o.round || 0) > 0.005 || (+o.soft || 0) > 0.005;

const medStills = new Map();
const medGifs = new Map();
const medMasks = new Map();
const MED_GIF_KEEP = 24;
const MED_GIF_IDLE_MS = 60000;
const MED_RETRY_MS = 3000;
let medGifSweep = 0;
function medFreeGif(g) {
  for (const f of g?.frames || []) { try { f.bmp?.close?.(); } catch { } }
  if (g) { g.frames = []; g.freed = true; }
}
function medDropGifs(drop) {
  for (const [p, g] of medGifs) if (drop(g)) { medFreeGif(g); medGifs.delete(p); }
  if (!medGifs.size) { clearInterval(medGifSweep); medGifSweep = 0; }
}
const medSweepGifs = (now = performance.now()) => medDropGifs((g) => now - g.drawn > MED_GIF_IDLE_MS);
function medRelease() {
  medDropGifs(() => true);
  medStills.clear();
}
function medTrimGifs(keep = MED_GIF_KEEP) {
  let n = 0;
  for (const [p, g] of medGifs) {
    if (medGifs.size <= keep) break;
    medFreeGif(g);
    medGifs.delete(p);
    n++;
  }
  return n;
}
const medRetryDue = (x, now = Date.now()) => !!(x && x.failed && now - (x.failedAt || 0) >= MED_RETRY_MS);

function medMaskUrl(wPx, hPx, round, soft) {
  const asp = Math.max(0.02, Math.min(50, wPx / Math.max(1, hPx)));
  const key = `${asp.toFixed(2)}|${round.toFixed(2)}|${soft.toFixed(2)}`;
  if (medMasks.has(key)) return medMasks.get(key);
  const S = 160, w = asp >= 1 ? S : Math.max(4, Math.round(S * asp)), h = asp >= 1 ? Math.max(4, Math.round(S / asp)) : S;
  const cv = document.createElement("canvas");
  cv.width = w;
  cv.height = h;
  const ctx = cv.getContext("2d"), img = ctx.createImageData(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = 255;
    img.data[i + 3] = Math.round(medMaskAlpha(x + 0.5, y + 0.5, w, h, round, soft) * 255);
  }
  ctx.putImageData(img, 0, 0);
  const url = cv.toDataURL("image/png");
  if (medMasks.size > 200) medMasks.clear();
  medMasks.set(key, url);
  return url;
}

const medSrcUrl = (p) => (typeof fileSrc === "function" ? fileSrc(p) : p);

function medLoad(o, onReady) {
  if (o.kind === "image") {
    let s = medStills.get(o.path);
    if (medRetryDue(s)) { medStills.delete(o.path); s = null; }
    if (!s) {
      s = { img: new Image(), ready: false, failed: false, waiting: [] };
      medStills.set(o.path, s);
      s.img.decoding = "async";
      s.img.onload = () => { s.ready = true; for (const f of s.waiting.splice(0)) f(); };
      s.img.onerror = () => { s.failed = true; s.failedAt = Date.now(); s.waiting.length = 0; };
      s.img.src = medSrcUrl(o.path);
    }
    if (!s.ready && !s.failed && onReady && !s.waiting.includes(onReady)) s.waiting.push(onReady);
    return s;
  }
  if (o.kind === "gif") {
    let g = medGifs.get(o.path);
    if (medRetryDue(g)) { medGifs.delete(o.path); g = null; }
    if (!g) {
      g = { frames: [], total: 0, ready: false, failed: false, waiting: [], img: null, ids: new Set(), drawn: performance.now() };
      medGifs.set(o.path, g);
      medTrimGifs();
      if (!medGifSweep) medGifSweep = setInterval(medSweepGifs, 15000);
      medDecodeGif(o.path, g).then(() => {
        if (g.freed) { medFreeGif(g); return; }
        g.ready = true; for (const f of g.waiting.splice(0)) f();
      })
        .catch((e) => { console.warn("Glint: the GIF could not be decoded", o.path, e); g.failed = true; g.failedAt = Date.now(); for (const f of g.waiting.splice(0)) f(); });
    }
    g.ids.add(o.id);
    if (!g.ready && !g.failed && onReady && !g.waiting.includes(onReady)) g.waiting.push(onReady);
    return g;
  }
  return null;
}

async function medDecodeGif(path, g) {
  const url = medSrcUrl(path);
  if (typeof ImageDecoder !== "function") {
    const img = new Image();
    await new Promise((ok, no) => { img.onload = ok; img.onerror = no; img.src = url; });
    g.img = img;
    return;
  }
  const data = await (await fetch(url)).arrayBuffer();
  const dec = new ImageDecoder({ data, type: "image/gif" });
  await dec.tracks.ready;
  const n = Math.min(MED_GIF_FRAMES, dec.tracks.selectedTrack?.frameCount || 1);
  let at = 0;
  for (let i = 0; i < n && !g.freed; i++) {
    const { image } = await dec.decode({ frameIndex: i });
    // A GIF frame without a delay is shown for 0.1 s, as browsers and ffmpeg do.
    const dur = image.duration ? image.duration / 1e6 : 0.1;
    const bmp = await createImageBitmap(image);
    image.close();
    g.frames.push({ bmp, at, dur: dur > 0.011 ? dur : 0.1 });
    at += g.frames[g.frames.length - 1].dur;
  }
  g.total = at;
  dec.close();
}

function medFrameIndex(frames, x) {
  let lo = 0, hi = frames.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (frames[mid].at <= x + 1e-6) lo = mid; else hi = mid - 1; }
  return lo;
}

const MED_RATE_NUDGE = !(typeof GLINT_LINUX !== "undefined" && GLINT_LINUX);
function medVideoSet(onFrame) {
  const els = new Map();
  const urlOf = (o) => (typeof playSrc === "function" ? playSrc(o.path) : medSrcUrl(o.path));
  const get = (o) => {
    let e = els.get(o.id);
    if (e && e.path !== o.path) { kill(e); els.delete(o.id); e = null; }
    if (!e) {
      const el = document.createElement("video");
      el.muted = true; el.defaultMuted = true; el.volume = 0;
      el.playsInline = true; el.preload = "auto"; el.disablePictureInPicture = true;
      const url = urlOf(o);
      el.src = url;
      e = { el, path: o.path, url, want: 0, lag: 0, seekT0: 0, landed: 0 };
      for (const ev of ["seeked", "loadeddata"]) el.addEventListener(ev, () => onFrame());
      el.addEventListener("seeked", () => {
        if (!e.seekT0) return;
        const took = performance.now() - e.seekT0;
        e.seekT0 = 0;
        e.landed = performance.now();
        if (took > 0 && took < 5000) e.lag = e.lag ? e.lag * 0.6 + took * 0.4 : took;
      });
      els.set(o.id, e);
    } else {
      const url = urlOf(o);
      if (url !== e.url) {
        const el = e.el, paused = el.paused;
        Object.assign(e, { url, lag: 0, seekT0: 0, landed: 0 });
        el.src = url;
        el.addEventListener("loadedmetadata", () => {
          try { el.currentTime = e.want; } catch { }
          if (!paused) el.play().catch(() => {});
        }, { once: true });
      }
    }
    return e;
  };
  const kill = (e) => { try { e.el.pause(); e.el.removeAttribute("src"); e.el.load(); } catch { } };
  return {
    sync(items, tm, playing, rate = 1, soon = []) {
      const live = new Set();
      for (const o of items) {
        const r = medClamp((+rate || 1) * medRate(o), 0.0625, 16);
        const e = get(o), el = e.el, want = medTimeAt(o, tm);
        live.add(o.id);
        e.want = want;
        el.muted = true;
        if (playing) {
          const drift = el.currentTime - want, now = performance.now();
          const lead = (0.04 + Math.min(1.5, e.lag / 1000)) * r;
          const seek = () => { try { e.seekT0 = now; el.currentTime = Math.max(0, want + lead); } catch { e.seekT0 = 0; } };
          const limit = (now - e.landed < 1500 ? 1 : medClamp((1.5 * e.lag) / 1000, 0.15, 1)) * Math.max(1, r);
          if (el.paused) { seek(); el.playbackRate = r; el.play().catch(() => {}); }
          else if (!el.seeking && Math.abs(drift) > limit) seek();
          else if (!el.seeking) {
            // Not on Linux: WebKitGTK's player stops for a moment at every change of speed (GStreamer seeks to change it),
            // so the nudges themselves would make the item fall behind and seek again.
            const nudge = !MED_RATE_NUDGE ? 0 : Math.abs(drift) > 0.015 ? medClamp((-drift * 1.5) / r, -0.25, 0.25) : 0, want2 = r * (1 + nudge);
            if (Math.abs(el.playbackRate - want2) > 1e-3) el.playbackRate = want2;
          }
        } else {
          if (Math.abs(el.playbackRate - r) > 1e-3) el.playbackRate = r;
          if (!el.paused) el.pause();
          if (!el.seeking && Math.abs(el.currentTime - want) > 0.02 && el.readyState >= 1) { try { el.currentTime = want; } catch { } }
        }
      }
      for (const o of soon) {
        if (live.has(o.id)) continue;
        const e = get(o), el = e.el, first = medTimeAt(o, o.from);
        live.add(o.id);
        if (!el.paused) el.pause();
        if (!el.seeking && el.readyState >= 1 && Math.abs(el.currentTime - first) > 0.02) { try { el.currentTime = first; } catch { } }
      }
      for (const [id, e] of els) if (!live.has(id)) { if (!e.el.paused) e.el.pause(); }
    },
    el: (o) => get(o).el,
    state: () => [...els].map(([id, e]) => ({ id, at: e.el.currentTime, want: e.want, muted: e.el.muted, paused: e.el.paused })),
    prune(ids) {
      for (const [id, e] of els) if (!ids.has(id)) { kill(e); els.delete(id); }
      medDropGifs((g) => ![...g.ids].some((id) => ids.has(id)));
    },
    destroy() { for (const e of els.values()) kill(e); els.clear(); medRelease(); },
  };
}

function medDraw(ctx, o, W, H, tm, videos) {
  let src = null, sw = 0, sh = 0;
  if (o.kind === "image") { const s = medStills.get(o.path); if (s?.ready) { src = s.img; sw = s.img.naturalWidth; sh = s.img.naturalHeight; } }
  else if (o.kind === "gif") {
    const g = medGifs.get(o.path);
    if (g) g.drawn = performance.now();
    if (g?.ready && g.frames.length) {
      const f = g.frames[medFrameIndex(g.frames, o.loop && g.total > 0 ? ((medTimeAt(o, tm) % g.total) + g.total) % g.total : medTimeAt(o, tm))];
      src = f.bmp; sw = f.bmp.width; sh = f.bmp.height;
    } else if (g?.img) { src = g.img; sw = g.img.naturalWidth; sh = g.img.naturalHeight; }
  } else if (o.kind === "video" && videos) {
    const el = videos.el(o);
    if (el.readyState >= 2) { src = el; sw = el.videoWidth; sh = el.videoHeight; }
  }
  const x = o.x * W, y = o.y * H, w = o.w * W, h = o.h * H;
  ctx.save();
  if (!src || !sw || !sh) {
    ctx.fillStyle = "rgba(255,255,255,0.10)";
    ctx.fillRect(x, y, w, h);
    ctx.restore();
    return false;
  }
  const c = o.crop || { l: 0, t: 0, r: 0, b: 0 };
  ctx.globalAlpha *= medClamp(medNum(o.opacity, 1), 0, 1);
  ctx.imageSmoothingQuality = "high";
  if (o.look?.dressed) { const pic = xfPicture(src, sw, sh, o.look, W, H); src = pic; sw = pic.width; sh = pic.height; }
  ctx.drawImage(src, c.l * sw, c.t * sh, Math.max(1, (1 - c.l - c.r) * sw), Math.max(1, (1 - c.t - c.b) * sh), x, y, w, h);
  ctx.restore();
  return true;
}
function medDrawCropped(ctx, o, W, H, tm, videos) {
  const F = medFullBox(o);
  ctx.save();
  ctx.globalAlpha = 0.35;
  medDraw(ctx, { ...o, ...F, crop: { l: 0, t: 0, r: 0, b: 0 }, opacity: 1 }, W, H, tm, videos);
  ctx.restore();
}

function medPieceInto(m, piece, clip) {
  const path = String(piece.path || clip.path || ""), off = Math.max(0, +piece.off || 0), len = Math.max(0.1, +piece.len || 0), at = Math.max(0, +piece.at || 0);
  const mlen = Math.max(off + len, +clip.duration || 0);
  const title = String(clip.title || medBaseName(path));
  const item = {
    id: typeof ovNewId === "function" ? ovNewId() : "o" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
    kind: "video", from: medR(at), to: medR(at + len), path, title,
    mw: Math.max(1, Math.round(+clip.width || 16)), mh: Math.max(1, Math.round(+clip.height || 9)),
    x: 0, y: 0, w: 1, h: 1, crop: { l: 0, t: 0, r: 0, b: 0 }, opacity: 1,
    off: medR(off), mlen: medR(mlen), loop: false,
  };
  m.overlays = m.overlays || [];
  m.overlays.push(item);
  const row = emAddFile(m, { path, title, duration: mlen }, at);
  row.through = true;
  row.trimStart = medR(off);
  row.length = medR(len);
  return { item, row };
}

function medFromPiece(P, piece, m) {
  const c = P?.clipMeta || {}, v = P?.v;
  const clip = { path: c.path, title: c.title, duration: +c.duration || (typeof P?.duration === "function" ? P.duration() : 0), width: c.width || v?.videoWidth, height: c.height || v?.videoHeight };
  if (piece && piece.path && +piece.mlen > 0) Object.assign(clip, { path: piece.path, duration: +piece.mlen, title: piece.title || clip.title, width: +piece.width || clip.width, height: +piece.height || clip.height });
  if (!piece || !(+piece.len > 0) || !(piece.path || clip.path)) return null;
  let id = null;
  if (m) id = medPieceInto(m, piece, clip).item.id;
  else if (typeof P.edit === "function") P.edit("overlay", (mm) => { id = medPieceInto(mm, piece, clip).item.id; });
  if (id) setTimeout(() => { try { P.ov?.select?.(id); } catch { } }, 0);
  return id;
}

async function medAddPaths(paths) {
  const P = S.player;
  if (!P || !S.open || !paths.length) return;
  try {
    const m = await (P.editing ? P.whenModel() : P.setEdit(true));
    if (!m || S.player !== P || !P.alive?.() || !P.ov?.addMedia) return;
    for (const path of paths) {
      let info;
      try { info = await invoke("editor_media_info", { path }); }
      catch (e) { flash(t("Could not add {name}: {error}", { name: medBaseName(path), error: String(e?.message ?? e) }), true); continue; }
      if (S.player !== P || P.model !== m) return;
      P.ov.addMedia(info);
    }
  } catch (e) {
    console.error("Glint: adding a picture failed", e);
    flash(String(e?.message ?? e), true);
  }
}

async function medPick() {
  try {
    const path = await invoke("pick_media_file");
    if (path) await medAddPaths([path]);
  } catch (e) {
    console.error("Glint: pick_media_file failed", e);
    flash(String(e?.message ?? e), true);
  }
}

function medNoFootage(P) {
  if (!P) return false;
  try {
    if (P.model && typeof emNoFootage === "function") return emNoFootage(P.model);
    const id = P.clipMeta && P.clipMeta.id, p = id && typeof projById === "function" ? projById(id) : null;
    return !!p && Array.isArray(p.clips) && p.clips.length > 0 && p.clips.every((k) => k && k.blank);
  } catch { return false; }
}
function medTakeDrop(paths, position) {
  if (!S.open || !S.player) return paths;
  const box = document.querySelector("#modal .player");
  let onPlayer = false;
  if (box && position && Number.isFinite(position.x)) {
    const k = window.devicePixelRatio || 1, r = box.getBoundingClientRect(), x = position.x / k, y = position.y / k;
    onPlayer = x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  }
  const onPicture = onPlayer && !medNoFootage(S.player);
  const mine = paths.filter((p) => { const k = medKindOfPath(p); return k === "image" || k === "gif" || (k === "video" && onPicture); });
  if (mine.length) medAddPaths(mine);
  return paths.filter((p) => !mine.includes(p));
}

function medLibMenuItem(clipId) {
  if (!clipId || !S.player?.ov?.addMedia) return "";
  return `<hr><button data-med="lib" data-arg="${esc(clipId)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${MED_ICON}"/></svg><span>${esc(t("Put on the picture"))}</span></button>`;
}
const MED_ICON = "M4 5h16v14H4zM4 15l5-5 4 4 3-3 4 4M15 9.5a1.5 1.5 0 1 0 0-.01";

let medMenuAct = null;
function medOpenMenu(html, x, y, act) {
  const el = typeof $ === "function" ? $("#menu") : null;
  if (!el || !html) return;
  el.innerHTML = html;
  medMenuAct = act;
  placeMenu(x, y);
}
if (typeof document !== "undefined") {
  document.addEventListener("click", (e) => {
    const b = e.target.closest?.("#menu [data-med]");
    if (!b) return;
    e.preventDefault();
    e.stopPropagation();
    const a = b.dataset.med, arg = b.dataset.arg || "";
    if (typeof closeMenu === "function") closeMenu();
    if (a === "lib") {
      const c = (S.clips || []).find((k) => k.id === arg);
      if (c?.path) medAddPaths([c.path]);
      return;
    }
    const act = medMenuAct;
    medMenuAct = null;
    act?.(a, arg);
  }, true);
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { medExtOf, medPieceInto, medFromPiece, MED_KINDS, medKindOfPath, medBaseName, medMake, medNorm, medTimeAt, medFullBox, medCropHandles, medCropDrag, medCropReset, medCropKeys, medUnmove, medResized, medRanges, medOutPieces, medExportEntries, medMaskAlpha, medWantsMask, medFrameIndex };
}
