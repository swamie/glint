const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const root = path.join(__dirname, "..");
const PORT = 8798;
const shots = process.argv[2] || "";
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json", ".webp": "image/webp", ".mp4": "video/mp4", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split("?")[0]);
  const file = rel === "/__test.mp4" ? path.join(__dirname, "player_test.mp4") : path.join(root, rel === "/" ? "index.html" : rel);
  if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => (err ? (res.writeHead(404), res.end("not found")) : (res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-store" }), res.end(data))));
});

let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` (${extra})` : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function editOne(page, nth = 0) {
  return page.evaluate(async (nth) => {
    localStorage.setItem("glint.exportReplaceAsked", "1");
    if (S.open) closeClip();
    const c = S.clips.filter((x) => !x.draft && x.kind === "clip")[nth];
    openClip(c.id);
    S.player.setEdit(true);
    const m = S.player.whenModel ? await S.player.whenModel() : null;
    if (!m) throw new Error("the editor did not load");
    emSplit(m, Math.min(2, m.duration / 4)); emSetRemoved(m, 0, true);
    S.player.ed?.renderExport?.();
    document.querySelector('[data-ws-tab="export"]')?.click();
    return c.id;
  }, nth);
}
const exportNow = (page, extra) => page.evaluate(async (extra) => { window.__mockLastExport = null; await edExport(false, extra || undefined); return window.__mockLastExport; }, extra);
const open = (page) => page.evaluate(() => { if (!document.querySelector(".exs-dlg")) document.querySelector(".exs-open").click(); return !!document.querySelector(".exs-dlg"); });
const pick = (page, key, value) => page.evaluate(([key, value]) => { const s = document.querySelector(`.exs-dlg [data-exs="${key}"]`) || document.querySelector(`[data-exs="${key}"]`); s.value = value; s.dispatchEvent(new Event("change", { bubbles: true })); }, [key, value]);
const sumText = (page) => page.evaluate(() => (document.querySelector(".exs-dlg .exs-sum") || document.querySelector(".exs-sum"))?.innerText || "");
const shot = async (page, name) => { if (!shots) return; const el = await page.$(".v-edit"); if (!el) return; await el.evaluate((e) => { e.scrollTop = 0; }); await page.screenshot({ path: path.join(shots, name) }); };

(async () => {
  await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 }, deviceScaleFactor: shots ? 2 : 1 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${PORT}/ui/index.html`);
  await page.waitForFunction(() => typeof S !== "undefined" && S.settings && S.clips?.length);
  await page.evaluate(() => { localStorage.removeItem("glint.exportOut"); localStorage.removeItem("glint.exportPresets"); localStorage.setItem("glint.exportReplace", "0"); });

  await editOne(page);
  await sleep(500);
  check("the Export box has the summary, the preset and the settings button", await page.evaluate(() => !!document.querySelector(".e-export .exs .exs-sum") && !!document.querySelector(".e-export .exs [data-exs=preset]") && !!document.querySelector(".e-export .exs .exs-open") && !document.querySelector(".e-export [data-exs=height]")));
  await shot(page, "0-side-panel.png");
  check("the button opens the Export settings popup", await open(page));
  check("the popup has every setting", await page.evaluate(() => ["preset", "height", "fps", "format", "codec", "encoder", "rate", "quality", "speed", "audio", "audio_kbps"].every((k) => document.querySelector(`.exs-dlg [data-exs="${k}"]`)) && !!document.querySelector(".exs-dlg [data-exs-name]")));
  await page.keyboard.press("Escape");
  check("Esc closes the popup and leaves the editor open", await page.evaluate(() => !document.querySelector(".exs-dlg") && !!S.open && askKey === null));
  await open(page);
  let s = await sumText(page);
  check("the summary names the source and the output", /Source/.test(s) && /Output/.test(s) && /Estimated size/.test(s), s.replace(/\n/g, " | "));
  check("the summary says quick cut by default", /quick cut/i.test(s));
  check("the Export box says quick cut", await page.evaluate(() => /quick cut/.test(document.querySelector(".exs-sum")?.textContent || "") && !document.querySelector(".e-exp-sum")));
  await shot(page, "1-defaults.png");
  let o = await exportNow(page);
  check("defaults send an empty out", o && o.out && Object.keys(o.out).length === 0, JSON.stringify(o?.out));

  await editOne(page);
  await sleep(300);
  await open(page);
  await pick(page, "preset", "b:discord");
  s = await sumText(page);
  check("Discord preset: the summary shows 720p, 60 fps and ~10 MB", /× 720/.test(s) && /60 fps/.test(s) && /(9\.5|10\.0) MB/.test(s), s.replace(/\n/g, " | "));
  check("Discord preset: the Export box says re-encode", await page.evaluate(() => !/quick cut/.test(document.querySelector(".exs-sum")?.textContent || "") && /H\.264/.test(document.querySelector(".exs-sum")?.textContent || "")));
  await shot(page, "2-discord-preset.png");
  o = await exportNow(page);
  check("Discord preset: out has height, fps and the size target", o?.out?.height === 720 && o.out.fps === 60 && o.out.rate === "size" && o.out.size_mb === 9.5 && o.out.audio_kbps === 128, JSON.stringify(o?.out));

  const id = await editOne(page);
  await sleep(300);
  await open(page);
  await page.fill(".exs-dlg [data-exs-name]", "My best ace");
  await page.click('.exs-dlg [data-exs-act="close"]');
  o = await exportNow(page);
  check("the typed file name is sent", o?.out?.name === "My best ace", JSON.stringify(o?.out));
  await editOne(page, 1);
  await sleep(300);
  await open(page);
  check("another clip's name is empty", await page.evaluate(() => document.querySelector(".exs-dlg [data-exs-name]").value === ""));
  await page.click('.exs-dlg [data-exs-act="close"]');
  await page.evaluate(() => { const b = document.querySelector("[data-e-replace]"); b.checked = true; b.dispatchEvent(new Event("change", { bubbles: true })); });
  await sleep(200);
  await open(page);
  check("Replace turns the name and folder off", await page.evaluate(() => document.querySelector(".exs-dlg [data-exs-name]").disabled && document.querySelector('.exs-dlg [data-exs-act="pick-dir"]').disabled));
  await page.click('.exs-dlg [data-exs-act="close"]');
  await page.evaluate(() => { const b = document.querySelector("[data-e-replace]"); b.checked = false; b.dispatchEvent(new Event("change", { bubbles: true })); });

  await open(page);
  await pick(page, "format", "mov");
  check("MOV offers no AV1", await page.evaluate(() => document.querySelector('.exs-dlg [data-exs="codec"] option[value="av1"]').disabled));
  await pick(page, "format", "mp4");
  await pick(page, "codec", "av1");
  await pick(page, "rate", "bitrate");
  await pick(page, "encoder", "nvenc");
  s = await sumText(page);
  check("AV1 on NVENC with a bitrate: the summary says so", /AV1/.test(s) && /NVENC/.test(s), s.replace(/\n/g, " | "));
  await shot(page, "3-av1-bitrate.png");
  await page.evaluate(() => { window.__mockLastExport = null; });
  await page.click('.exs-dlg [data-exs-act="export"]');
  await page.waitForFunction(() => window.__mockLastExport, null, { timeout: 10000 }).catch(() => {});
  o = await page.evaluate(() => window.__mockLastExport);
  check("the popup's Export button exports and closes it", await page.evaluate(() => !document.querySelector(".exs-dlg")));
  await page.waitForFunction(() => !Object.keys(S.exports || {}).length, null, { timeout: 10000 });
  check("AV1: out has codec, encoder, rate and kbps", o?.out?.codec === "av1" && o.out.encoder === "nvenc" && o.out.rate === "bitrate" && o.out.kbps === 20000, JSON.stringify(o?.out));

  await editOne(page);
  await sleep(300);
  o = await exportNow(page, { fps_cap: 60, label: "Vertical" });
  check("a plugin export sends no out", o && !o.out && o.label === "Vertical", JSON.stringify(o?.out));

  await editOne(page);
  await sleep(300);
  await page.evaluate(() => { window.askText = async () => "My upload"; });
  await open(page);
  await page.click('.exs-dlg [data-exs-act="save-preset"]');
  await sleep(200);
  check("a saved preset is chosen in the list", await page.evaluate(() => document.querySelector('.exs-dlg [data-exs="preset"]').value === "u:My upload" && document.querySelector('.e-export [data-exs="preset"]').value === "u:My upload"));
  check("the popup still owns Esc after the name prompt", await page.evaluate(() => typeof askKey === "function"));
  await shot(page, "4-saved-preset.png");
  await pick(page, "preset", "b:source");
  check("Match source goes back to the defaults", await page.evaluate(() => exsContentDefault()));
  await pick(page, "preset", "u:My upload");
  check("the saved preset brings its settings back", await page.evaluate(() => exsLoad().codec === "av1" && exsLoad().rate === "bitrate"));
  await page.evaluate(() => { window.ask = async () => true; });
  await page.click('.exs-dlg [data-exs-act="del-preset"]');
  await sleep(200);
  check("Delete removes the saved preset", await page.evaluate(() => !exsUserPresets().length && document.querySelector('.exs-dlg [data-exs="preset"]').value === ""));
  await pick(page, "preset", "b:source");

  // A menu that kept the keyboard after a click took the editor's keys, and they chose another preset.
  await page.evaluate(() => { if (document.querySelector(".exs-dlg")) exsCloseDialog(); exsSave({}); exsDraw(); document.querySelector("#ws-tab-export")?.click(); });
  await sleep(200);
  const stored = () => page.evaluate(() => JSON.stringify(exsLoad())), plain = await stored(), sel = '.e-export select[data-exs="preset"] + .dd-btn';
  const keys = async () => { for (const k of ["ArrowDown", "ArrowDown", "Enter", "ArrowDown", "Space", "End", "Enter"]) await page.keyboard.press(k); };
  for (const [how, close] of [["Escape", () => page.keyboard.press("Escape")], ["a second click", () => page.click(sel)], ["the same preset again", () => page.keyboard.press("Enter")]]) {
    await page.click(sel);
    await close();
    await keys();
    check(`the editor's keys leave the preset alone after its menu was closed with ${how}`, (await stored()) === plain, await stored());
    await page.evaluate(() => { exsSave({}); exsDraw(); document.activeElement?.blur(); });
  }
  await page.click(".exs-open");
  check("the settings window opens with no field chosen", await page.evaluate(() => !document.activeElement.matches("select, input, button")));
  await keys();
  check("and keys change nothing in it", (await stored()) === plain, await stored());
  await page.keyboard.press("Escape");
  await keys();
  check("nor after it is closed", (await stored()) === plain && !(await page.$(".exs-dlg")), await stored());
  await page.focus(".exs-open");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  check("opened with the keyboard, its button has the focus again", await page.evaluate(() => document.activeElement.matches(".exs-open")));

  check("no page errors", !errors.length, errors.join("; "));
  await browser.close();
  server.close();
  console.log(failed ? `${failed} FAILED` : "all passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
