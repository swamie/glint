import worker, { sweepOld } from "../src/index.js";

const NOW = Date.parse("2026-12-15T03:17:00Z");
const H = 3600e3, D = 24 * H;
function bucket(objects) {
  const store = new Map(objects.map(([key, age]) => [key, new Date(NOW - age)]));
  return {
    store,
    async list({ prefix = "", cursor, limit = 1000 }) {
      const keys = [...store.keys()].filter((k) => k.startsWith(prefix)).sort();
      // Like R2's, the cursor is a place in the key order, so deleting what was listed does not skip anything.
      const rest = cursor ? keys.filter((k) => k > cursor) : keys, page = rest.slice(0, Math.min(limit, 2));
      return { objects: page.map((key) => ({ key, uploaded: store.get(key) })), truncated: rest.length > page.length, cursor: page[page.length - 1] };
    },
    async delete(k) { for (const x of [].concat(k)) store.delete(x); },
  };
}
let failed = 0;
const check = (name, ok, note = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${name}${note ? `  (${note})` : ""}`); if (!ok) failed++; };

const B = bucket([
  ["r/2026-12-10/abc.json", 5 * D], ["r/2026-12-10/_all.json", 5 * D], ["r/2026-12-15/abc.json", H],
  ["pl/2026-12-11/yt-x.json", 4 * D], ["pl/2026-12-15T02/kick-y.json", H], ["pl/2961234/plugin-z.json", 3 * D],
  ["kick/oldstate1234567890.json", 2 * H], ["kick/newstate1234567890.json", 5 * 60e3],
  ["c/AAAAAAAAAAAA/video.mp4", 400 * D], ["c/AAAAAAAAAAAA/meta.json", 400 * D], ["n/void.json", 300 * D],
  ["plugins/demo/demo.js", 90 * D], ["u/usage.json", 9 * D],
]);
const n = await sweepOld({ BUCKET: B }, NOW);
const has = (k) => B.store.has(k);
check("old report counters are deleted", !has("r/2026-12-10/abc.json") && !has("r/2026-12-10/_all.json"));
check("today's report counter stays", has("r/2026-12-15/abc.json"));
check("old sign-in and plugin counters are deleted", !has("pl/2026-12-11/yt-x.json") && !has("pl/2961234/plugin-z.json"));
check("a counter from this hour stays", has("pl/2026-12-15T02/kick-y.json"));
check("a Kick sign-in nobody came back for is deleted", !has("kick/oldstate1234567890.json"));
check("one still in its 10 minutes stays", has("kick/newstate1234567890.json"));
check("clips, names, plugin files and the tally are never touched", ["c/AAAAAAAAAAAA/video.mp4", "c/AAAAAAAAAAAA/meta.json", "n/void.json", "plugins/demo/demo.js", "u/usage.json"].every(has));
check("it says how many it deleted", n === 5, String(n));

const B2 = bucket([["r/2026-12-01/q.json", 14 * D]]);
const waits = [];
await worker.scheduled({ cron: "17 3 * * *" }, { CLIPS: B2 }, { waitUntil: (p) => waits.push(p) });
await Promise.all(waits);
const jobs = waits.length;
check("the cron runs the sweep (CLIPS binding)", jobs > 0 && !B2.store.has("r/2026-12-01/q.json"));
await worker.scheduled({}, {}, { waitUntil: (p) => waits.push(p) });
check("no bucket bound: the cron does nothing and does not throw", waits.length === jobs);

const many = bucket(Array.from({ length: 30 }, (_, i) => [`r/2026-12-01/${String(i).padStart(3, "0")}.json`, 14 * D]));
const orig = many.delete;
let removed = 0;
many.delete = async (k) => { removed += [].concat(k).length; return orig(k); };
await sweepOld({ BUCKET: many }, NOW);
check("everything old under the cap is deleted, page by page", removed === 30 && many.store.size === 0);

console.log(failed ? `${failed} FAILED` : "all passed");
process.exit(failed ? 1 : 0);
