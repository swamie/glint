const path = require("path");
const ov = require(path.join(__dirname, "..", "ui", "overlays.js"));
let fails = 0;
const ok = (c, msg) => { console.log((c ? "ok   " : "FAIL ") + msg); if (!c) fails++; };
const near = (a, b) => Math.abs(a - b) < 1e-6;
const measure = (text, px) => text.length * px * 0.5;
const W = 1280, H = 720;
const base = { id: "t1", kind: "text", from: 0, to: 5, x: 0.5, y: 0.2, text: "hello\nwide line here", size: 0.07, outline: true };

ok(!("align" in ov.ovNorm({ ...base })), "left is the default and is not stored");
ok(ov.ovNorm({ ...base, align: "center" }).align === "center", "center is kept");
ok(ov.ovNorm({ ...base, align: "right" }).align === "right", "right is kept");
ok(!("align" in ov.ovNorm({ ...base, align: "justify" })), "an unknown alignment falls back to left");

const L = ov.ovTextBox(base, W, H, measure);
const C = ov.ovTextBox({ ...base, align: "center" }, W, H, measure);
const R = ov.ovTextBox({ ...base, align: "right" }, W, H, measure);
ok(near(L.x, 0.5 * W) && near(C.x, 0.5 * W - L.w / 2) && near(R.x, 0.5 * W - L.w), "x is the left edge, middle or right edge of the lines");

for (const a of ["center", "right", "left"]) {
  const x = (L.x + L.w * (a === "center" ? 0.5 : a === "right" ? 1 : 0)) / W;
  const b = ov.ovTextBox({ ...base, x, ...(a === "left" ? {} : { align: a }) }, W, H, measure);
  ok(near(b.x, L.x) && near(b.w, L.w), `switching to ${a} keeps the box where it was`);
}

const hR = ov.ovHandles({ ...base, align: "right" }, W, H, measure);
ok(hR.length === 1 && hR[0].k === "sw" && near(hR[0].x, R.x), "a right aligned text has its handle on the left");
ok(ov.ovHandles(base, W, H, measure)[0].k === "se", "a left aligned text keeps its handle on the right");

const r0 = { ...base, align: "right" };
const big = ov.ovResized(r0, "sw", (R.x - 100) / W, (R.y + R.h) / H, W, H, measure);
const RB = ov.ovTextBox(big, W, H, measure);
ok(big.size > r0.size && near(RB.x + RB.w, R.x + R.w), "resizing a right aligned text grows it to the left");
const small = ov.ovResized(r0, "sw", (R.x + 60) / W, (R.y + R.h * 0.5) / H, W, H, measure);
ok(small.size < r0.size, "dragging the handle right makes it smaller");

const made = ov.ovMake("text", { color: "#ffffff", size: 7, outline: true, font: "", align: "right" }, [0.3, 0.3], [0.3, 0.3], 10);
ok(made.align === "right", "a new text takes the tool's alignment");
ok(!("align" in ov.ovMake("text", { color: "#ffffff", size: 7, outline: true, font: "", align: "left" }, [0.3, 0.3], [0.3, 0.3], 10)), "a new left text stores no alignment");

process.exit(fails ? 1 : 0);
