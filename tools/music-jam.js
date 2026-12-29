const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const FOLDER = path.join("plugins", "locked", "party");
const SKIPPED = "skipped: Music Jam is not part of the public source";
const isIn = (root) => fs.existsSync(path.join(root, FOLDER, "plugin.json"));

/** A plugin with an empty page under Music Jam's id, for tests that only need another plugin or one with a code. */
const STAND_IN = {
  "plugin.json": JSON.stringify({ id: "party", name: "Music Jam", version: "0.1.4", description: "A stand-in for tests", author: "Glint developers", min_glint: "0.1.61", ui: "party.js", css: "party.css" }),
  "party.js": 'Glint.register({ pages: [{ id: "party", title: "Music Jam", icon: "", render: () => "" }] });\n',
  "party.css": "",
};
/** The page's server offers the stand-in where the marketplace has Music Jam. */
async function serveStandIn(page, root) {
  const index = JSON.parse(fs.readFileSync(path.join(root, "plugins", "index.json"), "utf8"));
  const listing = index.plugins.find((p) => p.id === "party");
  listing.version = JSON.parse(STAND_IN["plugin.json"]).version;
  listing.files = Object.entries(STAND_IN).map(([name, text]) => ({ path: name, sha256: crypto.createHash("sha256").update(text).digest("hex"), size: Buffer.byteLength(text) }));
  await page.route("**/plugins/index.json", (route) => route.fulfill({ json: index }));
  await page.route("**/plugins/locked/party/*", (route) => route.fulfill({ body: STAND_IN[path.posix.basename(new URL(route.request().url()).pathname)] }));
}

module.exports = { FOLDER, SKIPPED, isIn, STAND_IN, serveStandIn };
if (require.main === module && !isIn(path.join(__dirname, ".."))) console.log(SKIPPED);
