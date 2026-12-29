const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const ui = path.join(__dirname, "..", "ui");
const PORT = 8839;
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split("?")[0]);
  const file = path.join(ui, rel === "/" ? "index.html" : rel);
  if (!file.startsWith(ui)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, body) => {
    if (err) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream" });
    res.end(body);
  });
});

let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` (${extra})` : ""}`); };

(async () => {
  await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0" });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${PORT}/index.html`);
  await page.waitForFunction(() => typeof S !== "undefined" && S.settings && S.clips?.length);
  await page.evaluate(() => {
    const core = window.__TAURI__.core, inv = core.invoke.bind(core);
    window.__cancels = [];
    window.__sounds = [];
    core.invoke = (cmd, args) => { if (cmd === "cancel_export") window.__cancels.push(args.id); return inv(cmd, args); };
    const play = window.sfxPlay;
    window.sfxPlay = (name, ...rest) => { window.__sounds.push(name); return play?.(name, ...rest); };
    window.__clip = S.clips.find((x) => x.kind === "clip" && !x.draft).id;
    window.__start = () => { inv("export_clip", { id: window.__clip, opts: {} }).catch(() => {}); };
    window.__event = (e) => window.__mockEmit("export-progress", { id: window.__clip, stage: "export", ...e });
    S.settings.renders_button = "always";
  });
  const id = await page.evaluate(() => window.__clip);
  const cancels = () => page.evaluate(() => window.__cancels.splice(0));
  const rows = () => page.evaluate(() => jobsRows().filter((r) => r.kind === "export").map((r) => `${r.state} ${Math.round(r.pct)}`));
  const row = () => page.waitForFunction(() => jobsRows().some((r) => r.kind === "export" && r.state === "exporting"), null, { timeout: 5000 });
  const gone = () => page.waitForFunction(() => !jobsRows().some((r) => r.kind === "export"), null, { timeout: 3000 }).then(() => true, () => false);
  const failure = () => page.evaluate(() => { const d = document.createElement("div"); d.innerHTML = projExpFailHtml(window.__clip); return { text: d.textContent, stop: d.querySelector('[data-pje="stop"]')?.dataset.arg, log: !!d.querySelector('[data-pje="log"]') }; });
  const said = (text) => page.evaluate((text) => document.body.textContent.includes(text), text);
  const exportBox = () => page.evaluate(() => ({ job: !!S.exports?.[window.__clip], locked: !!document.querySelector('.e-export [data-v="export"]')?.disabled, cancel: !!document.querySelector('.e-export [data-pje="cancel"]:not([disabled])') }));

  await page.evaluate(() => { window.__mockExport = "fail"; window.__start(); });
  await row();
  check("the row of a run that failed goes, though the page did not start it", await gone());
  await page.evaluate(() => { window.__mockExport = ""; window.__start(); });
  await row();
  await page.evaluate(() => jobsOpen());
  const stop = page.locator(".jobs-pop [data-j-stop]");
  check("a running export has a Cancel button in Renders", await stop.count() === 1 && await stop.textContent() === "Cancel");
  await stop.click();
  check("it cancels that export, and its row goes when the run has ended", await gone() && String(await cancels()) === id);
  await page.evaluate(() => { jobsClose(); window.__sounds = []; window.__start(); });
  await row();
  await page.waitForFunction(() => jobsRows().some((r) => r.kind === "export" && r.state === "exported"), null, { timeout: 15000 }).catch(() => {});
  check("a run that finished shows as exported, with its sound once", String(await rows()) === "exported 100" && await page.evaluate(() => window.__sounds.filter((x) => x === "success").length === 1), String(await rows()));

  await page.evaluate(async () => {
    openClip(window.__clip);
    S.player.setEdit(true);
    const m = await S.player.whenModel();
    emSplit(m, Math.min(2, m.duration / 4));
    emSetRemoved(m, 0, true);
    S.player.ed.renderExport();
  });
  await page.evaluate(() => window.__start());
  await row();
  await page.evaluate(() => edExport(false));
  let why = await failure();
  check("a refused export says why and offers to cancel the running one", /This is already being exported\. Wait for it to finish\./.test(why.text) && why.stop === id && !why.log, JSON.stringify(why));
  check("the running export stays in Renders", /^exporting /.test(await rows()), String(await rows()));
  await page.evaluate(() => projExpStop(window.__clip));
  check("cancelling it there clears the message", String(await cancels()) === id && !(await failure()).text && await gone());
  await page.evaluate(() => projExpStop(window.__clip));
  check("an export that ended meanwhile is not called cancelled", await said("That export has already ended"));
  await page.evaluate(() => { window.__mockExport = "fail"; window.__start(); });
  await row();
  await page.evaluate(() => edExport(false));
  why = await failure();
  check("the refusal goes by itself when the running export ends", why.stop === id && await gone() && !(await failure()).text);
  await cancels();
  await page.evaluate(() => { window.__mockExport = "fail"; return edExport(false); });
  why = await failure();
  check("any other failure keeps its Show the log button", why.log && !why.stop, JSON.stringify(why));
  await page.evaluate(() => { window.__mockExport = ""; projExpDismiss(window.__clip); });

  const pluginExport = () => page.evaluate(() => plugExportClip(window.__clip, {}).then(() => "", (e) => String(e)));
  await page.evaluate(() => { void edExport(false); });
  await row();
  check("a plugin is refused while the editor exports the clip", /already being exported/.test(await pluginExport()));
  let box = await exportBox();
  check("the editor's export keeps its progress, its locked buttons and its Cancel", box.job && box.locked && box.cancel, JSON.stringify(box));
  await page.locator('.e-export [data-pje="cancel"]').click();
  check("that Cancel ends it", await gone() && String(await cancels()) === id);
  await page.waitForFunction(() => !S.exports[window.__clip]);

  const refused = await page.evaluate(async () => {
    window.__ends = [];
    void edExport(false).then(() => window.__ends.push("editor"));
    void plugExportClip(window.__clip, {}).then(() => window.__ends.push("plugin"), (e) => window.__ends.push(String(e)));
    await new Promise((r) => setTimeout(r, 700));
    return window.__ends;
  });
  box = await exportBox();
  check("started in the same moment, one runs and stays locked with its Cancel", refused.length === 1 && box.job && box.locked && box.cancel, JSON.stringify({ refused, box }));
  await page.evaluate(() => projExpStop(window.__clip));
  await gone();
  await page.waitForFunction(() => !Object.keys(S.exports).length);
  box = await exportBox();
  check("the buttons unlock when it has ended", !box.locked && !box.cancel, JSON.stringify(box));

  await page.evaluate(() => { void plugExportClip(window.__clip, {}).catch(() => {}); });
  await row();
  box = await exportBox();
  await page.evaluate(() => projExpStop(window.__clip));
  const pluginGone = await gone();
  const after = await exportBox();
  check("a plugin's export locks the open editor's buttons until it has ended", box.locked && pluginGone && !after.locked, JSON.stringify({ box, after }));

  await page.evaluate(() => {
    const aboveThePreviewsOwnRuns = 1000;
    window.__cancelledRun = aboveThePreviewsOwnRuns + 1;
    window.__nextRun = aboveThePreviewsOwnRuns + 2;
    window.__lastRun = aboveThePreviewsOwnRuns + 3;
    window.__event({ run: window.__cancelledRun, pct: 40 });
    window.__event({ run: window.__nextRun, pct: 1 });
    window.__event({ run: window.__cancelledRun, pct: 45 });
  });
  check("a cancelled run's late report does not move the next one's row", String(await rows()) === "exporting 1", String(await rows()));
  await page.evaluate(() => window.__event({ run: window.__cancelledRun, ended: "stopped" }));
  check("nor does its end remove it", String(await rows()) === "exporting 1", String(await rows()));
  await page.evaluate(() => window.__event({ run: window.__nextRun, pct: 100 }));
  check("at 100 % it still runs until it has ended", String(await rows()) === "exporting 100", String(await rows()));
  await page.evaluate(() => { const b = document.createElement("button"); b.dataset.jClear = ""; return jobsPopClick({ target: b }); });
  check("and clearing the finished ones keeps it", String(await rows()) === "exporting 100", String(await rows()));
  const pcts = await page.evaluate(async () => {
    const inv = window.__TAURI__.core.invoke;
    window.__TAURI__.core.invoke = (cmd, args) => (cmd === "export_clip" ? new Promise((_, no) => { window.__refuse = no; }) : inv(cmd, args));
    const out = [], pct = () => out.push(S.exports[window.__clip]?.pct);
    const run = plugExportClip(window.__clip, {}).catch(() => {});
    await new Promise((r) => setTimeout(r, 50));
    window.__event({ run: window.__nextRun, pct: 80 });
    pct();
    window.__event({ run: window.__lastRun, pct: 5 });
    window.__event({ run: window.__nextRun, pct: 81 });
    window.__event({ run: window.__nextRun, ended: "stopped" });
    pct();
    window.__refuse("Export cancelled");
    await run;
    window.__event({ run: window.__lastRun, ended: "stopped" });
    window.__TAURI__.core.invoke = inv;
    return out;
  });
  check("an export started right after a cancel shows its own progress only", String(pcts) === "0,5", String(pcts));
  check("and no row is left", !(await rows()).length, String(await rows()));

  check("no script errors", !errors.length, errors.join(" | "));
  await browser.close();
  server.close();
  console.log(failed ? `${failed} failed` : "all passed");
  process.exit(failed ? 1 : 0);
})();
