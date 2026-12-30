const fs = require("fs");
const path = require("path");
const acorn = require("acorn");
const { analyze } = require("eslint-scope");
const jam = require("./music-jam.js");

const root = path.resolve(process.argv[2] || path.join(__dirname, ".."));
const PAGES = ["index.html", "libwin.html", "shotpop.html"];
const BROWSER = new Set([...Object.getOwnPropertyNames(globalThis).filter((n) => !["process", "global", "Buffer", "require"].includes(n)),
  ..."window document location localStorage sessionStorage innerWidth innerHeight devicePixelRatio matchMedia getComputedStyle requestAnimationFrame cancelAnimationFrame CSS Node HTMLElement HTMLMediaElement HTMLSelectElement HTMLOptionElement HTMLInputElement KeyboardEvent MouseEvent PointerEvent XMLHttpRequest MutationObserver ResizeObserver IntersectionObserver DOMMatrix DOMParser Path2D Image ImageData Audio AudioContext AudioWorkletNode MediaStream MediaStreamAudioDestinationNode RTCPeerConnection FileReader FontFace OffscreenCanvas ImageDecoder createImageBitmap".split(" ")]);
const APP_EXTRA = new Set(["module", "GlintStudio"]);
const PLUGIN_EXTRA = new Set(["Glint"]);

let failed = 0;
const check = (name, problems) => {
  console.log(`${problems.length ? "FAIL" : "PASS"} ${name}`);
  for (const p of problems) console.log(`     ${p}`);
  if (problems.length) failed++;
};
function read(file, sourceType = "script") {
  const ast = acorn.parse(fs.readFileSync(file, "utf8"), { ecmaVersion: 2025, sourceType, ranges: true, locations: true, allowReturnOutsideFunction: sourceType === "script" });
  const top = analyze(ast, { ecmaVersion: 2022, sourceType }).globalScope;
  const names = new Map();
  for (const v of top.variables) if (v.defs.length) names.set(v.name, { line: v.defs[0].name.loc.start.line, kind: v.defs[0].type === "Variable" ? v.defs[0].parent.kind : v.defs[0].type === "ClassName" ? "class" : "function" });
  const guarded = new Set();
  (function walk(n) {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n)) return n.forEach(walk);
    if (n.type === "UnaryExpression" && n.operator === "typeof" && n.argument.type === "Identifier") guarded.add(n.argument.name);
    for (const k in n) if (k !== "loc" && k !== "range") walk(n[k]);
  })(ast.body);
  const used = new Map();
  for (const r of top.through) if (!used.has(r.identifier.name)) used.set(r.identifier.name, r.identifier.loc.start.line);
  return { names, used, guarded, ast };
}

let app = null;
for (const page of PAGES) {
  const html = fs.readFileSync(path.join(root, "ui", page), "utf8");
  const files = [...html.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
  const scripts = files.map((f) => ({ f, ...read(path.join(root, "ui", f)) }));
  const first = new Map(), twice = [], unknown = [];
  for (const s of scripts) for (const [n, d] of s.names) {
    const had = first.get(n);
    if (!had) { first.set(n, { f: s.f, ...d }); continue; }
    const breaks = [had.kind, d.kind].some((k) => ["let", "const", "class"].includes(k));
    twice.push(`${n}: ${had.f}:${had.line} (${had.kind}) and ${s.f}:${d.line} (${d.kind}): ${breaks ? `${s.f} does not run at all` : `${s.f} replaces the first one`}`);
  }
  const onlyMainWindowCallsIt = (s, n) => page !== PAGES[0] && app.scripts.has(s.f) && app.names.has(n);
  for (const s of scripts) for (const [n, line] of s.used) if (!first.has(n) && !onlyMainWindowCallsIt(s, n) && !BROWSER.has(n) && !APP_EXTRA.has(n) && !s.guarded.has(n)) unknown.push(`${n}: used in ${s.f}:${line}`);
  check(`${page}: ${files.length} scripts, ${first.size} names, none declared by two scripts`, twice);
  check(`${page}: every name its scripts use is declared by one of them or is the browser's`, unknown);
  if (page === PAGES[0]) app = { names: first, scripts: new Set(files) };
}

const shot = path.join(root, "ui", "shot");
if (fs.existsSync(shot)) {
  const files = fs.readdirSync(shot).filter((f) => f.endsWith(".js")), parts = new Map(files.map((f) => [f, read(path.join(shot, f), "module")]));
  const given = new Map(files.map((f) => [f, new Set(parts.get(f).ast.body.filter((n) => n.type === "ExportNamedDeclaration").flatMap((n) => (n.declaration ? (n.declaration.declarations ? n.declaration.declarations.map((d) => d.id.name) : [n.declaration.id.name]) : n.specifiers.map((s) => s.exported.name))))]));
  const wrong = [], unused = [];
  for (const [f, { ast, used, guarded }] of parts) {
    for (const [n, line] of used) if (!app.names.has(n) && !BROWSER.has(n) && !guarded.has(n)) wrong.push(`${n}: used in shot/${f}:${line}`);
    const text = fs.readFileSync(path.join(shot, f), "utf8");
    for (const n of ast.body.filter((x) => x.type === "ImportDeclaration")) for (const s of n.specifiers) {
      const from = n.source.value.replace("./", "");
      if (!given.get(from)?.has(s.imported.name)) wrong.push(`${s.imported.name}: imported in shot/${f}, but ${from} does not export it`);
      if ((text.match(new RegExp(`\\b${s.local.name}\\b`, "g")) || []).length < 2) unused.push(`${s.local.name}: imported in shot/${f} and not used`);
    }
  }
  check(`shot/: ${files.length} modules, every name they use or import exists`, wrong);
  check("shot/: every import is used", unused);
}

const plugins = path.join(root, "plugins");
for (const kind of ["builtin", "official", "locked"].filter((k) => fs.existsSync(path.join(plugins, k)))) for (const id of fs.readdirSync(path.join(plugins, kind))) {
  const manifest = path.join(plugins, kind, id, "plugin.json");
  if (!fs.existsSync(manifest)) continue;
  const js = JSON.parse(fs.readFileSync(manifest, "utf8")).ui;
  const { used } = read(path.join(plugins, kind, id, js));
  const from = [...used.keys()].filter((n) => app.names.has(n) && !BROWSER.has(n));
  check(`plugin ${id}: the app's names it uses exist (${from.map((n) => `${n} of ${app.names.get(n).f}`).join(", ") || "it uses none"})`,
    [...used].filter(([n]) => !app.names.has(n) && !BROWSER.has(n) && !PLUGIN_EXTRA.has(n)).map(([n, line]) => `${n}: used in ${js}:${line}, but no script of the app declares it`));
}
if (!jam.isIn(root)) console.log(jam.SKIPPED);
if (failed) console.log("\nA name of the browser that is missing here belongs in the BROWSER list of tools/names-check.js.");
console.log(failed ? `${failed} FAILED` : "all passed");
process.exit(failed ? 1 : 0);
