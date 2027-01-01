"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const root = path.join(__dirname, "..", "website");
const PORT = 8824;
const SHOTS = process.env.SHOTS || "";
const EXE = "https://github.com/swamie/glint/releases/latest/download/GlintSetup.exe";
const STORE = "https://apps.microsoft.com/detail/9PJQGJSMTW32";
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".webp": "image/webp", ".woff2": "font/woff2", ".mp4": "video/mp4" };
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split("?")[0]);
  const file = path.join(root, rel === "/" ? "index.html" : rel);
  if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => (err ? (res.writeHead(404), res.end("not found")) : (res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream" }), res.end(data))));
});
let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` (${extra})` : ""}`); };

const systems = {
  windows: { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36", viewport: { width: 1440, height: 900 } },
  mac: { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15", viewport: { width: 1440, height: 900 } },
  linux: { userAgent: "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0", viewport: { width: 1440, height: 900 } },
  phone: { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
  "windows, narrow": { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36", viewport: { width: 390, height: 844 } },
};

(async () => {
  await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
  const browser = await chromium.launch();
  for (const [system, opts] of Object.entries(systems)) {
    const windows = system.startsWith("windows");
    for (const lang of ["en", "ko", "el"]) {
      const context = await browser.newContext({ ...opts, locale: lang, deviceScaleFactor: SHOTS ? 2 : 1, permissions: ["clipboard-read", "clipboard-write"] });
      const page = await context.newPage();
      const errors = [];
      const elsewhere = new Set();
      page.on("pageerror", (e) => errors.push(e.message));
      await page.route((url) => url.hostname !== "127.0.0.1", (route) => { elsewhere.add(new URL(route.request().url()).hostname); return route.abort(); });
      await page.goto(`http://127.0.0.1:${PORT}/`);
      const hero = await page.evaluate(() => ({
        text: document.querySelector(".hero").innerText.replace(/\s+/g, " "),
        links: [...document.querySelectorAll("a[data-dl], .hero a")].filter((a) => a.offsetParent).map((a) => a.href),
        wide: document.documentElement.scrollWidth > innerWidth,
        copy: !!document.querySelector("[data-copy]").offsetParent,
      }));
      const name = `${system}, ${lang}`;
      if (windows) {
        check(`${name}: Glint is free and open source, with the installer and the Store beside it`, /Free and open source|무료 오픈 소스|Δωρεάν και ανοιχτού κώδικα/.test(hero.text) && !/MB/.test(hero.text) && hero.links.includes(EXE) && hero.links.includes(STORE), hero.text.slice(0, 200));
        check(`${name}: the way past Windows' warning is in the steps`, /Run anyway|실행을|Εκτέλεση/.test(await page.textContent(".steps")));
      } else {
        check(`${name}: says that Glint runs on Windows and offers no .exe`, /Windows 10/.test(hero.text) && hero.copy && !hero.links.some((l) => l.endsWith(".exe")), hero.links.join(" "));
        await page.click("[data-copy]");
        await page.waitForSelector("[data-copied]:not([hidden])");
        check(`${name}: the button copies the address of the site`, (await page.evaluate(() => navigator.clipboard.readText())) === "https://glintclip.com/");
      }
      check(`${name}: nothing is wider than the window, no errors, no other server than GitHub's version number`, !hero.wide && !errors.length && [...elsewhere].every((h) => h === "api.github.com"), [...errors, ...elsewhere].join("; "));
      if (opts.viewport.width < 500) check(`${name}: each feature's picture is as wide as its text`, await page.evaluate(() => [...document.querySelectorAll(".feat")].every((f) => f.querySelector(".shot").offsetWidth === f.offsetWidth)));
      if (SHOTS && (lang === "en" || system === "phone" || system === "windows")) await page.screenshot({ path: path.join(SHOTS, `after-${system.replace(/\W+/g, "-")}-${lang}.png`) });
      await context.close();
    }
  }
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const meta = (key) => html.match(new RegExp(`<meta (?:property|name)="${key}" content="([^"]+)"`))?.[1];
  check("a shared link shows a large picture", meta("twitter:card") === "summary_large_image" && meta("og:url") === "https://glintclip.com/" && fs.existsSync(path.join(root, new URL(meta("og:image")).pathname)));
  await browser.close();
  server.close();
  console.log(failed ? `${failed} FAILED` : "ALL PASS");
  process.exit(failed ? 1 : 0);
})();
