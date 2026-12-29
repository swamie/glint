const fs = require("fs");
const path = require("path");
const assert = require("assert");

let def = null;
const Glint = { register: (d) => { def = d; }, ctx: { s: {} }, t: (s, v) => s.replace(/\{(\w+)\}/g, (_, k) => (v && k in v ? v[k] : `{${k}}`)), esc: (s) => String(s) };
new Function("Glint", "document", fs.readFileSync(path.join(__dirname, "..", "plugins", "official", "vertical", "vertical.js"), "utf8"))(Glint, {});
const P = def._pure;
let n = 0;
const check = (name, fn) => { fn(); n++; console.log(`ok  ${name}`); };
const near = (a, b, eps = 1e-3) => assert.ok(Math.abs(a - b) <= eps, `${a} is not ${b}`);
const HD = { w: 1920, h: 1080 }, C = { width: 1080, height: 1920 };
const unstretched = (q, src) => near((q.sw * src.w) / (q.sh * src.h), (q.w * C.width) / (q.h * C.height), 2e-3);

check("the preset is made safe", () => {
  const p = P.presetOf({ platform: "nope", layout: "x", pos: 400, zoom: -3, size: 999, fps: 24, quality: "?", over: "?", sub_size: 40 });
  assert.deepStrictEqual([p.platform, p.layout, p.pos, p.zoom, p.size, p.fps, p.quality, p.over, p.subSize], ["tiktok", "fill", 1, 0, 1080, 60, "high", "ask", 0.06]);
  assert.strictEqual(P.presetOf({ platform: "shorts" }).limit, 180);
  assert.strictEqual(P.presetOf({ platform: "any" }).limit, 0);
});

check("fill: a 9:16 cut out of the middle, the whole canvas", () => {
  const q = P.pieceFor(HD, C, 1, 0.5);
  near(q.sw, 0.31641); near(q.sh, 1); near(q.sx, (1 - q.sw) / 2);
  assert.deepStrictEqual([q.x, q.y, q.w, q.h], [0, 0, 1, 1]);
  unstretched(q, HD);
  near(P.pieceFor(HD, C, 1, 0).sx, 0);
  near(P.pieceFor(HD, C, 1, 1).sx, 1 - q.sw);
});

check("fit: the whole picture, in the middle", () => {
  const q = P.pieceFor(HD, C, 0, 0.5);
  assert.deepStrictEqual([q.sx, q.sy, q.sw, q.sh, q.x, q.w], [0, 0, 1, 1, 0, 1]);
  near(q.h, 0.31641); near(q.y, (1 - q.h) / 2);
  unstretched(q, HD);
});

check("zoomed fit and other shapes are never stretched", () => {
  for (const src of [HD, { w: 2560, h: 1440 }, { w: 3440, h: 1440 }, { w: 2160, h: 1440 }, { w: 1080, h: 1920 }, { w: 1000, h: 1000 }]) {
    for (const z of [0, 0.3, 0.7, 1]) for (const pos of [0, 0.5, 1]) {
      const q = P.pieceFor(src, C, z, pos);
      unstretched(q, src);
      assert.ok(q.sx >= 0 && q.sx + q.sw <= 1.00001 && q.sy >= 0 && q.sy + q.sh <= 1.00001 && q.w <= 1 && q.h <= 1, JSON.stringify(q));
    }
  }
});

check("the canvas of a preset", () => {
  const fit = P.canvasFor(P.presetOf({ layout: "fit", bg: "blur" }), HD);
  assert.deepStrictEqual([fit.width, fit.height, fit.background, fit.pieces.length], [1080, 1920, "blur", 1]);
  assert.strictEqual(P.canvasFor(P.presetOf({ layout: "fill" }), HD).background, "black");
  assert.strictEqual(P.canvasFor(P.presetOf({ size: 720 }), HD).width, 720);
  assert.ok(P.isVertical(fit) && !P.isVertical(null) && !P.isVertical({ width: 1920, height: 1080, pieces: [{}] }) && !P.isVertical({ width: 1080, height: 1920, pieces: [{}, {}] }));
});

check("bitrate and frame rate of the export", () => {
  assert.deepStrictEqual(P.extrasOf(P.presetOf({})), { fps_cap: 60, max_kbps: 16000, label: "vertical" });
  assert.strictEqual(P.kbpsOf(P.presetOf({ size: 720, quality: "small", fps: 30 })), 2250);
  assert.strictEqual(P.extrasOf(P.presetOf({ fps: 0 })).fps_cap, 0);
});

check("where two frames differ", () => {
  const W = 64, H = 36, a = new Uint8Array(W * H).fill(60);
  const box = (x0, x1) => { const b = a.slice(); for (let y = 10; y < 26; y++) for (let x = x0; x < x1; x++) b[y * W + x] = 200; return b; };
  near(P.motionX(a, box(48, 56), W, H), 51.5 / 63, 0.01);
  near(P.motionX(a, box(4, 12), W, H), 7.5 / 63, 0.01);
  assert.strictEqual(P.motionX(a, a.slice(), W, H), null, "a still picture");
  assert.strictEqual(P.motionX(a, new Uint8Array(W * H).fill(200), W, H), null, "everything changed");
});

check("the crop follows, and holds still otherwise", () => {
  const sw = 0.3164;
  const seen = [0.5, 0.52, 0.5, null, 0.9, 0.9, 0.88, 0.9, 0.1, 0.9, 0.9].map((x, i) => ({ t: i + 0.5, x }));
  const keys = P.followKeys(seen, sw);
  assert.deepStrictEqual(keys.map((k) => k.t), [0, 3.8, 4.5]);
  near(keys[0].cx, 0.5); near(keys[2].cx, 1 - sw / 2);
  assert.deepStrictEqual(P.followKeys([{ t: 1, x: null }, { t: 2, x: null }], sw), [{ t: 0, cx: 0.5 }]);
  assert.deepStrictEqual(P.followKeys(seen, 1), [{ t: 0, cx: 0.5 }], "nothing to move when the whole width shows");
  const times = keys.map((k) => k.t);
  assert.deepStrictEqual(times, times.slice().sort((x, y) => x - y));
});

check("the times looked at", () => {
  const short = P.lookTimes(10), long = P.lookTimes(1200);
  near(short[1] - short[0], 0.4); assert.ok(long.length <= 150 && long[long.length - 1] < 1200);
});

check("keys for the editor and for a whole clip's export", () => {
  const keys = [{ t: 0, cx: 0.5 }, { t: 3.8, cx: 0.5 }, { t: 4.5, cx: 0.84 }];
  assert.deepStrictEqual(P.pieceKeys(keys, 16 / 9)[2], { t: 4.5, x: 0, y: 0, w: 1, h: 1, cx: 0.84, cy: 0.5, zoom: 1.77778 });
  const tr = P.trackOf(keys, 16 / 9, 20);
  assert.deepStrictEqual(tr.map((p) => [p.t, p.cx, !!p.e]), [[0, 0.5, true], [3.8, 0.5, true], [4.5, 0.84, false], [20, 0.84, false]]);
  assert.deepStrictEqual(P.trackOf(keys, 1, 4).map((p) => p.t), [0, 3.8, 4]);
});

check("a library clip's export options", () => {
  const clip = { duration: 700, width: 1920, height: 1080 };
  const o = P.optsFor(clip, P.presetOf({ platform: "shorts" }), null, true);
  assert.deepStrictEqual([o.start, o.end, o.speed, o.fps_cap, o.max_kbps, o.label, o.canvas.width, o.canvas.height], [0, 180, 1, 60, 16000, "vertical", 1080, 1920]);
  assert.ok(!("canvas_tracks" in o) && !("k" in o.canvas) && !("k" in o.canvas.pieces[0]));
  assert.strictEqual(P.optsFor(clip, P.presetOf({ platform: "shorts" }), null, false).end, 0);
  assert.strictEqual(P.optsFor({ ...clip, duration: 30 }, P.presetOf({ platform: "shorts" }), null, true).end, 0);
  const f = P.optsFor(clip, P.presetOf({ layout: "follow" }), [{ t: 0, cx: 0.3 }, { t: 5, cx: 0.3 }, { t: 5.7, cx: 0.7 }], false);
  assert.strictEqual(f.canvas_tracks.length, 1);
  near(f.canvas.pieces[0].sx, 0.3 - f.canvas.pieces[0].sw / 2);
  assert.strictEqual(f.canvas_tracks[0][f.canvas_tracks[0].length - 1].t, 700);
});

check("subtitles for the narrow picture", () => {
  const p = P.presetOf({ platform: "tiktok", sub_size: 3 });
  const width = (line, size) => line.length * size * 0.9;
  const s = P.subFit("That was the cleanest shot I have\nhit in this whole game", p, width);
  const lines = s.text.split("\n");
  assert.ok(lines.length >= 2 && lines.length <= 4 && lines.every((l) => width(l, p.subSize) <= 0.74), s.text);
  assert.strictEqual(lines.join(" "), "That was the cleanest shot I have hit in this whole game");
  near(s.y + lines.length * p.subSize * 1.2, 1 - p.bottom);
  assert.deepStrictEqual([s.x, s.align, s.size], [0.5, "center", 0.03]);
  assert.deepStrictEqual(P.wrapLines("one", () => false), ["one"]);
});

check("lengths", () => {
  assert.strictEqual(P.fmtLen(185), "3:05");
  const p = P.presetOf({ platform: "reels" });
  assert.ok(P.isOver(p, 181) && !P.isOver(p, 180.2) && !P.isOver(P.presetOf({ platform: "any" }), 9999));
  assert.ok(P.lengthNote(p, 200).bad && !P.lengthNote(p, 100).bad);
  assert.ok(P.lengthNote(p, 200).text.includes("3:20") && P.lengthNote(p, 200).text.includes("Instagram Reels"));
});

console.log(`\n${n} checks passed`);
