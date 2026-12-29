const path = require("path");
const { spawn } = require("child_process");
const { chromium } = require("playwright");
const jam = require("./music-jam.js");

const root = path.join(__dirname, "..");
const shots = process.argv[2] || "";
let failed = 0;
const check = (name, ok, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`); if (!ok) failed++; };

(async () => {
  const web = spawn(process.execPath, [path.join(__dirname, "serve.js"), root], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((ok) => web.stdout.once("data", ok));
  const browser = await chromium.launch();
  try {
    const page = await (await browser.newContext({ viewport: { width: 1320, height: 840 }, deviceScaleFactor: shots ? 2 : 1 })).newPage();
    page.on("pageerror", (e) => { console.log(`page error: ${e.message}`); failed++; });
    if (!jam.isIn(root)) await jam.serveStandIn(page, root);
    await page.goto("http://127.0.0.1:4173/ui/index.html");
    await page.waitForFunction(() => typeof PLUG !== "undefined" && PLUG.ready);
    await page.evaluate(() => { try { localStorage.setItem("glint.seenVersion", "99.0.0"); localStorage.setItem("glint.tourDone", "1"); } catch {} goPage("plugins"); });
    if (shots) await page.addStyleTag({ content: ".pl-card { display: none !important; }" });
    const card = page.locator(".plug-card", { has: page.locator("h3", { hasText: /Party|Music Jam/ }) });
    await card.waitFor();
    const shot = (name) => (shots ? page.screenshot({ path: path.join(shots, `${name}.png`) }) : null);

    check("Party is in the marketplace for everyone", /now playing|music/i.test(await card.innerText()));
    check("marked as needing a code, with no plain Install button", /Needs a code/.test(await card.innerText()) && (await card.locator('[data-pm="install"]').count()) === 0);
    await shot("locked-card");
    await card.locator('[data-pm="code-open"]').click();
    check("Enter code opens a box with the cursor in it", await page.evaluate(() => document.activeElement?.matches("[data-pm-code]")));
    await shot("locked-code-box");

    await page.keyboard.press("Enter");
    check("an empty code does nothing", (await card.locator("[data-pm-code]").count()) === 1 && !(await page.evaluate(() => PLUG.state.installed.some((i) => i.id === "party"))));

    await card.locator("[data-pm-code]").fill("letmein123");
    await card.locator('[data-pm="install-code"]').click();
    await page.waitForFunction(() => /code is not right/i.test(document.querySelector("#toast, .toast, .flash")?.innerText || document.body.innerText));
    await card.locator("[data-pm-code]").waitFor();
    check("a wrong code says so, installs nothing and leaves the box to try again", !(await page.evaluate(() => PLUG.state.installed.some((i) => i.id === "party"))));

    await card.locator("[data-pm-code]").fill("moon light 42");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => PLUG.state.installed.some((i) => i.id === "party" && i.official), null, { timeout: 15000 });
    check("the right code (any case, with spaces) installs it, checked against the list", true);
    await page.waitForFunction(() => !document.querySelector(".plug-bar"));
    check("the card now shows it as installed", /Installed/.test(await card.innerText()) && (await card.locator("[data-pm-code]").count()) === 0);
    check("the code is kept for updates", await page.evaluate(() => JSON.parse(localStorage.getItem("glint.mockPlugins")).party.code === "MOONLIGHT42"));
    await shot("locked-installed");

    await page.reload();
    await page.waitForFunction(() => typeof PLUG !== "undefined" && PLUG.ready && PLUG.defs.has("party"));
    check("after a restart the plugin runs", true);

    await page.evaluate(() => { const all = JSON.parse(localStorage.getItem("glint.mockPlugins")); all.party.manifest.version = "0.0.1"; localStorage.setItem("glint.mockPlugins", JSON.stringify(all)); goPage("plugins"); });
    await page.reload();
    await page.waitForFunction(() => typeof PLUG !== "undefined" && PLUG.ready);
    await page.evaluate(() => goPage("plugins"));
    await card.locator('[data-pm="install"]').waitFor();
    await card.locator('[data-pm="install"]').click();
    await page.waitForFunction(() => PLUG.state.installed.find((i) => i.id === "party")?.version !== "0.0.1", null, { timeout: 15000 });
    check("an update installs with the kept code, without asking", true);
    await page.waitForFunction(() => !document.querySelector(".plug-bar"));
    await page.evaluate(() => { const all = JSON.parse(localStorage.getItem("glint.mockPlugins")); all.party.manifest.version = "0.0.1"; localStorage.setItem("glint.mockPlugins", JSON.stringify(all)); window.__mockPluginCode = "NEWCODE99"; });
    await page.evaluate(() => plugRefresh(true));
    await card.locator('[data-pm="install"]').waitFor();
    await card.locator('[data-pm="install"]').click();
    await card.locator("[data-pm-code]").waitFor({ timeout: 15000 });
    check("when the code was changed since, the update asks for the new one", true);
    await card.locator("[data-pm-code]").fill("newcode99");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => PLUG.state.installed.find((i) => i.id === "party")?.version !== "0.0.1", null, { timeout: 15000 });
    check("and installs with it", true);
  } catch (e) {
    check(`the test ran to its end: ${e.message.split("\n")[0]}`, false);
  } finally {
    await browser.close();
    web.kill();
  }
  console.log(failed ? `${failed} FAILED` : "all passed");
  process.exit(failed ? 1 : 0);
})();
