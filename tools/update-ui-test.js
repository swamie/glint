"use strict";
const { spawn } = require("child_process");
const path = require("path");
const { chromium } = require("playwright");

let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` (${extra})` : ""}`); };
const UNDONE = { current: "2.7.2", latest: "2.8.0", available: true, error: "", blocked: "", skipped: "2.8.0", undone_at: 1000,
  current_name: "2.1.1", latest_name: "2.1.2", skipped_name: "2.1.2" };

async function asksBeforeRestart(page, emit, box) {
  const QUIET = { stream: false, recording: false, jam: false, renders: 0 };
  const said = async () => { await page.waitForFunction(() => !document.querySelector("#confirm").hidden, null, { timeout: 5000 }).catch(() => {}); return (await box()).replace(/\s+/g, " "); };
  const state = () => page.evaluate(() => ({ restarts: window.__r.restarts, asked: window.__r.asked, busy: updBusy }));
  const answer = (yes) => page.click(`#confirm [data-c="${yes ? "yes" : "no"}"]`);
  const set = (now) => page.evaluate((n) => { window.__r.now = n; }, { ...QUIET, ...now });
  await page.evaluate(() => {
    const real = window.__TAURI__.core.invoke;
    const r = window.__r = { real, now: {}, restarts: 0, asked: 0 };
    window.__TAURI__.core.invoke = (name, args) => {
      if (name === "quit_ends") return Promise.resolve({ ...r.now });
      if (name !== "update_install" && name !== "plugins_restart") return real(name, args);
      r.asked++;
      const ok = args?.agreed || {};
      const fresh = ["stream", "recording", "jam"].some((k) => r.now[k] && !ok[k]) || (r.now.renders || 0) > (ok.renders || 0);
      if (fresh) return Promise.resolve({ ...r.now });
      r.restarts++;
      return Promise.resolve(null);
    };
  });
  const install = () => page.evaluate(() => { updInstall(); });
  const restart = () => page.evaluate(() => {
    const b = Object.assign(document.createElement("button"), { hidden: false });
    b.dataset.pm = "restart";
    document.body.append(b);
    b.click();
    b.remove();
  });

  await emit({ ...UNDONE, latest: "2.8.1", skipped: "", undone_at: 0 });
  for (const [now, words] of [[{ stream: true }, /You are live/], [{ recording: true }, /A recording is running/], [{ jam: true }, /Music Jam/], [{ renders: 1 }, /still running/], [{ renders: 3 }, /3 renders/]]) {
    const what = Object.keys(now)[0];
    await set(now);
    await install();
    const text = await said();
    check(`the Update button says that it would end: ${what}`, words.test(text) && /Glint 2\.1\.2 is available/.test(text), text);
    await answer(false);
    check(`Cancel keeps it: ${what}`, (await state()).asked === 0);
    await restart();
    const plugins = await said();
    check(`the Restart button of the Plugins page asks about: ${what}`, words.test(plugins) && (await state()).restarts === 0, plugins);
    await answer(false);
    await page.waitForTimeout(50);
    check(`Cancel there does not restart: ${what}`, (await state()).restarts === 0);
    await page.evaluate(() => { window.__r.asked = 0; });
  }
  check("after Cancel, Glint does not open on the Plugins page at its next start", (await page.evaluate(() => localStorage.getItem("glint.pageAfterRestart"))) === null);

  await set({ stream: true, recording: true, jam: true, renders: 2 });
  await install();
  const all = await said();
  check("everything that would end is named in one question", [/You are live/, /A recording/, /Music Jam/, /2 renders/].every((w) => w.test(all)), all);
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, "ends.png") });
  await answer(true);
  await page.waitForFunction(() => window.__r.restarts === 1);
  check("Yes to it restarts without a second question", (await box()) === "" && (await state()).asked === 1);

  await page.evaluate(() => { window.__r.restarts = 0; window.__r.asked = 0; });
  await set({});
  await install();
  await said();
  await set({ recording: true });
  await answer(true);
  await page.waitForFunction(() => window.__r.asked === 1);
  const late = await said();
  check("a recording that began after the question gets its own question", /A recording is running/.test(late) && (await state()).restarts === 0, late);
  await answer(false);
  await page.waitForFunction(() => !updBusy);
  check("No leaves it running, and says when the new version starts", (await state()).restarts === 0 && /next time Glint starts/.test(await page.evaluate(() => document.querySelector("#flash").textContent)));

  await set({});
  await restart();
  await page.waitForFunction(() => window.__r.restarts === 1);
  check("with nothing under way the Restart button of the Plugins page restarts at once", (await box()) === "");
  await page.evaluate(() => { window.__TAURI__.core.invoke = window.__r.real; localStorage.removeItem("glint.pageAfterRestart"); });
}

async function run(browser, base) {
  const page = await browser.newPage({ viewport: { width: 1300, height: 860 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem("glint.tour", "done"));
  await page.goto(`${base}/ui/index.html`);
  await page.waitForFunction(() => typeof S === "object" && S.status && S.settings && S.clips.length);
  await page.waitForTimeout(500);
  const emit = (payload) => page.evaluate((p) => window.__mockEmit("update-changed", p), payload);
  const box = () => page.evaluate(() => (document.querySelector("#confirm").hidden ? "" : document.querySelector("#confirm").innerText));

  await emit({ ...UNDONE, latest: "2.7.2", available: false, skipped: "", undone_at: 0 });
  check("nothing is said when nothing was undone", (await box()) === "");
  await emit({ ...UNDONE, latest: "", available: false });
  const told = await box();
  check("after an undo the window says which version is back and which is skipped", told.includes("2.1.1") && told.includes("2.1.2") && !/2\.[78]/.test(told), told.replace(/\s+/g, " "));
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, "undone.png") });
  await page.click('#confirm [data-c="yes"]');
  await emit(UNDONE);
  check("it says so once", (await box()) === "");
  await emit({ ...UNDONE, undone_at: 2000 });
  check("a second undo is told again", (await box()).includes("2.1.2"));
  await page.keyboard.press("Enter");
  check("Enter closes it", (await box()) === "");

  page.evaluate(() => updInstall());
  await page.waitForFunction(() => !document.querySelector("#confirm").hidden);
  const again = await box();
  check("the Update button says that this version was put back before it installs it", /kept closing on this PC/.test(again) && again.includes("2.1.1"), again.replace(/\s+/g, " "));
  await page.click('#confirm [data-c="no"]');
  await emit({ ...UNDONE, undone_at: 2000, latest: "2.8.1", latest_name: "2.1.3" });
  page.evaluate(() => updInstall());
  await page.waitForFunction(() => !document.querySelector("#confirm").hidden);
  check("a higher version gets the usual question", /2\.1\.3 is available \(you have 2\.1\.1\)/.test(await box()));
  await page.click('#confirm [data-c="no"]');

  await asksBeforeRestart(page, emit, box);

  const asked = await page.evaluate(async () => {
    const actions = [];
    const real = window.__TAURI__.core.invoke;
    window.__TAURI__.core.invoke = (name, args) => { if (name === "win_action") actions.push(args.action); return real(name, args); };
    window.__mockEmit("alive-asked");
    await new Promise((r) => setTimeout(r, 100));
    window.__TAURI__.core.invoke = real;
    return actions;
  });
  check("the page answers when Glint asks whether it is alive", asked.join() === "alive", asked.join());
  await page.evaluate(() => goPage("settings", "program"));
  const early = page.locator('[data-set="update_early"]');
  check("new versions early is off by default", (await early.count()) === 1 && !(await early.isChecked()));
  const checks = await page.evaluate(async () => {
    const order = [];
    const real = window.__TAURI__.core.invoke;
    window.__TAURI__.core.invoke = (name, args) => { if (["save_settings", "update_check"].includes(name)) order.push(name + (args?.settings ? `:${args.settings.update_early}` : "")); return real(name, args); };
    document.querySelector('[data-set="update_early"]').click();
    await new Promise((r) => setTimeout(r, 1500));
    window.__TAURI__.core.invoke = real;
    return order;
  });
  check("turning it on is saved, and then Glint asks GitHub", checks.at(-1) === "update_check" && checks.some((c) => c.endsWith(":true")), checks.join(" "));
  if (process.env.SHOTS) { await early.scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(process.env.SHOTS, "early.png") }); }
  check("no page errors", !errors.length, errors.join(" | "));
  await page.close();
}

(async () => {
  const server = spawn(process.execPath, [path.join(__dirname, "serve.js"), path.join(__dirname, "..")], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((ok) => server.stdout.once("data", ok));
  let browser;
  try {
    browser = await chromium.launch();
    await run(browser, "http://127.0.0.1:4173");
  } finally {
    await browser?.close();
    server.kill();
  }
  console.log(failed ? `${failed} failed` : "ALL PASS");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
