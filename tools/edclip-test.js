"use strict";
const em = require(require("path").join(__dirname, "..", "ui", "editmodel.js"));
let fails = 0, n = 0;
const ok = (cond, what, detail) => { n++; if (!cond) { fails++; console.log("FAIL " + what + (detail !== undefined ? "  " + JSON.stringify(detail) : "")); } };
const tr = [{ index: 0, title: "Desktop" }, { index: 1, title: "Microphone" }];
function proj(srcs) {
  let at = 0;
  const S = srcs.map((s) => { const o = { ...s, start: at }; at += s.duration; return o; });
  const m = em.emNew(at, tr);
  m.virtual = true;
  if (S.length > 1) em.emSetParts(m, S.map((s) => s.start), S.map((s) => s.clip));
  m.sources = S;
  m.bounds = S.map((s) => s.start);
  return { m, S, ctx: (id) => ({ id, clip: "", sources: S }) };
}
const pieces = (m) => em.emPieceList(m).map((p) => ({ at: +p.at.toFixed(4), len: +p.len.toFixed(4), src: +p.src.toFixed(4), gap: p.gap }));
const loadable = (m) => em.emStateOk(em.emStateSave(m, []));
const check = (m, what) => {
  const k = m.cuts.length + 1;
  ok(m.removed.length === k && m.colors.length === k && m.blank.length === k && m.audio.every((r) => r.gains.length === k), what + ": per-segment lists in step");
  ok(loadable(m), what + ": the edit saves and loads");
};

const A = proj([{ clip: "A", duration: 30 }, { clip: "B", duration: 20 }]);
em.emSplitAt(A.m, 35);
em.emSetColor(A.m, [2], { brightness: 1.3 });
A.m.overlays.push({ id: "o1", kind: "text", from: 36, to: 40, text: "hi", keys: [{ t: 37, x: 0.5 }] }, { id: "o2", kind: "color", from: 1, to: 2, color: "#ff0000" });
em.emAddMark(A.m, 38, "beat");
em.emAddMark(A.m, 10, "far");
const song = em.emAddFile(A.m, { path: "C:/song.mp3", duration: 100, title: "Song" }, 34);
const before = JSON.stringify(A.m);
const c = em.emClipCopy(A.m, { pieces: [2], files: [song.id], overlays: ["o1"], marks: true }, A.ctx("pA"));
ok(JSON.stringify(A.m) === before, "copy changes nothing");
ok(em.emClipOk(c) && c.len === 16, "copy: a copy 16 s long (song at 34 to the piece's end at 50)", c && c.len);
ok(c.pieces.length === 1 && c.pieces[0].clip === "B" && c.pieces[0].local === 5 && c.pieces[0].rel === 1, "copy: the piece knows its clip and second", c.pieces[0]);
ok(c.overlays.length === 1 && c.overlays[0].from === 2 && c.overlays[0].keys[0].t === 3, "copy: the text, times from the start of the copy");
ok(c.marks.length === 1 && c.marks[0].name === "beat" && c.marks[0].rel === 4, "copy: only the marker inside the copy");
ok(em.emClipCopy(A.m, {}, A.ctx("pA")) === null, "copy: nothing picked gives no copy");
ok(JSON.parse(JSON.stringify(c)) && em.emClipOk(JSON.parse(JSON.stringify(c))), "copy: plain data (survives JSON)");

{
  const m = JSON.parse(before);
  em.emSnapshot(m);
  const r = em.emClipPaste(m, c, 5, A.ctx("pA"));
  ok(r && r.pieces === 1 && r.files === 1 && r.overlays === 1 && r.marks === 1 && !r.skipped, "same project: everything went in", r);
  const P = pieces(m);
  ok(P.length === 6 && P[0].len === 5 && P[1].gap && P[1].len === 1 && P[2].src === 35 && P[2].len === 15 && P[3].src === 5 && P[3].at === 21, "same project: split, a 1 s gap, the piece, the rest later", P);
  ok(m.colors[2].brightness === 1.3, "same project: the piece keeps its look", m.colors);
  const t = m.overlays.find((o) => o.kind === "text" && o.id !== "o1");
  ok(t && t.from === 7 && t.to === 11 && t.keys[0].t === 8, "same project: the text at the playhead + 2 s with a new id", t);
  ok(m.overlays.filter((o) => o.id === "o1").length === 1, "same project: the original text is still there once");
  const rows = m.audio.filter((x) => x.kind === "file");
  ok(rows.length === 2 && rows[1].offset === 5 && rows[1].id !== song.id && rows[1].lane === song.lane, "same project: the song again at 5 s, on the same row", rows.map((x) => [x.id, x.offset, x.lane]));
  ok(m.marks.includes(9), "same project: marker at 9 s", m.marks);
  check(m, "same project");
  ok(em.emUndo(m) && JSON.stringify(pieces(m)) === JSON.stringify(pieces(JSON.parse(before))) && m.overlays.length === 2 && m.audio.filter((x) => x.kind === "file").length === 1 && m.marks.length === 2, "same project: one undo takes the paste back");
}

{
  const B = proj([{ clip: "C", duration: 10 }, { clip: "B", duration: 20 }]);
  ok(em.emClipNeeds(c, B.ctx("pB")).length === 0, "other project with clip B: needs nothing");
  const r = em.emClipPaste(B.m, c, 3, B.ctx("pB"));
  const P = pieces(B.m), p = P.find((q) => !q.gap && q.len === 15);
  ok(r.pieces === 1 && p && p.src === 15 && p.at === 4, "other project: the same footage of B (project second 10 + 5)", P);
  ok(B.m.lanes.length === 1 && B.m.lanes[0].title === "Song", "other project: the song gets a row of its name", B.m.lanes);
  check(B.m, "other project");
}

{
  const C = proj([{ clip: "C", duration: 10 }]);
  ok(JSON.stringify(em.emClipNeeds(c, C.ctx("pC"))) === '["B"]', "project without B: needs B");
  const r0 = em.emClipPaste(JSON.parse(JSON.stringify(C.m)), c, 2, C.ctx("pC"));
  ok(r0.pieces === 0 && r0.skipped === 1 && r0.files === 1 && r0.overlays === 1, "without adding B: the piece is left out, the rest goes in", r0);
  em.emSnapshot(C.m);
  C.S.push({ clip: "B", start: 10, duration: 20 });
  ok(em.emAddSources(C.m, 30, "C"), "B added without a piece");
  ok(pieces(C.m).length === 1 && C.m.duration === 10 && C.m.source === 30, "adding B put nothing on the timeline", pieces(C.m));
  check(C.m, "B added");
  em.emSnapshot(C.m);
  const r = em.emClipPaste(C.m, c, 2, C.ctx("pC"));
  const P = pieces(C.m);
  ok(r.pieces === 1 && P.some((q) => !q.gap && q.src === 15 && q.len === 15), "after adding B: the piece shows B's footage", P);
  check(C.m, "pasted into C");
  em.emUndo(C.m);
  em.emUndo(C.m);
  ok(C.m.duration === 10 && pieces(C.m).length === 1 && pieces(C.m)[0].len === 10, "undo before the add: clip C alone (B's time is not taken for C)", pieces(C.m));
}

{
  const all = em.emClipCopy(A.m, { pieces: "all", files: "all", overlays: "all", marks: true, all: true }, A.ctx("pA"));
  ok(all.pieces.length === 3 && all.overlays.length === 2 && all.marks.length === 2 && all.files.length === 1, "copy everything: all of it", em.emClipCount(all));
  const S = [{ clip: "blank1", blank: true, start: 0, duration: 0.2 }, { clip: "A", start: 0.2, duration: 30 }, { clip: "B", start: 30.2, duration: 20 }];
  const m = em.emNew(50.2, tr);
  Object.assign(m, { virtual: true, parts: [{ src: -1, len: 0.2, title: "", gap: true }], duration: 0.2, source: 50.2, sources: S });
  const r = em.emClipPaste(m, all, 0, { id: "pE", clip: "", sources: S });
  const P = pieces(m), PA = pieces(A.m);
  ok(r.pieces === 3 && P.length === 3 && P.every((q, i) => q.at === PA[i].at && q.len === PA[i].len && Math.abs(q.src - PA[i].src - 0.2) < 1e-6), "empty project: the same pieces at the same places", { P, PA });
  ok(m.overlays.map((o) => [o.from, o.to]).join() === A.m.overlays.map((o) => [o.from, o.to]).join() && m.marks.join() === A.m.marks.join(), "empty project: items and markers at the same times");
  ok(m.colors[2].brightness === 1.3, "empty project: looks kept");
  check(m, "empty project");
}

{
  const m = em.emNew(20, tr);
  em.emSplitAt(m, 8);
  const cc = em.emClipCopy(m, { pieces: [1] }, { id: "clipX", clip: "clipX", sources: null });
  ok(cc.pieces[0].clip === "clipX" && cc.pieces[0].local === 8, "single clip: the piece names the clip", cc.pieces[0]);
  const other = em.emNew(10, tr);
  const r = em.emClipPaste(other, cc, 1, { id: "clipY", clip: "clipY", sources: null });
  ok(r.pieces === 0 && r.skipped === 1, "single clip: another clip's footage is refused there", r);
  const P = proj([{ clip: "Z", duration: 5 }, { clip: "clipX", duration: 20 }]);
  const r2 = em.emClipPaste(P.m, cc, 5, P.ctx("pP"));
  ok(r2.pieces === 1 && pieces(P.m).some((q) => q.src === 13 && q.len === 12), "single clip into a project that has it", pieces(P.m));
  check(P.m, "single into project");
}

{
  const P = proj([{ clip: "A", duration: 30 }, { clip: "B", duration: 20 }]);
  em.emSplitAt(P.m, 40);
  em.emSetPieceVel(P.m, 1, [{ t: 31, s: 1 }, { t: 35, s: 2 }]);
  const i = em.emInsertFreeze(P.m, 10, 2);
  ok(i >= 0, "freeze made");
  const L = em.emPieceList(P.m), vi = L.findIndex((q) => q.vel), fi = L.findIndex((q) => q.freeze);
  const cc = em.emClipCopy(P.m, { pieces: [vi, fi] }, P.ctx("pP"));
  const Q = proj([{ clip: "B", duration: 20 }, { clip: "A", duration: 30 }]);
  const r = em.emClipPaste(Q.m, cc, 0, Q.ctx("pQ"));
  const QL = em.emPieceList(Q.m), v = QL.find((q) => q.vel), f = QL.find((q) => q.freeze);
  ok(r.pieces === 2 && v && Math.abs(v.vel[0].t - (31 - 30)) < 1e-6 && f && Math.abs(f.src - (10 + 20)) < 0.01, "speed curve and freeze moved with their footage", { v, f });
  check(Q.m, "curve + freeze");
}

ok(em.emClipPaste(em.emNew(5, tr), { v: 9 }, 0, {}) === null && em.emClipPaste(em.emNew(5, tr), null, 0, {}) === null, "not a copy: refused");

console.log(`${n - fails}/${n} passed`);
process.exit(fails ? 1 : 0);
