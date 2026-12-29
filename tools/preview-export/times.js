const path = require("path");
const { ROOT, run, ffmpeg, once, frameNumberClip } = require("./common");
const ui = (f) => require(path.join(ROOT, "ui", f));
globalThis.t = (s) => s;
const em = ui("editmodel.js");
Object.assign(globalThis, em, ui("keyframes.js"), ui("fx.js"), ui("velocity.js"), ui("media.js"), ui("transitions.js"));

const FPS = 60, OUT = { codec: "h264", encoder: "cpu", rate: "quality", quality: "high" };
const EDITS = {
  "speed 1.5 on the whole edit": (m) => { m.speed = 1.5; },
  "a piece at 0.5x and one at 3x": (m) => { em.emSplitAt(m, 4); em.emSplitAt(m, 8); em.emSetPieceSpeed(m, 0, 0.5); em.emSetPieceSpeed(m, 1, 3); },
  "a freeze, a gap and a cut": (m) => { em.emInsertFreeze(m, 3, 1, "f"); em.emInsertGap(m, 8, 1, "g"); em.emSplitAt(m, 10); em.emSplitAt(m, 12); em.emRemovePiece(m, em.emPieceAt(m, 11), false); },
  ...Object.fromEntries(VEL_PRESETS.map(([k]) => [`velocity: ${k}`, (m) => { em.emSplitAt(m, 6); em.emRemovePiece(m, 1, false); em.emSetPieceVel(m, 0, velPresetKeys(k, 0, 6, 3)); }])),
  "velocity: 0.25x to 4x": (m) => { em.emSetPieceVel(m, 0, [{ t: 0, s: 0.25 }, { t: 2, s: 4 }, { t: 3, s: 0.25 }, { t: 6, s: 4 }, { t: 20, s: 4 }]); },
  "velocity: on a piece, the whole at 1.25x": (m) => { em.emSplitAt(m, 5); em.emSetPieceVel(m, 0, velPresetKeys("hit", 0, 5, 2)); m.speed = 1.25; },
};
const model = (make, tracks = []) => { const m = em.emNew(20, tracks); make(m); return m; };
const optsOf = (m) => ({ ...em.emToOpts(m), audio: [], tracks: [], out: OUT });
const timesOf = (file) => run("ffprobe", ["-v", "error", "-select_streams", "v", "-show_entries", "frame=pts_time", "-of", "csv=p=0", file], { encoding: "utf8" }).trim().split("\n").map(parseFloat);
const grey = (file, w) => {
  const raw = run("ffmpeg", ["-loglevel", "error", "-i", file, "-fps_mode", "passthrough", "-vf", `scale=${w}:1:flags=area,format=yuv444p`, "-f", "rawvideo", "-"]);
  return raw.filter((_, i) => i % (3 * w) < w).map((y) => Math.max(0, Math.min(255, ((y - 16) * 255) / 219)));
};

function sourceFrames(name, make, tool, work) {
  const m = model(make), file = tool.export(frameNumberClip(work), optsOf(m), path.join(work, "times.mp4"));
  const at = timesOf(file), bars = grey(file, 12);
  let n = 0, worst = 0, where = 0, over = 0;
  at.forEach((out, i) => {
    const tl = em.emOutToSrc(m, out * (m.speed || 1) + 1e-4);
    if (tl >= m.duration - 0.05 || em.emGapAt(m, tl) >= 0) return;
    const shown = bars.subarray(i * 12, i * 12 + 12).reduce((a, x, k) => a + (x > 127 ? 1 << k : 0), 0);
    const srcAt = (tl) => (em.emFreezeAt(m, tl) ? em.emFreezeSrc(m, tl) : null) ?? em.emToSrc(m, tl), step = (m.speed || 1) / FPS;
    const src = srcAt(tl), near = [tl - step, tl + step].map((x) => Math.abs(srcAt(Math.min(m.duration, Math.max(0, x))) - src) * FPS).filter((x) => x < 5);
    const off = shown + 0.5 - src * FPS, oneExportFrame = Math.max(1, ...near) + 0.6;
    n++;
    if (Math.abs(off) > Math.abs(worst)) { worst = off; where = out; }
    if (Math.abs(off) > oneExportFrame) over++;
  });
  const length = at[at.length - 1] + 1 / FPS, want = em.emResultDuration(m), short = Math.abs(length - want) * FPS;
  const ok = n > 30 && !over && short <= 2.5;
  return { name, state: ok ? "ok" : "FAIL", what: ok ? `${n} frames, ${worst.toFixed(1)} source frames off at most` : `${over} of ${n} frames show another moment (${worst.toFixed(1)} source frames off at ${where.toFixed(2)} s), ${length.toFixed(3)} s long, the preview ${want.toFixed(3)} s` };
}

function fadeSteps(name, tool, work) {
  const black = once(path.join(work, "black60.mp4"), (f) => ffmpeg("-f", "lavfi", "-i", "color=black:s=640x360:r=60:d=3", "-c:v", "libx264", "-pix_fmt", "yuv420p", f));
  const png = once(path.join(work, "white.png"), (f) => ffmpeg("-f", "lavfi", "-i", "color=white:s=640x360", "-frames:v", "1", f));
  const flash = { from: 0.93, to: 1.28, fin: 0.07, fout: 0.28 };
  const file = tool.export(black, { segments: [{ start: 0, end: 2 }], out: OUT, overlays: [{ png, from: flash.from, to: flash.to, fade_in: flash.fin, fade_out: flash.fout }] }, path.join(work, "times.mp4"));
  const light = grey(file, 1);
  let worst = 0, where = 0, n = 0;
  timesOf(file).forEach((at, i) => {
    if (at < flash.from + 0.002 || at > flash.to - 0.002) return;
    const off = Math.abs(light[i] - 255 * fxFadeAlpha(flash, at));
    n++;
    if (off > worst) { worst = off; where = at; }
  });
  const ok = n > 15 && worst <= 8;
  return { name, state: ok ? "ok" : "FAIL", what: `${n} frames, ${worst.toFixed(0)} of 255 off at most (at ${where.toFixed(3)} s)` };
}

function crossfadeSpeed(name, tool, work) {
  const clip = frameNumberClip(work), m = model((m) => {
    em.emSplitAt(m, 4);
    em.emSplitAt(m, 12);
    em.emRemovePiece(m, 1, false);
    em.emSetPieceSpeed(m, 0, 2);
    xfAdd(m, 0, 0.5, { path: clip, duration: 20, width: 192, height: 64 }, null, "fade");
  });
  const o = m.overlays[0], look = xfLook(m, o, o.from, { w: 192, h: 64 }), end = em.emParts(m)[0].src + em.emFootLen(m.parts[0]);
  const file = tool.export(clip, { ...optsOf(m), overlays: medExportEntries(m, o, null, look) }, path.join(work, "times.mp4")), bars = grey(file, 12);
  let n = 0, preview = 0, exported = 0;
  timesOf(file).forEach((at, i) => {
    if (at < o.from || at > o.from + 0.2) return;
    const src = end + (at - o.from) * 2, shown = bars.subarray(i * 12, i * 12 + 12).reduce((a, x, k) => a + (x > 127 ? 1 << k : 0), 0);
    n++;
    preview = Math.max(preview, Math.abs(medTimeAt({ ...o, look }, at) - src) * FPS);
    exported = Math.max(exported, Math.abs(shown + 0.5 - src * FPS));
  });
  const ok = n > 8 && preview < 1 && exported < 3;
  return { name, state: ok ? "ok" : "FAIL", what: `${n} frames, source frames off at most: preview ${preview.toFixed(1)}, export ${exported.toFixed(1)}` };
}

function times({ tool, work, wanted }) {
  const rows = Object.entries(EDITS).filter(([name]) => wanted(name)).map(([name, make]) => sourceFrames(name, make, tool, work));
  const flash = "fade: a 0.35 s flash at 60 fps";
  if (wanted(flash)) rows.push(fadeSteps(flash, tool, work));
  const fast = "transition: a crossfade out of a clip at 2x speed";
  if (wanted(fast)) rows.push(crossfadeSpeed(fast, tool, work));
  return rows;
}

module.exports = { times, EDITS, OUT, model };
