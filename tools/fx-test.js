const path = require("path");
const assert = require("assert");
const em = require(path.join(__dirname, "..", "ui", "editmodel.js"));
globalThis.t = globalThis.t || ((s, v) => (v ? String(s).replace(/\{(\w+)\}/g, (_, k) => v[k]) : s));
Object.assign(globalThis, em);
const xf = require(path.join(__dirname, "..", "ui", "transitions.js"));
const vel = require(path.join(__dirname, "..", "ui", "velocity.js"));
let n = 0;
const ok = (c, what) => { assert(c, what); n++; };

{
  const m = em.emNew(20, []);
  ok(em.emSetPieceVel(m, 0, [{ t: 5, s: 1 }, { t: 10, s: 4 }]), "a curve is set");
  ok(Math.abs(m.duration - (5 + (5 * Math.log(4)) / 3 + 2.5)) < 1e-6, "the clip is as long as the curve takes");
  for (const x of [0, 2, 5, 6, 7, 7.3, 8, 9.8]) ok(Math.abs(em.emFromSrc(m, em.emToSrc(m, x)) - x) < 1e-6, `timeline ${x} maps there and back`);
  ok(Math.abs(em.emToSrc(m, 6) - (5 + (Math.exp(0.6) - 1) / 0.6)) < 0.01, "the steps follow the curve");
  const o = em.emToOpts(m);
  ok(Math.abs(o.segments.reduce((a, g) => a + (g.end - g.start) / (g.speed || 1), 0) - m.duration) < 1e-4, "the export's ranges add up to the clip's length");
  for (let i = 1; i < o.segments.length; i++) ok(Math.abs(o.segments[i].start - o.segments[i - 1].end) < 2e-6, "the export's ranges touch");
  const before = [6, 7, 7.2].map((x) => em.emToSrc(m, x)), d0 = m.duration;
  em.emSnapshot(m);
  ok(em.emSplitAt(m, 6.5) !== false, "split inside the ramp");
  ok(Math.abs(m.duration - d0) < 1e-6 && em.emParts(m).length === 2, "a split keeps the length");
  [6, 7, 7.2].forEach((x, i) => ok(Math.abs(em.emToSrc(m, x) - before[i]) < 5e-3, "a split keeps what is shown when"));
  ok(em.emUndo(m) && Math.abs(m.duration - d0) < 1e-9 && em.emParts(m).length <= 1, "undo takes the split back");
  ok(em.emSetPieceVel(m, 0, null) && !m.parts?.[0]?.vel, "the curve comes off");
}
{
  const m = em.emNew(20, []);
  em.emSetPieceVel(m, 0, [{ t: 2, s: 0.5 }, { t: 6, s: 3 }, { t: 12, s: 1 }]);
  const d = m.duration, r = em.emTrimPiece(m, 0, "end", d - 2);
  ok(r && Math.abs(m.duration - (d - 2)) < 1e-6, "the end lands where it was pulled");
  const p = em.emPieceList(m)[0], st = em.emVelSteps(p.src, p.flen, p.vel), L = st[st.length - 1].at + st[st.length - 1].len;
  ok(Math.abs(L - p.len) < 1e-6, "its length is still the curve's");
  ok(em.emStateOk(JSON.parse(JSON.stringify(em.emStateSave(m))), 20, []), "a saved edit with a curve loads");
}
for (const [key] of vel.VEL_PRESETS) {
  const ks = vel.velPresetKeys(key, 3, 5, 4.9);
  ok(ks && ks.every((k, i) => k.t >= 3 && k.t <= 5 && (i === 0 || k.t > ks[i - 1].t)), `preset ${key}`);
}
{
  const m = em.emNew(20, []);
  em.emSplitAt(m, 8);
  em.emSplitAt(m, 14);
  em.emRemovePiece(m, 1, false);
  ok(xf.xfCuts(m).length === 1 && Math.abs(xf.xfCuts(m)[0].at - 8) < 1e-9, "one cut between two clips");
  const it = xf.xfAdd(m, 0, 0.5, { path: "clip.mp4", duration: 20, width: 1920, height: 1080 });
  ok(it && it.xf && it.from === 8 && it.to === 8.5 && it.off === 8 && it.fout === 0.5, "the item shows the first clip going on, fading out");
  ok(Math.abs(m.duration - 14) < 1e-9, "footage after the cut: nothing gets shorter");
  ok(xf.xfAdd(m, 0, 1, { path: "clip.mp4", duration: 20 }) && xf.xfItems(m).length === 1, "a second one at the same cut replaces the first");
}
{
  const m = em.emNew(20, []);
  em.emSplitAt(m, 10);
  em.emMovePart ? em.emMovePart(m, 1, 0) : null;
  const L = em.emPieceList(m);
  if (L[0].src > 5) {
    const it = xf.xfAdd(m, 0, 0.5, { path: "clip.mp4", duration: 20 });
    ok(it && Math.abs(m.duration - 19.5) < 1e-6 && Math.abs(it.off - 19.5) < 1e-6 && Math.abs(it.from - 9.5) < 1e-6, "no footage left: the clips overlap by the fade");
  }
}
{
  const two = () => { const m = em.emNew(20, []); em.emSplitAt(m, 8); em.emSplitAt(m, 14); em.emRemovePiece(m, 1, false); return m; };
  const clip = { path: "clip.mp4", duration: 20, width: 1920, height: 1080 };
  const near = (a, b) => Math.abs(a - b) < 1e-6;
  for (const K of xf.XF_KINDS) {
    const m = two(), first = xf.xfAdd(m, 0, 0.5, clip, null, K.k, "right");
    ok(first, `${K.k}: added`);
    const g = xf.xfGroups(m);
    ok(g.length === 1 && g[0].kind === K.k && near(g[0].at, 8) && near(g[0].len, 0.5), `${K.k}: one transition on the cut`);
    ok(g[0].items.every((o) => o.xf && o.xg === g[0].g && o.xk === K.k), `${K.k}: its items share the group`);
    ok(near(m.duration, 14), `${K.k}: the clips keep their length (footage after the cut)`);
    for (const o of g[0].items) ok(o.to > o.from && o.from >= 0 && (o.kind === "video" || o.kind === "color"), `${K.k}: a valid ${o.kind} item`);
    if (K.mid) ok(near(g[0].from, K.k === "flash" ? 8 - 0.1 : 7.75) && g[0].to <= 8.5 + 1e-6, `${K.k}: across the cut`);
    else ok(near(g[0].from, 8) && near(g[0].to, 8.5), `${K.k}: after the cut`);
    if (K.k === "push" || K.k === "slide") {
      const A = g[0].items.find((o) => near(o.off, 8));
      ok(A && A.keys.length === 2 && A.keys[1].dx === 1 && A.keys[1].dy === 0, `${K.k}: the first clip moves right, out of the picture`);
      if (K.k === "push") { const B = g[0].items.find((o) => near(o.off, 14)); ok(B && B.keys[0].dx === -1 && B.keys[1].dx === 0, "push: the second clip comes in from the left"); }
      ok(g[0].dir === "right", `${K.k}: remembers its way`);
    }
    if (K.k === "zoom") {
      const [A, B] = [g[0].items.find((o) => o.to <= 8 + 1e-6), g[0].items.find((o) => o.from >= 8 - 1e-6)];
      ok(A && B && near(A.off, 7.75) && near(B.off, 14) && A.keys[0].sx === 1 && A.keys[2].sx > 1 && B.keys[0].sx > 1 && B.keys[2].sx === 1, "zoom: in on the first clip's end, out on the second's start");
    }
    ok(xf.xfAdd(m, 0, 0.5, clip, null, K.k === "fade" ? "black" : "fade") && xf.xfGroups(m).length === 1, `${K.k}: replaced by another`);
    ok(xf.xfRemoveAt(m, 8) && xf.xfItems(m).length === 0, `${K.k}: removed with all its items`);
  }
  {
    const m = em.emNew(20, []);
    em.emSplitAt(m, 10);
    if (em.emMovePart) em.emMovePart(m, 1, 0);
    if (em.emPieceList(m)[0].src > 5) {
      ok(xf.xfAdd(m, 0, 0.6, clip, null, "black") && near(m.duration, 20), "dip to black: nothing shortened");
      ok(xf.xfAdd(m, 0, 0.6, clip, null, "zoom") && near(m.duration, 20), "zoom: nothing shortened (it uses footage before the cut)");
      ok(xf.xfAdd(m, 0, 0.5, clip, null, "push") && near(m.duration, 19.5), "push: the clips overlap by its length");
    }
  }
  if (em.emInsertFreeze) {
    const m = two();
    const fr = em.emInsertFreeze(m, 8);
    if (fr !== false && fr !== null) {
      const L = em.emPieceList(m), fi = L.findIndex((p) => p.freeze);
      if (fi > 0) {
        ok(!xf.xfCuts(m, "fade").some((c) => c.i === fi), "no crossfade out of a freeze frame");
        ok(xf.xfCuts(m, "black").some((c) => c.i === fi), "a dip out of a freeze frame is fine");
        ok(xf.xfAdd(m, fi, 0.5, clip, null, "push") === null, "push refuses a freeze frame");
      }
    }
  }
  {
    const m = em.emNew(4, []);
    em.emSplitAt(m, 0.15);
    const before = JSON.stringify(m.overlays);
    ok(xf.xfAdd(m, 0, 1, clip, null, "push") === null && JSON.stringify(m.overlays) === before, "a clip too short refuses a push");
  }
  {
    const m = two();
    m.overlays = [{ id: "old", kind: "video", from: 8, to: 8.5, xf: true, fout: 0.5, path: "clip.mp4", off: 8 }];
    ok(xf.xfGroupAt(m, 8)?.kind === "fade" && xf.xfRemoveAt(m, 8) && !m.overlays.length, "an old crossfade is a fade on its cut");
  }
}
if (em.emVelClean) {
  ok(em.emVelClean([{ t: 0, s: 1 }, { t: 5, s: 1 }]) === null, "two points at one speed: no curve");
  ok((em.emVelClean([{ t: 0, s: 1 }, { t: 2, s: 1 }, { t: 5, s: 1 }]) || []).length === 3, "three points at one speed stay");
}
if (em.emSetPieceFade) {
  const m = em.emNew(20, []);
  ok(em.emSetPieceFade(m, 0, "in", 2) && em.emSetPieceFade(m, 0, "out", 4), "fades set on the clip");
  ok(Math.abs(em.emPieceFadeAt(m, 1) - 0.5) < 1e-9 && em.emPieceFadeAt(m, 10) === 1 && Math.abs(em.emPieceFadeAt(m, 19) - 0.25) < 1e-9, "half there half way in, a quarter there near the end");
  em.emSplitAt(m, 10);
  const L = em.emPieceList(m);
  ok(L[0].fin === 2 && !L[0].fout && !L[1].fin && L[1].fout === 4, "after a split each fade stays with its end");
  const cf = em.emToOpts(m).clip_fades;
  ok(cf.length === 2 && cf[0].from === 0 && cf[0].to === 10 && cf[0].fade_in === 2 && cf[1].fade_out === 4, "the export gets them on output seconds");
  em.emSetPieceFade(m, 0, "out", 9.5);
  ok(Math.abs(em.emPieceList(m)[0].fin - 0.5) < 1e-9, "a longer fade out shortens the fade in: together they fit the clip");
  const f = em.emFadePair(3, 3, 4);
  ok(Math.abs(f.fi - 2) < 1e-9 && Math.abs(f.fo - 2) < 1e-9, "fades longer than the clip shrink alike");
}

{
  globalThis.t = globalThis.t || ((x) => x);
  const ov = require(path.join(__dirname, "..", "ui", "overlays.js"));
  Object.assign(globalThis, ov);
  const fx = require(path.join(__dirname, "..", "ui", "fx.js"));
  Object.assign(globalThis, fx);
  const g = fx.fxNewGlow("kill", 2);
  ok(g.kind === "color" && g.glow > 0 && g.color === "#ff2b3a" && g.fin > 0 && g.fout > 0 && g.to > g.from, "a new glow is a faded color block with a glow size");
  ok(ov.ovIsGlow(g) && !ov.ovIsGlow({ kind: "color", color: "#fff" }), "a plain color block is not a glow");
  const n = ov.ovNorm(g);
  ok(n.glow === g.glow && n.preset === "kill" && n.opacity === g.opacity && n.fin === g.fin, "a glow survives being made safe (project load, undo)");
  ok(ov.ovNorm({ ...g, glow: 9 }).glow === ov.OV_GLOW_LIM[1] && !("glow" in ov.ovNorm({ ...g, glow: 0 })), "its size is kept in range; 0 is a plain block");
  ok(fx.fxNewGlow("x", 0, "#12ABef").color === "#12abef" && fx.fxNewGlow("x", 0, "#12ABef").preset === "custom", "a picked color, kept as lower case");
  const A = (x, y) => ov.ovGlowAlpha(x, y, 16 / 9, 0.22);
  ok(A(0, 0.5) > 0.95 && A(1, 0.5) > 0.95 && A(0.5, 0) > 0.95 && A(0.5, 1) > 0.95, "full at every edge");
  ok(A(0.5, 0.5) === 0, "clear in the middle");
  ok(Math.abs(A(0.05, 0.5) - A(0.95, 0.5)) < 1e-12 && Math.abs(A(0.5, 0.05) - A(0.5, 0.95)) < 1e-12, "mirrored left / right and top / bottom");
  ok(A(0.05, 0.05) >= A(0.05, 0.5) - 1e-12, "a corner gets both edges");
  let prev = 2;
  for (let x = 0; x <= 0.5; x += 0.01) { const a = A(x, 0.5); ok(a <= prev + 1e-12, "fades evenly inward"); prev = a; }
  ok(fx.fxGlowAt(g, 1.9) === 0 && fx.fxGlowAt(g, 2.7) === 0, "nothing outside its time");
  ok(Math.abs(fx.fxGlowAt(g, 2 + g.fin / 2) - g.opacity / 2) < 1e-9, "half way through its flash in: half its strength");
  ok(Math.abs(fx.fxGlowAt(g, 2.1) - g.opacity) < 1e-9 || fx.fxGlowAt(g, 2.1) <= g.opacity, "at most its strength");
  ok(Math.abs(fx.fxGlowAt(g, g.to - g.fout / 2) - g.opacity / 2) < 1e-9, "half way through its fade away: half its strength");
  const m = em.emNew(10, []);
  m.overlays = [g];
  const grp = ov.ovGroups(m);
  ok(grp.length === 1 && grp[0].light === true && grp[0].fade.fade_in === g.fin && grp[0].fade.fade_out === g.fout && grp[0].from === 2, "the export fades its picture over the same seconds");
  m.overlays = [{ id: "t1", kind: "text", from: 2, to: 3, text: "hi", x: 0.1, y: 0.1, size: 0.05, color: "#fff", outline: true }, g];
  ok(ov.ovGroups(m)[0].light && !ov.ovGroups(m)[1].light, "a glow goes under the other items (as the preview's glow canvas)");
  m.overlays = [g];
  m.speed = 2;
  const g2 = ov.ovGroups(m)[0];
  ok(Math.abs(g2.from - 1) < 1e-9 && Math.abs(g2.fade.fade_out - g.fout / 2) < 1e-4, "at double speed, it comes and goes twice as fast, as in the preview");
  const b = fx.fxNewBlinks(5, { ...g, opacity: 0.8, glow: 0.3 });
  ok(b.length === 2 && b[1].from >= b[0].to && b.every((x) => x.opacity === 0.8 && x.glow === 0.3 && x.color === g.color), "a double blink is two glows in a row with the same look");
  ok(em.emOverlayOk(n), "the edit model keeps it (a project with a glow reopens)");
}
{
  Object.assign(globalThis, require(path.join(__dirname, "..", "ui", "keyframes.js")));
  const fx = require(path.join(__dirname, "..", "ui", "fx.js"));
  const old = fx.fxAdjustNorm({ id: "a1", kind: "adjust", from: 0, to: 4, b: 0.1, c: 0, s: 0, keys: [{ t: 0, b: 0, c: 0, s: 0 }, { t: 4, b: 0.2, c: 0, s: 0 }] });
  ok(old.g === 0 && old.w === 0 && old.keys.every((k) => k.g === 0 && k.w === 0), "a color adjustment saved before gamma and temperature reads them as 0");
  const o = fx.fxAdjustNorm({ id: "a2", kind: "adjust", from: 0, to: 4, keys: [{ t: 0, g: 0, w: -1 }, { t: 4, g: 1, w: 1 }] });
  const mid = fx.fxAdjustValues(o, 2);
  ok(Math.abs(mid.g - 0.5) < 1e-9 && Math.abs(mid.w) < 1e-9, "gamma and temperature move between their keyframes");
  const m = em.emNew(10, []);
  m.overlays = [o];
  const mix = fx.fxAdjustMix(m, 4);
  ok(Math.abs(mix.gamma - 2) < 1e-9 && Math.abs(mix.temp - 1) < 1e-9 && mix.slope === 1, "the preview gets gamma as a factor and the temperature as it is");
  const track = fx.fxExportOpts(m).adjusts[0].track;
  ok(track.length === 2 && track[0].w === -1 && track[1].g === 2 && track[1].w === 1, "the export gets both along the track");
  m.overlays = [fx.fxAdjustNorm({ id: "a3", kind: "adjust", from: 0, to: 4, w: 0.4 })];
  ok(fx.fxExportOpts(m).adjusts?.[0].track[0].w === 0.4, "a temperature alone is exported");
}
console.log(`fx-test: ${n} checks passed`);
