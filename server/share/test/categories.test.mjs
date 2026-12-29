import worker, { refreshCats } from "../src/index.js";

const store = new Map();
const BUCKET = {
  async get(k) { return store.has(k) ? { text: async () => store.get(k), json: async () => JSON.parse(store.get(k)) } : null; },
  async put(k, v) { store.set(k, String(v)); },
  async delete(k) { store.delete(k); },
  async list() { return { objects: [], truncated: false }; },
};
let twitchUp = true;
const asked = [], sent = [];
globalThis.fetch = async (url, init = {}) => {
  asked.push(url); sent.push((init.headers || {}).Authorization || "");
  const u = new URL(url), ok = (o) => new Response(JSON.stringify(o));
  if (url.endsWith("/token")) return ok({ access_token: `app-${u.hostname}` });
  if (u.pathname === "/helix/games/top") {
    if (!twitchUp) return new Response("{}", { status: 503 });
    return u.searchParams.get("after") ? ok({ data: [{ id: "2", name: "Two", box_art_url: "b" }, { id: "3", name: "Three", box_art_url: "c" }], pagination: {} }) : ok({ data: [{ id: "1", name: "One", box_art_url: "a" }, { id: "2", name: "Two", box_art_url: "b" }], pagination: { cursor: "p2" } });
  }
  if (u.pathname === "/public/v2/livestreams") return ok({ data: [{ category: { id: 7, name: "Small", thumbnail: "s" }, viewer_count: 5 }, { category: { id: 8, name: "Big", thumbnail: "b" }, viewer_count: 40 }, { category: { id: 7, name: "Small" }, viewer_count: 6 }, { category: null, viewer_count: 9 }], pagination: {} });
  if (u.pathname === "/public/v2/categories") return ok({ data: [{ id: 8, name: "Big" }, { id: 9, name: "Quiet", thumbnail: "q" }], pagination: {} });
  throw new Error(`asked for ${url}`);
};
const env = { BUCKET, KICK_CLIENT_SECRET: "k", TWITCH_CLIENT_ID: "t", TWITCH_CLIENT_SECRET: "s" };
let failed = 0;
const check = (name, ok, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`); if (!ok) failed++; };
const get = async (e = env) => { const r = await worker.fetch(new Request("https://clips.example/stream/categories"), e); return { status: r.status, cache: r.headers.get("Cache-Control"), body: await r.json() }; };

check("before the first day: 503", (await get()).status === 503);
await refreshCats(env);
let r = await get();
check("Twitch's most watched come in order, each once, over all pages", r.status === 200 && r.body.twitch.map((x) => x[0]).join() === "1,2,3" && r.body.twitch[0].join() === "1,One,a", JSON.stringify(r.body.twitch));
check("Kick's are put in order by their viewers, then the rest", r.body.kick.map((x) => x[1]).join() === "Big,Small,Quiet", JSON.stringify(r.body.kick));
check("a cover is kept when a later stream comes without one", r.body.kick[1].join() === "7,Small,s", JSON.stringify(r.body.kick));
check("nothing secret is in the answer, and it may be kept for an hour", !/app-|"k"/.test(JSON.stringify(r.body)) && r.cache === "public, max-age=3600");
twitchUp = false;
await refreshCats(env);
check("a site that does not answer keeps its list", (await get()).body.twitch.length === 3);
store.clear(); asked.length = 0;
await refreshCats({ BUCKET, KICK_CLIENT_SECRET: "k" });
r = await get();
check("without a Twitch app only Kick is read", r.body.twitch.length === 0 && r.body.kick.length === 3 && !asked.some((u) => u.includes("twitch")));
let waits = [];
await worker.scheduled({}, env, { waitUntil: (p) => waits.push(p) });
await Promise.all(waits);
check("the daily run reads them", (await get()).body.kick.length === 3 && waits.length === 2);
console.log(failed ? `${failed} FAILED` : "all passed");
process.exit(failed ? 1 : 0);
