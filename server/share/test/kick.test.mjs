import worker from "../src/index.js";

const store = new Map();
const BUCKET = {
  async get(k) { return store.has(k) ? { text: async () => store.get(k), json: async () => JSON.parse(store.get(k)), etag: "e", httpEtag: '"e"' } : null; },
  async put(k, v) { store.set(k, String(v)); return { etag: "e" }; },
  async delete(k) { store.delete(k); },
  async list() { return { objects: [], truncated: false }; },
};
const asked = [];
let answer = null;
globalThis.fetch = async (url, init) => {
  if (answer) return new Response(JSON.stringify(answer.body), { status: answer.status });
  asked.push({ url, form: Object.fromEntries(new URLSearchParams(String(init.body))) });
  return new Response(JSON.stringify({ access_token: "acc", refresh_token: "ref", expires_in: 7200, scope: "user:read chat:write", token_type: "Bearer", id_token: "nope" }), { status: 200 });
};
const env = { BUCKET, KICK_CLIENT_ID: "01ABCDEF", KICK_CLIENT_SECRET: "s3cret" };
let failed = 0;
const check = (name, ok) => { console.log(`${ok ? "PASS" : "FAIL"} ${name}`); if (!ok) failed++; };
const go = (path, init, e = env) => worker.fetch(new Request("https://clips.example" + path, init), e);
const token = (body) => go("/kick/token", { method: "POST", body: JSON.stringify(body) });
const state = "Q2xhdWRlU3RhdGVfMTIzNDU2Nzg5MA", verifier = "dmVyaWZpZXJfdmVyaWZpZXJfdmVyaWZpZXJfdmVyaWZpZXJfMTIzNDU2Nzg5MA";

let r = await token({ state, code_verifier: verifier });
check("before Kick sends the browser back: wait (202)", r.status === 202 && (await r.json()).pending === true && !asked.length);
r = await go(`/kick/back?code=CODE123&state=${state}`);
check("the return page says it worked", r.status === 200 && (await r.text()).includes("Signed in"));
r = await token({ state, code_verifier: verifier });
let d = await r.json();
check("the code becomes Kick's tokens", r.status === 200 && d.access_token === "acc" && d.refresh_token === "ref" && !("id_token" in d));
check("asked Kick with the secret, the verifier and the return address", asked[0].url === "https://id.kick.com/oauth/token" && asked[0].form.client_secret === "s3cret" && asked[0].form.client_id === "01ABCDEF" && asked[0].form.grant_type === "authorization_code" && asked[0].form.code === "CODE123" && asked[0].form.code_verifier === verifier && asked[0].form.redirect_uri === "https://clips.example/kick/back");
check("the code is used once", (await token({ state, code_verifier: verifier })).status === 202);
r = await token({ refresh_token: "refresh-token-123" });
check("a renewal is passed on as a refresh", r.status === 200 && asked[1].form.grant_type === "refresh_token" && asked[1].form.refresh_token === "refresh-token-123");
await go(`/kick/back?error=access_denied&state=${"d".repeat(24)}`);
r = await token({ state: "d".repeat(24), code_verifier: verifier });
check("a sign-in refused on Kick says so", r.status === 400 && (await r.json()).error === "access_denied");
check("a bad request is refused", (await token({ state: "short", code_verifier: "x" })).status === 400);
check("without the secret: not set up", (await go("/kick/token", { method: "POST", body: "{}" }, { BUCKET })).status === 503);
answer = { status: 401, body: { error: "invalid_client" } };
r = await token({ refresh_token: "refresh-token-123" });
check("a wrong secret here is no end of the player's sign-in (503)", r.status === 503 && (await r.json()).error === "invalid_client");
answer = { status: 401, body: { error: "invalid_grant" } };
check("a sign-in that is over still says so", (await token({ refresh_token: "refresh-token-123" })).status === 401);
console.log(failed ? `${failed} FAILED` : "all passed");
process.exit(failed ? 1 : 0);
