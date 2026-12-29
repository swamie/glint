"use strict";
const fs = require("fs");
const http = require("http");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const read = (...p) => fs.readFileSync(path.join(root, ...p), "utf8");
let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` (${extra})` : ""}`); };
const higher = (a, b) => { const [x, y] = [a, b].map((v) => v.split(".").map(Number)); const i = x.findIndex((n, k) => n !== y[k]); return i >= 0 && x[i] > y[i]; };

const { names, verName } = vm.runInNewContext(`${read("ui", "versions.js")}\n({ names: GLINT_VERSIONS, verName });`);
const released = [...read("ui", "changelog.js").matchAll(/^ {4}version: "([^"]+)"/gm)].map((m) => m[1]);
const pairs = Object.entries(names);
const now = /^version = "(.+)"/m.exec(read("src-tauri", "Cargo.toml"))[1];

const without = released.filter((v) => !v.startsWith("0.") && !names[v]);
check("every release since 2.0.0 in What's new has a name", released.length > 50 && !without.length, without.join(", "));
check("numbers and names are three plain numbers", pairs.flat().every((v) => /^\d+\.\d+\.\d+$/.test(v)));
check("the names rise with the numbers", pairs.every(([n, name], i) => !i || (higher(n, pairs[i - 1][0]) && higher(name, pairs[i - 1][1]))));
check("after .10 the middle number goes up", pairs.every(([, name]) => Number(name.split(".")[2]) <= 10));
check("this version has a name", !!names[now], now);
check("tauri.conf.json has the same number", JSON.parse(read("src-tauri", "tauri.conf.json")).version === now);
check("no release has a higher number than this version", released.every((v) => !higher(v, now)));
check("the scripts can read every line", pairs.every(([n, name]) => new RegExp(`^ *"${n.replace(/\./g, "\\.")}": *"${name.replace(/\./g, "\\.")}"`, "m").test(read("ui", "versions.js"))));
check("a private build keeps its suffix, an unknown number stays", verName("2.7.1-dev.share") === "2.1.0-dev.share" && verName("99.1.2") === "99.1.2" && verName("0.1.70") === "0.1.70" && verName(undefined) === "");

const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const file = path.join(root, decodeURIComponent(req.url.split("?")[0]));
  if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => { res.writeHead(err ? 404 : 200, { "Content-Type": types[path.extname(file)] || "application/octet-stream" }); res.end(data); });
});
const SHOTS = process.env.SHOTS || "";

async function pages() {
  const { chromium } = require("playwright");
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const at = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1100, height: 700 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const shot = (name) => SHOTS && page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  await page.goto(`${at}/ui/index.html`);
  await page.waitForFunction(() => typeof S === "object" && S.status && S.settings);
  await page.waitForTimeout(500);
  await page.evaluate(() => { S.version = "2.7.1"; updInfo = { current: "2.7.1", latest: "2.7.1", available: false }; updRender(); wnClose(); wnOpen(); });
  const shown = await page.locator(".wn-ver").allInnerTexts();
  check("What's new shows the names", shown[0] === `Version ${await page.evaluate(() => verName(wnReleases()[0].version))}` && ["Version 2.1.0", "Version 2.0.10", "Version 2.0.0"].every((v) => shown.includes(v)) && !shown.some((v) => /2\.[2-9]\./.test(v)), shown.slice(0, 12).join(", "));
  check("the logo's tooltip shows the name", (await page.locator("#ver").getAttribute("title")) === "Glint v2.1.0");
  await shot("whats-new");
  await page.evaluate(() => { updInfo = { current: "2.7.1", current_name: "2.1.0", latest: "2.9.0", latest_name: "2.1.3", available: true }; updRender(); });
  check("the update button names the new version as its release does", /Update to v2\.1\.3/.test(await page.locator(".wn-update").innerText()));
  await shot("update-button");
  await page.locator('[data-upd="install"]').click();
  check("so does the question", /2\.1\.3 is available \(you have 2\.1\.0\)/.test(await page.locator("#confirm").innerText()));
  await shot("update-question");
  await page.locator('#confirm [data-c="no"]').click();
  await page.evaluate(() => wnClose());
  await page.waitForTimeout(100);
  const seen = await page.evaluate(() => { updMarkSeen(); return localStorage.getItem("glint.updateSeen"); });
  check("what was seen is kept by number", seen === "2.9.0", seen);
  await page.evaluate(() => { S.page = "settings"; S.setQ = "version"; render(); });
  check("Settings shows the name", (await page.locator("#view").innerText()).includes("Glint 2.1.0"));
  await shot("settings");
  check("no page errors", !errors.length, errors.join(" | "));

  const site = await browser.newPage();
  const release = async (name) => {
    await site.route("https://api.github.com/**", (r) => r.fulfill({ json: { tag_name: "v2.7.2", name }, headers: { "Access-Control-Allow-Origin": "*" } }));
    await site.goto(`${at}/website/index.html`);
    const el = site.locator("[data-version]");
    await el.waitFor({ timeout: 5000 });
    return el.innerText();
  };
  const [named, plain] = [await release("Glint 2.1.1"), await release("Fixes")];
  check("the website shows the release's name, else its number", named === "v2.1.1" && plain === "v2.7.2", `${named}, ${plain}`);
  await browser.close();
  server.close();
}

(async () => {
  if (!process.argv.includes("--list")) await pages();
  console.log(failed ? `${failed} FAILED` : "all passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
