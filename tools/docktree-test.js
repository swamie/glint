const path = require("path");
const D = require(path.join(__dirname, "..", "ui", "docktree.js"));

let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok || extra === "" ? "" : ` (${extra})`}`); };
const eq = (name, got, want) => check(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
/** A tree in short: rows in [], columns in {}, tabs with +, the preview as *. */
const say = (n) => (n.view ? "*" : n.ids ? n.ids.map((id) => (n.ids.length > 1 && id === n.on ? id.toUpperCase() : id)).join("+") : `${n.dir === "row" ? "[" : "{"}${n.kids.map(say).join(" ")}${n.dir === "row" ? "]" : "}"}`);
const is = (name, tree, want) => check(name, D.dkValid(tree) && say(tree) === want, `${say(tree)}, want ${want}`);

const REC = [["scenes", 1], ["sources", 1.3], ["mixer", 1.6], ["transitions", 0.9], ["controls", 1], ["stats", 0.9, true], ["notes", 1, true]].map(([id, w, extra]) => ({ id, w, extra }));
const STREAM = [...REC.slice(0, 5), { id: "chat", w: 1.5 }, { id: "feed", w: 1, extra: true }, { id: "session", w: 0.9, extra: true }, ...REC.slice(5)];
const M = { of: () => [100, 80], view: [300, 200], gap: 1, tabs: 26 };
const BOX = { x: 0, y: 0, w: 1300, h: 800 };
const drawn = (L) => D.dkShown(L.tree, (id) => !L.off.includes(id) && !L.up.includes(id));
const place = (L, box = BOX, m = M) => D.dkPlace(drawn(L), box, m);
const boxOf = (P, id) => P.groups.find((g) => g.ids.includes(id));
const NONE = {};

const L0 = D.dkRead(undefined, REC);
is("standard: the row of OBS under the preview", drawn(L0), "{* [scenes sources mixer transitions controls]}");
is("standard: the docks that are off keep a place", L0.tree, "{* [scenes sources mixer transitions controls stats notes]}");
is("standard: Chat is at the right of Controls on the Stream page", drawn(D.dkRead(null, STREAM)), "{* [scenes sources mixer transitions controls chat]}");
{
  const P = place(L0), g = P.groups;
  check("place: docks and borders fill the page to the pixel", g.reduce((a, b) => a + b.w, 0) + 4 === 1300 && P.view.h + 1 + g[0].h === 800 && g[0].h === 270, JSON.stringify(g));
  const want = 1296 / 5.8;
  check("place: widths go by their shares", g.every((b, i) => Math.abs(b.w - want * REC[i].w) <= 1), g.map((b) => b.w).join());
  eq("place: a border between every two, and one at the preview", P.borders.map((b) => b.key), [":0", "1:0", "1:1", "1:2", "1:3"]);
}

const one = (tree) => { let n = 0; JSON.stringify(tree, (k, v) => { if (v && v.view) n++; return v; }); return n; };
is("take out: the others close the gap", D.dkTake(L0.tree, "mixer"), "{* [scenes sources transitions controls stats notes]}");
is("take out: a split of one is no split", D.dkTake(D.dkBeside(L0.tree, "mixer", "scenes", "top"), "mixer"), "{* [scenes sources transitions controls stats notes]}");
is("beside: left of another dock", D.dkBeside(L0.tree, "mixer", "scenes", "left"), "{* [mixer scenes sources transitions controls stats notes]}");
is("beside: right of another dock", D.dkBeside(L0.tree, "scenes", "mixer", "right"), "{* [sources mixer scenes transitions controls stats notes]}");
is("beside: above another dock splits its place", D.dkBeside(L0.tree, "mixer", "transitions", "top"), "{* [scenes sources {mixer transitions} controls stats notes]}");
is("beside: below another dock splits its place", D.dkBeside(L0.tree, "mixer", "transitions", "bottom"), "{* [scenes sources {transitions mixer} controls stats notes]}");
{
  const L = { ...L0, tree: D.dkBeside(L0.tree, "mixer", "transitions", "left") }, a = boxOf(place(L), "mixer"), b = boxOf(place(L), "transitions"), was = boxOf(place({ ...L0, tree: L0.tree, up: ["mixer"] }), "transitions");
  check("beside: the two share the place equally", Math.abs(a.w - b.w) <= 1 && Math.abs(a.w + b.w + 1 - was.w) <= 2, `${a.w} + ${b.w} of ${was.w}`);
}
const T1 = D.dkTab(L0.tree, "mixer", "transitions");
is("tabs: a dock put on another shares its place and is in front", T1, "{* [scenes sources transitions+MIXER controls stats notes]}");
is("tabs: another is picked", D.dkPick(T1, "transitions"), "{* [scenes sources TRANSITIONS+mixer controls stats notes]}");
is("tabs: one taken out, the other stays", D.dkTake(T1, "mixer"), "{* [scenes sources transitions controls stats notes]}");
is("tabs: a tab put beside its own neighbour", D.dkBeside(T1, "mixer", "transitions", "right"), "{* [scenes sources transitions mixer controls stats notes]}");
is("tabs: of three, the next one comes to the front", D.dkTake(D.dkPick(D.dkTab(T1, "scenes", "mixer"), "mixer"), "mixer"), "{* [sources transitions+SCENES controls stats notes]}");

for (const [side, want] of [["left", "{[mixer *] ROW}"], ["right", "{[* mixer] ROW}"], ["top", "{mixer * ROW}"], ["bottom", "{* mixer ROW}"]]) is(`preview: ${side} of it`, D.dkSide(L0.tree, "mixer", side, false, 200, NONE), want.replace("ROW", "[scenes sources transitions controls stats notes]"));
is("edge: the bottom edge is below the row", D.dkSide(L0.tree, "mixer", "bottom", true, 200, NONE), "{* [scenes sources transitions controls stats notes] mixer}");
{
  const both = D.dkSide(D.dkSide(L0.tree, "scenes", "left", false, 200, NONE), "sources", "left", true, 200, NONE);
  is("edge: the left edge is further out than the dock there", both, "{[sources scenes *] [mixer transitions controls stats notes]}");
  const tall = D.dkFull({ ...L0, tree: both }, "left", true);
  is("full height: the docks at the left get the height of the page", tall.tree, "[sources scenes {* [mixer transitions controls stats notes]}]");
  is("full height: and back", D.dkFull(tall, "left", false).tree, say(both));
  const r = D.dkSide(tall.tree, "chat", "right", true, 300, tall.full);
  is("full height: is each side's own", r, "[sources scenes {[* chat] [mixer transitions controls stats notes]}]");
  const P = place({ ...L0, tree: r }), v = P.view;
  check("full height: a dock at the right is as tall as the preview", boxOf(P, "chat").h === v.h && boxOf(P, "sources").h === 800);
  const small = place({ ...L0, tree: r }, { x: 0, y: 0, w: 640, h: 400 });
  check("narrow: the preview and the docks keep their least size while it fits", small.view.w >= 300 - 60 && small.groups.every((g) => g.w > 40 && g.x + g.w <= 640 && g.y + g.h <= 400), JSON.stringify([small.view, small.groups]));
}

{
  const P = place(L0), pull = (key, by, tree = L0.tree, Q = P) => D.dkPull(tree, Q.borders.find((b) => b.key === key), by);
  const a = place({ ...L0, tree: pull("1:0", 60) });
  eq("border: two neighbours share the change, the others stay", a.groups.map((g, i) => g.w - P.groups[i].w), [60, -60, 0, 0, 0]);
  const far = place({ ...L0, tree: pull("1:0", 5000) }), back = place({ ...L0, tree: pull("1:0", -5000) });
  check("border: neither gets smaller than its content", far.groups[1].w === 100 && back.groups[0].w === 100 && far.groups[2].x === P.groups[2].x, `${far.groups[1].w} ${back.groups[0].w}`);
  const up = place({ ...L0, tree: pull(":0", -90) }), top = place({ ...L0, tree: pull(":0", -5000) });
  check("border: the one at the preview moves the row", up.view.h === P.view.h - 90 && up.groups[0].h === 360 && top.view.h === 200, `${up.view.h} ${top.view.h}`);
  const wide = place({ ...L0, tree: pull("1:0", 60) }, { ...BOX, w: 1800 });
  check("border: a wider page leaves the row's height and widens the docks alike", wide.groups[0].h === 270 && Math.abs(wide.groups[0].w / wide.groups[1].w - a.groups[0].w / a.groups[1].w) < 0.02);
  const L = { ...L0, off: [...L0.off, "sources"] }, Q = place(L), moved = place({ ...L, tree: D.dkPull(L.tree, Q.borders.find((b) => b.key === "1:0"), 40) });
  eq("border: across a hidden dock", moved.groups.map((g, i) => g.w - Q.groups[i].w), [40, -40, 0, 0]);
  const flat = JSON.stringify(D.dkFit([1, 1, 1], [100, 100, 100], 240, -1));
  check("fit: too little room is shared, nothing sticks out", flat === "[80,80,80]", flat);
}

{
  const base = { ...L0, up: ["mixer"] }, P = place(base), hit = (x, y, full = NONE) => D.dkHit(P, x, y, full, 26), g = boxOf(P, "transitions"), v = P.view;
  eq("hit: the middle of a dock", hit(g.x + g.w / 2, g.y + g.h / 2), { how: "tab", by: "transitions" });
  eq("hit: 17% and 15% from the corner, as in the picture of OBS, is still the middle", hit(g.x + g.w * 0.83, g.y + g.h * 0.845), { how: "tab", by: "transitions" });
  eq("hit: the left of a dock", hit(g.x + 6, g.y + 100), { how: "beside", by: "transitions", side: "left" });
  eq("hit: the right of a dock", hit(g.x + g.w - 6, g.y + 100), { how: "beside", by: "transitions", side: "right" });
  eq("hit: the top of a dock", hit(g.x + g.w / 2, g.y + 8), { how: "beside", by: "transitions", side: "top" });
  eq("hit: the bottom of a dock, above the edge of the page", hit(g.x + g.w / 2, g.y + g.h - 20), { how: "beside", by: "transitions", side: "bottom" });
  eq("hit: the bottom edge", hit(g.x + g.w / 2, 796), { how: "side", side: "bottom", edge: true });
  eq("hit: the left edge, beside the preview", hit(4, 100), { how: "side", side: "left", edge: true });
  eq("hit: the left edge beside the row belongs to the row", hit(4, g.y + 100), { how: "beside", by: "scenes", side: "left" });
  eq("hit: with full height it is the page's", hit(4, g.y + 100, { left: true }), { how: "side", side: "left", edge: true });
  for (const [side, x, y] of [["left", v.x + 40, 260], ["right", v.w - 40, 260], ["top", 650, 40], ["bottom", 650, v.h - 40]]) eq(`hit: ${side} of the preview`, hit(x, y), { how: "side", side, edge: false });
  eq("hit: the middle of the preview is no place", hit(650, 260), null);
  eq("hit: outside is no place", hit(-200, 260), null);
  const land = D.dkLand(base, "mixer", { how: "beside", by: "transitions", side: "left" });
  check("land: it is docked again where it was let go", !land.up.includes("mixer") && say(drawn(land)) === "{* [scenes sources mixer transitions controls]}", say(drawn(land)));
  const fl = D.dkLand(L0, "mixer", { how: "float", box: { x: 10, y: 20, w: 300, h: 200 } });
  check("land: floating keeps the place to go back to", say(drawn(fl)) === "{* [scenes sources transitions controls]}" && say(drawn(D.dkHome(fl, "mixer"))) === "{* [scenes sources mixer transitions controls]}");
  check("hide: showing it again puts it where it was", say(drawn(D.dkShow(D.dkShow(L0, "mixer", false), "mixer", true))) === "{* [scenes sources mixer transitions controls]}");
}

{
  const old = D.dkRead({ made: 1, order: ["controls", "scenes"], hidden: ["transitions"], extra: ["stats", "feed"], side: ["chat", "feed"], w: { scenes: 2, chat: 3 }, h: 333, sw: 410, mix: "h", at: { mixer: { x: 5 } } }, STREAM);
  is("old layout: the row, and the column at the right as tall as the page", drawn(old), "[{* [controls sources mixer scenes stats]} {chat feed}]");
  const P = place(old);
  check("old layout: its height, width and shares", P.groups[0].h === 333 && boxOf(P, "chat").w === 410 && Math.abs(boxOf(P, "chat").h / boxOf(P, "feed").h - 3) < 0.02 && Math.abs(boxOf(P, "scenes").w / boxOf(P, "controls").w - 2) < 0.02, JSON.stringify(P.groups));
  check("old layout: the mixer's kind and the windows' places", old.mix === "h" && old.at.mixer.x === 5 && old.full.right && !old.full.left);
  is("old layout: with nothing at the right", drawn(D.dkRead({ order: [], hidden: ["transitions"], side: [], extra: [], w: {}, h: 270 }, STREAM)), "{* [scenes sources mixer controls chat]}");
  is("old layout: with everything at the right", drawn(D.dkRead({ order: [], hidden: [], side: REC.slice(0, 5).map((d) => d.id), extra: [], w: {} }, REC)), "[* {scenes sources mixer transitions controls}]");
  is("old layout: nonsense in it", drawn(D.dkRead({ order: [3, null, "mixer"], hidden: "x", w: 7, h: "a", sw: {}, side: null }, REC)), "{* [scenes sources mixer transitions controls]}");
}

for (const [what, tree] of [["no preview", { ids: ["scenes"], on: "scenes" }], ["two previews", { dir: "row", kids: [{ view: true }, { view: true }], sizes: [0, 0] }],
  ["a dock twice", { dir: "col", kids: [{ view: true }, { ids: ["mixer", "mixer"], on: "mixer" }], sizes: [0, 200] }], ["a size that is no number", { dir: "col", kids: [{ view: true }, { ids: ["mixer"], on: "mixer" }], sizes: [0, "x"] }],
  ["a split of one", { dir: "col", kids: [{ view: true }], sizes: [0] }], ["a direction that is none", { dir: "up", kids: [{ view: true }, { ids: ["mixer"], on: "mixer" }], sizes: [0, 200] }], ["a text", "tree"]]) is(`broken: ${what} opens as the standard`, D.dkRead({ v: 2, tree }, REC).tree, say(L0.tree));
{
  const L = D.dkRead({ ...L0, up: ["mixer", "scenes"], float: { mixer: { x: 1, y: 2, w: 300, h: "tall" }, scenes: { x: 1, y: 2, w: 300, h: 200 } } }, REC);
  eq("broken: a floating dock without a good place is docked", L.up, ["scenes"]);
  const S0 = D.dkRead({ ...D.dkRead(null, STREAM), tree: D.dkSide(D.dkRead(null, STREAM).tree, "chat", "right", false, 300, NONE) }, REC);
  check("a plugin that is off: its dock keeps its place in the tree", say(D.dkShown(S0.tree, (id) => REC.some((d) => d.id === id && !d.extra))) === "{* [scenes sources mixer transitions controls]}" && say(D.dkRead(JSON.parse(JSON.stringify(S0)), STREAM).tree).includes("[* chat]"));
  const later = D.dkRead(JSON.parse(JSON.stringify(L0)), STREAM);
  is("a plugin that is new: its docks come after the ones before them", later.tree, "{* [scenes sources mixer transitions controls chat feed session stats notes]}");
  check("a plugin that is new: the extra ones are off, the shown ones keep their widths", later.off.includes("feed") && !later.off.includes("chat") && Math.abs(boxOf(place(later), "sources").w / boxOf(place(later), "scenes").w - 1.3) < 0.02);
  const inside = D.dkInside({ x: 5000, y: -50, w: 300, h: 2000 }, BOX, 28);
  eq("floating: its title bar stays in reach", inside, { x: 1220, y: 0, w: 300, h: 800 });
}

let seed = 7;
const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
let L = D.dkRead(null, STREAM), bad = "";
const all = STREAM.map((d) => d.id).sort().join();
for (let i = 0; i < 4000 && !bad; i++) {
  const id = STREAM[rnd(STREAM.length)].id, was = JSON.stringify(L), P = D.dkPlace(D.dkShown(L.tree, (v) => v !== id && !L.off.includes(v) && !L.up.includes(v)), BOX, M);
  const what = rnd(8);
  if (what < 4) { const hit = D.dkHit(P, rnd(1300), rnd(800), L.full, 26); L = D.dkLand(L, id, hit ? { ...hit, px: 100 + rnd(300) } : { how: "float", box: { x: 1, y: 1, w: 200, h: 200 } }); }
  else if (what === 4) L = D.dkShow(L, id, rnd(2) === 1);
  else if (what === 5) L = D.dkFull(L, ["left", "right"][rnd(2)], rnd(2) === 1);
  else if (what === 6) L = D.dkHome(L, id);
  else { const Q = place(L); if (Q.borders.length) L = { ...L, tree: D.dkPull(L.tree, Q.borders[rnd(Q.borders.length)], rnd(400) - 200) }; }
  const Q = place(L);
  if (!D.dkValid(L.tree)) bad = "the tree is broken";
  else if (D.dkIds(L.tree).sort().join() !== all) bad = "a dock is lost";
  else if (say(D.dkRead(JSON.parse(JSON.stringify(L)), STREAM).tree) !== say(L.tree)) bad = "kept and read again it is another";
  else if ([Q.view, ...Q.groups].some((b) => b.w < 1 || b.h < 1 || b.x < 0 || b.y < 0 || b.x + b.w > 1300 || b.y + b.h > 800)) bad = "something sticks out";
  else if ([Q.view, ...Q.groups].reduce((a, b) => a + b.w * b.h, 0) + Q.borders.reduce((a, b) => a + b.w * b.h, 0) !== 1300 * 800) bad = "there is a gap or an overlap";
  if (bad) bad += ` after move ${i} (${what}, ${id}) of ${was}`;
}
check("4000 moves at random: no dock lost, no gap, no overlap, the same when read again", !bad, bad);
check("the preview is there once", one(L.tree) === 1);
console.log(failed ? `${failed} FAILED` : "all passed");
process.exit(failed ? 1 : 0);
