//   GLINT_PUBLISH_KEY=<the share server's PUBLISH_TOKEN> node tools/plugin-publish.js party
//   (PowerShell:  $env:GLINT_PUBLISH_KEY = "<key>"; node tools/plugin-publish.js party)
// GLINT_UPLOAD_KEY (the upload key) still works for a server without PUBLISH_TOKEN.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const id = process.argv[2] || "";
const key = process.env.GLINT_PUBLISH_KEY || process.env.GLINT_UPLOAD_KEY || "";
const server = (process.env.GLINT_SHARE_URL || "https://clips.glintclip.com").replace(/\/+$/, "");
const root = path.join(__dirname, "..", "plugins");

(async () => {
  const listing = JSON.parse(fs.readFileSync(path.join(root, "index.json"), "utf8")).plugins.find((p) => p.id === id);
  if (!listing || !listing.locked) throw new Error(`"${id}" is not a locked plugin in plugins/index.json. Usage: node tools/plugin-publish.js <id>`);
  if (!key) throw new Error("Set GLINT_PUBLISH_KEY to the share server's publish key first (it is not kept in this repository).");
  for (const f of listing.files) {
    const data = fs.readFileSync(path.join(root, "locked", id, f.path));
    if (data.length !== f.size || crypto.createHash("sha256").update(data).digest("hex") !== f.sha256) throw new Error(`${f.path} is not the file plugins/index.json lists: run node tools/plugin-index.js first`);
    const r = await fetch(`${server}/plugin/${id}/${f.path}`, { method: "PUT", headers: { Authorization: `Bearer ${key}` }, body: data });
    if (!r.ok) throw new Error(`${f.path}: the server said ${r.status} ${(await r.text()).slice(0, 200)}${r.status === 401 ? " (with PUBLISH_TOKEN set on the server, use GLINT_PUBLISH_KEY)" : ""}`);
    console.log(`sent ${f.path} (${f.size} bytes)`);
  }
  console.log(`${id} ${listing.version} is published. It installs with its code once this list is on the main branch.`);
})().catch((e) => { console.error(String(e.message || e)); process.exit(1); });
