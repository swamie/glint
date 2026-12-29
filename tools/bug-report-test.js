"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const ui = path.join(__dirname, "..", "ui");
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split("?")[0]);
  const file = path.join(ui, rel === "/" ? "index.html" : rel);
  if (!file.startsWith(ui)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => { res.writeHead(err ? 404 : 200, { "Content-Type": types[path.extname(file)] || "application/octet-stream" }); res.end(data); });
});
let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` (${extra})` : ""}`); };
const SHOTS = process.env.SHOTS || "";

(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1100, height: 700 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/index.html`);
  await page.waitForFunction(() => typeof S === "object" && S.status && S.settings);
  const send = page.locator(".bug-send");
  const reports = () => page.evaluate(() => window.__mockCalls.filter(([cmd]) => cmd === "send_bug_report").map(([, args]) => args));
  const done = page.locator(".bug-done");

  await page.locator("#bug-slot .bug-btn").click();
  await send.waitFor();
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "empty.png") });
  check("Send is on with nothing typed", await send.isEnabled());
  check("no text about a minimum", !/\d+ characters/.test(await page.locator(".bug-box").innerText()));
  if (await send.isEnabled()) await send.click();
  check("an empty report is sent", await done.waitFor({ timeout: 3000 }).then(() => true, () => false));
  check("it holds no text, and the log as ticked", (await reports()).length === 1 && (await reports())[0].text === "" && (await reports())[0].includeLog === true);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "sent.png") });
  await page.keyboard.press("Escape");

  await page.locator("#bug-slot .bug-btn").click();
  await page.locator(".bug-text").fill("  hi ");
  await page.keyboard.press("Control+Enter");
  await done.waitFor({ timeout: 3000 }).catch(() => {});
  check("two letters are sent as typed", (await reports())[1]?.text === "hi");
  await page.keyboard.press("Escape");

  await page.evaluate(() => sgOpen());
  check("an empty suggestion can still not be sent", await page.locator(".sg-send").isDisabled());

  check("no page errors", errors.length === 0, errors.join(" | "));
  await browser.close();
  server.close();
  console.log(failed ? `${failed} FAILED` : "all passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
