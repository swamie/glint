"use strict";
const { spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` (${extra})` : ""}`); };
const index = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "plugins", "index.json"), "utf8"));
const here = (id) => index.plugins.find((p) => p.id === id).version;
const run = (id, change = {}, raw) => {
  const list = { ...index, plugins: index.plugins.map((p) => (change[p.id] ? { ...p, version: change[p.id] } : p)) };
  const r = spawnSync(process.execPath, [path.join(__dirname, "plugin-versions.js"), id], { input: raw ?? JSON.stringify(list), encoding: "utf8" });
  return { ok: r.status === 0, said: r.stderr.trim() };
};

check("the released version may be raised or released as it is", run("stream").ok, run("stream").said);
check("a higher version than the released one is fine", run("stream", { stream: "0.9.9" }).ok);
const back = run("stream", { stream: "99.10.9" });
check("a lower version stops the release", !back.ok);
check("the message names both versions, the file and the version to use", [here("stream"), "99.10.9", '"99.10.10"', "plugins/official/stream/plugin.json"].every((x) => back.said.includes(x)), back.said);
check("so does another plugin that goes out with this release", !run("stream", { vertical: "99.0.0" }).ok);
check("a plugin that was never released is fine", run("brand-new").ok);
check("no list from GitHub stops the release", !run("stream", {}, "").ok && !run("stream", {}, "{}").ok);
check("a list with a byte order mark is read", run("stream", {}, `\ufeff${JSON.stringify(index)}\r\n`).ok);

const folder = fs.mkdtempSync(path.join(os.tmpdir(), "glint-index-"));
const at = (...p) => path.join(folder, ...p);
const write = (file, text) => { fs.mkdirSync(path.dirname(at(file)), { recursive: true }); fs.writeFileSync(at(file), text); };
const makeIndex = (...args) => spawnSync(process.execPath, [at("tools", "plugin-index.js"), ...args], { encoding: "utf8" }).status === 0;
const listed = () => JSON.parse(fs.readFileSync(at("plugins", "index.json"), "utf8")).plugins.map((p) => `${p.id} ${p.version}${p.locked ? " locked" : ""}`).join(", ");
const plugin = (kind, id, version) => { write(`plugins/${kind}/${id}/plugin.json`, JSON.stringify({ id, version })); write(`plugins/${kind}/${id}/${id}.js`, "1;\n"); };
try {
  fs.mkdirSync(at("tools"));
  for (const f of ["plugin-index.js", "plugin-versions.js"]) fs.copyFileSync(path.join(__dirname, f), at("tools", f));
  plugin("official", "alpha", "1.0.0");
  plugin("locked", "middle", "1.0.0");
  plugin("official", "zebra", "1.0.0");
  makeIndex();
  const release = (id) => spawnSync(process.execPath, [at("tools", "plugin-versions.js"), id], { input: '{"plugins":[{"id":"middle","version":"99.0.0","locked":true}]}', encoding: "utf8" });
  check("a locked plugin that is not released now keeps its listing", release("alpha").status === 0);
  check("and stops its own release", release("middle").stderr.includes('"99.0.1"'));
  fs.rmSync(at("plugins", "locked"), { recursive: true });
  check("a locked plugin whose folder is not there keeps its listing", makeIndex("--check"));
  plugin("official", "zebra", "1.0.1");
  check("a changed official plugin is still noticed", !makeIndex("--check"));
  check("and a new list keeps the locked one in its place", makeIndex() && listed() === "alpha 1.0.0, middle 1.0.0 locked, zebra 1.0.1", listed());
  fs.rmSync(at("plugins", "official", "alpha"), { recursive: true });
  check("an official plugin whose folder is gone leaves the list", makeIndex() && !listed().includes("alpha"), listed());
} finally { fs.rmSync(folder, { recursive: true, force: true }); }
console.log(failed ? `${failed} failed` : "ALL PASS");
process.exit(failed ? 1 : 0);
