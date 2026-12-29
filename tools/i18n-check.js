//   node tools/i18n-check.js <ui folder> [language code, default ko] [file.js ...]
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const strict = process.argv.includes("--check");
const args = process.argv.slice(2).filter((a) => a !== "--check");
const ui = args[0];
const code = /^[a-z]{2}$/.test(args[1] || "") ? args[1] : "ko";
const only = args.slice(/^[a-z]{2}$/.test(args[1] || "") ? 2 : 1);
const loadedLater = fs.existsSync(path.join(ui, "shot")) ? fs.readdirSync(path.join(ui, "shot")).filter((f) => f.endsWith(".js")).map((f) => `shot/${f}`) : [];
const scripts = (only.length ? only : [...fs.readdirSync(ui).filter((f) => f.endsWith(".js") && !["mock.js", "i18n.js", "editmodel.js"].includes(f)), ...loadedLater]).map((f) => path.join(ui, f));

const dict = {};
const dups = [];
const langDir = path.join(ui, "lang");
for (const f of fs.existsSync(langDir) ? fs.readdirSync(langDir).filter((n) => n.startsWith(code + "-") && n.endsWith(".js")) : []) {
  const ctx = { glintAddLanguage: (code, name, d) => { for (const [k, v] of Object.entries(d)) { if (k in dict && dict[k] !== v) dups.push(`${k}  =>  "${dict[k]}"  vs  "${v}" (${f})`); dict[k] = v; } } };
  vm.runInNewContext(fs.readFileSync(path.join(langDir, f), "utf8"), ctx, { filename: f });
}

const used = new Map();
const dynamic = [];
const shadow = [];
for (const file of scripts) {
  const src = fs.readFileSync(file, "utf8");
  const name = path.basename(file);
  const lineOf = (i) => src.slice(0, i).split("\n").length;
  const re = /(?<![\w$.])t\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`((?:[^`\\$]|\\.)*)`)\s*[,)]/g;
  let m;
  while ((m = re.exec(src))) {
    const raw = m[1] ?? m[2] ?? m[3];
    let text;
    try { text = JSON.parse('"' + raw.replace(/\\'/g, "'").replace(/(?<!\\)"/g, '\\"') + '"'); } catch { text = raw; }
    if (!used.has(text)) used.set(text, `${name}:${lineOf(m.index)}`);
  }
  const reAny = /(?<![\w$.])t\(\s*([^"'`\s)])/g;
  while ((m = reAny.exec(src))) dynamic.push(`${name}:${lineOf(m.index)}  t(${src.slice(m.index + 2, m.index + 42).split("\n")[0]}`);
  const reShadow = /\b(?:const|let|var)\s+t\b|\(\s*t\s*[,)=]|,\s*t\s*[,)=]|\bt\s*=>|\bfunction\s+\w*\s*\([^)]*\bt\b[^)]*\)/g;
  while ((m = reShadow.exec(src))) shadow.push(`${name}:${lineOf(m.index)}  ${src.slice(m.index, m.index + 50).split("\n")[0]}`);
}

const holders = (s) => (s.match(/\{\w+\}/g) || []).sort().join(",");
const out = { MISSING: [], EMPTY: [], PLACEHOLDER: [], SAME: [], UNUSED: [], DYNAMIC: dynamic, SHADOW: shadow, CONFLICT: dups };
const missing = [];
for (const [text, where] of used) {
  if (!(text in dict)) { missing.push(text); out.MISSING.push(`${where}  ${JSON.stringify(text)}`); }
  else if (!dict[text]) out.EMPTY.push(JSON.stringify(text));
  else if (holders(text) !== holders(dict[text])) out.PLACEHOLDER.push(`${JSON.stringify(text)}  =>  ${JSON.stringify(dict[text])}`);
  else if (dict[text] === text && /[a-z]{3,} [a-z]{3,}/i.test(text)) out.SAME.push(JSON.stringify(text));
}
if (!only.length) for (const k of Object.keys(dict)) if (!used.has(k)) out.UNUSED.push(JSON.stringify(k));
if (strict) {
  const known = new Set(fs.readFileSync(path.join(__dirname, "i18n-known-missing.txt"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)));
  const without = out.MISSING.filter((_, i) => !known.has(missing[i]));
  let failed = 0;
  const check = (name, list) => { console.log(`${list.length ? "FAIL" : "PASS"} ${code}: ${name}`); for (const l of list) console.log("     " + l); if (list.length) failed++; };
  check(`${used.size} texts of the app are translated (${missing.length - without.length} known not to be)`, without);
  check("no translation is empty", out.EMPTY);
  check("the {placeholders} are the same as in English", out.PLACEHOLDER);
  check("no sentence is left in English", out.SAME);
  check("no text has two different translations", dups);
  const done = [...known].filter((k) => !missing.includes(k));
  if (done.length) console.log(`These no longer need their line in tools/i18n-known-missing.txt:\n     ${done.map((d) => JSON.stringify(d)).join("\n     ")}`);
  console.log(failed ? `${failed} FAILED` : "all passed");
  process.exit(failed ? 1 : 0);
}
console.log(`texts in code: ${used.size}   ${code} entries: ${Object.keys(dict).length}`);
for (const [kind, list] of Object.entries(out)) {
  console.log(`\n${kind}: ${list.length}`);
  for (const l of list.slice(0, 400)) console.log("  " + l);
}
