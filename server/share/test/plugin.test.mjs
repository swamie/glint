import worker from "../src/index.js";
import { fakeBucket } from "./fake-bucket.mjs";

// Workers have this; Node does not.
if (!crypto.subtle.timingSafeEqual) crypto.subtle.timingSafeEqual = (a, b) => Buffer.from(a).equals(Buffer.from(b));
const BUCKET = fakeBucket();
const env = { BUCKET, UPLOAD_TOKEN: "upload-key", PLUGIN_CODES: "party = Moon Light 42\nother=short" };
let failed = 0;
const check = (name, ok, note = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${name}${note ? `  (${note})` : ""}`); if (!ok) failed++; };
const call = async (method, path, { body, code, key, ip = "1.1.1.1", e = env } = {}) => {
  const headers = { "CF-Connecting-IP": ip };
  if (code !== undefined) headers["X-Plugin-Code"] = code;
  if (key) headers.Authorization = `Bearer ${key}`;
  const r = await worker.fetch(new Request(`https://clips.example${path}`, { method, body, headers }), e);
  const text = await r.text();
  let j = null;
  try { j = JSON.parse(text); } catch {}
  return { status: r.status, text, j };
};

let r = await call("PUT", "/plugin/party/party.js", { body: "console.log(1)\n" });
check("publishing without the upload key is refused (401)", r.status === 401);
r = await call("PUT", "/plugin/party/party.js", { body: "console.log(1)\n", key: "wrong" });
check("and with a wrong one", r.status === 401);
r = await call("PUT", "/plugin/party/party.js", { body: "console.log(1)\n", key: "upload-key" });
check("the upload key publishes a file", r.status === 200 && r.j.size === 15 && BUCKET.store.has("plugins/party/party.js"));
r = await call("PUT", "/plugin/party/..%2Fx.js", { body: "x", key: "upload-key" });
check("a file name that climbs out is refused", r.status === 404);
r = await call("PUT", "/plugin/party/run.exe", { body: "x", key: "upload-key" });
check("a kind of file Glint does not install is refused", r.status === 404);

r = await call("GET", "/plugin/party/party.js");
check("no code: refused (403)", r.status === 403 && !/console/.test(r.text));
r = await call("GET", "/plugin/party/party.js", { code: "moonlight43" });
check("a wrong code: refused (403)", r.status === 403 && !/console/.test(r.text));
r = await call("GET", "/plugin/party/party.js", { code: "moon light 42" });
check("the code, in any case and spacing, gets the file", r.status === 200 && r.text === "console.log(1)\n");
r = await call("GET", "/plugin/party/party.css", { code: "MOONLIGHT42" });
check("a file that was not published says so (404)", r.status === 404);
r = await call("DELETE", "/plugin/party/party.js", { code: "MOONLIGHT42" });
check("a method other than GET or PUT is refused (405)", r.status === 405 && r.j?.error === "Method not allowed" && BUCKET.store.has("plugins/party/party.js"));
r = await call("GET", "/plugin/stream/party.js", { code: "MOONLIGHT42" });
check("a plugin with no code of its own opens for nobody (503)", r.status === 503);
r = await call("GET", "/plugin/other/x.js", { code: "short" });
check("a code under 6 characters is never accepted", r.status === 503);
r = await call("GET", "/plugin/party/party.js", { code: "", e: { BUCKET, UPLOAD_TOKEN: "upload-key" } });
check("with no codes set nothing opens, not even with an empty code (503, said apart from a wrong code)", r.status === 503 && /PLUGIN_CODES/.test(r.j.error));
r = await call("GET", "/plugin/party/party.js", { code: "party=Moon Light 42" });
check("typing the whole id=code line works", r.status === 200);
r = await call("GET", "/plugin/party/party.js", { code: '"moonlight42"' });
check("quotes around the code are ignored", r.status === 200);
const two = { BUCKET, UPLOAD_TOKEN: "upload-key", PLUGIN_CODES: "party=MOONLIGHT42\r\nstream=SUNLIGHT77" };
r = await call("GET", "/plugin/stream/party.js", { code: "MOONLIGHT42", e: two });
check("one plugin's code does not open another", r.status === 403);
r = await call("GET", "/plugin/party/party.js", { code: "moonlight42", e: two });
check("Windows line ends in the secret are fine", r.status === 200);
for (const [what, secret] of [["only the code, no id=", " Moon Light 42 \n"], ["id: code", "party: moonlight42"], ["quoted", '"party=moonlight42"'], ["upper case id", "PARTY=moonlight42"]]) {
  r = await call("GET", "/plugin/party/party.js", { code: "moonlight42", e: { BUCKET, UPLOAD_TOKEN: "upload-key", PLUGIN_CODES: secret } });
  check(`a secret written as ${what} works`, r.status === 200);
  r = await call("GET", "/plugin/party/party.js", { code: "moonlight43", e: { BUCKET, UPLOAD_TOKEN: "upload-key", PLUGIN_CODES: secret }, ip: "5.5.5.5" });
  check("  and a wrong code is still refused", r.status === 403);
}
r = await call("GET", "/c/plugins/party/party.js");
check("the files are not reachable any other way", r.status === 404);

for (let i = 0; i < 12; i++) r = await call("GET", "/plugin/party/party.js", { code: `guess${i}xx`, ip: "9.9.9.9" });
check("after ten wrong codes a connection has to wait (429)", r.status === 429);
r = await call("GET", "/plugin/party/party.js", { code: "MOONLIGHT42", ip: "9.9.9.9" });
check("even with the right code", r.status === 429);
r = await call("GET", "/plugin/party/party.js", { code: "MOONLIGHT42", ip: "8.8.8.8" });
check("someone else is not held up", r.status === 200);
const before = [...BUCKET.store.keys()].filter((k) => k.startsWith("pl/")).length;
for (let i = 0; i < 5; i++) await call("GET", "/plugin/party/party.js", { code: "MOONLIGHT42", ip: "7.7.7.7" });
check("right codes are not counted", [...BUCKET.store.keys()].filter((k) => k.startsWith("pl/")).length === before);

const pub = { ...env, PUBLISH_TOKEN: "publish-key" };
r = await call("PUT", "/plugin/party/party.js", { body: "console.log(2)\n", key: "upload-key", e: pub });
check("with PUBLISH_TOKEN set, the upload key cannot publish (401)", r.status === 401 && BUCKET.store.get("plugins/party/party.js").body === "console.log(1)\n");
r = await call("PUT", "/plugin/party/party.js", { body: "console.log(2)\n", key: "publish-key", e: pub });
check("and the publish key can", r.status === 200 && BUCKET.store.get("plugins/party/party.js").body === "console.log(2)\n");
r = await call("PUT", "/plugin/party/party.js", { body: "x", key: "publish-key" });
check("without PUBLISH_TOKEN the publish key means nothing", r.status === 401);
r = await call("GET", "/api/usage", { key: "publish-key", e: pub });
check("the publish key does not open the upload API", r.status === 401);

console.log(failed ? `${failed} FAILED` : "all passed");
process.exit(failed ? 1 : 0);
