const fs = require("fs");
const path = require("path");
const vm = require("vm");
const acorn = require("acorn");
const jam = require("./music-jam.js");

const root = path.resolve(process.argv[2] || path.join(__dirname, ".."));
const src = path.join(root, "src-tauri", "src");
const SPEED_UP = 100;

const clip = { id: "c2" };
const ANSWERS = [
  ["get_state"], ["get_status"], ["list_clips"], ["rescan_library"], ["save_settings", { settings: "SETTINGS" }], ["auto_info"], ["recommended_settings"],
  ["clip_now", { seconds: 30 }], ["screenshot_now", {}], ["set_favorite", { ...clip, favorite: true }], ["rename_clip", { ...clip, title: "a/b: new?" }],
  ["rename_plan", { ids: ["c4"], opts: { blocks: [{ kind: "game" }] } }], ["rename_clips", { ids: ["c4"], opts: { blocks: [{ kind: "game" }] } }], ["replace_clips", { id: "c5", ids: ["c6"], adopt: true }],
  ["list_projects"], ["create_project", { name: "x" }], ["join_clips", { ids: ["c2", "c5"] }], ["project_add_clips", { id: "PROJECT", ids: ["c2"] }], ["project_add_blank", { id: "PROJECT", secs: 2 }], ["export_clip", { ...clip, opts: {} }],
  ["editor_audio_tracks", clip], ["editor_waveforms", clip], ["editor_audio_info", { path: "C:\\Music\\a.mp3" }], ["editor_media_info", { path: "C:\\a.png" }], ["editor_thumbs", { ...clip, count: 2 }],
  ["system_fonts", {}], ["export_encoders"], ["audio_devices"], ["audio_levels"], ["audio_programs"], ["list_sounds"], ["list_games"], ["list_folders"], ["game_menu"], ["game_mark", { action: "pick", exe: "a.exe" }], ["program_icons", { paths: ["C:\\a.exe"] }],
  ["compress_clip", { ...clip, mb: 10 }], ["compress_plan", { ids: ["c2"], paths: [], mb: 10 }], ["gif_export", { ids: ["c2"], opts: {} }], ["upscale_clips", { ids: ["c9"], opts: { height: 2160 } }], ["list_jobs"],
  ["import_sources"], ["import_scan", { path: "C:\\x" }], ["import_files", { paths: ["C:\\x.mp4"], copy: false }], ["find_duplicates"],
  ["update_state"], ["update_check"], ["bug_report_info"], ["feedback_info"], ["install_dep", { id: "blur" }], ["cfa_status"], ["quit_ends"], ["polls_list", {}],
  ["share_links"], ["share_clip", clip], ["delete_clips", { ids: ["c10"] }], ["startup_state"], ["launch_id"], ["toggle_recording"],
];
const LINUX = "only in the Linux version; the editor goes on without it when it is refused";
const EXCEPTIONS = {
  "plugin:drag|start_drag": "a Tauri plugin's command, not one of app.rs",
  nv_available: LINUX, nv_open: LINUX, nv_close: LINUX, nv_rect: LINUX, nv_sync: LINUX, nv_sound: LINUX, window_ok: LINUX,
};

let failed = 0;
const check = (name, problems) => {
  console.log(`${problems.length ? "FAIL" : "PASS"} ${name}`);
  for (const p of [...new Set(problems)]) console.log(`     ${p}`);
  if (problems.length) failed++;
};
const unread = new Set();
const excepted = (key) => key in EXCEPTIONS && (seen.add(key), true), seen = new Set();

const rust = Object.fromEntries(fs.readdirSync(src).filter((f) => f.endsWith(".rs") && !/_linux\.rs$|^pulse\.rs$/.test(f)).map((f) => [f.slice(0, -3), fs.readFileSync(path.join(src, f), "utf8").replaceAll("\r", "")]));
for (const f of fs.existsSync(path.join(src, "stage")) ? fs.readdirSync(path.join(src, "stage"), { recursive: true }).filter((f) => f.endsWith(".rs")) : []) rust[`stage/${f.slice(0, -3)}`] = fs.readFileSync(path.join(src, "stage", f), "utf8").replaceAll("\r", "");
const appRs = rust.app, from = appRs.indexOf("generate_handler![") + "generate_handler![".length;
const handlers = new Set(appRs.slice(from, appRs.indexOf("])", from)).replace(/\/\/[^\n]*/g, "").replace(/#\[cfg\(not\(windows\)\)\]\s*[\w:]+,/g, "").replace(/#\[[^\]]*\]/g, "").split(",").map((x) => x.trim().split("::").pop()).filter(Boolean));
function splitOutsideBrackets(s, by = ",") {
  const out = [""];
  let depth = 0;
  for (const c of s) {
    if ("<([{".includes(c)) depth++; else if (">)]}".includes(c)) depth--;
    if (c === by && depth === 0) out.push(""); else out[out.length - 1] += c;
  }
  return out.map((x) => x.trim()).filter(Boolean);
}
const camel = (s) => s.replace(/_+(\w)/g, (_, c) => c.toUpperCase());
const NATIVE = /^(?:[\w:]*::)?(?:State|AppHandle|WebviewWindow|Window|Webview|Request)\b|^St\b/;
const commands = {}, structs = {};
for (const [file, text] of Object.entries(rust)) {
  for (const m of text.matchAll(/#\[tauri::command[^\]]*\]\s*(?:#\[[^\]]*\]\s*)*(?:pub(?:\([a-z]+\))? )?(?:async )?fn (\w+)(?:<[^>]*>)?\s*\(([\s\S]*?)\)\s*(?:->\s*([^{]*?))?\s*\{/g)) {
    commands[m[1]] ||= { file, params: splitOutsideBrackets(m[2]).map((p) => p.match(/^_?(\w+):\s*([\s\S]+)$/)).filter((p) => p && !NATIVE.test(p[2])).map((p) => ({ name: camel(p[1]), type: p[2], optional: /^Option</.test(p[2]) })), answer: (m[3] || "()").replace(/\s+/g, " ").trim() };
  }
  for (const m of text.matchAll(/((?:^[ \t]*#\[[^\n]*\]\n)*)^[ \t]*(?:pub(?:\([a-z]+\))? )?struct (\w+)(?:<[^>]*>)? \{\n([\s\S]*?)\n[ \t]*\}/gm)) {
    const fields = [];
    let attr = "";
    for (const line of m[3].split("\n").map((l) => l.trim())) {
      if (line.startsWith("#[")) { attr += line; continue; }
      const f = line.match(/^(?:pub(?:\([a-z]+\))? )?(\w+): (.*?),?(?:\s*\/\/.*)?$/);
      if (!f) continue;
      if (!/serde\([^)]*\bskip\b(?!_)|skip_serializing\b(?!_)/.test(attr)) fields.push({ name: attr.match(/rename = "(\w+)"/)?.[1] || (/rename_all = "camelCase"/.test(m[1]) ? camel(f[1]) : f[1]), type: f[2], optional: /skip_serializing_if/.test(attr), flat: /serde\([^)]*flatten/.test(attr) });
      attr = "";
    }
    ((structs[file] ||= {})[m[2]] = fields);
  }
}
function structOf(type, file) {
  const parts = type.replace(/^crate::/, "").split("::"), name = parts.pop(), mod = parts.pop();
  if (mod && structs[mod]?.[name]) return { file: mod, name, fields: structs[mod][name] };
  if (!mod && structs[file]?.[name]) return { file, name, fields: structs[file][name] };
  const use = !mod && rust[file] && [...rust[file].matchAll(/^use crate::([\s\S]*?);/gm)].map((u) => u[1]).find((u) => new RegExp(`\\b${name}\\b`).test(u))?.match(/^\w+/)[0];
  if (use && structs[use]?.[name]) return { file: use, name, fields: structs[use][name] };
  if (mod && rust[mod] === undefined) throw new Error(`${type}: there is no ${mod}.rs in ${src}`);
  const all = Object.keys(structs).filter((f) => structs[f][name]);
  return all.length === 1 ? { file: all[0], name, fields: structs[all[0]][name] } : null;
}
function compare(value, type, file, where, out) {
  type = type.trim().replace(/^&'?\w*\s*/, "");
  const [, outer, inner] = type.match(/^([\w:]+)<([\s\S]*)>$/) || [, type, ""];
  const kind = outer.split("::").pop(), is = value === null ? "null" : Array.isArray(value) ? "a list" : typeof value;
  const want = (ok, text) => { if (!ok) out.push(`${where}: the mock gives ${is === "number" ? value : is}, Rust gives ${text}`); return ok; };
  if (kind === "Result") return compare(value, splitOutsideBrackets(inner)[0], file, where, out);
  if (["Option", "Box", "Arc"].includes(kind)) return void (value !== null && compare(value, inner, file, where, out));
  if (["Vec", "VecDeque", "HashSet", "BTreeSet"].includes(kind) || /^\[/.test(type)) return void (want(Array.isArray(value), "a list") && inner && value.forEach((v) => compare(v, inner, file, where + "[]", out)));
  if (["BTreeMap", "HashMap"].includes(kind)) return void (want(is === "object", "a map") && Object.values(value).forEach((v) => compare(v, splitOutsideBrackets(inner)[1], file, where + ".*", out)));
  if (["String", "str", "PathBuf"].includes(kind)) return void want(is === "string", "a text");
  if (kind === "bool") return void want(is === "boolean", "true or false");
  if (/^f(32|64)$/.test(kind)) return void want(is === "number", "a number");
  if (/^[ui](8|16|32|64|size)$/.test(kind)) return void want(Number.isInteger(value), "a whole number");
  if (type === "()") return void want(value === null, "nothing");
  if (/^\(/.test(type) || kind === "Value" || kind === "Map" || kind === "Response") return;
  const st = structOf(type, file);
  if (!st) { unread.add(type); return; }
  if (!want(is === "object", `a ${kind}`)) return;
  const flat = st.fields.filter((f) => f.flat), known = new Set(st.fields.map((f) => f.name));
  for (const f of st.fields) {
    if (f.flat || excepted(`${st.name}.${f.name}`)) continue;
    if (!(f.name in value)) { if (!f.optional) out.push(`${where}.${f.name}: Rust sends it (${st.name} in ${st.file}.rs), the mock does not`); continue; }
    compare(value[f.name], f.type, st.file, `${where}.${f.name}`, out);
  }
  if (!flat.length) for (const k of Object.keys(value)) if (!known.has(k) && !excepted(`${st.name}.${k}`)) out.push(`${where}.${k}: the mock sends it, ${st.name} in ${st.file}.rs has no such field`);
}

const parse = (text) => acorn.parse(text, { ecmaVersion: 2025, sourceType: "script", locations: true, allowReturnOutsideFunction: true });
const walk = (n, see) => {
  if (!n || typeof n !== "object") return;
  if (Array.isArray(n)) { for (const x of n) walk(x, see); return; }
  if (n.type) see(n);
  for (const k in n) if (k !== "loc") walk(n[k], see);
};
const files = [...fs.readdirSync(path.join(root, "ui")).filter((f) => f.endsWith(".js") && f !== "mock.js").map((f) => path.join("ui", f)),
  ...["builtin", "official", "locked"].flatMap((k) => { const d = path.join(root, "plugins", k); return fs.existsSync(d) ? fs.readdirSync(d).map((id) => path.join("plugins", k, id, `${id}.js`)) : []; }).filter((f) => fs.existsSync(path.join(root, f)))];
const literals = (n) => (n?.type === "Literal" && typeof n.value === "string" ? [n.value] : n?.type === "ConditionalExpression" ? [...literals(n.consequent), ...literals(n.alternate)] : []);
const calls = [], indirect = [];
for (const f of files) walk(parse(fs.readFileSync(path.join(root, f), "utf8")), (n) => {
  if (n.type !== "CallExpression") return;
  const callee = n.callee.type === "MemberExpression" ? n.callee.property.name : n.callee.name;
  if (!["invoke", "lwInvoke", "_call"].includes(callee)) return;
  const at = `${f}:${n.loc.start.line}`, names = literals(n.arguments[0]), given = n.arguments[1];
  if (!names.length) indirect.push(at);
  for (const cmd of names) calls.push({ cmd, at, keys: !given ? [] : given.type === "ObjectExpression" && given.properties.every((p) => p.type === "Property" && !p.computed) ? given.properties.map((p) => p.key.name ?? p.key.value) : null, own: callee === "_call" ? ["id"] : [] });
});
const called = new Map(calls.map((c) => [c.cmd, c.at]));

check(`${called.size} commands are called by the pages and plugins, and app.rs has all of them`, [...called].filter(([c]) => !handlers.has(c) && !excepted(c)).map(([c, at]) => `${c}: called in ${at}, not in generate_handler!`));
check("every call gives the arguments the command takes", calls.filter((c) => c.keys && commands[c.cmd]).flatMap((c) => {
  const has = new Set([...c.keys, ...c.own]), takes = commands[c.cmd].params;
  return [...takes.filter((p) => !p.optional && !has.has(p.name)).map((p) => `${c.cmd} in ${c.at}: ${p.name} is missing, the app refuses the call`), ...c.keys.filter((k) => !takes.some((p) => p.name === k)).map((k) => `${c.cmd} in ${c.at}: Rust does not take ${k}`)];
}));

const mockText = fs.readFileSync(path.join(root, "ui", "mock.js"), "utf8");
const cases = new Set();
walk(parse(mockText), (n) => { if (n.type === "SwitchStatement" && n.discriminant.name === "cmd") for (const c of n.cases) if (c.test) cases.add(c.test.value); });
check(`the mock knows all of them`, [...called.keys()].filter((c) => !cases.has(c) && !excepted(c)).map((c) => `${c}: called in ${called.get(c)}, ui/mock.js has no case for it`));
check("the mock has no command that app.rs does not have", [...cases].filter((c) => !handlers.has(c) && !excepted(c)).map((c) => `${c}: only in ui/mock.js`));

(async () => {
  const store = {}, timers = new Set();
  const page = vm.createContext({
    console: { log() {}, warn() {}, error() {} }, localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } },
    document: { createElement: () => ({}) }, location: { reload() {} }, performance, crypto, btoa, TextDecoder, TextEncoder, URL, URLSearchParams, structuredClone, WebSocket: class {},
    XMLHttpRequest: class { open() {} send() { this.status = 404; } }, fetch: async () => ({ ok: false, status: 404 }),
    nmFormat: () => "New name", nmNumber: String,
    setTimeout: (f, ms = 0, ...a) => { const t = setTimeout(f, ms / SPEED_UP, ...a); timers.add(t); return t; }, setInterval: (f, ms = 0, ...a) => { const t = setInterval(f, ms / SPEED_UP, ...a); timers.add(t); return t; }, clearTimeout, clearInterval,
  });
  page.window = page;
  vm.runInContext(mockText, page, { filename: "ui/mock.js" });
  const invoke = page.__TAURI__.core.invoke;
  const problems = [], unlike = [];
  let compared = 0;
  const outside = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  for (const [cmd, args] of ANSWERS) {
    if (!handlers.has(cmd)) { problems.push(`${cmd}: in ANSWERS of tools/mock-check.js, not in app.rs`); continue; }
    const a = outside(args || {});
    if (a.settings === "SETTINGS") a.settings = outside(await invoke("get_state", {})).settings;
    if (a.id === "PROJECT") a.id = outside(await invoke("create_project", { name: "for a test" })).id;
    try {
      const got = outside(await invoke(cmd, a));
      if (got === undefined) problems.push(`${cmd}: the mock gives undefined, Tauri can only give null`);
      else compare(got, commands[cmd].answer, commands[cmd].file, cmd, unlike);
      compared++;
    } catch (e) { problems.push(`${cmd}: the mock refuses ${JSON.stringify(a).slice(0, 120)}: ${e?.stack || e}`); }
  }
  check(`${compared} answers of the mock can be compared`, problems);
  check("the mock's answers have the fields and kinds of value the Rust structs have", unlike);
  const refused = await invoke("no_such_command", {}).then(() => "", (e) => String(e));
  check("the mock refuses an unknown command, like the app", /no_such_command/.test(refused) ? [] : ["it answered instead"]);
  const one = await invoke("list_clips", {}), two = await invoke("list_clips", {});
  check("the mock hands out copies", one !== two && one[0] !== two[0] ? [] : ["two answers of list_clips share their clips"]);
  const unused = Object.keys(EXCEPTIONS).filter((k) => !seen.has(k));
  check("every exception listed here is still needed", unused);
  if (!jam.isIn(root)) console.log(jam.SKIPPED);
  if (unread.size) console.log(`Not compared, because it is no struct of ours: ${[...unread].join(", ")}`);
  if (indirect.length) console.log(`Not looked at, because the command is not written out: ${indirect.join(", ")}`);
  for (const t of timers) clearInterval(t);
  console.log(failed ? `${failed} FAILED` : "all passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log(`FAIL the check ran to its end: ${e.stack}`); process.exit(1); });
