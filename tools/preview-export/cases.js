const page = {
  adjust: (v) => ({ id: "a1", kind: "adjust", from: 0, to: 6, b: 0, c: 0, s: 0, g: 0, w: 0, ...v }),
  cut: (m) => { emSplitAt(m, 6); emSplitAt(m, 9); emRemovePiece(m, 1, false); },
  xf: (m, kind, W, H, clip = {}) => xfAdd(m, 0, 0.6, { path: "/__test.mp4", duration: 20, width: W, height: H, ...clip }, S.player.pieceFile, kind, "left"),
  text: (style, o) => Object.assign(ovMake("text", { ...OV_DEFAULT_STYLE, size: 14, ...style }, [0.2, 0.3], [0.2, 0.3], 20), { id: "t1", text: "Hello", from: 1, to: 4, ...o }),
  tall: (y = 0.342, h = 0.316) => ({ width: 1080, height: 1920, background: "black", pieces: [{ id: "a", sx: 0, sy: 0, sw: 1, sh: 1, x: 0, y, w: 1, h }] }),
  zoomed: (m, W, H, ...steps) => {
    const C = (m.canvas = zmNewCanvas({ w: W, h: H }, "z")), src = { w: W, h: H };
    let p = zmAddKey(C.pieces[0], 1, C, src);
    for (const [t, v] of steps) p = zmWith(p, t, C, src, v);
    p.smooth = true;
    C.pieces[0] = p;
  },
};

const WHY = {
  strong: "a color block that lifts strong colors past white clips them in Y, U and V (ffmpeg eq), the preview in red, green and blue",
  sharpness: "the preview sharpens at its size on the screen, the export at the clip's size: in a small window it promises more",
  motionBlur: "the preview blurs along the move, the export mixes 3 to 8 pictures of it: too slow to draw live",
};

const block = (name, v, more) => ({ name: `block: ${name}`, part: "color", edit: `m.overlays.push(adjust(${JSON.stringify(v)}))`, frames: [30], ...more });
const color = (name, v) => ({ name: `clip color: ${name}`, part: "color", edit: `emSetColor(m, null, ${JSON.stringify(v)})`, frames: [30] });

const CASES = [
  color("brightness", { brightness: 1.25 }),
  color("contrast", { contrast: 1.4 }),
  color("saturation", { saturation: 1.6 }),
  color("gamma", { gamma: 1.5 }),
  color("temperature", { temperature: 0.5 }),
  color("sharpness", { sharpness: 1 }),
  color("glow", { glow: 0.6 }),
  block("brightness +30", { b: 0.3 }, { known: WHY.strong }),
  block("contrast +40", { c: 0.4 }),
  block("contrast -40", { c: -0.4 }),
  block("saturation +60", { s: 0.6 }),
  block("saturation -100", { s: -1 }),
  block("temperature +50", { w: 0.5 }),
  block("gamma +50", { g: 0.5 }),
  block("gamma -50", { g: -0.5 }),
  block("gamma +100", { g: 1 }),
  block("gamma -100", { g: -1 }),
  block("a little of each", { b: 0.1, c: 0.2, s: 0.2, g: 0.2, w: 0.2 }),
  { name: "clip color: sharpness in a small window", part: "color", small: true, edit: `emSetColor(m, null, { sharpness: 1 })`, frames: [30], known: WHY.sharpness },
  { name: "block: keyframes", part: "color", edit: `m.overlays.push(adjust({ to: 4, smooth: true, keys: [{ t: 0, b: 0, c: 0, s: 0, g: 0, w: 0 }, { t: 2, b: 0, c: 0, s: 0, g: 0.6, w: 0.5 }] }))`, frames: [15, 30, 60] },

  { name: "shake", part: "shape", edit: `m.overlays.push(Object.assign(fxNewShake("hard", 1), { seed: 7, mb: 0, to: 3 }))`, frames: [31, 34, 40, 60] },
  { name: "shake: motion blur", part: "shape", edit: `m.overlays.push(Object.assign(fxNewShake("hard", 1), { seed: 7, to: 3 }))`, frames: [31, 34], known: WHY.motionBlur },
  { name: "zoom: keyframes", part: "shape", edit: `zoomed(m, W, H, [2, { pct: 2.5, cx: 0.3, cy: 0.6 }])`, frames: [30, 45, 60] },
  { name: "zoom: at 2x speed", part: "shape", edit: `m.speed = 2; zoomed(m, W, H, [3, { pct: 3, cx: 0.3, cy: 0.6 }])`, frames: [30, 60, 90] },
  { name: "zoom: one clip only", part: "shape", edit: `cut(m); m.canvas = zmNewCanvas({ w: W, h: H }, "z"); m.parts[0].zm = { z: 2, cx: 0.3, cy: 0.6 }`, frames: [170, 185] },
  { name: "rotate, filled", part: "shape", edit: `m.rotation = { deg: 7, fill: true }`, frames: [30] },
  { name: "rotate, not filled", part: "shape", edit: `m.rotation = { deg: 100, fill: false }`, frames: [30] },
  { name: "canvas: blurred background", part: "shape", edit: `m.canvas = { ...tall(), background: "blur" }`, frames: [30], limit: { p95: 30, why: "the two blurs treat the edge of the picture differently" } },
  { name: "canvas: turned piece", part: "shape", edit: `m.canvas = { width: 1080, height: 1920, background: "#203040", pieces: [{ id: "a", sx: 0.2, sy: 0, sw: 0.6, sh: 1, x: 0.05, y: 0.3, w: 0.9, h: 0.47, r: 20 }] }`, frames: [30] },
  { name: "canvas: two pieces and a look", part: "shape", edit: `m.canvas = { width: 1080, height: 1920, background: "black", pieces: [{ id: "a", sx: 0, sy: 0, sw: 1, sh: 1, x: 0, y: 0.05, w: 1, h: 0.316 }, { id: "b", sx: 0.3, sy: 0.1, sw: 0.4, sh: 0.8, x: 0.1, y: 0.45, w: 0.8, h: 0.5 }] }; emSetColor(m, null, { saturation: 0, contrast: 1.2 })`, frames: [30] },

  { name: "clip fades", part: "items", edit: `cut(m); emSetPieceFade(m, 0, "in", 2); emSetPieceFade(m, 0, "out", 2)`, frames: [15, 150, 170] },
  { name: "edit fade in", part: "items", edit: `m.fadeIn = 2`, frames: [15, 45] },
  { name: "text, fading", part: "items", edit: `m.overlays.push(text({}, { fin: 1, fout: 1 }))`, frames: [35, 45, 105] },
  { name: "shape, a short fade between two frames", part: "items", edit: `m.overlays.push({ ...ovMake("rect", { ...OV_DEFAULT_STYLE, fill: "solid" }, [0.1, 0.1], [0.9, 0.9], 4), from: 1.02, fin: 0.2 })`, frames: [32, 34] },
  { name: "text, moving", part: "items", edit: `m.overlays.push(text({}, { smooth: true, keys: [{ t: 1, dx: 0, dy: 0, sx: 1, sy: 1 }, { t: 3, dx: 0.3, dy: 0.2, sx: 2, sy: 2 }] }))`, frames: [35, 60, 100] },
  { name: "shape, moving, a short fade between two frames", part: "items", edit: `m.overlays.push({ ...ovMake("rect", { ...OV_DEFAULT_STYLE, fill: "solid" }, [0.1, 0.1], [0.7, 0.7], 4), from: 1.02, fin: 0.2, keys: [{ t: 1, dx: 0, dy: 0, sx: 1, sy: 1 }, { t: 3, dx: 0.2, dy: 0.2, sx: 1, sy: 1 }] })`, frames: [32, 34] },
  { name: "shapes", part: "items", edit: `for (const [k, a, b] of [["rect", [0.1, 0.1], [0.4, 0.4]], ["ellipse", [0.5, 0.1], [0.9, 0.5]], ["arrow", [0.1, 0.9], [0.6, 0.6]], ["line", [0.6, 0.9], [0.9, 0.6]]]) m.overlays.push(ovMake(k, { ...OV_DEFAULT_STYLE, color: "#ff3b30", fill: "half" }, a, b, 20))`, frames: [30] },
  { name: "picture in picture", part: "items", edit: `m.overlays.push(medNorm({ kind: "video", path: "/__test.mp4", mw: W, mh: H, crop: { l: 0.1, t: 0, r: 0.1, b: 0.2 }, opacity: 0.8, off: 2, mlen: 20 }, { id: "p1", kind: "video", from: 0, to: 4, x: 0.55, y: 0.5, w: 0.4, h: 0.4 }))`, frames: [30] },
  { name: "blur box", part: "items", edit: `m.overlays.push({ id: "b1", kind: "blur", from: 0, to: 4, x: 0.2, y: 0.1, w: 0.5, h: 0.5, strength: 0.03 })`, frames: [30], limit: { p95: 30, why: "the export blurs the color at half its size, so it reaches further" } },
  { name: "blur box, round and soft, moving", part: "items", edit: `m.overlays.push({ id: "b1", kind: "blur", from: 0, to: 4, x: 0.2, y: 0.1, w: 0.4, h: 0.5, strength: 0.03, round: 1, soft: 0.3, keys: [{ t: 0, dx: 0, dy: 0, sx: 1, sy: 1 }, { t: 2, dx: 0.3, dy: 0.2, sx: 1, sy: 1 }] })`, frames: [30] },
  { name: "impact glow", part: "items", edit: `m.overlays.push(Object.assign(fxNewGlow("kill", 1), { to: 3, fin: 0.5, fout: 1 }))`, frames: [35, 45, 75] },
  { name: "text mask, zooming", part: "items", edit: `m.overlays.push(ovNorm({ id: "k1", kind: "mask", from: 1, to: 4, text: "GLINT", x: 0.5, y: 0.3, align: "center", ...OV_MASK_DEFAULT, anim: "zoom" }))`, frames: [35, 75, 115] },
  { name: "Blur: red text on a black and white look", part: "items", blur: true, edit: `emSetColor(m, null, { saturation: 0 }); m.overlays.push(text({ size: 30, color: "#ff3b30", outline: false }, { from: 0 }))`, frames: [30] },
  { name: "Blur: a color block on a black and white look", part: "items", blur: true, edit: `emSetColor(m, null, { saturation: 0 }); m.overlays.push(adjust({ w: 0.8 }))`, frames: [30] },
  { name: "Blur: a colored canvas on a black and white look", part: "items", blur: true, edit: `emSetColor(m, null, { saturation: 0 }); m.canvas = { ...tall(), background: "#a03020" }`, frames: [30] },
  { name: "Blur: a crossfade under a look", part: "items", blur: true, edit: `cut(m); emSetColor(m, null, { saturation: 0, contrast: 1.3 }); xf(m, "fade", W, H)`, frames: [180, 190] },
  { name: "Blur: a look on the whole edit", part: "items", blur: true, edit: `emSetColor(m, null, { saturation: 0, contrast: 1.3 })`, frames: [30] },

  { name: "transition: crossfade", part: "transitions", edit: `cut(m); xf(m, "fade", W, H)`, frames: [181, 187, 195] },
  { name: "transition: dip to black", part: "transitions", edit: `cut(m); xf(m, "black", W, H)`, frames: [173, 180, 186] },
  { name: "transition: flash", part: "transitions", edit: `cut(m); xf(m, "flash", W, H)`, frames: [178, 181, 190] },
  { name: "transition: zoom", part: "transitions", edit: `cut(m); xf(m, "zoom", W, H)`, frames: [173, 179, 184] },
  { name: "transition: push", part: "transitions", edit: `cut(m); xf(m, "push", W, H)`, frames: [182, 188, 194] },
  { name: "transition: slide", part: "transitions", edit: `cut(m); xf(m, "slide", W, H)`, frames: [185, 192] },
  { name: "crossfade out of a black and white clip", part: "transitions", edit: `cut(m); emSetColor(m, [0], { saturation: 0, brightness: 1.2 }); xf(m, "fade", W, H)`, frames: [178, 180, 190], steady: [178, 180] },
  { name: "crossfade in a tall canvas", part: "transitions", edit: `cut(m); m.canvas = tall(); xf(m, "fade", W, H)`, frames: [178, 180, 190], steady: [178, 180] },
  { name: "crossfade, a look on a blurred background", part: "transitions", edit: `cut(m); m.canvas = { ...tall(), background: "blur" }; emSetColor(m, null, { contrast: 1.2, gamma: 1.4, temperature: 0.4, glow: 0.5 }); xf(m, "fade", W, H)`, frames: [178, 180, 190], steady: [178, 180], limit: { mean: 7.5, p95: 40, why: "the blurred background again, and the look makes the difference stronger" } },
  { name: "crossfade out of a zoomed clip", part: "transitions", edit: `cut(m); m.canvas = zmNewCanvas({ w: W, h: H }, "z"); m.parts[0].zm = { z: 2, cx: 0.3, cy: 0.6 }; xf(m, "fade", W, H)`, frames: [178, 180, 190], steady: [178, 180] },
  { name: "zoom transition in a turned video", part: "transitions", edit: `cut(m); m.rotation = { deg: 7, fill: true }; emSetColor(m, null, { saturation: 0.3 }); xf(m, "zoom", W, H)`, frames: [169, 171, 179, 184], steady: [169, 171] },
  { name: "push in a tall canvas with zoom keyframes", part: "transitions", edit: `cut(m); m.canvas = tall(); const s = { w: W, h: H }; let p = m.canvas.pieces[0]; p = zmAddKey(p, 5, m.canvas, s); m.canvas.pieces[0] = zmWith(p, 7, m.canvas, s, { pct: 2, cx: 0.3, cy: 0.6 }); xf(m, "push", W, H)`, frames: [185, 190, 197] },
];

module.exports = { CASES, page };
