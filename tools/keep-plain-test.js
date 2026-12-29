const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const root = path.join(__dirname, "..");
const PORT = 8799;
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json", ".webp": "image/webp" };
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split("?")[0]);
  const file = path.join(root, rel === "/" ? "index.html" : rel);
  if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => (err ? (res.writeHead(404), res.end("not found")) : (res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-store" }), res.end(data))));
});

let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` (${extra})` : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function editOne(page, replace) {
  return page.evaluate(async (replace) => {
    localStorage.setItem("glint.exportReplace", replace ? "1" : "0");
    localStorage.setItem("glint.exportReplaceAsked", "1");
    if (S.open) closeClip();
    const c = S.clips.find((x) => !x.draft && x.kind === "clip");
    openClip(c.id);
    S.player.setEdit(true);
    const m = S.player.whenModel ? await S.player.whenModel() : null;
    if (!m) throw new Error("the editor did not load");
    emSplit(m, Math.min(2, m.duration / 4)); emSetRemoved(m, 0, true);
    return c.id;
  }, replace);
}
const added = (page, before) => page.evaluate((before) => S.clips.filter((c) => !before.includes(c.id)).map((c) => ({ id: c.id, kind: c.kind, title: c.title })), before);
const ids = (page) => page.evaluate(() => S.clips.map((c) => c.id));
const blurDone = (page) => page.waitForFunction(() => !Object.keys(S.jobs || {}).length && !Object.keys(S.exports || {}).length, null, { timeout: 30000 });

(async () => {
  await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${PORT}/ui/index.html`);
  await page.waitForFunction(() => typeof S !== "undefined" && S.settings && S.clips?.length);
  await page.evaluate(() => { S.blur = S.blur || "C:\\blur\\blur-cli.exe"; localStorage.removeItem("glint.exportKeepPlain"); });

  const src1 = await editOne(page, false);
  const box = await page.evaluate(() => { S.player.ed?.renderExport?.(); const b = document.querySelector("[data-e-keep-plain]"); return b ? { checked: b.checked } : null; });
  check("the Export box shows the toggle, off", box && box.checked === false, JSON.stringify(box));
  let before = await ids(page);
  await page.evaluate(() => edExport(true));
  await blurDone(page);
  await sleep(800);
  let add = await added(page, before);
  check("off: one new clip, the Blur render", add.length === 1 && add[0].kind === "blur", JSON.stringify(add));
  check("off: the source clip stays", (await ids(page)).includes(src1));
  check("off: the viewer shows the render", await page.evaluate((id) => S.open === id, add[0]?.id));

  await page.evaluate(() => edSetKeepPlain(true));
  await editOne(page, false);
  before = await ids(page);
  await page.evaluate(() => edExport(true));
  await blurDone(page);
  await sleep(800);
  add = await added(page, before);
  check("on: the plain export and the render both stay", add.length === 2 && add.some((c) => c.kind === "blur") && add.some((c) => c.kind !== "blur"), JSON.stringify(add));
  await page.evaluate(() => edSetKeepPlain(false));

  const src3 = await editOne(page, true);
  before = await ids(page);
  await page.evaluate(() => edExport(true));
  await blurDone(page);
  await sleep(800);
  add = await added(page, before);
  const now3 = await ids(page);
  check("replace + off: the original is gone", !now3.includes(src3));
  check("replace + off: only the render is new", add.length === 1 && add[0].kind === "blur", JSON.stringify(add));

  const during = async (what) => {
    await editOne(page, false);
    const plain = await page.evaluate(async () => { await edExport(true); return S.open; });
    const state = await page.evaluate(async ({ what, plain }) => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const until = async (ok) => { for (let i = 0; i < 300 && !ok(); i++) await wait(50); };
      const edit = async () => { if (S.open !== plain) openClip(plain); S.player.setEdit(true); const m = await S.player.whenModel(); emSplit(m, Math.min(1, m.duration / 4)); emSetRemoved(m, 0, true); };
      const rendered = () => S.clips.some((c) => c.kind === "blur" && c.title === S.clips.find((x) => x.id === plain)?.title + " (blur)");
      const T = window.__TAURI__.core, inv = T.invoke;
      let asked = 0, release = null;
      T.invoke = async (cmd, args) => {
        if (cmd === "plain_export_answer") asked++;
        if (cmd === "export_clip") await new Promise((r) => (release = r));
        return inv(cmd, args);
      };
      let done = null;
      if (what === "edit") await edit();
      if (what === "export" || what === "export, closed") { await edit(); done = edExport(false); await until(() => release); if (what !== "export") closeClip(); }
      if (what === "project") await inv("project_add_clips", { id: (await inv("create_project", { name: "P" })).id, ids: [plain] });
      if (what === "between") { closeClip(); await until(() => asked); await edit(); }
      await until(rendered);
      await until(() => !Object.keys(S.jobs || {}).length);
      await wait(500);
      const open = S.open, unsaved = edUnsaved(S.player);
      if (release) { T.invoke = inv; release(); await done; }
      else if (unsaved) { T.invoke = inv; await edExport(false); }
      T.invoke = inv;
      return { asked, open: open === plain, unsaved, listed: S.clips.some((c) => c.id === plain), rendered: S.clips.some((c) => c.kind === "blur"), err: S.exportErr?.[plain]?.message || "", exported: S.open && S.open !== plain };
    }, { what, plain });
    await page.evaluate(() => { if (S.open) closeClip(); });
    return state;
  };
  for (const what of ["edit", "between"]) {
    const s = await during(what);
    check(`an unsaved edit of the plain export stays and can be exported (${what})`, s.open && s.unsaved && s.listed && !s.err && s.exported && s.asked === (what === "edit" ? 1 : 2), JSON.stringify(s));
  }
  for (const what of ["export", "export, closed"]) {
    const s = await during(what);
    check(`the plain export stays while it is being exported (${what})`, s.listed && !s.err && s.asked === 1, JSON.stringify(s));
  }
  const used = await during("project");
  check("the plain export stays when a project uses it", used.listed && used.asked === 0, JSON.stringify(used));
  const closed = await during("nothing");
  check("without an edit the plain export still goes", !closed.listed && closed.asked === 2, JSON.stringify(closed));

  const sent = await page.evaluate(async () => {
    let got = null;
    const inv = window.__TAURI__.core.invoke;
    window.__TAURI__.core.invoke = (cmd, args) => { if (cmd === "rules_run") got = args; return inv(cmd, args); };
    S.settings.rules = [{ id: "r1", name: "Test", steps: [{ kind: "compress", mb: 10 }] }];
    S.settings.rules_after_export = "r1";
    rulesAfterExport({ id: S.clips[0].id }, false, true);
    await new Promise((r) => setTimeout(r, 200));
    window.__TAURI__.core.invoke = inv;
    return got;
  });
  check("Then run: rules_run gets dropSource", sent && sent.dropSource === true, JSON.stringify(sent));

  await editOne(page, false);
  const fps = await page.evaluate(async () => {
    const got = {};
    const inv = window.__TAURI__.core.invoke;
    window.__TAURI__.core.invoke = (cmd, args) => { if (cmd === "export_clip") got[args.opts.mezzanine ? "blur" : "plain"] = args.opts.out; return inv(cmd, args); };
    localStorage.setItem("glint.exportOut", JSON.stringify({ height: 720, fps: 30, codec: "hevc" }));
    const open = S.clips.find((c) => c.id === S.open), was = open.fps;
    open.fps = 60;
    const quiet = (S.player.ed?.renderExport?.(), document.querySelector(".e-blur-fps"));
    open.fps = 144;
    S.player.ed?.renderExport?.();
    const note = (quiet ? "shown for a 60 fps clip: " : "") + (document.querySelector(".e-blur-fps")?.textContent || "");
    open.fps = was;
    await edExport(true);
    return { got, note, fps: S.clips.find((c) => c.id === S.open)?.fps };
  });
  await blurDone(page);
  await sleep(800);
  check("Blur: the frame rate setting is not sent, the rest is", fps.got.blur && !fps.got.blur.fps && fps.got.blur.height === 720 && fps.got.blur.codec === "hevc", JSON.stringify(fps.got.blur));
  check("Blur: the note shows only for clips above 60 fps, and names their rate", fps.note.startsWith("Your clips are 144 fps.") && fps.note.endsWith(" fps. If you plan to use Blur, use Export with Blur first."), fps.note);
  await editOne(page, false);
  const plain = await page.evaluate(async () => {
    let got = null;
    const inv = window.__TAURI__.core.invoke;
    window.__TAURI__.core.invoke = (cmd, args) => { if (cmd === "export_clip") got = args.opts.out; return inv(cmd, args); };
    await edExport(false);
    window.__TAURI__.core.invoke = inv;
    localStorage.removeItem("glint.exportOut");
    return got;
  });
  check("plain export: the frame rate setting is still sent", plain && plain.fps === 30, JSON.stringify(plain));

  check("no page errors", !errors.length, errors.join(" | "));
  await browser.close();
  server.close();
  console.log(failed ? `${failed} FAILED` : "all passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
