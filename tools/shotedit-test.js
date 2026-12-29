// The parts of the screenshot editor that need no page: turning, cropping, layers and the history.
const path = require("path");
const at = (f) => require(path.join(__dirname, "..", "ui", "shot", f));
const d = at("doc.js"), c = at("crop.js");
let fails = 0, n = 0;
const ok = (name, cond, detail = "") => { n++; if (!cond) { fails++; console.log(`FAIL ${name} ${detail}`); } };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const near = (a, b, by = 1e-6) => (typeof a === "number" ? Math.abs(a - b) <= by : a && typeof a === "object" ? Object.keys({ ...a, ...b }).every((k) => near(a[k], b?.[k], by)) : a === b);

const layers = [
  { id: "a", type: "arrow", x1: 1, y1: 2, x2: 50, y2: 60, bend: 0.2, sw: 4 },
  { id: "r", type: "rect", x: 5, y: 6, w: 70, h: 8, rot: 20, sw: 3 },
  { id: "t", type: "text", x: 90, y: 10, w: 40, h: 12, px: 10, text: "hi" },
  { id: "h", type: "hide", mode: "pixelate", x: 100, y: 50, w: 40, h: 20, rot: 0 },
  { id: "p", type: "pen", lines: [[[1, 1], [20, 30], [40, 10]]], sw: 2 },
];
const doc = { ...d.newDoc(200, 100), crop: { x: 10, y: 20, w: 50, h: 30 }, layers };
for (const dir of [1, -1]) {
  let now = doc;
  for (let i = 0; i < 4; i++) now = d.turnDoc(now, dir);
  ok(`four turns ${dir > 0 ? "right" : "left"} are no turn`, near(now, doc), JSON.stringify(now));
}
ok("right then left is no turn", near(d.turnDoc(d.turnDoc(doc, 1), -1), doc));
for (const axis of ["x", "y"]) ok(`mirrored twice (${axis}) is as before`, near(d.flipDoc(d.flipDoc(doc, axis), axis), doc));
ok("a turn and a mirror in either order agree", near(d.flipDoc(d.turnDoc(doc, 1), "x"), d.turnDoc(d.flipDoc(doc, "y"), 1)));
ok("straightened and back is as before", near(d.straightenDoc(d.straightenDoc(doc, 7), 0), doc, 1e-6));
{
  const r = d.turnDoc(doc, 1), of = (x, id) => x.layers.find((l) => l.id === id);
  ok("a turned picture is as wide as it was high", eq(d.canvasSize(r), [100, 200]) && r.view.turn === 90);
  ok("words stay upright and as wide as they were", of(r, "t").w === 40 && of(r, "t").h === 12 && !of(r, "t").rot);
  ok("a box over a name turns with the name", eq([of(r, "h").w, of(r, "h").h], [20, 40]) && eq([of(r, "h").x, of(r, "h").y], [30, 100]), JSON.stringify(of(r, "h")));
  ok("a turned crop stays inside", r.crop.x >= 0 && r.crop.x + r.crop.w <= 100 && r.crop.y + r.crop.h <= 200);
  const s = d.straightenDoc(doc, 10), h = of(s, "h"), mid = d.turnPoint(120, 60, 100, 50, 10), k = d.coverScale(200, 100, 10);
  ok("a box over a name follows it when the picture is straightened", near([h.x + h.w / 2, h.y + h.h / 2], [100 + (mid[0] - 100) * k, 50 + (mid[1] - 50) * k]) && near(h.rot, 10) && near(h.w, 40 * k), JSON.stringify(h));
  for (const a of [-30, -8, 3, 45]) {
    const [w, hh] = [200, 100], g = d.coverScale(w, hh, a);
    const covered = [[0, 0], [w, 0], [0, hh], [w, hh]].every(([x, y]) => { const [px, py] = d.turnPoint(x, y, 100, 50, -a); return Math.abs(px - 100) <= 100 * g + 1e-6 && Math.abs(py - 50) <= 50 * g + 1e-6; });
    ok(`no empty corner at ${a} degrees`, covered);
  }
}
{
  const [w, h] = [1920, 1080], all = { x: 0, y: 0, w, h };
  ok("1:1 in a wide picture: as tall as it, centred", eq(c.fitRatio(all, 1), { x: 420, y: 0, w: 1080, h: 1080 }));
  const v = c.fitRatio(all, 9 / 16);
  ok("9:16 in a wide picture", v.h === 1080 && Math.abs(v.w - 608) <= 1);
  ok("free keeps the rect", eq(c.fitRatio({ x: 1, y: 2, w: 3, h: 4 }, null), { x: 1, y: 2, w: 3, h: 4 }));
  ok("the ratios of before are all there", ["free", "orig", "16:9", "4:3", "1:1", "9:16"].every((k) => c.RATIOS.some((r) => r[0] === k)) && c.ratioValue("orig", 5, 2) === 2.5 && c.ratioValue("free", 5, 2) === null);
}
ok("clamp: inside the picture", eq(d.clampRect({ x: -10, y: 90, w: 50, h: 50 }, 200, 100), { x: 0, y: 50, w: 50, h: 50 }));
ok("clamp: never bigger than the picture", eq(d.clampRect({ x: 0, y: 0, w: 500, h: 500 }, 200, 100), { x: 0, y: 0, w: 200, h: 100 }));
ok("clamp: a minimum size", d.clampRect({ x: 10, y: 10, w: 0, h: 1 }, 200, 100).w === 8);
{
  const r = { x: 50, y: 25, w: 100, h: 50 };
  ok("free: the east edge moves only the right side", eq(c.dragHandle(r, "e", 180, 0, null, 200, 100), { x: 50, y: 25, w: 130, h: 50 }));
  ok("a corner past the other side turns the rect around", eq(c.dragHandle(r, "se", 10, 10, null, 200, 100), { x: 10, y: 10, w: 40, h: 15 }));
  for (const h of ["nw", "ne", "sw", "se"]) {
    const q = c.dragHandle(r, h, h.includes("w") ? 5 : 195, h.includes("n") ? 3 : 97, 16 / 9, 200, 100);
    ok(`16:9 holds at ${h}`, Math.abs(q.w / q.h - 16 / 9) < 0.06 && q.x >= 0 && q.y >= 0 && q.x + q.w <= 200 && q.y + q.h <= 100, JSON.stringify(q));
  }
  ok("a new rect is drawn from any corner", eq(c.dragNew(100, 80, 40, 30, null, 200, 100), { x: 40, y: 30, w: 60, h: 50 }));
}
{
  const h = new d.History(doc);
  ok("nothing changed, nothing to undo", !h.set(doc) && !h.dirty && !h.undo());
  const one = d.withLayer(doc, "r", { x: 99 }), two = d.removeLayers(one, ["t"]);
  h.set(one); h.set(two);
  ok("a change shares every layer it did not touch", one.layers[0] === doc.layers[0] && two.layers[0] === doc.layers[0]);
  ok("undo and redo give back the same document", h.undo() && h.doc === one && h.undo() && h.doc === doc && !h.dirty && h.redo() && h.redo() && h.doc === two && !h.redo());
  h.undo();
  h.set(d.moveLayer(h.doc, "p", 0));
  ok("a new change ends the redo", !h.redo() && h.doc.layers[0].id === "p");
  for (let i = 0; i < 500; i++) h.set(d.withLayer(h.doc, "r", { x: i }));
  ok("the history has an end", h.past.length === 200);
}
{
  const m = d.moveLayer(doc, "a", 4);
  ok("a layer moves to the top", m.layers.map((l) => l.id).join("") === "rthpa" && d.moveLayer(m, "a", 0).layers.map((l) => l.id).join("") === "arthp");
  const { doc: two, ids } = d.copyLayers(doc, ["r", "t"], 5);
  ok("copies get new names, a small shift and the top", two.layers.length === 7 && new Set(two.layers.map((l) => l.id)).size === 7 && two.layers[5].x === 10 && ids.length === 2);
}
{
  const box = { id: "b", type: "rect", x: 10, y: 10, w: 100, h: 40, sw: 4 };
  ok("an empty box is held at its line, not in the middle", d.hits(box, 10, 30, 3) && !d.hits(box, 60, 30, 3));
  ok("a filled one anywhere", d.hits({ ...box, fill: "#fff" }, 60, 30, 3));
  ok("a turned one where it is seen", d.hits({ ...box, fill: "#fff", rot: 90 }, 60, 75, 0) && !d.hits({ ...box, fill: "#fff", rot: 90 }, 105, 30, 0));
  ok("an arrow near its line", d.hits(layers[0], 25, 31, 4) || d.hits({ ...layers[0], bend: 0 }, 25, 31, 4));
  const two = { ...doc, layers: [{ ...box, id: "1", fill: "#fff" }, { ...box, id: "2", fill: "#fff" }, { ...box, id: "3", fill: "#fff", locked: true }] };
  ok("the top one is hit, a locked one never", d.hitTop(two, 60, 30, 0).id === "2");
}
{
  const step = (id, seq) => ({ id, type: "step", seq, x: 0, y: 0, w: 10, h: 10 });
  const s = { ...doc, layers: [step("x", 5), step("y", 2), step("z", 9)] };
  ok("steps count in the order they were set", eq([...d.stepNumbers(s)], [["y", 1], ["x", 2], ["z", 3]]));
  ok("and close the gap", eq([...d.stepNumbers(d.removeLayers(s, ["x"]))], [["y", 1], ["z", 2]]));
}
console.log(fails ? `${fails} of ${n} FAILED` : `all ${n} passed`);
process.exit(fails ? 1 : 0);
