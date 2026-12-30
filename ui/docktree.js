"use strict";

/* The docks of the Record and Stream pages as a tree around the preview. A node is one of:
     { view: true }               the preview, once in every tree
     { ids: [...], on: id }       the docks that share one place, as tabs when there are more
     { dir: "row"|"col", kids: [...], sizes: [...] }
   A size is in pixels where one of the kids holds the preview, which takes what is left (its own size is 0), and a share
   of the room everywhere else.
   Every known dock is in the tree, also one that is hidden, floats, has its own window or whose plugin is off now: that is
   the place it comes back to. dkShown takes those out for the drawing. */

const DK_VIEW = { view: true };
const DK_SIDES = ["left", "right", "top", "bottom"];
const dkNum = (v, d, lo = -Infinity, hi = Infinity) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
const dkClamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const dkSum = (list) => list.reduce((a, b) => a + b, 0);
const dkIds = (n) => (n.view ? [] : n.ids ? n.ids : n.kids.flatMap(dkIds));
const dkHasView = (n) => !!n.view || (!!n.kids && n.kids.some(dkHasView));
const dkAcross = (side) => (side === "left" || side === "right" ? "row" : "col");
const dkFirst = (side) => side === "left" || side === "top";

function dkSplit(dir, pairs) {
  const out = [];
  for (const [n, size] of pairs) {
    if (!n) continue;
    if (n.dir !== dir) { out.push([n, dkHasView(n) ? 0 : size]); continue; }
    const px = dkHasView(n), all = dkSum(n.sizes);
    n.kids.forEach((k, i) => out.push([k, px ? n.sizes[i] : (size * n.sizes[i]) / all]));
  }
  if (out.length < 2) return out.length ? out[0][0] : null;
  return { dir, kids: out.map((x) => x[0]), sizes: out.map((x) => x[1]) };
}
const dkMap = (n, fn) => dkSplit(n.dir, n.kids.map((k, i) => [fn(k), n.sizes[i]]));

function dkTake(n, id) {
  if (n.view) return n;
  if (!n.ids) return dkMap(n, (k) => dkTake(k, id));
  const i = n.ids.indexOf(id), ids = n.ids.filter((v) => v !== id);
  return !ids.length ? null : i < 0 ? n : { ids, on: ids.includes(n.on) ? n.on : ids[Math.min(i, ids.length - 1)] };
}
function dkBeside(tree, id, by, side) {
  const own = { ids: [id], on: id };
  const put = (n) => {
    if (n.view) return n;
    if (!n.ids) return dkMap(n, put);
    if (!n.ids.includes(by)) return n;
    return dkSplit(dkAcross(side), dkFirst(side) ? [[own, 1], [n, 1]] : [[n, 1], [own, 1]]);
  };
  return put(dkTake(tree, id));
}
function dkTab(tree, id, by) {
  const put = (n) => (n.view ? n : !n.ids ? dkMap(n, put) : n.ids.includes(by) ? { ids: [...n.ids, id], on: id } : n);
  return put(dkTake(tree, id));
}
function dkPick(n, id) {
  return n.view ? n : !n.ids ? dkMap(n, (k) => dkPick(k, id)) : n.ids.includes(id) ? { ids: n.ids, on: id } : n;
}

/** What lies on each side of the preview, from left to right and from top to bottom. */
function dkAreas(tree) {
  const out = { left: [], right: [], top: [], bottom: [] };
  for (let n = tree; !n.view;) {
    const at = n.kids.findIndex(dkHasView), pairs = n.kids.map((k, i) => [k, n.sizes[i]]), [a, b] = n.dir === "row" ? ["left", "right"] : ["top", "bottom"];
    out[a] = [...out[a], ...pairs.slice(0, at)];
    out[b] = [...pairs.slice(at + 1), ...out[b]];
    n = n.kids[at];
  }
  return out;
}
/** `full`: the sides whose docks are as tall as the page. The others are as tall as the preview. */
function dkJoin(a, full) {
  const when = (side, on) => (!!full[side] === on ? a[side] : []);
  const middle = dkSplit("row", [...when("left", false), [DK_VIEW, 0], ...when("right", false)]);
  return dkSplit("row", [...when("left", true), [dkSplit("col", [...a.top, [middle, 0], ...a.bottom]), 0], ...when("right", true)]);
}
function dkSide(tree, id, side, edge, px, full) {
  const a = dkAreas(dkTake(tree, id)), own = [{ ids: [id], on: id }, px];
  a[side] = dkFirst(side) === edge ? [own, ...a[side]] : [...a[side], own];
  return dkJoin(a, full);
}

function dkValid(tree) {
  const seen = new Set();
  let views = 0;
  const ok = (n, deep) => {
    if (!n || typeof n !== "object" || deep > 40) return false;
    if (n.view === true) return ++views === 1;
    if (Array.isArray(n.ids)) return n.ids.length > 0 && n.ids.includes(n.on) && n.ids.every((id) => typeof id === "string" && id && !seen.has(id) && seen.add(id));
    if ((n.dir !== "row" && n.dir !== "col") || !Array.isArray(n.kids) || !Array.isArray(n.sizes) || n.kids.length < 2 || n.kids.length !== n.sizes.length) return false;
    return n.kids.every((k) => ok(k, deep + 1)) && n.kids.every((k, i) => dkHasView(k) || dkNum(n.sizes[i], 0) > 0);
  };
  return ok(tree, 0) && views === 1;
}

/* ---------- a whole layout: { v, tree, off, up, float, full, lock, mix, at, out } ----------
   off: hidden. up: floating, the last one on top. float: where each floats. at: where each had its own window.
   out: those that have one, also after the next start. */
const DK_HEIGHT = 270;
const dkWords = (v) => (Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === "string" && x))] : []);
const dkMade = (x) => ({ v: 2, off: [], up: [], float: {}, full: { left: false, right: false }, lock: false, mix: "v", at: {}, out: [], ...x });
const dkList = (dir, ids, weight) => dkSplit(dir, ids.map((id) => [{ ids: [id], on: id }, weight(id)]));

function dkStandard(defs) {
  const row = dkList("row", defs.map((d) => d.id), (id) => defs.find((d) => d.id === id).w || 1);
  return dkMade({ tree: dkJoin({ left: [], right: [], top: [], bottom: [[row, DK_HEIGHT]] }, {}), off: defs.filter((d) => d.extra).map((d) => d.id) });
}
/** The layout as it was kept up to 2.7.6: a row under the preview and a column at the right, as tall as the page. */
function dkFromOld(o, defs) {
  const side = dkWords(o.side), order = dkWords(o.order), hidden = dkWords(o.hidden), extra = dkWords(o.extra), w = o.w && typeof o.w === "object" ? o.w : {};
  defs.forEach((d, i) => { if (!order.includes(d.id)) order.splice(Math.min(i, order.length), 0, d.id); });
  const weight = (id) => dkNum(+w[id], 0) > 0 ? +w[id] : (defs.find((d) => d.id === id) || {}).w || 1;
  const row = dkList("row", order.filter((id) => !side.includes(id)), weight), col = dkList("col", side, weight), full = { left: false, right: side.length > 0 };
  return dkMade({
    full, mix: o.mix === "h" ? "h" : "v", at: o.at && typeof o.at === "object" ? o.at : {},
    tree: dkJoin({ left: [], top: [], bottom: row ? [[row, dkClamp(dkNum(+o.h, 0) || DK_HEIGHT, 160, 600)]] : [], right: col ? [[col, dkClamp(dkNum(+o.sw, 0) || 340, 220, 720)]] : [] }, full),
    off: [...new Set([...hidden, ...defs.filter((d) => d.extra && !extra.includes(d.id)).map((d) => d.id)])],
  });
}
/** Gives a dock that is new here its place, after the one before it in the standard row. */
function dkAdopt(L, defs) {
  let { tree, off } = L;
  defs.forEach((d, i) => {
    const have = dkIds(tree);
    if (have.includes(d.id)) return;
    const own = { ids: [d.id], on: d.id }, by = defs.slice(0, i).reverse().map((x) => x.id).find((id) => have.includes(id));
    const put = (n) => {
      if (!n.kids) return n;
      const at = n.kids.findIndex((k) => k.ids && k.ids.includes(by));
      if (at < 0) return dkMap(n, put);
      if (dkHasView(n)) return dkSplit(n.dir, n.kids.map((k, j) => [j === at ? dkSplit(n.dir === "row" ? "col" : "row", [[k, 1], [own, d.w || 1]]) : k, n.sizes[j]]));
      const pairs = n.kids.map((k, j) => [k, n.sizes[j]]);
      pairs.splice(at + 1, 0, [own, (dkSum(n.sizes) / n.sizes.length) * (d.w || 1)]);
      return dkSplit(n.dir, pairs);
    };
    tree = by ? put(tree) : dkSide(tree, d.id, "bottom", true, DK_HEIGHT, L.full);
    if (d.extra) off = [...off, d.id];
  });
  return tree === L.tree ? L : { ...L, tree, off };
}
const dkIsOld = (o) => ["order", "hidden", "side", "extra"].some((k) => Array.isArray(o[k]));
function dkRead(saved, defs) {
  const o = saved && typeof saved === "object" ? saved : {};
  if (!dkValid(o.tree)) return dkIsOld(o) ? dkFromOld(o, defs) : dkStandard(defs);
  const f = o.float && typeof o.float === "object" ? o.float : {}, float = {};
  for (const [id, b] of Object.entries(f)) if (b && ["x", "y", "w", "h"].every((k) => dkNum(b[k], null) !== null) && b.w > 0 && b.h > 0) float[id] = { x: b.x, y: b.y, w: b.w, h: b.h };
  const full = { left: !!(o.full && o.full.left), right: !!(o.full && o.full.right) };
  return dkAdopt(dkMade({ tree: dkJoin(dkAreas(o.tree), full), off: dkWords(o.off), up: dkWords(o.up).filter((id) => float[id]), float, full, lock: o.lock === true, mix: o.mix === "h" ? "h" : "v", at: o.at && typeof o.at === "object" ? o.at : {}, out: dkWords(o.out) }), defs);
}

/** `land`: { how: "tab", by }, { how: "beside", by, side }, { how: "side", side, edge, px } or { how: "float", box }. */
function dkLand(L, id, land) {
  const off = L.off.filter((v) => v !== id), up = L.up.filter((v) => v !== id);
  if (land.how === "float") return { ...L, off, up: [...up, id], float: { ...L.float, [id]: land.box } };
  const tree = land.how === "tab" ? dkTab(L.tree, id, land.by) : land.how === "beside" ? dkBeside(L.tree, id, land.by, land.side) : dkSide(L.tree, id, land.side, land.edge, land.px, L.full);
  return { ...L, off, up, tree };
}
const dkHome = (L, id) => ({ ...L, up: L.up.filter((v) => v !== id), tree: dkPick(L.tree, id) });
const dkRaise = (L, id) => ({ ...L, up: [...L.up.filter((v) => v !== id), id] });
const dkShow = (L, id, on) => (on ? { ...L, off: L.off.filter((v) => v !== id), tree: dkPick(L.tree, id) } : { ...L, off: [...L.off.filter((v) => v !== id), id] });
function dkFull(L, side, on) {
  const full = { ...L.full, [side]: on };
  return { ...L, full, tree: dkJoin(dkAreas(L.tree), full) };
}

/* ---------- drawing: where everything is in a box of so many pixels ---------- */
/** The tree with only the docks `there` says are to be drawn. `at` and `of` say where a split and its kids are in the whole tree. */
function dkShown(n, there, at = []) {
  if (n.view) return n;
  if (n.ids) { const ids = n.ids.filter(there); return ids.length ? { ids, on: ids.includes(n.on) ? n.on : ids[0] } : null; }
  const kids = n.kids.map((k, i) => [dkShown(k, there, [...at, i]), n.sizes[i], i]).filter((x) => x[0]);
  if (kids.length < 2) return kids.length ? kids[0][0] : null;
  return { dir: n.dir, kids: kids.map((x) => x[0]), sizes: kids.map((x) => x[1]), of: kids.map((x) => x[2]), at };
}
/** `m`: { of(id) and view: the least [w, h], gap: between two docks, tabs: the height of the tabs }. */
function dkLeast(n, m) {
  if (n.view) return m.view;
  if (n.ids) { const all = n.ids.map(m.of); return [Math.max(...all.map((x) => x[0])), Math.max(...all.map((x) => x[1])) + (n.ids.length > 1 ? m.tabs : 0)]; }
  const all = n.kids.map((k) => dkLeast(k, m)), gaps = m.gap * (all.length - 1), i = n.dir === "row" ? 0 : 1, out = [];
  out[i] = dkSum(all.map((x) => x[i])) + gaps;
  out[1 - i] = Math.max(...all.map((x) => x[1 - i]));
  return out;
}
function dkFit(sizes, least, room, view) {
  const all = dkSum(least);
  let out;
  if (all >= room) out = least.map((v) => (v * room) / all);
  else if (view >= 0) {
    out = sizes.map((v, i) => (i === view ? 0 : Math.max(v, least[i])));
    const spare = out.map((v, i) => (i === view ? 0 : v - least[i])), over = dkSum(out) + least[view] - room;
    if (over > 0) out = out.map((v, i) => v - (over * spare[i]) / dkSum(spare));
    out[view] = room - dkSum(out);
  } else {
    const held = sizes.map(() => false);
    for (;;) {
      const free = room - dkSum(least.filter((v, i) => held[i])), shares = dkSum(sizes.filter((v, i) => !held[i]));
      out = sizes.map((v, i) => (held[i] ? least[i] : (free * v) / shares));
      const small = out.map((v, i) => !held[i] && v < least[i] - 1e-6);
      if (!small.includes(true)) break;
      small.forEach((v, i) => { if (v) held[i] = true; });
    }
  }
  let sum = 0, was = 0;
  return out.map((v) => { sum += v; const px = Math.round(sum) - was; was += px; return px; });
}
/** { view, groups: [{ ids, on, x, y, w, h }], borders: [{ key, dir, x, y, w, h, k, px, least, view, split }] } */
function dkPlace(shown, box, m) {
  const P = { box, view: null, groups: [], borders: [] };
  (function put(n, b) {
    if (n.view) { P.view = b; return; }
    if (n.ids) { P.groups.push({ ids: n.ids, on: n.on, ...b }); return; }
    const row = n.dir === "row", i = row ? 0 : 1, view = n.kids.findIndex(dkHasView), least = n.kids.map((k) => dkLeast(k, m)[i]);
    const px = dkFit(n.sizes, least, (row ? b.w : b.h) - m.gap * (n.kids.length - 1), view);
    let at = row ? b.x : b.y;
    n.kids.forEach((k, j) => {
      put(k, row ? { ...b, x: at, w: px[j] } : { ...b, y: at, h: px[j] });
      at += px[j];
      if (j === n.kids.length - 1) return;
      P.borders.push({ key: `${n.at.join(".")}:${n.of[j]}`, dir: n.dir, ...(row ? { ...b, x: at, w: m.gap } : { ...b, y: at, h: m.gap }), k: j, px, least, view, split: n });
      at += m.gap;
    });
  })(shown, box);
  return P;
}
/** Moves a border by so many pixels: what one neighbour gets the other gives. */
function dkPull(tree, border, by) {
  const { k, px, least, view, split } = border, lo = Math.min(0, least[k] - px[k]), hi = Math.max(0, px[k + 1] - least[k + 1]), d = dkClamp(by, lo, hi);
  const next = px.map((v, i) => (i === k ? v + d : i === k + 1 ? v - d : v)), per = view >= 0 ? 1 : dkSum(split.sizes) / dkSum(px);
  const put = (n, at) => {
    if (at.length) return { ...n, kids: n.kids.map((v, i) => (i === at[0] ? put(v, at.slice(1)) : v)) };
    const sizes = [...n.sizes];
    split.of.forEach((of, i) => { if (i !== view) sizes[of] = Math.max(1e-3, next[i] * per); });
    return { ...n, sizes };
  };
  return d ? put(tree, split.at) : tree;
}

const DK_EDGE = 12;
/** Where a dock let go at x, y would land in what `P` shows, or null: there it floats. */
function dkHit(P, x, y, full, tabs) {
  const { box, view } = P, near = (d) => d <= DK_EDGE && d >= -2 * DK_EDGE;
  const within = (v, from, size) => v >= from && v < from + size;
  const tall = (side) => (full[side] ? within(y, box.y, box.h) : within(y, view.y, view.h));
  const wide = x >= (full.left ? view.x : box.x) && x < (full.right ? view.x + view.w : box.x + box.w);
  if (near(x - box.x) && tall("left")) return { how: "side", side: "left", edge: true };
  if (near(box.x + box.w - x) && tall("right")) return { how: "side", side: "right", edge: true };
  if (near(y - box.y) && wide) return { how: "side", side: "top", edge: true };
  if (near(box.y + box.h - y) && wide) return { how: "side", side: "bottom", edge: true };
  const closest = (r, share, lo, hi) => {
    const bw = dkClamp(r.w * share, lo, hi), bh = dkClamp(r.h * share, lo, hi);
    const far = { left: (x - r.x) / bw, right: (r.x + r.w - x) / bw, top: (y - r.y) / bh, bottom: (r.y + r.h - y) / bh };
    const side = DK_SIDES.reduce((a, b) => (far[b] < far[a] ? b : a));
    return far[side] < 1 ? side : "";
  };
  const g = P.groups.find((r) => within(x, r.x, r.w + 1) && within(y, r.y, r.h + 1));
  if (g) {
    const side = g.ids.length > 1 && y >= g.y + g.h - tabs ? "" : closest(g, 0.15, 20, 60);
    return side ? { how: "beside", by: g.on, side } : { how: "tab", by: g.on };
  }
  if (!within(x, view.x, view.w) || !within(y, view.y, view.h)) return null;
  const side = closest(view, 0.2, 48, 120);
  return side ? { how: "side", side, edge: false } : null;
}
/** A floating dock's box, small enough for the page and with its title bar in reach. */
function dkInside(b, box, bar) {
  const w = Math.min(b.w, box.w), h = Math.min(b.h, box.h);
  return { x: Math.round(dkClamp(b.x, 80 - w, box.w - 80)), y: Math.round(dkClamp(b.y, 0, box.h - bar)), w: Math.round(w), h: Math.round(h) };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { DK_VIEW, dkIds, dkTake, dkBeside, dkTab, dkPick, dkSide, dkAreas, dkJoin, dkValid, dkStandard, dkFromOld, dkAdopt, dkRead, dkLand, dkHome, dkRaise, dkShow, dkFull, dkShown, dkLeast, dkFit, dkPlace, dkPull, dkHit, dkInside };
}
