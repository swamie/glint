const path = require("path");
const { spawn } = require("child_process");
const { chromium } = require("playwright");
const URL = process.env.GLINT_URL || "http://127.0.0.1:4173/ui/index.html";
let fails = 0;
const ok = (cond, what) => { console.log(`${cond ? "ok  " : "FAIL"} ${what}`); if (!cond) fails++; };

(async () => {
  const web = process.env.GLINT_URL ? null : spawn(process.execPath, [path.join(__dirname, "serve.js"), path.join(__dirname, "..")], { stdio: ["ignore", "pipe", "inherit"] });
  if (web) { process.on("exit", () => web.kill()); await new Promise((ok) => web.stdout.once("data", ok)); }
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on("pageerror", (e) => { console.log("pageerror", e.message); fails++; });
  await page.addInitScript(() => { try { localStorage.setItem("glint.tour", "done"); } catch {} });
  await page.goto(URL);
  await page.waitForSelector("#view .card", { timeout: 15000 });
  await page.evaluate(() => { for (const el of document.querySelectorAll("#modal, .tour, .tour-wrap")) if (el.classList.contains("tour") || el.classList.contains("tour-wrap")) el.remove(); });
  await page.evaluate(() => { for (const c of S.clips) if (!c.path) c.path = `C:\\Users\\v\\Videos\\Glint\\${c.game}\\${c.id}.mp4`; });
  await page.keyboard.press("Escape");

  const boxOf = async (sel) => (await page.locator(sel).first().boundingBox());
  const cards = page.locator("#view .card");
  const n = await cards.count();
  ok(n >= 3, `library shows clips (${n})`);
  const id = (i) => cards.nth(i).getAttribute("data-clip");

  const b0 = await cards.nth(0).boundingBox();
  await page.mouse.move(b0.x + b0.width / 2, b0.y + b0.height / 3);
  await page.mouse.down();
  await page.mouse.move(b0.x + b0.width / 2 + 40, b0.y + b0.height / 3 + 30, { steps: 5 });
  ok(!(await page.locator("#view .marquee").count()), "drag on an unselected clip: no selection box");
  ok(await page.evaluate(() => document.body.classList.contains("moving-clips")), "drag on an unselected clip: it is carried");
  ok(JSON.stringify(await page.evaluate(() => [...S.sel])) === JSON.stringify([await id(0)]), "drag on an unselected clip: it alone is selected");
  if (process.argv[2]) await page.screenshot({ path: process.argv[2] });
  await page.mouse.up();
  ok(!(await page.evaluate(() => document.body.classList.contains("moving-clips"))), "release ends the carry");

  const b1 = await cards.nth(1).boundingBox();
  await page.keyboard.down("Control");
  await page.mouse.move(b1.x + b1.width / 2, b1.y + b1.height / 3);
  await page.mouse.down();
  await page.mouse.move(b1.x + b1.width / 2 + 40, b1.y + 60, { steps: 5 });
  await page.keyboard.up("Control");
  const sel2 = await page.evaluate(() => [...S.sel]);
  ok(sel2.length === 2 && sel2.includes(await id(0)) && sel2.includes(await id(1)), "Ctrl + drag adds the clip to the selection");
  ok(!(await page.locator("#view .marquee").count()), "Ctrl + drag on a clip: no selection box");
  await page.evaluate(() => { window.__mockCalls.length = 0; });
  await page.mouse.move(1279, b1.y + 60, { steps: 8 });
  await page.mouse.move(1400, b1.y + 60, { steps: 2 });
  await page.waitForTimeout(100);
  const call = await page.evaluate(() => window.__mockCalls.find(([c]) => c === "plugin:drag|start_drag"));
  ok(!!call, "leaving the window starts a file drag");
  ok(call && call[1].item.length === 2 && call[1].item.every((p) => typeof p === "string" && p.length > 0), "the file drag carries both clips' files");
  ok(call && /^data:image\/png;base64,/.test(call[1].image), "the file drag has a picture");
  ok(!(await page.evaluate(() => document.body.classList.contains("moving-clips"))), "the library's own carry ended");
  await page.mouse.up();

  const grid = await boxOf("#view .grid");
  const vb = await boxOf("#view");
  const last = await cards.nth(n - 1).boundingBox();
  const ex = vb.x + vb.width - 30, ey = Math.min(vb.y + vb.height - 10, last.y + last.height + 40);
  const onCard = await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest(".card"), [ex, ey]);
  await page.mouse.move(ex, ey);
  await page.mouse.down();
  await page.mouse.move(ex - 120, ey - 120, { steps: 6 });
  ok(onCard || (await page.locator("#view .marquee").count()) === 1, `drag from empty space draws the box${onCard ? " (skipped: no empty space found)" : ""}`);
  await page.mouse.up();
  void grid;

  await browser.close();
  console.log(fails ? `${fails} failed` : "all passed");
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
