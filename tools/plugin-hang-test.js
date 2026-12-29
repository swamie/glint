"use strict";
const { spawn } = require("child_process");
const path = require("path");
const { chromium } = require("playwright");

let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` (${extra})` : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const URL = "http://127.0.0.1:4173/ui/index.html";
const plugin = (id, js, version = "1.0.0") => ({ manifest: { id, name: `Name of ${id}`, version, description: "", author: "Test" }, js, css: "", enabled: true, official: false });
const page = (id, extra = "") => `window.__ran = [...(window.__ran || []), "${id}"]; Glint.register({ pages: [{ id: "p", title: "Page of ${id}", render: () => "hello" }] ${extra} });`;
const HANGS = { "a-first": plugin("a-first", page("a-first")), hang: plugin("hang", "for (;;);"), later: plugin("later", page("later")) };

async function open(browser, plugins, stuck, told) {
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 860 } });
  const loading = [];
  await ctx.exposeBinding("__pluginLoading", (_, args) => { loading.push(args.id ? `${args.id} ${args.version}` : "-"); });
  await ctx.addInitScript(({ plugins, stuck, told }) => {
    localStorage.setItem("glint.tour", "done");
    localStorage.setItem("glint.mockPlugins", JSON.stringify(plugins));
    if (told) localStorage.setItem("glint.pluginStuckTold", told);
    window.__mockStuck = stuck;
  }, { plugins, stuck: stuck || {}, told });
  const p = await ctx.newPage();
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  await p.goto(URL, { waitUntil: "commit" });
  return { p, ctx, loading, errors };
}
const ready = (p) => p.waitForFunction(() => typeof PLUG === "object" && PLUG.ready && S.settings && S.clips.length, null, { timeout: 15000 }).then(() => p.waitForTimeout(700));
const box = (p) => p.evaluate(() => (document.querySelector("#confirm").hidden ? "" : document.querySelector("#confirm").innerText.replace(/\s+/g, " ")));
const answers = (p) => Promise.race([p.evaluate(() => 1 + 1), sleep(2000).then(() => 0)]);

async function frozen(plugins, last) {
  const server = await chromium.launchServer();
  try {
    const { p, loading } = await open(await chromium.connect(server.wsEndpoint()), plugins);
    for (let i = 0; i < 100 && loading.at(-1) !== last; i++) await sleep(100);
    await sleep(500);
    check("a script that never returns freezes the window", (await answers(p)) === 0);
    check("Glint knows which plugin and version is at work", loading.at(-1) === last, loading.join(", "));
  } finally { await server.kill(); }
}

(async () => {
  const web = spawn(process.execPath, [path.join(__dirname, "serve.js"), path.join(__dirname, "..")], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((ok) => web.stdout.once("data", ok));
  let browser;
  try {
    await frozen(HANGS, "hang 1.0.0");

    browser = await chromium.launch();
    const STUCK = { hang: { version: "1.0.0", at: 1000 } };
    let w = await open(browser, HANGS, STUCK);
    await ready(w.p);
    check("the version that froze the window is left out, and the others load", (await w.p.evaluate(() => window.__ran.join())) === "a-first,later");
    check("once all are loaded, none is at work", w.loading.at(-1) === "-" && !w.loading.some((l) => l.startsWith("hang")), w.loading.join(", "));
    const told = await box(w.p);
    check("the window says which plugin and version was left out", /Name of hang/.test(told) && /1\.0\.0/.test(told) && /froze/.test(told), told);
    if (process.env.SHOTS) await w.p.screenshot({ path: path.join(process.env.SHOTS, "stuck-box.png") });
    await w.p.click('#confirm [data-c="yes"]');
    await w.p.evaluate(() => goPage("plugins"));
    await w.p.waitForTimeout(800);
    const note = await w.p.evaluate(() => document.querySelector("[data-stuck]")?.innerText || "");
    check("the Plugins page says so too, with a button to try again", /Name of hang/.test(note) && /Try again/.test(note), note.replace(/\s+/g, " "));
    if (process.env.SHOTS) await w.p.screenshot({ path: path.join(process.env.SHOTS, "stuck-page.png") });
    await w.p.reload();
    await ready(w.p);
    check("the window says it once", (await box(w.p)) === "");
    check("no page errors", !w.errors.length, w.errors.join(" | "));

    await w.p.evaluate((js) => { const all = JSON.parse(localStorage.getItem("glint.mockPlugins")); all.hang.js = js; localStorage.setItem("glint.mockPlugins", JSON.stringify(all)); }, page("hang", ", start: () => { window.__started = 1; }"));
    await w.p.evaluate(() => goPage("plugins"));
    w.loading.length = 0;
    await w.p.click('[data-stuck] [data-pm="try-again"]');
    await w.p.waitForFunction(() => window.__started === 1, null, { timeout: 5000 }).catch(() => {});
    await w.p.waitForTimeout(300);
    check("Try again loads and starts it in this window", (await w.p.evaluate(() => window.__ran.at(-1) + window.__started)) === "hang1" && /Page of hang/.test(await w.p.textContent("#nav-tools")));
    check("Glint is told first, and again when it is done", w.loading[0] === "hang 1.0.0" && w.loading.at(-1) === "-", w.loading.join(", "));
    check("the note is gone", (await w.p.locator("[data-stuck]").count()) === 0);
    await w.ctx.close();

    w = await open(browser, HANGS, { hang: { version: "1.0.0", at: 2000 } }, "hang@1000");
    await ready(w.p);
    check("a second time is told again", /Name of hang/.test(await box(w.p)));
    await w.ctx.close();

    w = await open(browser, {}, { recording: { version: "1.1.0", at: 1000 } });
    await ready(w.p);
    const rec = await box(w.p);
    check("without the built-in Recording, the message says what is missing", /Record page/.test(rec) && /Clips are still saved/.test(rec), rec);
    await w.p.keyboard.press("Enter");
    check("Enter closes it and does not try again", (await box(w.p)) === "" && !w.loading.some((l) => l.startsWith("recording")));
    await w.p.evaluate(() => { goPage("p:recording:record"); });
    await w.p.waitForTimeout(300);
    await w.p.evaluate(() => goPage("settings"));
    await w.p.waitForTimeout(300);
    await w.p.evaluate(() => goPage("plugins"));
    await w.p.waitForTimeout(500);
    check("the Plugins page names it, although it is not in the list there", (await w.p.locator('[data-stuck="recording"]').count()) === 1);
    check("the window works without it", !w.errors.length, w.errors.join(" | "));
    await w.ctx.close();
  } finally {
    await browser?.close();
    web.kill();
  }
  console.log(failed ? `${failed} failed` : "ALL PASS");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
