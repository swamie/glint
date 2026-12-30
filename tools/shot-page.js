// A page with the mock backend and a screenshot in the library, for the tests of the screenshot editor.
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const root = path.join(__dirname, "..");
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".json": "application/json", ".woff2": "font/woff2" };

let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra !== "" ? ` (${extra})` : ""}`); return !!ok; };

async function start() {
  const pictures = new Map(), asked = [];
  const server = http.createServer((req, res) => {
    const name = decodeURIComponent(req.url.split("?")[0]);
    asked.push(name);
    if (pictures.has(name)) { res.writeHead(200, { "Content-Type": types[path.extname(name)] }); return res.end(pictures.get(name)); }
    const file = path.join(root, name);
    if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
    fs.readFile(file, (err, data) => (err ? (res.writeHead(404), res.end()) : (res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream" }), res.end(data))));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const browser = await chromium.launch();
  const errors = [];

  /** `draw(ctx, w, h)` makes the screenshot. */
  async function open({ w = 1280, h = 720, dpr = 1, size = [1280, 720], draw, name = "Test shot", ext = "png", settings = {}, theme = "", start: go = true } = {}) {
    const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: dpr });
    page.on("pageerror", (e) => errors.push(e.stack || e.message));
    page.on("console", (m) => { if (m.type() === "error" && !/404/.test(m.text())) errors.push(m.text()); });
    await page.addInitScript((s) => { try { localStorage.setItem("glint.tour", "done"); localStorage.setItem("glint.seenVersion", "99.0.0"); if (Object.keys(s).length) localStorage.setItem("mock.settings", JSON.stringify(s)); } catch {} }, settings);
    await page.goto(`http://127.0.0.1:${server.address().port}/ui/index.html`);
    await page.waitForFunction(() => typeof S === "object" && S.settings && S.clips?.length && PLUG.ready);
    await page.evaluate(() => { if (document.querySelector(".wn-dlg")) wnClose(); document.querySelectorAll(".pl-card, .tour").forEach((e) => e.remove()); });
    if (theme) await page.evaluate((id) => { S.settings.theme = id; window.applyGlintTheme(id, ""); }, theme);
    const file = `/pictures/${name}.${ext}`;
    const data = await page.evaluate(([[pw, ph], code, mime]) => {
      const c = Object.assign(document.createElement("canvas"), { width: pw, height: ph }), x = c.getContext("2d");
      if (code) new Function("x", "w", "h", `(${code})(x, w, h)`)(x, pw, ph);
      else {
        const img = x.createImageData(pw, ph);
        let seed = 7;
        for (let i = 0; i < img.data.length; i += 4) {
          seed = (seed * 16807) % 2147483647;
          const px = (i / 4) % pw, py = Math.floor(i / 4 / pw);
          img.data[i] = (px * 255) / pw; img.data[i + 1] = (py * 255) / ph; img.data[i + 2] = seed % 256; img.data[i + 3] = 255;
        }
        x.putImageData(img, 0, 0);
      }
      return c.toDataURL(mime, 1).split(",")[1];
    }, [size, draw ? String(draw) : "", ext === "jpg" ? "image/jpeg" : "image/png"]);
    pictures.set(file, Buffer.from(data, "base64"));
    await page.evaluate(([p, title, [pw, ph]]) => { const c = S.clips.find((x) => x.kind === "shot"); Object.assign(c, { path: p, title, width: pw, height: ph }); window.shot = c; window.__mockPath = p; }, [file, name, size]);
    const help = {
      page,
      E: (fn, arg) => page.evaluate(fn, arg),
      edit: async () => { await page.evaluate(() => seOpen(shot)); await page.waitForFunction(() => SE?.env.src); await help.still(); },
      still: () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))),
      /** From the canvas to the page. */
      at: (x, y) => page.evaluate(([cx, cy]) => { const b = SE.stage.root.getBoundingClientRect(), p = SE.stage.toScreen(cx, cy), k = b.width / SE.stage.root.clientWidth; return [b.left + p[0] * k, b.top + p[1] * k]; }, [x, y]),
      drag: async (from, to, { key, hold } = {}) => {
        if (key) await page.keyboard.press(key);
        const a = await help.at(...from), b = await help.at(...to);
        if (hold) await page.keyboard.down(hold);
        await page.mouse.move(...a);
        await page.mouse.down();
        await page.mouse.move((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, { steps: 3 });
        await page.mouse.move(...b, { steps: 3 });
        await page.mouse.up();
        if (hold) await page.keyboard.up(hold);
        await help.still();
      },
      click: async (x, y) => { await page.mouse.click(...(await help.at(x, y))); await help.still(); },
      layers: () => page.evaluate(() => SE.doc.layers.map((l) => ({ ...l }))),
      /** The finished picture and the original as pixels, inside the page: `fn(out, src, arg)` looks at them. */
      pixels: (fn, arg) => page.evaluate(async ([code, a]) => {
        const { finished } = await import("./shot/render.js");
        const read = (c) => ({ w: c.width, h: c.height, d: c.getContext("2d").getImageData(0, 0, c.width, c.height).data });
        const s = Object.assign(document.createElement("canvas"), { width: SE.env.src.width, height: SE.env.src.height });
        s.getContext("2d").drawImage(SE.env.src, 0, 0);
        return new Function("out", "src", "arg", `return (${code})(out, src, arg)`)(read(finished(SE.doc, SE.env)), read(s), a);
      }, [String(fn), arg]),
      close: () => page.close(),
    };
    if (go) await help.edit();
    return help;
  }
  const end = async () => {
    check("no errors in the page", !errors.length, [...new Set(errors)].slice(0, 5).join(" | "));
    await browser.close();
    server.close();
    console.log(failed ? `${failed} FAILED` : "all passed");
    process.exit(failed ? 1 : 0);
  };
  return { open, end, asked, errors, browser, pictures };
}
module.exports = { start, check };
