// What the player made or typed must not get lost: deleted sound rows, renames, the ways the window closes,
// a failed export. In the page with the mock backend; needs ffmpeg for the test video.
//   [ONLY=rows,rename,close,export,failed] node tools/keep-edits-test.js [ui folder]
"use strict";
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { chromium } = require("playwright");

const ui = path.resolve(process.argv[2] || path.join(__dirname, "..", "ui"));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "glint-keep-"));
const video = path.join(tmp, "test.mp4");
execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-t", "20", "-c:v", "libx264", "-preset", "ultrafast", "-g", "15", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", video]);
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".mp4": "video/mp4", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split("?")[0]);
  const file = rel.endsWith(".mp4") ? video : path.join(ui, rel === "/" ? "index.html" : rel);
  fs.stat(file, (err, st) => {
    if (err || !(file === video || file.startsWith(ui))) { res.writeHead(404); return res.end(); }
    const type = types[path.extname(file)] || "application/octet-stream";
    const r = /bytes=(\d*)-(\d*)/.exec(req.headers.range || "");
    const a = r?.[1] ? +r[1] : 0, b = r?.[2] ? +r[2] : st.size - 1;
    res.writeHead(r ? 206 : 200, { "Content-Type": type, "Content-Length": b - a + 1, "Accept-Ranges": "bytes", ...(r ? { "Content-Range": `bytes ${a}-${b}/${st.size}` } : {}) });
    fs.createReadStream(file, { start: a, end: b }).pipe(res);
  });
});

const only = (process.env.ONLY || "").split(",").filter(Boolean);
const wanted = (name) => !only.length || only.includes(name);
let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` (${extra})` : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
  const errors = [];
  let page;
  const E = (fn, arg) => page.evaluate(fn, arg);
  const fresh = async () => {
    if (page) await page.close();
    page = await browser.newPage({ viewport: { width: 1400, height: 860 } });
    page.setDefaultTimeout(8000);
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => { try { localStorage.setItem("glint.tour", "done"); localStorage.setItem("glint.seenVersion", "99.0.0"); } catch {} });
    await page.goto(`http://127.0.0.1:${server.address().port}/index.html`);
    await page.waitForFunction(() => typeof S === "object" && S.status && S.settings && S.clips?.length);
    await sleep(400);
    await E(() => {
      if (document.querySelector(".wn-dlg")) wnClose();
      const core = window.__TAURI__.core, real = core.invoke;
      window.__sent = [];
      window.__answer = {};
      core.invoke = async (cmd, args, options) => {
        window.__sent.push([cmd, args === undefined ? undefined : JSON.parse(JSON.stringify(args)), performance.now()]);
        return window.__answer[cmd] ? window.__answer[cmd](args, real) : real(cmd, args, options);
      };
      window.__wins = () => window.__sent.filter(([c]) => c === "win_action").map(([, a]) => a.action);
      window.__until = async (fn, ms = 8000) => { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) throw new Error("timed out: " + fn); await new Promise((r) => setTimeout(r, 30)); } };
    });
  };
  const until = (fn) => page.waitForFunction(fn);
  const edit = async (id) => {
    await E(async (id) => { openClip(id); await S.player.setEdit(true); await S.player.whenTracks(5000); }, id);
    await sleep(300);
  };
  const cut = () => E(() => { const m = S.player.model; emSnapshot(m); emTrimPiece(m, 0, "end", m.duration * 0.6); });
  const asked = () => E(() => !$("#confirm").hidden && !!document.querySelector("#confirm .ed-unsaved"));

  if (wanted("rows")) {
    await fresh();
    const pid = await E(() => window.__mockProjects.list[0].id);
    const open = async () => {
      await E(async (id) => { await projOpen(id); }, pid);
      await until(() => S.player?.model && S.player.whenTracks.ready());
      await sleep(200);
    };
    const rows = () => E(() => S.player.model.audio.filter((r) => r.kind === "track").map((r) => r.title));
    const drop = (title) => E((title) => { const m = S.player.model; emSnapshot(m); emRemoveRow(m, m.audio.find((r) => r.title === title).id); S.player.edSync("rows"); projDirty(S.player, "rows"); }, title);
    await open();
    const all = await rows();
    check("a project with several sounds has a row for each", all.length > 1, all.join(", "));
    const last = all[all.length - 1], left = all.slice(0, -1).join();
    await drop(last);
    check("the row can be deleted", (await rows()).join() === left);
    await E(() => closeClip());
    await sleep(300);
    await open();
    check("a deleted sound row stays deleted after opening the project again", (await rows()).join() === left, (await rows()).join(", "));
    await sleep(2500);
    const gone = await E((id) => JSON.parse(window.__mockProjects.list.find((p) => p.id === id).state).gone, pid);
    check("the saved edit still says it is deleted", gone.join() === last, JSON.stringify(gone));
    await E(async (id) => { await projAdd(id, ["c1"]); }, pid);
    await until(() => S.player?.model?.sources?.length === 4 && S.player.whenTracks.ready());
    await sleep(300);
    check("a deleted sound row stays deleted when a clip is added", (await rows()).join() === left, (await rows()).join(", "));
    await E(() => S.player.command("undo"));
    await sleep(100);
    check("undo right after the clip was added brings no row back", (await rows()).join() === left, (await rows()).join(", "));
  }

  if (wanted("rename")) {
    await fresh();
    await edit("c2");
    await E(() => {
      window.__answer.rename_clip = async (args, real) => ({ ...(await real("rename_clip", args)), path: `/${args.title}.mp4` });
      const P = S.player, m = P.model;
      m.audio.forEach((r) => { if (r.kind === "track") r.path = "/x-" + r.title + ".mp4"; });
      medFromPiece(P, { off: 2, len: 3, at: 2, title: "piece" }, null);
      P.edit("group", (mm) => { emUngroup(mm, [{ row: "video", seg: 0 }]); });
      P.exportedState = edState(m);
    });
    const paths = () => E(() => { const m = S.player.model; return { sound: m.audio.filter((r) => r.kind === "file").map((r) => r.path), over: m.overlays.map((o) => o.path), clip: m.clipPath }; });
    const before = await paths();
    check("the clip has detached sound and a piece on the picture", before.sound.length > 1 && before.over.length === 1 && [...before.sound, ...before.over].every((p) => p === "/__test.mp4"), JSON.stringify(before));
    await E(() => edRenameClip(document.querySelector("#modal .viewer"), S.player.clipMeta, "Ace"));
    const after = await paths();
    check("a rename moves them to the clip's new file", after.clip === "/Ace.mp4" && [...after.sound, ...after.over].every((p) => p === "/Ace.mp4"), JSON.stringify(after));
    check("an exported edit does not count as unsaved after a rename", await E(() => !edUnsaved(S.player)));
    await E(() => { S.player.command("undo"); S.player.command("redo"); });
    const again = await paths();
    check("undo and redo keep the new file", again.sound.length > 1 && [...again.sound, ...again.over].every((p) => p === "/Ace.mp4"), JSON.stringify(again));

    const pid = await E(() => window.__mockProjects.list[0].id);
    await E(async (id) => {
      closeClip();
      await projOpen(id);
      await window.__until(() => S.player?.model && S.player.whenTracks.ready());
      S.player.edit("group", (mm) => { emUngroup(mm, [{ row: "video", seg: 0 }]); });
      await new Promise((r) => setTimeout(r, 2500));
      closeClip();
      const p = window.__mockProjects.list.find((x) => x.id === id), s = JSON.parse(p.state);
      for (const r of s.audio) if (r.kind === "file") r.path = "/old name.mp4";
      projCache.clear();
      p.state = JSON.stringify(s);
      await projOpen(id);
      await window.__until(() => S.player?.model && S.player.whenTracks.ready());
    }, pid);
    const proj = await E(() => ({ rows: S.player.model.audio.filter((r) => r.kind === "file").map((r) => r.path), clip: S.player.sources()[0].path }));
    check("a project follows a clip renamed since", proj.rows.length > 0 && proj.rows.every((p) => p === proj.clip), JSON.stringify(proj));
  }

  if (wanted("close")) {
    const ways = { "the X button": () => page.evaluate(() => { document.querySelector('.topbar [data-win="close"], [data-win="close"]').click(); }), "Alt+F4": () => E(() => { window.__mockEmit("close-asked", "close"); }), "Quit in the tray": () => E(() => { window.__mockEmit("close-asked", "quit"); }) };
    for (const [name, ask] of Object.entries(ways)) {
      const last = name === "Quit in the tray" ? "quit" : "close";
      const wins = () => E(() => window.__wins().filter((x) => x !== "exports-done"));
      await fresh();
      await edit("c2");
      await cut();
      await ask();
      await sleep(300);
      check(`${name} asks about an unsaved clip edit`, (await asked()) && !(await wins()).includes(last), (await wins()).join());
      if (name !== "the X button") check(`${name}: Glint is told that the page works on it, and comes to the front to ask`, (await wins()).join() === "asked,front", (await wins()).join());
      await page.keyboard.press("Escape");
      await sleep(200);
      check(`${name}: Keep editing keeps the window and the edit`, await E(() => S.open === "c2" && edUnsaved(S.player) && !["close", "quit"].some((x) => window.__wins().includes(x))));
      await ask();
      await sleep(200);
      if (name !== "the X button") { await ask(); await sleep(200); check(`${name} a second time still asks once`, await asked()); }
      if (await asked()) await page.click("#confirm .ed-leave");
      await sleep(300);
      check(`${name}: leaving the edit closes`, (await wins()).pop() === last && (await E(() => S.open === null)), (await wins()).join());

      await fresh();
      await E(() => { goPage("settings"); S.settings.custom_css = "p{left:0}"; saveSettings(); });
      await ask();
      await sleep(400);
      const order = await E(() => window.__sent.filter(([c, a]) => c === "save_settings" || (c === "win_action" && /^(close|quit)$/.test(a.action))).map(([c]) => c));
      check(`${name} saves a setting changed just before`, order.join() === "save_settings,win_action", order.join());

      await fresh();
      await E(() => { window.__answer.save_settings = () => new Promise(() => {}); saveSettings(); });
      await ask();
      await sleep(2000);
      check(`${name} closes even when saving hangs`, (await wins()).pop() === last);
      await E(() => { window.jobsRows = () => { throw new Error("broken"); }; edUnsaved = () => { throw new Error("broken"); }; S.open = "c2"; window.__sent.length = 0; });
      await ask();
      await sleep(2000);
      check(`${name} closes even when the page is broken`, (await wins()).pop() === last);
    }

    await fresh();
    await E(() => { localStorage.setItem("glint.cssOpen", "1"); goPage("settings", "look"); });
    await sleep(300);
    await page.click("[data-cp-css]");
    await page.keyboard.type("b{top:0}");
    await E(() => { window.__mockEmit("close-asked", "close"); });
    await sleep(500);
    const typed = await E(() => window.__sent.filter(([c]) => c === "save_settings").map(([, a]) => a.settings.custom_css).pop());
    check("Alt+F4 while typing saves what is in the field", typed === "b{top:0}", String(typed));

    await fresh();
    await E(() => { const c = S.clips.find((x) => x.id === "c12"); c.path = Object.assign(document.createElement("canvas"), { width: 320, height: 180 }).toDataURL(); seOpen(c); });
    await page.waitForFunction(() => SE?.env.src);
    await E(() => { SE.set({ ...SE.doc, layers: [{ id: "a", type: "rect", x: 5, y: 5, w: 40, h: 20, stroke: "#ff0000", sw: 2 }] }); window.__mockEmit("close-asked", "close"); });
    await sleep(300);
    const kept = await E(() => [$("#confirm").hidden && !SE, window.__wins().pop(), Object.values(__mockEdits().draft).some((d) => d.doc.includes('"type":"rect"'))]);
    check("a drawing on a screenshot is kept without a question", kept.join() === "true,close,true", kept.join());

    await fresh();
    await E(() => { window.__got = "none"; ask("Delete it?", "Delete").then((v) => { window.__got = v; }); window.__mockEmit("close-asked", "close"); });
    await sleep(300);
    check("closing answers an open question with Cancel and closes", await E(() => window.__got === false && $("#confirm").hidden && window.__wins().pop() === "close"));
  }

  if (wanted("export")) {
    const start = async (o = {}) => {
      await fresh();
      await edit("c2");
      await cut();
      await E((o) => { if (o.fail) window.__mockExport = "fail"; if (o.quits) S.settings.close_to_tray = false; window.__run = edExport(!!o.blur); }, o);
      await sleep(500);
      await E(() => { document.querySelector('[data-win="close"]').click(); });
      await sleep(300);
    };
    await start({ blur: true });
    check("closing during an export hides the window and keeps the page", (await E(() => window.__wins().pop())) === "close-after-export" && !(await asked()), (await E(() => window.__wins())).join());
    check("nothing plays in the hidden window", await E(() => !S.player || !S.player.playing()));
    await E(() => window.__run);
    await sleep(200);
    const steps = await E(() => window.__sent.filter(([c]) => ["export_clip", "blur_clip", "win_action"].includes(c)).map(([c, a]) => (c === "win_action" ? a.action : c)));
    check("Blur starts after the export, and only then the window closes", steps.join() === "export_clip,close-after-export,blur_clip,exports-done", steps.join());
    check("the new clip is not played in the hidden window", await E(() => S.open === "c2" && !S.player.playing()));

    await start({ fail: true });
    await E(() => window.__run);
    await sleep(200);
    check("a failed export keeps the hidden page and its edit", await E(() => window.__wins().slice(-2).join() === "stay,exports-done" && edUnsaved(S.player)), (await E(() => window.__wins())).join());

    await start({ quits: true });
    check("with 'Quit Glint' the X button asks before it stops an export", await E(() => !$("#confirm").hidden && /Quit anyway/.test($("#confirm").textContent) && !window.__wins().length));

    const question = () => E(() => ($("#confirm").hidden ? "" : $("#confirm p").textContent));
    const asksToQuit = async (name, words) => {
      await E(() => { window.__sent.length = 0; window.__mockEmit("close-asked", "quit"); });
      await sleep(300);
      const text = await question();
      check(`Quit asks ${name}`, words.test(text) && !(await E(() => window.__wins())).includes("quit"), text);
      await page.keyboard.press("Escape");
      await sleep(200);
      check(`Cancel keeps Glint running ${name}`, !(await E(() => window.__wins())).includes("quit"));
    };
    const late = async (cmd, blur) => {
      await fresh();
      await edit("c2");
      await cut();
      await E(([cmd, blur]) => {
        window.__answer[cmd] = async (args, real) => { await new Promise((r) => { window.__go = r; }); return real(cmd, args); };
        if (cmd === "replace_clips") { edSetReplace(true); edSetReplaceAsked(); }
        window.__run = edExport(blur);
      }, [cmd, blur]);
      await until(() => !!window.__go);
      await sleep(100);
    };
    await late("export_clip", false);
    await asksToQuit("before the first progress of an export", /still running/);
    await E(() => { window.__go(); return window.__run; });
    for (const [cmd, blur, step] of [["replace_clips", false, "replaces the original"], ["blur_clip", true, "hands its clip to Blur"]]) {
      await late(cmd, blur);
      await asksToQuit(`while an export ${step}`, /still running/);
      await E(() => { window.__go(); edSetReplace(false); return window.__run; });
    }

    for (const [what, words] of [["stream", /You are live/], ["recording", /A recording is running/], ["renders", /still running/]]) {
      await fresh();
      await E((what) => { window.__answer.quit_ends = () => ({ stream: false, recording: false, renders: 0, [what]: true }); }, what);
      await asksToQuit(`while Glint says: ${what}`, words);
      await E(() => { window.__sent.length = 0; window.__mockEmit("close-asked", "close"); });
      await sleep(300);
      check(`closing to the tray does not ask about a ${what}`, !(await question()) && (await E(() => window.__wins())).pop() === "close");
      await E(() => { S.settings.close_to_tray = false; window.__sent.length = 0; window.__mockEmit("close-asked", "close"); });
      await sleep(300);
      check(`closing asks about a ${what} when it quits Glint`, words.test(await question()));
      await page.click('#confirm [data-c="yes"]');
      await sleep(300);
      check(`Quit Glint in the question about a ${what} closes`, (await E(() => window.__wins())).pop() === "close");
    }
    await fresh();
    await E(() => { window.__answer.quit_ends = () => new Promise(() => {}); window.__mockEmit("close-asked", "quit"); });
    await sleep(2000);
    check("Quit works when Glint does not say what runs", (await E(() => window.__wins())).pop() === "quit");

    await start({});
    await E(() => { window.__mockEmit("close-asked", "update"); });
    await sleep(100);
    check("an automatic update waits for an export", !(await E(() => window.__wins())).includes("update-ready"));
    await E(() => window.__run);
    await fresh();
    await edit("c2");
    await cut();
    await E(() => { window.__mockEmit("close-asked", "update"); });
    await sleep(200);
    check("an automatic update waits for an unsaved edit and asks nothing", !(await asked()) && (await E(() => window.__wins())).join() === "asked");
    await E(() => { closeClip(); window.__mockEmit("close-asked", "update"); });
    await sleep(200);
    check("an automatic update goes on without one", (await E(() => window.__wins())).pop() === "update-ready");

    await fresh();
    await E(() => { window.__answer.save_settings = () => new Promise(() => {}); saveSettings(); window.__mockEmit("close-asked", "update"); });
    await sleep(2000);
    check("an automatic update waits when a setting could not be saved", (await E(() => window.__wins())).join() === "asked");
    await fresh();
    await E(() => { S.settings.custom_css = "i{left:0}"; saveSettings(); window.__mockEmit("close-asked", "hold-over"); });
    await sleep(300);
    const over = await E(() => window.__sent.filter(([c]) => c === "save_settings" || c === "win_action").map(([c, a]) => a.action || c));
    check("a hidden window that is no longer held saves and closes", over.join() === "asked,save_settings,hold-over", over.join());
    await fresh();
    await edit("c2");
    await cut();
    await E(() => { window.__mockEmit("close-asked", "hold-over"); });
    await sleep(300);
    check("with an unsaved edit it stays hidden and asks nothing", !(await asked()) && (await E(() => window.__wins())).join() === "asked" && (await E(() => edUnsaved(S.player))));
    await start({});
    await E(() => { window.__sent.length = 0; window.__mockEmit("close-asked", "hold-over"); });
    await sleep(100);
    const before = await E(() => window.__wins().join());
    await E(() => window.__run);
    await sleep(300);
    check("with an export it closes after that", before === "asked" && (await E(() => window.__wins())).includes("hold-over"), before);
    await fresh();
    await E(() => { edUnsaved = () => { throw new Error("broken"); }; S.open = "c2"; window.__mockEmit("close-asked", "update"); });
    await sleep(2000);
    check("an automatic update waits when the page is broken", (await E(() => window.__wins())).join() === "asked");
  }

  if (wanted("failed")) {
    for (const how of ["fails", "is cancelled"]) {
      await fresh();
      await edit("c2");
      await cut();
      const before = await E(() => JSON.stringify([S.player.model.cuts, S.player.model.removed, S.player.model.parts]));
      await E((how) => { if (how === "fails") window.__mockExport = "fail"; window.__run = edExport(false); }, how);
      await sleep(400);
      await E(() => edCloseAsk());
      check(`a clip can be closed while it exports (${how})`, await E(() => S.open === null));
      if (how !== "fails") await E(() => projExpStop("c2"));
      await E(() => window.__run);
      await edit("c2");
      const after = await E(() => JSON.stringify([S.player.model.cuts, S.player.model.removed, S.player.model.parts]));
      check(`its edit is there again when the export ${how}`, after === before && (await E(() => edUnsaved(S.player))), after === before ? "" : `${before} -> ${after}`);
      check("undo still works on it", await E(() => { const n = S.player.model.undo.length; S.player.command("undo"); return n > 0 && S.player.model.undo.length === n - 1; }));
      await E(() => closeClip());
      await edit("c2");
      check("it comes back once, not every time", await E(() => !emChanged(S.player.model)));
    }
  }

  if (wanted("rename")) {
    await fresh();
    await edit("c2");
    await E(() => {
      window.__answer.rename_clip = async (args, real) => ({ ...(await real("rename_clip", args)), path: `/${args.title}.mp4` });
      S.player.stop();
      S.player.seek(12);
    });
    await sleep(700);
    await E(() => edRenameClip(document.querySelector("#modal .viewer"), S.player.clipMeta, "Paused"));
    await sleep(900);
    const paused = await E(() => [S.player.playing(), S.player.v.currentTime, S.player.v.getAttribute("src")]);
    check("a paused clip stays paused at its place when it is renamed", !paused[0] && Math.abs(paused[1] - 12) < 0.1 && /Paused/.test(paused[2]), paused.join());
    await E(() => { S.player.toggle(); });
    await sleep(400);
    await E(() => edRenameClip(document.querySelector("#modal .viewer"), S.player.clipMeta, "Playing"));
    await sleep(900);
    check("a playing clip goes on playing", await E(() => S.player.playing() && S.player.v.currentTime > 12.5));
    await E(() => { closeClip(); openClip("c2"); videosMoved(edPlayUrl("/Playing.mp4"), "/fresh.mp4"); });
    await sleep(900);
    check("a clip that was just opened still starts when its light copy is ready", await E(() => S.player.playing()));
  }

  check("no page errors", !errors.length, errors.join(" | "));
  await browser.close();
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failed ? `${failed} FAILED` : "all passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(String(e.stack || e).slice(0, 1500)); process.exit(2); });
