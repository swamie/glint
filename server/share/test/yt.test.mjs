import worker from "../src/index.js";

const BUCKET = { async get() { return null; }, async put() {}, async list() { return { objects: [], truncated: false }; } };
const asked = [];
let answer = { status: 200, body: { access_token: "acc", refresh_token: "ref", expires_in: 3599, scope: "https://www.googleapis.com/auth/youtube", token_type: "Bearer", id_token: "nope" } };
globalThis.fetch = async (url, init) => {
  asked.push({ url, form: Object.fromEntries(init.body) });
  return new Response(JSON.stringify(answer.body), { status: answer.status });
};
const env = { BUCKET, YT_CLIENT_SECRET: "s3cret" };
let failed = 0;
const check = (name, ok) => { console.log(`${ok ? "PASS" : "FAIL"} ${name}`); if (!ok) failed++; };
const req = (body, method = "POST") => new Request("https://clips.example/yt/token", { method, body: method === "POST" ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined });

let r = await worker.fetch(req({ device_code: "AH-1Ng0abcdefghij" }), env);
let d = await r.json();
check("device code: Google's tokens come back", r.status === 200 && d.access_token === "acc" && d.refresh_token === "ref" && d.expires_in === 3599);
check("device code: asked Google's token address with the secret", asked[0].url === "https://oauth2.googleapis.com/token" && asked[0].form.client_secret === "s3cret" && asked[0].form.client_id.endsWith(".apps.googleusercontent.com") && asked[0].form.grant_type === "urn:ietf:params:oauth:grant-type:device_code" && asked[0].form.device_code === "AH-1Ng0abcdefghij");
check("the secret and unknown fields never come back", !JSON.stringify(d).includes("s3cret") && !("id_token" in d));

r = await worker.fetch(req({ refresh_token: "1//0gabcdefghijkl" }), env);
check("refresh: passed on as a refresh", r.status === 200 && asked[1].form.grant_type === "refresh_token" && asked[1].form.refresh_token === "1//0gabcdefghijkl" && !("device_code" in asked[1].form));

answer = { status: 428, body: { error: "authorization_pending", error_description: "Precondition Required" } };
r = await worker.fetch(req({ device_code: "AH-1Ng0abcdefghij" }), env);
d = await r.json();
check("pending: Google's status and error come back", r.status === 428 && d.error === "authorization_pending");

const before = asked.length;
r = await worker.fetch(req({}), env);
check("nothing to exchange refused (400)", r.status === 400 && (await r.json()).error === "invalid_request");
r = await worker.fetch(req({ device_code: "AH-1Ng0abcdefghij", refresh_token: "1//0gabcdefghijkl" }), env);
check("both at once refused (400)", r.status === 400);
r = await worker.fetch(req({ device_code: "a b&client_id=other" }), env);
check("odd characters refused (400)", r.status === 400);
r = await worker.fetch(req({ grant_type: "authorization_code", code: "4/0Aabcdefghijkl" }), env);
check("other grants refused (400)", r.status === 400);
r = await worker.fetch(req("not json"), env);
check("bad JSON refused (400)", r.status === 400);
r = await worker.fetch(req(null, "GET"), env);
check("GET refused (405)", r.status === 405);
r = await worker.fetch(req({ device_code: "AH-1Ng0abcdefghij" }), { BUCKET });
check("no secret set: 503 not_set_up", r.status === 503 && (await r.json()).error === "not_set_up");
check("Google was not asked for any refused request", asked.length === before);

r = await worker.fetch(req({ refresh_token: "1//0gabcdefghijkl" }), { ...env, YT_CLIENT_ID: "mine.apps.googleusercontent.com" });
check("YT_CLIENT_ID replaces the built-in client", asked.at(-1).form.client_id === "mine.apps.googleusercontent.com");

{
  const kept = new Map();
  const B = { async get(k) { return kept.has(k) ? { json: async () => JSON.parse(kept.get(k)) } : null; }, async put(k, v) { kept.set(k, v); }, async list() { return { objects: [], truncated: false }; } };
  const hdr = { "CF-Connecting-IP": "203.0.113.9" };
  const ask = () => worker.fetch(new Request("https://clips.example/yt/token", { method: "POST", headers: hdr, body: JSON.stringify({ refresh_token: "1//0gabcdefghijkl" }) }), { ...env, BUCKET: B });
  answer = { status: 200, body: { access_token: "acc" } };
  let last;
  for (let i = 0; i < 1500; i++) last = await ask();
  check("1500 requests in an hour from one connection pass", last.status === 200);
  const n = asked.length;
  last = await ask();
  check("the next one is refused (429) and Google is not asked", last.status === 429 && (await last.json()).error === "rate_limited" && asked.length === n);
}

console.log(failed ? `${failed} FAILED` : "all passed");
process.exit(failed ? 1 : 0);
