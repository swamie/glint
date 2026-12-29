"use strict";
const { spawn } = require("child_process");
const path = require("path");
const { chromium } = require("playwright");

let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` (${extra})` : ""}`); };
const BLOCKED = "Turned off in Windows. Turn it on in Task Manager, Startup apps.";

async function run(browser, base, store) {
  const who = store ? "Store" : "normal";
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0" });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript((on) => { if (on) { localStorage.setItem("mock.store", "1"); localStorage.setItem("mock.startup", "blocked"); } }, store);
  await page.goto(`${base}/ui/index.html`);
  await page.waitForFunction(() => typeof S === "object" && S.status && S.settings && S.clips.length);
  await page.waitForTimeout(500);
  const pages = await page.evaluate(() => [...document.querySelectorAll("[data-page]")].map((e) => e.dataset.page));
  check(`${who}: Blur and Plugins are in the sidebar`, pages.includes("blur") && pages.includes("plugins"), pages.join(" "));
  for (const p of [...new Set(pages)]) {
    await page.evaluate((id) => { S.page = id; render(); }, p);
    await page.waitForTimeout(120);
  }
  await page.evaluate(() => goPage("settings", "components"));
  await page.waitForFunction(() => DEPS.checked && !DEPS.checking);
  await page.evaluate(() => goPage("settings", "general"));
  if (!(await page.locator('[data-set="autostart"]').isChecked())) await page.evaluate(() => { S.settings.autostart = true; saveSettings(true); });
  await page.waitForTimeout(500);
  await page.waitForTimeout(300);
  const got = await page.evaluate(() => {
    const on = (cat, sel) => { goPage("settings", cat); return !!document.querySelector(sel); };
    return {
      text: document.body.textContent,
      daily: on("program", '[data-set="update_check"]'),
      auto: on("program", '[data-set="update_auto"]'),
      ffmpeg: on("components", '#deps-sec [data-deps="install"][data-id="ffmpeg"]'),
      blur: on("components", '#deps-sec [data-deps="install"][data-id="blur"]'),
    };
  });
  check(`${who}: update settings ${store ? "hidden" : "shown"}`, got.daily === !store && got.auto === !store);
  check(`${who}: ffmpeg ${store ? "has no" : "has an"} install button`, got.ffmpeg === !store);
  check(`${who}: Blur has an install button`, got.blur);
  check(`${who}: the Task Manager note ${store ? "shows" : "does not show"}`, got.text.includes(BLOCKED) === store);
  await page.evaluate(() => { goPage("settings", "program"); document.querySelector('[data-act="whats-new"]').click(); });
  await page.waitForSelector(".wn-dlg");
  await page.waitForTimeout(200);
  check(`${who}: Check for updates ${store ? "hidden" : "shown"} in What's new`, (await page.locator(".wn-upd-check").isVisible()) === !store);
  check(`${who}: no page errors`, !errors.length, errors.join(" | "));
  await page.close();
}

(async () => {
  const server = spawn(process.execPath, [path.join(__dirname, "serve.js"), path.join(__dirname, "..")], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((ok) => server.stdout.once("data", ok));
  const base = "http://127.0.0.1:4173";
  let browser;
  try {
    browser = await chromium.launch();
    await Promise.all([run(browser, base, true), run(browser, base, false)]);
  } finally {
    await browser?.close();
    server.kill();
  }
  console.log(failed ? `${failed} FAILED` : "all passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
