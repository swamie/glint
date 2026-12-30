const http = require("http");
const fs = require("fs");
const path = require("path");
const ui = path.join(__dirname, "..", "ui");
const { keyLabelFrom, kbKeyOk } = require(path.join(ui, "keylabel.js"));

let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` (${extra})` : ""}`); };
const eq = (name, got, want) => check(name, got === want, `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

// What navigator.keyboard.getLayoutMap() gives: code -> the character typed without Shift.
const letters = Object.fromEntries("abcdefghijklmnopqrstuvwxyz".split("").map((c) => ["Key" + c.toUpperCase(), c]));
const digits = Object.fromEntries("0123456789".split("").map((d) => ["Digit" + d, d]));
const US = { ...letters, ...digits, Backquote: "`", Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]", Backslash: "\\", Semicolon: ";", Quote: "'", Comma: ",", Period: ".", Slash: "/" };
const SV = { ...letters, ...digits, Backquote: "§", Minus: "+", Equal: "´", BracketLeft: "å", BracketRight: "¨", Backslash: "'", Semicolon: "ö", Quote: "ä", Comma: ",", Period: ".", Slash: "-", IntlBackslash: "<" };

eq("US: Equal is =", keyLabelFrom("Equal", US), "=");
eq("Swedish: Equal is ´", keyLabelFrom("Equal", SV), "´");
eq("Swedish: Minus is +", keyLabelFrom("Minus", SV), "+");
eq("Swedish: BracketLeft is Å", keyLabelFrom("BracketLeft", SV), "Å");
eq("Swedish: Quote is Ä", keyLabelFrom("Quote", SV), "Ä");
eq("Swedish: Semicolon is Ö", keyLabelFrom("Semicolon", SV), "Ö");
eq("Swedish: Slash is -", keyLabelFrom("Slash", SV), "-");
eq("Swedish: the ISO key is <", keyLabelFrom("IntlBackslash", SV), "<");
eq("a Map works like an object", keyLabelFrom("Equal", new Map(Object.entries(SV))), "´");
eq("dead key given as a joining accent", keyLabelFrom("Equal", { ...SV, Equal: "́" }), "´");
eq("letters stay capitals", keyLabelFrom("KeyG", SV), "G");
eq("French: KeyQ is A", keyLabelFrom("KeyQ", { ...US, KeyQ: "a", KeyA: "q" }), "A");
eq("German: ß is not turned into SS", keyLabelFrom("Minus", { ...US, Minus: "ß" }), "ß");
eq("digits", keyLabelFrom("Digit5", SV), "5");
eq("the layout has no entry: the key's name", keyLabelFrom("Equal", { ...SV, Equal: undefined }), "Equal");
eq("the layout has no entry: a letter's name", keyLabelFrom("KeyG", {}), "G");
eq("no layout at all: US labels as before", keyLabelFrom("Equal", null), "=");
eq("no layout at all: letters", keyLabelFrom("KeyG", null), "G");
for (const [code, label] of [["F8", "F8"], ["ArrowLeft", "Left"], ["PageUp", "PgUp"], ["Numpad5", "Num 5"], ["NumpadAdd", "Num +"], ["Space", "Space"], ["PrintScreen", "PrtSc"]]) {
  eq(`${code} is the same on every layout`, keyLabelFrom(code, SV), label);
  eq(`${code} without a layout`, keyLabelFrom(code, null), label);
}
eq("no key", keyLabelFrom("", SV), "");

const rs = (f) => fs.readFileSync(path.join(__dirname, "..", "src-tauri", "src", f), "utf8");
const hot = rs("hotkeys.rs");
const fn = hot.slice(hot.indexOf("pub fn vk_from_code"), hot.indexOf("pub fn set_binds"));
const named = [...fn.matchAll(/^\s*"([A-Za-z]+)" => 0x/gm)].map((m) => m[1]);
const typing = [...rs("keymap.rs").matchAll(/^\s*\("([A-Za-z0-9]+)", 0x[0-9A-F]+, 0x[0-9A-F]+\),/gm)].map((m) => m[1]);
const mouse = [...(/^const MOUSE.*$/m.exec(hot) || [""])[0].matchAll(/"(\w+)"/g)].map((m) => m[1]);
eq("the backend's mouse buttons: the middle and both side ones", mouse.join(), "Mouse3,Mouse4,Mouse5");
eq("a side button's label", keyLabelFrom("Mouse4", SV), "Mouse 4");
const backend = [...named, ...mouse, ...typing, ...Array.from({ length: 24 }, (_, i) => `F${i + 1}`), ...Array.from({ length: 10 }, (_, i) => `Numpad${i}`)];
check("backend lists were read", named.length > 15 && typing.length === 48, `${named.length} named, ${typing.length} typing`);
check("every backend key is accepted by the page", backend.every(kbKeyOk), backend.filter((c) => !kbKeyOk(c)).join(" "));
const more = ["F0", "F25", "KeyÅ", "Numpad10", "NumpadEnter", "Escape", "ContextMenu", "IntlRo", "NumLock", "MediaPlayPause", "Dead", "å", "Mouse1", "Mouse2", "Mouse6", ""];
check("keys the backend cannot hear are not accepted", more.every((c) => !kbKeyOk(c)), more.filter(kbKeyOk).join(" "));
check("F keys in the backend stop at F24", /\(1\.\.=24\)/.test(fn));

const { chromium } = require("playwright");
const PORT = 8833;
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split("?")[0]);
  const file = path.join(ui, rel === "/" ? "index.html" : rel);
  if (!file.startsWith(ui)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end("not found"); }
    res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-store" });
    res.end(data);
  });
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SHOTS = process.env.SHOTS;

(async () => {
  await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(({ US, SV }) => {
    window.__layouts = { US, SV };
    window.__layout = "SV";
    Object.defineProperty(navigator, "keyboard", { configurable: true, value: { getLayoutMap: async () => new Map(Object.entries(window.__layouts[window.__layout])) } });
  }, { US, SV });
  await page.goto(`http://127.0.0.1:${PORT}/index.html`);
  await page.waitForFunction(() => typeof S !== "undefined" && S.settings && S.clips?.length);
  await page.evaluate(() => {
    window.__fired = [];
    window.__sent = [];
    const real = window.__TAURI__.core.invoke;
    window.__TAURI__.core.invoke = (cmd, args) => {
      if (cmd === "window_left") window.__sent.push("left");
      if (cmd !== "window_key") return real(cmd, args);
      window.__sent.push(`${args.code} ${args.down ? "down" : "up"}`);
      const fits = S.settings.keybinds.filter((k) => k.key === args.code && !(k.ctrl && !args.ctrl) && !(k.shift && !args.shift) && !(k.alt && !args.alt) && !(k.win && !args.win));
      if (args.down && fits.length) window.__fired.push(fits.sort((a, b) => (b.ctrl + b.shift + b.alt + b.win) - (a.ctrl + a.shift + a.alt + a.win))[0].id);
      return Promise.resolve();
    };
    localStorage.setItem("glint.tour", "done");
    document.querySelector(".tour, .wn-dlg")?.remove();
    S.settings.clip_press = "single";
    S.settings.keybinds = [{ id: "a", ctrl: false, shift: false, alt: false, win: false, key: "", action: "clip", seconds: 30, monitor: -1 }];
    S.page = "keybinds";
    render();
  });
  const rowText = (i) => page.evaluate((i) => document.querySelectorAll(".kb-row")[i]?.querySelector(".kb-keys")?.textContent.trim(), i);
  const rowWarn = (i) => page.evaluate((i) => [...document.querySelectorAll(".kb-row")[i]?.querySelectorAll(".kb-warn") || []].map((w) => w.textContent).join(" | "), i);
  const key = (type, code, k, mods = {}) => page.evaluate(({ type, code, k, mods }) => {
    const e = new KeyboardEvent(type, { code, key: k, bubbles: true, cancelable: true, ...mods });
    document.body.dispatchEvent(e);
    return e.defaultPrevented;
  }, { type, code, k, mods });
  const press = async (code, k, mods) => { const stopped = await key("keydown", code, k, mods); await key("keyup", code, k, mods); return stopped; };
  const bind = async (i, code, k, mods) => {
    await page.evaluate((i) => document.querySelectorAll('.kb-row [data-act="capture"]')[i].click(), i);
    await page.waitForFunction(() => S.capturing !== null);
    const stopped = await key("keydown", code, k, mods);
    await sleep(150);
    return stopped;
  };
  const fired = () => page.evaluate(() => { const f = window.__fired; window.__fired = []; return f.join(","); });

  // The dead key ´ (physical "Equal"): event.key is "Dead", the bind is the physical key.
  const stopped = await bind(0, "Equal", "Dead");
  check("the dead key press is stopped, so it does not join the next letter", stopped);
  eq("the bind is the physical key", await page.evaluate(() => S.settings.keybinds[0].key), "Equal");
  eq("the row shows ´", await rowText(0), "´");
  check("the top bar shows ´", /´/.test(await page.evaluate(() => document.querySelector("#btn-clip .clip-keys")?.textContent || "")));
  await press("Minus", "+");
  eq("+ pressed: nothing fires", await fired(), "");
  await press("Equal", "Dead");
  eq("´ pressed: the clip fires", await fired(), "a");

  await bind(0, "Minus", "+");
  eq("the row shows +", await rowText(0), "+");
  await press("Equal", "Dead");
  eq("´ pressed: nothing fires", await fired(), "");
  await press("Minus", "+");
  eq("+ pressed: the clip fires", await fired(), "a");

  for (const [code, ch, label] of [["BracketLeft", "å", "Å"], ["Quote", "ä", "Ä"], ["Semicolon", "ö", "Ö"]]) {
    await bind(0, code, ch);
    eq(`${ch}: saved as ${code}`, await page.evaluate(() => S.settings.keybinds[0].key), code);
    eq(`${ch}: the row shows ${label}`, await rowText(0), label);
    await press(code, ch);
    eq(`${ch} pressed: the clip fires`, await fired(), "a");
    for (const [other, k] of [["Equal", "Dead"], ["BracketRight", "Dead"], ["Backquote", "§"]]) await press(other, k);
    eq(`${ch}: the keys around it do not fire`, await fired(), "");
  }
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "swedish-keys.png"), clip: { x: 0, y: 0, width: 1400, height: 520 } });

  const sent = () => page.evaluate(() => { const f = window.__sent; window.__sent = []; return f.join(", "); });
  await sent();
  await key("keydown", "Semicolon", "ö");
  await page.evaluate(() => document.body.dispatchEvent(new KeyboardEvent("keydown", { code: "Semicolon", key: "ö", repeat: true, bubbles: true })));
  check("a repeat of a bound key does not reach the window's own shortcuts", await page.evaluate(() => { const e = new KeyboardEvent("keydown", { code: "Semicolon", key: "ö", repeat: true, bubbles: true, cancelable: true }); document.body.dispatchEvent(e); return e.defaultPrevented; }));
  await key("keyup", "Semicolon", "ö");
  await press("BracketLeft", "å");
  eq("Glint gets the press and the release of a key it knows, no repeats and no other keys", await sent(), "Semicolon down, Semicolon up");
  await key("keyup", "Semicolon", "ö");
  eq("a key pressed in another window and let go in this one is told", await sent(), "Semicolon up");
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  eq("the window that loses the focus tells it", await sent(), "left");

  const row = () => page.evaluate(() => { const r = document.querySelector(".kb-row"); return { add: !!r.querySelector(".kb-hold-add"), held: r.querySelector('[data-kbf="hold_action"]')?.value || "", len: r.querySelector('[data-kbf="hold_seconds"]')?.value || "", time: !!document.querySelector('[data-set="clip_hold_ms"]') }; });
  const saved = () => page.evaluate(() => { const k = S.settings.keybinds[0]; return [k.action, k.hold_action || "", k.hold_seconds || ""].join(" "); });
  const same = async (name, want) => eq(name, JSON.stringify(await row()), JSON.stringify(want));
  await page.evaluate(() => { S.settings.clip_press = "single"; render(); });
  await same("a keybind without a second action has one quiet button for it", { add: true, held: "", len: "", time: false });
  await page.click('.kb-row [data-act="kb-hold"]');
  await sleep(100);
  await same("When held: recording first, and the hold time shows", { add: false, held: "record", len: "", time: true });
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "when-held.png"), clip: { x: 0, y: 0, width: 1400, height: 520 } });
  await page.selectOption('.kb-row [data-kbf="hold_action"]', "clip");
  await page.selectOption('.kb-row [data-kbf="hold_seconds"]', "300");
  eq("another clip length for holding is saved", await saved(), "clip clip 300");
  await page.evaluate(() => { S.settings.clip_press = "hold"; render(); });
  check("with the clip key on Hold, the row says that a tap still saves", /a tap saves the clip/.test(await rowWarn(0)), await rowWarn(0));
  await page.evaluate(() => { S.settings.clip_press = "single"; S.settings.keybinds[0].action = "record"; render(); });
  check("holding does not offer what the tap does already", await page.evaluate(() => ![...document.querySelector('[data-kbf="hold_action"]').options].some((o) => o.value === "record")));
  await page.evaluate(() => { S.settings.keybinds[0].action = "clip"; render(); });
  eq("the buffer is planned for the longer clip", await page.evaluate(() => maxSecs()), 300);
  await page.evaluate(() => { S.settings.keybinds.push({ ...S.settings.keybinds[0], id: "c", action: "toggle", hold_action: "" }); render(); });
  check("the same key twice warns", /Only the first/.test(await rowWarn(1)) && !/When held/.test(await rowWarn(1)), await rowWarn(1));
  await page.click('.kb-row [data-act="kb-hold-off"]');
  await sleep(100);
  await same("it can be removed", { add: true, held: "", len: "", time: false });
  check("the warning then names the way to do both", /When held/.test(await rowWarn(1)), await rowWarn(1));
  await page.evaluate(() => { S.settings.keybinds.pop(); S.settings.keybinds[0].action = "plugin:recording:ptt"; render(); });
  await same("a plugin's key has no second action", { add: false, held: "", len: "", time: false });
  await page.evaluate(() => { S.settings.keybinds[0].action = "clip"; S.settings.keybinds[0].seconds = 30; render(); });
  await fired();

  await bind(0, "Equal", "Dead");
  eq("Swedish: ´", await rowText(0), "´");
  await page.evaluate(() => { window.__layout = "US"; });
  await page.waitForFunction(() => document.querySelector(".kb-row .kb-keys")?.textContent.trim() === "=", null, { timeout: 5000 }).catch(() => {});
  eq("US: the same bind shows =", await rowText(0), "=");
  eq("the saved key did not change", await page.evaluate(() => S.settings.keybinds[0].key), "Equal");
  await press("Equal", "=");
  eq("US: the same physical key fires", await fired(), "a");
  await page.evaluate(() => { window.__layout = "SV"; });
  await page.waitForFunction(() => document.querySelector(".kb-row .kb-keys")?.textContent.trim() === "´", null, { timeout: 5000 }).catch(() => {});
  eq("back on Swedish: ´ again", await rowText(0), "´");

  const button = (n, mods = {}) => page.evaluate(({ n, mods }) => { const e = new MouseEvent("mousedown", { button: n, bubbles: true, cancelable: true, ...mods }); document.body.dispatchEvent(e); return e.defaultPrevented; }, { n, mods });
  const unbound = await page.evaluate(() => S.settings.keybinds[0].key);
  check("a side button outside of choosing a key does nothing", !(await button(3)) && (await page.evaluate(() => S.settings.keybinds[0].key)) === unbound);
  await page.evaluate(() => document.querySelector('.kb-row [data-act="capture"]').click());
  await page.waitForFunction(() => S.capturing !== null);
  await button(0);
  check("the left button is no key", (await page.evaluate(() => S.capturing)) === 0);
  await button(3, { ctrlKey: true });
  await sleep(150);
  eq("a side button becomes the key", await page.evaluate(() => { const k = S.settings.keybinds[0]; return `${k.ctrl} ${k.key} ${S.capturing}`; }), "true Mouse4 null");
  eq("the row shows it", await rowText(0), "CtrlMouse 4");
  eq("without a warning", await rowWarn(0), "");

  // AltGr is Ctrl + Alt on Windows.
  await bind(0, "Digit2", "@", { ctrlKey: true, altKey: true });
  check("Ctrl + Alt with a typing key warns about AltGr", /AltGr/.test(await rowWarn(0)), await rowWarn(0));
  await bind(0, "F8", "F8", { ctrlKey: true, altKey: true });
  check("Ctrl + Alt + F8 has no AltGr warning", !/AltGr/.test(await rowWarn(0)), await rowWarn(0));

  await page.evaluate(() => { S.settings.keybinds[0] = { ...S.settings.keybinds[0], ctrl: false, alt: false, key: "IntlRo" }; S.settings.keybinds.push({ id: "b", ctrl: false, shift: false, alt: false, win: false, key: "F9", action: "toggle", seconds: 30, monitor: -1 }); render(); });
  eq("unknown key: the row says so", await rowWarn(0), "Rebind this key");
  eq("a good row has no notice", await rowWarn(1), "");
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "rebind-notice.png"), clip: { x: 0, y: 0, width: 1400, height: 520 } });

  await page.evaluate(() => { S.settings.keybinds = [{ id: "old", ctrl: false, shift: true, alt: false, win: false, key: "F8", action: "clip", seconds: 60, monitor: -1 }, { id: "old2", ctrl: false, shift: false, alt: false, win: false, key: "KeyG", action: "toggle", seconds: 30, monitor: -1 }]; render(); });
  eq("old bind: Shift + F8", await rowText(0), "ShiftF8");
  eq("old bind: G", await rowText(1), "G");
  await press("F8", "F8", { shiftKey: true });
  eq("old bind fires", await fired(), "old");

  for (const [lang, text] of [["ko", "이 키를 다시 지정하세요"], ["el", "Ορίστε ξανά αυτό το πλήκτρο"]]) {
    await page.evaluate(async (lang) => { await glintLoadLanguage(lang); glintSetLanguage(lang); S.settings.keybinds[0].key = "IntlRo"; render(); }, lang);
    eq(`${lang}: Rebind this key`, await rowWarn(0), text);
  }

  check("no page errors", errors.length === 0, errors.join(" | "));
  await browser.close();
  server.close();
  console.log(failed ? `${failed} FAILED` : "all passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
