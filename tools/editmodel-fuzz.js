"use strict";
// Usage: node tools/editmodel-fuzz.js [runs = 2000] [seed = 7] [editmodel.js]
const em = require(process.argv[4] ? require("path").resolve(process.argv[4]) : require("path").join(__dirname, "..", "ui", "editmodel.js"));
let seed = +process.argv[3] || 7;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const sorted = (o) => (Array.isArray(o) ? o.map(sorted) : o && typeof o === "object" ? Object.fromEntries(Object.keys(o).sort().map((k) => [k, sorted(o[k])])) : o);
const pick = (a) => a[Math.floor(rnd() * a.length)];
const tracks = [{ index: 0, title: "Mix" }, { index: 1, title: "Desktop" }, { index: 2, title: "Microphone" }];
function finite(o, path = "") {
  if (typeof o === "number") { if (!Number.isFinite(o)) throw new Error("not finite at " + path); return; }
  if (o && typeof o === "object") for (const k of Object.keys(o)) { if (k === "undo" || k === "redo") continue; finite(o[k], path + "." + k); }
}
function check(m, what) {
  const n = m.cuts.length + 1;
  const bad = (s) => { throw new Error(what + ": " + s); };
  if (m.removed.length !== n) bad("removed " + m.removed.length + " vs " + n);
  if (m.colors.length !== n) bad("colors len");
  if (m.blank.length !== n) bad("blank len");
  for (const r of m.audio) if (r.gains.length !== n) bad("gains len row " + r.id);
  for (let i = 0; i < m.cuts.length; i++) { const c = m.cuts[i]; if (!(c > 0 && c < m.duration)) bad("cut out of range " + c + " dur " + m.duration); if (i && !(c > m.cuts[i - 1])) bad("cuts unsorted"); }
  if (m.parts) { const s = m.parts.reduce((a, p) => a + p.len, 0); if (Math.abs(s - m.duration) > 1e-6) bad("parts sum " + s + " vs " + m.duration);
    for (const p of m.parts) { if (!(p.len > 0)) bad("part len " + p.len); if (!p.gap && p.len < em.EM_MIN_SEG - 1e-3) bad("short piece " + p.len); if (!p.gap && (p.src < -1e-6 || p.src + em.emFootLen(p) > (m.source ?? 1e9) + 1e-4)) bad("footage outside source: src " + p.src + " flen " + em.emFootLen(p) + " source " + m.source); } }
  if (m.parts) { let at = 0; const B = []; for (const p of m.parts) { at += p.len; B.push(at); } B.pop(); for (const b of B) if (!m.cuts.some((c) => Math.abs(c - b) < 1e-6)) bad("part border " + b + " is not a cut " + JSON.stringify(m.cuts)); if (m.cuts.length !== B.length) bad("cuts " + m.cuts.length + " vs borders " + B.length); }
  for (const r of m.audio) if (r.kind === "file") { if (!(r.length > 0)) bad("audio clip length " + r.length); if (r.offset < -1e-9) bad("audio clip before 0"); if (r.trimStart < -1e-6) bad("audio clip trimStart " + r.trimStart); if (r.trimStart + r.length > r.fileDuration + 1e-6) bad("audio clip past its file: " + (r.trimStart + r.length) + " of " + r.fileDuration); }
  finite(m, "m");
  const o = em.emToOpts(m); finite(o, "opts");
  const mk = m.marks || [];
  for (let i = 0; i < mk.length; i++) { if (!(Number.isFinite(mk[i]) && mk[i] >= 0)) bad("marker " + mk[i]); if (i && !(mk[i] - mk[i - 1] >= 0.05 - 1e-6)) bad("markers unsorted or too close " + JSON.stringify(mk)); }
  if (m.markNames !== undefined && (!Array.isArray(m.markNames) || m.markNames.length !== mk.length || !m.markNames.some((x) => x))) bad("markNames out of step " + JSON.stringify(m.markNames));
  if (m.parts) for (const p of m.parts) if (p.freeze) {
    if (p.gap || p.speed || p.vel || p.noSound) bad("freeze with clip fields " + JSON.stringify(p));
    if (em.emFootLen(p) !== 0) bad("freeze shows footage");
    if (!(p.src >= -1e-9 && p.src <= (m.source ?? 1e9) + 1e-6)) bad("freeze frame outside source " + p.src);
    if (p.len > em.EM_FREEZE_MAX + 1e-9) bad("freeze too long " + p.len);
  }
  const fz = m.parts ? em.emParts(m).filter((p) => p.freeze) : [];
  const stills = o.segments.filter((x) => x.still !== undefined);
  if (stills.length !== fz.length) bad("stills " + stills.length + " vs freezes " + fz.length);
  fz.forEach((p, k) => { if (Math.abs(stills[k].still - p.src) > 1e-5 || Math.abs(stills[k].gap - p.len) > 2e-3) bad("still " + JSON.stringify(stills[k]) + " vs freeze " + p.src + "/" + p.len); if (!em.emFreezeAt(m, p.at + p.len / 2)) bad("emFreezeAt misses a freeze"); });
  if (m.parts) {
    let tl = 0;
    for (const x of o.segments) tl += x.gap !== undefined ? x.gap : (x.end - x.start) / (x.speed || 1);
    if (Math.abs(tl - m.duration) > 0.002 * (o.segments.length + 1)) bad("export timeline " + tl + " vs row " + m.duration);
  }
  const st = em.emStateSave(m, []); if (!em.emStateOk(st)) bad("state not ok");
  const d = em.emResultDuration(m); if (!(d > 0)) bad("result duration " + d);
}
let fails = 0, steps = 0;
for (let run = 0; run < (+process.argv[2] || 2000); run++) {
  const start = seed;
  const m = em.emNew(20 + Math.floor(rnd() * 100), tracks);
  if (rnd() < 0.5) { const D = m.duration; em.emSetParts(m, [D / 3, D * 2 / 3], ["A", "B", "C"]); }
  { const n = Math.floor(rnd() * 7); for (let k = 0; k < n; k++) em.emAddMark(m, rnd() * m.duration * 1.1, rnd() < 0.3 ? "beat " + k : ""); }
  const log = [];
  try {
    check(m, "new");
    for (let s = 0; s < 60; s++) {
      const L = em.emPieceList(m), i = Math.floor(rnd() * L.length), t = rnd() * m.duration;
      const before = em.emState(m), marks0 = JSON.stringify([m.marks || [], m.markNames || null]);
      em.emSnapshot(m);
      const op = pick(["mAdd", "mMove", "mRename", "mDel", "freeze", "freeze", "freezeLen", "split", "split", "remove", "removeGap", "trimS", "trimE", "speed", "move", "gap", "closeAll", "gapLen", "undo", "redo", "color", "gain", "file", "vel", "fade", "place", "lift", "aSplit", "aTrimS", "aTrimE", "aMove", "aRemove", "ovAdd", "ovMove", "ovMove"]);
      let did;
      const mi = Math.floor(rnd() * ((m.marks || []).length || 1));
      if (op === "mAdd") did = em.emAddMark(m, rnd() * m.duration * 1.1, rnd() < 0.3 ? "drop" : "") >= 0;
      else if (op === "mMove") did = em.emMoveMark(m, mi, rnd() * m.duration) >= 0;
      else if (op === "mRename") did = em.emRenameMark(m, mi, pick(["", "kick", "snare  ", "x".repeat(100)]));
      else if (op === "mDel") did = em.emRemoveMark(m, mi);
      else if (op === "freeze") did = em.emInsertFreeze(m, rnd() < 0.15 ? m.duration : t, rnd() < 0.5 ? undefined : rnd() * 5) >= 0;
      else if (op === "freezeLen") did = em.emSetFreezeLen(m, i, rnd() * 6);
      else if (op === "split") did = em.emSplitAt(m, t);
      else if (op === "remove") did = em.emRemovePiece(m, i, false);
      else if (op === "removeGap") did = em.emRemovePiece(m, i, true);
      else if (op === "trimS") did = em.emTrimPiece(m, i, "start", L[i].at + (rnd() - 0.4) * L[i].len);
      else if (op === "trimE") did = em.emTrimPiece(m, i, "end", L[i].at + L[i].len + (rnd() - 0.6) * L[i].len);
      else if (op === "speed") did = em.emSetPieceSpeed(m, i, pick([0.25, 0.5, 1, 1.5, 2, 4, 0.33]));
      else if (op === "move") did = m.parts && em.emMovePart(m, i, Math.floor(rnd() * L.length));
      else if (op === "gap") did = em.emInsertGap(m, t, 0.05 + rnd() * 3);
      else if (op === "closeAll") did = em.emCloseGaps(m);
      else if (op === "gapLen") did = em.emSetGapLen(m, i, rnd() * 4);
      else if (op === "undo") { m.undo.pop(); did = em.emUndo(m); }
      else if (op === "redo") { m.undo.pop(); did = em.emRedo(m); }
      else if (op === "color") did = em.emSetColor(m, [Math.floor(rnd() * (m.cuts.length + 1))], { brightness: 0.5 + rnd() });
      else if (op === "gain") did = em.emSetGain(m, pick(m.audio.filter((r) => r.kind === "track")).id, Math.floor(rnd() * (m.cuts.length + 1)), rnd() * 2);
      else if (op === "file") did = !!em.emAddFile(m, { path: "/x/song.wav", title: "song", duration: 5 + rnd() * 50 }, t);
      else if (op === "vel") did = em.emSetPieceVel(m, i, [{ t: L[i].src, s: pick([0.5, 1, 2]) }, { t: L[i].src + L[i].flen, s: pick([0.5, 1, 3]) }]);
      else if (op === "fade") did = em.emSetPieceFade(m, i, pick(["in", "out"]), rnd() * 3);
      else if (op === "place") did = m.parts && em.emPlacePart(m, i, t);
      else if (op === "lift") did = em.emLiftSeg(m, Math.floor(rnd() * (m.cuts.length + 1)));
      else if (op === "ovAdd") { const f = rnd() * m.duration; m.overlays.push({ id: "o" + s + "_" + run, kind: pick(["color", "text", "shake"]), from: f, to: f + 0.2 + rnd() * 4, ...(rnd() < 0.4 ? { keys: [{ t: f + 0.1 }] } : {}) }); did = true; }
      else if (op === "ovMove") {
        const ids = m.overlays.filter(() => rnd() < 0.6).map((o) => o.id), cap = rnd() < 0.5 ? m.duration : Infinity;
        const was = m.overlays.map((o) => ({ id: o.id, from: o.from, to: o.to, k: o.keys ? o.keys.map((q) => q.t) : null }));
        const dt = em.emMoveOverlays(m, ids, (rnd() - 0.5) * m.duration, cap);
        did = dt !== 0;
        for (const w of was) {
          const o = m.overlays.find((x) => x.id === w.id), d = ids.includes(w.id) ? dt : 0;
          if (Math.abs(o.from - w.from - d) > 1e-6 || Math.abs(o.to - w.to - d) > 1e-6) throw new Error("ovMove moved " + w.id + " by " + (o.from - w.from) + " not " + d);
          if (w.k && o.keys.some((q, i) => Math.abs(q.t - w.k[i] - d) > 1e-6)) throw new Error("ovMove keys off");
          if (ids.includes(w.id) && o.from < -1e-9) throw new Error("ovMove before 0");
          if (ids.includes(w.id) && Number.isFinite(cap) && dt > 0 && o.from > Math.max(cap, w.from) + 1e-6) throw new Error("ovMove past cap");
        }
      }
      else if (op.startsWith("a")) {
        const F = em.emClipList(m), c = F.length ? pick(F) : null;
        if (!c) did = false;
        else if (op === "aSplit") did = em.emSplitClip(m, c.id, c.at + rnd() * c.len);
        else if (op === "aTrimS") did = !!em.emTrimClip(m, c.id, "start", c.at + (rnd() - 0.5) * c.len);
        else if (op === "aTrimE") did = !!em.emTrimClip(m, c.id, "end", c.at + c.len + (rnd() - 0.5) * c.len);
        else if (op === "aMove") did = em.emMoveClip(m, c.id, { at: rnd() * m.duration * 1.2, ...(rnd() < 0.3 ? { lane: "new" } : {}) });
        else if (op === "aRemove") did = em.emRemoveClip(m, c.id);
      }
      log.push(op + (did ? "+" : "-"));
      steps++;
      check(m, "after " + op);
      if (!op.startsWith("m") && op !== "undo" && op !== "redo" && JSON.stringify([m.marks || [], m.markNames || null]) !== marks0) throw new Error(op + " moved the markers: " + marks0 + " => " + JSON.stringify([m.marks, m.markNames]));
      {
        const st = JSON.parse(JSON.stringify(em.emStateSave(m, [])));
        const f = em.emNew(Number.isFinite(m.source) ? m.source : m.duration, tracks);
        if (!em.emStateLoad(f, st)) throw new Error("the saved edit of " + op + " does not load");
        const plain = (o) => { const P = o.parts; if (P && P.length === 1 && Object.keys(P[0]).sort().join() === "len,src,title" && P[0].src === 0) delete o.parts; for (const p of o.parts || []) if (p.speed === 1) delete p.speed; return o; };
        const a = plain(JSON.parse(em.emState(m))), b = plain(JSON.parse(em.emState(f)));
        const ks = Object.keys({ ...a, ...b }).filter((k) => JSON.stringify(sorted(a[k])) !== JSON.stringify(sorted(b[k])));
        if (ks.length) throw new Error("after " + op + " the saved edit loads differently in " + ks.map((k) => { const x = JSON.stringify(sorted(a[k])) ?? "(none)", y = JSON.stringify(sorted(b[k])) ?? "(none)"; let i = 0; while (i < x.length && x[i] === y[i]) i++; return k + " at " + i + ": " + x.slice(Math.max(0, i - 120), i + 120) + " => " + y.slice(Math.max(0, i - 120), i + 120); }).join(" | "));
        check(f, "loaded after " + op);
      }
      if (op !== "undo" && op !== "redo" && em.emState(m) !== before) {
        const after = em.emState(m), u = m.undo.slice(), r = m.redo.slice();
        const c = JSON.parse(JSON.stringify(m));
        Object.setPrototypeOf(c, Object.getPrototypeOf(m));
        em.emUndo(c);
        if (em.emState(c) !== before) throw new Error("undo of " + op + " did not give the state back");
        em.emRedo(c);
        if (em.emState(c) !== after) { const a = JSON.parse(after), b = JSON.parse(em.emState(c)); const ks = Object.keys(a).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k])); throw new Error("redo of " + op + " differs in " + ks.map((k) => k + ": " + JSON.stringify(a[k]).slice(0, 300) + " => " + JSON.stringify(b[k]).slice(0, 300)).join(" | ")); }
      }
    }
  } catch (e) {
    fails++;
    if (fails <= 12) console.log(`FAIL seed ${start}: ${e.message}\n   steps: ${log.slice(-8).join(" ")}`);
  }
}
console.log(`runs done, steps ${steps}, failing runs ${fails}`);
console.log(`${fails ? 0 : steps} checks passed`);
process.exit(fails ? 1 : 0);
