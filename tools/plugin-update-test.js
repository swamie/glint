const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { chromium } = require("playwright");

const root = path.join(__dirname, "..");
const PORT = 8797;
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");

const files = (version) => ({
  "plugin.json": JSON.stringify({ id: "demo", name: "Demo", version, description: "Test plugin", author: "Glint developers", ui: "demo.js" }),
  "demo.js": `Glint.register({ busy: () => localStorage.getItem("demoBusy") === "1" }); window.__demoVersion = "${version}";`,
});
const listing = (version, broken) => {
  const f = files(version);
  return { id: "demo", name: "Demo", description: "Test plugin", author: "Glint developers", version, min_glint: "", icon: "", tag: "", locked: false,
    files: Object.entries(f).map(([p, body]) => ({ path: p, sha256: broken && p === "demo.js" ? "0".repeat(64) : sha(body), size: Buffer.byteLength(body) })) };
};
let listed = "0.1.0", broken = false, retired = false;

const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json", ".webp": "image/webp" };
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split("?")[0]);
  const send = (body, type) => { res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" }); res.end(body); };
  if (rel === "/plugins/index.json") return send(JSON.stringify(retired ? { schema: 1, plugins: [], retired: ["demo"] } : { schema: 1, plugins: [listing(listed, broken)] }), "application/json");
  const m = /^\/plugins\/official\/demo\/(.+)$/.exec(rel);
  if (m) { const body = files(listed)[m[1]]; return body ? send(body, "text/plain") : (res.writeHead(404), res.end()); }
  const file = path.join(root, rel === "/" ? "index.html" : rel);
  if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => (err ? (res.writeHead(404), res.end("not found")) : send(data, types[path.extname(file)] || "application/octet-stream")));
});

let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` (${extra})` : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stored = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("glint.mockPlugins") || "{}").demo?.manifest.version || "");

async function open(ctx) {
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.log("page error:", e.message));
  await page.goto(`http://127.0.0.1:${PORT}/ui/index.html`);
  await page.waitForFunction(() => typeof PLUG !== "undefined" && PLUG.ready && S.settings);
  return page;
}

(async () => {
  await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 } });
  await ctx.addInitScript(() => { window.__mockAutoDelay = 500; window.__mockAutoRetry = 3000; });
  try {
    let page = await open(ctx);
    await page.evaluate(() => invoke("plugin_install", { id: "demo", code: null }));
    check("0.1.0 is installed", (await stored(page)) === "0.1.0");

    listed = "0.1.1";
    await page.reload();
    await page.waitForFunction(() => typeof PLUG !== "undefined" && PLUG.ready);
    await page.waitForFunction(() => document.querySelector("#flash")?.textContent.includes("updated to 0.1.1"), null, { timeout: 8000 }).catch(() => {});
    check("1. the plugin was updated with no click", (await stored(page)) === "0.1.1");
    check("1. a toast says so", /Demo updated to 0\.1\.1/.test(await page.textContent("#flash")));
    check("1. the window keeps the script it loaded until it opens again", (await page.evaluate(() => window.__demoVersion)) === "0.1.0");
    await page.reload();
    await page.waitForFunction(() => typeof PLUG !== "undefined" && PLUG.ready);
    check("1. the next time the window opens it runs 0.1.1", (await page.evaluate(() => window.__demoVersion)) === "0.1.1");
    await page.close();

    listed = "0.1.2";
    page = await open(ctx);
    await page.evaluate(() => localStorage.setItem("demoBusy", "1"));
    await page.reload();
    await page.waitForFunction(() => typeof PLUG !== "undefined" && PLUG.ready);
    await sleep(2000);
    check("2. a busy plugin is reported to the backend", (await page.evaluate(() => window.__mockBusy || [])).includes("demo"));
    check("2. a busy plugin is not updated", (await stored(page)) === "0.1.1");
    await page.evaluate(() => localStorage.removeItem("demoBusy"));
    await page.waitForFunction(() => document.querySelector("#flash")?.textContent.includes("updated to 0.1.2"), null, { timeout: 12000 }).catch(() => {});
    check("2. it is updated once it is free", (await stored(page)) === "0.1.2");
    await page.close();

    listed = "0.1.3";
    page = await ctx.newPage();
    await page.addInitScript(() => { window.__mockAutoDelay = 3000; });
    await page.goto(`http://127.0.0.1:${PORT}/ui/index.html`);
    await page.waitForFunction(() => typeof PLUG !== "undefined" && PLUG.ready && S.settings);
    await page.evaluate(() => { S.settings.plugins_auto = false; return invoke("save_settings", { settings: S.settings }); });
    await sleep(4500);
    check("3. with the setting off nothing is installed", (await stored(page)) === "0.1.2");
    await page.close();

    listed = "0.1.4"; broken = true;
    page = await open(ctx);
    await sleep(2500);
    check("4. a download that does not match is not installed", (await stored(page)) === "0.1.2");
    check("4. the plugin still loads", (await page.evaluate(() => window.__demoVersion)) === "0.1.2");

    retired = true; broken = false;
    page = await open(ctx);
    await sleep(2500);
    check("5. a retired plugin is removed", (await stored(page)) === "");
  } finally {
    await browser.close();
    server.close();
  }
  console.log(failed ? `${failed} FAILED` : "all passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
