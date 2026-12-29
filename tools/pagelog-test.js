"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const root = path.join(__dirname, "..");
const PORT = 8829;
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json", ".webp": "image/webp", ".woff2": "font/woff2", ".ttf": "font/ttf" };
const server = http.createServer((req, res) => {
  const file = path.join(root, decodeURIComponent(req.url.split("?")[0]));
  if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => (err ? (res.writeHead(404), res.end("not found")) : (res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-store" }), res.end(data))));
});
let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` (${extra})` : ""}`); };
const SHOTS = process.env.SHOTS || "";

(async () => {
  await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
  const browser = await chromium.launch();
  const open = async (lang = "en", viewport = { width: 1100, height: 700 }) => {
    const page = await (await browser.newContext({ viewport, deviceScaleFactor: 2 })).newPage();
    await page.goto(`http://127.0.0.1:${PORT}/ui/index.html`);
    await page.waitForFunction(() => typeof S === "object" && S.status && S.settings);
    await page.evaluate(async (l) => {
      await glintLoadLanguage(l); glintSetLanguage(l); S.settings.language = l; render();
      window.LOGGED = [];
      const real = window.__TAURI__.core.invoke;
      window.__TAURI__.core.invoke = (cmd, args) => { if (cmd !== "ui_log") return real(cmd, args); LOGGED.push(args.text); return Promise.resolve(); };
    }, lang);
    return page;
  };
  const page = await open();
  const logged = (fn) => page.evaluate(async (code) => {
    LOGGED.length = 0;
    setTimeout(eval(`(${code})`), 0);
    await new Promise((r) => setTimeout(r, 120));
    return LOGGED.slice();
  }, fn.toString());

  let l = await logged(() => { null.title; });
  check("an error of the page is in the log, with its kind", l.length === 1 && /^error: TypeError: Cannot read properties of null \(reading 'title'\)/.test(l[0]), JSON.stringify(l));
  l = await logged(() => { null.title; });
  check("the same error a second time is not", l.length === 0, JSON.stringify(l));
  l = await logged(() => { Promise.reject("my ex Sarah.mp4 could not be read"); });
  check("a text from the backend is counted, not quoted", l.length === 1 && l[0] === "unhandled rejection: a text of 33 characters", JSON.stringify(l));
  l = await logged(() => { Promise.reject(new Error("Sarah rage quits is gone")); });
  check("the words of Glint's own errors stay out", l.length === 1 && /^unhandled rejection: Error( at |$)/.test(l[0]) && !/Sarah/.test(l[0]), JSON.stringify(l));
  l = await logged(() => { JSON.parse('Sarah "rage" quits'); });
  check("what a file held stays out of a parse error", l.length === 1 && /SyntaxError/.test(l[0]) && !/Sarah|rage/.test(l[0]), JSON.stringify(l));
  l = await logged(() => { document.querySelector("[data-x=Sarah quits]"); });
  check("a selector stays out of its error", l.length === 1 && /^error: SyntaxError: /.test(l[0]) && !/Sarah/.test(l[0]), JSON.stringify(l));
  l = await logged(() => { for (let i = 0; i < 60; i++) Promise.reject("x".repeat(i)); });
  check("20 at most in one run", l.length === 15 && l[14].endsWith("(the last one written in this run)"), `${l.length}`);

  for (const lang of ["en", "ko", "el"]) {
    const p = await open(lang);
    const said = await p.evaluate(() => { const text = t("{card} could not do this export. It goes on with the CPU, which takes longer.", { card: "AMD AMF" }); return text; });
    check(`${lang}: the message for an export that goes on with the CPU names the card`, said.includes("AMD AMF") && !said.includes("{") && (lang === "en") === said.startsWith("AMD AMF could"), said);
    await p.click(".bug-btn");
    const note = await p.locator(".bug-check small").textContent();
    check(`${lang}: the bug report says what it leaves out, the box is ticked`, note.length > 8 && (lang === "en") === note.startsWith("Without") && await p.locator(".bug-inc-log").isChecked(), note);
    if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `bug-report-${lang}.png`) });
    await p.context().close();
  }
  await browser.close();
  server.close();
  console.log(failed ? `${failed} failed` : "all passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
