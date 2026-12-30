// Public routes
//   GET  /c/<id>        the share page (embed tags for Discord, a player for people)
//   GET  /v/<id>.mp4    the video (Range requests, for Discord's player and browsers)
//   GET  /t/<id>.jpg    the poster picture
// Bug reports and feedback from the app (no key; see "Bug reports" below)
//   POST /report?kind=bug|feedback|suggestion   multipart: payload_json (Discord-style), files[0] (bug: glint-log.txt), files[0..2] (suggestion: JPEG)
//                                    -> 204, or { error } with 400 / 413 / 429 / 502 / 503
// YouTube sign-in for the Stream plugin (no key; see "YouTube sign-in" below)
//   POST /yt/token                   { device_code } or { refresh_token } -> Google's own answer
//   POST /yt/chat                    -> { units }: what this Glint may spend on YouTube chat next, 0 when today's are given out
// Kick sign-in for the Stream plugin (no key; see "Kick sign-in" below)
//   GET  /kick/back?code=&state=     where Kick's page sends the browser back: keeps the code for a few minutes
//   POST /kick/token                 { state, code_verifier } or { refresh_token } -> Kick's own answer, 202 while waiting
// Stream categories for the Stream plugin (no key; see "Stream categories" below)
//   GET  /stream/categories          { at, twitch: [[id, name, picture]], kick: [...] }, the most watched first; 503 while there are none
// Upload API (Authorization: Bearer <UPLOAD_TOKEN>)
//   GET    /api/usage                              { used, limit, clips }
//   POST   /api/names                              { name, secret, release? } -> { name }: claim a publisher name
//                                                  (2 to 16 characters, one holder each, compared without case)
//   POST   /api/uploads                            { title, uploader, game, width, height, duration, size } -> { id, uploadId }
//   PUT    /api/uploads/<id>/parts/<n>?uploadId=   one piece (all but the last the same size, >= 5 MiB) -> { etag }
//   PUT    /api/uploads/<id>/poster?uploadId=      the JPEG poster
//   POST   /api/uploads/<id>/complete?uploadId=    { parts: [{ partNumber, etag }] } -> { id, url }
//   DELETE /api/uploads/<id>?uploadId=             abandon an upload
//   DELETE /api/clips/<id>                         delete a shared clip
// Locked plugins (shown in Glint's marketplace, installed only with a code; see "Locked plugins" below):
//   GET    /plugin/<id>/<file>            header X-Plugin-Code: one of the plugin's files, or 403 (503: no code set)
//   PUT    /plugin/<id>/<file>            (publish key: PUBLISH_TOKEN, else the upload key) publish one of the plugin's files

import { NOINDEX, readCount, sha, sha256Hex, underLimit } from "./shared.js";
import { PARTY_SWEEP, party } from "./party.js";

const ID_LEN = 12;
const ID_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const ID_RE = /^[0-9A-Za-z]{12}$/;
const MIN_PART = 5 * 1024 * 1024;

const key = (id, name) => `c/${id}/${name}`;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...NOINDEX } });
}
const fail = (error, status) => json({ error }, status);

function newId() {
  let out = "";
  while (out.length < ID_LEN) {
    for (const b of crypto.getRandomValues(new Uint8Array(32))) {
      if (b < 248 && out.length < ID_LEN) out += ID_CHARS[b % 62];
    }
  }
  return out;
}

async function authorized(request, env, want = env.UPLOAD_TOKEN || "") {
  if (!want) return false;
  const got = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([crypto.subtle.digest("SHA-256", enc.encode(got)), crypto.subtle.digest("SHA-256", enc.encode(want))]);
  return crypto.subtle.timingSafeEqual(a, b);
}

const limitBytes = (env) => Math.max(1, Number(env.MAX_MB) || 9000) * 1e6;

const TALLY = "u/usage.json";
const TALLY_MS = 10 * 60 * 1000;
async function dropTally(env) {
  try { await env.BUCKET.delete(TALLY); } catch {}
}

const STALE_MS = 24 * 60 * 60 * 1000;
async function sweepStale(env, videos, metas) {
  let freed = 0, n = 0;
  for (const [id, at] of metas) {
    if (n >= 20) break;
    if (videos.has(id) || !ID_RE.test(id) || !(Date.now() - at > STALE_MS)) continue;
    try {
      const meta = await readMeta(env, id);
      if (!meta || !meta.pending) continue;
      n++;
      if (meta.uploadId) { try { await env.BUCKET.resumeMultipartUpload(key(id, "video.mp4"), meta.uploadId).abort(); } catch {} }
      const thumb = await env.BUCKET.head(key(id, "thumb.jpg"));
      const m = await env.BUCKET.head(key(id, "meta.json"));
      await env.BUCKET.delete([key(id, "thumb.jpg"), key(id, "meta.json")]);
      freed += (thumb ? thumb.size : 0) + (m ? m.size : 0);
    } catch {}
  }
  return freed;
}

async function usage(env) {
  try {
    const kept = await env.BUCKET.get(TALLY);
    const t = kept ? await kept.json() : null;
    if (t && Number.isFinite(t.used) && Number.isFinite(t.clips) && Date.now() - t.at < TALLY_MS) return { used: t.used, clips: t.clips };
  } catch {}
  let used = 0, clips = 0, cursor;
  const videos = new Set(), metas = new Map();
  do {
    const page = await env.BUCKET.list({ prefix: "c/", cursor });
    for (const o of page.objects) {
      used += o.size;
      const id = o.key.split("/")[1];
      if (o.key.endsWith("/video.mp4")) { clips++; videos.add(id); }
      else if (o.key.endsWith("/meta.json")) metas.set(id, o.uploaded ? +new Date(o.uploaded) : NaN);
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  used -= await sweepStale(env, videos, metas);
  try { await env.BUCKET.put(TALLY, JSON.stringify({ used, clips, at: Date.now() }), { httpMetadata: { contentType: "application/json" } }); } catch {}
  return { used, clips };
}

const PUBLISHED = new Map();
async function isPublished(env, id) {
  const until = PUBLISHED.get(id);
  if (until && until > Date.now()) return true;
  const meta = await readMeta(env, id);
  if (!meta || meta.pending) { PUBLISHED.delete(id); return false; }
  if (PUBLISHED.size > 5000) PUBLISHED.clear();
  PUBLISHED.set(id, Date.now() + 60_000);
  return true;
}

async function readMeta(env, id) {
  if (!ID_RE.test(id)) return null;
  const o = await env.BUCKET.get(key(id, "meta.json"));
  if (!o) return null;
  try { return await o.json(); } catch { return null; }
}

async function writeMeta(env, id, meta) {
  const r = await env.BUCKET.put(key(id, "meta.json"), JSON.stringify(meta), { httpMetadata: { contentType: "application/json" } });
  await dropTally(env);
  return r;
}

const str = (v, max) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
const int = (v, lo, hi, dflt) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= lo && n <= hi ? n : dflt; };

async function removeClip(env, id) {
  await env.BUCKET.delete([key(id, "video.mp4"), key(id, "thumb.jpg"), key(id, "meta.json")]);
  PUBLISHED.delete(id);
  await dropTally(env);
}

const NAME_RE = /^[\p{L}\p{N} _.\-]{2,16}$/u;
const NAME_RULE = "A publisher name is 2 to 16 characters: letters, numbers, spaces, dots, dashes or underscores.";
function cleanName(v) {
  const name = String(v ?? "").normalize("NFKC").replace(/\s+/g, " ").trim();
  return [...name].length >= 2 && [...name].length <= 16 && NAME_RE.test(name) ? name : "";
}
const nameKey = (name) => `n/${encodeURIComponent(name.toLowerCase())}.json`;
async function holdsName(env, name, secret) {
  if (!name || !secret) return false;
  const o = await env.BUCKET.get(nameKey(name));
  if (!o) return false;
  let rec;
  try { rec = await o.json(); } catch { return false; }
  return rec.hash === (await sha256Hex(secret));
}

async function claimName(request, env) {
  let body;
  try { body = await request.json(); } catch { return fail("The request was not JSON", 400); }
  const name = cleanName(body.name);
  const secret = String(body.secret || "");
  if (!name) return fail(NAME_RULE, 400);
  if (secret.length < 32 || secret.length > 128) return fail("The name's secret is missing. Update Glint.", 400);
  const hash = await sha256Hex(secret);
  const k = nameKey(name);
  const cur = await env.BUCKET.get(k);
  if (cur) {
    let rec = {};
    try { rec = await cur.json(); } catch {}
    if (rec.hash !== hash) return fail(`The name ${name} is taken. Pick another one.`, 409);
  } else {
    // onlyIf etagDoesNotMatch "*": written only if nobody claimed it in between.
    const put = await env.BUCKET.put(k, JSON.stringify({ name, hash, created: Date.now() }), { httpMetadata: { contentType: "application/json" }, onlyIf: { etagDoesNotMatch: "*" } });
    if (!put) return fail(`The name ${name} is taken. Pick another one.`, 409);
  }
  const old = cleanName(body.release);
  if (old && old.toLowerCase() !== name.toLowerCase() && (await holdsName(env, old, secret))) await env.BUCKET.delete(nameKey(old));
  return json({ name });
}

async function api(request, env, url, parts) {
  if (!(await authorized(request, env))) return fail("The upload key was not accepted. Check it in Glint's Settings → Share links.", 401);
  const m = request.method;
  const uploadId = url.searchParams.get("uploadId") || "";

  if (parts[1] === "usage" && m === "GET") {
    const u = await usage(env);
    return json({ ...u, limit: limitBytes(env) });
  }

  if (parts[1] === "clips" && parts.length === 3 && m === "DELETE") {
    const id = parts[2];
    if (!ID_RE.test(id)) return fail("No such clip", 404);
    const meta = await readMeta(env, id);
    await removeClip(env, id);
    return meta ? json({ ok: true }) : fail("No such clip", 404);
  }

  if (parts[1] === "names" && parts.length === 2 && m === "POST") return claimName(request, env);

  if (parts[1] !== "uploads") return fail("Not found", 404);

  if (parts.length === 2 && m === "POST") {
    let body;
    try { body = await request.json(); } catch { return fail("The request was not JSON", 400); }
    const size = int(body.size, 1, 50e9, 0);
    if (!size) return fail("The upload's size is missing", 400);
    const { used } = await usage(env);
    const limit = limitBytes(env);
    if (used + size > limit) {
      const mb = (n) => Math.round(n / 1e6);
      return fail(`Not enough room on the share server: ${mb(used)} of ${mb(limit)} MB used, this clip needs ${mb(size)} MB. Delete old share links or raise MAX_MB.`, 413);
    }
    const uploader = str(body.uploader, 64);
    if (uploader && !(await holdsName(env, cleanName(uploader), String(body.nameSecret || "")))) {
      return fail("Choose a publisher name first: this one is not yours on this server. In Glint, Settings → Share links → Publisher name.", 403);
    }
    const id = newId();
    const meta = {
      title: str(body.title, 200) || "Clip",
      uploader: cleanName(uploader),
      game: str(body.game, 80),
      width: int(body.width, 16, 8192, 1920),
      height: int(body.height, 16, 8192, 1080),
      duration: Math.max(0, Number(body.duration) || 0),
      size,
      created: Date.now(),
      pending: true,
    };
    const mp = await env.BUCKET.createMultipartUpload(key(id, "video.mp4"), { httpMetadata: { contentType: "video/mp4", cacheControl: "public, max-age=31536000, immutable" } });
    meta.uploadId = mp.uploadId;
    await writeMeta(env, id, meta);
    return json({ id, uploadId: mp.uploadId });
  }

  const id = parts[2];
  const meta = await readMeta(env, id);
  if (!meta || !meta.pending || meta.uploadId !== uploadId) return fail("No such upload in progress", 404);
  const mp = env.BUCKET.resumeMultipartUpload(key(id, "video.mp4"), uploadId);

  if (parts[3] === "parts" && parts.length === 5 && m === "PUT") {
    const n = int(parts[4], 1, 10000, 0);
    if (!n) return fail("Bad piece number", 400);
    const len = Number(request.headers.get("Content-Length") || 0);
    if (!len || !request.body) return fail("The piece is empty or has no length", 411);
    if (len > 100e6) return fail("A piece is too large", 413);
    const part = await mp.uploadPart(n, request.body);
    return json({ etag: part.etag, partNumber: part.partNumber });
  }

  if (parts[3] === "poster" && parts.length === 4 && m === "PUT") {
    const len = Number(request.headers.get("Content-Length") || 0);
    if (!len || len > 5e6) return fail("The poster must be a JPEG under 5 MB", 413);
    await env.BUCKET.put(key(id, "thumb.jpg"), request.body, { httpMetadata: { contentType: "image/jpeg", cacheControl: "public, max-age=31536000, immutable" } });
    await dropTally(env);
    return json({ ok: true });
  }

  if (parts[3] === "complete" && parts.length === 4 && m === "POST") {
    let body;
    try { body = await request.json(); } catch { return fail("The request was not JSON", 400); }
    const list = (Array.isArray(body.parts) ? body.parts : []).map((p) => ({ partNumber: int(p.partNumber, 1, 10000, 0), etag: String(p.etag || "") })).filter((p) => p.partNumber && p.etag);
    if (!list.length) return fail("No pieces were listed", 400);
    let obj;
    try { obj = await mp.complete(list); } catch (e) { return fail(`The upload could not be finished: ${e.message || e}`, 400); }
    await dropTally(env);
    const { used } = await usage(env);
    if (used > limitBytes(env)) {
      await removeClip(env, id);
      return fail("Not enough room on the share server for this clip", 413);
    }
    delete meta.pending;
    delete meta.uploadId;
    meta.size = obj.size;
    await writeMeta(env, id, meta);
    return json({ id, url: `${publicBase(env, url)}/c/${id}` });
  }

  if (parts.length === 3 && m === "DELETE") {
    try { await mp.abort(); } catch {}
    await removeClip(env, id);
    return json({ ok: true });
  }
  return fail("Not found", 404);
}

const publicBase = (env, url) => (env.PUBLIC_BASE || url.origin).replace(/\/+$/, "");

async function serveObject(request, env, k) {
  const head = request.method === "HEAD";
  const obj = head ? await env.BUCKET.head(k) : await env.BUCKET.get(k, { range: request.headers, onlyIf: request.headers });
  if (!obj) return new Response("Not found", { status: 404, headers: NOINDEX });
  const h = new Headers(NOINDEX);
  obj.writeHttpMetadata(h);
  h.set("ETag", obj.httpEtag);
  h.set("Accept-Ranges", "bytes");
  h.set("Access-Control-Allow-Origin", "*");
  if (head) {
    h.set("Content-Length", String(obj.size));
    return new Response(null, { status: 200, headers: h });
  }
  if (!("body" in obj) || !obj.body) {
    return new Response(null, { status: 304, headers: h });
  }
  const r = obj.range;
  if (r && request.headers.has("Range")) {
    let start, len;
    if (typeof r.suffix === "number") { len = Math.min(r.suffix, obj.size); start = obj.size - len; }
    else { start = Number(r.offset) || 0; len = typeof r.length === "number" ? r.length : obj.size - start; }
    if (start >= obj.size) {
      h.set("Content-Range", `bytes */${obj.size}`);
      return new Response(null, { status: 416, headers: h });
    }
    h.set("Content-Range", `bytes ${start}-${start + len - 1}/${obj.size}`);
    h.set("Content-Length", String(len));
    return new Response(obj.body, { status: 206, headers: h });
  }
  h.set("Content-Length", String(obj.size));
  return new Response(obj.body, { status: 200, headers: h });
}

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function fmtDur(s) {
  s = Math.round(s || 0);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function sharePage(env, url, id, meta) {
  const base = publicBase(env, url);
  const page = `${base}/c/${id}`;
  const video = `${base}/v/${id}.mp4`;
  const thumb = `${base}/t/${id}.jpg`;
  const color = /^#[0-9a-fA-F]{6}$/.test(env.EMBED_COLOR || "") ? env.EMBED_COLOR : "#3B82F6";
  const line = [meta.uploader, meta.game].filter(Boolean).join(" · ");
  const w = meta.width || 1920, h = meta.height || 1080;
  const pw = Math.min(1280, w), ph = Math.round((h * pw) / w / 2) * 2;
  const lineTag = !line ? "" : env.EMBED_LINE === "site_name"
    ? `<meta property="og:site_name" content="${esc(line)}">`
    : `<meta property="og:description" content="${esc(line)}">\n<meta name="twitter:description" content="${esc(line)}">`;
  // The embed tags come first in <head>: Discord reads only the start of a page.
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="robots" content="noindex">
<meta name="theme-color" content="${color}">
<meta property="og:type" content="video.other">
<meta property="og:url" content="${esc(page)}">
<meta property="og:title" content="${esc(meta.title)}">
${lineTag}
<meta property="og:image" content="${esc(thumb)}">
<meta property="og:image:type" content="image/jpeg">
<meta property="og:image:width" content="${pw}">
<meta property="og:image:height" content="${ph}">
<meta property="og:video" content="${esc(video)}">
<meta property="og:video:url" content="${esc(video)}">
<meta property="og:video:secure_url" content="${esc(video)}">
<meta property="og:video:type" content="video/mp4">
<meta property="og:video:width" content="${w}">
<meta property="og:video:height" content="${h}">
<meta name="twitter:card" content="player">
<meta name="twitter:title" content="${esc(meta.title)}">
<meta name="twitter:image" content="${esc(thumb)}">
<meta name="twitter:player:width" content="${w}">
<meta name="twitter:player:height" content="${h}">
<meta name="twitter:player:stream" content="${esc(video)}">
<meta name="twitter:player:stream:content_type" content="video/mp4">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(meta.title)}</title>
<style>
  :root { --accent: ${color}; --bg: #0e1015; --panel: #171a21; --text: #e8eaf0; --dim: #9aa1b2; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; background: var(--bg); color: var(--text); font: 15px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; display: flex; align-items: center; justify-content: center; padding: 24px 16px; }
  main { width: 100%; max-width: 1100px; background: var(--panel); border-left: 4px solid var(--accent); border-radius: 10px; padding: 18px 18px 20px; }
  h1 { font-size: 20px; margin: 0 0 4px; overflow-wrap: anywhere; }
  .line { color: var(--dim); margin: 0 0 14px; }
  video { display: block; width: 100%; max-height: 75vh; background: #000; border-radius: 8px; }
  .row { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 14px; align-items: center; }
  a.btn { color: var(--text); text-decoration: none; background: #232733; padding: 8px 14px; border-radius: 8px; font-weight: 600; }
  a.btn:hover { background: var(--accent); }
  .meta { color: var(--dim); font-size: 13px; margin-left: auto; }
</style>
</head><body>
<main>
  <h1>${esc(meta.title)}</h1>
  ${line ? `<p class="line">${esc(line)}</p>` : ""}
  <video controls playsinline preload="metadata" poster="${esc(thumb)}" width="${w}" height="${h}"><source src="${esc(video)}" type="video/mp4"></video>
  <div class="row">
    <a class="btn" href="${esc(video)}" download="${esc(meta.title.replace(/[\\/:*?"<>|]/g, " ").trim() || "clip")}.mp4">Download</a>
    <span class="meta">${esc(fmtDur(meta.duration))} · shared with Glint</span>
  </div>
</main>
</body></html>`;
}

const REPORT_MAX_BODY = 300 * 1024;
const REPORT_MAX_LOG = 256 * 1024;
const REPORT_SHOTS = 3;
const REPORT_MAX_SHOT = 1024 * 1024;
const REPORT_TITLE = { bug: "Bug report", feedback: "Feedback", suggestion: "Suggestion" };
const REPORT_NOUN = { bug: "report", feedback: "feedback", suggestion: "suggestion" };
const WEBHOOK_RE = /^https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+$/;

const rstr = (v, max) => {
  const s = typeof v === "string" ? v : "";
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
};

function cleanPayload(raw, kind, pings) {
  const e = (raw && Array.isArray(raw.embeds) && raw.embeds[0]) || {};
  const embed = {};
  const title = rstr(e.title, 256).trim();
  if (title) embed.title = title;
  const desc = rstr(e.description, 4096).trim();
  if (desc) embed.description = desc;
  if (Number.isInteger(e.color) && e.color >= 0 && e.color <= 0xffffff) embed.color = e.color;
  const fields = (Array.isArray(e.fields) ? e.fields : []).slice(0, 6)
    .map((f) => ({ name: rstr(f && f.name, 256).trim(), value: rstr(f && f.value, 1024).trim(), inline: !!(f && f.inline) }))
    .filter((f) => f.name && f.value);
  if (fields.length) embed.fields = fields;
  if (!embed.description && !fields.length) return null;
  const head = rstr(raw && raw.content, 200).split("\n").pop().replace(/[@<>]/g, "").trim() || REPORT_TITLE[kind];
  const content = kind === "bug" && pings.length ? `${pings.map((id) => `<@${id}>`).join(" ")}\n${head}` : head;
  return { content, embeds: [embed], allowed_mentions: kind === "bug" ? { parse: [], users: pings } : { parse: [] } };
}

/** null when the report may go, else the refusal. Not exact under bursts (R2 has no atomic add); close enough. */
async function reportLimit(env, ip) {
  const now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  const num = (v, d) => (v === undefined || v === "" || !Number.isFinite(Number(v)) ? d : Number(v));
  const gap = num(env.REPORT_GAP_S, 30) * 1000;
  const perIp = num(env.REPORT_PER_IP_DAY, 10);
  const perDay = num(env.REPORT_PER_DAY, 300);
  const ipKey = `r/${day}/${await sha(`${ip}|${day}`)}.json`, allKey = `r/${day}/_all.json`;
  const [mine, all] = await Promise.all([readCount(env, ipKey), readCount(env, allKey)]);
  if (now - mine.last < gap) return fail("Wait a moment before sending another report.", 429);
  if (mine.n >= perIp) return fail("That is a lot of reports from this connection today. Try again tomorrow.", 429);
  if (all.n >= perDay) return fail("Too many reports today. Try again tomorrow.", 429);
  const put = (k, v) => env.BUCKET.put(k, JSON.stringify(v), { httpMetadata: { contentType: "application/json" } });
  await Promise.all([put(ipKey, { n: mine.n + 1, last: now }), put(allKey, { n: all.n + 1, last: now })]);
  return null;
}

async function readCapped(request, max) {
  if (!request.body) return new ArrayBuffer(0);
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) { try { await reader.cancel(); } catch {} return null; }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.byteLength; }
  return out.buffer;
}

async function report(request, env, url) {
  if (request.method !== "POST") return fail("Use POST.", 405);
  const asked = url.searchParams.get("kind");
  const kind = Object.hasOwn(REPORT_TITLE, asked) ? asked : "bug";
  const hook = String((kind === "suggestion" && env.SUGGESTION_WEBHOOK_URL) || (kind !== "bug" && env.FEEDBACK_WEBHOOK_URL) || env.BUG_WEBHOOK_URL || "").trim();
  const most = REPORT_MAX_BODY + (kind === "suggestion" ? REPORT_SHOTS * REPORT_MAX_SHOT : 0);
  if (!WEBHOOK_RE.test(hook)) return fail("Bug reports are not set up on the server yet.", 503);
  const length = Number(request.headers.get("Content-Length") || 0);
  if (length > most) return fail("The report is too big.", 413);
  if (!(request.headers.get("Content-Type") || "").toLowerCase().startsWith("multipart/form-data")) return fail("Send the report as multipart/form-data.", 400);
  const body = await readCapped(request, most);
  if (!body) return fail("The report is too big.", 413);
  let form;
  try { form = await new Response(body, { headers: { "Content-Type": request.headers.get("Content-Type") } }).formData(); } catch { return fail("The report could not be read.", 400); }
  let raw;
  try { raw = JSON.parse(await (async (p) => (typeof p === "string" ? p : p ? await p.text() : ""))(form.get("payload_json"))); } catch { return fail("The report could not be read.", 400); }
  const pings = String(env.BUG_PING_IDS || "").split(",").map((s) => s.trim()).filter((s) => /^\d{5,25}$/.test(s));
  const payload = cleanPayload(raw, kind, pings);
  if (!payload) return fail("The report is empty.", 400);
  let log = null;
  const f = kind === "bug" ? form.get("files[0]") : null;
  if (f) {
    const text = typeof f === "string" ? f : await f.text();
    if (text.length > REPORT_MAX_LOG) return fail("The log is too big.", 413);
    log = text;
  }
  const shots = [];
  for (let i = 0; kind === "suggestion" && i < REPORT_SHOTS; i++) {
    const shot = form.get(`files[${i}]`);
    if (!shot) break;
    if (typeof shot === "string") return fail("A screenshot could not be read.", 400);
    if (shot.size > REPORT_MAX_SHOT) return fail("A screenshot is too big.", 413);
    const head = new Uint8Array(await shot.slice(0, 3).arrayBuffer());
    if (head[0] !== 0xff || head[1] !== 0xd8 || head[2] !== 0xff) return fail("A screenshot could not be read.", 400);
    shots.push(shot);
  }

  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const refused = await reportLimit(env, ip);
  if (refused) return refused;

  const out = new FormData();
  out.append("payload_json", JSON.stringify(payload));
  if (log !== null) out.append("files[0]", new Blob([log], { type: "text/plain" }), "glint-log.txt");
  shots.forEach((s, i) => out.append(`files[${i}]`, new Blob([s], { type: "image/jpeg" }), `screenshot-${i + 1}.jpg`));
  let res;
  try { res = await fetch(hook, { method: "POST", body: out }); } catch { return fail("Could not reach Discord. Try again in a minute.", 502); }
  if (res.ok) return new Response(null, { status: 204, headers: NOINDEX });
  if (res.status === 429) return fail("Discord is busy right now. Try again in a minute.", 429);
  // Discord's own reason is passed on (it never holds the webhook address).
  let why = "";
  try { why = rstr((await res.json()).message, 120); } catch {}
  return fail(`Discord did not accept the ${REPORT_NOUN[kind]} (HTTP ${res.status}${why ? `: ${why}` : ""}).`, 502);
}

const YT_CLIENT_ID = "1002324857453-dbgq5r5rqdsfrporkkn9cdaj9ttoq4l8.apps.googleusercontent.com";
const YT_PER_HOUR = 1500;
const YT_TOKEN_RE = /^[\w\-./~+%=]{10,2048}$/;
async function ytToken(request, env) {
  const say = (body, status) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...NOINDEX } });
  if (request.method !== "POST") return say({ error: "method_not_allowed" }, 405);
  const secret = String(env.YT_CLIENT_SECRET || "").trim();
  if (!secret) return say({ error: "not_set_up", error_description: "YouTube sign-in is not set up on the server yet." }, 503);
  let body = null;
  try { const text = await request.text(); if (text.length <= 8192) body = JSON.parse(text); } catch {}
  const device = body && typeof body.device_code === "string" ? body.device_code : "";
  const refresh = body && typeof body.refresh_token === "string" ? body.refresh_token : "";
  if (!!device === !!refresh || !YT_TOKEN_RE.test(device || refresh)) return say({ error: "invalid_request", error_description: "Send a device_code or a refresh_token." }, 400);
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  if (!(await underLimit(env, "yt", ip, new Date().toISOString().slice(0, 13), YT_PER_HOUR, true))) return say({ error: "rate_limited", error_description: "Too many sign-in requests from this connection. Try again in an hour." }, 429);
  const form = new URLSearchParams({ client_id: String(env.YT_CLIENT_ID || "").trim() || YT_CLIENT_ID, client_secret: secret });
  if (device) { form.set("device_code", device); form.set("grant_type", "urn:ietf:params:oauth:grant-type:device_code"); }
  else { form.set("refresh_token", refresh); form.set("grant_type", "refresh_token"); }
  let res;
  try { res = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: form }); } catch { return say({ error: "unreachable", error_description: "Could not reach Google. Try again in a minute." }, 502); }
  let data = {};
  try { data = await res.json(); } catch {}
  const out = {};
  for (const k of ["access_token", "refresh_token", "expires_in", "scope", "token_type", "error", "error_description"]) if (k in data) out[k] = data[k];
  return say(out, res.status);
}

// YouTube's 10,000 units a day are for all of Glint's users together. Chat spends the most, so all chats together get no
// more than this, and going live has the rest. One connection gets a few pieces, so that nobody empties it alone.
const YT_CHAT_UNITS = 6000;
const YT_CHAT_PIECE = 500;
const YT_CHAT_PIECES = 8;
async function ytChat(request, env) {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const most = Math.max(0, Number(env.YT_CHAT_UNITS ?? YT_CHAT_UNITS) || 0);
  const day = new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" }), k = `pl/yt-${day}.json`;
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  if (!(await underLimit(env, "ytchat", ip, `yt-${day}`, YT_CHAT_PIECES, false))) return json({ units: 0 });
  for (let i = 0; i < 8; i++) {
    const kept = await env.BUCKET.get(k), given = kept ? Number((await kept.json()).units) || 0 : 0;
    if (given + YT_CHAT_PIECE > most) return json({ units: 0 });
    const put = await env.BUCKET.put(k, JSON.stringify({ units: given + YT_CHAT_PIECE }), { httpMetadata: { contentType: "application/json" }, onlyIf: kept ? { etagMatches: kept.etag } : { etagDoesNotMatch: "*" } });
    if (put === null) continue;
    await underLimit(env, "ytchat", ip, `yt-${day}`, YT_CHAT_PIECES, true);
    return json({ units: YT_CHAT_PIECE });
  }
  return json({ error: "busy" }, 503);
}

const KICK_CLIENT_ID_DEFAULT = "01M9PVTK1FW62MRWRND64RSN27";
const KICK_PER_HOUR = 1500;
const KICK_KEEP_MS = 10 * 60 * 1000;
const KICK_STATE_RE = /^[\w-]{16,128}$/;
const KICK_TOKEN_RE = /^[\w\-./~+%=]{10,2048}$/;
const kickKey = (state) => `kick/${state}.json`;
function kickPage(ok) {
  const text = ok ? "Signed in. You can close this tab and go back to Glint." : "Kick did not sign you in. Go back to Glint and try again.";
  return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Glint</title><body style="font:16px system-ui;background:#0d1016;color:#e8edf6;display:grid;place-items:center;height:100vh;margin:0"><p>${text}</p>`, { status: ok ? 200 : 400, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", ...NOINDEX } });
}
async function kick(request, env, url, parts) {
  const say = (body, status) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...NOINDEX } });
  const id = String(env.KICK_CLIENT_ID || "").trim() || KICK_CLIENT_ID_DEFAULT;
  const secret = String(env.KICK_CLIENT_SECRET || "").trim();
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const limited = async () => !(await underLimit(env, "kick", ip, new Date().toISOString().slice(0, 13), KICK_PER_HOUR, true));
  if (parts[1] === "back") {
    if (request.method !== "GET") return say({ error: "method_not_allowed" }, 405);
    const state = url.searchParams.get("state") || "", code = url.searchParams.get("code") || "", error = url.searchParams.get("error") || "";
    if (!KICK_STATE_RE.test(state) || (!code && !error) || code.length > 2048) return kickPage(false);
    if (await limited()) return kickPage(false);
    await env.BUCKET.put(kickKey(state), JSON.stringify({ code: code.slice(0, 2048), error: error.slice(0, 120), at: Date.now() }), { httpMetadata: { contentType: "application/json" } });
    return kickPage(!!code);
  }
  if (parts[1] !== "token") return say({ error: "not_found" }, 404);
  if (request.method !== "POST") return say({ error: "method_not_allowed" }, 405);
  if (!id || !secret) return say({ error: "not_set_up", error_description: "Kick sign-in is not set up on the server yet." }, 503);
  let body = null;
  try { const text = await request.text(); if (text.length <= 8192) body = JSON.parse(text); } catch {}
  const state = body && typeof body.state === "string" ? body.state : "";
  const verifier = body && typeof body.code_verifier === "string" ? body.code_verifier : "";
  const refresh = body && typeof body.refresh_token === "string" ? body.refresh_token : "";
  if (refresh ? !KICK_TOKEN_RE.test(refresh) : !KICK_STATE_RE.test(state) || !/^[\w\-.~]{43,128}$/.test(verifier)) return say({ error: "invalid_request", error_description: "Send a state and code_verifier, or a refresh_token." }, 400);
  if (await limited()) return say({ error: "rate_limited", error_description: "Too many sign-in requests from this connection. Try again in an hour." }, 429);
  const form = new URLSearchParams({ client_id: id, client_secret: secret });
  if (refresh) { form.set("grant_type", "refresh_token"); form.set("refresh_token", refresh); }
  else {
    const obj = await env.BUCKET.get(kickKey(state));
    if (!obj) return say({ pending: true }, 202);
    let kept = {};
    try { kept = JSON.parse(await obj.text()); } catch {}
    await env.BUCKET.delete(kickKey(state));
    if (!kept.at || Date.now() - kept.at > KICK_KEEP_MS) return say({ error: "expired", error_description: "The sign-in took too long. Try again." }, 400);
    if (!kept.code) return say({ error: "access_denied", error_description: kept.error === "access_denied" ? "The sign-in was not allowed on Kick." : `Kick said: ${kept.error || "no code"}` }, 400);
    form.set("grant_type", "authorization_code"); form.set("code", kept.code); form.set("code_verifier", verifier);
    form.set("redirect_uri", `${url.origin}/kick/back`);
  }
  let res;
  try { res = await fetch("https://id.kick.com/oauth/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: form }); } catch { return say({ error: "unreachable", error_description: "Could not reach Kick. Try again in a minute." }, 502); }
  let data = {};
  try { data = await res.json(); } catch {}
  const out = {};
  for (const k of ["access_token", "refresh_token", "expires_in", "scope", "token_type", "error", "error_description", "message"]) if (k in data) out[k] = data[k];
  // The secret here is wrong. A Glint from before 2.7.8 would take Kick's own answer for the end of the player's sign-in.
  if (["invalid_client", "unauthorized_client"].includes(data.error)) return say(out, 503);
  return say(out, res.status);
}

const PLUGIN_TRIES = 10;
const PLUGIN_MAX_FILE = 5 * 1024 * 1024;
const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const pluginCodeOf = (v) => String(v ?? "").replace(/[\s"'`\u200b\ufeff]+/g, "").toUpperCase().slice(0, 80);
function pluginCodes(env) {
  const out = {};
  for (const line of String(env.PLUGIN_CODES || "").split(/[\r\n,;]+/)) {
    const i = line.search(/[=:]/);
    const id = i > 0 ? pluginCodeOf(line.slice(0, i)).toLowerCase() : "", code = i > 0 ? pluginCodeOf(line.slice(i + 1)) : "";
    if (PLUGIN_ID_RE.test(id) && code.length >= 6) { out[id] = code; continue; }
    const bare = pluginCodeOf(line);
    if (i < 0 && bare.length >= 6) out["*"] = bare;
  }
  return out;
}

async function lockedPlugin(request, env, parts) {
  const id = parts[1] || "", rel = parts.slice(2).join("/");
  const okName = /^[a-z0-9][a-z0-9-]{0,39}$/.test(id) && parts.length >= 3 && parts.length <= 6 && rel.length <= 120
    && parts.slice(2).every((x) => /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(x)) && /\.(js|css|json|svg|png|md|txt|html)$/.test(rel);
  if (!okName) return fail("No such plugin file", 404);
  const k = `plugins/${id}/${rel}`;
  if (request.method === "PUT") {
    if (!(await authorized(request, env, env.PUBLISH_TOKEN || env.UPLOAD_TOKEN || ""))) return fail(env.PUBLISH_TOKEN ? "Missing or wrong publish key" : "Missing or wrong upload key", 401);
    const body = await request.arrayBuffer();
    if (!body.byteLength || body.byteLength > PLUGIN_MAX_FILE) return fail("A plugin file is 1 byte to 5 MB", 413);
    await env.BUCKET.put(k, body, { httpMetadata: { contentType: "application/octet-stream" } });
    return json({ ok: true, size: body.byteLength });
  }
  if (request.method !== "GET") return fail("Method not allowed", 405);
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const slot = Math.floor(Date.now() / 600000);
  if (!(await underLimit(env, "plugin", ip, slot, PLUGIN_TRIES, false))) return fail("Too many wrong codes. Wait ten minutes and try again.", 429);
  const codes = pluginCodes(env);
  const want = codes[id] || codes["*"] || "";
  if (!want) return fail("The server has no code for this plugin yet. Its secret PLUGIN_CODES needs a line like party=YOUR-CODE (6 characters or more).", 503);
  let got = pluginCodeOf(request.headers.get("X-Plugin-Code"));
  for (const pre of [`${id.toUpperCase()}=`, `${id.toUpperCase()}:`]) if (got.startsWith(pre) && got !== want) got = got.slice(pre.length);
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([crypto.subtle.digest("SHA-256", enc.encode(got)), crypto.subtle.digest("SHA-256", enc.encode(want))]);
  if (!crypto.subtle.timingSafeEqual(a, b)) {
    await underLimit(env, "plugin", ip, slot, PLUGIN_TRIES, true);
    return fail("That code is not right.", 403);
  }
  const o = await env.BUCKET.get(k);
  if (!o) return fail("This plugin is not on the server yet.", 404);
  return new Response(o.body, { headers: { "Content-Type": "application/octet-stream", "Cache-Control": "no-store", ...NOINDEX } });
}

const SWEEP = [...PARTY_SWEEP, ["r/", 2 * 86400e3], ["pl/", 2 * 86400e3], ["kick/", 3600e3]];
const SWEEP_MAX = 20000;
// ---------- Stream categories ----------
// The most watched categories of Twitch and Kick, read once a day, so that Glint finds one while it is typed.
const CATS_FILE = "stream/categories.json";
const CATS_MOST = 1000;
async function appToken(url, id, secret) {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: id, client_secret: secret, grant_type: "client_credentials" }) });
  const token = r.ok ? (await r.json()).access_token : "";
  if (!token) throw new Error(`no app token (${r.status})`);
  return token;
}
async function pages(first, headers, most, take) {
  const name = first.includes("twitch.tv") ? "after" : "cursor";
  let after = "";
  for (let i = 0; i < most; i++) {
    const r = await fetch(first + (after ? `&${name}=${encodeURIComponent(after)}` : ""), { headers });
    if (!r.ok) { if (i) return; throw new Error(`${new URL(first).pathname} answered ${r.status}`); }
    const d = await r.json(), list = d.data || [];
    take(list);
    after = (d.pagination && (d.pagination.cursor || d.pagination.next_cursor)) || "";
    if (!after || !list.length) return;
  }
}
async function twitchCats(env) {
  const token = await appToken("https://id.twitch.tv/oauth2/token", env.TWITCH_CLIENT_ID, env.TWITCH_CLIENT_SECRET), rows = new Map();
  await pages("https://api.twitch.tv/helix/games/top?first=100", { Authorization: `Bearer ${token}`, "Client-Id": env.TWITCH_CLIENT_ID }, 12, (list) => { for (const g of list) if (!rows.has(String(g.id))) rows.set(String(g.id), [String(g.id), g.name, g.box_art_url || ""]); });
  return [...rows.values()].slice(0, CATS_MOST);
}
async function kickCats(env) {
  const headers = { Authorization: `Bearer ${await appToken("https://id.kick.com/oauth/token", env.KICK_CLIENT_ID || KICK_CLIENT_ID_DEFAULT, env.KICK_CLIENT_SECRET)}` };
  // Kick has no list of the popular ones: the viewers of its live streams are added up.
  const rows = new Map(), watched = new Map();
  await pages("https://api.kick.com/public/v2/livestreams?limit=1000", headers, 15, (list) => {
    for (const { category: g, viewer_count: n } of list) if (g && g.id) { const id = String(g.id); rows.set(id, [id, g.name, g.thumbnail || (rows.get(id) || [])[2] || ""]); watched.set(id, (watched.get(id) || 0) + (+n || 0)); }
  });
  const top = [...rows.values()].sort((a, b) => watched.get(b[0]) - watched.get(a[0]));
  await pages("https://api.kick.com/public/v2/categories?limit=1000", headers, 2, (list) => { for (const g of list) if (!rows.has(String(g.id))) { const x = [String(g.id), g.name, g.thumbnail || ""]; rows.set(x[0], x); top.push(x); } }).catch(() => {});
  return top.slice(0, CATS_MOST);
}
/** One that does not answer keeps the list it had. */
export async function refreshCats(env) {
  const obj = await env.BUCKET.get(CATS_FILE), had = obj ? JSON.parse(await obj.text()) : {};
  const get = async (on, read, old = []) => {
    if (!on) return old;
    try { const now = await read(env); return now.length ? now : old; } catch (e) { console.log(`categories: ${e.message}`); return old; }
  };
  const [twitch, kick] = await Promise.all([get(env.TWITCH_CLIENT_ID && env.TWITCH_CLIENT_SECRET, twitchCats, had.twitch), get(env.KICK_CLIENT_SECRET, kickCats, had.kick)]);
  if (twitch.length || kick.length) await env.BUCKET.put(CATS_FILE, JSON.stringify({ at: Date.now(), twitch, kick }), { httpMetadata: { contentType: "application/json" } });
}
async function streamCats(env) {
  const obj = await env.BUCKET.get(CATS_FILE);
  if (!obj) return fail("The categories have not been read yet", 503);
  return new Response(await obj.text(), { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=3600", ...NOINDEX } });
}

export async function sweepOld(env, now = Date.now()) {
  let deleted = 0;
  for (const [prefix, age] of SWEEP) {
    let cursor;
    do {
      const page = await env.BUCKET.list({ prefix, cursor, limit: 1000 });
      const old = page.objects.filter((o) => o.uploaded && now - +new Date(o.uploaded) > age).map((o) => o.key).slice(0, SWEEP_MAX - deleted);
      if (old.length) { await env.BUCKET.delete(old); deleted += old.length; }
      cursor = page.truncated && deleted < SWEEP_MAX ? page.cursor : undefined;
    } while (cursor);
  }
  return deleted;
}

const withBucket = (env) => (!env.BUCKET && env.CLIPS ? { ...env, BUCKET: env.CLIPS } : env);

export default {
  async scheduled(event, env, ctx) {
    env = withBucket(env);
    if (!env.BUCKET) return;
    ctx.waitUntil(sweepOld(env));
    ctx.waitUntil(refreshCats(env).catch((e) => console.log(`categories: ${e.message}`)));
  },
  async fetch(request, env) {
    env = withBucket(env);
    if (!env.BUCKET) return fail("The Worker has no R2 bucket bound. Bind one named BUCKET or CLIPS.", 500);
    const url = new URL(request.url);
    const parts = url.pathname.split("/").filter(Boolean);
    try {
      if (parts[0] === "api") return await api(request, env, url, parts);
      if (parts.length === 1 && parts[0] === "report") return await report(request, env, url);
      if (parts.length === 2 && parts[0] === "yt" && parts[1] === "token") return await ytToken(request, env);
      if (parts.length === 2 && parts[0] === "yt" && parts[1] === "chat") return await ytChat(request, env);
      if (parts.length === 2 && parts[0] === "kick") return await kick(request, env, url, parts);
      if (request.method === "GET" && url.pathname === "/stream/categories") return await streamCats(env);
      if (parts[0] === "plugin") return await lockedPlugin(request, env, parts);
      if (parts[0] === "party") return await party(request, env, url, parts);
      if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405, headers: NOINDEX });

      if (parts.length === 2 && (parts[0] === "v" || parts[0] === "t")) {
        const m = /^([0-9A-Za-z]{12})\.(mp4|jpg)$/.exec(parts[1]);
        if (!m || (parts[0] === "v") !== (m[2] === "mp4")) return new Response("Not found", { status: 404, headers: NOINDEX });
        if (!(await isPublished(env, m[1]))) return new Response("Not found", { status: 404, headers: NOINDEX });
        return await serveObject(request, env, key(m[1], parts[0] === "v" ? "video.mp4" : "thumb.jpg"));
      }

      if (parts.length === 2 && parts[0] === "c") {
        const meta = await readMeta(env, parts[1]);
        if (!meta || meta.pending) return new Response("This clip was deleted or never existed.", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8", ...NOINDEX } });
        return new Response(request.method === "HEAD" ? null : sharePage(env, url, parts[1], meta), {
          headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=300", ...NOINDEX },
        });
      }

      if (parts.length === 0) return new Response("Glint share links.", { headers: { "Content-Type": "text/plain; charset=utf-8", ...NOINDEX } });
      return new Response("Not found", { status: 404, headers: NOINDEX });
    } catch (e) {
      return fail(`The share server hit an error: ${e && e.message ? e.message : e}`, 500);
    }
  },
};

