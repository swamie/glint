const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const assert = require("assert");

let def = null;
const Glint = { register: (d) => { def = d; }, ctx: { s: {} }, t: (s) => s, esc: (s) => String(s) };
new Function("Glint", "document", fs.readFileSync(path.join(__dirname, "..", "plugins", "official", "keystrokes", "keystrokes.js"), "utf8"))(Glint, {});
const P = def._pure;
let n = 0;
const check = async (name, fn) => { await fn(); n++; console.log(`ok  ${name}`); };
const pack = (text) => zlib.deflateSync(Buffer.from(text)).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");

(async () => {
  await check("the overlay's key names are Windows key codes", () => {
    assert.deepStrictEqual([P.KEYS.key_a, P.KEYS.key_z, P.KEYS.key_0, P.KEYS.key_9, P.KEYS.key_f1, P.KEYS.key_f24, P.KEYS.key_numpad_0, P.KEYS.key_numpad_9], [65, 90, 48, 57, 112, 135, 96, 105]);
    assert.deepStrictEqual([P.KEYS.key_leftshift, P.KEYS.key_rightshift, P.KEYS.key_leftctrl, P.KEYS.key_rightctrl, P.KEYS.key_leftalt, P.KEYS.key_rightalt, P.KEYS.key_space, P.KEYS.key_tab], [160, 161, 162, 163, 164, 165, 32, 9]);
    assert.strictEqual(Object.keys(P.KEYS).length, 116);
    assert.ok(Object.values(P.KEYS).every((v) => Number.isInteger(v) && v > 0 && v < 256));
  });

  await check("the default layout: its keys, mouse parts and nothing else", async () => {
    const p = await P.parseLink(P.DEFAULT_LINK);
    assert.strictEqual(p.ok, true);
    assert.deepStrictEqual(p.shown.keys, [9, 32, 49, 50, 51, 52, 65, 68, 69, 70, 81, 82, 83, 87, 160, 162, 164]);
    assert.deepStrictEqual(p.shown.buttons, [1, 2]);
    assert.deepStrictEqual([p.shown.wheel, p.shown.moves, p.shown.gamepad], [true, true, false]);
    const q = new URLSearchParams(p.query);
    assert.strictEqual(q.get("key_active_bg_color"), "47bd61");
    assert.strictEqual(q.get("key_font_family"), "ArialPixel");
    assert.strictEqual(JSON.parse(q.get("keyLayout")).length, 22);
    assert.ok(!q.has("cfg") && !q.has("ws") && !q.has("wsauth"));
    assert.ok(p.size.width > 600 && p.size.width < 800 && p.size.height > 250 && p.size.height < 360, JSON.stringify(p.size));
  });

  await check("a link's own address and token are never passed on", async () => {
    const p = await P.parseLink(`https://overlay.girlglock.com/?ws=10.0.0.5:4455&cfg=${pack('wsauth=secret&ws=1.2.3.4:1&keyLayout=[{"type":"key_w","w":1,"h":1,"x":0,"y":0,"label":"W"}]')}`);
    assert.strictEqual(p.ok, true);
    assert.ok(!/ws=|wsauth|secret|10\.0\.0\.5/.test(p.query), p.query);
    assert.deepStrictEqual(p.shown.keys, [87]);
  });

  await check("other shapes of layout: short lists, pairs, a packed layout, a plain link", async () => {
    const tuples = '[["key_w|key_uparrow",1,1,0,0,"W"],["input_history","key_a,key_d;1;100;1;1",1,3,0,0],["mouse_side",1,1,0,0],["scroll_up",1,1,0,0],["gp_lt",1,1,0,0]]';
    const s = P.shownIn(tuples);
    assert.deepStrictEqual(s.keys, [38, 65, 68, 87]);
    assert.deepStrictEqual([s.buttons, s.wheel, s.moves, s.gamepad], [[4, 5], true, false, true]);
    const packed = await P.parseLink(`https://overlay.girlglock.com/?cfg=${pack("key_glow_color=ffffff&keyLayout=" + pack(tuples))}`);
    assert.deepStrictEqual(packed.shown.keys, [38, 65, 68, 87]);
    const plain = await P.parseLink('https://overlay.girlglock.com/?key_bold_font=1&keyLayout=' + encodeURIComponent('[{"type":"key_space","w":3,"h":1,"x":0,"y":0,"label":"constructor mouse_pad_texture"}]'));
    assert.deepStrictEqual([plain.shown.keys, plain.shown.buttons, plain.shown.moves], [[32], [], false]);
    assert.strictEqual(new URLSearchParams(plain.query).get("key_bold_font"), "1");
  });

  await check("the mouse pad that lights up on a click hears the left button", async () => {
    const p = await P.parseLink(`https://overlay.girlglock.com/?cfg=${pack('mouse_trail_highlight_m1=1&keyLayout=[{"type":"mouse_pad","w":5,"h":3,"x":0,"y":0}]')}`);
    assert.deepStrictEqual([p.shown.keys, p.shown.buttons, p.shown.moves], [[], [1], true]);
  });

  await check("links that are refused say why", async () => {
    const why = async (l) => (await P.parseLink(l)).error;
    assert.strictEqual(await why("hello"), "link");
    assert.strictEqual(await why("http://overlay.girlglock.com/?cfg=x"), "host");
    assert.strictEqual(await why("https://overlay.girlglock.com.evil.example/?cfg=x"), "host");
    assert.strictEqual(await why("https://user@overlay.girlglock.com/?cfg=x"), "host");
    assert.strictEqual(await why("https://overlay.girlglock.com:8443/?cfg=x"), "host");
    assert.strictEqual(await why("https://overlay.girlglock.com/?cfg=not-packed"), "read");
    assert.strictEqual(await why("https://overlay.girlglock.com/"), "empty");
    assert.strictEqual(await why("https://overlay.girlglock.com/?customLayoutRow1=w,a,s,d"), "old");
    assert.strictEqual(await why(`https://overlay.girlglock.com/?cfg=${pack('keyLayout=[{"type":"gp_lt","w":1,"h":1,"x":0,"y":0}]')}`), "empty");
  });

  await check("what Glint is asked to show", async () => {
    const p = await P.parseLink(P.DEFAULT_LINK);
    const a = P.specFor(p, { size: 100, opacity: 100, x: null, y: null, width: 0, height: 0 });
    assert.ok(a.url.startsWith("https://overlay.girlglock.com/?") && !a.url.includes("#") && !/[\s"]/.test(a.url));
    assert.deepStrictEqual([a.x, a.y, a.width, a.height, a.zoom, a.opacity], [null, null, p.size.width, p.size.height, 1, 1]);
    const b = P.specFor(p, { size: 150, opacity: 5, x: -1200.4, y: 300, width: 900, height: 400 });
    assert.deepStrictEqual([b.x, b.y, b.width, b.height, b.zoom, b.opacity], [-1200, 300, 900, 400, 1.5, 0.2]);
    const c = P.specFor(p, { size: 9999, x: 5 });
    assert.deepStrictEqual([c.x, c.y, c.zoom, c.width], [null, null, 2, p.size.width * 2]);
  });

  await check("key names for the list", () => {
    assert.deepStrictEqual(["key_w", "key_leftshift", "key_numpad_enter", "key_uparrow", "key_openbracket", "key_f5"].map(P.keyName), ["W", "LEFT SHIFT", "NUMPAD ENTER", "UP ARROW", "OPEN BRACKET", "F5"]);
  });

  console.log(`\n${n} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
