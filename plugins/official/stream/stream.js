const { ctx, t, esc } = Glint;
const G = window.GlintStudio;
if (!G) throw new Error("Stream needs Glint 2.5 or newer");
const ICON = G.ICON;
const num = (v, d) => (Number.isFinite(+v) ? +v : d);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const rid = (p) => `${p}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
let live = null;
let ended = null;
let showKey = false;

/* Where the stream goes: any of these at once (Glint 2.3), each its own sender on the same picture
   (live.rs `outs`). Twitch, YouTube and Kick take the widescreen picture; TikTok the tall one, a
   second picture of the same scene that the feeder encodes beside it (see `sceneGraph`). */
const SITES = ["twitch", "youtube", "kick", "tiktok", "custom"];
const SITE = {
  // holds: the longest it keeps a stream whose connection broke, in seconds.
  twitch: { name: "Twitch", url: "rtmps://ingest.global-contribute.live-video.net/app", holds: 90, most: 6000 },
  youtube: { name: "YouTube", url: "rtmps://a.rtmps.youtube.com/live2" },
  kick: { name: "Kick", url: "rtmps://fa723fc1b171.global-contribute.live-video.net/app", holds: 60, most: 8000 },
  tiktok: { name: "TikTok", url: "", tall: true },
  custom: { name: "Custom server", url: "" },
};
/* Each site's mark in one color, all the same size (as the clip import lists programs). The four
   brands' shapes are Simple Icons (CC0, simpleicons.org); Custom server is one of Glint's line icons. */
const LOGO = {
  twitch: '<svg class="st-logo" viewBox="0 0 24 24" aria-hidden="true"><path d="M11.571 4.714h1.715v5.143H11.57zm4.715 0H18v5.143h-1.714zM6 0L1.714 4.286v15.428h5.143V24l4.286-4.286h3.428L22.286 12V0zm14.571 11.143l-3.428 3.428h-3.429l-3 3v-3H6.857V1.714h13.714Z"/></svg>',
  youtube: '<svg class="st-logo" viewBox="0 0 24 24" aria-hidden="true"><path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z"/></svg>',
  kick: '<svg class="st-logo" viewBox="0 0 24 24" aria-hidden="true"><path d="M1.333 0h8v5.333H12V2.667h2.667V0h8v8H20v2.667h-2.667v2.666H20V16h2.667v8h-8v-2.667H12v-2.666H9.333V24h-8Z"/></svg>',
  tiktok: '<svg class="st-logo" viewBox="0 0 24 24" aria-hidden="true"><path d="M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07z"/></svg>',
  custom: '<svg class="st-logo st-logo-line" viewBox="0 0 24 24" aria-hidden="true"><rect x="3.500" y="4" width="17" height="6.500" rx="1.500"/><rect x="3.500" y="13.500" width="17" height="6.500" rx="1.500"/><path d="M7 7.250h.01M7 16.750h.01M11 7.250h6M11 16.750h6"/></svg>',
};
/** Each site's settings: { on, key, url } (plus Kick's channel name, TikTok's user name and bitrate, a
 * custom server's name). Before 0.8.0 the plugin streamed to one service: that one is switched on. */
function destsOf(c) {
  let d = c.s.dests;
  if (!d || typeof d !== "object" || Array.isArray(d)) {
    d = {};
    const was = SITE[c.s.service] ? c.s.service : "twitch";
    const acc = was === "twitch" ? c.s.twitch : was === "youtube" ? c.s.youtube : null;
    const key = String(c.s.key || "").trim();
    d[was] = { on: !!key || !!(acc && acc.refresh), key: acc && acc.key === key ? "" : key, url: was === "custom" ? String(c.s.url || "") : "" };
  }
  for (const id of SITES) {
    const x = (d[id] = { ...(d[id] && typeof d[id] === "object" ? d[id] : {}) });
    x.on = !!x.on; x.key = String(x.key || "").trim(); x.url = String(x.url || "").trim();
  }
  d.kick.channel = String(d.kick.channel || "").trim().replace(/^https?:\/\/(www\.)?kick\.com\//i, "").replace(/[^\w-]/g, "").slice(0, 40);
  d.tiktok.user = String(d.tiktok.user || "").trim().replace(/^@/, "").replace(/[^\w.]/g, "").slice(0, 40);
  d.tiktok.kbps = clamp(Math.round(num(d.tiktok.kbps, 3000)), 1000, 8000);
  d.custom.name = String(d.custom.name || "").slice(0, 30);
  c.s.dests = d;
  return d;
}
const siteName = (c, id) => (id === "custom" ? destsOf(c).custom.name || t("Custom server") : SITE[id].name);
/** A site's stream key: the signed-in account's when it gave one, else the one pasted. Twitch's key still works once the sign-in has run out. */
function siteKey(c, id) {
  const d = destsOf(c)[id];
  const acc = id === "twitch" ? twAccount(c) : id === "youtube" && ytOn(c) ? ytAccount(c) : null;
  return (acc && acc.key) || d.key || (id === "twitch" && c.s.twitch && c.s.twitch.key) || "";
}
/** Where a site's sender sends: the server's address with the stream key. "" while something is missing. */
function siteServer(c, id) {
  const acc = id === "youtube" && ytOn(c) ? ytAccount(c) : null;
  if (id === "twitch" && twServerOf(c)) return twServerOf(c).url;
  const own = ["kick", "tiktok", "custom"].includes(id) ? destsOf(c)[id].url : acc && acc.key ? acc.server : "";
  return (own || SITE[id].url).trim().replace(/\/+$/, "");
}
function siteUrl(c, id) {
  const base = siteServer(c, id);
  const key = siteKey(c, id);
  if (!/^rtmps?:\/\/\S+$/i.test(base) || (!key && id !== "custom")) return "";
  return key ? `${base}/${key}` : base;
}
/** The sites switched on that have what they need: where Go live sends. */
const readySites = (c) => SITES.filter((id) => destsOf(c)[id].on && siteUrl(c, id));
const wantSites = (c) => SITES.filter((id) => destsOf(c)[id].on);
const STARTING = -1;
let ytLeftOut = 0; // the run that YouTube is not part of, because it did not set up the stream
/** The sites a running stream has: those with what they need, and those already live that are still switched on. A sign-in that runs out takes nobody off the air. */
const airSites = (c) => wantSites(c).filter((id) => siteState(id) || (siteUrl(c, id) && !(id === "youtube" && ytHeld(c))));
/** YouTube gets nothing when it did not set up the stream, nor before the broadcast is made: until then the title and who can watch are not the player's. */
const ytHeld = (c) => [STARTING, G.status().started].includes(ytLeftOut) || (G.status().running && ytMakes(c) && !ytSettled(c));
const typedOf = (c, id) => { const d = destsOf(c)[id]; return `${d.key}\n${d.url}`; };
const typed = {}, again = {};
/** What Glint needs to send to a site. One that is on the air keeps what it has, until the user types another key or it gave up. */
function outOf(c, id, sizes) {
  const st = sizes.next ? null : siteState(id), now = typedOf(c, id);
  if (st && st.state !== "failed" && (typed[id] === undefined || typed[id] === now || !siteUrl(c, id))) return { id, keep: true };
  if (!sizes.next) typed[id] = now;
  const tall = !!SITE[id].tall, pic = (tall ? sizes.tall : sizes.wide) || sizes.wide, key = siteKey(c, id);
  return { id, args: G.outArgs(siteUrl(c, id), tall), ...(key ? { server: siteServer(c, id), key, ...(id === "twitch" ? { backup: SITE.twitch.url } : {}) } : {}), pid: tall ? 257 : 256, width: pic.w, height: pic.h, kbps: pic.kbps, again: again[id] || 0 };
}
/** How the connection behaves when it breaks or gets slow. 0: tried until the stream is ended. */
const RETRY = [60, 120, 300, 600, 1800, 0];
let goingTo = []; // the sites a stream that is just starting has
const sessionOf = (c) => ({ sites: G.status().running ? airSites(c) : goingTo, scene: (G.liveScene() || {}).id || "", yt: c.s.yt_open || "" });
const lineOf = (c) => ({ session: sessionOf(c), retry_secs: RETRY.includes(+c.s.retry_secs) ? +c.s.retry_secs : 300, fixed_rate: c.s.adapt === false, drop_sounds: c.s.drop_sounds !== false });
/** The sites the running stream sends to, as Glint has them. */
const liveSites = () => (G.status().running && G.run().live && G.run().live.outs ? SITES.filter((id) => G.run().live.outs[id]) : []);
const siteState = (id) => (G.status().running && G.run().live && G.run().live.outs && G.run().live.outs[id]) || null;

/** The picture's frame rate and what the sites take together: "60 fps · 11998 kbps". */
function stats() {
  const fps = (G.run().live || {}).fps;
  const kbps = liveSites().reduce((n, id) => n + (+(siteState(id) || {}).kbps || 0), 0);
  return [fps > 0 && `${fps} fps`, kbps > 0 && `${Math.round(kbps)} kbps`].filter(Boolean).join(" · ");
}
/** Each site live now, as a mark with a dot: green live, amber connecting, red gave up. */
const siteDot = (id) => { const st = (siteState(id) || {}).state; return ytOver(id) ? "bad" : st === "live" ? "live" : st === "failed" ? "bad" : "wait"; };
/** Whether viewers can watch there: it takes the video, and YouTube has not ended the broadcast. */
const onAir = (id) => (siteState(id) || {}).state === "live" && !ytOver(id);
function sitesBadge(c, sites = liveSites()) {
  return sites.map((id) => {
    const live = onAir(id);
    return `<span class="st-site-chip ${siteDot(id)}${live ? "" : " st-worded"}" title="${esc(`${siteName(c, id)}: ${siteWord(c, id)}`)}">${LOGO[id]}${live ? "" : `<em data-word="${id}">${esc(shortWord(id))}</em>`}</span>`;
  }).join("");
}
const inSecs = (st) => Math.max(0, Math.ceil(((+st.next_at || 0) - Date.now()) / 1000));
function shortWord(id) {
  const st = siteState(id) || {}, secs = inSecs(st);
  if (ytOver(id)) return t("Offline");
  if (st.state === "live") return st.slow ? t("Slow connection") : t("Live");
  if (st.state === "failed") return t("Offline");
  if (st.state === "reconnecting") return secs ? t("Reconnecting in {n} s", { n: secs }) : t("Reconnecting…");
  return secs ? t("Connecting again in {n} s", { n: secs }) : t("Connecting…");
}
/** Why a site is not reached, for a person. The server's own words when it gave some. */
function siteWhy(c, id) {
  const st = siteState(id) || {}, site = siteName(c, id);
  if (ytOver(id)) return t("YouTube has ended this stream.");
  if (st.code === "refused") return `${t("{site} refused the stream. Check the stream key.", { site })}${st.note ? ` (${st.note})` : ""}`;
  if (st.code === "hung-up") return t("{site} closed the connection. Check the stream key.", { site });
  if (st.code === "strange") return t("The server address is not a streaming server.");
  if (st.code === "tls") return t("{site} could not be reached securely.", { site });
  if (st.code === "too-long") return t("{site} could not be reached for the whole time set for reconnecting.", { site });
  return st.code ? t("No connection to {site}.", { site }) : st.note || "";
}
function siteWord(c, id) {
  const why = onAir(id) ? "" : siteWhy(c, id);
  return `${shortWord(id)}${why ? `. ${why}` : ""}`;
}
let wordTimer = 0;
function wordsRun() { if (!wordTimer) wordTimer = setInterval(() => { if (G.status().running) return wordTick(); clearInterval(wordTimer); wordTimer = 0; }, 1000); }
/** Counts down in the chips between two looks at the stream. */
function wordTick() {
  if (!G.status().running) return;
  for (const doc of studioDocs()) for (const el of doc.querySelectorAll("[data-word]")) { const w = shortWord(el.dataset.word); if (el.textContent !== w) el.textContent = w; }
}
const topbar = () => "";

/** Where viewers watch on a site: the Twitch channel of the account, on YouTube the live stream (or the
 * channel's live page until YouTube shows it), the Kick channel, the TikTok profile's live page, else the link given. */
function linkOf(c, id) {
  const d = destsOf(c), acc = twAccount(c), yt = ytAccount(c);
  if (id === "twitch") return acc && acc.login ? `https://www.twitch.tv/${acc.login}` : "";
  if (id === "youtube") { if (!yt || !yt.id) return ""; const v = ytLive.run === G.status().started && (ytLive.id || ytLive.gone); return v ? `https://www.youtube.com/watch?v=${encodeURIComponent(v)}` : `https://www.youtube.com/channel/${encodeURIComponent(yt.id)}/live`; }
  if (id === "kick") return d.kick.channel ? `https://kick.com/${d.kick.channel}` : "";
  if (id === "tiktok") return d.tiktok.user ? `https://www.tiktok.com/@${d.tiktok.user}/live` : "";
  const link = String(c.s.link || "").trim();
  return /^https:\/\/\S+$/i.test(link) ? link : "";
}
function statusHtml(c) {
  const lv = G.status().running ? G.status().live || {} : {};
  return statusNote(c, lv) + ytNote(c) + (leftNote(c) || protectNote(c));
}
/** While live: one small pill per site under the page title, with its mark, how it is doing, and a copy-link button. */
function sitesStatusHtml(c) {
  const sites = liveSites();
  if (!sites.length) return "";
  return `<div class="st-live-sites">${sites.map((id) => {
    const st = siteState(id) || {}, dot = siteDot(id), live = onAir(id);
    const word = live && !st.slow && st.kbps ? `${Math.round(st.kbps)} kbps` : shortWord(id);
    const retry = st.state === "failed" ? `<button class="st-ib" data-pact="site-again" data-site="${id}" title="${esc(t("Try again"))}">${AGAIN}</button>` : "";
    const watch = live && id === "youtube" ? ytWatching() : "";
    const link = linkOf(c, id) ? `<button class="st-ib" data-pact="copy-link" data-site="${id}" title="${esc(t("Copy your {site} link", { site: siteName(c, id) }))}">${ICON.copy}</button>` : "";
    return `<span class="st-live-site ${dot}" title="${esc(`${siteName(c, id)}: ${siteWord(c, id)}`)}">${LOGO[id]}<i class="st-dot"></i><span${live ? "" : ` data-word="${id}"`}>${esc(word)}${watch ? ` · ${esc(watch)}` : ""}</span>${retry}${link}</span>`;
  }).join("")}</div>`;
}
const AGAIN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.300 6.300M20 5v6h-6"/></svg>';
/** What viewers may notice of a broken connection. */
function dropNote(c) {
  const away = liveSites().filter((id) => (siteState(id) || {}).state === "reconnecting");
  const past = away.filter((id) => SITE[id].holds && siteState(id).lost_at && Date.now() - siteState(id).lost_at > SITE[id].holds * 1000);
  const off = liveSites().filter((id) => (siteState(id) || {}).state === "failed");
  if (off.length) return `<div class="note bad"><b>${esc(t("{sites} is offline.", { sites: off.map((id) => siteName(c, id)).join(", ") }))}</b> ${esc(siteWhy(c, off[0]))}</div>`;
  if (past.length) return `<div class="note">${esc(t("Viewers on {sites} may see a new stream when the connection is back.", { sites: past.map((id) => siteName(c, id)).join(", ") }))}</div>`;
  const slow = +(G.run().live || {}).percent || 100;
  if (slow < 100) return `<div class="note">${esc(t("Your internet is slow. The bitrate is at {n}% until it is steady again.", { n: slow }))}</div>`;
  return "";
}
function statusNote(c, lv) {
  const drop = G.status().running ? dropNote(c) : "";
  if (drop) return drop;
  if ((lv.missing || []).length) return `<div class="note">${esc(t("Not connected: {name}. Viewers do not hear it until it is back.", { name: lv.missing.map((x) => x || t("Microphone")).join(", ") }))}</div>`;
  if (lv.stand_in) return `<div class="note">${t("The picture fails, so viewers see a plain one until it is back. The stream is still up.")}</div>`;
  if (lv.state === "recovering") return `<div class="note">${t("The screen capture stopped and is starting again. The stream is still up.")}</div>`;
  if (G.status().running && lv.showing === "card") return `<div class="note">${G.liveKind() === "game" ? `${t("No game is on screen, so viewers see a black picture until it is back.")} ${t("A game in a window that cannot be captured by itself is not shown either: set it to fullscreen or borderless.")}` : t("The window is closed or minimized, so viewers see a black picture until it is back.")}</div>`;
  if (G.status().running && lv.on_cpu) return `<div class="note">${esc(t("{encoder} did not start, so the processor does its work. Games may run slower.", { encoder: lv.on_cpu }))}</div>`;
  if (G.status().error) return `<div class="note bad"><b>${t("The stream stopped.")}</b> ${esc(G.status().error)}</div>`;
  if (ended && !G.status().running) return `<div class="note st-ended"><span><b>${t("The stream ended.")}</b> ${t("You were live for {time}.", { time: G.clock(ended.secs) })}</span><span class="st-ended-links">${Object.keys(ended.links).map((id) => `<button class="btn sm st-link-btn" data-pact="copy-ended" data-site="${id}">${LOGO[id]}<span>${t("Copy link")}</span></button>`).join("")}</span></div>`;
  return "";
}
/** The stream is over: how long it was, and its link (on Twitch the recording, when the channel keeps them). */
function noteEnded(c, started) {
  const secs = Math.max(0, Math.floor((Date.now() - (started || Date.now())) / 1000));
  const sites = liveSites().length ? liveSites() : readySites(c);
  const mine = (ended = { secs, links: Object.fromEntries(sites.filter((id) => linkOf(c, id)).map((id) => [id, linkOf(c, id)])) });
  const acc = twAccount(c);
  if (!sites.includes("twitch") || !acc || !started) return;
  // Twitch lists the recording a little after the stream ends.
  setTimeout(async () => {
    try {
      const r = await twApi(c, "GET", `videos?user_id=${encodeURIComponent(acc.id)}&type=archive&first=1`);
      const v = r.data.data && r.data.data[0];
      if (ended === mine && v && v.url && Date.parse(v.created_at) > started - 120000) { mine.links.twitch = v.url; c.render(); }
    } catch (e) { /* the channel's link stays */ }
  }, 4000);
}


/* ---------- Twitch, without a stream key ----------
   The user signs in on twitch.tv (Twitch's device code flow: Glint shows a code, the user approves it in
   the browser, Glint asks Twitch until that is done) and Glint reads the channel's stream key itself.
   The client ID names Glint to Twitch; it is public by design and there is no client secret. What is kept
   in the plugin's settings: the access and refresh tokens, the account's name, and the key (so the
   keybind can start a stream while the window is closed). */
const TWITCH_CLIENT_ID = "o3o6kapmpm83ffraud9y773x9r75sg"; // Glint's app at dev.twitch.tv. Empty: the Stream page only offers the stream key.
// The key, the stream's title, category and tags, and the chat (read, send, and a moderator's tools: see CHAT_SCOPES).
const TWITCH_SCOPE_BASE = "channel:read:stream_key channel:manage:broadcast user:read:chat user:write:chat moderator:manage:banned_users moderator:manage:chat_messages channel:manage:moderators moderator:read:followers channel:read:subscriptions bits:read channel:read:redemptions";
const TWITCH_SCOPE = `${TWITCH_SCOPE_BASE} channel:manage:vips moderator:manage:chat_settings moderator:manage:shoutouts moderator:manage:announcements channel:manage:raids moderator:manage:warnings`;
const twClient = (c) => (typeof c.http !== "function" ? "" : TWITCH_CLIENT_ID || String(c.s.twitch_client_id || "").trim()); // a Glint from before this cannot reach Twitch: the key box only
const twAccount = (c) => (c.s.twitch && c.s.twitch.refresh ? c.s.twitch : null);
let twSign = null; // signing in right now: { code, uri, timer }
let twError = "";

async function twCall(c, req) {
  const r = await c.http(req);
  let data = {};
  try { data = JSON.parse(r.body); } catch (e) { /* not JSON: only the status counts */ }
  return { status: r.status, data };
}
const twToken = (c, fields) => twCall(c, { method: "POST", url: "https://id.twitch.tv/oauth2/token", headers: ["Content-Type: application/x-www-form-urlencoded"], body: new URLSearchParams({ client_id: twClient(c), ...fields }).toString() });
const twGet = (c, path, access) => twCall(c, { url: `https://api.twitch.tv/helix/${path}`, headers: [`Authorization: Bearer ${access}`, `Client-Id: ${twClient(c)}`] });

/** With tokens in hand: whose they are and that channel's stream key, into the settings. `pick`: the user just signed in, so Twitch becomes the service. */
async function twLoad(c, tokens, pick) {
  const who = await twGet(c, "users", tokens.access_token);
  const user = who.data.data && who.data.data[0];
  if (who.status !== 200 || !user) throw new Error(t("Twitch did not say whose account this is"));
  const got = await twGet(c, `streams/key?broadcaster_id=${encodeURIComponent(user.id)}`, tokens.access_token);
  const key = got.data.data && got.data.data[0] && got.data.data[0].stream_key;
  if (got.status !== 200 || !key) throw new Error(t("Twitch did not give the stream key"));
  const scope = Array.isArray(tokens.scope) ? tokens.scope.join(" ") : (c.s.twitch && c.s.twitch.id === user.id && c.s.twitch.scope) || "";
  const now = twAccount(c);
  if (!pick && (!now || now.id !== user.id)) return; // disconnected or signed in anew meanwhile
  const kept = pick ? { access: tokens.access_token, refresh: tokens.refresh_token } : { access: now.access, refresh: now.refresh };
  c.s.twitch = { ...kept, id: user.id, login: user.login, name: user.display_name || user.login, scope, key };
  if (pick) destsOf(c).twitch.on = true; // the user just signed in: Twitch is where the stream goes
}
function twStop() { if (twSign) clearTimeout(twSign.timer); twSign = null; }

/* The stream's title, category and tags, set from Glint (Twitch calls this the channel's information; it has
   no public / private switch). Needs the "channel:manage:broadcast" permission: an account connected
   before Glint asked for it is asked to connect once more. */
const twCanManage = (c) => { const acc = twAccount(c); return !!acc && /channel:manage:broadcast/.test(acc.scope || ""); };
let twInfo = { busy: false, error: "", done: 0, loaded: false };
let twFreshing = null;
/** Renew the account's token. A refresh token works once, so the new one is saved before anything else happens, and calls at the same moment share one renewal. */
function twFresh(c) {
  return (twFreshing ||= (async () => {
    const { refresh } = twAccount(c);
    const r = await twToken(c, { grant_type: "refresh_token", refresh_token: refresh });
    const acc = twAccount(c);
    if (!acc || acc.refresh !== refresh) return { status: 0, data: {} }; // disconnected or signed in anew meanwhile
    if (r.status === 200 && r.data.access_token) {
      c.s.twitch = { ...acc, access: r.data.access_token, refresh: r.data.refresh_token || refresh };
      await c.saveNow().catch(() => {});
    }
    return r;
  })().finally(() => { twFreshing = null; }));
}
/** A call to Twitch's API as the account. A token that ran out is renewed once and the call made again. */
async function twApi(c, method, path, body) {
  const call = () => twCall(c, { method, url: `https://api.twitch.tv/helix/${path}`, headers: [`Authorization: Bearer ${twAccount(c).access}`, `Client-Id: ${twClient(c)}`, ...(body ? ["Content-Type: application/json"] : [])], body: body ? JSON.stringify(body) : undefined });
  const used = twAccount(c).access;
  let r = await call();
  if (r.status === 401 && twAccount(c)) {
    const renewed = twAccount(c).access !== used || (await twFresh(c)).status === 200;
    if (renewed && twAccount(c)) r = await call();
  }
  return r;
}
const twTags = (text) => String(text || "").split(",").map((x) => x.replace(/[^\p{L}\p{N}]/gu, "").slice(0, 25)).filter(Boolean).slice(0, 10);
/** What the channel says now, into the boxes (once per run of Glint, and never over something typed). */
async function twReadInfo(c) {
  if (twInfo.loaded || !twCanManage(c)) return;
  twInfo.loaded = true;
  try {
    const r = await twApi(c, "GET", `channels?broadcaster_id=${encodeURIComponent(twAccount(c).id)}`);
    const ch = r.data.data && r.data.data[0];
    if (r.status !== 200 || !ch) return;
    if (!c.s.tw_title) c.s.tw_title = ch.title || "";
    if (!c.s.tw_category) c.s.tw_category = ch.game_name || "";
    if (!c.s.tw_cat && ch.game_id && c.s.tw_category === ch.game_name) c.s.tw_cat = { id: String(ch.game_id), name: ch.game_name, box: (cats.twitch.find((x) => x.id === String(ch.game_id)) || {}).box || "" };
    if (!c.s.tw_tags) c.s.tw_tags = (ch.tags || []).join(", ");
    c.s.tw_sent = JSON.stringify([ch.title || "", ch.game_name || "", (ch.tags || []).join(", ")]);
    c.save(); c.render();
  } catch (e) { /* offline: the boxes stay as they are */ }
}
/** Send the title, category and tags to Twitch. `quiet`: on going live, and only when something changed. */
async function twSendInfo(c, quiet) {
  if (!twCanManage(c) || twInfo.busy) return;
  const title = String(c.s.tw_title || "").trim().slice(0, 140), category = String(c.s.tw_category || "").trim(), tags = twTags(c.s.tw_tags);
  const now = JSON.stringify([title, category, tags.join(", ")]);
  if (quiet && (now === c.s.tw_sent || !title)) return;
  twInfo = { ...twInfo, busy: true, error: "" };
  if (!quiet) c.render();
  try {
    if (!title) throw new Error(t("Give the stream a title first"));
    const body = { title, tags };
    if (category && c.s.tw_cat && c.s.tw_cat.name === category) body.game_id = c.s.tw_cat.id;
    else if (category) {
      // The category by its exact name, else the first one Twitch finds for the words.
      let g = await twApi(c, "GET", `games?name=${encodeURIComponent(category)}`);
      let hit = g.data.data && g.data.data[0];
      if (!hit) { g = await twApi(c, "GET", `search/categories?first=1&query=${encodeURIComponent(category)}`); hit = g.data.data && g.data.data[0]; }
      if (!hit && g.status !== 200) throw new Error(g.data.message || t("Twitch did not take the change"));
      if (!hit) throw new Error(t("Twitch has no category called {name}", { name: category }));
      body.game_id = hit.id; c.s.tw_category = hit.name; c.s.tw_cat = { id: String(hit.id), name: hit.name, box: hit.box_art_url || "" };
    } else body.game_id = "";
    const r = await twApi(c, "PATCH", `channels?broadcaster_id=${encodeURIComponent(twAccount(c).id)}`, body);
    if (r.status !== 204 && r.status !== 200) throw new Error(r.data.message || t("Twitch did not take the change"));
    c.s.tw_title = title; c.s.tw_tags = tags.join(", ");
    c.s.tw_sent = JSON.stringify([title, c.s.tw_category, tags.join(", ")]);
    twInfo = { ...twInfo, busy: false, done: Date.now() };
    remember(c, "twitch");
    c.save();
  } catch (e) { twInfo = { ...twInfo, busy: false, error: String(e.message || e) }; }
  c.render();
}
/** Start signing in: ask Twitch for a code, open its page, and ask every few seconds whether the user approved. */
async function twConnect(c) {
  twStop(); twError = "";
  try {
    const dev = await twCall(c, { method: "POST", url: "https://id.twitch.tv/oauth2/device", headers: ["Content-Type: application/x-www-form-urlencoded"], body: new URLSearchParams({ client_id: twClient(c), scopes: TWITCH_SCOPE }).toString() });
    if (dev.status !== 200 || !dev.data.device_code) throw new Error(dev.data.message || t("Twitch did not answer"));
    const sign = (twSign = { code: dev.data.user_code, uri: dev.data.verification_uri, timer: 0 });
    const every = Math.max(1, +dev.data.interval || 5) * 1000, until = Date.now() + Math.max(60, +dev.data.expires_in || 900) * 1000;
    const again = () => { sign.timer = setTimeout(ask, every); };
    const ask = async () => {
      if (twSign !== sign) return;
      if (Date.now() > until) { twStop(); twError = t("The code ran out before it was approved. Try again."); return c.render(); }
      try {
        const r = await twToken(c, { scopes: TWITCH_SCOPE, device_code: dev.data.device_code, grant_type: "urn:ietf:params:oauth:grant-type:device_code" });
        if (twSign !== sign) return;
        if (r.status === 200 && r.data.access_token) { await twLoad(c, r.data, true); twStop(); await c.saveNow(); return c.render(); }
        if (/pending|slow_down/i.test(r.data.message || "")) return again();
        throw new Error(r.data.message || t("Twitch refused the sign-in"));
      } catch (e) { if (twSign !== sign) return; twStop(); twError = String(e.message || e); c.render(); }
    };
    again();
    c.render();
    c.open(sign.uri).catch(() => {});
  } catch (e) { twError = String(e.message || e); c.render(); }
}
/** When Glint opens: a fresh token, and the key again in case it was reset on Twitch. A refusal means signing in again. */
async function twRenew(c) {
  const acc = twAccount(c);
  if (!acc || !twClient(c)) return;
  try {
    const r = await twFresh(c);
    if (r.status === 200 && r.data.access_token) { await twLoad(c, r.data); c.save(); }
    else if (r.status === 400 || r.status === 401) { c.s.twitch = { ...acc, refresh: "", access: "", expired: true }; c.save(); }
    else return; // Twitch could not be reached: what is saved stays
    c.render();
  } catch (e) { /* offline: the saved key still works */ }
}
/** Twitch wants every sign-in checked once an hour. One that soon runs out is renewed before a call fails for it. */
let twKeptAt = 0;
async function twKeep(c) {
  if (!twAccount(c)) return;
  twKeptAt = Date.now();
  try {
    const r = await twCall(c, { method: "GET", url: "https://id.twitch.tv/oauth2/validate", headers: [`Authorization: OAuth ${twAccount(c).access}`] });
    if (r.status === 401 || (r.status === 200 && +r.data.expires_in < 3600)) await twRenew(c);
  } catch { /* offline: at the next look */ }
}
/* Twitch has servers in many places. The one that answers first is kept for a week. */
const TW_SERVER_DAYS = 7;
const twServerOf = (c) => (c.s.tw_server && /^rtmps:\/\/[\w.-]+\.live-video\.net\/app$/.test(c.s.tw_server.url) ? c.s.tw_server : null);
let twAsking = false;
async function twPickServer(c, again) {
  const had = twServerOf(c);
  if (twAsking || G.status().running || (!again && had && Date.now() - had.at < TW_SERVER_DAYS * 86400000)) return;
  twAsking = true;
  if (again) c.render();
  try {
    const r = await twCall(c, { method: "GET", url: "https://ingest.twitch.tv/ingests" });
    const all = ((r.status === 200 && r.data.ingests) || []).filter((x) => +x.availability !== 0).map((x) => ({ name: String(x.name || ""), url: String(x.url_template_secure || "").replace(/\/\{stream_key\}$/, "") })).filter((x) => /^rtmps:\/\/[\w.-]+\.live-video\.net\/app$/.test(x.url));
    const ms = all.length ? await c.invoke("plugin_server_times", { hosts: all.map((x) => x.url.split("/")[2]) }) : [];
    const list = all.map((x, i) => ({ ...x, ms: ms[i] })).filter((x) => x.ms != null).sort((a, b) => a.ms - b.ms);
    // Twitch's own choice wins when it is about as near.
    const own = list.find((x) => x.url === SITE.twitch.url), best = own && list[0] && own.ms - list[0].ms <= 10 ? own : list[0];
    if (best) { c.s.tw_server = { url: best.url, name: best.name, ms: best.ms, at: Date.now() }; c.save(); }
  } catch { /* offline: Twitch's own address stays */ } finally { twAsking = false; }
  c.render();
}
const twServerRow = (c) => { const s = twServerOf(c); return c.row(t("Server"), s ? `${s.name}, ${s.ms} ms` : t("Picked by Twitch"), `<button class="btn sm" data-pact="tw-server"${twAsking || G.status().running ? " disabled" : ""}>${twAsking ? t("Testing…") : t("Find the fastest")}</button>`); };
/** Sign-ins, the server and the web pages are ready before Go live is pressed. */
let preparedAt = 0;
function prepare(c) {
  if (G.status().running || Date.now() - preparedAt < 10 * 60000) return;
  preparedAt = Date.now();
  if (wantSites(c).includes("twitch")) { twKeep(c); twPickServer(c); }
  if (wantSites(c).includes("youtube") && ytAccount(c) && !(ytAccount(c).until > Date.now() + 15 * 60000)) ytFresh(c).catch(() => {});
}
function twRows(c) {
  if (!twClient(c)) return "";
  const acc = twAccount(c);
  if (twSign) return c.row(t("Approve Glint on Twitch"), t("Check that twitch.tv shows this code, then press Authorize there"),
    `<code class="st-code">${esc(twSign.code)}</code><button class="btn sm" data-pact="tw-open">${t("Open Twitch")}</button><button class="btn sm" data-pact="tw-cancel">${t("Cancel")}</button>`);
  if (acc) return c.row(t("Twitch account"), t("Signed in as {name}. Glint reads your stream key from Twitch", { name: acc.name }), `<button class="btn sm" data-pact="tw-off">${t("Disconnect")}</button>`);
  const hint = twError ? `${t("Could not sign in:")} ${twError}` : c.s.twitch && c.s.twitch.expired ? t("Twitch asks you to sign in again") : t("Sign in and Glint gets your stream key by itself. Or paste the key below");
  return c.row(t("Twitch account"), hint, `<button class="btn sm primary" data-pact="tw-on">${t("Connect Twitch")}</button>`);
}

/* ---------- YouTube, without a stream key ----------
   The user signs in on google.com/device (Google's device code flow, as with Twitch above) and Glint reads
   the channel's stream key itself. Google wants the OAuth client's secret when a code is turned into
   tokens and when a token is renewed, and a secret cannot live in a plugin: those two calls go to Glint's
   server (server/share, POST /yt/token), which adds it and passes Google's answer back. Everything else
   goes straight to Google with the user's token. Kept in the plugin's settings: the tokens, the channel's
   name and its key.
   YouTube counts every API call against one daily allowance for all of Glint's users: 10,000 units, until
   midnight Pacific time. What a stream costs (developers.google.com/youtube/v3/determine_quota_cost, December 2026):
   going live 2 (3 with a category, 54 with tags), a look at it 1 (60 an hour while Glint is in sight, 12 when it is
   not), a change 2, ending it 1. A look at the chat is 5 (streamList too, and that one ends after 10 seconds), a
   message or a deleted one 20, a ban, a timeout or a moderator 200: see "YouTube" under chat for how those stay small. */
const YT_CLIENT_ID = "1002324857453-dbgq5r5rqdsfrporkkn9cdaj9ttoq4l8.apps.googleusercontent.com"; // Glint's OAuth client (type "TVs and Limited Input devices"). Public. Empty: the Stream page only offers the stream key.
const YT_SCOPE = "https://www.googleapis.com/auth/youtube"; // the channel, its stream key, and the live stream's title
const YT_TOKENS = "https://clips.glintclip.com/yt/token";
const YT_API = "https://www.googleapis.com/youtube/v3/";
const YT_FORM = ["Content-Type: application/x-www-form-urlencoded"];
const ytOn = (c) => typeof c.http === "function" && !!YT_CLIENT_ID;
const ytAccount = (c) => (c.s.youtube && c.s.youtube.refresh ? c.s.youtube : null);
let ytSign = null; // signing in right now: { code, uri, timer }
let ytError = "";
const ytNew = (more = {}) => ({ run: G.status().started, id: "", gone: "", byKey: false, title: "", viewers: null, at: Date.now(), tries: 0, busy: false, error: "", ...more });
/** YouTube in the stream that is on now. `id`: its broadcast. `gone`: the one that YouTube has ended. `byKey`: it gets the video by the stream key, without a broadcast of Glint's. */
let ytLive = { ...ytNew(), run: 0 };
/** The same, also on a page that opened in the middle of the stream. */
function ytHere(c) {
  if (ytLive.run === STARTING && G.status().running) ytLive.run = G.status().started;
  if (ytLive.run !== G.status().started) {
    const on = siteState("youtube");
    ytLive = ytNew(!on ? {} : c.s.yt_open ? { id: c.s.yt_open, at: 0 } : { byKey: true });
    if (!on && destsOf(c).youtube.on) ytLeftOut = G.status().started;
  }
  return ytLive;
}
const ytSettled = (c) => { const x = ytHere(c); return !!(x.id || x.gone || x.byKey); };
const ytOver = (id) => id === "youtube" && G.status().running && ytLive.run === G.status().started && !!ytLive.gone && !ytLive.id;
/** YouTube's broadcast belongs to the stream that is on now, not to one before it. */
const ytUp = (c) => G.status().running && ytLive.run === G.status().started && !!ytLive.id && destsOf(c).youtube.on;
let ytInfo = { busy: false, error: "", done: 0 };

const ytReason = (r) => { const e = r.data && r.data.error; return (e && e.errors && e.errors[0] && e.errors[0].reason) || ""; };
/** The day's allowance is used up. */
const ytSpent = (r) => ["quotaExceeded", "dailyLimitExceeded"].includes(ytReason(r));
/** Why Google or YouTube said no, in their words. */
const ytWhy = (r, fallback) => (ytSpent(r) ? t("Glint's YouTube allowance for today is used up. It is back after midnight Pacific time.") : r.data.error && typeof r.data.error === "object" ? r.data.error.message : r.data.error_description || (typeof r.data.error === "string" ? r.data.error : "")) || fallback;
const ytTokens = (c, fields) => twCall(c, { method: "POST", url: YT_TOKENS, headers: ["Content-Type: application/json"], body: JSON.stringify(fields) });
/* Linked from the YouTube sign-in popup and the connected YouTube row (YouTube API policy III.A). */
const LEGAL = { privacy: "https://glintclip.com/privacy.html", "yt-terms": "https://www.youtube.com/t/terms", "g-privacy": "https://www.google.com/policies/privacy" };
const YT_KEEP_MS = 30 * 86400000; // the longest channel details may sit unrefreshed (YouTube API policy III.E.4)
const ytUntil = (tokens) => Date.now() + (Math.max(120, +tokens.expires_in || 3600) - 60) * 1000;
function ytStop() { if (ytSign) clearTimeout(ytSign.timer); ytSign = null; const pop = document.getElementById("st-pop"); if (pop) pop.remove(); }

/** A fresh access token (Google's last an hour). A refusal means signing in again. */
async function ytFresh(c) {
  const acc = ytAccount(c);
  if (!acc) return false;
  const r = await ytTokens(c, { refresh_token: acc.refresh }), now = ytAccount(c);
  if (!now || now.refresh !== acc.refresh) return false; // disconnected or signed in anew meanwhile
  if (r.status === 200 && r.data.access_token) { c.s.youtube = { ...now, access: r.data.access_token, until: ytUntil(r.data) }; c.save(); return true; }
  // Access was taken back (or ran out): nothing from the channel is kept once Glint may no longer read it.
  if (r.data.error === "invalid_grant") { c.s.youtube = { expired: true }; c.save(); c.render(); }
  return false;
}
/** A call to YouTube's API as the account. A token that ran out is renewed first, or once after a refusal. */
async function ytApi(c, method, path, body) {
  if (!ytAccount(c) || (!(ytAccount(c).until > Date.now()) && !(await ytFresh(c)))) return { status: 401, data: {} };
  if (path.startsWith("liveChat/")) ytUnits(c).used += YT_CHAT_COST(method, path);
  const call = () => twCall(c, { method, url: YT_API + path, headers: [`Authorization: Bearer ${ytAccount(c).access}`, ...(body ? ["Content-Type: application/json"] : [])], body: body ? JSON.stringify(body) : undefined });
  let r = await call();
  if (r.status === 401 && (await ytFresh(c))) r = await call();
  return r;
}
/** Whose account this is and that channel's stream key, into the settings. `pick`: the user just signed in, so YouTube becomes the service. */
async function ytLoad(c, pick) {
  const { refresh } = ytAccount(c);
  const who = await ytApi(c, "GET", "channels?part=snippet&mine=true");
  if (who.status !== 200) throw new Error(ytWhy(who, t("YouTube did not say whose channel this is")));
  const ch = who.data.items && who.data.items[0];
  if (!ch) throw new Error(t("This Google account has no YouTube channel"));
  // The channel's keys: the one YouTube made by itself ("Default stream key") when there is one, else the first that can be used again.
  const got = await ytApi(c, "GET", "liveStreams?part=snippet,cdn,contentDetails&mine=true&maxResults=50");
  const keys = ((got.status === 200 && got.data.items) || []).filter((x) => x.cdn && x.cdn.ingestionType === "rtmp" && x.cdn.ingestionInfo && x.cdn.ingestionInfo.streamName);
  let one = keys.find((x) => /default/i.test((x.snippet && x.snippet.title) || "")) || keys.find((x) => x.contentDetails && x.contentDetails.isReusable) || keys[0];
  // A channel that never streamed has no key yet: Glint makes one, so nothing has to be set up on YouTube first.
  if (!one && got.status === 200) {
    const made = await ytApi(c, "POST", "liveStreams?part=snippet,cdn,contentDetails", { snippet: { title: "Glint" }, cdn: { ingestionType: "rtmp", resolution: "variable", frameRate: "variable" }, contentDetails: { isReusable: true } });
    if (made.status === 200 && made.data.cdn && made.data.cdn.ingestionInfo && made.data.cdn.ingestionInfo.streamName) one = made.data;
  }
  // A list that could not be read says nothing about the key.
  const found = one ? { key: String(one.cdn.ingestionInfo.streamName), stream: one.id, server: String(one.cdn.ingestionInfo.rtmpsIngestionAddress || "") } : got.status === 200 ? { key: "", stream: "", server: "" } : {};
  if (!ytAccount(c) || ytAccount(c).refresh !== refresh) return;
  c.s.youtube = { ...c.s.youtube, id: ch.id, name: (ch.snippet && ch.snippet.title) || ch.id, ...found, read: Date.now() };
  if (pick) destsOf(c).youtube.on = true;
}
/** Start signing in: ask Google for a code, open its page, and ask every few seconds whether the user approved. */
async function ytConnect(c) {
  ytStop(); ytError = "";
  ytPopup(c);
  try {
    // Glint's server first: without it the code could be approved and still lead nowhere.
    const up = await ytTokens(c, {});
    if (!document.getElementById("st-pop")) return;
    if (up.data.error !== "invalid_request") throw new Error(t("YouTube sign-in is not set up on Glint's server yet"));
    const dev = await twCall(c, { method: "POST", url: "https://oauth2.googleapis.com/device/code", headers: YT_FORM, body: new URLSearchParams({ client_id: YT_CLIENT_ID, scope: YT_SCOPE }).toString() });
    if (dev.status !== 200 || !dev.data.device_code) throw new Error(ytWhy(dev, t("Google did not answer")));
    if (!document.getElementById("st-pop")) return; // cancelled while the code was on its way
    const sign = (ytSign = { code: dev.data.user_code, uri: dev.data.verification_url || "https://www.google.com/device", timer: 0 });
    let every = Math.max(1, +dev.data.interval || 5) * 1000;
    const until = Date.now() + Math.max(60, +dev.data.expires_in || 1800) * 1000;
    const again = () => { sign.timer = setTimeout(ask, every); };
    const ask = async () => {
      if (ytSign !== sign) return;
      if (Date.now() > until) { ytStop(); ytError = t("The code ran out before it was approved. Try again."); return c.render(); }
      const before = c.s.youtube;
      try {
        const r = await ytTokens(c, { device_code: dev.data.device_code });
        if (ytSign !== sign) return;
        if (r.status === 200 && r.data.access_token && r.data.refresh_token) {
          c.s.youtube = { access: r.data.access_token, until: ytUntil(r.data), refresh: r.data.refresh_token, id: "", name: "", key: "" };
          await ytLoad(c, true);
          ytStop(); await c.saveNow(); ytEndAll(c).catch(() => {}); return c.render();
        }
        if (r.data.error === "authorization_pending") return again();
        if (r.data.error === "slow_down") { every += 5000; return again(); }
        throw new Error(r.data.error === "access_denied" ? t("The sign-in was declined on Google") : r.data.error === "expired_token" ? t("The code ran out before it was approved. Try again.") : ytWhy(r, t("Google refused the sign-in")));
      } catch (e) { if (ytSign !== sign) return; c.s.youtube = before; ytStop(); ytError = String(e.message || e); c.render(); }
    };
    again();
    c.render();
    ytPopup(c); // the code is here: the popup shows it. The page is opened by its button, not by itself.
  } catch (e) { ytStop(); ytError = String(e.message || e); c.render(); }
}
/* The sign-in's popup: the steps, the code, and a button that opens Google's page. It is up from the
   press on "Connect YouTube" until the sign-in is done, failed or cancelled (ytStop takes it down). */
function ytPopup(c) {
  let el = document.getElementById("st-pop");
  if (!el) {
    el = document.createElement("div");
    el.id = "st-pop"; el.className = "st-pop";
    document.body.append(el);
    el.addEventListener("click", (e) => {
      const act = e.target.closest("[data-yp]") ? e.target.closest("[data-yp]").dataset.yp : e.target === el ? "cancel" : "";
      if (act === "open" && ytSign) c.open(ytSign.uri).catch(c.fail);
      if (act === "copy" && ytSign) (typeof c.copy === "function" ? c.copy(ytSign.code) : navigator.clipboard.writeText(ytSign.code)).then(() => c.flash(t("Code copied"))).catch(c.fail);
      if (act === "cancel") { ytStop(); c.render(); }
      if (LEGAL[act]) c.open(LEGAL[act]).catch(c.fail);
    });
    el.addEventListener("keydown", (e) => { if (e.key === "Escape") { ytStop(); c.render(); } });
  }
  const code = ytSign ? ytSign.code : "";
  el.innerHTML = `<div class="confirm-box st-signin" role="dialog" aria-modal="true" aria-label="${esc(t("Connect YouTube"))}" tabindex="-1">
    <h3>${t("Connect YouTube")}</h3>
    <ol>
      <li>${t("Press <b>Open page in new tab</b> below. Google's sign-in page opens in your browser.")}</li>
      <li>${t("Type in this code:")} ${code ? `<code class="st-code">${esc(code)}</code><button class="btn sm" data-yp="copy">${t("Copy")}</button>` : `<span class="st-wait">${t("Getting a code…")}</span>`}</li>
      <li>${t("Pick your YouTube channel and press <b>Allow</b>.")}</li>
      <li>${t("Come back to Glint. It connects by itself.")}</li>
    </ol>
    <p class="st-legal">${t("Glint uses YouTube API Services. By connecting, you agree to the {terms}. Google's handling of your data is covered by the {google}. See Glint's {privacy} for what it reads and keeps.", { terms: `<button class="st-link" data-yp="yt-terms">${t("YouTube Terms of Service")}</button>`, google: `<button class="st-link" data-yp="g-privacy">${t("Google Privacy Policy")}</button>`, privacy: `<button class="st-link" data-yp="privacy">${t("privacy policy")}</button>` })}</p>
    <div class="confirm-row"><span class="st-wait">${code ? t("Waiting for you to finish on Google…") : ""}</span><button class="btn" data-yp="cancel">${t("Cancel")}</button><button class="btn primary" data-yp="open"${code ? "" : " disabled"}>${t("Open page in new tab")}</button></div>
  </div>`;
  const box = el.firstElementChild;
  if (box && !el.contains(document.activeElement)) box.focus();
}
/** Sign out: Google forgets Glint's permission (as well as it can be told), and so does Glint. */
function ytOff(c) {
  ytStop();
  const acc = c.s.youtube;
  if (acc && (acc.refresh || acc.access)) twCall(c, { method: "POST", url: "https://oauth2.googleapis.com/revoke", headers: YT_FORM, body: new URLSearchParams({ token: acc.refresh || acc.access }).toString() }).catch(() => {});
  c.s.youtube = null;
  ytLive = { ...ytLive, id: "", byKey: !!siteState("youtube"), viewers: null, error: "" };
  c.save(); c.render();
}
/** When Glint opens: a fresh token, and once a day the key again in case it was reset on YouTube. */
async function ytRenew(c) {
  if (!ytAccount(c) || !ytOn(c)) return;
  try {
    // YouTube's rules: channel data kept longer than 30 days must be read again or deleted.
    const { refresh, read = 0 } = ytAccount(c);
    if (!(await ytFresh(c))) {
      if (ytAccount(c) && ytAccount(c).refresh !== refresh) return;
      if (ytAccount(c) && read && Date.now() - read > YT_KEEP_MS) { c.s.youtube = { expired: true }; c.save(); c.render(); }
      return;
    }
    if (Date.now() - read < 86400000) return;
    await ytLoad(c, false);
    c.save(); c.render();
  } catch (e) { /* offline: the saved key still works */ }
}
function ytRows(c) {
  if (!ytOn(c)) return "";
  const acc = ytAccount(c);
  if (ytSign) return c.row(t("Approve Glint on Google"), t("Enter this code on {page}, then pick your YouTube channel", { page: esc(ytSign.uri.replace(/^https:\/\/(www\.)?/, "")) }),
    `<code class="st-code">${esc(ytSign.code)}</code><button class="btn sm" data-pact="yt-open">${t("Open page in new tab")}</button><button class="btn sm" data-pact="yt-cancel">${t("Cancel")}</button>`);
  if (acc) return c.row(t("YouTube account"), acc.key ? t("Signed in as: {name}", { name: esc(acc.name) }) : t("Signed in as {name}. Live streaming is not switched on for this channel: switch it on in YouTube Studio (it can take a day), then connect again. Or paste a stream key below", { name: esc(acc.name) }),
    `<button class="btn sm" data-pact="yt-privacy">${t("Privacy policy")}</button><button class="btn sm" data-pact="yt-off">${t("Disconnect")}</button>`);
  const hint = ytError ? `${t("Could not sign in:")} ${esc(ytError)}` : c.s.youtube && c.s.youtube.expired ? t("YouTube asks you to sign in again") : t("Sign in and Glint gets your stream key by itself. Or paste the key below");
  return c.row(t("YouTube account"), hint, `<button class="btn sm primary" data-pact="yt-on">${t("Connect YouTube")}</button>`);
}

/* The live stream on YouTube: whether it is up, how many are watching, its title. YouTube starts a
   broadcast by itself when the stream arrives on the channel's key; Glint finds it (asking every 20
   seconds for the first two minutes) and from then on reads it once a minute, or every five while nobody sees it. */
const inView = () => studioDocs().some((d) => d.visibilityState !== "hidden");
const ytEvery = (x) => (x.spent ? 600000 : !x.id && !x.gone && x.tries < 6 ? 20000 : x.began === false || inView() ? 60000 : 300000);
async function ytWatch(c) {
  if (!G.status().running || !liveSites().includes("youtube") || !ytAccount(c) || !ytOn(c)) return;
  const mine = ytHere(c);
  if (ytNoted !== (ytNoted = ytNote(c))) c.render();
  if (mine.busy || Date.now() - mine.at < ytEvery(mine)) return;
  mine.busy = true; mine.at = Date.now();
  try {
    if (!mine.id) {
      mine.tries++;
      const r = await ytApi(c, "GET", "liveBroadcasts?part=snippet,status&broadcastStatus=active&broadcastType=all&maxResults=5");
      const b = r.status === 200 && (r.data.items || []).find((x) => x.id !== mine.gone);
      mine.error = r.status === 200 || r.status === 401 ? "" : ytWhy(r, ""); mine.spent = ytSpent(r);
      if (b) {
        mine.id = b.id; mine.gone = ""; mine.began = true; mine.title = (b.snippet && b.snippet.title) || ""; mine.chat = (b.snippet && b.snippet.liveChatId) || mine.chat || "";
        // The title box follows YouTube while it is empty; a title typed in it goes to YouTube.
        if (!String(c.s.yt_title || "").trim()) { c.s.yt_title = mine.title; if (!String(c.s.yt_desc || "").trim()) c.s.yt_desc = (b.snippet && b.snippet.description) || ""; c.save(); if (ytLive === mine) c.render(); }
        if (ytLive === mine) ytSendInfo(c, true);
      }
    } else {
      const r = await ytApi(c, "GET", `videos?part=snippet,liveStreamingDetails&id=${encodeURIComponent(mine.id)}`);
      mine.spent = ytSpent(r);
      if (r.status === 200) {
        const v = r.data.items && r.data.items[0], d = (v && v.liveStreamingDetails) || {};
        mine.error = "";
        if (!v && !mine.missing) mine.missing = true; // one empty answer is no end yet
        else if (!v || d.actualEndTime) { Object.assign(mine, { gone: mine.id, id: "", viewers: null, tries: 6 }); c.flash(t("YouTube has ended this stream."), true); }
        else { mine.missing = false; mine.began = !!d.actualStartTime || d.concurrentViewers != null; mine.viewers = d.concurrentViewers == null ? null : Math.max(0, +d.concurrentViewers || 0); mine.title = (v.snippet && v.snippet.title) || mine.title; mine.chat = d.activeLiveChatId || mine.chat || ""; }
      } else if (r.status !== 401) mine.error = ytWhy(r, "");
    }
  } catch (e) { /* offline: asked again next time */ }
  mine.busy = false;
  if (ytLive !== mine) return;
  const el = document.querySelector(".st-yt");
  if (el) el.outerHTML = ytLiveHtml(c);
  if (ytNoted !== (ytNoted = ytNote(c))) c.render(); else c.chrome();
}
const ytWatching = () => (G.status().running && ytLive.id && ytLive.viewers != null ? t("{n} watching", { n: ytLive.viewers }) : "");
/** The Stream page's line while live on YouTube. */
function ytLiveHtml(c) {
  if (!G.status().running || !liveSites().includes("youtube") || !ytAccount(c) || !ytOn(c)) return "";
  if (ytLive.run === G.status().started && ytLive.id && ytLive.began !== false && !ytLive.error) return `<div class="note st-yt"><b>${t("Live on YouTube.")}</b> ${[ytWatching(), esc(ytLive.title)].filter(Boolean).join(" · ")}</div>`;
  if (ytLive.run === G.status().started && ytLive.error) return `<div class="note st-yt">${t("YouTube did not say how the stream is doing:")} ${esc(ytLive.error)}</div>`;
  return `<div class="note st-yt">${t("Waiting for YouTube to show the stream…")}</div>`;
}
let ytNoted = "";
const YT_BEGINS_MS = 90000; // by then a broadcast has begun, or it does not
const studioBtn = (id) => `<button class="btn sm" data-pact="yt-studio" data-id="${esc(id)}">${t("Open YouTube Studio")}</button>`;
/** What the player has to know, or do, about the broadcast. */
function ytNote(c) {
  const st = siteState("youtube"), here = G.status().running && ytLive.run === G.status().started && destsOf(c).youtube.on;
  const note = (text, buttons) => `<div class="note bad st-protect"><span><b>${esc(text)}</b></span><span class="st-ended-links">${buttons}</span></div>`;
  if (here && ytLive.gone && !ytLive.id) return note(t("YouTube has ended this stream."), ytMakes(c) ? `<button class="btn sm" data-pact="yt-new"${ytMaking ? " disabled" : ""}>${t("Start a new one")}</button>` : "");
  if (here && ytLive.id && ytLive.began === false && st && st.state === "live" && Date.now() - st.started > YT_BEGINS_MS) return note(t("YouTube has not started this stream yet."), studioBtn(ytLive.id));
  if (ytStuck && ytEnds(c).length) return note(`${t("YouTube still shows your stream as open.")} ${ytAccount(c) ? t("Glint tries again every 10 minutes.") : t("End it in YouTube Studio.")}`, `${studioBtn(ytEnds(c)[0])}<button class="btn sm" data-pact="yt-ended">${t("It has ended")}</button>`);
  return "";
}
/* The stream's title, description and who can see it. With an account, Glint makes the broadcast on
   YouTube itself when you go live (so it is private or unlisted from its first second, not after),
   ties it to the channel's key and lets YouTube start and end it with the stream. A stream that Glint
   did not make (started by the keybind while the window was closed) is found a little later and
   brought in line. */
const YT_SEE = ["public", "unlisted", "private"];
const ytWant = (c) => ({ title: String(c.s.yt_title || "").replace(/[<>]/g, "").trim().slice(0, 100), desc: String(c.s.yt_desc || "").replace(/[<>]/g, "").trim().slice(0, 5000), see: YT_SEE.includes(c.s.yt_privacy) ? c.s.yt_privacy : "public", cat: String(c.s.yt_cat || "") });
const ytSentKey = (w) => JSON.stringify([w.title, w.desc, w.see, w.cat || ""]);
const ytNone = (e) => ({ status: 0, data: {}, why: String(e.message || e) });
/** YouTube's reason as an error. `unreached`: it is about getting through to YouTube, not about this channel. */
function ytNo(c, r) {
  const busy = ["rateLimitExceeded", "userRateLimitExceeded", "userRequestsExceedRateLimit"].includes(ytReason(r));
  return Object.assign(new Error(ytWhy(r, r.why || t("YouTube did not answer"))), { unreached: !!ytAccount(c) && (ytSpent(r) || busy || !r.status || r.status === 401 || r.status === 429 || r.status >= 500) });
}
/** YouTube takes the video by the stream key alone, but then the title and who can watch are YouTube's: only the player can say yes to that. */
async function ytByKey(c, e) {
  if (!e.unreached || !inSight() || typeof c.confirm !== "function") return false;
  const why = `${t("YouTube did not set up the stream:")} ${e.message}`.replace(/([^.!?])$/, "$1.");
  return (await c.confirm({ title: t("Go live with your stream key?"), text: `${why} ${t("Your stream key still works. The title and who can watch are then the ones set on YouTube.")}`, ok: t("Go live"), cancel: t("Leave YouTube out") })) === "yes";
}
/** Make the broadcast for the stream that is about to start: its id. Throws with YouTube's reason. */
async function ytCreate(c) {
  const acc = ytAccount(c), w = ytWant(c);
  const title = w.title || t("{name} live", { name: acc.name });
  const made = await ytApi(c, "POST", "liveBroadcasts?part=snippet,status,contentDetails", { snippet: { title, description: w.desc, scheduledStartTime: new Date().toISOString() }, status: { privacyStatus: w.see }, contentDetails: { enableAutoStart: true, enableAutoStop: false } }).catch(ytNone);
  if (made.status !== 200 || !made.data.id) throw ytNo(c, made);
  ytPutAway(c);
  c.s.yt_open = made.data.id; c.save();
  const tied = await ytApi(c, "POST", `liveBroadcasts/bind?part=id&id=${encodeURIComponent(made.data.id)}&streamId=${encodeURIComponent(acc.stream)}`).catch(ytNone);
  if (tied.status !== 200) { if (tied.status) ytDrop(c, made.data.id); else ytFinish(c).catch(() => {}); throw ytNo(c, tied); }
  c.s.yt_sent = ytSentKey({ ...w, title, cat: "" }); c.s.yt_tags_sent = "";
  c.save();
  return { id: made.data.id, title, chat: (made.data.snippet && made.data.snippet.liveChatId) || "" };
}
/** A broadcast that was made and then not used. */
const ytDrop = (c, id) => { if (c.s.yt_open === id) { c.s.yt_open = ""; c.save(); } ytApi(c, "DELETE", `liveBroadcasts?id=${encodeURIComponent(id)}`).catch(() => {}); };
const ytEnds = (c) => (Array.isArray(c.s.yt_ends) ? c.s.yt_ends : (c.s.yt_ends = []));
/** The broadcast Glint made last is one to end. */
function ytPutAway(c) { if (c.s.yt_open && !ytEnds(c).includes(c.s.yt_open)) ytEnds(c).push(c.s.yt_open); c.s.yt_open = ""; }
let ytFinishing = false, ytStuck = false, ytEndTimer = 0;
const YT_END_AGAIN_MS = 10 * 60000;
/** Ends the broadcast Glint made. YouTube does not end it when the connection breaks, so that a drop never does: Glint has to, also one that an earlier run left open. */
async function ytFinish(c) {
  if (c.s.yt_open) { if (ytLive.id === c.s.yt_open) ytLive = { ...ytLive, id: "", tries: 0 }; ytPutAway(c); c.save(); }
  await ytEndAll(c);
}
/** For as long as one is open: a few tries at once, then one every ten minutes. */
async function ytEndAll(c) {
  if (ytFinishing || !ytEnds(c).length) return;
  clearTimeout(ytEndTimer);
  const stuck = () => { if (!ytStuck && ytEnds(c).length) { ytStuck = true; c.flash(t("YouTube still shows your stream as open."), true); c.render(); } };
  if (!ytAccount(c)) return stuck();
  ytFinishing = true;
  const tries = ytStuck ? 1 : 8;
  try {
    for (let i = 0; i < tries && ytEnds(c).length && ytAccount(c); i++) {
      if (i) await new Promise((next) => setTimeout(next, Math.min(60, 3 * 2 ** i) * 1000));
      for (const id of [...ytEnds(c)]) if (await ytEnd(c, id)) { c.s.yt_ends = ytEnds(c).filter((x) => x !== id); c.save(); }
      if (i === 1) stuck();
    }
  } finally { ytFinishing = false; }
  if (ytEnds(c).length) { stuck(); ytEndTimer = setTimeout(() => ytEndAll(c), YT_END_AGAIN_MS); }
  else if (ytStuck) { ytStuck = false; c.render(); }
}
/** True once it is over, or never began. */
async function ytEnd(c, id) {
  const at = encodeURIComponent(id), none = () => ({ status: 0, data: {} });
  const r = await ytApi(c, "POST", `liveBroadcasts/transition?part=id&broadcastStatus=complete&id=${at}`).catch(none);
  if (r.status === 200) return true;
  if (r.status < 400 || r.status >= 500 || r.status === 401) return false;
  const now = await ytApi(c, "GET", `liveBroadcasts?part=status&id=${at}`).catch(none);
  if (now.status !== 200) return false;
  const one = (now.data.items || [])[0], state = one && one.status && one.status.lifeCycleStatus;
  if (state === "created" || state === "ready") ytDrop(c, id);
  return !state || ["complete", "revoked", "created", "ready"].includes(state);
}
/** Send the title, description and visibility to the live stream. `quiet`: when a stream is found, and only when something differs. */
async function ytSendInfo(c, quiet) {
  const w = ytWant(c), id = ytLive.id, typed = w.title;
  if (ytInfo.busy || !ytAccount(c) || !ytUp(c)) return;
  if (quiet && !typed) w.title = ytLive.title;
  const tags = tagList(c, "youtube"), newTags = tags.join() !== (c.s.yt_tags_sent || "");
  if (quiet && (!w.title || (ytSentKey(w) === c.s.yt_sent && !newTags))) return;
  ytInfo = { ...ytInfo, busy: true, error: "" };
  if (!quiet) c.render();
  try {
    if (!w.title) throw new Error(t("Give the stream a title first"));
    // YouTube replaces these parts whole, so what it has now is sent back with the changes.
    const cur = await ytApi(c, "GET", `liveBroadcasts?part=snippet,status&id=${encodeURIComponent(id)}`);
    const it = cur.data.items && cur.data.items[0], sn = it && it.snippet;
    if (cur.status !== 200 || !sn) throw new Error(ytWhy(cur, t("YouTube did not take the change")));
    const snippet = { title: w.title, description: w.desc, scheduledStartTime: sn.scheduledStartTime || sn.actualStartTime || new Date().toISOString() };
    if (sn.scheduledEndTime) snippet.scheduledEndTime = sn.scheduledEndTime;
    if (w.cat) snippet.categoryId = w.cat;
    const st = { privacyStatus: w.see };
    if (it.status && typeof it.status.selfDeclaredMadeForKids === "boolean") st.selfDeclaredMadeForKids = it.status.selfDeclaredMadeForKids;
    const r = await ytApi(c, "PUT", "liveBroadcasts?part=snippet,status", { id, snippet, status: st });
    if (r.status !== 200) throw new Error(ytWhy(r, t("YouTube did not take the change")));
    c.s.yt_title = typed; c.s.yt_desc = w.desc; c.s.yt_privacy = w.see; c.s.yt_sent = ytSentKey(w); ytLive.title = w.title;
    if (newTags) await ytTags(c, id, tags, w);
    remember(c, "youtube");
    ytInfo = { busy: false, error: "", done: Date.now() };
    c.save();
  } catch (e) { ytInfo = { ...ytInfo, busy: false, error: String(e.message || e) }; }
  c.render();
}
/** The tags are on the video, not on the broadcast, and a change replaces the video's texts whole: 51 units. */
async function ytTags(c, id, tags, w) {
  const cur = await ytApi(c, "GET", `videos?part=snippet&id=${encodeURIComponent(id)}`), sn = cur.data.items && cur.data.items[0] && cur.data.items[0].snippet;
  if (cur.status !== 200 || !sn) throw new Error(ytWhy(cur, t("YouTube did not take the tags")));
  // The texts are the ones just sent: YouTube may still answer with those from before.
  const snippet = { title: w.title, description: w.desc, categoryId: w.cat || sn.categoryId, tags };
  for (const k of ["defaultLanguage", "defaultAudioLanguage"]) if (sn[k]) snippet[k] = sn[k];
  const r = await ytApi(c, "PUT", "videos?part=snippet", { id, snippet });
  if (r.status !== 200) throw new Error(ytWhy(r, t("YouTube did not take the tags")));
  c.s.yt_tags_sent = tags.join();
}

/* ---------- Kick ----------
   Streaming needs only the Stream URL and key from the Kick dashboard (Kick's API does not hand out the
   key). Signing in (Kick's OAuth with PKCE) lets Glint send chat messages, moderate and set the title and
   category. Kick wants its app's secret when a code is turned into tokens and when a token is renewed:
   those two calls go to Glint's server (server/share, /kick/*), which also catches the browser's return
   from Kick's page, as with YouTube. Reading the chat needs no sign-in: Kick's chat is a public Pusher
   feed (the one kick.com itself uses; it is not part of Kick's official API, so it can change). */
const KICK_CLIENT_ID = "01M9PVTK1FW62MRWRND64RSN27"; // Glint's app at kick.com/settings/developer. Empty: no Kick sign-in, the key and channel name only.
const KICK_SCOPE = "user:read channel:read channel:write chat:write moderation:ban moderation:chat_message:manage";
const KICK_SERVER = "https://clips.glintclip.com/kick";
const KICK_API = "https://api.kick.com/public/v1/", KICK_V2 = "https://api.kick.com/public/v2/";
const kickOn = (c) => typeof c.http === "function" && !!KICK_CLIENT_ID;
const kickAccount = (c) => (kickOn(c) && c.s.kick && c.s.kick.refresh ? c.s.kick : null);
let kickSign = null; // signing in right now: { state, verifier, timer, uri }
let kickError = "";
let kickInfo = { busy: false, error: "", done: 0 };
const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const randomText = (n) => b64url(crypto.getRandomValues(new Uint8Array(n)));
const kickServer = (c, path, body) => twCall(c, { method: "POST", url: `${KICK_SERVER}/${path}`, headers: ["Content-Type: application/json"], body: JSON.stringify(body) });
const kickUntil = (tokens) => Date.now() + (Math.max(120, +tokens.expires_in || 3600) - 60) * 1000;
let kickFreshing = null;
/** A token that works: renewed through Glint's server once it runs out. False when Kick wants a new sign-in. */
async function kickFresh(c) {
  const acc = kickAccount(c);
  if (!acc) return false;
  if (acc.access && Date.now() < (+acc.until || 0)) return true;
  return (kickFreshing ||= kickRenew(c, acc).finally(() => { kickFreshing = null; }));
}
async function kickRenew(c, acc) {
  const r = await kickServer(c, "token", { refresh_token: acc.refresh }), now = kickAccount(c);
  if (!now && r.data.access_token) kickRevoke(c, r.data.access_token);
  if (!now || now.refresh !== acc.refresh) return false; // disconnected or signed in anew meanwhile
  if (r.status === 200 && r.data.access_token) { c.s.kick = { ...now, access: r.data.access_token, refresh: r.data.refresh_token || acc.refresh, until: kickUntil(r.data) }; await c.saveNow().catch(() => {}); return true; }
  // These two are about Glint's own sign-in at Kick, not about the player's.
  const ours = ["invalid_client", "unauthorized_client"].includes(r.data.error);
  if (!ours && (r.status === 400 || r.status === 401)) { c.s.kick = { ...now, refresh: "", access: "", expired: true }; c.save(); c.render(); }
  return false;
}
async function kickApi(c, method, path, body) {
  if (!(await kickFresh(c))) return { status: 401, data: { message: t("Sign in to Kick again") } };
  return twCall(c, { method, url: path.startsWith("https://") ? path : KICK_API + path, headers: [`Authorization: Bearer ${c.s.kick.access}`, "Accept: application/json", ...(body ? ["Content-Type: application/json"] : [])], body: body ? JSON.stringify(body) : undefined });
}
const kickWhy = (r, fallback) => (r.data && (r.data.message || r.data.error_description || r.data.error)) || fallback;
/** The account's name and channel, after signing in. */
async function kickLoad(c) {
  const who = await kickApi(c, "GET", "users");
  const user = who.data && who.data.data && who.data.data[0];
  if (who.status !== 200 || !user) throw new Error(kickWhy(who, t("Kick did not say whose account this is")));
  const ch = await kickApi(c, "GET", "channels");
  const chan = ch.data && ch.data.data && ch.data.data[0];
  c.s.kick = { ...c.s.kick, id: String(user.user_id || (chan && chan.broadcaster_user_id) || ""), name: user.name || (chan && chan.slug) || "", slug: (chan && chan.slug) || "" };
  const d = destsOf(c);
  d.kick.on = true;
  if (c.s.kick.slug) d.kick.channel = c.s.kick.slug;
  if (chan && !String(c.s.kk_title || "").trim()) { c.s.kk_title = chan.stream_title || ""; c.s.kk_category = (chan.category && chan.category.name) || ""; }
  if (chan && !tagList(c, "kick").length) { c.s.kk_tags = ((chan.stream && chan.stream.custom_tags) || []).join(", "); c.s.kk_tags_sent = tagList(c, "kick").join(", "); }
}
/** Sign in: Kick's page in the browser, which comes back to Glint's server; Glint asks the server for the code. */
async function kickConnect(c) {
  kickStop(); kickError = "";
  try {
    const verifier = randomText(48), state = randomText(24);
    const challenge = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
    const q = new URLSearchParams({ response_type: "code", client_id: KICK_CLIENT_ID, redirect_uri: `${KICK_SERVER}/back`, scope: KICK_SCOPE, code_challenge: challenge, code_challenge_method: "S256", state });
    const sign = (kickSign = { state, verifier, timer: 0, uri: `https://id.kick.com/oauth/authorize?${q}` });
    const until = Date.now() + 10 * 60000;
    const ask = async () => {
      if (kickSign !== sign) return;
      if (Date.now() > until) { kickStop(); kickError = t("The sign-in ran out before it was approved. Try again."); return c.render(); }
      try {
        const r = await kickServer(c, "token", { state, code_verifier: verifier });
        if (kickSign !== sign) return;
        if (r.status === 200 && r.data.access_token) {
          c.s.kick = { access: r.data.access_token, refresh: r.data.refresh_token, until: kickUntil(r.data), scope: r.data.scope || KICK_SCOPE };
          await kickLoad(c); kickStop(); await c.saveNow(); chatRestart(c); return c.render();
        }
        if (r.status === 202 || (r.data && r.data.pending)) { sign.timer = setTimeout(ask, 2000); return; }
        throw new Error(kickWhy(r, t("Kick refused the sign-in")));
      } catch (e) { if (kickSign !== sign) return; kickStop(); kickError = String(e.message || e); c.render(); }
    };
    sign.timer = setTimeout(ask, 3000);
    c.render();
    c.open(sign.uri).catch(() => {});
  } catch (e) { kickError = String(e.message || e); c.render(); }
}
function kickStop() { if (kickSign) clearTimeout(kickSign.timer); kickSign = null; }
const kickRevoke = (c, token) => { twCall(c, { method: "POST", url: `https://id.kick.com/oauth/revoke?${new URLSearchParams({ token, token_hint_type: "access_token" })}` }).catch(() => {}); };
function kickOff(c) {
  kickStop();
  const acc = c.s.kick;
  if (acc && acc.access) kickRevoke(c, acc.access);
  c.s.kick = null; c.s.kk_tags_sent = "";
  c.save(); chatRestart(c); c.render();
}
function kickRows(c) {
  if (!kickOn(c)) return "";
  const acc = kickAccount(c);
  if (kickSign) return c.row(t("Approve Glint on Kick"), t("Press Allow on kick.com, then come back"), `<button class="btn sm" data-pact="kk-open">${t("Open Kick")}</button><button class="btn sm" data-pact="kk-cancel">${t("Cancel")}</button>`);
  if (acc) return c.row(t("Kick account"), t("Signed in as: {name}", { name: esc(acc.name || acc.slug || "") }), `<button class="btn sm" data-pact="kk-off">${t("Disconnect")}</button>`);
  const hint = kickError ? `${t("Could not sign in:")} ${esc(kickError)}` : c.s.kick && c.s.kick.expired ? t("Kick asks you to sign in again") : t("Sign in to send chat messages, moderate, and set the title from Glint");
  return c.row(t("Kick account"), hint, `<button class="btn sm primary" data-pact="kk-on">${t("Connect Kick")}</button>`);
}
async function kickSendInfo(c) {
  const acc = kickAccount(c);
  if (!acc || kickInfo.busy) return;
  kickInfo = { ...kickInfo, busy: true, error: "" };
  c.render();
  try {
    const title = String(c.s.kk_title || "").trim().slice(0, 140), cat = String(c.s.kk_category || "").trim();
    if (!title) throw new Error(t("Give the stream a title first"));
    const body = { stream_title: title }, tags = tagList(c, "kick");
    // Only when they were changed here: the channel's own may be newer, or never read.
    if (tags.join(", ") !== (c.s.kk_tags_sent || "")) body.custom_tags = tags;
    if (cat) {
      if (!(c.s.kk_cat && c.s.kk_cat.name === cat)) {
        const pick = [...cats.kick, ...(await catsAsk(c, "kick", cat))].find((x) => x.plain === plainName(cat));
        if (!pick) throw new Error(t("Kick has no category called {name}", { name: cat }));
        c.s.kk_cat = { id: pick.id, name: pick.name, box: pick.box }; c.s.kk_category = pick.name;
      }
      body.category_id = +c.s.kk_cat.id;
    }
    const r = await kickApi(c, "PATCH", "channels", body);
    if (r.status < 200 || r.status >= 300) throw new Error(kickWhy(r, String(r.status)));
    c.s.kk_tags_sent = tags.join(", ");
    kickInfo = { busy: false, error: "", done: Date.now() };
    remember(c, "kick"); c.save();
  } catch (e) { kickInfo = { ...kickInfo, busy: false, error: String(e.message || e) }; }
  c.render();
}
/* ---------- title, category and tags ----------
   One set of fields for every site, in the menus on the preview and in the settings. */
const GAME_SHOTS = { ow: ["overwatch"], ow2: ["overwatch 2", "overwatch"], cs: ["counter strike"], cs2: ["counter strike 2", "counter strike"], csgo: ["counter strike"], gta: ["grand theft auto"], gta5: ["grand theft auto v"], gtav: ["grand theft auto v"], gta6: ["grand theft auto vi"], lol: ["league of legends"], tft: ["teamfight tactics"], wow: ["world of warcraft"], cod: ["call of duty"], r6: ["tom clancy s rainbow six siege", "rainbow six"], rl: ["rocket league"], mc: ["minecraft"], val: ["valorant"], valo: ["valorant"], fn: ["fortnite"], dbd: ["dead by daylight"], bg3: ["baldur s gate 3"], poe: ["path of exile"], poe2: ["path of exile 2"], eft: ["escape from tarkov"], ff14: ["final fantasy xiv"], ffxiv: ["final fantasy xiv"], d4: ["diablo iv"], osrs: ["old school runescape"], rdr2: ["red dead redemption 2"], jc: ["just chatting"], hs: ["hearthstone"], sf6: ["street fighter 6"], fc: ["ea sports fc"], fifa: ["ea sports fc", "fifa"], thefinals: ["the finals"], mhw: ["monster hunter wilds", "monster hunter world"] };
const ROMAN = { ii: "2", iii: "3", iv: "4", v: "5", vi: "6", vii: "7", viii: "8", ix: "9", xiv: "14", xvi: "16" };
/** A name as it is compared: small letters, no accents or signs, "V" as "5". */
const plainName = (s) => String(s || "").toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").replace(/['’™®]/g, " ").replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").map((w) => ROMAN[w] || w).join(" ");
const catEntry = ([id, name, box]) => { const plain = plainName(name); return { id: String(id), name, box: box || "", plain, tight: plain.replace(/ /g, ""), first: plain.split(" ").map((w) => (/^\d+$/.test(w) ? w : w[0])).join("") }; };
/** How many typing mistakes lie between `q` and the best beginning of a part of `n`. */
function mistakes(q, n, most) {
  let best = most + 1;
  for (let at = 0; at >= 0 && best > 0; at = n.indexOf(" ", at) + 1 || -1) {
    const part = n.slice(at, at + q.length + most);
    // The first letter is rarely wrong, and at most swapped with the second.
    if (part[0] !== q[0] && part[1] !== q[0] && part[0] !== q[1]) continue;
    let before = null, row = Array.from({ length: part.length + 1 }, (_, j) => j);
    for (let i = 1; i <= q.length; i++) {
      const next = [i];
      for (let j = 1; j <= part.length; j++) {
        next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (q[i - 1] === part[j - 1] ? 0 : 1));
        if (before && i > 1 && j > 1 && q[i - 1] === part[j - 2] && q[i - 2] === part[j - 1]) next[j] = Math.min(next[j], before[j - 2] + 1);
      }
      before = row; row = next;
    }
    best = Math.min(best, ...row);
  }
  return best;
}
/** The categories that fit what was typed, the best first and the popular before the others. */
function catFind(list, text, most = 24) {
  const q = plainName(text), tight = q.replace(/ /g, "");
  if (!q) return list.slice(0, most);
  const meant = (GAME_SHOTS[tight] || []).map(plainName), hits = [];
  const rank = (x) => {
    const m = meant.findIndex((a) => x.plain.startsWith(a));
    if (x.plain === q) return 0;
    if (m >= 0) return 1 + m / 10;
    if (x.plain.startsWith(q)) return 2;
    if (x.tight.startsWith(tight) || ` ${x.plain}`.includes(` ${q}`)) return 3;
    if (tight.length > 1 && x.first.startsWith(tight)) return 4;
    if (q.split(" ").every((w) => ` ${x.plain}`.includes(` ${w}`))) return 4;
    return q.length > 2 && x.plain.includes(q) ? 5 : -1;
  };
  list.forEach((x, i) => { const r = rank(x); if (r >= 0) hits.push([r, i, x]); });
  if (hits.length < 5 && q.length > 3) {
    const may = q.length > 7 ? 2 : 1, had = new Set(hits.map((h) => h[2]));
    list.forEach((x, i) => { if (had.has(x)) return; const n = mistakes(q, x.plain, may); if (n <= may) hits.push([6 + n, i, x]); });
  }
  return hits.sort((a, b) => a[0] - b[0] || a[1] - b[1]).slice(0, most).map((h) => h[2]);
}

/* The popular categories, kept on this PC and renewed once a day: from Glint's server, or with the user's own sign-in when that has none. */
const CATS_URL = "https://clips.glintclip.com/stream/categories", CATS_KEY = "glint.stream.categories", CATS_DAY = 24 * 3600000;
const cats = { twitch: [], kick: [] }, catsAt = { twitch: 0, kick: 0 };
const catsTried = { twitch: 0, kick: 0 };
let catsRead = false, catsBusy = false;
function catsTake(site, rows, at) { if (Array.isArray(rows) && rows.length) { cats[site] = rows.map(catEntry); catsAt[site] = at; } }
function catsKeep() {
  const rows = (site) => cats[site].map((x) => [x.id, x.name, x.box]);
  try { localStorage.setItem(CATS_KEY, JSON.stringify({ at: catsAt, twitch: rows("twitch"), kick: rows("kick") })); } catch { /* a full store: asked again next time */ }
}
async function catsLoad(c) {
  if (!catsRead) {
    catsRead = true;
    try { const had = JSON.parse(localStorage.getItem(CATS_KEY) || "null"); if (had) for (const s of ["twitch", "kick"]) catsTake(s, had[s], (had.at || {})[s] || 0); } catch { /* unreadable: loaded anew */ }
  }
  const old = (s) => !!accountOf(c, s) && Date.now() - catsAt[s] > CATS_DAY, due = ["twitch", "kick"].filter((s) => old(s) && Date.now() - catsTried[s] > 60000);
  if (catsBusy || !due.length || typeof c.http !== "function") return;
  catsBusy = true;
  for (const s of due) catsTried[s] = Date.now();
  try {
    const r = await twCall(c, { method: "GET", url: CATS_URL }).catch(() => ({ status: 0, data: {} }));
    if (r.status === 200) for (const s of ["twitch", "kick"]) catsTake(s, r.data[s], Date.now());
    if (old("twitch")) {
      const rows = [];
      let after = "";
      for (let i = 0; i < 5; i++) {
        const p = await twApi(c, "GET", `games/top?first=100${after && `&after=${encodeURIComponent(after)}`}`);
        if (p.status !== 200) break;
        rows.push(...(p.data.data || []).map((g) => [g.id, g.name, g.box_art_url]));
        after = (p.data.pagination && p.data.pagination.cursor) || "";
        if (!after) break;
      }
      catsTake("twitch", rows, Date.now());
    }
    if (old("kick")) {
      const p = await kickApi(c, "GET", `${KICK_V2}categories?limit=1000`);
      // Kick does not say which are popular. Twitch's order is close.
      const place = new Map(cats.twitch.map((x, i) => [x.plain, i])), at = (name) => place.get(plainName(name)) ?? 1e6;
      if (p.status === 200) catsTake("kick", (p.data.data || []).map((g) => [g.id, g.name, g.thumbnail]).sort((a, b) => at(a[1]) - at(b[1])), Date.now());
    }
    catsKeep();
  } catch { /* tried again later */ } finally { catsBusy = false; }
  if (catOpen) catDraw();
}
async function catsAsk(c, site, text) {
  if (site === "twitch") {
    if (!twAccount(c)) return [];
    const r = await twApi(c, "GET", `search/categories?first=20&query=${encodeURIComponent(text)}`);
    if (r.status !== 200) throw new Error(r.data.message || String(r.status));
    return (r.data.data || []).map((g) => catEntry([g.id, g.name, g.box_art_url]));
  }
  // Kick wants at least three letters.
  if (!kickAccount(c) || text.length < 3) return [];
  const r = await kickApi(c, "GET", `${KICK_V2}categories?limit=20&name=${encodeURIComponent(text)}`);
  if (r.status !== 200) throw new Error(kickWhy(r, String(r.status)));
  return (r.data.data || []).map((g) => catEntry([g.id, g.name, g.thumbnail]));
}

const INFO = {
  twitch: { title: "tw_title", tags: "tw_tags", cat: "tw_cat", most: 140, tag: { n: 10, len: 25, bad: /[^\p{L}\p{N}]/gu } },
  kick: { title: "kk_title", tags: "kk_tags", cat: "kk_cat", most: 140, tag: { n: 10, len: 50, bad: /[,]/g } },
  youtube: { title: "yt_title", tags: "yt_tags", cat: "yt_cat", most: 100, tag: { n: 0, len: 100, all: 500, bad: /[<>,]/g } },
};
const infoOf = (id) => (id === "twitch" ? twInfo : id === "kick" ? kickInfo : ytInfo);
const accountOf = (c, id) => (id === "twitch" ? twAccount(c) : id === "kick" ? kickAccount(c) : id === "youtube" && ytOn(c) ? ytAccount(c) : null);
const canEdit = (c, id) => (id === "twitch" ? twCanManage(c) : !!INFO[id] && !!accountOf(c, id));
const tagList = (c, id) => String(c.s[INFO[id].tags] || "").split(",").map((x) => x.trim()).filter(Boolean);
/** YouTube counts the letters of all tags, the commas between them, and two more for a tag with a space. */
const tagLetters = (list) => list.reduce((n, x) => n + x.length + (/\s/.test(x) ? 2 : 0), Math.max(0, list.length - 1));
const tagCount = (id, list) => (INFO[id].tag.all ? `${tagLetters(list)}/${INFO[id].tag.all}` : `${list.length}/${INFO[id].tag.n}`);
const catArt = (x, w = 36, h = 48) => (x && x.box ? `<span class="st-cat-pic" style="background-image:url('${esc(encodeURI(x.box.replace("{width}", w * 2).replace("{height}", h * 2)).replace(/%25/g, "%").replace(/['()]/g, escape))}')"></span>` : `<span class="st-cat-none">${CAT_ICON}</span>`);
const CAT_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="7" width="18" height="10" rx="5"/><path d="M8 10.500v3M6.500 12h3M15.500 11h.01M17.500 13h.01"/></svg>';
const CLOSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';

let catOpen = null; // the open category list: { site, q, more, at }
let allDraft = { title: "", cat: null, from: "" }; // `from`: the site whose id the category has
const catNow = (c, site) => (site === "all" ? allDraft.cat : c.s[INFO[site].cat]);
const catText = (c, site) => (catNow(c, site) || {}).name || (site === "twitch" ? c.s.tw_category : site === "kick" ? c.s.kk_category : "") || "";
const catSource = (c, site) => (site === "kick" || (site === "all" && !editable(c).includes("twitch")) ? "kick" : "twitch");
function catRows(c, open) {
  const list = cats[catSource(c, open.site)], q = open.q.trim();
  if (q) { const found = catFind(list, q), had = new Set(found.map((x) => x.id)); return [["", found], [t("More results"), open.more.filter((x) => !had.has(x.id))]]; }
  const game = (c.glint.status && c.glint.status.game) || "", now = game && game !== "Desktop" ? catFind(list, game, 1) : [];
  const used = ((c.s.cat_recent || {})[catSource(c, open.site)] || []).map(catEntry).filter((x) => !now.some((n) => n.id === x.id)), top = new Set([...now, ...used].map((x) => x.id));
  return [[t("Playing now"), now], [t("Recent"), used], [t("Popular"), list.filter((x) => !top.has(x.id)).slice(0, 24)]];
}
function catListHtml(c, site) {
  if (!catOpen || catOpen.site !== site) return "";
  let i = 0;
  const html = catRows(c, catOpen).filter(([, l]) => l.length).map(([head, l]) => `${head ? `<h5>${esc(head)}</h5>` : ""}${l.map((x) => `<button type="button" class="st-cat-i${i === catOpen.at ? " on" : ""}" data-cat-i="${i++}" data-id="${esc(x.id)}" data-name="${esc(x.name)}" data-box="${esc(x.box)}">${catArt(x, 24, 32)}<span>${esc(x.name)}</span></button>`).join("")}`).join("");
  return html || `<p class="st-cat-empty">${catOpen.q.trim() ? t("Nothing found") : t("Type to search")}</p>`;
}
const catHtml = (c, site) => `<div class="st-cat" data-cat="${site}">${catArt(catNow(c, site))}<div class="st-cat-in"><input class="field" type="text" data-cat-q="${site}" value="${esc(catOpen && catOpen.site === site ? catOpen.q : catText(c, site))}" placeholder="${esc(t("Search categories"))}" spellcheck="false" autocomplete="off" role="combobox" aria-expanded="${!!catOpen && catOpen.site === site}"><div class="st-cat-list"${catOpen && catOpen.site === site ? "" : " hidden"}>${catListHtml(c, site)}</div></div></div>`;
function catDraw() {
  const c = Glint.ctx;
  for (const el of document.querySelectorAll(".st-cat")) {
    const list = el.querySelector(".st-cat-list"), mine = !!catOpen && catOpen.site === el.dataset.cat;
    list.hidden = !mine;
    const was = list.scrollTop;
    list.innerHTML = catListHtml(c, el.dataset.cat);
    list.scrollTop = was;
    el.querySelector("[data-cat-q]").setAttribute("aria-expanded", String(mine));
  }
}
let catTimer = 0;
function catType(site, q) {
  catOpen = { site, q, more: [], at: 0, typed: true };
  catDraw();
  clearTimeout(catTimer);
  if (!q.trim()) return;
  catTimer = setTimeout(async () => {
    const mine = catOpen;
    if (!mine) return;
    const more = await catsAsk(Glint.ctx, catSource(Glint.ctx, site), q.trim()).catch(() => []);
    if (catOpen !== mine || !more.length) return;
    mine.more = more;
    catDraw();
  }, 250);
}
function catPick(el) {
  const c = Glint.ctx, site = catOpen.site, x = { id: el.dataset.id, name: el.dataset.name, box: el.dataset.box }, from = catSource(c, site);
  if (site === "all") allDraft = { ...allDraft, cat: x, from }; else { c.s[INFO[site].cat] = x; if (site === "twitch") c.s.tw_category = x.name; if (site === "kick") c.s.kk_category = x.name; }
  const recent = (c.s.cat_recent && typeof c.s.cat_recent === "object" ? c.s.cat_recent : (c.s.cat_recent = {}));
  recent[from] = [[x.id, x.name, x.box], ...(recent[from] || []).filter((r) => r[0] !== x.id)].slice(0, 6);
  catOpen = null;
  c.save(); c.render();
}
/** Leaving the field empty takes the category away. `keep`: Escape does not. */
function catClose(keep) {
  if (!catOpen) return;
  const c = Glint.ctx, { site, q, typed } = catOpen;
  if (typed && !q.trim() && !keep) {
    if (site === "all") allDraft = { ...allDraft, cat: null, from: "" }; else { c.s[INFO[site].cat] = null; c.s[site === "twitch" ? "tw_category" : "kk_category"] = ""; c.save(); }
    // Not drawn anew: that would take away the button that is being pressed.
    for (const el of document.querySelectorAll(`.st-cat[data-cat="${site}"]`)) el.firstElementChild.outerHTML = catArt(null);
  }
  catOpen = null; catDraw();
  for (const el of document.querySelectorAll(`[data-cat-q="${site}"]`)) el.value = catText(c, site);
}

const tagSaid = {};
function tagsHtml(c, id) {
  const list = tagList(c, id);
  return `<div class="st-tags" data-tags="${id}">${list.map((x, i) => `<span class="st-tag">${esc(x)}<button type="button" data-pact="tag-del" data-site="${id}" data-i="${i}" title="${esc(t("Remove"))}">${CLOSE}</button></span>`).join("")}<input class="field" type="text" data-tag-in="${id}" placeholder="${esc(t("Add a tag"))}" spellcheck="false" autocomplete="off"></div>`;
}
/** A tag as the site takes it, and what had to go. */
function tagClean(id, text) {
  const { bad, len } = INFO[id].tag, fine = String(text).replace(bad, "").slice(0, len);
  return { fine, why: fine.length < String(text).replace(bad, "").length ? t("Up to {n} characters", { n: len }) : fine !== String(text) ? (id === "twitch" ? t("No spaces or special characters") : t("That character is not allowed")) : "" };
}
function tagsSay(id, why) {
  tagSaid[id] = why;
  for (const el of document.querySelectorAll(`[data-tag-why="${id}"]`)) el.textContent = why;
}
function tagAdd(c, id, text) {
  const { fine } = tagClean(id, text.trim()), list = tagList(c, id), rule = INFO[id].tag;
  if (!fine) return false;
  if (list.some((x) => x.toLowerCase() === fine.toLowerCase())) { tagsSay(id, t("Already there")); return false; }
  if (rule.all ? tagLetters([...list, fine]) > rule.all : list.length >= rule.n) { tagsSay(id, rule.all ? t("All tags together: up to {n} characters", { n: rule.all }) : t("Up to {n} tags", { n: rule.n })); return false; }
  tagsSay(id, "");
  c.s[INFO[id].tags] = [...list, fine].join(", ");
  c.save(); c.render();
  tagFocus(id);
  return true;
}
/** At once, so that the next letter is not lost, and again after the browser has taken the focus away. */
function tagFocus(id) {
  const back = () => { const el = document.querySelector(`[data-tag-in="${id}"]`); if (el) el.focus(); };
  back();
  setTimeout(back);
}

/* YouTube's own categories, read once a month (1 unit). It has none for a single game. */
async function ytCats(c) {
  const had = c.s.yt_cats;
  if (!ytAccount(c) || ytCats.busy || (had && Date.now() - had.at < 30 * 86400000)) return;
  ytCats.busy = true;
  try {
    const r = await ytApi(c, "GET", "videoCategories?part=snippet&regionCode=US");
    if (r.status === 200) { c.s.yt_cats = { at: Date.now(), list: (r.data.items || []).filter((x) => x.snippet && x.snippet.assignable).map((x) => [String(x.id), x.snippet.title]) }; c.save(); c.render(); }
  } catch { /* the list stays as it was */ } finally { setTimeout(() => { ytCats.busy = false; }, 60000); }
}

const infoKey = (c, id) => JSON.stringify(id === "youtube" ? [ytWant(c), c.s.yt_cat || "", tagList(c, id)] : [String(c.s[INFO[id].title] || "").trim(), catText(c, id), tagList(c, id)]);
function infoSaid(c, id) {
  const st = infoOf(id);
  if (st.busy) return ["", t("Saving…")];
  if (st.error) return ["bad", st.error];
  if (Date.now() - st.done < 6000) return ["ok", t("Saved")];
  if (id === "youtube" && !ytUp(c)) return ["", t("Used when you go live")];
  return ["", c.s[`${id}_info`] && c.s[`${id}_info`] !== infoKey(c, id) ? t("Not saved yet") : ""];
}
const infoBox = (label, body, side = "") => `<div class="st-f"><div class="st-f-h"><span>${esc(label)}</span>${side}</div>${body}</div>`;
const counted = (c, key, most) => `<em data-left="${key}">${String(c.s[key] || "").length}/${most}</em>`;
/** What an Update costs of the 10,000 units a day that all of Glint's users share on YouTube. */
const ytCost = (c) => 1 + 1 + (tagList(c, "youtube").join() !== (c.s.yt_tags_sent || "") ? 51 : 0);
function infoFields(c, id) {
  const f = INFO[id];
  if (!f) return id === "tiktok" ? `<p class="st-f-note">${t("TikTok has no way for apps to set the title or the topic.")}</p><button class="btn sm" data-pact="tt-open">${t("Open LIVE Center")}</button>` : `<p class="st-f-note">${t("A custom server has no title or category.")}</p>`;
  if (!accountOf(c, id)) return `<p class="st-f-note">${t("Sign in to set the title and category here.")}</p><button class="btn sm primary" data-pact="${{ twitch: "tw-on", kick: "kk-on", youtube: "yt-on" }[id]}">${t("Sign in")}</button>`;
  if (!canEdit(c, id)) return `<p class="st-f-note">${t("Connect Twitch once more to set the title, category and tags from Glint")}</p><button class="btn sm" data-pact="tw-on">${t("Connect again")}</button>`;
  if (id === "twitch") twReadInfo(c);
  if (id === "youtube") ytCats(c); else catsLoad(c);
  const st = infoOf(id), [cls, said] = infoSaid(c, id), last = lastTime(c, id);
  const title = infoBox(t("Title"), `<input class="field" type="text" data-set="${c.key(f.title)}" data-info-title="${f.title}" maxlength="${f.most}" value="${esc(c.s[f.title] || "")}" placeholder="${esc(t("Stream title"))}" spellcheck="false" autocomplete="off">`, counted(c, f.title, f.most));
  const own = id === "youtube"
    ? infoBox(t("Description"), `<textarea class="field st-desc" data-set="${c.key("yt_desc")}" maxlength="5000" rows="3" spellcheck="false">${esc(c.s.yt_desc || "")}</textarea>`)
      + `<div class="st-f-two">${infoBox(t("Visibility"), c.select("yt_privacy", [["public", t("Public")], ["unlisted", t("Unlisted")], ["private", t("Private")]]))}${infoBox(t("Category"), c.select("yt_cat", [["", t("Not set")], ...((c.s.yt_cats || {}).list || [])]))}</div><p class="st-f-note">${t("YouTube has no field for a single game.")}</p>`
    : infoBox(t("Category"), catHtml(c, id));
  const tags = infoBox(t("Tags"), tagsHtml(c, id), `<em class="st-f-why" data-tag-why="${id}">${esc(tagSaid[id] || "")}</em><em>${tagCount(id, tagList(c, id))}</em>`);
  const cost = id === "youtube" && ytUp(c) ? `<em title="${esc(t("Of the 10,000 a day that all Glint users share"))}">${t("{n} units", { n: ytCost(c) })}</em>` : "";
  return `${last}${title}${own}${tags}<div class="st-f-end"><span class="st-f-said ${cls}">${esc(said)}</span>${cost}<button class="btn sm primary" data-pact="info-send" data-site="${id}"${st.busy ? " disabled" : ""}>${t("Update")}</button></div>`;
}

/* What was set the last time a game was played. */
const gameNow = (c) => { const g = (c.glint.status && c.glint.status.game) || ""; return g === "Desktop" ? "" : g; };
function remember(c, id) {
  const game = gameNow(c);
  c.s[`${id}_info`] = infoKey(c, id);
  if (!game) return;
  const all = c.s.per_game && typeof c.s.per_game === "object" ? c.s.per_game : (c.s.per_game = {});
  all[game] = { ...(all[game] || {}), at: Date.now(), [id]: { title: c.s[INFO[id].title] || "", cat: c.s[INFO[id].cat] || null, tags: c.s[INFO[id].tags] || "" } };
  for (const old of Object.keys(all).sort((a, b) => all[b].at - all[a].at).slice(60)) delete all[old];
}
function lastTime(c, id) {
  const game = gameNow(c), had = game && ((c.s.per_game || {})[game] || {})[id];
  if (!had || (had.title === (c.s[INFO[id].title] || "") && had.tags === (c.s[INFO[id].tags] || "") && JSON.stringify(had.cat) === JSON.stringify(c.s[INFO[id].cat] || null))) return "";
  return `<button type="button" class="st-last" data-pact="info-last" data-site="${id}"><b>${esc(t("Last time in {game}", { game }))}</b><span>${esc(had.title || (had.cat && had.cat.name) || had.tags)}</span></button>`;
}
function useLast(c, id) {
  const had = ((c.s.per_game || {})[gameNow(c)] || {})[id];
  if (!had) return;
  c.s[INFO[id].title] = had.title; c.s[INFO[id].tags] = had.tags; c.s[INFO[id].cat] = had.cat;
  if (id === "twitch") c.s.tw_category = (had.cat || {}).name || "";
  if (id === "kick") c.s.kk_category = (had.cat || {}).name || "";
  c.save(); c.render();
}
const infoSend = (c, id) => (id === "twitch" ? twSendInfo(c) : id === "kick" ? kickSendInfo(c) : ytUpdate(c));
/** On YouTube the fields are for the stream that is live, or for the next one. */
async function ytUpdate(c) {
  if (ytUp(c)) return ytSendInfo(c);
  ytInfo = { busy: false, error: String(c.s.yt_title || "").trim() ? "" : t("Give the stream a title first"), done: 0 };
  c.save(); c.render();
}

/* The menus on the preview. */
let menuOpen = ""; // a site, or "all"
const editable = (c) => wantSites(c).filter((id) => canEdit(c, id));
const siteTone = (c, id) => (siteState(id) ? siteDot(id) : siteUrl(c, id) ? "idle" : "bad");
function previewTop(c) {
  const on = wantSites(c);
  if (!on.length) return "";
  const chip = (id) => `<button type="button" class="st-pv-chip ${siteTone(c, id)}${menuOpen === id ? " open" : ""}" data-pact="menu" data-site="${id}" title="${esc(`${siteName(c, id)}: ${siteState(id) ? siteWord(c, id) : siteSub(c, id)}`)}" aria-expanded="${menuOpen === id}">${LOGO[id]}<span>${esc(siteName(c, id))}</span><i></i></button>`;
  const all = editable(c).length > 1 ? `<button type="button" class="st-pv-chip st-pv-all${menuOpen === "all" ? " open" : ""}" data-pact="menu" data-site="all" aria-expanded="${menuOpen === "all"}">${t("Edit all")}</button>` : "";
  return `<div class="st-pv-top" title="">${on.map(chip).join("")}${all}</div>`;
}
const previewMenu = (c) => (menuOpen === "all" || wantSites(c).includes(menuOpen) ? `<div class="st-pv-menu" data-menu="${menuOpen}">${menuOpen === "all" ? allFields(c) : infoFields(c, menuOpen)}</div>` : "");
function allFields(c) {
  const ids = editable(c), busy = ids.some((id) => infoOf(id).busy);
  return infoBox(t("Title"), `<input class="field" type="text" data-all-title maxlength="140" value="${esc(allDraft.title)}" placeholder="${esc(t("Stream title"))}" spellcheck="false" autocomplete="off">`, `<em data-left="all">${allDraft.title.length}/140</em>`)
    + (ids.some((id) => id !== "youtube") ? infoBox(t("Category"), catHtml(c, "all")) : "")
    + `<div class="st-all-sites">${ids.map((id) => { const [cls, said] = infoSaid(c, id); return `<span>${LOGO[id]}<b>${esc(siteName(c, id))}</b><em class="${cls}">${esc(said)}</em></span>`; }).join("")}</div>`
    + `<div class="st-f-end"><span class="st-f-said">${ids.includes("youtube") ? t("YouTube gets the title only.") : ""}</span><button class="btn sm primary" data-pact="all-send"${busy ? " disabled" : ""}>${t("Update all")}</button></div>`;
}
function menuSet(c, id) {
  menuOpen = menuOpen === id ? "" : id;
  catOpen = null;
  if (menuOpen === "all") {
    const first = editable(c).find((x) => c.s[INFO[x].title]);
    const from = [catSource(c, "all"), "twitch", "kick"].find((x) => c.s[INFO[x].cat]) || "";
    allDraft = { title: first ? c.s[INFO[first].title] : "", cat: from ? c.s[INFO[from].cat] : null, from };
  }
  c.render();
}
/** The title and the game on every site at once. Each site keeps its own tags, and says itself how it went. */
async function allSend(c) {
  const title = allDraft.title.trim(), { cat, from } = allDraft;
  for (const id of editable(c)) if (title) c.s[INFO[id].title] = title.slice(0, INFO[id].most);
  for (const id of ["twitch", "kick"]) if (cat && editable(c).includes(id)) {
    const fits = (x) => x.plain === plainName(cat.name);
    const same = id === from ? cat : cats[id].find(fits) || (await catsAsk(c, id, cat.name).catch(() => [])).find(fits);
    c.s[INFO[id].cat] = same ? { id: same.id, name: same.name, box: same.box } : null;
    c.s[id === "twitch" ? "tw_category" : "kk_category"] = same ? same.name : cat.name;
  }
  c.save();
  await Promise.all(editable(c).map((id) => infoSend(c, id)));
}
function menuPlace(root) {
  const menu = root.querySelector(".st-pv-menu"), bar = root.querySelector(".st-pv-top");
  if (!menu || !bar) return;
  const top = bar.getBoundingClientRect(), chip = (bar.querySelector(`[data-site="${menuOpen}"]`) || bar).getBoundingClientRect();
  menu.style.top = `${top.bottom + 6}px`;
  menu.style.left = `${Math.max(top.left, Math.min(chip.left, top.right - menu.offsetWidth))}px`;
  menu.style.maxHeight = `${Math.max(220, menu.ownerDocument.defaultView.innerHeight - top.bottom - 18)}px`;
}
/** Typing, choosing and closing: once for the page, as the fields are drawn anew all the time. */
function infoBind(c) {
  document.addEventListener("focusin", (e) => { const s = e.target.dataset && e.target.dataset.catQ; if (s && !(catOpen && catOpen.site === s)) { catOpen = { site: s, q: "", more: [], at: 0 }; e.target.select(); catDraw(); catsLoad(c); } });
  document.addEventListener("input", (e) => {
    const el = e.target, d = el.dataset || {};
    if (d.catQ) return catType(d.catQ, el.value);
    if ("allTitle" in d) { allDraft.title = el.value; for (const x of document.querySelectorAll('[data-left="all"]')) x.textContent = `${el.value.length}/140`; return; }
    if (d.infoTitle) for (const x of document.querySelectorAll(`[data-left="${d.infoTitle}"]`)) x.textContent = `${el.value.length}/${el.maxLength}`;
    if (d.tagIn) {
      if (d.tagIn !== "twitch" ? /,$/.test(el.value) : /[,\s]$/.test(el.value)) { const text = el.value.slice(0, -1); el.value = ""; tagAdd(c, d.tagIn, text) || (el.value = tagClean(d.tagIn, text).fine); return; }
      const { fine, why } = tagClean(d.tagIn, el.value);
      if (fine !== el.value) el.value = fine;
      tagsSay(d.tagIn, why);
    }
  });
  document.addEventListener("keydown", (e) => {
    const d = (e.target && e.target.dataset) || {};
    if (d.catQ && catOpen) {
      const items = [...e.target.closest(".st-cat").querySelectorAll(".st-cat-i")];
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); catOpen.at = Math.max(0, Math.min(items.length - 1, catOpen.at + (e.key === "ArrowDown" ? 1 : -1))); items.forEach((x, i) => x.classList.toggle("on", i === catOpen.at)); if (items[catOpen.at]) items[catOpen.at].scrollIntoView({ block: "nearest" }); return; }
      if (e.key === "Enter") { e.preventDefault(); if (items[catOpen.at]) catPick(items[catOpen.at]); return; }
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); catClose(true); return; }
      if (e.key === "Tab") catClose();
    }
    if (d.tagIn) {
      if (e.key === "Enter" && e.target.value.trim()) { e.preventDefault(); const text = e.target.value; if (tagAdd(c, d.tagIn, text)) e.target.value = ""; return; }
      if (e.key === "Backspace" && !e.target.value) { const list = tagList(c, d.tagIn); if (list.length) { list.pop(); c.s[INFO[d.tagIn].tags] = list.join(", "); c.save(); c.render(); tagFocus(d.tagIn); } return; }
    }
    if (e.key === "Escape" && menuOpen && !document.querySelector(".st-modal")) { e.preventDefault(); e.stopPropagation(); menuOpen = ""; catOpen = null; c.render(); }
  }, true);
  document.addEventListener("pointerdown", (e) => {
    const item = e.target.closest && e.target.closest(".st-cat-i");
    if (item && catOpen) { e.preventDefault(); return catPick(item); }
    if (catOpen && !e.target.closest(".st-cat")) catClose();
    if (menuOpen && !e.target.closest(".st-pv-top, .st-pv-menu, .dd-list")) { menuOpen = ""; c.render(); }
  });
}

/** Where the stream goes: each site as a row with its mark and a switch; a site that is on shows what it needs under it. */
function whereRows(c) {
  const d = destsOf(c), on = wantSites(c);
  const wide = clamp(Math.round(num(G.ctx.s.bitrate, 6000)), 500, 51000), kbps = on.reduce((n, id) => n + (SITE[id].tall ? d.tiktok.kbps : wide) + 160, 0);
  const many = on.length > 1 ? `<div class="st-sites-sum">${t("Going live on {n} sites at once needs about {mbps} Mbps of steady upload.", { n: on.length, mbps: (kbps / 1000).toFixed(1) })}${on.includes("tiktok") ? ` ${t("TikTok gets its own tall picture. It uses more of your graphics card.")}` : ""}</div>` : "";
  const id = on.filter((x) => wide > SITE[x].most).sort((a, b) => SITE[a].most - SITE[b].most)[0], most = id && SITE[id].most;
  const says = { twitch: () => t("Twitch recommends up to {most} kbps. You send {n}.", { most, n: wide }), kick: () => t("Kick takes up to {most} kbps. You send {n}.", { most, n: wide }) };
  const over = id ? `<div class="note st-protect"><span>${says[id]()}</span><button class="btn sm" data-pact="bitrate-${id}">${t("Set {n} kbps", { n: most })}</button></div>` : "";
  return `<div class="st-sites">${SITES.map((id) => siteHtml(c, id)).join("")}</div>${many}${over}${lineRows(c)}`;
}
/** How a broken or slow connection is handled. */
function lineRows(c) {
  if (!RETRY.includes(+c.s.retry_secs)) c.s.retry_secs = 300;
  return c.row(t("Keep reconnecting for"), t("When the connection to a site breaks. The others go on meanwhile"), c.select("retry_secs", RETRY.map((v) => [v, v === 0 ? t("Until I end the stream") : v === 60 ? t("1 minute") : t("{n} minutes", { n: v / 60 })]), true))
    + c.row(t("Adapt the bitrate"), t("Lowers it when your internet is slow, and raises it again when it is steady"), c.toggle("adapt"))
    + c.row(t("Connection sounds"), t("When a site's connection breaks, and when it is back"), c.toggle("drop_sounds"))
    + c.row(t("Resume by itself"), t("When Glint or the PC went down while you were live. When it is off, Glint asks first"), c.toggle("resume_auto"));
}
/** Twitch and Kick hold a stream through a short drop only when their Disconnect Protection is on. Neither tells Glint whether it is. */
const PROTECT = { twitch: { url: "https://link.twitch.tv/myStreamSettings", secs: 90 }, kick: { url: "https://dashboard.kick.com/stream", secs: 60 } };
function protectRow(c, id) {
  const p = PROTECT[id];
  if (!p) return "";
  return c.row(t("Disconnect Protection"), id === "kick" ? t("Keeps your stream up for {n} s when the connection breaks. On Kick it is under Stream URL and Key, Advanced, while you are offline. Glint cannot see whether it is on", { n: p.secs }) : t("Keeps your stream up for {n} s when the connection breaks. Glint cannot see whether it is on", { n: p.secs }),
    `<label class="st-check"><input type="checkbox" data-set="${c.key(`protect_${id}`)}"${c.s[`protect_${id}`] ? " checked" : ""}><span>${t("It is on")}</span></label><button class="btn sm" data-pact="protect" data-site="${id}">${t("Open settings")}</button>`);
}
function protectNote(c) {
  if (G.status().running) return "";
  const open = readySites(c).filter((id) => PROTECT[id] && !c.s[`protect_${id}`]);
  if (!open.length) return "";
  return `<div class="note st-protect"><span><b>${t("Check Disconnect Protection.")}</b> ${esc(t("Without it, {sites} may end your stream as soon as the connection breaks. Glint cannot see whether it is on.", { sites: open.map((id) => siteName(c, id)).join(", ") }))}</span><span class="st-ended-links">${open.map((id) => `<button class="btn sm st-link-btn" data-pact="protect" data-site="${id}">${LOGO[id]}<span>${t("Open settings")}</span></button><button class="btn sm" data-pact="protect-on" data-site="${id}">${t("It is on")}</button>`).join("")}</span></div>`;
}
/** A site's one line: how it is doing, who is signed in, or what it needs. */
function siteSub(c, id) {
  const st = siteState(id), acc = accountOf(c, id), was = { twitch: c.s.twitch, youtube: c.s.youtube, kick: c.s.kick }[id];
  if (st) return siteWord(c, id);
  const name = acc && (acc.name || acc.login || acc.slug);
  if (siteUrl(c, id)) return name ? t("Signed in as {name}", { name }) : was && was.expired ? t("Needs sign in") : destsOf(c)[id].on ? t("Ready") : "";
  if (acc) return destsOf(c)[id].on ? t("Needs attention") : t("Signed in as {name}", { name });
  if (was && was.expired) return t("Needs sign in");
  return destsOf(c)[id].on ? (id === "twitch" || id === "youtube" ? t("Needs sign in") : t("Needs attention")) : "";
}
const ARROW = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';
function siteHtml(c, id) {
  const d = destsOf(c)[id], open = !!(c.s.site_open || {})[id];
  const head = `<div class="st-site-head"><button type="button" class="st-site-fold" data-pact="site-fold" data-site="${id}" aria-expanded="${open}"><i class="st-site-arrow">${ARROW}</i>${LOGO[id]}<span class="st-site-txt"><b>${esc(siteName(c, id))}</b><span class="st-site-sub">${esc(siteSub(c, id))}</span></span></button>${c.toggle(`dests.${id}.on`)}</div>`;
  return `<div class="st-site${d.on ? " on" : ""}${open ? " open" : ""}" data-site="${id}">${head}${open ? `<div class="st-site-body">${siteRows(c, id)}</div>` : ""}</div>`;
}
/** A text box for one of a site's settings. */
const siteText = (c, id, field, opts = {}) => `<input class="field" type="${opts.password ? "password" : "text"}" data-set="${c.key(`dests.${id}.${field}`)}" value="${esc(destsOf(c)[id][field] ?? "")}" placeholder="${esc(opts.placeholder || "")}" spellcheck="false" autocomplete="off" style="width:${opts.width || 300}px">`;
const keyRow = (c, id, hint) => c.row(t("Stream key"), hint, `${siteText(c, id, "key", { password: !showKey, width: 260 })}<button class="btn sm" data-pact="showkey">${showKey ? t("Hide") : t("Show")}</button>`);
const infoPart = (c, id) => (accountOf(c, id) ? `<div class="st-site-info">${infoFields(c, id)}</div>` : "");
function siteRows(c, id) {
  const d = destsOf(c)[id], secret = t("Anyone who has it can stream as you");
  if (id === "twitch") return twRows(c) + (twAccount(c) ? "" : keyRow(c, id, `${t("Twitch dashboard, Settings, Stream")}. ${secret}`)) + twServerRow(c) + protectRow(c, id) + infoPart(c, id);
  if (id === "youtube") {
    const acc = accountOf(c, id);
    return ytRows(c) + (acc && acc.key ? "" : keyRow(c, id, `${t("YouTube Studio, Go live, Stream")}. ${secret}`)) + (acc ? c.row(t("Chat in Glint"), t("YouTube limits how much all Glint users can read together. On a long stream the chat gets slower, and it can stop for the day"), c.toggle("yt_chat")) : "") + infoPart(c, id);
  }
  if (id === "kick") return kickRows(c) + c.row(t("Server address"), t("Kick dashboard, Settings, Stream URL and Key"), siteText(c, id, "url", { placeholder: SITE.kick.url, width: 340 }))
    + keyRow(c, id, `${t("From the same page")}. ${secret}`) + protectRow(c, id)
    + (kickAccount(c) ? "" : c.row(t("Channel name"), t("For your link and your chat"), siteText(c, id, "channel", { placeholder: "kick.com/…", width: 220 }))) + infoPart(c, id);
  if (id === "tiktok") return c.row(t("Get your key"), t("Press Go LIVE on LIVE Center, then copy the Server URL and Stream Key. The key changes when you sign out of TikTok"), `<button class="btn sm" data-pact="tt-open">${t("Open LIVE Center")}</button>`)
    + c.row(t("Server address"), "", siteText(c, id, "url", { placeholder: "rtmp://", width: 340 }))
    + keyRow(c, id, secret)
    + c.row(t("Bitrate"), t("TikTok suggests about 2500 to 4000 kbps"), `<input class="field" type="number" data-set="${c.key("dests.tiktok.kbps")}" data-num min="1000" max="8000" step="250" value="${d.kbps}" style="width:100px"> kbps`)
    + c.row(t("Vertical layout"), t("TikTok shows a tall picture"), `<button class="btn sm" data-pact="layout-tall">${t("Edit vertical layout")}</button>`)
    + c.row(t("TikTok user name"), t("Optional. For your link"), siteText(c, id, "user", { placeholder: "@", width: 200 }));
  return c.row(t("Name"), t("Optional"), siteText(c, id, "name", { placeholder: t("Custom server"), width: 220 }))
    + c.row(t("Server address"), t("Starts with rtmp:// or rtmps://"), siteText(c, id, "url", { placeholder: "rtmp://", width: 340 }))
    + keyRow(c, id, t("If the server asks for one"))
    + c.row(t("Your stream's link"), t("Optional. Where viewers watch you"), c.text("link", { placeholder: "https://", width: 340 }));
}
/* ---------- chat (Twitch) ----------
   Read with Twitch's EventSub over a WebSocket (wss://eventsub.wss.twitch.tv): Glint opens it, Twitch sends a
   session id, and the plugin asks for the channel's chat on that session with the account's token. Sent,
   deleted, timed out, banned and modded with the Helix API (c.http, as the rest of Twitch). Only while the
   studio is open: a closed studio has no connection at all. An account connected before chat came is
   asked to connect once more, for the permissions below. YouTube's chat is not here yet. */
/* ---------- chat: Twitch and Kick together ----------
   Twitch's chat comes over EventSub (a WebSocket of Twitch's) with the account's token; Kick's from its
   public Pusher feed. Both run while the studio is open or the stream is live, so that alerts, chat
   commands and channel points work with the window closed too. Each message keeps its site: replies and
   moderation go back there; a new message goes to the chats picked under the box. */
const CHAT_SCOPES = ["user:read:chat", "user:write:chat", "moderator:manage:banned_users", "moderator:manage:chat_messages", "channel:manage:moderators"];
const ALERT_SCOPES = ["moderator:read:followers", "channel:read:subscriptions", "bits:read", "channel:read:redemptions"];
const EVENTSUB = "wss://eventsub.wss.twitch.tv/ws?keepalive_timeout_seconds=30";
const PUSHER = "wss://ws-us2.pusher.com/app/32cbd69e4b950bf97679?protocol=7&client=js&version=8.4.0&flash=false";
const scopesOf = (acc) => String((acc && acc.scope) || "").split(" ");
const twCanChat = (c) => { const acc = twAccount(c); return !!acc && CHAT_SCOPES.every((s) => scopesOf(acc).includes(s)); };
const twCanAlerts = (c) => { const acc = twAccount(c); return !!acc && ALERT_SCOPES.every((s) => scopesOf(acc).includes(s)); };
const conn = () => ({ ws: null, state: "off", error: "", seen: 0, keep: 30, retry: 0, tries: 0 });
const chat = { tw: conn(), kk: conn(), yt: conn(), ytBans: {}, ytMods: {}, timer: 0, msgs: [], open: "", reply: null, mods: new Set(), banned: new Set(), draft: "", focus: false, stick: true, to: null, said: {}, lastTimer: {}, alerts: [], alertTimer: 0, alertNow: "", alertCur: null, feed: [], textTimer: 0, textSent: "" };
const studioDocs = () => (typeof G.docs === "function" ? G.docs() : [document]);
const chatBoxes = () => studioDocs().flatMap((d) => [...d.querySelectorAll(".st-studio .st-chat, .st-chat-dock")]);
const chatWanted = () => G.studio() || G.status().running || chatBoxes().length > 0;
const twChatOn = (c) => destsOf(c).twitch.on && twCanChat(c);
const kkChatOn = (c) => destsOf(c).kick.on && !!destsOf(c).kick.channel;
/** YouTube's chat is read by asking YouTube again and again, which spends Glint's shared YouTube allowance: only when switched on. */
const ytChatOn = (c) => destsOf(c).youtube.on && c.s.yt_chat === true && !!ytAccount(c) && ytOn(c);
const chatsOn = (c) => [twChatOn(c) && "twitch", kkChatOn(c) && "kick", ytChatOn(c) && "youtube"].filter(Boolean);
/** Where a new message goes: the chats picked (all that can send, until one is unpicked). */
function sendTo(c) {
  const can = [twChatOn(c) && chat.tw.state === "on" && "twitch", kkChatOn(c) && kickAccount(c) && chat.kk.state === "on" && "kick", ytChatOn(c) && chat.yt.state === "on" && "youtube"].filter(Boolean);
  return chat.to ? can.filter((id) => chat.to.has(id)) : can;
}

function chatStart(c) {
  if (!chatWanted() || typeof WebSocket !== "function") return;
  if (!chat.tw.ws && !chat.tw.retry && chat.tw.state !== "error" && twChatOn(c)) twOpen(c, EVENTSUB, null);
  if (!chat.kk.ws && !chat.kk.retry && chat.kk.state !== "error" && kkChatOn(c)) kkOpen(c);
  if (chat.yt.state === "off" && ytChatOn(c)) { chat.yt.state = "connecting"; ytPoll(c); }
  clearInterval(chat.timer);
  chat.timer = setInterval(() => {
    if (!chatWanted()) return chatStop();
    // Twitch sends something every keepalive at least: a silence longer than that is a dead connection.
    if (chat.tw.ws && chat.tw.seen && Date.now() - chat.tw.seen > (chat.tw.keep + 10) * 1000) lost(c, "tw");
    if (chat.kk.ws && chat.kk.seen && Date.now() - chat.kk.seen > 150000) lost(c, "kk");
    timedMessages(c);
  }, 5000);
}
function chatStop() {
  clearInterval(chat.timer);
  for (const k of ["tw", "kk", "yt"]) {
    const x = chat[k];
    clearTimeout(x.retry);
    const ws = x.ws;
    chat[k] = conn();
    if (ws) try { ws.close(); } catch (e) { /* closed already */ }
  }
  chat.open = ""; chat.reply = null;
}
/** A site's chat switched on or off on the Stream page: the chats follow. */
let chatWas = "";
function chatSites(c) {
  const now = JSON.stringify([twChatOn(c), kkChatOn(c), destsOf(c).kick.channel, ytChatOn(c)]);
  if (chatWas && now !== chatWas) setTimeout(() => chatRestart(c), 0);
  chatWas = now;
}
/** Signed in or out, a site switched: the chats start again. */
function chatRestart(c) { chatStop(); chatStart(c); paintChat(c); }
function lost(c, k, why = "") {
  const x = chat[k], ws = x.ws;
  x.ws = null; x.error = why;
  if (ws) try { ws.close(); } catch (e) { /* gone */ }
  if (!chatWanted()) return;
  x.state = "connecting"; paintChat(c);
  clearTimeout(x.retry);
  x.retry = setTimeout(() => { x.retry = 0; if (chatWanted() && chat[k] === x && !x.ws) (k === "tw" ? twOpen(c, EVENTSUB, null) : kkOpen(c)); }, Math.min(30000, 1000 * 2 ** x.tries++));
}
function failed(c, k, why) {
  const x = chat[k], ws = x.ws;
  x.ws = null; x.state = "error"; x.error = why;
  if (ws) try { ws.close(); } catch (e) { /* gone */ }
  paintChat(c);
}
function addMsg(c, m, old) {
  chat.msgs.push(m);
  if (chat.msgs.length > 300) chat.msgs.splice(0, chat.msgs.length - 300);
  paintChatSoon(c);
  if (m.kind !== "event") { if (!old) heard(c, m); chatTexts(c); }
}

/* Twitch */
/** Open a connection. `old`: the one Twitch asked to move from (it is closed once the new one is welcomed, and its subscriptions move with it). */
function twOpen(c, url, old) {
  let ws;
  try { ws = new WebSocket(url); } catch (e) { return failed(c, "tw", String(e.message || e)); }
  chat.tw.ws = ws; chat.tw.seen = Date.now();
  if (!old) { chat.tw.state = "connecting"; paintChat(c); }
  ws.onmessage = (ev) => { if (chat.tw.ws === ws) twData(c, ev.data, old); };
  ws.onclose = () => { if (chat.tw.ws === ws) lost(c, "tw"); };
}
function twData(c, data, old) {
  let m;
  try { m = JSON.parse(data); } catch (e) { return; }
  chat.tw.seen = Date.now();
  const type = m.metadata && m.metadata.message_type, p = m.payload || {};
  if (type === "session_welcome") {
    chat.tw.keep = +(p.session && p.session.keepalive_timeout_seconds) || 30;
    if (old) try { old.close(); } catch (e) { /* gone */ }
    if (!old || chat.tw.state !== "on") twSubscribe(c, p.session.id);
  } else if (type === "session_reconnect" && p.session && /^wss:\/\//.test(p.session.reconnect_url || "")) twOpen(c, p.session.reconnect_url, chat.tw.ws);
  else if (type === "notification" && p.subscription) twEvent(c, p.subscription.type, p.event || {});
  else if (type === "revocation") failed(c, "tw", t("Twitch stopped sending the chat. Connect Twitch again."));
}
/** Ask Twitch for the channel's chat on this connection, what moderators take away, and (with their permissions) the alerts and channel points. */
async function twSubscribe(c, session) {
  const acc = twAccount(c), ws = chat.tw.ws;
  if (!acc) return failed(c, "tw", t("Connect your Twitch account to see your chat."));
  const me = { broadcaster_user_id: acc.id, user_id: acc.id };
  const subs = [["channel.chat.message", "1", me], ["channel.chat.message_delete", "1", me], ["channel.chat.clear_user_messages", "1", me], ["channel.chat.clear", "1", me],
    ["channel.follow", "2", { broadcaster_user_id: acc.id, moderator_user_id: acc.id }], ["channel.subscribe", "1", { broadcaster_user_id: acc.id }], ["channel.subscription.message", "1", { broadcaster_user_id: acc.id }],
    ["channel.subscription.gift", "1", { broadcaster_user_id: acc.id }], ["channel.cheer", "1", { broadcaster_user_id: acc.id }], ["channel.raid", "1", { to_broadcaster_user_id: acc.id }],
    ["channel.channel_points_custom_reward_redemption.add", "1", { broadcaster_user_id: acc.id }]];
  for (const [type, version, condition] of subs) {
    let r;
    try { r = await twApi(c, "POST", "eventsub/subscriptions", { type, version, condition, transport: { method: "websocket", session_id: session } }); } catch (e) { r = { status: 0, data: { message: String(e.message || e) } }; }
    if (chat.tw.ws !== ws) return; // that connection is gone, and with it the question
    if ([202, 409].includes(r.status) || type !== subs[0][0]) continue;
    const why = `${t("Twitch did not open the chat:")} ${(r.data && r.data.message) || r.status}`;
    // Only the account can be a reason to stop: the rest passes.
    return r.status === 401 || r.status === 403 ? failed(c, "tw", why) : lost(c, "tw", why);
  }
  chat.tw.state = "on"; chat.tw.tries = 0; chat.tw.error = "";
  paintChat(c);
}
function twEvent(c, type, e) {
  if (type === "channel.chat.message") {
    const badges = (e.badges || []).map((b) => b.set_id);
    if (badges.includes("moderator")) chat.mods.add(`twitch:${e.chatter_user_id}`);
    return addMsg(c, { site: "twitch", id: e.message_id, uid: e.chatter_user_id, login: e.chatter_user_login, name: e.chatter_user_name || e.chatter_user_login, color: e.color, badges, frags: (e.message && e.message.fragments) || [{ type: "text", text: (e.message && e.message.text) || "" }], reply: e.reply ? e.reply.parent_user_name : "", gone: false });
  }
  if (type === "channel.chat.message_delete") { const x = chat.msgs.find((v) => v.site === "twitch" && v.id === e.message_id); if (x) x.gone = true; }
  else if (type === "channel.chat.clear_user_messages") { for (const x of chat.msgs) if (x.site === "twitch" && x.uid === e.target_user_id) x.gone = true; }
  else if (type === "channel.chat.clear") { for (const x of chat.msgs) if (x.site === "twitch") x.gone = true; }
  else if (type === "channel.follow") alert(c, "follow", "twitch", t("{name} followed", { name: e.user_name || e.user_login }), { name: e.user_name || e.user_login });
  else if (type === "channel.subscribe" && !e.is_gift) alert(c, "sub", "twitch", t("{name} subscribed", { name: e.user_name || e.user_login }), { name: e.user_name || e.user_login, months: 1 });
  else if (type === "channel.subscription.message") alert(c, "sub", "twitch", t("{name} subscribed for {n} months", { name: e.user_name || e.user_login, n: e.cumulative_months || 1 }), { name: e.user_name || e.user_login, months: e.cumulative_months || 1, message: (e.message && e.message.text) || "" });
  else if (type === "channel.subscription.gift") alert(c, "gift", "twitch", t("{name} gifted {n} subs", { name: e.is_anonymous ? t("Someone") : e.user_name || e.user_login, n: e.total || 1 }), { name: e.is_anonymous ? t("Someone") : e.user_name || e.user_login, count: e.total || 1 });
  else if (type === "channel.cheer") alert(c, "bits", "twitch", t("{name} cheered {n} bits", { name: e.is_anonymous ? t("Someone") : e.user_name || e.user_login, n: e.bits || 0 }), { name: e.is_anonymous ? t("Someone") : e.user_name || e.user_login, amount: t("{n} bits", { n: e.bits || 0 }), value: e.bits || 0, message: e.message || "" });
  else if (type === "channel.raid") alert(c, "raid", "twitch", t("{name} is raiding with {n} viewers", { name: e.from_broadcaster_user_name || e.from_broadcaster_user_login, n: e.viewers || 0 }), { name: e.from_broadcaster_user_name || e.from_broadcaster_user_login, count: e.viewers || 0 });
  else if (type === "channel.channel_points_custom_reward_redemption.add") redeemed(c, (e.reward && e.reward.title) || "", e.user_name || e.user_login || "");
  paintChat(c);
  chatTexts(c);
}

/* YouTube */
/* Every Glint has a share of the day's allowance for its chat, and asks Glint's server for it a piece at a time, so that
   all chats together leave enough for going live. A server that does not count yet leaves it to the share alone. */
const YT_CHAT_UNITS = "https://clips.glintclip.com/yt/chat";
const YT_SHARE = 2000, YT_PIECE = 500;
const YT_CHAT_SECS = [10, 20, 30, 60]; // between two looks, for each quarter of the share: 400 looks are 3 hours and 20 minutes
const YT_CHAT_OLD_MS = 90000; // what waited longer than this is shown, but starts no alert, command or clip any more
const YT_CHAT_COST = (method, path) => (path.startsWith("liveChat/messages") ? (method === "GET" ? 5 : 20) : 200);
/** This Glint's chat units of today, as YouTube counts days. `got`: up to where it may spend. */
function ytUnits(c) {
  const day = new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" }), u = c.s.yt_units;
  return u && u.day === day ? u : (c.s.yt_units = { day, used: 0, got: 0 });
}
async function ytMayRead(c) {
  const u = ytUnits(c);
  if (u.used >= YT_SHARE) return false;
  if (u.used < u.got) return true;
  const r = await twCall(c, { method: "POST", url: YT_CHAT_UNITS, headers: ["Content-Type: application/json"], body: "{}" }).catch(ytNone);
  const units = r.status === 200 && Number.isFinite(r.data.units) ? r.data.units : YT_PIECE;
  u.got = u.used + units;
  c.save();
  return units > 0;
}
/** How long the chat waits between two looks: Infinity while neither a person nor the stream has any use for it. */
function ytChatEvery(c) {
  const on = G.sources(G.liveScene()), shown = on.some((x) => x.type === "chat" && x.visible !== false);
  if (shown || chatBoxes().some((b) => b.ownerDocument.visibilityState !== "hidden")) return 1000 * YT_CHAT_SECS[Math.min(3, Math.floor((4 * ytUnits(c).used) / YT_SHARE))];
  return on.some((x) => x.type === "alert") || commandsOf(c).some((x) => x.reply) ? 60000 : Infinity;
}
/** A new broadcast has a chat of its own: what was wrong with the last one's does not count for it. */
function ytChatAnew(c) { if (chat.yt.state === "error") { chat.yt = conn(); chatStart(c); } }
/** Where the chat was read up to. Not in `chat.yt`: a chat that starts again has to wait as long, and goes on from there. */
let ytRead = { id: "", page: "", at: 0, wait: 0, done: 0 };
/** Ask YouTube for new chat messages when it is time to. Waits (without asking YouTube) until the stream's chat is known. */
async function ytPoll(c) {
  const x = chat.yt;
  clearTimeout(x.retry); x.retry = 0;
  if (!chatWanted() || !ytChatOn(c) || x.state === "error") return;
  const id = G.status().running && ytLive.run === G.status().started ? ytLive.chat || "" : "";
  if (!id) { if (x.state !== "waiting") { x.state = "waiting"; paintChat(c); } x.retry = setTimeout(() => ytPoll(c), 5000); return; }
  x.chatId = id;
  if (ytRead.id !== id) ytRead = { id, page: "", at: 0, wait: 0, done: 0 };
  else if (ytRead.page && x.state !== "on") { x.state = "on"; paintChat(c); }
  const later = () => { x.retry = setTimeout(() => ytPoll(c), clamp(ytRead.at + Math.max(ytRead.wait, ytChatEvery(c)) - Date.now(), 0, 5000)); };
  if (Date.now() - ytRead.at < Math.max(ytRead.wait, ytChatEvery(c))) return later();
  const may = await ytMayRead(c);
  if (chat.yt !== x) return;
  if (!may) return failed(c, "yt", t("The YouTube chat limit for today is reached. The chat comes back after midnight Pacific time."));
  ytRead.at = Date.now();
  const q = new URLSearchParams({ liveChatId: id, part: "snippet,authorDetails", maxResults: "200" });
  if (ytRead.page) q.set("pageToken", ytRead.page);
  let r;
  try { r = await ytApi(c, "GET", `liveChat/messages?${q}`); } catch (e) { r = { status: 0, data: {} }; }
  if (chat.yt !== x || !ytChatOn(c)) return;
  if (r.status === 200) {
    Object.assign(x, { state: "on", error: "", tries: 0 });
    const old = ytRead.at - ytRead.done > YT_CHAT_OLD_MS;
    Object.assign(ytRead, { page: r.data.nextPageToken || ytRead.page, wait: +r.data.pollingIntervalMillis || 0, done: ytRead.at });
    for (const it of r.data.items || []) ytItem(c, it, old);
    paintChat(c); chatTexts(c);
    return later();
  }
  const why = ytReason(r);
  if (ytSpent(r)) return failed(c, "yt", t("Glint's YouTube allowance for today is used up. YouTube chat comes back after midnight Pacific time."));
  if (why === "liveChatEnded") return failed(c, "yt", t("This stream's YouTube chat has ended."));
  if (why === "liveChatDisabled") return failed(c, "yt", t("Chat is switched off for this stream on YouTube."));
  // A chat that is not ready yet, a token being renewed, no connection: asked again, less and less often.
  if (why === "pageTokenInvalid" || why === "invalidPageToken") ytRead.page = "";
  x.state = "connecting"; x.error = ytWhy(r, String(r.status || ""));
  x.retry = setTimeout(() => ytPoll(c), Math.min(60000, 10000 * 2 ** x.tries++));
  paintChat(c);
}
/** One thing from YouTube's chat: a message, a Super Chat, a new member, a deleted message, a ban. `old`: from before Glint was reading (no alerts, no commands). */
function ytItem(c, it, old) {
  const s = it.snippet || {}, a = it.authorDetails || {}, name = a.displayName || "";
  if (chat.msgs.some((m) => m.site === "youtube" && m.id === it.id)) return;
  const badges = [a.isChatOwner && "broadcaster", a.isChatModerator && "moderator", a.isChatSponsor && "member"].filter(Boolean);
  if (a.isChatModerator) chat.mods.add(`youtube:${a.channelId}`);
  const say = (text) => text && addMsg(c, { site: "youtube", id: it.id, uid: a.channelId || "", login: a.channelId || "", name, color: "", badges, frags: [{ type: "text", text }], reply: "", gone: false }, old);
  const d = (k) => s[k] || {};
  if (s.type === "textMessageEvent") return say(d("textMessageDetails").messageText || s.displayMessage || "");
  if (s.type === "messageDeletedEvent") { const x = chat.msgs.find((m) => m.site === "youtube" && m.id === d("messageDeletedDetails").deletedMessageId); if (x) x.gone = true; return; }
  if (s.type === "userBannedEvent") { const uid = (d("userBannedDetails").bannedUserDetails || {}).channelId; for (const m of chat.msgs) if (m.site === "youtube" && m.uid === uid) m.gone = true; return; }
  if (old) return;
  if (s.type === "superChatEvent") { alert(c, "bits", "youtube", t("{name} sent a Super Chat ({amount})", { name, amount: d("superChatDetails").amountDisplayString || "" }), { name, amount: d("superChatDetails").amountDisplayString || "", value: (+d("superChatDetails").amountMicros || 0) / 1e6, message: d("superChatDetails").userComment || "" }); say(d("superChatDetails").userComment); }
  else if (s.type === "superStickerEvent") alert(c, "bits", "youtube", t("{name} sent a Super Sticker ({amount})", { name, amount: d("superStickerDetails").amountDisplayString || "" }), { name, amount: d("superStickerDetails").amountDisplayString || "", value: (+d("superStickerDetails").amountMicros || 0) / 1e6 });
  else if (s.type === "newSponsorEvent") alert(c, "sub", "youtube", t("{name} became a member", { name }), { name, months: 1 });
  else if (s.type === "memberMilestoneChatEvent") { alert(c, "sub", "youtube", t("{name} has been a member for {n} months", { name, n: d("memberMilestoneChatDetails").memberMonth || 1 }), { name, months: d("memberMilestoneChatDetails").memberMonth || 1, message: d("memberMilestoneChatDetails").userComment || "" }); say(d("memberMilestoneChatDetails").userComment); }
  else if (s.type === "membershipGiftingEvent") alert(c, "gift", "youtube", t("{name} gifted {n} memberships", { name, n: d("membershipGiftingDetails").giftMembershipsCount || 1 }), { name, count: d("membershipGiftingDetails").giftMembershipsCount || 1 });
}

/* Kick */
/** The channel's chat room on Kick: asked once from kick.com and kept. */
async function kkRoom(c) {
  const d = destsOf(c).kick;
  if (d.room && d.roomOf === d.channel) return d;
  const r = await twCall(c, { url: `https://kick.com/api/v2/channels/${encodeURIComponent(d.channel)}`, headers: ["Accept: application/json"] });
  const room = r.data && r.data.chatroom && r.data.chatroom.id;
  if (r.status !== 200 || !room) throw Object.assign(new Error(r.status === 404 ? t("Kick has no channel called {name}", { name: d.channel }) : t("Kick did not let Glint read the chat ({status})", { status: r.status })), { none: r.status === 404 });
  Object.assign(d, { room: String(room), roomOf: d.channel, chanId: String(r.data.id || "") });
  c.save();
  return d;
}
async function kkOpen(c) {
  const x = chat.kk;
  if (x.opening) return;
  x.opening = true; x.state = "connecting"; paintChat(c);
  let d, no;
  try { d = await kkRoom(c); } catch (e) { no = e; }
  x.opening = false;
  if (chat.kk !== x) return;
  if (no) return (no.none ? failed : lost)(c, "kk", String(no.message || no));
  let ws;
  try { ws = new WebSocket(PUSHER); } catch (e) { return failed(c, "kk", String(e.message || e)); }
  chat.kk.ws = ws; chat.kk.seen = Date.now();
  ws.onmessage = (ev) => {
    if (chat.kk.ws !== ws) return;
    chat.kk.seen = Date.now();
    let m;
    try { m = JSON.parse(ev.data); } catch (e) { return; }
    if (m.event === "pusher:connection_established") {
      ws.send(JSON.stringify({ event: "pusher:subscribe", data: { auth: "", channel: `chatrooms.${d.room}.v2` } }));
      if (d.chanId) ws.send(JSON.stringify({ event: "pusher:subscribe", data: { auth: "", channel: `channel.${d.chanId}` } }));
    } else if (m.event === "pusher_internal:subscription_succeeded") { chat.kk.state = "on"; chat.kk.tries = 0; chat.kk.error = ""; paintChat(c); }
    else if (m.event === "pusher:ping") ws.send(JSON.stringify({ event: "pusher:pong", data: {} }));
    else if (m.event && m.event.startsWith("App\\Events\\")) { let data = m.data; try { data = typeof data === "string" ? JSON.parse(data) : data; } catch (e) { return; } kkEvent(c, m.event.slice(11), data || {}); }
  };
  ws.onclose = () => { if (chat.kk.ws === ws) lost(c, "kk"); };
}
/** Kick writes its emotes into the text as [emote:ID:name]. */
function kkFrags(text) {
  const out = [], re = /\[emote:(\d+):([^\]]*)\]/g;
  let at = 0, m;
  while ((m = re.exec(text))) { if (m.index > at) out.push({ type: "text", text: text.slice(at, m.index) }); out.push({ type: "kick-emote", id: m[1], text: m[2] }); at = re.lastIndex; }
  if (at < text.length) out.push({ type: "text", text: text.slice(at) });
  return out;
}
function kkEvent(c, type, e) {
  if (type === "ChatMessageEvent") {
    const who = e.sender || {}, badges = ((who.identity && who.identity.badges) || []).map((b) => b.type);
    if (badges.includes("moderator")) chat.mods.add(`kick:${who.id}`);
    return addMsg(c, { site: "kick", id: String(e.id), uid: String(who.id || ""), login: who.slug || who.username, name: who.username || who.slug || "", color: who.identity && who.identity.color, badges, frags: kkFrags(String(e.content || "")), reply: e.metadata && e.metadata.original_sender ? e.metadata.original_sender.username : "", gone: false });
  }
  if (type === "MessageDeletedEvent") { const id = String((e.message && e.message.id) || e.id || ""); const x = chat.msgs.find((v) => v.site === "kick" && v.id === id); if (x) x.gone = true; }
  else if (type === "UserBannedEvent") { const uid = String((e.user && e.user.id) || ""); for (const x of chat.msgs) if (x.site === "kick" && x.uid === uid) x.gone = true; }
  else if (type === "ChatroomClearEvent") { for (const x of chat.msgs) if (x.site === "kick") x.gone = true; }
  else if (type === "SubscriptionEvent") alert(c, "sub", "kick", e.months > 1 ? t("{name} subscribed for {n} months", { name: e.username, n: e.months }) : t("{name} subscribed", { name: e.username }), { name: e.username, months: e.months || 1 });
  else if (type === "GiftedSubscriptionsEvent") alert(c, "gift", "kick", t("{name} gifted {n} subs", { name: e.gifter_username || t("Someone"), n: (e.gifted_usernames || []).length || 1 }), { name: e.gifter_username || t("Someone"), count: (e.gifted_usernames || []).length || 1 });
  else if (type === "StreamHostEvent") alert(c, "raid", "kick", t("{name} is raiding with {n} viewers", { name: e.host_username, n: e.number_viewers || 0 }), { name: e.host_username, count: e.number_viewers || 0 });
  else if (type === "FollowersUpdated" && e.followed && e.username) alert(c, "follow", "kick", t("{name} followed", { name: e.username }), { name: e.username });
  else return;
  paintChat(c);
  chatTexts(c);
}

/* ---------- alerts, chat commands, timed messages, channel points ---------- */
const ALERT_KINDS = ["follow", "sub", "gift", "bits", "raid"];
const ALERT_ANIMS = ["fade", "slide", "pop", "none"];
const ALERT_VARS = { follow: ["{name}"], sub: ["{name}", "{months}", "{message}"], gift: ["{name}", "{count}"], bits: ["{name}", "{amount}", "{message}"], raid: ["{name}", "{count}"] };
const ALERT_MIN = { gift: "count", bits: "value", raid: "count" };
const ALERT_SAMPLE = { name: "Glint", months: 3, count: 5, amount: "100 bits", value: 100, message: "GG" };
const ALERT_FADE = 0.5;
function alertsOf(c) {
  const a = (c.s.alerts = { ...(c.s.alerts && typeof c.s.alerts === "object" ? c.s.alerts : {}) });
  const str = (v, n) => (typeof v === "string" ? v.slice(0, n) : "");
  const secs = (v, d, lo, hi) => clamp(Math.round(num(v, d) * 10) / 10, lo, hi);
  const oldSecs = num(a.secs, 6);
  for (const k of ALERT_KINDS) {
    const v = a[k], o = v && typeof v === "object" ? v : { on: v !== false };
    a[k] = { on: o.on !== false, text: str(o.text, 200), image: str(o.image, 600), image_name: str(o.image_name, 120), sound: str(o.sound, 600), sound_name: str(o.sound_name, 120),
      vol: clamp(Math.round(num(o.vol, 80)), 0, 100), anim: ALERT_ANIMS.includes(o.anim) ? o.anim : "fade", min: ALERT_MIN[k] ? clamp(num(o.min, 0), 0, 1e6) : 0,
      secs: secs(o.secs, oldSecs, 1, 60), fade_in: secs(o.fade_in, ALERT_FADE, 0, 5), fade_out: secs(o.fade_out, ALERT_FADE, 0, 5) };
  }
  delete a.secs;
  a.delay = secs(a.delay, 0, 0, 30);
  return a;
}
const alertText = (tpl, v) => tpl.replace(/\{(name|months|count|amount|message)\}/g, (_, k) => String(v[k] ?? "")).replace(/\s+/g, " ").trim();
function alert(c, kind, site, text, v = {}, test = false) {
  const a = alertsOf(c), k = a[kind];
  if (!test) {
    chat.msgs.push({ site, kind: "event", id: rid("ev"), text, alert: kind, frags: [], badges: [], gone: false });
    chat.feed.unshift({ id: rid("fd"), kind, site, text, v, at: Date.now() });
    chat.feed.length = Math.min(chat.feed.length, 60);
    G.redrawDocks();
  }
  if (!k.on && !test) return;
  if (!test && k.min && ALERT_MIN[kind] && +(v[ALERT_MIN[kind]] || 0) < k.min) return;
  const queue = () => { chat.alerts.push({ kind, site, text: k.text ? alertText(k.text, v) || text : text, image: k.image, sound: k.sound, vol: k.vol, anim: k.anim, secs: k.secs, fade_in: k.fade_in, fade_out: k.fade_out }); if (!chat.alertTimer) nextAlert(c); };
  if (a.delay && !test) setTimeout(queue, a.delay * 1000); else queue();
}
function nextAlert(c) {
  const cur = chat.alerts.shift() || null;
  chat.alertCur = cur; chat.alertNow = cur ? cur.text : "";
  pushTexts(c);
  G.alert(cur);
  chat.alertTimer = cur ? setTimeout(() => { chat.alertTimer = 0; chat.alertCur = null; chat.alertNow = ""; pushTexts(c); G.alert(null); if (chat.alerts.length) setTimeout(() => nextAlert(c), 400); }, cur.secs * 1000) : 0;
}
const plainText = (m) => (m.frags || []).map((f) => f.text || "").join("");
const isMod = (m) => m.badges.includes("moderator") || m.badges.includes("broadcaster");
const LEVELS = ["everyone", "subscriber", "vip", "moderator", "owner"];
const LEVEL_NAMES = { everyone: "Everyone", subscriber: "Subscribers", vip: "VIPs", moderator: "Moderators", owner: "Only me" };
const cmdName = (v) => `!${String(v || "").trim().replace(/^!+/, "").replace(/\s+/g, "").toLowerCase().slice(0, 24)}`;
function commandsOf(c) {
  const list = Array.isArray(c.s.commands) ? c.s.commands : [];
  c.s.commands = list.filter((x) => x && typeof x === "object").slice(0, 100).map((x) => ({
    cmd: cmdName(x.cmd), reply: String(x.reply || "").slice(0, 400),
    level: LEVELS.includes(x.level) ? x.level : "everyone",
    cd: clamp(Math.round(num(x.cd, 5)), 0, 3600),
    alias: String(x.alias || "").split(/[\s,]+/).filter(Boolean).map(cmdName).filter((a) => a !== "!").slice(0, 5).join(" "),
    count: Math.max(0, Math.round(num(x.count, 0))),
  }));
  return c.s.commands;
}
const rankOf = (m) => (m.badges.includes("broadcaster") ? 4 : m.badges.includes("moderator") ? 3 : m.badges.includes("vip") ? 2 : m.badges.some((b) => ["subscriber", "member", "founder"].includes(b)) ? 1 : 0);
function fillReply(c, cmd, m, args) {
  const up = G.status().running ? durWords((Date.now() - (G.status().started || Date.now())) / 1000) : t("offline");
  const acc = m.site === "twitch" ? twAccount(c) : m.site === "youtube" ? ytAccount(c) : kickAccount(c);
  const vars = {
    user: m.name, touser: args[0] ? args[0].replace(/^@/, "") : m.name, query: args.join(" "), count: String(cmd.count),
    uptime: up, channel: (acc && (acc.name || acc.login)) || "", game: c.s.tw_category || "", title: c.s.tw_title || "",
  };
  let out = cmd.reply.replace(/\{user\}/gi, m.name);
  out = out.replace(/\$\((\w+)(?:\s+([^)]*))?\)/g, (all, k, arg) => {
    k = k.toLowerCase();
    if (/^[1-9]$/.test(k)) return args[+k - 1] || "";
    if (k === "randnum") { const [a, b] = String(arg || "1,100").split(",").map((v) => Math.round(+v)); const lo = Number.isFinite(a) ? a : 1, hi = Number.isFinite(b) ? b : 100; return String(lo + Math.floor(Math.random() * (Math.max(lo, hi) - lo + 1))); }
    if (k === "time") { try { return new Date().toLocaleTimeString([], { timeZone: (arg || "").trim() || undefined, hour: "2-digit", minute: "2-digit" }); } catch (e) { return new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); } }
    if (k === "urlfetch" || k === "eval" || k === "customapi") return "";
    return Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : all;
  });
  return out.slice(0, 500);
}
function editFromChat(c, m, word, args) {
  const list = commandsOf(c);
  let verb = word === "!addcom" ? "add" : word === "!editcom" ? "edit" : word === "!delcom" ? "delete" : (args.shift() || "").toLowerCase();
  if (verb === "remove" || verb === "del") verb = "delete";
  if (!verb || verb === "list") return say(c, m.site, list.filter((x) => x.cmd !== "!" && x.reply).length ? `${t("Commands:")} ${list.filter((x) => x.cmd !== "!" && x.reply).map((x) => x.cmd).join(", ")}` : t("No commands yet")).catch(() => {});
  if (!["add", "edit", "delete"].includes(verb) || rankOf(m) < 3) return;
  const name = cmdName(args.shift());
  if (name === "!" || ["!commands", "!addcom", "!editcom", "!delcom", "!clip", "!title", "!game"].includes(name)) return;
  const opts = {};
  while (args[0] && /^-(ul|userlevel|cd|cooldown|a|alias)=/i.test(args[0])) { const [k, v] = args.shift().slice(1).split("="); opts[k.toLowerCase()] = v; }
  const text = args.join(" ").slice(0, 400), have = list.find((x) => x.cmd === name);
  const apply = (x) => {
    const ul = String(opts.ul || opts.userlevel || "").toLowerCase().replace(/^(mod|moderators?)$/, "moderator").replace(/^(subs?|subscribers?|regular)$/, "subscriber").replace(/^(vips?)$/, "vip").replace(/^(owners?|broadcaster)$/, "owner");
    if (LEVELS.includes(ul)) x.level = ul;
    if (opts.cd || opts.cooldown) x.cd = clamp(Math.round(num(opts.cd || opts.cooldown, x.cd)), 0, 3600);
    if (opts.a || opts.alias) x.alias = String(opts.a || opts.alias).split(",").map(cmdName).join(" ");
    if (text) x.reply = text;
  };
  if (verb === "add") {
    if (have) return say(c, m.site, t("{cmd} is already a command", { cmd: name })).catch(() => {});
    if (!text) return;
    const x = { cmd: name, reply: "", level: "everyone", cd: 5, alias: "", count: 0 };
    apply(x); list.push(x);
  } else if (verb === "edit") {
    if (!have) return say(c, m.site, t("There is no {cmd}", { cmd: name })).catch(() => {});
    apply(have);
  } else {
    if (!have) return say(c, m.site, t("There is no {cmd}", { cmd: name })).catch(() => {});
    list.splice(list.indexOf(have), 1);
  }
  c.save();
  say(c, m.site, verb === "add" ? t("{cmd} added", { cmd: name }) : verb === "edit" ? t("{cmd} changed", { cmd: name }) : t("{cmd} deleted", { cmd: name })).catch(() => {});
}
function timersOf(c) {
  const list = Array.isArray(c.s.timers) ? c.s.timers : [];
  c.s.timers = list.filter((x) => x && typeof x === "object").slice(0, 10).map((x) => ({ text: String(x.text || "").slice(0, 400), mins: clamp(Math.round(num(x.mins, 15)), 2, 240) }));
  return c.s.timers;
}
function rewardsOf(c) {
  const list = Array.isArray(c.s.rewards) ? c.s.rewards : [];
  c.s.rewards = list.filter((x) => x && typeof x === "object").slice(0, 20).map((x) => ({ title: String(x.title || "").slice(0, 60), act: ["scene", "clip", "show"].includes(x.act) ? x.act : "clip", scene: String(x.scene || ""), source: String(x.source || ""), secs: clamp(Math.round(num(x.secs, 10)), 2, 300) }));
  return c.s.rewards;
}
/** Say something in one chat, as the signed-in account. */
async function say(c, site, text, reply, typed) {
  text = String(text || "").slice(0, 500);
  if (!text) return { ok: false, why: "" };
  const now = Date.now();
  if (!typed) chat.ownEchoes = (chat.ownEchoes || []).filter((x) => now - x[1] < 30000).concat([[text.trim(), now]]);
  if (site === "twitch") {
    const acc = twAccount(c);
    if (!acc) return { ok: false, why: t("Connect your Twitch account") };
    const body = { broadcaster_id: acc.id, sender_id: acc.id, message: text };
    if (reply) body.reply_parent_message_id = reply;
    const r = await twApi(c, "POST", "chat/messages", body);
    const res = r.data && r.data.data && r.data.data[0];
    if (r.status !== 200 || !res) return { ok: false, why: (r.data && r.data.message) || String(r.status) };
    return res.is_sent ? { ok: true } : { ok: false, why: (res.drop_reason && res.drop_reason.message) || "" };
  }
  if (site === "youtube") {
    if (!chat.yt.chatId) return { ok: false, why: t("YouTube's chat is not open yet") };
    if (!typed && ytUnits(c).used >= YT_SHARE) return { ok: false, why: "" };
    const r = await ytApi(c, "POST", "liveChat/messages?part=snippet", { snippet: { liveChatId: chat.yt.chatId, type: "textMessageEvent", textMessageDetails: { messageText: text.slice(0, 200) } } });
    return r.status === 200 ? { ok: true } : { ok: false, why: ytWhy(r, String(r.status)) };
  }
  const acc = kickAccount(c);
  if (!acc) return { ok: false, why: t("Connect your Kick account") };
  const body = { content: text, type: "user", broadcaster_user_id: +acc.id };
  if (reply) body.reply_to_message_id = reply;
  const r = await kickApi(c, "POST", "chat", body);
  return r.status >= 200 && r.status < 300 ? { ok: true } : { ok: false, why: kickWhy(r, String(r.status)) };
}
/** A chat message came in: a command, or !clip from a moderator. */
function heard(c, m) {
  const text = plainText(m).trim(), low = text.toLowerCase(), word = low.split(/\s+/)[0];
  if (!word.startsWith("!") || !text) return;
  const own = (chat.ownEchoes || []).findIndex((x) => x[0] === text && Date.now() - x[1] < 30000);
  if (own >= 0) { chat.ownEchoes.splice(own, 1); return; }
  const now = Date.now(), key = `${m.site}:${word}`;
  const edits = ["!commands", "!addcom", "!editcom", "!delcom"].includes(word), tells = word === "!title" || word === "!game";
  const free = (edits || tells) && rankOf(m) >= 3;
  if (!free && now - (chat.said[key] || 0) < (word === "!clip" ? 10000 : 1000)) return;
  if (word === "!clip" && c.s.clip_cmd !== false && isMod(m)) {
    chat.said[key] = now + 10000; // twenty seconds between clips
    c.invoke("clip_now", { seconds: typeof quickSecs === "function" ? quickSecs() : 30 })
      .then(() => { ctx.flash(t("Clip saved from chat by {name}", { name: m.name })); say(c, m.site, t("Clip saved")).catch(() => {}); })
      .catch((e) => say(c, m.site, `${t("Could not save the clip:")} ${String(e.message || e).slice(0, 120)}`).catch(() => {}));
    return;
  }
  const args = text.split(/\s+/).slice(1);
  if (edits) {
    if (!free && (word !== "!commands" || !["", "list"].includes((args[0] || "").toLowerCase()))) return;
    if (!free) chat.said[key] = now + 4000;
    return editFromChat(c, m, word, args);
  }
  if (tells && !commandsOf(c).some((x) => x.cmd === word)) {
    if (!free) chat.said[key] = now + 4000; // five seconds between answers
    if (args.length && rankOf(m) >= 3 && m.site === "twitch") { slash(c, `/${word.slice(1)} ${args.join(" ")}`).then(() => say(c, m.site, word === "!title" ? t("Title: {title}", { title: c.s.tw_title || "" }) : t("Category: {name}", { name: c.s.tw_category || "" })).catch(() => {})); return; }
    say(c, m.site, word === "!title" ? t("Title: {title}", { title: c.s.tw_title || "" }) : t("Category: {name}", { name: c.s.tw_category || "" })).catch(() => {});
    return;
  }
  const cmd = commandsOf(c).find((x) => x.cmd !== "!" && x.reply && (x.cmd === word || x.alias.split(" ").includes(word)));
  if (!cmd || rankOf(m) < LEVELS.indexOf(cmd.level)) return;
  const ckey = `${m.site}:${cmd.cmd}`;
  if (now - (chat.said[ckey] || 0) < cmd.cd * 1000) return;
  chat.said[ckey] = now;
  cmd.count++; c.save();
  say(c, m.site, fillReply(c, cmd, m, args)).catch(() => {});
}
const MOD_SCOPES = ["channel:manage:vips", "moderator:manage:chat_settings", "moderator:manage:shoutouts", "moderator:manage:announcements", "channel:manage:raids", "moderator:manage:warnings"];
const twHas = (c, scope) => { const acc = twAccount(c); return !!acc && scopesOf(acc).includes(scope); };
const SLASH = [
  ["ban", "/ban {user} [reason]", "Ban someone from the chat", "moderator:manage:banned_users"],
  ["unban", "/unban {user}", "Lift a ban or a timeout", "moderator:manage:banned_users"],
  ["timeout", "/timeout {user} [10m] [reason]", "Timeout: seconds, or 1m, 1h, 1d (10 minutes when left out)", "moderator:manage:banned_users"],
  ["untimeout", "/untimeout {user}", "End a timeout", "moderator:manage:banned_users"],
  ["warn", "/warn {user} {reason}", "Warn someone (they must accept it to chat again)", "moderator:manage:warnings"],
  ["mod", "/mod {user}", "Make someone a moderator", "channel:manage:moderators"],
  ["unmod", "/unmod {user}", "Remove a moderator", "channel:manage:moderators"],
  ["vip", "/vip {user}", "Make someone a VIP", "channel:manage:vips"],
  ["unvip", "/unvip {user}", "Remove a VIP", "channel:manage:vips"],
  ["clear", "/clear", "Clear the chat for everyone", "moderator:manage:chat_messages"],
  ["slow", "/slow [30]", "Slow mode: seconds between messages (3 to 120)", "moderator:manage:chat_settings"],
  ["slowoff", "/slowoff", "Slow mode off", "moderator:manage:chat_settings"],
  ["followers", "/followers [10m]", "Followers-only mode, for those following at least this long", "moderator:manage:chat_settings"],
  ["followersoff", "/followersoff", "Followers-only mode off", "moderator:manage:chat_settings"],
  ["subscribers", "/subscribers", "Subscribers-only mode", "moderator:manage:chat_settings"],
  ["subscribersoff", "/subscribersoff", "Subscribers-only mode off", "moderator:manage:chat_settings"],
  ["emoteonly", "/emoteonly", "Emote-only mode", "moderator:manage:chat_settings"],
  ["emoteonlyoff", "/emoteonlyoff", "Emote-only mode off", "moderator:manage:chat_settings"],
  ["uniquechat", "/uniquechat", "Unique-chat mode: no repeated messages", "moderator:manage:chat_settings"],
  ["uniquechatoff", "/uniquechatoff", "Unique-chat mode off", "moderator:manage:chat_settings"],
  ["shoutout", "/shoutout {user}", "Shoutout another streamer (also /so)", "moderator:manage:shoutouts"],
  ["announce", "/announce {message}", "An announcement (also /announceblue, green, orange, purple)", "moderator:manage:announcements"],
  ["raid", "/raid {channel}", "Raid another channel", "channel:manage:raids"],
  ["unraid", "/unraid", "Cancel the raid", "channel:manage:raids"],
  ["title", "/title {title}", "Change the stream's title", "channel:manage:broadcast"],
  ["game", "/game {category}", "Change the stream's category (also /category)", "channel:manage:broadcast"],
  ["marker", "/marker [description]", "A stream marker at this moment, for highlights", "channel:manage:broadcast"],
];
const SLASH_ALIAS = { so: "shoutout", category: "game", announceblue: "announce", announcegreen: "announce", announceorange: "announce", announcepurple: "announce", r9kbeta: "uniquechat", r9kbetaoff: "uniquechatoff", emoteonlyoff: "emoteonlyoff" };
function durSecs(v) {
  const m = /^(\d+)\s*([smhdw]?)$/i.exec(String(v || "").trim());
  return m ? +m[1] * { "": 1, s: 1, m: 60, h: 3600, d: 86400, w: 604800 }[m[2].toLowerCase()] : NaN;
}
const userArg = (v) => String(v || "").trim().replace(/^@/, "").toLowerCase();
async function twUser(c, login) {
  login = userArg(login);
  if (!/^\w{1,25}$/.test(login)) return null;
  const seen = [...chat.msgs].reverse().find((m) => m.site === "twitch" && m.uid && String(m.login || "").toLowerCase() === login);
  if (seen) return { id: seen.uid, name: seen.name };
  const r = await twApi(c, "GET", `users?login=${encodeURIComponent(login)}`);
  const u = r.status === 200 && r.data.data && r.data.data[0];
  return u ? { id: u.id, name: u.display_name || u.login } : null;
}
function modNote(c, text) {
  chat.msgs.push({ site: "twitch", kind: "event", id: rid("ev"), text, frags: [], badges: [], gone: false });
  chat.stick = true; paintChat(c);
}
async function slash(c, text) {
  const m = /^\/(\w+)\s*([\s\S]*)$/.exec(text.trim());
  if (!m) return false;
  const typed = m[1].toLowerCase(), name = SLASH_ALIAS[typed] || typed, rest = m[2].trim(), args = rest.split(/\s+/).filter(Boolean);
  const def = SLASH.find((x) => x[0] === name);
  if (!def) { c.flash(t("Unknown command /{name}. Type / to see them.", { name: typed }), true); return true; }
  const acc = twAccount(c);
  if (!acc || !destsOf(c).twitch.on) { c.flash(t("Moderation commands work with your Twitch chat: connect Twitch on the Stream page"), true); return true; }
  if (def[3] && !twHas(c, def[3])) { c.flash(t("Connect Twitch once more on the Stream page to allow /{name}", { name: name }), true); return true; }
  const q = (o) => new URLSearchParams(o).toString(), me = { broadcaster_id: acc.id, moderator_id: acc.id };
  const need = async () => { const u = await twUser(c, args[0]); if (!u) c.flash(args[0] ? t("No Twitch user called {name}", { name: userArg(args[0]) }) : t("Who? {usage}", { usage: def[1] }), true); return u; };
  const ok = (r, codes, line) => {
    if (codes.includes(r.status)) { modNote(c, line); return true; }
    c.flash(`${t("Twitch said no:")} ${(r.data && r.data.message) || r.status}`, true); return false;
  };
  const settings = (body, line) => twApi(c, "PATCH", `chat/settings?${q(me)}`, body).then((r) => ok(r, [200], line));
  try {
    if (name === "ban" || name === "timeout") {
      const u = await need(); if (!u) return true;
      let secs = name === "timeout" ? durSecs(args[1]) : NaN, reason = args.slice(name === "timeout" && Number.isFinite(secs) ? 2 : 1).join(" ");
      if (name === "timeout" && !Number.isFinite(secs)) secs = 600;
      if (name === "timeout") secs = clamp(secs, 1, 1209600);
      const data = { user_id: u.id, ...(name === "timeout" ? { duration: secs } : {}), ...(reason ? { reason: reason.slice(0, 500) } : {}) };
      if (ok(await twApi(c, "POST", `moderation/bans?${q(me)}`, { data }), [200], name === "ban" ? t("{name} is banned", { name: u.name }) : t("{name} is timed out for {time}", { name: u.name, time: durWords(secs) })) && name === "ban") chat.banned.add(`twitch:${u.id}`);
    } else if (name === "unban" || name === "untimeout") {
      const u = await need(); if (!u) return true;
      if (ok(await twApi(c, "DELETE", `moderation/bans?${q({ ...me, user_id: u.id })}`), [204], name === "unban" ? t("{name} is unbanned", { name: u.name }) : t("{name}'s timeout is over", { name: u.name }))) chat.banned.delete(`twitch:${u.id}`);
    } else if (name === "warn") {
      const u = await need(); if (!u) return true;
      const reason = args.slice(1).join(" ");
      if (!reason) { c.flash(t("Say why: {usage}", { usage: def[1] }), true); return true; }
      ok(await twApi(c, "POST", `moderation/warnings?${q(me)}`, { data: { user_id: u.id, reason: reason.slice(0, 500) } }), [200], t("{name} is warned", { name: u.name }));
    } else if (name === "mod" || name === "unmod") {
      const u = await need(); if (!u) return true;
      if (ok(await twApi(c, name === "mod" ? "POST" : "DELETE", `moderation/moderators?${q({ broadcaster_id: acc.id, user_id: u.id })}`), [204], name === "mod" ? t("{name} is a moderator now", { name: u.name }) : t("{name} is no longer a moderator", { name: u.name }))) chat.mods[name === "mod" ? "add" : "delete"](`twitch:${u.id}`);
    } else if (name === "vip" || name === "unvip") {
      const u = await need(); if (!u) return true;
      ok(await twApi(c, name === "vip" ? "POST" : "DELETE", `channels/vips?${q({ broadcaster_id: acc.id, user_id: u.id })}`), [204], name === "vip" ? t("{name} is a VIP now", { name: u.name }) : t("{name} is no longer a VIP", { name: u.name }));
    } else if (name === "clear") {
      if (ok(await twApi(c, "DELETE", `moderation/chat?${q(me)}`), [204], t("Chat cleared"))) { for (const x of chat.msgs) if (x.site === "twitch" && x.kind !== "event") x.gone = true; paintChat(c); }
    } else if (name === "slow") {
      const s = clamp(Number.isFinite(durSecs(args[0])) ? durSecs(args[0]) : 30, 3, 120);
      await settings({ slow_mode: true, slow_mode_wait_time: s }, t("Slow mode on: {n} seconds", { n: s }));
    } else if (name === "slowoff") await settings({ slow_mode: false }, t("Slow mode off"));
    else if (name === "followers") {
      const mins = Number.isFinite(durSecs(args[0])) ? clamp(Math.round(durSecs(args[0]) / 60), 0, 129600) : 0;
      await settings({ follower_mode: true, follower_mode_duration: mins }, mins ? t("Followers-only mode on: following for {time}", { time: durWords(mins * 60) }) : t("Followers-only mode on"));
    } else if (name === "followersoff") await settings({ follower_mode: false }, t("Followers-only mode off"));
    else if (name === "subscribers" || name === "subscribersoff") await settings({ subscriber_mode: name === "subscribers" }, name === "subscribers" ? t("Subscribers-only mode on") : t("Subscribers-only mode off"));
    else if (name === "emoteonly" || name === "emoteonlyoff") await settings({ emote_mode: name === "emoteonly" }, name === "emoteonly" ? t("Emote-only mode on") : t("Emote-only mode off"));
    else if (name === "uniquechat" || name === "uniquechatoff") await settings({ unique_chat_mode: name === "uniquechat" }, name === "uniquechat" ? t("Unique-chat mode on") : t("Unique-chat mode off"));
    else if (name === "shoutout") {
      const u = await need(); if (!u) return true;
      ok(await twApi(c, "POST", `chat/shoutouts?${q({ from_broadcaster_id: acc.id, to_broadcaster_id: u.id, moderator_id: acc.id })}`), [204], t("Shoutout to {name}", { name: u.name }));
    } else if (name === "announce") {
      if (!rest) { c.flash(t("Say what: {usage}", { usage: def[1] }), true); return true; }
      const color = typed.startsWith("announce") && typed.length > 8 ? typed.slice(8) : "primary";
      ok(await twApi(c, "POST", `chat/announcements?${q(me)}`, { message: rest.slice(0, 500), color }), [204], t("Announced"));
    } else if (name === "raid") {
      const u = await need(); if (!u) return true;
      ok(await twApi(c, "POST", `raids?${q({ from_broadcaster_id: acc.id, to_broadcaster_id: u.id })}`), [200], t("Raiding {name}: Twitch sends your viewers over in a few seconds", { name: u.name }));
    } else if (name === "unraid") ok(await twApi(c, "DELETE", `raids?${q({ broadcaster_id: acc.id })}`), [204], t("Raid cancelled"));
    else if (name === "title") {
      if (!rest) { modNote(c, t("Title: {title}", { title: c.s.tw_title || "" })); return true; }
      if (ok(await twApi(c, "PATCH", `channels?${q({ broadcaster_id: acc.id })}`, { title: rest.slice(0, 140) }), [204], t("Title changed to {title}", { title: rest.slice(0, 140) }))) { c.s.tw_title = rest.slice(0, 140); c.save(); }
    } else if (name === "game") {
      if (!rest) { modNote(c, t("Category: {name}", { name: c.s.tw_category || "" })); return true; }
      const s = await twApi(c, "GET", `search/categories?${q({ query: rest, first: 1 })}`);
      const g = s.status === 200 && s.data.data && s.data.data[0];
      if (!g) { c.flash(t("No Twitch category called {name}", { name: rest }), true); return true; }
      if (ok(await twApi(c, "PATCH", `channels?${q({ broadcaster_id: acc.id })}`, { game_id: g.id }), [204], t("Category changed to {name}", { name: g.name }))) { c.s.tw_category = g.name; c.save(); }
    } else if (name === "marker") {
      ok(await twApi(c, "POST", "streams/markers", { user_id: acc.id, ...(rest ? { description: rest.slice(0, 140) } : {}) }), [200], t("Stream marker added"));
    }
  } catch (e) { c.fail(e); }
  return true;
}
function durWords(s) {
  s = Math.max(0, Math.round(s));
  const parts = [[Math.floor(s / 86400), t("day"), t("days")], [Math.floor(s / 3600) % 24, t("hour"), t("hours")], [Math.floor(s / 60) % 60, t("minute"), t("minutes")], [s % 60, t("second"), t("seconds")]];
  const out = parts.filter((p) => p[0]).slice(0, 2).map((p) => `${p[0]} ${p[0] === 1 ? p[1] : p[2]}`);
  return out.join(" ") || `0 ${t("seconds")}`;
}
function slashHtml(c) {
  const d = chat.draft;
  if (!/^\/\w*$/.test(d) || !twAccount(c)) return "";
  const w = d.slice(1).toLowerCase();
  const hits = SLASH.filter((x) => x[0].startsWith(w)).slice(0, 8);
  if (!hits.length) return "";
  return hits.map((x) => `<button class="st-slash-i" data-pact="chat-slash" data-cmd="${x[0]}"><b>${esc(x[1])}</b><span>${esc(t(x[2]))}</span>${x[3] && !twHas(c, x[3]) ? `<em>${t("Connect Twitch again")}</em>` : ""}</button>`).join("");
}
/** Timed messages: while live, each in every chat that can send, every so many minutes. */
function timedMessages(c) {
  if (!G.status().running) { chat.lastTimer = {}; return; }
  timersOf(c).forEach((x, i) => {
    if (!x.text) return;
    const last = chat.lastTimer[i] || (chat.lastTimer[i] = Date.now());
    if (Date.now() - last < x.mins * 60000) return;
    chat.lastTimer[i] = Date.now();
    for (const site of sendTo(c)) say(c, site, x.text).catch(() => {});
  });
}
/** A channel point reward was redeemed: what it is set to do. */
function redeemed(c, title, who) {
  chat.msgs.push({ site: "twitch", kind: "event", id: rid("ev"), text: t("{name} redeemed {reward}", { name: who, reward: title }), frags: [], badges: [], gone: false });
  const r = rewardsOf(c).find((x) => x.title && x.title.toLowerCase() === String(title).toLowerCase());
  if (!r) return;
  if (r.act === "clip") c.invoke("clip_now", { seconds: typeof quickSecs === "function" ? quickSecs() : 30 }).then(() => ctx.flash(t("Clip saved for {name}'s reward", { name: who }))).catch(() => {});
  else if (r.act === "scene") { const sc = G.scenes().find((x) => x.id === r.scene); if (sc) G.switchLive(sc.id); }
  else if (r.act === "show") {
    const x = G.sources(G.liveScene()).find((v) => v.id === r.source);
    if (!x || x.visible) return;
    x.visible = true; c.save(); c.render();
    setTimeout(() => { const y = G.sources(G.liveScene()).find((v) => v.id === r.source); if (y) { y.visible = false; c.save(); c.render(); } }, r.secs * 1000);
  }
}

/* ---------- chat and alerts on the stream ---------- */
/** The chat box's lines: the newest messages that fit, each wrapped to the box's width. */
function chatText(c) {
  const box = G.sources(G.liveScene()).find((x) => x.type === "chat");
  if (!box) return "";
  const { w, h } = G.sizeOf(), px = Math.max(4, Math.round(Math.min(w, h) * box.size));
  const cols = Math.max(8, Math.floor((box.w * w - px * 0.8) / (px * 0.52)));
  const rows = Math.max(1, Math.floor((box.h * h - px * 0.8) / (px * G.LINE)));
  const lines = [];
  for (const m of chat.msgs.filter((x) => !x.gone && x.kind !== "event").slice(-rows)) {
    let line = `${m.name}: ${plainText(m)}`.replace(/[\u{10000}-\u{10FFFF}]/gu, "").replace(/\s+/g, " ").trim();
    while (line.length > cols) { let cut = line.lastIndexOf(" ", cols); if (cut < cols / 2) cut = cols; lines.push(line.slice(0, cut)); line = line.slice(cut).trim(); }
    if (line) lines.push(line);
  }
  return lines.slice(-rows).join("\n");
}
const textsOf = (c) => ({ chat: chatText(c), alert: chat.alertNow.replace(/[\u{10000}-\u{10FFFF}]/gu, "") });
/** Hand Glint the newest chat and alert text while live (a few times a second at most). */
function pushTexts(c) {
  G.pushTexts(textsOf(c));
}
function chatTexts(c) {
  if (chat.textTimer) return;
  chat.textTimer = setTimeout(() => { chat.textTimer = 0; pushTexts(c); }, 300);
}

/* ---------- the chat panel ---------- */
const BADGE = { broadcaster: "Host", moderator: "Mod", vip: "VIP", subscriber: "Sub", member: "Member", og: "OG", founder: "Founder" };
/** One message's words, Twitch's and Kick's emotes as their pictures. */
function fragsHtml(frags) {
  return frags.map((f) => {
    if (f.type === "kick-emote" && /^\d+$/.test(f.id)) return `<img class="st-emote" src="https://files.kick.com/emotes/${f.id}/fullsize" alt="${esc(f.text)}" title="${esc(f.text)}">`;
    const id = f.type === "emote" && f.emote && String(f.emote.id || "");
    return id && /^[\w-]+$/.test(id) ? `<img class="st-emote" src="https://static-cdn.jtvnw.net/emoticons/v2/${id}/default/dark/1.0" alt="${esc(f.text)}" title="${esc(f.text)}">` : esc(f.text || "");
  }).join("");
}
const both = (c) => chatsOn(c).length > 1;
function msgHtml(c, x) {
  const mark = both(c) ? `<span class="st-msite" title="${esc(SITE[x.site].name)}">${LOGO[x.site]}</span>` : "";
  if (x.kind === "event") return `<div class="st-msg-row st-event">${mark}<span>${esc(x.text)}</span></div>`;
  const tw = twAccount(c), kk = kickAccount(c), yt = ytAccount(c);
  const me = (x.site === "twitch" && tw && x.uid === tw.id) || (x.site === "kick" && kk && x.uid === kk.id) || (x.site === "youtube" && yt && x.uid === yt.id);
  const uk = `${x.site}:${x.uid}`, mod = chat.mods.has(uk), banned = chat.banned.has(uk);
  const can = x.site === "twitch" ? !!tw : x.site === "youtube" ? ytChatOn(c) : !!kk;
  const ytUn = x.site !== "youtube" || (banned ? !!chat.ytBans[x.uid] : !mod || !!chat.ytMods[x.uid]); // on YouTube Glint can only undo what it did itself
  const color = /^#[0-9a-f]{6}$/i.test(x.color || "") ? x.color : "var(--accent)";
  const tags = x.badges.filter((b) => BADGE[b]).map((b) => `<i class="st-badge b-${b}">${t(BADGE[b])}</i>`).join("");
  const tools = chat.open !== x.id || !can ? "" : `<div class="st-mtools">
      <button class="btn sm" data-pact="chat-reply" data-mid="${esc(x.id)}">${t("Reply")}</button>
      ${me ? "" : `<button class="btn sm" data-pact="chat-del" data-mid="${esc(x.id)}"${x.gone ? " disabled" : ""}>${t("Delete")}</button>
      <span class="st-tmo" title="${esc(t("Timeout"))}"><span class="st-dim">${t("Timeout")}</span>${[[60, t("1 min")], [600, t("10 min")], [3600, t("1 hour")], [86400, t("1 day")]].map(([s, l]) => `<button class="btn sm" data-pact="chat-timeout" data-secs="${s}" data-mid="${esc(x.id)}">${l}</button>`).join("")}</span>
      ${!banned || ytUn ? `<button class="btn sm${banned ? "" : " danger"}" data-pact="${banned ? "chat-unban" : "chat-ban"}" data-mid="${esc(x.id)}">${banned ? t("Unban") : t("Ban")}</button>` : ""}
      ${x.site !== "kick" && (!mod || ytUn) ? `<button class="btn sm" data-pact="${mod ? "chat-unmod" : "chat-mod"}" data-mid="${esc(x.id)}">${mod ? t("Remove mod") : t("Make mod")}</button>` : ""}
      ${x.site === "twitch" ? `<button class="btn sm" data-pact="${x.badges.includes("vip") ? "chat-unvip" : "chat-vip"}" data-mid="${esc(x.id)}">${x.badges.includes("vip") ? t("Remove VIP") : t("Make VIP")}</button><button class="btn sm" data-pact="chat-so" data-mid="${esc(x.id)}">${t("Shoutout")}</button>` : ""}`}
    </div>`;
  return `<div class="st-msg-row${x.gone ? " gone" : ""}${chat.open === x.id ? " open" : ""}">
    ${x.reply ? `<div class="st-re">${t("Replying to @{name}", { name: esc(x.reply) })}</div>` : ""}
    ${mark}<button class="st-who" data-pact="chat-user" data-mid="${esc(x.id)}" style="color:${color}" title="${esc(can ? t("Reply, delete, timeout or ban") : t("Sign in on the Stream page to answer and moderate"))}">${tags}${esc(x.name)}</button><span class="st-words">${x.gone ? `<i>${t("Message deleted")}</i>` : fragsHtml(x.frags)}</span>
    ${tools}</div>`;
}
/** It has not come about several times in a row. */
const struggles = (x) => x.state === "connecting" && x.tries > 3 && !!x.error;
/** What the chat panel says instead of messages, or "". */
function chatNote(c) {
  const d = destsOf(c);
  if (!chatsOn(c).length) {
    if (d.twitch.on && twAccount(c) && !twCanChat(c)) return t("To use chat, connect Twitch once more.");
    if (d.twitch.on && !twAccount(c)) return t("Connect your Twitch account on the Stream page to see and answer your chat here.");
    if (d.kick.on) return t("Add your Kick channel name on the Stream page to see your chat here.");
    if (d.youtube.on && ytAccount(c) && c.s.yt_chat !== true) return t("YouTube chat is off. Switch on Chat in Glint under YouTube on the Stream page.");
    return d.tiktok.on ? t("Chat works with Twitch, Kick and YouTube. TikTok chat is not in Glint yet.") : t("Chat works with Twitch, Kick and YouTube.");
  }
  if (typeof WebSocket !== "function") return t("This version of Glint cannot open the chat.");
  const states = [twChatOn(c) && chat.tw, kkChatOn(c) && chat.kk, ytChatOn(c) && chat.yt].filter(Boolean);
  if (states.every((x) => x.state === "error")) return states.map((x) => x.error).join(" ");
  if (!chat.msgs.length && states.every((x) => x.state === "waiting" || x.state === "error")) return t("Your YouTube chat shows here once you are live on YouTube.");
  if (!chat.msgs.length && states.some((x) => x.state === "connecting" || x.state === "off")) return [t("Connecting to your chat…"), ...states.filter(struggles).map((x) => x.error)].join(" ");
  return "";
}
/** YouTube's own chat page in the browser: it uses none of the allowance. */
const ytPopBtn = (c) => (ytUp(c) && (c.s.yt_chat !== true || chat.yt.state === "error") ? `<button class="btn sm" data-pact="yt-pop">${t("Open YouTube chat")}</button>` : "");
function chatListParts(c) {
  const note = chatNote(c);
  if (note) return { head: `<div class="st-none st-chat-note">${esc(note)}${twAccount(c) && !twCanChat(c) && destsOf(c).twitch.on ? `<button class="btn sm" data-pact="tw-on">${t("Connect again")}</button>` : chat.tw.state === "error" || chat.kk.state === "error" || chat.yt.state === "error" ? `<button class="btn sm" data-pact="chat-retry">${t("Try again")}</button>` : ""}${ytPopBtn(c)}</div>`, msgs: [] };
  const errs = [(chat.tw.state === "error" || struggles(chat.tw)) && twChatOn(c) && `${SITE.twitch.name}: ${chat.tw.error}`, (chat.kk.state === "error" || struggles(chat.kk)) && kkChatOn(c) && `${SITE.kick.name}: ${chat.kk.error}`, chat.yt.state === "error" && ytChatOn(c) && `${SITE.youtube.name}: ${chat.yt.error}`].filter(Boolean);
  const top = errs.length ? `<div class="st-none st-chat-note">${esc(errs.join(" "))}<button class="btn sm" data-pact="chat-retry">${t("Try again")}</button>${ytPopBtn(c)}</div>` : "";
  if (!chat.msgs.length) return { head: `${top}<div class="st-none st-chat-note">${t("No messages yet. New ones show here.")}</div>`, msgs: [] };
  return { head: top, msgs: chat.msgs };
}
const chatShown = new WeakMap();
function fillChatList(c, list) {
  const { head, msgs } = chatListParts(c);
  const rows = msgs.map((m) => ({ m, html: msgHtml(c, m), el: null }));
  const was = chatShown.get(list);
  if (was && was.head === head && was.rows.every((r) => r.el.parentNode === list)) {
    const keep = new Set(msgs), old = new Map(was.rows.map((r) => [r.m, r]));
    for (const r of was.rows) if (!keep.has(r.m)) r.el.remove();
    for (const r of rows) {
      const o = old.get(r.m);
      if (o && o.html === r.html) { r.el = o.el; continue; }
      const tpl = list.ownerDocument.createElement("template");
      tpl.innerHTML = r.html;
      r.el = tpl.content.firstElementChild;
      if (o) o.el.replaceWith(r.el); else list.append(r.el);
    }
    const base = list.children.length - rows.length;
    if (base >= 0 && rows.every((r, i) => list.children[base + i] === r.el)) { chatShown.set(list, { head, rows }); return; }
  }
  list.innerHTML = head + rows.map((r) => r.html).join("");
  const els = [...list.children].slice(list.children.length - rows.length);
  rows.forEach((r, i) => { r.el = els[i]; });
  chatShown.set(list, { head, rows });
}
function chatHtml(c) {
  const to = sendTo(c), can = to.length > 0 || !!chat.reply;
  const sites = [twChatOn(c) && "twitch", kkChatOn(c) && kickAccount(c) && "kick", ytChatOn(c) && "youtube"].filter(Boolean);
  const pick = sites.length > 1 && !chat.reply ? `<span class="st-chat-to">${sites.map((id) => `<button class="st-ib${to.includes(id) ? " on" : ""}" data-pact="chat-to" data-site="${id}" title="${esc(t("Send to {site}", { site: SITE[id].name }))}">${LOGO[id]}</button>`).join("")}</span>` : "";
  const names = [["twitch", twChatOn(c) && twAccount(c) && (twAccount(c).name || twAccount(c).login)], ["kick", kkChatOn(c) && (kickAccount(c) ? kickAccount(c).name : destsOf(c).kick.channel)], ["youtube", ytChatOn(c) && ytAccount(c).name]].filter((x) => x[1]);
  return `<h3 class="st-chat-h"><span>${t("Chat")}</span><span class="st-dim st-chat-who">${names.map(([id, n]) => `<span title="${esc(SITE[id].name)}">${LOGO[id]}${esc(n)}</span>`).join("")}</span></h3>
    <div class="st-chat-list"></div>
    <div class="st-chat-reply">${chat.reply ? `<span>${t("Replying to @{name}", { name: esc(chat.reply.name) })}</span><button class="st-ib" data-pact="chat-noreply" title="${esc(t("Cancel"))}">${ICON.close}</button>` : ""}</div>
    <div class="st-slash" role="listbox">${slashHtml(c)}</div>
    <div class="st-chat-send">${pick}<input class="field st-chat-in" data-native maxlength="500" spellcheck="true" placeholder="${esc(can ? t("Send a message") : kkChatOn(c) && !kickAccount(c) && !twChatOn(c) ? t("Sign in to Kick to send messages") : "")}" value="${esc(chat.draft)}"${can ? "" : " disabled"}><button class="btn sm primary" data-pact="chat-send"${can ? "" : " disabled"}>${t("Send")}</button></div>`;
}
const chatShapeOf = (c) => JSON.stringify([sendTo(c), !!chat.reply, twChatOn(c), kkChatOn(c), !!kickAccount(c), ytChatOn(c)]);
let chatSoon = null;
function paintChatSoon(c) {
  if (chatSoon) return;
  const run = () => { if (chatSoon) paintChat(c); };
  chatSoon = { frame: requestAnimationFrame(run), timer: setTimeout(run, 100) };
}
function paintChat(c) {
  if (chatSoon) { cancelAnimationFrame(chatSoon.frame); clearTimeout(chatSoon.timer); chatSoon = null; }
  const shape = chatShapeOf(c), stick = chat.stick;
  for (const box of chatBoxes()) {
    const list = box.querySelector(".st-chat-list");
    const atEnd = !list || list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    if (list && shape === box.dataset.shape && box.querySelector(".st-chat-in")) fillChatList(c, list);
    else { box.innerHTML = chatHtml(c); chatAfter(c, box); }
    const l2 = box.querySelector(".st-chat-list");
    if (l2 && (atEnd || stick)) l2.scrollTop = l2.scrollHeight;
  }
  chat.stick = false;
}
function redrawChat(c) { for (const box of chatBoxes()) { box.innerHTML = chatHtml(c); chatAfter(c, box); } }
function chatAfter(c, root) {
  const input = root.querySelector(".st-chat-in"), list = root.querySelector(".st-chat-list");
  root.dataset.shape = chatShapeOf(c);
  if (list) { fillChatList(c, list); list.scrollTop = list.scrollHeight; }
  if (!input) return;
  input.addEventListener("input", () => {
    chat.draft = input.value;
    const box = root.querySelector(".st-slash");
    if (box) box.innerHTML = slashHtml(c);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key !== "Tab" || !/^\/\w*$/.test(input.value)) return;
    const first = root.querySelector(".st-slash [data-cmd]");
    if (!first) return;
    e.preventDefault(); input.value = chat.draft = `/${first.dataset.cmd} `;
    root.querySelector(".st-slash").innerHTML = "";
  });
  root.oncontextmenu = (e) => {
    const who = e.target.closest(".st-who");
    if (!who) return;
    e.preventDefault(); e.stopPropagation();
    chat.open = who.dataset.mid; paintChat(c);
  };
  input.addEventListener("focus", () => { chat.focus = true; });
  input.addEventListener("blur", () => { chat.focus = false; });
  input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); chatSend(c); } });
  if (chat.focus && (!chat.focusDoc || chat.focusDoc === root.ownerDocument)) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
  input.addEventListener("focus", () => { chat.focusDoc = root.ownerDocument; });
}
async function chatSend(c) {
  const text = chat.draft.trim();
  const to = chat.reply ? [chat.reply.site] : sendTo(c);
  if (!text) return;
  if (!chat.reply && /^\/\w/.test(text)) {
    if (await slash(c, text)) { chat.draft = ""; redrawChat(c); }
    return;
  }
  if (!to.length) return;
  try {
    const res = await Promise.all(to.map((site) => say(c, site, site === "youtube" && chat.reply ? `@${chat.reply.name} ${text}` : text, chat.reply && site !== "youtube" ? chat.reply.id : undefined, true).then((r) => ({ site, ...r }))));
    const bad = res.filter((r) => !r.ok);
    if (bad.length) c.flash(bad.map((r) => `${t("{site} did not send it:", { site: SITE[r.site].name })} ${r.why}`).join(" "), true);
    if (bad.length === res.length) return;
    chat.draft = ""; chat.reply = null; chat.stick = true;
    redrawChat(c);
  } catch (e) { c.fail(e); }
}
/** A moderator's action on the person who wrote message `mid`. */
async function chatMod(c, name, mid, secs0) {
  const x = chat.msgs.find((v) => v.id === mid);
  if (!x || x.kind === "event") return;
  const uk = `${x.site}:${x.uid}`;
  if (name === "chat-ban" && typeof c.confirm === "function" && (await c.confirm({ title: t("Ban {name}?", { name: x.name }), text: t("They can no longer chat in your channel until you unban them."), ok: t("Ban"), cancel: t("Cancel") })) !== "yes") return;
  let r, ok = t("Done");
  const secs = clamp(Math.round(+(secs0 || 600)), 1, 1209600), tmo = t("{name} is timed out for {time}", { name: x.name, time: durWords(secs) });
  try {
    if (x.site === "youtube") {
      const live = chat.yt.chatId, who = { channelId: x.uid };
      if (!live || !ytAccount(c)) return;
      if (name === "chat-del") { r = await ytApi(c, "DELETE", `liveChat/messages?id=${encodeURIComponent(x.id)}`); ok = t("Message deleted"); }
      else if (name === "chat-timeout") { r = await ytApi(c, "POST", "liveChat/bans?part=snippet", { snippet: { liveChatId: live, type: "temporary", banDurationSeconds: secs, bannedUserDetails: who } }); ok = tmo; }
      else if (name === "chat-ban") { r = await ytApi(c, "POST", "liveChat/bans?part=snippet", { snippet: { liveChatId: live, type: "permanent", bannedUserDetails: who } }); ok = t("{name} is banned", { name: x.name }); if (r.status === 200 && r.data.id) { chat.banned.add(uk); chat.ytBans[x.uid] = r.data.id; } }
      else if (name === "chat-unban" && chat.ytBans[x.uid]) { r = await ytApi(c, "DELETE", `liveChat/bans?id=${encodeURIComponent(chat.ytBans[x.uid])}`); ok = t("{name} is unbanned", { name: x.name }); if (r.status < 300) { chat.banned.delete(uk); delete chat.ytBans[x.uid]; } }
      else if (name === "chat-mod") { r = await ytApi(c, "POST", "liveChat/moderators?part=snippet", { snippet: { liveChatId: live, moderatorDetails: who } }); ok = t("{name} is a moderator now", { name: x.name }); if (r.status === 200) { chat.mods.add(uk); if (r.data.id) chat.ytMods[x.uid] = r.data.id; } }
      else if (name === "chat-unmod" && chat.ytMods[x.uid]) { r = await ytApi(c, "DELETE", `liveChat/moderators?id=${encodeURIComponent(chat.ytMods[x.uid])}`); ok = t("{name} is no longer a moderator", { name: x.name }); if (r.status < 300) { chat.mods.delete(uk); delete chat.ytMods[x.uid]; } }
      else return;
      if (r.status >= 300) r = { ...r, data: { message: ytWhy(r, String(r.status)) } };
    } else if (x.site === "kick") {
      const acc = kickAccount(c);
      if (!acc) return;
      const who = { broadcaster_user_id: +acc.id, user_id: +x.uid };
      if (name === "chat-del") { r = await kickApi(c, "DELETE", `chat/${encodeURIComponent(x.id)}`); ok = t("Message deleted"); }
      else if (name === "chat-timeout") { r = await kickApi(c, "POST", "moderation/bans", { ...who, duration: clamp(Math.round(secs / 60), 1, 10080) }); ok = tmo; }
      else if (name === "chat-ban") { r = await kickApi(c, "POST", "moderation/bans", who); ok = t("{name} is banned", { name: x.name }); if (r.status < 300) chat.banned.add(uk); }
      else if (name === "chat-unban") { r = await kickApi(c, "DELETE", "moderation/bans", who); ok = t("{name} is unbanned", { name: x.name }); if (r.status < 300) chat.banned.delete(uk); }
      else return;
    } else {
      const acc = twAccount(c);
      if (!acc) return;
      const q = (o) => new URLSearchParams(o).toString(), me = { broadcaster_id: acc.id, moderator_id: acc.id };
      if (name === "chat-del") { r = await twApi(c, "DELETE", `moderation/chat?${q({ ...me, message_id: x.id })}`); ok = t("Message deleted"); }
      else if (name === "chat-timeout") { r = await twApi(c, "POST", `moderation/bans?${q(me)}`, { data: { user_id: x.uid, duration: secs } }); ok = tmo; }
      else if (name === "chat-ban") { r = await twApi(c, "POST", `moderation/bans?${q(me)}`, { data: { user_id: x.uid } }); ok = t("{name} is banned", { name: x.name }); if (r.status === 200) chat.banned.add(uk); }
      else if (name === "chat-unban") { r = await twApi(c, "DELETE", `moderation/bans?${q({ ...me, user_id: x.uid })}`); ok = t("{name} is unbanned", { name: x.name }); if (r.status === 204) chat.banned.delete(uk); }
      else if (name === "chat-mod") { r = await twApi(c, "POST", `moderation/moderators?${q({ broadcaster_id: acc.id, user_id: x.uid })}`); ok = t("{name} is a moderator now", { name: x.name }); if (r.status === 204) chat.mods.add(uk); }
      else if (name === "chat-unmod") { r = await twApi(c, "DELETE", `moderation/moderators?${q({ broadcaster_id: acc.id, user_id: x.uid })}`); ok = t("{name} is no longer a moderator", { name: x.name }); if (r.status === 204) chat.mods.delete(uk); }
      else return;
    }
  } catch (e) { return c.fail(e); }
  if (r.status >= 200 && r.status < 300) { c.flash(ok); chat.open = ""; paintChat(c); }
  else c.flash(`${t("{site} said no:", { site: SITE[x.site].name })} ${(r.data && r.data.message) || r.status}`, true);
}
function chatAct(name, el, c) {
  if (!name.startsWith("chat-")) return false;
  const mid = el.dataset.mid, x = chat.msgs.find((v) => v.id === mid);
  const redraw = () => redrawChat(c);
  if (name === "chat-user") { chat.open = chat.open === mid ? "" : mid; paintChat(c); return true; }
  if (name === "chat-reply" && x) { chat.reply = { id: x.id, name: x.name, site: x.site }; chat.open = ""; chat.focus = true; redraw(); return true; }
  if (name === "chat-noreply") { chat.reply = null; redraw(); return true; }
  if (name === "chat-to") {
    const id = el.dataset.site, now = new Set(sendTo(c));
    if (now.has(id)) now.delete(id); else now.add(id);
    chat.to = now; redraw(); return true;
  }
  if (name === "chat-send") { chatSend(c); return true; }
  if (name === "chat-slash") { chat.draft = `/${el.dataset.cmd} `; chat.focus = true; chat.focusDoc = el.ownerDocument; redraw(); return true; }
  if ((name === "chat-vip" || name === "chat-unvip" || name === "chat-so") && x) { slash(c, `/${name === "chat-so" ? "shoutout" : name.slice(5)} ${x.login}`).then(() => { chat.open = ""; paintChat(c); }); return true; }
  if (name === "chat-retry") { chatRestart(c); return true; }
  chatMod(c, name, mid, +el.dataset.secs || 600);
  return true;
}

/* ---------- Interactions: alerts, chat commands, timed messages, channel points ---------- */
const ALERT_NAMES = { follow: "Follows", sub: "Subs and members", gift: "Gifted subs", bits: "Bits and Super Chats", raid: "Raids" };
const field = (c, path, value, opts = {}) => `<input class="field" type="${opts.num ? "number" : "text"}" data-set="${c.key(path)}"${opts.num ? ` data-num min="${opts.min}" max="${opts.max}" step="${opts.step || 1}"` : ""} value="${esc(value)}" placeholder="${esc(opts.placeholder || "")}" spellcheck="false" autocomplete="off" style="width:${opts.width || 200}px"${opts.max && !opts.num ? ` maxlength="${opts.max}"` : ""}>`;
const binBtn = (act, i) => `<button class="st-ib" data-pact="${act}" data-i="${i}" title="${esc(t("Remove"))}">${ICON.bin}</button>`;
function interactionsHtml(c) {
  const d = destsOf(c);
  if (!d.twitch.on && !d.kick.on && !ytChatOn(c)) return "";
  const a = alertsOf(c), cmds = commandsOf(c), timers = timersOf(c), rewards = rewardsOf(c);
  const reconnect = d.twitch.on && twAccount(c) && !twCanAlerts(c) ? c.row(t("Twitch permissions"), t("To see follows, subs, bits, raids and channel points, connect Twitch once more"), `<button class="btn sm" data-pact="tw-on">${t("Connect again")}</button>`)
    : d.twitch.on && twAccount(c) && !MOD_SCOPES.every((x) => twHas(c, x)) ? c.row(t("Twitch permissions"), t("For /vip, /slow, /shoutout, /announce, /raid and /warn, connect Twitch once more"), `<button class="btn sm" data-pact="tw-on">${t("Connect again")}</button>`) : "";
  const scenes = G.scenes(), srcs = G.sources(G.liveScene()).filter((x) => x.type !== "screen");
  const rewardRow = (r, i) => `<div class="st-irow">${field(c, `rewards.${i}.title`, r.title, { placeholder: t("Reward name on Twitch"), width: 190, max: 60 })}
    <select class="field" data-set="${c.key(`rewards.${i}.act`)}">${[["clip", t("Save a clip")], ["scene", t("Switch scene")], ["show", t("Show a source")]].map(([v, l]) => `<option value="${v}"${r.act === v ? " selected" : ""}>${esc(l)}</option>`).join("")}</select>
    ${r.act === "scene" ? `<select class="field" data-set="${c.key(`rewards.${i}.scene`)}"><option value="">${t("Pick a scene")}</option>${scenes.map((x) => `<option value="${esc(x.id)}"${x.id === r.scene ? " selected" : ""}>${esc(x.name)}</option>`).join("")}</select>` : ""}
    ${r.act === "show" ? `<select class="field" data-set="${c.key(`rewards.${i}.source`)}"><option value="">${t("Pick a source")}</option>${srcs.map((x) => `<option value="${esc(x.id)}"${x.id === r.source ? " selected" : ""}>${esc(G.nameOf(x))}</option>`).join("")}</select>${field(c, `rewards.${i}.secs`, r.secs, { num: true, min: 2, max: 300, width: 70 })}<span class="st-dim">${t("seconds")}</span>` : ""}
    ${binBtn("reward-del", i)}</div>`;
  return `<div class="section st-inter"><h2>${t("Interactions")}</h2>
    ${reconnect}
    ${c.row(t("Alerts"), alertsSummary(a), `<button class="btn sm" data-pact="x-open" data-id="alerts" data-back="1">${t("Edit alerts")}</button>`)}
    ${c.row(t("!clip in chat"), t("You and your moderators type !clip and Glint saves a clip"), c.toggle("clip_cmd"))}
    <div class="st-ilist"><div class="st-ihead"><b>${t("Chat commands")}</b><span class="st-dim" title="${esc(t("$(user) who asked, $(touser) who they named, $(query) what they wrote after it, $(1) to $(9) its words, $(count) how many times it was used, $(uptime), $(channel), $(game), $(title), $(randnum 1,100), $(time Europe/London). Moderators can type !commands add, edit or delete in chat."))}">${t("Written as for Nightbot: $(user), $(touser), $(query), $(count), $(uptime) and more")}</span></div>
      ${cmds.map((x, i) => `<div class="st-irow st-cmd-row">${field(c, `commands.${i}.cmd`, x.cmd === "!" ? "" : x.cmd, { placeholder: "!discord", width: 120, max: 25 })}${field(c, `commands.${i}.reply`, x.reply, { placeholder: t("Glint's answer in chat"), width: 300, max: 400 })}
        <select class="field" data-set="${c.key(`commands.${i}.level`)}" title="${esc(t("Who can use it"))}">${LEVELS.map((l) => `<option value="${l}"${x.level === l ? " selected" : ""}>${esc(t(LEVEL_NAMES[l]))}</option>`).join("")}</select>
        <span class="st-dim" title="${esc(t("Cooldown"))}">${field(c, `commands.${i}.cd`, x.cd, { num: true, min: 0, max: 3600, width: 64 })} ${t("s")}</span>
        ${field(c, `commands.${i}.alias`, x.alias, { placeholder: t("Also !names"), width: 110, max: 130 })}
        <span class="st-dim st-cmd-count" title="${esc(t("Times used"))}">${x.count}</span>${binBtn("cmd-del", i)}</div>`).join("")}
      <button class="btn sm" data-pact="cmd-add">${ICON.plus}${t("Add command")}</button></div>
    <div class="st-ilist"><div class="st-ihead"><b>${t("Timed messages")}</b><span class="st-dim">${t("Sent while you are live, in every chat Glint can write to")}</span></div>
      ${timers.map((x, i) => `<div class="st-irow">${field(c, `timers.${i}.text`, x.text, { placeholder: t("Follow me on…"), width: 340, max: 400 })}<span class="st-dim">${t("every")}</span>${field(c, `timers.${i}.mins`, x.mins, { num: true, min: 2, max: 240, width: 70 })}<span class="st-dim">${t("min")}</span>${binBtn("timer-del", i)}</div>`).join("")}
      <button class="btn sm" data-pact="timer-add">${ICON.plus}${t("Add message")}</button></div>
    ${d.twitch.on ? `<div class="st-ilist"><div class="st-ihead"><b>${t("Channel points")}</b><span class="st-dim">${t("When a reward with this name is redeemed on Twitch")}</span></div>
      ${rewards.map(rewardRow).join("")}
      <button class="btn sm" data-pact="reward-add">${ICON.plus}${t("Add reward")}</button></div>` : ""}
  </div>`;
}
let alertTab = "general";
const alertsSummary = (a) => {
  const on = ALERT_KINDS.filter((k) => a[k].on).map((k) => t(ALERT_NAMES[k]));
  return on.length ? t("Shows {list}", { list: on.join(", ") }) : t("All alerts are off");
};
const secsField = (c, path, value, min, max) => `${field(c, path, value, { num: true, min, max, step: 0.1, width: 90 })}<span class="st-dim">${t("seconds")}</span>`;
function alertWinHtml(c) {
  const a = alertsOf(c), k = ALERT_KINDS.includes(alertTab) ? alertTab : "general";
  const nav = `<button class="st-set-tab${k === "general" ? " on" : ""}" data-pact="alert-tab" data-kind="general">${t("General Settings")}</button>`
    + ALERT_KINDS.map((id) => `<div class="st-al-navi${id === k ? " on" : ""}"><label class="st-al-chk" title="${esc(t("Show this alert"))}"><input type="checkbox" data-set="${c.key(`alerts.${id}.on`)}"${a[id].on ? " checked" : ""}></label><button class="st-set-tab${id === k ? " on" : ""}" data-pact="alert-tab" data-kind="${id}">${t(ALERT_NAMES[id])}</button></div>`).join("");
  const body = k === "general" ? alertGeneralHtml(c, a) : alertKindHtml(c, a, k);
  return `<div class="st-set-body"><nav class="st-set-nav st-al-nav">${nav}</nav><div class="st-set-pane st-al-pane" data-pane="alert-${k}">${body}</div></div>`;
}
function alertGeneralHtml(c, a) {
  return `${c.row(t("Alert delay"), t("Waits this long before an alert shows, so it lines up with a stream that runs behind"), secsField(c, "alerts.delay", a.delay, 0, 30))}
    <div class="st-al-note st-dim">${G.hasAlertBox() ? t("Alerts show in the chat, and on the stream in the scene's Alerts box. Pick an event on the left to set what it shows.") : t("Alerts show in the chat. Add an Alerts box to a scene to show them on the stream too.")}</div>`;
}
function alertKindHtml(c, a, k) {
  const x = a[k], at = (f) => `alerts.${k}.${f}`;
  const file = (kind, name, path) => (path
    ? `<span class="st-al-file" title="${esc(name || path)}">${esc(name || path.split(/[\\/]/).pop())}</span><button class="st-ib" data-pact="alert-${kind}-drop" title="${esc(t("Remove"))}">${ICON.bin}</button>`
    : `<button class="btn sm" data-pact="alert-${kind}">${t("Choose…")}</button>`);
  const minWord = { gift: t("gifts"), bits: t("bits, or money for a Super Chat"), raid: t("viewers") }[k];
  const placeholder = t(k === "follow" ? "{name} followed" : k === "sub" ? "{name} subscribed" : k === "gift" ? "{name} gifted {n} subs" : k === "bits" ? "{name} cheered {n} bits" : "{name} is raiding with {n} viewers").replace("{n}", k === "bits" ? "{amount}" : "{count}");
  return `${c.row(t("Show this alert"), "", c.toggle(at("on")))}
    ${ALERT_MIN[k] ? c.row(t("Smallest"), t("Smaller ones show in the chat and the Mini Feed only"), `${field(c, at("min"), x.min, { num: true, min: 0, max: 1000000, width: 90 })} <span class="st-dim">${esc(minWord)}</span>`) : ""}
    <h4 class="st-al-h">${t("Message")}</h4>
    ${c.row(t("Text"), t("Words it can use: {list}. Empty: Glint's own wording.", { list: ALERT_VARS[k].join(" ") }), field(c, at("text"), x.text, { placeholder, width: 300, max: 200 }))}
    ${c.row(t("Picture or GIF"), t("Shown above the text"), `<span class="st-al-pick">${file("img", x.image_name, x.image)}</span>`)}
    ${c.row(t("Sound"), "", `<span class="st-al-pick">${file("snd", x.sound_name, x.sound)}${x.sound ? `<input class="range" type="range" min="0" max="100" step="5" data-set="${c.key(at("vol"))}" data-num value="${x.vol}" title="${esc(t("Volume"))}"><span class="st-dim">${x.vol}%</span>` : ""}</span>`)}
    <h4 class="st-al-h">${t("Timing")}</h4>
    ${c.row(t("Animation"), "", `<select class="field" data-set="${c.key(at("anim"))}">${[["fade", t("Fade")], ["slide", t("Slide in")], ["pop", t("Pop")], ["none", t("None")]].map(([v, l]) => `<option value="${v}"${x.anim === v ? " selected" : ""}>${esc(l)}</option>`).join("")}</select>`)}
    ${c.row(t("Alert duration"), t("How long it stays on screen, fades included"), secsField(c, at("secs"), x.secs, 1, 60))}
    ${x.anim === "none" ? "" : c.row(t("Fade in"), "", secsField(c, at("fade_in"), x.fade_in, 0, 5)) + c.row(t("Fade out"), "", secsField(c, at("fade_out"), x.fade_out, 0, 5))}
    <div class="st-al-test"><button class="btn sm" data-pact="alert-test" data-kind="${k}">${t("Test alert")}</button><span class="st-dim">${G.hasAlertBox() ? t("Plays on the preview, and on the stream while live") : t("Add an Alerts box to a scene to see it on the stream")}</span></div>`;
}
const FEED_ICON = { follow: "M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z", sub: "M12 3l2.6 5.6 6 .7-4.5 4.1 1.2 6L12 16.5 6.7 19.4l1.2-6L3.4 9.3l6-.7z", gift: "M4 10h16v10H4zM3 7h18v3H3zM12 7v13M12 7c-2-4-6-3-5 0M12 7c2-4 6-3 5 0", bits: "M12 3l7 7-7 11-7-11z", raid: "M4 12h12M12 6l6 6-6 6M4 6v12" };
let feedShow = "all";
const agoText = (ms) => { const s = Math.max(0, Math.round((Date.now() - ms) / 1000)); return s < 60 ? t("now") : s < 3600 ? t("{n} min", { n: Math.floor(s / 60) }) : t("{n} h", { n: Math.floor(s / 3600) }); };
function feedHtml(c) {
  const list = chat.feed.filter((x) => feedShow === "all" || x.kind === feedShow).slice(0, 40);
  const opts = [["all", t("All")], ...ALERT_KINDS.map((k) => [k, t(ALERT_NAMES[k])])].map(([v, l]) => `<option value="${v}"${feedShow === v ? " selected" : ""}>${esc(l)}</option>`).join("");
  const rows = list.map((x) => `<div class="st-feed-i st-feed-${x.kind}"><svg viewBox="0 0 24 24" class="st-feed-ic"><path d="${FEED_ICON[x.kind]}"/></svg><span class="st-feed-t">${LOGO[x.site] || ""}<span>${esc(x.text)}</span></span><em>${esc(agoText(x.at))}</em><button class="st-ib" data-pact="feed-replay" data-id="${esc(x.id)}" title="${esc(t("Play the alert again"))}"><svg viewBox="0 0 24 24"><path d="M4 12a8 8 0 1 0 2.5-5.8M4 4v4h4"/></svg></button></div>`).join("");
  return `<div class="st-feed"><div class="st-feed-bar"><select class="field" data-feed-show>${opts}</select><span class="st-grow"></span><button class="btn sm" data-pact="feed-clear"${chat.feed.length ? "" : " disabled"}>${t("Clear")}</button></div>
    <div class="st-feed-list">${rows || `<div class="st-none">${chatWanted() ? t("Follows, subs, gifts, bits and raids show here.") : t("Shows while the chat is read: when you are live or the Chat dock is open.")}</div>`}</div></div>`;
}
function feedAct(name, el, c) {
  if (name === "feed-clear") { chat.feed = []; c.render(); return true; }
  if (name === "feed-replay") { const x = chat.feed.find((v) => v.id === el.dataset.id); if (x) alert(c, x.kind, x.site, x.text, x.v, true); return true; }
  return false;
}
document.addEventListener("change", (e) => { const sel = e.target && e.target.closest && e.target.closest("[data-feed-show]"); if (sel) { feedShow = sel.value; G.redrawDocks(); } });
let twLive = { at: 0, viewers: null, busy: false, run: 0 };
async function twWatch(c) {
  if (!G.status().running || !liveSites().includes("twitch") || !twAccount(c)) return;
  if (twLive.run !== G.status().started) twLive = { at: 0, viewers: null, busy: false, run: G.status().started };
  if (twLive.busy || Date.now() - twLive.at < 60000) return;
  twLive.busy = true; twLive.at = Date.now();
  try { const r = await twApi(c, "GET", `streams?user_id=${encodeURIComponent(twAccount(c).id)}`); if (r.status === 200) { const d = (r.data.data || [])[0]; twLive.viewers = d ? +d.viewer_count || 0 : null; } } catch {}
  twLive.busy = false;
}
function sessionHtml(c) {
  const on = G.status().running, since = on ? G.status().started || 0 : 0;
  const mine = chat.feed.filter((x) => on && x.at >= since);
  const n = (k) => mine.filter((x) => x.kind === k).length;
  const views = [["twitch", on && liveSites().includes("twitch") ? twLive.viewers : null], ["youtube", on && liveSites().includes("youtube") ? ytLive.viewers : null]].filter(([, v]) => v != null);
  const cell = (label, value) => `<div class="st-ses-c"><b>${esc(String(value))}</b><span>${esc(label)}</span></div>`;
  return `<div class="st-ses">
    <div class="st-ses-top">${on ? `<span class="st-air"><i></i>${t("Live")}<b>${esc(G.uptime())}</b></span>` : `<span class="st-air off"><i></i>${t("Not live")}</span>`}
      ${views.map(([id, v]) => `<span class="st-ses-v" title="${esc(t("{n} watching", { n: v }))}">${LOGO[id]}<b>${v}</b></span>`).join("")}</div>
    <div class="st-ses-grid">${cell(t("Follows"), n("follow"))}${cell(t("Subs and members"), n("sub"))}${cell(t("Gifted subs"), n("gift"))}${cell(t("Bits and Super Chats"), n("bits"))}${cell(t("Raids"), n("raid"))}</div>
  </div>`;
}
function sampleText(k) {
  const v = ALERT_SAMPLE;
  return k === "follow" ? t("{name} followed", { name: v.name }) : k === "sub" ? t("{name} subscribed for {n} months", { name: v.name, n: v.months })
    : k === "gift" ? t("{name} gifted {n} subs", { name: v.name, n: v.count }) : k === "bits" ? t("{name} cheered {n} bits", { name: v.name, n: v.value })
    : t("{name} is raiding with {n} viewers", { name: v.name, n: v.count });
}
async function alertPick(c, kind) {
  const a = alertsOf(c), x = a[alertTab] || a.follow;
  const path = await c.invoke(kind === "img" ? "pick_media_file" : "pick_sound_file");
  if (!path) return;
  if (kind === "img" && !/\.(png|jpe?g|gif|webp)$/i.test(path)) return c.flash(t("Only PNG, JPEG, GIF and WebP pictures can be used"), true);
  const kept = await c.files.keep(path);
  const f = kind === "img" ? "image" : "sound", old = x[f];
  x[f] = kept.path; x[`${f}_name`] = kept.name;
  if (old) alertDrop(c, old);
  c.save(); c.render();
}
function alertDrop(c, path) {
  const a = alertsOf(c);
  if (!ALERT_KINDS.some((k) => a[k].image === path || a[k].sound === path)) c.files.drop(path).catch(() => {});
}
/** The Interactions section's buttons. True when the click was one of them. */
function interAct(name, el, c) {
  const i = +el.dataset.i, done = () => { c.save(); c.render(); return true; };
  if (name === "alert-tab") { if (el.dataset.kind === "general" || ALERT_KINDS.includes(el.dataset.kind)) alertTab = el.dataset.kind; return done(); }
  if (name === "alert-img" || name === "alert-snd") { alertPick(c, name.slice(6)).catch(c.fail); return true; }
  if (name === "alert-img-drop" || name === "alert-snd-drop") {
    const x = alertsOf(c)[alertTab], f = name === "alert-img-drop" ? "image" : "sound", old = x[f];
    x[f] = ""; x[`${f}_name`] = ""; if (old) alertDrop(c, old); return done();
  }
  if (name === "alert-test") { const k = el.dataset.kind; if (ALERT_KINDS.includes(k)) alert(c, k, "twitch", sampleText(k), ALERT_SAMPLE, true); return true; }
  if (name === "cmd-add") { commandsOf(c).push({ cmd: "", reply: "", level: "everyone", cd: 5, alias: "", count: 0 }); return done(); }
  if (name === "cmd-del") { commandsOf(c).splice(i, 1); return done(); }
  if (name === "timer-add") { timersOf(c).push({ text: "", mins: 15 }); return done(); }
  if (name === "timer-del") { timersOf(c).splice(i, 1); return done(); }
  if (name === "reward-add") { rewardsOf(c).push({ title: "", act: "clip", scene: "", source: "", secs: 10 }); return done(); }
  if (name === "reward-del") { rewardsOf(c).splice(i, 1); return done(); }
  return false;
}

const inSight = () => document.visibilityState !== "hidden" && studioDocs().some((d) => d.hasFocus());
/** `back`: the sites of a stream that was cut off, to go on with it. `byItself`: nobody was asked. */
async function go(c, back = null, byItself = false) {
  let sites = back || readySites(c);
  if (!sites.length) return c.flash(t("Switch on where to stream and add its stream key first"), true);
  if (typeof c.proc.live !== "function") return c.flash(t("Update Glint to go live with this version of Stream"), true);
  // Nobody goes live with a whole screen without having said so.
  if (!back && !G.chosen() && typeof c.confirm === "function") {
    // By a keybind while Glint is in the tray or behind a game nobody sees the question: only the game then.
    const a = !inSight() ? "yes" : await c.confirm({ title: t("Sources"), text: t("The stream shows your whole screen, including other windows and messages. Glint can show only the game instead."), ok: t("Only the game"), cancel: t("Whole screen") });
    if (!a) return;
    G.setSource(a === "yes" ? "game" : "monitor");
    await (typeof G.ctx.saveNow === "function" ? G.ctx.saveNow() : G.ctx.save());
  }
  if (ytMaking) return;
  ytMaking = true; // Starting saves the settings, which must not make a second broadcast.
  G.prepare();
  try {
    if (left && !back) await leaveBehind(c);
    else (back ? ytEndAll(c) : ytFinish(c)).catch(() => {});
    ended = null;
    // On YouTube with an account, Glint makes the broadcast first: title, description and who can watch are right from the start.
    let made = null, here = {};
    const makes = sites.includes("youtube") && ytMakes(c), was = makes && back ? await ytRejoin(c) : null, rejoined = !!was && !was.over;
    const drop = (why) => { c.flash(why, true); sites = sites.filter((id) => id !== "youtube"); };
    if (rejoined) made = was;
    else if (makes && back && !was) here = { byKey: true };
    // The player may have ended it on the phone while Glint was away.
    else if (was && byItself) { here = { gone: was.id }; drop(t("YouTube has ended this stream.")); }
    else if (makes) {
      try { made = await ytCreate(c); } catch (e) { if (await ytByKey(c, e)) here = { byKey: true }; else drop(`${t("YouTube did not set up the stream:")} ${String(e.message || e)}`); }
    }
    if (!sites.length) return;
    const without = readySites(c).includes("youtube") && !sites.includes("youtube");
    ytLeftOut = without ? STARTING : 0;
    ytLive = ytNew({ run: STARTING, ...(made ? { id: made.id, title: made.title, chat: made.chat } : here) });
    goingTo = sites;
    try { await G.startStream(sites, !!back); } catch (e) { ytLeftOut = ytLive.run = 0; if (made && !rejoined) ytDrop(c, made.id); throw e; }
    if (without) ytLeftOut = G.status().started;
    ytHere(c);
    if (made) { c.save(); ytSendInfo(c, true); }
    else if (here.byKey && was) { c.s.yt_open = ""; c.save(); }
    ytChatAnew(c);
    chatTexts(c);
    live = G.shape();
    twSendInfo(c, true); // a title typed and not sent yet goes with the stream
  } catch (e) { c.fail(e); } finally { ytMaking = false; if (!G.status().running) G.unprepare(); }
}
/** The broadcast of a stream that was cut off: the same one, so that viewers stay where they are. `over`: YouTube has ended it. Null: it had none of Glint's. */
async function ytRejoin(c) {
  const id = c.s.yt_open;
  if (!id) return null;
  const r = await ytApi(c, "GET", `liveBroadcasts?part=snippet,status&id=${encodeURIComponent(id)}`).catch(() => ({ status: 0, data: {} }));
  // Without an answer it is taken to be open: the video goes to the same key anyway.
  if (r.status !== 200) return { id, title: "", chat: "" };
  const b = (r.data.items || [])[0], state = b && b.status && b.status.lifeCycleStatus;
  if (!b || state === "complete" || state === "revoked") return { id, over: true };
  return { id, title: (b.snippet && b.snippet.title) || "", chat: (b.snippet && b.snippet.liveChatId) || "" };
}

/* ---------- coming back after a crash or a restart ---------- */
let left = null; // the stream an earlier Glint was cut off from
let leftTimer = 0, leftSaid = "", leftTick = 0, restarting = false;
const LEFT_ASKS_MS = 10 * 60000; // after this long without an answer the stream counts as ended
const LEFT_AUTO_MS = 15 * 60000;
const leftAge = () => left.ago + Date.now() - left.at;
const leftSites = (c) => (Array.isArray(left.session.sites) ? left.session.sites : []).filter((id) => SITE[id]);
const holdLeft = (c, on) => { if (typeof c.keepOpen === "function") c.keepOpen(on).catch(() => {}); };
async function lookBack(c, asks = false) {
  await G.refresh();
  if (G.status().running) return;
  const p = G.ctx.proc, l = typeof p.left === "function" ? await p.left() : null;
  if (ytMaking || G.status().running) return; // a keybind opened Glint and goes live
  if (!l || !l.session) return ytFinish(c);
  left = { ...l, at: Date.now() };
  if (l.closed || leftAge() > 12 * 3600000 || !leftSites(c).length) return leaveBehind(c);
  holdLeft(c, true);
  c.go("p:stream:stream");
  if (!asks && (l.by_itself || c.s.resume_auto) && leftAge() < LEFT_AUTO_MS) return comeBack(c, true);
  askBack(c);
}
function askBack(c) {
  clearTimeout(leftTimer); clearInterval(leftTick);
  leftTimer = setTimeout(() => leaveBehind(c), LEFT_ASKS_MS);
  leftTick = setInterval(() => { if (!left) return clearInterval(leftTick); const now = leftNew(c).join(); if (now !== leftSaid) { leftSaid = now; c.render(); } }, 2000);
  c.render();
}
/** Nobody stays live by accident: YouTube would keep the stream open. */
async function leaveBehind(c) {
  clearTimeout(leftTimer); left = null;
  await G.ctx.proc.forget().catch(() => {});
  c.render();
  ytFinish(c).catch(() => {}).then(() => { if (!left) holdLeft(c, false); });
}
async function comeBack(c, byItself = false) {
  if (!left || ytMaking) return;
  const sites = leftSites(c).filter((id) => destsOf(c)[id].on && siteUrl(c, id));
  if (!sites.length) { c.flash(t("Switch on where to stream and add its stream key first"), true); return askBack(c); }
  clearTimeout(leftTimer);
  const was = left; left = null;
  if (!sites.includes("youtube")) ytFinish(c).catch(() => {});
  c.render();
  await go(c, sites, byItself);
  if (G.status().running) return holdLeft(c, false);
  left = was;
  askBack(c);
}
function leftNew(c) { return leftSites(c).filter((id) => SITE[id].holds && leftAge() > SITE[id].holds * 1000); }
function leftNote(c) {
  if (!left || G.status().running) return "";
  const names = (ids) => ids.map((id) => siteName(c, id)).join(", "), fresh = leftNew(c), when = new Date(left.seen).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return `<div class="note st-protect"><span><b>${esc(t("Your stream on {sites} was cut off at {time}.", { sites: names(leftSites(c)), time: when }))}</b>${fresh.length ? ` ${esc(t("A new stream starts on {sites}.", { sites: names(fresh) }))}` : ""}</span><span class="st-ended-links"><button class="btn sm primary" data-pact="left-back">${t("Resume stream")}</button><button class="btn sm" data-pact="left-end">${t("End stream")}</button></span></div>`;
}
async function askRestart(c) {
  const a = await c.confirm({ title: t("Restart and resume"), text: `${t("The stream stays open, and Glint goes on with it after the restart. Twitch and Kick keep it only with Disconnect Protection on.")}${G.recording() ? ` ${t("The recording ends.")}` : ""}`, ok: t("Restart Glint"), cancel: t("Restart the PC") });
  if (!a) return;
  const pc = a !== "yes";
  let failed = null;
  restarting = true;
  try { await G.ctx.proc.restart(pc); } catch (e) { failed = e; }
  if (!pc && !failed) return;
  for (let i = 0; pc && i < 30 && G.status().running; i++) { await new Promise((next) => setTimeout(next, 200)); await G.refresh(); }
  restarting = false;
  // The restart of the PC can still be called off, so the question stands until then.
  await lookBack(c, !failed);
  if (failed) throw failed;
}
const restartBtn = () => (typeof G.ctx.proc.restart === "function" ? `<button class="btn st-obs-c" data-pact="air-restart">${t("Restart and resume")}</button>` : "");

/** With a YouTube account whose key is the one used, Glint makes each broadcast itself. */
const ytMakes = (c) => ytOn(c) && !!ytAccount(c) && !!ytAccount(c).stream && siteKey(c, "youtube") === ytAccount(c).key;
/** YouTube switched on while live: its broadcast is made first, as at Go live. */
let ytMaking = false;
async function ytBefore(c) {
  const run = G.status().started;
  if (ytMaking || !ytMakes(c) || ytSettled(c) || ytLeftOut === run) return;
  ytMaking = true;
  const here = () => G.status().running && G.status().started === run && destsOf(c).youtube.on;
  try {
    const made = await ytCreate(c);
    if (!here()) return ytFinish(c);
    ytLive = ytNew({ id: made.id, title: made.title, chat: made.chat }); c.save(); ytSendInfo(c, true);
  } catch (e) {
    if (!here()) return;
    const byKey = await ytByKey(c, e);
    if (!here()) return;
    if (byKey) { ytLive = ytNew({ byKey: true }); c.s.yt_open = ""; c.save(); }
    else { ytLeftOut = run; c.flash(`${t("YouTube did not set up the stream:")} ${String(e.message || e)}`, true); }
  } finally { ytMaking = false; if (G.status().running && G.status().started === run) G.pushLive(); }
}
/** After YouTube has ended one: the video starts anew for it, which is what starts a broadcast there. */
async function ytAgain(c) {
  if (!ytOver("youtube") || ytMaking) return;
  const gone = ytLive.gone;
  ytLeftOut = 0; ytLive = ytNew();
  const asked = ytBefore(c);
  c.render(); await asked;
  if (ytLive.id || ytLive.byKey) { typed.youtube = null; again.youtube = (again.youtube || 0) + 1; G.pushLive(); ytChatAnew(c); }
  else if (ytLive.run === G.status().started && destsOf(c).youtube.on) ytLive.gone = gone;
  c.render();
}
/** Put the stream's link on the clipboard. */
function copyLink(c, link) {
  if (!link) return;
  (typeof c.copy === "function" ? c.copy(link) : navigator.clipboard.writeText(link)).then(() => c.flash(t("Link copied: {link}", { link }))).catch(c.fail);
}

function streamAirHtml(c) {
  if (!G.status().running) return `<span class="st-air off"><i></i>${t("Not live")}</span>`;
  const sites = liveSites(), up = sites.some((id) => siteDot(id) === "live");
  const label = up ? t("Live") : sites.some((id) => (siteState(id) || {}).state === "reconnecting") ? t("Reconnecting…") : t("Connecting…");
  return `<span class="st-air${up ? "" : " wait"}"><i></i>${label}<b>${G.uptime()}</b><span>${esc(stats())}</span></span><span class="st-air-sites">${sitesBadge(c, sites)}</span>`;
}
function streamStatusHtml(c) {
  const notes = statusHtml(c) + (ytLive.error ? ytLiveHtml(c) : ""), sites = sitesStatusHtml(c);
  if (!notes && !sites && !G.status().running) return "";
  return `<div class="st-obs-status">${notes}<span class="st-grow"></span>${sites}${G.status().running ? `<span class="st-obs-live"><i class="st-dot"></i>${t("LIVE")} <b class="st-live-time">${esc(G.uptime())}</b></span>` : ""}</div>`;
}
const goTitle = (c) => (readySites(c).length ? t("Go live on {sites}", { sites: readySites(c).map((id) => siteName(c, id)).join(", ") }) : t("Switch on where to stream and add its stream key first"));

function streamAct(name, el, c) {
  if (chatAct(name, el, c) || interAct(name, el, c) || feedAct(name, el, c)) return true;
  const done = (v) => { if (v && typeof v.catch === "function") v.catch(c.fail); return true; };
  if (name === "left-back") return done(comeBack(c));
  if (name === "left-end") return done(leaveBehind(c));
  if (name === "air-restart") return done(askRestart(c));
  if (name === "tw-server") return done(twPickServer(c, true));
  if (name === "site-fold") { const id = el.dataset.site; if (SITE[id]) { c.s.site_open = { ...(c.s.site_open || {}), [id]: !(c.s.site_open || {})[id] }; c.save(); c.render(); } return true; }
  if (name === "menu") { if (SITE[el.dataset.site] || el.dataset.site === "all") menuSet(c, el.dataset.site); return true; }
  if (name === "info-send") return done(INFO[el.dataset.site] && infoSend(c, el.dataset.site));
  if (name === "info-last") { if (INFO[el.dataset.site]) useLast(c, el.dataset.site); return true; }
  if (name === "all-send") return done(allSend(c));
  if (name === "tag-del") { const id = el.dataset.site; if (INFO[id]) { const list = tagList(c, id); list.splice(+el.dataset.i, 1); tagSaid[id] = ""; c.s[INFO[id].tags] = list.join(", "); c.save(); c.render(); } return true; }
  if (name === "protect") return done(PROTECT[el.dataset.site] && c.open(PROTECT[el.dataset.site].url));
  if (name === "protect-on") { if (PROTECT[el.dataset.site]) { c.s[`protect_${el.dataset.site}`] = true; c.save(); c.render(); } return true; }
  if (name === "site-again") { const id = el.dataset.site; if (SITE[id]) { again[id] = (again[id] || 0) + 1; G.pushLive(); } return true; }
  if (name === "bitrate-twitch" || name === "bitrate-kick") { G.ctx.s.bitrate = SITE[name.slice(8)].most; G.ctx.save(); c.render(); return true; }
  if (name === "tt-open") return done(c.open("https://livecenter.tiktok.com/producer"));
  if (name === "kk-on") return done(kickConnect(c));
  if (name === "kk-open") return done(kickSign && c.open(kickSign.uri));
  if (name === "kk-cancel") { kickStop(); c.render(); return true; }
  if (name === "kk-off") return done(kickOff(c));
  if (name === "tw-on") return done(twConnect(c));
  if (name === "tw-open") return done(twSign && c.open(twSign.uri));
  if (name === "tw-cancel") { twStop(); c.render(); return true; }
  if (name === "tw-off") {
    twStop();
    const acc = c.s.twitch;
    if (acc && acc.access) twCall(c, { method: "POST", url: "https://id.twitch.tv/oauth2/revoke", headers: ["Content-Type: application/x-www-form-urlencoded"], body: new URLSearchParams({ client_id: twClient(c), token: acc.access }).toString() }).catch(() => {});
    c.s.twitch = null; c.save(); c.render(); return true;
  }
  if (name === "yt-on") return done(ytConnect(c));
  if (name === "yt-privacy") return done(c.open(LEGAL.privacy));
  if (name === "yt-open") return done(ytSign && c.open(ytSign.uri));
  if (name === "yt-cancel") { ytStop(); c.render(); return true; }
  if (name === "yt-off") return done(ytOff(c));
  if (name === "yt-new") return done(ytAgain(c));
  if (name === "yt-pop") return done(c.open(`https://www.youtube.com/live_chat?is_popout=1&v=${encodeURIComponent(ytLive.id)}`));
  if (name === "yt-ended") { ytStuck = false; clearTimeout(ytEndTimer); c.s.yt_ends = []; c.save(); c.render(); return true; }
  if (name === "yt-studio") return done(c.open(`https://studio.youtube.com/video/${encodeURIComponent(el.dataset.id)}/livestreaming`));
  if (name === "go") {
    if (!readySites(c).length) { c.flash(t("Switch on where to stream and add its stream key first"), true); G.settings("stream", "stream"); return true; }
    return done(go(c));
  }
  if (name === "open") return done(c.go("p:stream:stream"));
  if (name === "stop") { G.stopStream(); return true; }
  if (name === "copy-link") { copyLink(c, linkOf(c, el.dataset.site || liveSites()[0] || readySites(c)[0])); return true; }
  if (name === "copy-ended") { copyLink(c, ended && ended.links[el.dataset.site]); return true; }
  if (name === "showkey") { showKey = !showKey; c.render(); return true; }
  return false;
}

const LANG = {
  ko: {
    "offline": "오프라인",
    "Commands:": "명령어:",
    "No commands yet": "아직 명령어가 없어요",
    "{cmd} is already a command": "{cmd}은(는) 이미 있는 명령어예요",
    "There is no {cmd}": "{cmd} 명령어가 없어요",
    "{cmd} added": "{cmd} 추가됨",
    "{cmd} changed": "{cmd} 변경됨",
    "{cmd} deleted": "{cmd} 삭제됨",
    "Title: {title}": "제목: {title}",
    "Category: {name}": "카테고리: {name}",
    "Unknown command /{name}. Type / to see them.": "알 수 없는 명령어 /{name}. /를 입력하면 목록이 보여요.",
    "Moderation commands work with your Twitch chat: connect Twitch on the Stream page": "관리 명령어는 Twitch 채팅에서 작동해요. 방송 페이지에서 Twitch를 연결하세요",
    "Connect Twitch once more on the Stream page to allow /{name}": "/{name}을(를) 쓰려면 방송 페이지에서 Twitch를 다시 연결하세요",
    "No Twitch user called {name}": "{name}(이)라는 Twitch 사용자가 없어요",
    "Who? {usage}": "누구에게요? {usage}",
    "Twitch said no:": "Twitch가 거부했어요:",
    "{name} is timed out for {time}": "{name} 님이 {time} 동안 타임아웃됐어요",
    "{name}'s timeout is over": "{name} 님의 타임아웃이 끝났어요",
    "Say why: {usage}": "이유를 적어 주세요: {usage}",
    "{name} is warned": "{name} 님에게 경고했어요",
    "{name} is a VIP now": "{name} 님이 이제 VIP예요",
    "{name} is no longer a VIP": "{name} 님은 더 이상 VIP가 아니에요",
    "Chat cleared": "채팅을 지웠어요",
    "Slow mode on: {n} seconds": "슬로 모드 켜짐: {n}초",
    "Slow mode off": "슬로 모드 꺼짐",
    "Followers-only mode on: following for {time}": "팔로워 전용 모드 켜짐: 팔로우 {time} 이상",
    "Followers-only mode on": "팔로워 전용 모드 켜짐",
    "Followers-only mode off": "팔로워 전용 모드 꺼짐",
    "Subscribers-only mode on": "구독자 전용 모드 켜짐",
    "Subscribers-only mode off": "구독자 전용 모드 꺼짐",
    "Emote-only mode on": "이모티콘 전용 모드 켜짐",
    "Emote-only mode off": "이모티콘 전용 모드 꺼짐",
    "Unique-chat mode on": "고유 채팅 모드 켜짐",
    "Unique-chat mode off": "고유 채팅 모드 꺼짐",
    "Shoutout to {name}": "{name} 님에게 샤우트아웃",
    "Say what: {usage}": "내용을 적어 주세요: {usage}",
    "Announced": "공지했어요",
    "Raiding {name}: Twitch sends your viewers over in a few seconds": "{name} 님에게 레이드 중: 몇 초 뒤 Twitch가 시청자를 보내요",
    "Raid cancelled": "레이드 취소됨",
    "Title changed to {title}": "제목을 {title}(으)로 바꿨어요",
    "No Twitch category called {name}": "{name}(이)라는 Twitch 카테고리가 없어요",
    "Category changed to {name}": "카테고리를 {name}(으)로 바꿨어요",
    "Stream marker added": "방송 마커를 추가했어요",
    "day": "일",
    "days": "일",
    "hour": "시간",
    "hours": "시간",
    "minute": "분",
    "minutes": "분",
    "second": "초",
    "seconds": "초",
    "Connect Twitch again": "Twitch 다시 연결",
    "Timeout": "타임아웃",
    "1 min": "1분",
    "10 min": "10분",
    "1 hour": "1시간",
    "1 day": "1일",
    "Remove VIP": "VIP 해제",
    "Make VIP": "VIP 지정",
    "Shoutout": "샤우트아웃",
    "Twitch permissions": "Twitch 권한",
    "To see follows, subs, bits, raids and channel points, connect Twitch once more": "팔로우, 구독, 비트, 레이드, 채널 포인트를 보려면 Twitch를 다시 연결하세요",
    "For /vip, /slow, /shoutout, /announce, /raid and /warn, connect Twitch once more": "/vip, /slow, /shoutout, /announce, /raid, /warn을 쓰려면 Twitch를 다시 연결하세요",
    "Chat commands": "채팅 명령어",
    "$(user) who asked, $(touser) who they named, $(query) what they wrote after it, $(1) to $(9) its words, $(count) how many times it was used, $(uptime), $(channel), $(game), $(title), $(randnum 1,100), $(time Europe/London). Moderators can type !commands add, edit or delete in chat.": "$(user) 요청한 사람, $(touser) 지목한 사람, $(query) 뒤에 쓴 내용, $(1)~$(9) 각 단어, $(count) 사용 횟수, $(uptime), $(channel), $(game), $(title), $(randnum 1,100), $(time Europe/London). 모더레이터는 채팅에서 !commands add, edit, delete를 쓸 수 있어요.",
    "Written as for Nightbot: $(user), $(touser), $(query), $(count), $(uptime) and more": "Nightbot과 같은 형식: $(user), $(touser), $(query), $(count), $(uptime) 등",
    "Glint's answer in chat": "채팅에 보낼 Glint의 답",
    "Who can use it": "사용할 수 있는 사람",
    "Cooldown": "재사용 대기시간",
    "s": "초",
    "Also !names": "다른 !이름",
    "Times used": "사용 횟수",
    "Ban someone from the chat": "채팅에서 차단",
    "Lift a ban or a timeout": "차단이나 타임아웃 해제",
    "Timeout: seconds, or 1m, 1h, 1d (10 minutes when left out)": "타임아웃: 초 또는 1m, 1h, 1d (생략하면 10분)",
    "End a timeout": "타임아웃 해제",
    "Warn someone (they must accept it to chat again)": "경고 (받아들여야 다시 채팅 가능)",
    "Make someone a moderator": "모더레이터 지정",
    "Remove a moderator": "모더레이터 해제",
    "Make someone a VIP": "VIP 지정",
    "Remove a VIP": "VIP 해제",
    "Clear the chat for everyone": "모두의 채팅 지우기",
    "Slow mode: seconds between messages (3 to 120)": "슬로 모드: 메시지 사이 초 (3~120)",
    "Followers-only mode, for those following at least this long": "팔로워 전용 모드, 이 기간 이상 팔로우한 사람만",
    "Subscribers-only mode": "구독자 전용 모드",
    "Emote-only mode": "이모티콘 전용 모드",
    "Unique-chat mode: no repeated messages": "고유 채팅 모드: 같은 메시지 반복 금지",
    "Shoutout another streamer (also /so)": "다른 스트리머 샤우트아웃 (/so도 가능)",
    "An announcement (also /announceblue, green, orange, purple)": "공지 (/announceblue, green, orange, purple도 가능)",
    "Raid another channel": "다른 채널로 레이드",
    "Cancel the raid": "레이드 취소",
    "Change the stream's title": "방송 제목 변경",
    "Change the stream's category (also /category)": "방송 카테고리 변경 (/category도 가능)",
    "A stream marker at this moment, for highlights": "지금 시점에 방송 마커 (하이라이트용)",
    "Everyone": "모두",
    "Subscribers": "구독자",
    "VIPs": "VIP",
    "Moderators": "모더레이터",
    "Only me": "나만",
    "Chat": "채팅",
    "LIVE": "방송 중",
    "Start Streaming": "방송 시작",
    "Stop Streaming": "방송 종료",
    "Not live": "방송 중 아님",
    "Twitch stopped sending the chat. Connect Twitch again.": "Twitch가 채팅을 더 이상 보내지 않아요. Twitch를 다시 연결하세요.",
    "Connect your Twitch account to see your chat.": "채팅을 보려면 Twitch 계정을 연결하세요.",
    "Twitch did not open the chat:": "Twitch가 채팅을 열지 않았어요:",
    "Reply": "답장",
    "Timeout 10 min": "10분 타임아웃",
    "Unban": "차단 해제",
    "Ban": "차단",
    "Remove mod": "매니저 해제",
    "Make mod": "매니저 지정",
    "Replying to @{name}": "@{name}에게 답장",
    "Message deleted": "삭제된 메시지",
    "Connect your Twitch account on the Stream page to see and answer your chat here.": "방송 페이지에서 Twitch 계정을 연결하면 여기서 채팅을 보고 답할 수 있어요.",
    "To use chat, connect Twitch once more.": "채팅을 쓰려면 Twitch를 다시 연결하세요.",
    "This version of Glint cannot open the chat.": "이 버전의 Glint는 채팅을 열 수 없어요.",
    "Connecting to your chat…": "채팅에 연결하는 중…",
    "No messages yet. New ones show here.": "아직 메시지가 없어요. 새 메시지가 여기에 보여요.",
    "Send a message": "메시지 보내기",
    "Send": "보내기",
    "Done": "완료",
    "{name} is timed out for 10 minutes": "{name}님이 10분 동안 타임아웃됐어요",
    "Ban {name}?": "{name}님을 차단할까요?",
    "They can no longer chat in your channel until you unban them.": "차단을 풀 때까지 내 채널에서 채팅할 수 없어요.",
    "{name} is banned": "{name}님을 차단했어요",
    "{name} is unbanned": "{name}님의 차단을 풀었어요",
    "{name} is a moderator now": "{name}님이 이제 매니저예요",
    "{name} is no longer a moderator": "{name}님은 더 이상 매니저가 아니에요",
    "Host": "방송인",
    "Mod": "매니저",
    "VIP": "VIP",
    "Sub": "구독자",
    "The connection was lost. Connecting again…": "연결이 끊겼어요. 다시 연결하는 중…",
    "Reconnecting…": "다시 연결 중…",
    "The screen capture stopped and is starting again. The stream is still up.": "화면 캡처가 멈춰서 다시 시작하는 중이에요. 방송은 계속되고 있어요.",
    "No game is on screen, so viewers see a black picture until it is back.": "화면에 게임이 없어서, 게임이 돌아올 때까지 시청자에게 검은 화면이 보여요.",
    "The window is closed or minimized, so viewers see a black picture until it is back.": "창이 닫혔거나 최소화돼서, 창이 돌아올 때까지 시청자에게 검은 화면이 보여요.",
    "The stream ended.": "방송이 끝났어요.",
    "You were live for {time}.": "{time} 동안 방송했어요.",
    "Give the stream a title first": "먼저 방송 제목을 정해 주세요",
    "Twitch has no category called {name}": "Twitch에 {name}(이)라는 카테고리가 없어요",
    "Twitch did not take the change": "Twitch가 변경을 받아들이지 않았어요",
    "Title and category": "제목과 카테고리",
    "Connect Twitch once more to set the title, category and tags from Glint": "Glint에서 제목, 카테고리, 태그를 정하려면 Twitch를 다시 연결하세요",
    "Connect again": "다시 연결",
    "Twitch did not take the change:": "Twitch가 변경을 받아들이지 않았어요:",
    "Updated on Twitch": "Twitch에 반영됐어요",
    "Works while you are live too": "방송 중에도 바꿀 수 있어요",
    "Title": "제목",
    "What viewers see above your stream": "시청자가 방송 위에서 보는 문구",
    "Stream title": "방송 제목",
    "Category": "카테고리",
    "Tags": "태그",
    "Up to 10, with commas between them": "최대 10개, 쉼표로 구분",
    "Update on Twitch": "Twitch에 반영",
    "Updating…": "반영하는 중…",
    "Update": "반영",
    "Your stream's link": "내 방송 링크",
    "Update Glint to go live with this version of Stream": "이 버전의 방송 플러그인으로 방송하려면 Glint를 업데이트해 주세요",
    "Link copied: {link}": "링크를 복사했어요: {link}",
    "YouTube did not say whose channel this is": "YouTube가 어떤 채널인지 알려 주지 않았어요",
    "This Google account has no YouTube channel": "이 Google 계정에는 YouTube 채널이 없어요",
    "YouTube sign-in is not set up on Glint's server yet": "Glint 서버에 YouTube 로그인이 아직 설정되지 않았어요",
    "Google did not answer": "Google이 응답하지 않았어요",
    "The sign-in was declined on Google": "Google에서 로그인이 거부됐어요",
    "Google refused the sign-in": "Google이 로그인을 거부했어요",
    "Approve Glint on Google": "Google에서 Glint 승인하기",
    "YouTube account": "YouTube 계정",
    "YouTube asks you to sign in again": "YouTube에 다시 로그인해야 해요",
    "Connect YouTube": "YouTube 연결",
    "{n} watching": "{n}명 시청 중",
    "Live on YouTube.": "YouTube에서 방송 중이에요.",
    "YouTube did not say how the stream is doing:": "YouTube가 방송 상태를 알려 주지 않았어요:",
    "Waiting for YouTube to show the stream…": "YouTube에 방송이 뜨기를 기다리는 중…",
    "YouTube did not take the change": "YouTube가 변경을 받아들이지 않았어요",
    "YouTube did not take the change:": "YouTube가 변경을 받아들이지 않았어요:",
    "Updated on YouTube": "YouTube에 반영됐어요",
    "Update on YouTube": "YouTube에 반영",
    "Code copied": "코드를 복사했어요",
    "Press <b>Open page in new tab</b> below. Google's sign-in page opens in your browser.": "아래의 <b>새 탭에서 페이지 열기</b>를 눌러 주세요. 브라우저에 Google 로그인 페이지가 열려요.",
    "Type in this code:": "이 코드를 입력해 주세요:",
    "Copy": "복사",
    "Getting a code…": "코드를 받는 중…",
    "Pick your YouTube channel and press <b>Allow</b>.": "YouTube 채널을 선택하고 <b>허용</b>을 눌러 주세요.",
    "Come back to Glint. It connects by itself.": "Glint로 돌아오면 알아서 연결돼요.",
    "Waiting for you to finish on Google…": "Google에서 마치기를 기다리는 중…",
    "Open page in new tab": "새 탭에서 페이지 열기",
    "Enter this code on {page}, then pick your YouTube channel": "{page}에서 이 코드를 입력하고 YouTube 채널을 선택해 주세요",
    "Signed in as {name}. Live streaming is not switched on for this channel: switch it on in YouTube Studio (it can take a day), then connect again. Or paste a stream key below": "{name}(으)로 로그인됨. 이 채널은 실시간 스트리밍이 켜져 있지 않아요. YouTube 스튜디오에서 켠 다음(하루쯤 걸릴 수 있어요) 다시 연결해 주세요. 아래에 스트림 키를 붙여 넣어도 돼요",
    "{name} live": "{name} 라이브",
    "YouTube did not answer": "YouTube가 응답하지 않았어요",
    "Used when you go live. While live, Update sends changes": "방송을 시작할 때 적용돼요. 방송 중에는 반영을 누르면 바뀌어요",
    "Description": "설명",
    "Optional": "선택 사항",
    "Signed in as: {name}": "로그인한 계정: {name}",
    "Visibility": "공개 범위",
    "Public": "공개",
    "Unlisted": "일부 공개",
    "Private": "비공개",
    "YouTube did not set up the stream:": "YouTube가 방송을 만들지 못했어요:",
    "Twitch did not say whose account this is": "Twitch가 어떤 계정인지 알려 주지 않았어요",
    "Twitch did not give the stream key": "Twitch가 스트림 키를 주지 않았어요",
    "Twitch did not answer": "Twitch가 응답하지 않았어요",
    "The code ran out before it was approved. Try again.": "승인하기 전에 코드가 만료됐어요. 다시 시도해 주세요.",
    "Twitch refused the sign-in": "Twitch가 로그인을 거부했어요",
    "Approve Glint on Twitch": "Twitch에서 Glint 승인하기",
    "Check that twitch.tv shows this code, then press Authorize there": "twitch.tv에 이 코드가 보이는지 확인하고 Authorize를 누르세요",
    "Open Twitch": "Twitch 열기",
    "Twitch account": "Twitch 계정",
    "Signed in as {name}. Glint reads your stream key from Twitch": "{name}(으)로 로그인됨. Glint가 Twitch에서 스트림 키를 읽어 와요",
    "Disconnect": "연결 해제",
    "Privacy policy": "개인정보처리방침",
    "privacy policy": "개인정보처리방침",
    "YouTube Terms of Service": "YouTube 서비스 약관",
    "Google Privacy Policy": "Google 개인정보처리방침",
    "Glint uses YouTube API Services. By connecting, you agree to the {terms}. Google's handling of your data is covered by the {google}. See Glint's {privacy} for what it reads and keeps.": "Glint는 YouTube API 서비스를 사용해요. 연결하면 {terms}에 동의하게 돼요. Google의 데이터 처리는 {google}을 따라요. Glint가 무엇을 읽고 저장하는지는 Glint의 {privacy}에서 볼 수 있어요.",
    "Could not sign in:": "로그인하지 못했어요:",
    "Twitch asks you to sign in again": "Twitch에 다시 로그인해야 해요",
    "Sign in and Glint gets your stream key by itself. Or paste the key below": "로그인하면 Glint가 스트림 키를 알아서 가져와요. 아래에 키를 붙여 넣어도 돼요",
    "Connect Twitch": "Twitch 연결",
    "Stream": "방송",
    "Go live": "방송 시작",
    "Stop streaming": "방송 종료",
    "Streaming": "방송 중",
    "Connecting…": "연결 중…",
    "Streaming for {time}": "{time}째 방송 중",
    "Connecting to the server…": "서버에 연결하는 중…",
    "Start / stop streaming": "방송 시작 / 종료",
    "The stream stopped.": "방송이 중단됐어요.",
    "{encoder} did not start, so the processor does its work. Games may run slower.": "{encoder} 인코더가 시작되지 않아 CPU가 대신 처리하고 있어요. 게임이 느려질 수 있어요.",
    "Custom server": "사용자 지정 서버",
    "Server address": "서버 주소",
    "Starts with rtmp:// or rtmps://": "rtmp:// 또는 rtmps:// 로 시작해요",
    "Stream key": "스트림 키",
    "Only the game": "게임만",
    "Whole screen": "화면 전체",
    "The stream shows your whole screen, including other windows and messages. Glint can show only the game instead.": "방송에 다른 창과 메시지까지 화면 전체가 보여요. 게임만 보여 줄 수도 있어요.",
    "A game in a window that cannot be captured by itself is not shown either: set it to fullscreen or borderless.": "단독으로 캡처할 수 없는 창 모드 게임도 나가지 않아요. 전체 화면이나 테두리 없는 창으로 바꿔 주세요.",
    "Copy your {site} link": "{site} 링크 복사",
    "Copy link": "링크 복사",
    "Sign in to Kick again": "Kick에 다시 로그인해 주세요",
    "Kick did not say whose account this is": "Kick이 누구의 계정인지 알려 주지 않았어요",
    "The sign-in ran out before it was approved. Try again.": "승인하기 전에 로그인 시간이 만료됐어요. 다시 시도해 주세요.",
    "Kick refused the sign-in": "Kick이 로그인을 거부했어요",
    "Approve Glint on Kick": "Kick에서 Glint 승인하기",
    "Press Allow on kick.com, then come back": "kick.com에서 Allow를 누르고 돌아오세요",
    "Open Kick": "Kick 열기",
    "Kick account": "Kick 계정",
    "Kick asks you to sign in again": "Kick에 다시 로그인해야 해요",
    "Sign in to send chat messages, moderate, and set the title from Glint": "로그인하면 Glint에서 채팅을 보내고, 채팅을 관리하고, 제목을 정할 수 있어요",
    "Connect Kick": "Kick 연결",
    "Updated on Kick": "Kick에 반영됐어요",
    "Update on Kick": "Kick에 반영",
    "Kick has no category called {name}": "Kick에 {name}(이)라는 카테고리가 없어요",
    "Going live on {n} sites at once needs about {mbps} Mbps of steady upload.": "사이트 {n}곳에 동시에 방송하려면 업로드 속도가 약 {mbps} Mbps로 꾸준히 나와야 해요.",
    "TikTok gets its own tall picture. It uses more of your graphics card.": "TikTok에는 별도의 세로 화면을 보내요. 그래픽 카드를 더 써요.",
    "Signed in as {name}": "{name}(으)로 로그인됨",
    "Ready": "준비됨",
    "Chat in Glint": "Glint에서 채팅 보기",
    "Channel name": "채널 이름",
    "Your name on kick.com: for your link and to read your chat": "kick.com에서 쓰는 이름이에요. 내 링크를 만들고 채팅을 읽는 데 써요",
    "Get your key": "키 받기",
    "Open LIVE Center": "LIVE Center 열기",
    "Vertical layout": "세로 배치",
    "TikTok shows the tall picture. Arrange each scene's sources for it in the Studio or on the preview below, under Vertical": "TikTok에는 세로 화면이 나가요. 스튜디오나 아래 미리 보기의 세로에서 장면마다 소스를 배치하세요",
    "Edit vertical layout": "세로 배치 편집",
    "TikTok user name": "TikTok 사용자 이름",
    "If the server asks for one": "서버가 요구하는 경우에만 필요해요",
    "{name} followed": "{name} 님이 팔로우했어요",
    "{name} subscribed": "{name} 님이 구독했어요",
    "{name} subscribed for {n} months": "{name} 님이 {n}개월째 구독 중이에요",
    "{name} gifted {n} subs": "{name} 님이 구독권 {n}개를 선물했어요",
    "Someone": "익명의 시청자",
    "{name} cheered {n} bits": "{name} 님이 {n}비트를 응원했어요",
    "{n} bits": "{n}비트",
    "{name} is raiding with {n} viewers": "{name} 님이 시청자 {n}명과 함께 레이드했어요",
    "Glint's YouTube allowance for today is used up. YouTube chat comes back after midnight Pacific time.": "오늘 Glint가 쓸 수 있는 YouTube 사용량을 모두 썼어요. YouTube 채팅은 태평양 시간으로 자정이 지나면 다시 돼요.",
    "This stream's YouTube chat has ended.": "이 방송의 YouTube 채팅이 끝났어요.",
    "Chat is switched off for this stream on YouTube.": "YouTube에서 이 방송의 채팅이 꺼져 있어요.",
    "{name} sent a Super Chat ({amount})": "{name} 님이 Super Chat을 보냈어요 ({amount})",
    "{name} sent a Super Sticker ({amount})": "{name} 님이 Super Sticker를 보냈어요 ({amount})",
    "{name} became a member": "{name} 님이 회원이 됐어요",
    "{name} has been a member for {n} months": "{name} 님이 {n}개월째 회원이에요",
    "{name} gifted {n} memberships": "{name} 님이 멤버십 {n}개를 선물했어요",
    "Kick has no channel called {name}": "Kick에 {name}(이)라는 채널이 없어요",
    "Kick did not let Glint read the chat ({status})": "Kick에서 채팅을 읽을 수 없었어요 ({status})",
    "Connect your Twitch account": "Twitch 계정을 연결하세요",
    "YouTube's chat is not open yet": "YouTube 채팅이 아직 열리지 않았어요",
    "Connect your Kick account": "Kick 계정을 연결하세요",
    "Clip saved from chat by {name}": "{name} 님이 채팅으로 클립을 저장했어요",
    "Clip saved": "클립을 저장했어요",
    "Could not save the clip:": "클립을 저장할 수 없어요:",
    "{name} redeemed {reward}": "{name} 님이 {reward} 보상을 사용했어요",
    "Clip saved for {name}'s reward": "{name} 님의 보상으로 클립을 저장했어요",
    "Reply, delete, timeout or ban": "답장, 삭제, 타임아웃, 차단",
    "Sign in on the Stream page to answer and moderate": "답장하고 채팅을 관리하려면 방송 페이지에서 로그인하세요",
    "Add your Kick channel name on the Stream page to see your chat here.": "여기에서 채팅을 보려면 방송 페이지에 Kick 채널 이름을 추가하세요.",
    "YouTube chat is off. Switch on Chat in Glint under YouTube on the Stream page.": "YouTube 채팅이 꺼져 있어요. 방송 페이지의 YouTube에서 Glint에서 채팅 보기를 켜세요.",
    "Chat works with Twitch, Kick and YouTube. TikTok chat is not in Glint yet.": "채팅은 Twitch, Kick, YouTube에서 쓸 수 있어요. TikTok 채팅은 아직 지원하지 않아요.",
    "Chat works with Twitch, Kick and YouTube.": "채팅은 Twitch, Kick, YouTube에서 쓸 수 있어요.",
    "Your YouTube chat shows here once you are live on YouTube.": "YouTube 방송을 시작하면 여기에 YouTube 채팅이 나와요.",
    "Send to {site}": "{site}에 보내기",
    "Sign in to Kick to send messages": "메시지를 보내려면 Kick에 로그인하세요",
    "{site} did not send it:": "{site}에서 메시지를 보내지 못했어요:",
    "{site} said no:": "{site}에서 거부했어요:",
    "Reward name on Twitch": "Twitch의 보상 이름",
    "Switch scene": "장면 전환",
    "Show a source": "소스 표시",
    "Pick a scene": "장면 선택",
    "Pick a source": "소스 선택",
    "Interactions": "상호작용",
    "Edit alerts": "알림 편집",
    "!clip in chat": "채팅에서 !clip",
    "You and your moderators type !clip and Glint saves a clip": "나와 모더레이터가 !clip을 입력하면 Glint가 클립을 저장해요",
    "Add command": "명령어 추가",
    "Timed messages": "예약 메시지",
    "Sent while you are live, in every chat Glint can write to": "방송하는 동안 Glint가 쓸 수 있는 모든 채팅에 보내요",
    "Follow me on…": "여기에서 팔로우해 주세요…",
    "every": "간격",
    "min": "분",
    "Add message": "메시지 추가",
    "Channel points": "채널 포인트",
    "When a reward with this name is redeemed on Twitch": "Twitch에서 이 이름의 보상을 사용했을 때",
    "Add reward": "보상 추가",
    "Shows {list}": "표시: {list}",
    "All alerts are off": "모든 알림이 꺼져 있어요",
    "General Settings": "일반 설정",
    "Show this alert": "이 알림 표시",
    "Alert delay": "알림 지연",
    "Waits this long before an alert shows, so it lines up with a stream that runs behind": "알림을 이만큼 늦게 보여 줘서 지연되는 방송 화면과 맞춰요",
    "Alerts show in the chat, and on the stream in the scene's Alerts box. Pick an event on the left to set what it shows.": "알림은 채팅과, 방송 장면의 알림 상자에 표시돼요. 왼쪽에서 항목을 골라 보여 줄 내용을 정하세요.",
    "Alerts show in the chat. Add an Alerts box to a scene to show them on the stream too.": "알림은 채팅에 표시돼요. 방송에도 보여 주려면 장면에 알림 상자를 추가하세요.",
    "Choose…": "선택…",
    "gifts": "개",
    "bits, or money for a Super Chat": "비트 또는 Super Chat 금액",
    "viewers": "명",
    "Smallest": "최소 기준",
    "Smaller ones show in the chat and the Mini Feed only": "기준보다 작으면 채팅과 미니 피드에만 표시돼요",
    "Message": "메시지",
    "Words it can use: {list}. Empty: Glint's own wording.": "쓸 수 있는 단어: {list}. 비워 두면 Glint의 기본 문구를 사용해요.",
    "Picture or GIF": "사진 또는 GIF",
    "Shown above the text": "텍스트 위에 표시돼요",
    "Slide in": "밀려 들어오기",
    "Pop": "톡 튀어나오기",
    "Alert duration": "알림 표시 시간",
    "How long it stays on screen, fades included": "페이드를 포함해 화면에 머무는 시간",
    "Test alert": "알림 테스트",
    "Plays on the preview, and on the stream while live": "미리 보기에서 재생되고, 방송 중이면 방송에도 나와요",
    "Add an Alerts box to a scene to see it on the stream": "방송에서 보려면 장면에 알림 상자를 추가하세요",
    "now": "방금",
    "{n} h": "{n}시간",
    "Play the alert again": "알림 다시 재생",
    "Follows, subs, gifts, bits and raids show here.": "팔로우, 구독, 구독 선물, 비트, 레이드가 여기에 표시돼요.",
    "Shows while the chat is read: when you are live or the Chat dock is open.": "채팅을 읽는 동안 표시돼요. 방송 중이거나 채팅 도크가 열려 있을 때예요.",
    "Follows": "팔로우",
    "Subs and members": "구독자와 회원",
    "Gifted subs": "구독 선물",
    "Bits and Super Chats": "비트와 Super Chat",
    "Raids": "레이드",
    "Only PNG, JPEG, GIF and WebP pictures can be used": "PNG, JPEG, GIF, WebP 사진만 사용할 수 있어요",
    "Switch on where to stream and add its stream key first": "먼저 방송할 곳을 켜고 스트림 키를 추가하세요",
    "Go live on {sites}": "{sites}에서 방송 시작",
    "Go live on Twitch, YouTube, Kick, TikTok or any RTMP server, on several at once. Includes chat, alerts and chat commands.": "Twitch, YouTube, Kick, TikTok이나 RTMP 서버로 방송해요. 여러 곳에 동시에도 돼요. 채팅, 알림, 채팅 명령어가 들어 있어요.",
    "Member": "회원",
    "OG": "OG",
    "Founder": "창립 구독자",
    "1 minute": "1분",
    "{n} minutes": "{n}분",
    "Until I end the stream": "방송을 끝낼 때까지",
    "Keep reconnecting for": "재연결 시도 시간",
    "When the connection to a site breaks. The others go on meanwhile": "한 사이트의 연결이 끊겼을 때예요. 다른 사이트는 그동안 계속 방송돼요",
    "Adapt the bitrate": "비트레이트 자동 조절",
    "Lowers it when your internet is slow, and raises it again when it is steady": "인터넷이 느리면 낮추고, 안정되면 다시 올려요",
    "Connection sounds": "연결 알림음",
    "When a site's connection breaks, and when it is back": "사이트 연결이 끊겼을 때와 다시 연결됐을 때",
    "Disconnect Protection": "연결 끊김 보호",
    "Check Disconnect Protection.": "연결 끊김 보호를 확인하세요.",
    "Without it, {sites} may end your stream as soon as the connection breaks. Glint cannot see whether it is on.": "꺼져 있으면 연결이 끊기는 즉시 {sites}에서 방송이 끝날 수 있어요. 켜져 있는지는 Glint가 알 수 없어요.",
    "Keeps your stream up for {n} s when the connection breaks. Glint cannot see whether it is on": "연결이 끊겨도 {n}초 동안 방송을 유지해요. 켜져 있는지는 Glint가 알 수 없어요",
    "Keeps your stream up for {n} s when the connection breaks. On Kick it is under Stream URL and Key, Advanced, while you are offline. Glint cannot see whether it is on": "연결이 끊겨도 {n}초 동안 방송을 유지해요. Kick에서는 방송 중이 아닐 때 Stream URL and Key의 Advanced에 있어요. 켜져 있는지는 Glint가 알 수 없어요",
    "It is on": "켜져 있어요",
    "Open settings": "설정 열기",
    "Slow connection": "느린 연결",
    "Offline": "오프라인",
    "Reconnecting in {n} s": "{n}초 후 재연결",
    "Connecting again in {n} s": "{n}초 후 다시 연결",
    "No connection to {site}.": "{site}에 연결할 수 없어요.",
    "The server address is not a streaming server.": "이 서버 주소는 방송 서버가 아니에요.",
    "{site} refused the stream. Check the stream key.": "{site}에서 방송을 거부했어요. 스트림 키를 확인하세요.",
    "{site} closed the connection. Check the stream key.": "{site}에서 연결을 끊었어요. 스트림 키를 확인하세요.",
    "{site} could not be reached securely.": "{site}에 안전하게 연결할 수 없어요.",
    "{site} could not be reached for the whole time set for reconnecting.": "설정한 재연결 시간 동안 {site}에 연결하지 못했어요.",
    "{sites} is offline.": "{sites} 오프라인.",
    "Not connected: {name}. Viewers do not hear it until it is back.": "연결되지 않음: {name}. 다시 연결될 때까지 시청자에게 들리지 않아요.",
    "Viewers on {sites} may see a new stream when the connection is back.": "다시 연결되면 {sites} 시청자에게 새 방송으로 보일 수 있어요.",
    "Your internet is slow. The bitrate is at {n}% until it is steady again.": "인터넷이 느려요. 안정될 때까지 비트레이트가 {n}%로 낮아져요.",
    "The picture fails, so viewers see a plain one until it is back. The stream is still up.": "화면을 가져오지 못해 돌아올 때까지 시청자에게 단색 화면이 보여요. 방송은 계속돼요.",
    "Your stream on {sites} was cut off at {time}.": "{sites} 방송이 {time}에 끊겼어요.",
    "A new stream starts on {sites}.": "{sites}에서는 새 방송으로 시작돼요.",
    "Resume stream": "방송 이어가기",
    "End stream": "방송 끝내기",
    "Restart and resume": "재시작 후 이어가기",
    "Restart Glint": "Glint 재시작",
    "Restart the PC": "PC 재시작",
    "The recording ends.": "녹화는 끝나요.",
    "The stream stays open, and Glint goes on with it after the restart. Twitch and Kick keep it only with Disconnect Protection on.": "방송은 열린 채로 있고, 재시작 후 Glint가 이어가요. Twitch와 Kick은 연결 끊김 보호가 켜져 있을 때만 방송을 유지해요.",
    "Resume by itself": "자동으로 이어가기",
    "When Glint or the PC went down while you were live. When it is off, Glint asks first": "방송 중에 Glint나 PC가 꺼졌을 때예요. 꺼 두면 Glint가 먼저 물어봐요",
    "A custom server has no title or category.": "사용자 지정 서버에는 제목이나 카테고리가 없어요.",
    "Add a tag": "태그 추가",
    "All tags together: up to {n} characters": "태그 전체 합계 최대 {n}자",
    "Already there": "이미 있어요",
    "Anyone who has it can stream as you": "이 키를 가진 사람은 누구나 내 이름으로 방송할 수 있어요",
    "Edit all": "모두 편집",
    "For your link and your chat": "내 링크와 채팅에 사용돼요",
    "From the same page": "같은 페이지에 있어요",
    "Kick dashboard, Settings, Stream URL and Key": "Kick 대시보드, Settings, Stream URL and Key",
    "Last time in {game}": "지난번 {game}",
    "More results": "검색 결과 더 보기",
    "Needs attention": "확인 필요",
    "Needs sign in": "로그인 필요",
    "No spaces or special characters": "공백과 특수문자는 쓸 수 없어요",
    "Not saved yet": "아직 저장되지 않음",
    "Not set": "설정 안 함",
    "Nothing found": "결과 없음",
    "Of the 10,000 a day that all Glint users share": "모든 Glint 사용자가 함께 쓰는 하루 10,000 중",
    "Optional. For your link": "선택 사항. 내 링크용",
    "Optional. Where viewers watch you": "선택 사항. 시청자가 보는 곳",
    "Playing now": "지금 플레이 중",
    "Popular": "인기",
    "Press Go LIVE on LIVE Center, then copy the Server URL and Stream Key. The key changes when you sign out of TikTok": "LIVE Center에서 Go LIVE를 누른 뒤 Server URL과 Stream Key를 복사하세요. TikTok에서 로그아웃하면 키가 바뀌어요",
    "Recent": "최근",
    "Saved": "저장됨",
    "Saving…": "저장 중…",
    "Search categories": "카테고리 검색",
    "Sign in": "로그인",
    "Sign in to set the title and category here.": "로그인하면 여기서 제목과 카테고리를 정할 수 있어요.",
    "That character is not allowed": "쓸 수 없는 문자예요",
    "TikTok has no way for apps to set the title or the topic.": "TikTok은 앱에서 제목이나 주제를 정하는 기능을 제공하지 않아요.",
    "TikTok shows a tall picture": "TikTok은 세로 화면으로 보여요",
    "TikTok suggests about 2500 to 4000 kbps": "TikTok 권장값은 약 2500~4000kbps예요",
    "Twitch dashboard, Settings, Stream": "Twitch 대시보드, Settings, Stream",
    "Type to search": "입력해서 검색",
    "Up to {n} characters": "최대 {n}자",
    "Up to {n} tags": "태그는 최대 {n}개",
    "Update all": "모두 업데이트",
    "Used when you go live": "방송을 시작할 때 적용돼요",
    "YouTube Studio, Go live, Stream": "YouTube 스튜디오, 라이브 스트리밍 시작, 스트림",
    "YouTube did not take the tags": "YouTube에서 태그를 받지 않았어요",
    "YouTube gets the title only.": "YouTube에는 제목만 적용돼요.",
    "YouTube has no field for a single game.": "YouTube에는 게임을 따로 정하는 항목이 없어요.",
    "{n} units": "{n}유닛",
    "Server": "서버",
    "Picked by Twitch": "Twitch가 선택",
    "Find the fastest": "가장 빠른 서버 찾기",
    "Testing…": "확인 중…",
    "YouTube has ended this stream.": "YouTube가 이 방송을 종료했어요.",
    "Start a new one": "새로 시작",
    "YouTube has not started this stream yet.": "YouTube가 이 방송을 아직 시작하지 않았어요.",
    "Open YouTube Studio": "YouTube 스튜디오 열기",
    "YouTube still shows your stream as open.": "YouTube에 방송이 아직 열려 있어요.",
    "Glint tries again every 10 minutes.": "Glint가 10분마다 다시 시도해요.",
    "End it in YouTube Studio.": "YouTube 스튜디오에서 종료해 주세요.",
    "It has ended": "종료했어요",
    "Glint's YouTube allowance for today is used up. It is back after midnight Pacific time.": "오늘 Glint가 쓸 수 있는 YouTube 사용량을 모두 썼어요. 태평양 시간으로 자정이 지나면 다시 돼요.",
    "Go live with your stream key?": "스트림 키로 방송할까요?",
    "Your stream key still works. The title and who can watch are then the ones set on YouTube.": "스트림 키는 그대로 쓸 수 있어요. 이때 제목과 공개 범위는 YouTube에 설정된 대로예요.",
    "Leave YouTube out": "YouTube 제외",
    "The YouTube chat limit for today is reached. The chat comes back after midnight Pacific time.": "오늘 쓸 수 있는 YouTube 채팅 사용량을 모두 썼어요. 채팅은 태평양 시간으로 자정이 지나면 다시 돼요.",
    "Open YouTube chat": "YouTube 채팅 열기",
    "YouTube limits how much all Glint users can read together. On a long stream the chat gets slower, and it can stop for the day": "모든 Glint 사용자가 함께 읽을 수 있는 양이 YouTube에서 정해져 있어요. 방송이 길어지면 채팅이 느려지고, 그날은 멈출 수도 있어요",
    "Twitch recommends up to {most} kbps. You send {n}.": "Twitch 권장 최대치는 {most} kbps예요. 지금은 {n} kbps로 보내요.",
    "Kick takes up to {most} kbps. You send {n}.": "Kick은 최대 {most} kbps까지 받아요. 지금은 {n} kbps로 보내요.",
    "Set {n} kbps": "{n} kbps로 설정",
  },
  el: {
    "offline": "εκτός σύνδεσης",
    "Commands:": "Εντολές:",
    "No commands yet": "Δεν υπάρχουν εντολές ακόμα",
    "{cmd} is already a command": "Η {cmd} υπάρχει ήδη",
    "There is no {cmd}": "Δεν υπάρχει {cmd}",
    "{cmd} added": "Η {cmd} προστέθηκε",
    "{cmd} changed": "Η {cmd} άλλαξε",
    "{cmd} deleted": "Η {cmd} διαγράφηκε",
    "Title: {title}": "Τίτλος: {title}",
    "Category: {name}": "Κατηγορία: {name}",
    "Unknown command /{name}. Type / to see them.": "Άγνωστη εντολή /{name}. Γράψε / για να τις δεις.",
    "Moderation commands work with your Twitch chat: connect Twitch on the Stream page": "Οι εντολές συντονισμού δουλεύουν με τη συνομιλία Twitch: σύνδεσε το Twitch στη σελίδα Μετάδοσης",
    "Connect Twitch once more on the Stream page to allow /{name}": "Συνδέστε ξανά το Twitch στη σελίδα Μετάδοση για να επιτραπεί το /{name}",
    "No Twitch user called {name}": "Δεν υπάρχει χρήστης Twitch {name}",
    "Who? {usage}": "Ποιος; {usage}",
    "Twitch said no:": "Το Twitch αρνήθηκε:",
    "{name} is timed out for {time}": "Ο/Η {name} έχει αποκλεισμό για {time}",
    "{name}'s timeout is over": "Ο προσωρινός αποκλεισμός του/της {name} έληξε",
    "Say why: {usage}": "Γράψε τον λόγο: {usage}",
    "{name} is warned": "Ο/Η {name} πήρε προειδοποίηση",
    "{name} is a VIP now": "Ο/Η {name} είναι τώρα VIP",
    "{name} is no longer a VIP": "Ο/Η {name} δεν είναι πια VIP",
    "Chat cleared": "Η συνομιλία καθαρίστηκε",
    "Slow mode on: {n} seconds": "Αργή λειτουργία: {n} δευτερόλεπτα",
    "Slow mode off": "Αργή λειτουργία ανενεργή",
    "Followers-only mode on: following for {time}": "Μόνο ακόλουθοι: που ακολουθούν {time}",
    "Followers-only mode on": "Μόνο ακόλουθοι ενεργό",
    "Followers-only mode off": "Μόνο ακόλουθοι ανενεργό",
    "Subscribers-only mode on": "Μόνο συνδρομητές ενεργό",
    "Subscribers-only mode off": "Μόνο συνδρομητές ανενεργό",
    "Emote-only mode on": "Μόνο emotes ενεργό",
    "Emote-only mode off": "Μόνο emotes ανενεργό",
    "Unique-chat mode on": "Μοναδικά μηνύματα ενεργό",
    "Unique-chat mode off": "Μοναδικά μηνύματα ανενεργό",
    "Shoutout to {name}": "Shoutout στον/στην {name}",
    "Say what: {usage}": "Γράψε το μήνυμα: {usage}",
    "Announced": "Ανακοινώθηκε",
    "Raiding {name}: Twitch sends your viewers over in a few seconds": "Raid στον/στην {name}: το Twitch στέλνει τους θεατές σε λίγα δευτερόλεπτα",
    "Raid cancelled": "Το raid ακυρώθηκε",
    "Title changed to {title}": "Ο τίτλος έγινε {title}",
    "No Twitch category called {name}": "Δεν υπάρχει κατηγορία Twitch {name}",
    "Category changed to {name}": "Η κατηγορία έγινε {name}",
    "Stream marker added": "Προστέθηκε δείκτης μετάδοσης",
    "day": "ημέρα",
    "days": "ημέρες",
    "hour": "ώρα",
    "hours": "ώρες",
    "minute": "λεπτό",
    "minutes": "λεπτά",
    "second": "δευτερόλεπτο",
    "seconds": "δευτερόλεπτα",
    "Connect Twitch again": "Σύνδεσε ξανά το Twitch",
    "Timeout": "Προσωρινός αποκλεισμός",
    "1 min": "1 λεπτό",
    "10 min": "10 λεπτά",
    "1 hour": "1 ώρα",
    "1 day": "1 ημέρα",
    "Remove VIP": "Αφαίρεση VIP",
    "Make VIP": "Ορισμός VIP",
    "Shoutout": "Shoutout",
    "Twitch permissions": "Άδειες Twitch",
    "To see follows, subs, bits, raids and channel points, connect Twitch once more": "Για να βλέπετε follows, subs, bits, raids και πόντους καναλιού, συνδέστε ξανά το Twitch",
    "For /vip, /slow, /shoutout, /announce, /raid and /warn, connect Twitch once more": "Για τα /vip, /slow, /shoutout, /announce, /raid και /warn, συνδέστε ξανά το Twitch",
    "Chat commands": "Εντολές συνομιλίας",
    "$(user) who asked, $(touser) who they named, $(query) what they wrote after it, $(1) to $(9) its words, $(count) how many times it was used, $(uptime), $(channel), $(game), $(title), $(randnum 1,100), $(time Europe/London). Moderators can type !commands add, edit or delete in chat.": "$(user) ποιος ρώτησε, $(touser) ποιον ανέφερε, $(query) τι έγραψε μετά, $(1) έως $(9) οι λέξεις, $(count) πόσες φορές χρησιμοποιήθηκε, $(uptime), $(channel), $(game), $(title), $(randnum 1,100), $(time Europe/London). Οι συντονιστές γράφουν !commands add, edit ή delete στη συνομιλία.",
    "Written as for Nightbot: $(user), $(touser), $(query), $(count), $(uptime) and more": "Όπως στο Nightbot: $(user), $(touser), $(query), $(count), $(uptime) και άλλα",
    "Glint's answer in chat": "Η απάντηση του Glint στη συνομιλία",
    "Who can use it": "Ποιος τη χρησιμοποιεί",
    "Cooldown": "Χρόνος αναμονής",
    "s": "δ",
    "Also !names": "Άλλα !ονόματα",
    "Times used": "Φορές χρήσης",
    "Ban someone from the chat": "Αποκλεισμός από τη συνομιλία",
    "Lift a ban or a timeout": "Άρση αποκλεισμού",
    "Timeout: seconds, or 1m, 1h, 1d (10 minutes when left out)": "Προσωρινός αποκλεισμός: δευτερόλεπτα ή 1m, 1h, 1d (10 λεπτά αν λείπει)",
    "End a timeout": "Τέλος προσωρινού αποκλεισμού",
    "Warn someone (they must accept it to chat again)": "Προειδοποίηση (πρέπει να την αποδεχτεί για να ξαναγράψει)",
    "Make someone a moderator": "Ορισμός συντονιστή",
    "Remove a moderator": "Αφαίρεση συντονιστή",
    "Make someone a VIP": "Ορισμός VIP",
    "Remove a VIP": "Αφαίρεση VIP",
    "Clear the chat for everyone": "Καθαρισμός συνομιλίας για όλους",
    "Slow mode: seconds between messages (3 to 120)": "Αργή λειτουργία: δευτερόλεπτα ανάμεσα στα μηνύματα (3 έως 120)",
    "Followers-only mode, for those following at least this long": "Μόνο ακόλουθοι, όσοι ακολουθούν τουλάχιστον τόσο",
    "Subscribers-only mode": "Μόνο συνδρομητές",
    "Emote-only mode": "Μόνο emotes",
    "Unique-chat mode: no repeated messages": "Μοναδικά μηνύματα: χωρίς επαναλήψεις",
    "Shoutout another streamer (also /so)": "Shoutout σε άλλον streamer (και /so)",
    "An announcement (also /announceblue, green, orange, purple)": "Ανακοίνωση (και /announceblue, green, orange, purple)",
    "Raid another channel": "Raid σε άλλο κανάλι",
    "Cancel the raid": "Ακύρωση raid",
    "Change the stream's title": "Αλλαγή τίτλου μετάδοσης",
    "Change the stream's category (also /category)": "Αλλαγή κατηγορίας (και /category)",
    "A stream marker at this moment, for highlights": "Δείκτης μετάδοσης τώρα, για highlights",
    "Everyone": "Όλοι",
    "Subscribers": "Συνδρομητές",
    "VIPs": "VIP",
    "Moderators": "Συντονιστές",
    "Only me": "Μόνο εγώ",
    "Chat": "Συνομιλία",
    "LIVE": "ΖΩΝΤΑΝΑ",
    "Start Streaming": "Έναρξη μετάδοσης",
    "Stop Streaming": "Διακοπή μετάδοσης",
    "Not live": "Εκτός αέρα",
    "Twitch stopped sending the chat. Connect Twitch again.": "Το Twitch σταμάτησε να στέλνει τη συνομιλία. Σύνδεσε ξανά το Twitch.",
    "Connect your Twitch account to see your chat.": "Σύνδεσε τον λογαριασμό Twitch για να δεις τη συνομιλία.",
    "Twitch did not open the chat:": "Το Twitch δεν άνοιξε τη συνομιλία:",
    "Reply": "Απάντηση",
    "Timeout 10 min": "Αποκλεισμός 10 λεπτά",
    "Unban": "Άρση αποκλεισμού",
    "Ban": "Αποκλεισμός",
    "Remove mod": "Αφαίρεση mod",
    "Make mod": "Ορισμός mod",
    "Replying to @{name}": "Απάντηση στον @{name}",
    "Message deleted": "Το μήνυμα διαγράφηκε",
    "Connect your Twitch account on the Stream page to see and answer your chat here.": "Σύνδεσε τον λογαριασμό Twitch στη σελίδα Μετάδοσης για να βλέπεις και να απαντάς στη συνομιλία εδώ.",
    "To use chat, connect Twitch once more.": "Για να χρησιμοποιήσετε το chat, συνδέστε ξανά το Twitch.",
    "This version of Glint cannot open the chat.": "Αυτή η έκδοση του Glint δεν ανοίγει τη συνομιλία.",
    "Connecting to your chat…": "Σύνδεση στη συνομιλία…",
    "No messages yet. New ones show here.": "Κανένα μήνυμα ακόμα. Τα νέα εμφανίζονται εδώ.",
    "Send a message": "Στείλε μήνυμα",
    "Send": "Αποστολή",
    "Done": "Έγινε",
    "{name} is timed out for 10 minutes": "Ο/Η {name} αποκλείστηκε για 10 λεπτά",
    "Ban {name}?": "Αποκλεισμός του/της {name};",
    "They can no longer chat in your channel until you unban them.": "Δεν θα μπορεί να γράφει στο κανάλι σου μέχρι να άρεις τον αποκλεισμό.",
    "{name} is banned": "Ο/Η {name} αποκλείστηκε",
    "{name} is unbanned": "Ο/Η {name} δεν είναι πια αποκλεισμένος/η",
    "{name} is a moderator now": "Ο/Η {name} είναι πλέον mod",
    "{name} is no longer a moderator": "Ο/Η {name} δεν είναι πλέον mod",
    "Host": "Οικοδεσπότης",
    "Mod": "Mod",
    "VIP": "VIP",
    "Sub": "Συνδρομητής",
    "The connection was lost. Connecting again…": "Η σύνδεση χάθηκε. Γίνεται ξανά σύνδεση…",
    "Reconnecting…": "Επανασύνδεση…",
    "The screen capture stopped and is starting again. The stream is still up.": "Η καταγραφή οθόνης σταμάτησε και ξεκινά ξανά. Η μετάδοση συνεχίζεται.",
    "No game is on screen, so viewers see a black picture until it is back.": "Δεν υπάρχει παιχνίδι στην οθόνη, οπότε οι θεατές βλέπουν μαύρη εικόνα μέχρι να επιστρέψει.",
    "The window is closed or minimized, so viewers see a black picture until it is back.": "Το παράθυρο είναι κλειστό ή ελαχιστοποιημένο, οπότε οι θεατές βλέπουν μαύρη εικόνα μέχρι να επιστρέψει.",
    "The stream ended.": "Η μετάδοση τελείωσε.",
    "You were live for {time}.": "Ήσουν σε μετάδοση για {time}.",
    "Give the stream a title first": "Δώσε πρώτα έναν τίτλο στη μετάδοση",
    "Twitch has no category called {name}": "Το Twitch δεν έχει κατηγορία με όνομα {name}",
    "Twitch did not take the change": "Το Twitch δεν δέχτηκε την αλλαγή",
    "Title and category": "Τίτλος και κατηγορία",
    "Connect Twitch once more to set the title, category and tags from Glint": "Συνδέστε ξανά το Twitch για να ορίζετε τίτλο, κατηγορία και ετικέτες από το Glint",
    "Connect again": "Σύνδεση ξανά",
    "Twitch did not take the change:": "Το Twitch δεν δέχτηκε την αλλαγή:",
    "Updated on Twitch": "Ενημερώθηκε στο Twitch",
    "Works while you are live too": "Λειτουργεί και κατά τη μετάδοση",
    "Title": "Τίτλος",
    "What viewers see above your stream": "Αυτό που βλέπουν οι θεατές πάνω από τη μετάδοσή σου",
    "Stream title": "Τίτλος μετάδοσης",
    "Category": "Κατηγορία",
    "Tags": "Ετικέτες",
    "Up to 10, with commas between them": "Έως 10, χωρισμένες με κόμματα",
    "Update on Twitch": "Ενημέρωση στο Twitch",
    "Updating…": "Ενημέρωση…",
    "Update": "Ενημέρωση",
    "Your stream's link": "Ο σύνδεσμος της μετάδοσής σου",
    "Update Glint to go live with this version of Stream": "Ενημέρωσε το Glint για να μεταδώσεις με αυτή την έκδοση της Μετάδοσης",
    "Link copied: {link}": "Ο σύνδεσμος αντιγράφηκε: {link}",
    "YouTube did not say whose channel this is": "Το YouTube δεν είπε ποιανού είναι το κανάλι",
    "This Google account has no YouTube channel": "Αυτός ο λογαριασμός Google δεν έχει κανάλι στο YouTube",
    "YouTube sign-in is not set up on Glint's server yet": "Η σύνδεση με το YouTube δεν έχει ρυθμιστεί ακόμη στον διακομιστή του Glint",
    "Google did not answer": "Η Google δεν απάντησε",
    "The sign-in was declined on Google": "Η σύνδεση απορρίφθηκε στη Google",
    "Google refused the sign-in": "Η Google αρνήθηκε τη σύνδεση",
    "Approve Glint on Google": "Έγκρινε το Glint στη Google",
    "YouTube account": "Λογαριασμός YouTube",
    "YouTube asks you to sign in again": "Το YouTube ζητά να συνδεθείς ξανά",
    "Connect YouTube": "Σύνδεση YouTube",
    "{n} watching": "{n} παρακολουθούν",
    "Live on YouTube.": "Ζωντανά στο YouTube.",
    "YouTube did not say how the stream is doing:": "Το YouTube δεν είπε πώς πάει η μετάδοση:",
    "Waiting for YouTube to show the stream…": "Αναμονή μέχρι το YouTube να δείξει τη μετάδοση…",
    "YouTube did not take the change": "Το YouTube δεν δέχτηκε την αλλαγή",
    "YouTube did not take the change:": "Το YouTube δεν δέχτηκε την αλλαγή:",
    "Updated on YouTube": "Ενημερώθηκε στο YouTube",
    "Update on YouTube": "Ενημέρωση στο YouTube",
    "Code copied": "Ο κωδικός αντιγράφηκε",
    "Press <b>Open page in new tab</b> below. Google's sign-in page opens in your browser.": "Πάτησε <b>Άνοιγμα σελίδας σε νέα καρτέλα</b> παρακάτω. Η σελίδα σύνδεσης της Google ανοίγει στον περιηγητή σου.",
    "Type in this code:": "Γράψε αυτόν τον κωδικό:",
    "Copy": "Αντιγραφή",
    "Getting a code…": "Λήψη κωδικού…",
    "Pick your YouTube channel and press <b>Allow</b>.": "Διάλεξε το κανάλι σου στο YouTube και πάτησε <b>Να επιτρέπεται</b>.",
    "Come back to Glint. It connects by itself.": "Γύρνα στο Glint. Συνδέεται μόνο του.",
    "Waiting for you to finish on Google…": "Αναμονή μέχρι να τελειώσεις στη Google…",
    "Open page in new tab": "Άνοιγμα σελίδας σε νέα καρτέλα",
    "Enter this code on {page}, then pick your YouTube channel": "Γράψε αυτόν τον κωδικό στο {page} και διάλεξε το κανάλι σου στο YouTube",
    "Signed in as {name}. Live streaming is not switched on for this channel: switch it on in YouTube Studio (it can take a day), then connect again. Or paste a stream key below": "Συνδεδεμένος ως {name}. Η ζωντανή μετάδοση δεν είναι ενεργή σε αυτό το κανάλι: ενεργοποίησέ τη στο YouTube Studio (μπορεί να πάρει μια μέρα) και σύνδεσε ξανά. Ή επικόλλησε ένα κλειδί μετάδοσης παρακάτω",
    "{name} live": "{name} ζωντανά",
    "YouTube did not answer": "Το YouTube δεν απάντησε",
    "Used when you go live. While live, Update sends changes": "Ισχύει όταν ξεκινάς μετάδοση. Κατά τη μετάδοση, η Ενημέρωση στέλνει τις αλλαγές",
    "Description": "Περιγραφή",
    "Optional": "Προαιρετικό",
    "Signed in as: {name}": "Συνδεδεμένος ως: {name}",
    "Visibility": "Ορατότητα",
    "Public": "Δημόσια",
    "Unlisted": "Μη καταχωρισμένη",
    "Private": "Ιδιωτική",
    "YouTube did not set up the stream:": "Το YouTube δεν έστησε τη μετάδοση:",
    "Twitch did not say whose account this is": "Το Twitch δεν είπε ποιανού είναι ο λογαριασμός",
    "Twitch did not give the stream key": "Το Twitch δεν έδωσε το κλειδί μετάδοσης",
    "Twitch did not answer": "Το Twitch δεν απάντησε",
    "The code ran out before it was approved. Try again.": "Ο κωδικός έληξε πριν εγκριθεί. Δοκίμασε ξανά.",
    "Twitch refused the sign-in": "Το Twitch αρνήθηκε τη σύνδεση",
    "Approve Glint on Twitch": "Έγκρινε το Glint στο Twitch",
    "Check that twitch.tv shows this code, then press Authorize there": "Ελέγξτε ότι το twitch.tv δείχνει αυτόν τον κωδικό και πατήστε εκεί Authorize",
    "Open Twitch": "Άνοιγμα Twitch",
    "Twitch account": "Λογαριασμός Twitch",
    "Signed in as {name}. Glint reads your stream key from Twitch": "Συνδεδεμένος ως {name}. Το Glint διαβάζει το κλειδί μετάδοσης από το Twitch",
    "Disconnect": "Αποσύνδεση",
    "Privacy policy": "Πολιτική απορρήτου",
    "privacy policy": "πολιτική απορρήτου",
    "YouTube Terms of Service": "Όρους Παροχής Υπηρεσιών του YouTube",
    "Google Privacy Policy": "Πολιτική Απορρήτου της Google",
    "Glint uses YouTube API Services. By connecting, you agree to the {terms}. Google's handling of your data is covered by the {google}. See Glint's {privacy} for what it reads and keeps.": "Το Glint χρησιμοποιεί τις Υπηρεσίες API του YouTube. Συνδέοντας, αποδέχεστε τους {terms}. Ο χειρισμός των δεδομένων σας από την Google διέπεται από την {google}. Δείτε την {privacy} του Glint για το τι διαβάζει και κρατά.",
    "Could not sign in:": "Η σύνδεση απέτυχε:",
    "Twitch asks you to sign in again": "Το Twitch ζητά να συνδεθείς ξανά",
    "Sign in and Glint gets your stream key by itself. Or paste the key below": "Συνδέσου και το Glint παίρνει μόνο του το κλειδί μετάδοσης. Ή επικόλλησε το κλειδί παρακάτω",
    "Connect Twitch": "Σύνδεση Twitch",
    "Stream": "Μετάδοση",
    "Go live": "Έναρξη μετάδοσης",
    "Stop streaming": "Διακοπή μετάδοσης",
    "Streaming": "Μετάδοση",
    "Connecting…": "Σύνδεση…",
    "Streaming for {time}": "Μετάδοση εδώ και {time}",
    "Connecting to the server…": "Σύνδεση με τον διακομιστή…",
    "Start / stop streaming": "Έναρξη / διακοπή μετάδοσης",
    "The stream stopped.": "Η μετάδοση σταμάτησε.",
    "{encoder} did not start, so the processor does its work. Games may run slower.": "Το {encoder} δεν ξεκίνησε, οπότε τη δουλειά του την κάνει ο επεξεργαστής. Τα παιχνίδια ίσως τρέχουν πιο αργά.",
    "Custom server": "Προσαρμοσμένος διακομιστής",
    "Server address": "Διεύθυνση διακομιστή",
    "Starts with rtmp:// or rtmps://": "Ξεκινά με rtmp:// ή rtmps://",
    "Stream key": "Κλειδί μετάδοσης",
    "Only the game": "Μόνο το παιχνίδι",
    "Whole screen": "Ολόκληρη η οθόνη",
    "The stream shows your whole screen, including other windows and messages. Glint can show only the game instead.": "Η μετάδοση δείχνει όλη την οθόνη σας, μαζί με άλλα παράθυρα και μηνύματα. Το Glint μπορεί να δείχνει μόνο το παιχνίδι.",
    "A game in a window that cannot be captured by itself is not shown either: set it to fullscreen or borderless.": "Ούτε ένα παιχνίδι σε παράθυρο που δεν καταγράφεται μόνο του φαίνεται: βάλε το σε πλήρη οθόνη ή σε παράθυρο χωρίς περίγραμμα.",
    "1 minute": "1 λεπτό",
    "{n} minutes": "{n} λεπτά",
    "Until I end the stream": "Μέχρι να τελειώσω τη μετάδοση",
    "Keep reconnecting for": "Διάρκεια επανασύνδεσης",
    "When the connection to a site breaks. The others go on meanwhile": "Όταν κόβεται η σύνδεση με έναν ιστότοπο. Οι υπόλοιποι συνεχίζουν",
    "Adapt the bitrate": "Προσαρμογή του bitrate",
    "Lowers it when your internet is slow, and raises it again when it is steady": "Μειώνεται όταν το ίντερνετ είναι αργό και ανεβαίνει ξανά όταν σταθεροποιηθεί",
    "Connection sounds": "Ήχοι σύνδεσης",
    "When a site's connection breaks, and when it is back": "Όταν κόβεται η σύνδεση με έναν ιστότοπο και όταν επανέρχεται",
    "Disconnect Protection": "Προστασία αποσύνδεσης",
    "Check Disconnect Protection.": "Έλεγξε την προστασία αποσύνδεσης.",
    "Without it, {sites} may end your stream as soon as the connection breaks. Glint cannot see whether it is on.": "Χωρίς αυτήν, η μετάδοση στο {sites} μπορεί να τελειώσει μόλις κοπεί η σύνδεση. Το Glint δεν μπορεί να δει αν είναι ενεργή.",
    "Keeps your stream up for {n} s when the connection breaks. Glint cannot see whether it is on": "Κρατά τη μετάδοση ζωντανή για {n} δ. όταν κόβεται η σύνδεση. Το Glint δεν μπορεί να δει αν είναι ενεργή",
    "Keeps your stream up for {n} s when the connection breaks. On Kick it is under Stream URL and Key, Advanced, while you are offline. Glint cannot see whether it is on": "Κρατά τη μετάδοση ζωντανή για {n} δ. όταν κόβεται η σύνδεση. Στο Kick βρίσκεται στο Stream URL and Key, Advanced, όσο δεν μεταδίδεις. Το Glint δεν μπορεί να δει αν είναι ενεργή",
    "It is on": "Είναι ενεργή",
    "Open settings": "Άνοιγμα ρυθμίσεων",
    "Slow connection": "Αργή σύνδεση",
    "Offline": "Εκτός σύνδεσης",
    "Reconnecting in {n} s": "Επανασύνδεση σε {n} δ.",
    "Connecting again in {n} s": "Νέα σύνδεση σε {n} δ.",
    "No connection to {site}.": "Δεν υπάρχει σύνδεση με {site}.",
    "The server address is not a streaming server.": "Η διεύθυνση δεν ανήκει σε διακομιστή μετάδοσης.",
    "{site} refused the stream. Check the stream key.": "Το {site} απέρριψε τη μετάδοση. Έλεγξε το κλειδί μετάδοσης.",
    "{site} closed the connection. Check the stream key.": "Το {site} έκλεισε τη σύνδεση. Έλεγξε το κλειδί μετάδοσης.",
    "{site} could not be reached securely.": "Δεν ήταν δυνατή ασφαλής σύνδεση με {site}.",
    "{site} could not be reached for the whole time set for reconnecting.": "Το {site} δεν ήταν προσβάσιμο σε όλη τη διάρκεια επανασύνδεσης.",
    "{sites} is offline.": "{sites}: εκτός σύνδεσης.",
    "Not connected: {name}. Viewers do not hear it until it is back.": "Δεν είναι συνδεδεμένο: {name}. Οι θεατές δεν το ακούν μέχρι να επανέλθει.",
    "Viewers on {sites} may see a new stream when the connection is back.": "Όταν επανέλθει η σύνδεση, οι θεατές στο {sites} ίσως δουν νέα μετάδοση.",
    "Your internet is slow. The bitrate is at {n}% until it is steady again.": "Το ίντερνετ είναι αργό. Το bitrate μένει στο {n}% μέχρι να σταθεροποιηθεί.",
    "The picture fails, so viewers see a plain one until it is back. The stream is still up.": "Η εικόνα απέτυχε, οπότε οι θεατές βλέπουν μια απλή μέχρι να επανέλθει. Η μετάδοση συνεχίζεται.",
    "Your stream on {sites} was cut off at {time}.": "Η μετάδοσή σου στο {sites} κόπηκε στις {time}.",
    "A new stream starts on {sites}.": "Στο {sites} θα ξεκινήσει νέα μετάδοση.",
    "Resume stream": "Συνέχιση μετάδοσης",
    "End stream": "Τέλος μετάδοσης",
    "Restart and resume": "Επανεκκίνηση και συνέχιση",
    "Restart Glint": "Επανεκκίνηση Glint",
    "Restart the PC": "Επανεκκίνηση υπολογιστή",
    "The recording ends.": "Η εγγραφή τελειώνει.",
    "The stream stays open, and Glint goes on with it after the restart. Twitch and Kick keep it only with Disconnect Protection on.": "Η μετάδοση μένει ανοιχτή και το Glint τη συνεχίζει μετά την επανεκκίνηση. Το Twitch και το Kick την κρατούν μόνο με ενεργή προστασία αποσύνδεσης.",
    "Resume by itself": "Αυτόματη συνέχιση",
    "When Glint or the PC went down while you were live. When it is off, Glint asks first": "Όταν το Glint ή ο υπολογιστής έκλεισε ενώ μετέδιδες. Όταν είναι ανενεργό, το Glint ρωτά πρώτα",
    "!clip in chat": "!clip στη συνομιλία",
    "A custom server has no title or category.": "Ένας προσαρμοσμένος διακομιστής δεν έχει τίτλο ή κατηγορία.",
    "Add a tag": "Προσθήκη ετικέτας",
    "Add an Alerts box to a scene to see it on the stream": "Πρόσθεσε ένα πλαίσιο ειδοποιήσεων σε μια σκηνή για να φαίνεται στη μετάδοση",
    "Add command": "Προσθήκη εντολής",
    "Add message": "Προσθήκη μηνύματος",
    "Add reward": "Προσθήκη ανταμοιβής",
    "Add your Kick channel name on the Stream page to see your chat here.": "Πρόσθεσε το όνομα του καναλιού σου στο Kick στη σελίδα Μετάδοση για να βλέπεις εδώ τη συνομιλία.",
    "Alert delay": "Καθυστέρηση ειδοποίησης",
    "Alert duration": "Διάρκεια ειδοποίησης",
    "Alerts show in the chat, and on the stream in the scene's Alerts box. Pick an event on the left to set what it shows.": "Οι ειδοποιήσεις φαίνονται στη συνομιλία και στη μετάδοση, στο πλαίσιο ειδοποιήσεων της σκηνής. Διάλεξε ένα συμβάν αριστερά για να ορίσεις τι δείχνει.",
    "Alerts show in the chat. Add an Alerts box to a scene to show them on the stream too.": "Οι ειδοποιήσεις φαίνονται στη συνομιλία. Πρόσθεσε ένα πλαίσιο ειδοποιήσεων σε μια σκηνή για να φαίνονται και στη μετάδοση.",
    "All alerts are off": "Όλες οι ειδοποιήσεις είναι ανενεργές",
    "All tags together: up to {n} characters": "Όλες οι ετικέτες μαζί: έως {n} χαρακτήρες",
    "Already there": "Υπάρχει ήδη",
    "Anyone who has it can stream as you": "Όποιος το έχει μπορεί να μεταδίδει ως εσύ",
    "Approve Glint on Kick": "Έγκριση του Glint στο Kick",
    "Bits and Super Chats": "Bits και Super Chat",
    "Channel name": "Όνομα καναλιού",
    "Channel points": "Πόντοι καναλιού",
    "Chat in Glint": "Συνομιλία στο Glint",
    "Chat is switched off for this stream on YouTube.": "Η συνομιλία είναι ανενεργή για αυτή τη μετάδοση στο YouTube.",
    "Chat works with Twitch, Kick and YouTube.": "Η συνομιλία λειτουργεί με Twitch, Kick και YouTube.",
    "Chat works with Twitch, Kick and YouTube. TikTok chat is not in Glint yet.": "Η συνομιλία λειτουργεί με Twitch, Kick και YouTube. Η συνομιλία του TikTok δεν υπάρχει ακόμη στο Glint.",
    "Choose…": "Επιλογή…",
    "Clip saved for {name}'s reward": "Το κλιπ αποθηκεύτηκε για την ανταμοιβή: {name}",
    "Clip saved from chat by {name}": "Το κλιπ αποθηκεύτηκε από τη συνομιλία: {name}",
    "Connect Kick": "Σύνδεση Kick",
    "Connect your Kick account": "Σύνδεσε τον λογαριασμό σου στο Kick",
    "Connect your Twitch account": "Σύνδεσε τον λογαριασμό σου στο Twitch",
    "Copy link": "Αντιγραφή συνδέσμου",
    "Copy your {site} link": "Αντιγραφή του συνδέσμου σου στο {site}",
    "Could not save the clip:": "Το κλιπ δεν αποθηκεύτηκε:",
    "Edit alerts": "Επεξεργασία ειδοποιήσεων",
    "Edit all": "Επεξεργασία όλων",
    "Edit vertical layout": "Επεξεργασία κάθετης διάταξης",
    "Follow me on…": "Ακολούθησέ με στο…",
    "Follows": "Ακόλουθοι",
    "Follows, subs, gifts, bits and raids show here.": "Εδώ φαίνονται ακόλουθοι, συνδρομές, δώρα, bits και raids.",
    "For your link and your chat": "Για τον σύνδεσμο και τη συνομιλία σου",
    "From the same page": "Από την ίδια σελίδα",
    "General Settings": "Γενικές ρυθμίσεις",
    "Get your key": "Πάρε το κλειδί σου",
    "Gifted subs": "Δωρεάν συνδρομές",
    "Glint's YouTube allowance for today is used up. YouTube chat comes back after midnight Pacific time.": "Το σημερινό όριο του Glint στο YouTube εξαντλήθηκε. Η συνομιλία του YouTube επιστρέφει μετά τα μεσάνυχτα, ώρα Ειρηνικού.",
    "Go live on {sites}": "Έναρξη μετάδοσης στο {sites}",
    "Going live on {n} sites at once needs about {mbps} Mbps of steady upload.": "Η ταυτόχρονη μετάδοση σε {n} ιστότοπους χρειάζεται περίπου {mbps} Mbps σταθερής αποστολής.",
    "How long it stays on screen, fades included": "Πόσο μένει στην οθόνη, μαζί με τις μεταβάσεις",
    "If the server asks for one": "Αν το ζητά ο διακομιστής",
    "Interactions": "Αλληλεπιδράσεις",
    "Kick account": "Λογαριασμός Kick",
    "Kick asks you to sign in again": "Το Kick ζητά να συνδεθείς ξανά",
    "Kick dashboard, Settings, Stream URL and Key": "Πίνακας ελέγχου Kick, Settings, Stream URL and Key",
    "Kick did not let Glint read the chat ({status})": "Το Kick δεν άφησε το Glint να διαβάσει τη συνομιλία ({status})",
    "Kick did not say whose account this is": "Το Kick δεν είπε σε ποιον ανήκει ο λογαριασμός",
    "Kick has no category called {name}": "Το Kick δεν έχει κατηγορία με όνομα {name}",
    "Kick has no channel called {name}": "Το Kick δεν έχει κανάλι με όνομα {name}",
    "Kick refused the sign-in": "Το Kick απέρριψε τη σύνδεση",
    "Last time in {game}": "Την προηγούμενη φορά στο {game}",
    "Message": "Μήνυμα",
    "Mini Feed": "Μίνι ροή",
    "More results": "Περισσότερα αποτελέσματα",
    "Needs attention": "Χρειάζεται έλεγχο",
    "Needs sign in": "Χρειάζεται σύνδεση",
    "No spaces or special characters": "Χωρίς κενά ή ειδικούς χαρακτήρες",
    "Not saved yet": "Δεν έχει αποθηκευτεί ακόμη",
    "Not set": "Δεν έχει οριστεί",
    "Nothing found": "Δεν βρέθηκε τίποτα",
    "Of the 10,000 a day that all Glint users share": "Από τις 10.000 την ημέρα που μοιράζονται όλοι οι χρήστες του Glint",
    "Only PNG, JPEG, GIF and WebP pictures can be used": "Επιτρέπονται μόνο εικόνες PNG, JPEG, GIF και WebP",
    "Open Kick": "Άνοιγμα Kick",
    "Open LIVE Center": "Άνοιγμα LIVE Center",
    "Optional. For your link": "Προαιρετικό. Για τον σύνδεσμό σου",
    "Optional. Where viewers watch you": "Προαιρετικό. Εκεί όπου σε βλέπουν οι θεατές",
    "Pick a scene": "Επιλογή σκηνής",
    "Pick a source": "Επιλογή πηγής",
    "Picture or GIF": "Εικόνα ή GIF",
    "Play the alert again": "Επανάληψη ειδοποίησης",
    "Playing now": "Παίζεις τώρα",
    "Plays on the preview, and on the stream while live": "Παίζει στην προεπισκόπηση και, όσο μεταδίδεις, στη μετάδοση",
    "Pop": "Αναπήδηση",
    "Popular": "Δημοφιλή",
    "Press Allow on kick.com, then come back": "Πάτησε Allow στο kick.com και μετά επίστρεψε",
    "Press Go LIVE on LIVE Center, then copy the Server URL and Stream Key. The key changes when you sign out of TikTok": "Πάτησε Go LIVE στο LIVE Center και αντίγραψε το Server URL και το Stream Key. Το κλειδί αλλάζει όταν αποσυνδέεσαι από το TikTok",
    "Raids": "Raids",
    "Ready": "Έτοιμο",
    "Recent": "Πρόσφατα",
    "Reply, delete, timeout or ban": "Απάντηση, διαγραφή, προσωρινός ή μόνιμος αποκλεισμός",
    "Reward name on Twitch": "Όνομα ανταμοιβής στο Twitch",
    "Saved": "Αποθηκεύτηκε",
    "Saving…": "Αποθήκευση…",
    "Search categories": "Αναζήτηση κατηγοριών",
    "Send to {site}": "Αποστολή στο {site}",
    "Sent while you are live, in every chat Glint can write to": "Στέλνεται όσο μεταδίδεις, σε κάθε συνομιλία όπου μπορεί να γράψει το Glint",
    "Session": "Συνεδρία",
    "Show a source": "Εμφάνιση πηγής",
    "Show this alert": "Εμφάνιση αυτής της ειδοποίησης",
    "Shown above the text": "Φαίνεται πάνω από το κείμενο",
    "Shows while the chat is read: when you are live or the Chat dock is open.": "Φαίνεται όσο διαβάζεται η συνομιλία: όταν μεταδίδεις ή είναι ανοιχτό το πλαίσιο συνομιλίας.",
    "Shows {list}": "Δείχνει: {list}",
    "Sign in": "Σύνδεση",
    "Sign in on the Stream page to answer and moderate": "Συνδέσου στη σελίδα Μετάδοση για να απαντάς και να συντονίζεις",
    "Sign in to Kick again": "Συνδέσου ξανά στο Kick",
    "Sign in to Kick to send messages": "Συνδέσου στο Kick για να στέλνεις μηνύματα",
    "Sign in to send chat messages, moderate, and set the title from Glint": "Συνδέσου για να στέλνεις μηνύματα, να συντονίζεις και να ορίζεις τον τίτλο από το Glint",
    "Sign in to set the title and category here.": "Συνδέσου για να ορίσεις εδώ τον τίτλο και την κατηγορία.",
    "Signed in as {name}": "Συνδεδεμένος λογαριασμός: {name}",
    "Slide in": "Ολίσθηση",
    "Smaller ones show in the chat and the Mini Feed only": "Τα μικρότερα φαίνονται μόνο στη συνομιλία και στη μίνι ροή",
    "Smallest": "Ελάχιστο",
    "Someone": "Κάποιος",
    "Subs and members": "Συνδρομητές και μέλη",
    "Switch on where to stream and add its stream key first": "Πρώτα ενεργοποίησε πού θα μεταδίδεις και πρόσθεσε το κλειδί μετάδοσης",
    "Switch scene": "Αλλαγή σκηνής",
    "Test alert": "Δοκιμή ειδοποίησης",
    "That character is not allowed": "Αυτός ο χαρακτήρας δεν επιτρέπεται",
    "The sign-in ran out before it was approved. Try again.": "Η σύνδεση έληξε πριν εγκριθεί. Δοκίμασε ξανά.",
    "This stream's YouTube chat has ended.": "Η συνομιλία YouTube αυτής της μετάδοσης τελείωσε.",
    "TikTok gets its own tall picture. It uses more of your graphics card.": "Το TikTok παίρνει δική του κάθετη εικόνα. Χρησιμοποιεί περισσότερο την κάρτα γραφικών.",
    "TikTok has no way for apps to set the title or the topic.": "Το TikTok δεν επιτρέπει στις εφαρμογές να ορίζουν τίτλο ή θέμα.",
    "TikTok shows a tall picture": "Το TikTok δείχνει κάθετη εικόνα",
    "TikTok suggests about 2500 to 4000 kbps": "Το TikTok προτείνει περίπου 2500 έως 4000 kbps",
    "TikTok user name": "Όνομα χρήστη TikTok",
    "Timed messages": "Προγραμματισμένα μηνύματα",
    "Twitch dashboard, Settings, Stream": "Πίνακας ελέγχου Twitch, Settings, Stream",
    "Type to search": "Πληκτρολόγησε για αναζήτηση",
    "Up to {n} characters": "Έως {n} χαρακτήρες",
    "Up to {n} tags": "Έως {n} ετικέτες",
    "Update all": "Ενημέρωση όλων",
    "Used when you go live": "Ισχύει όταν ξεκινήσεις μετάδοση",
    "Vertical layout": "Κάθετη διάταξη",
    "Waits this long before an alert shows, so it lines up with a stream that runs behind": "Περιμένει τόσο πριν δείξει μια ειδοποίηση, ώστε να ταιριάζει με μετάδοση που καθυστερεί",
    "When a reward with this name is redeemed on Twitch": "Όταν εξαργυρώνεται στο Twitch ανταμοιβή με αυτό το όνομα",
    "Words it can use: {list}. Empty: Glint's own wording.": "Λέξεις που μπορεί να χρησιμοποιήσει: {list}. Κενό: το κείμενο του Glint.",
    "You and your moderators type !clip and Glint saves a clip": "Εσύ και οι συντονιστές σου γράφετε !clip και το Glint αποθηκεύει κλιπ",
    "YouTube Studio, Go live, Stream": "YouTube Studio, Go live, Stream",
    "YouTube chat is off. Switch on Chat in Glint under YouTube on the Stream page.": "Η συνομιλία YouTube είναι ανενεργή. Ενεργοποίησε τη Συνομιλία στο Glint, στο YouTube της σελίδας Μετάδοση.",
    "YouTube did not take the tags": "Το YouTube δεν δέχτηκε τις ετικέτες",
    "YouTube gets the title only.": "Το YouTube παίρνει μόνο τον τίτλο.",
    "YouTube has no field for a single game.": "Το YouTube δεν έχει πεδίο για συγκεκριμένο παιχνίδι.",
    "YouTube's chat is not open yet": "Η συνομιλία του YouTube δεν έχει ανοίξει ακόμη",
    "Your YouTube chat shows here once you are live on YouTube.": "Η συνομιλία YouTube φαίνεται εδώ μόλις μεταδίδεις στο YouTube.",
    "bits, or money for a Super Chat": "bits ή χρήματα για Super Chat",
    "every": "κάθε",
    "gifts": "δώρα",
    "min": "λεπ.",
    "now": "τώρα",
    "viewers": "θεατές",
    "{name} became a member": "Νέο μέλος: {name}",
    "{name} cheered {n} bits": "{name}: {n} bits",
    "{name} followed": "Νέος ακόλουθος: {name}",
    "{name} gifted {n} memberships": "Δώρο {n} συνδρομές μέλους από {name}",
    "{name} gifted {n} subs": "Δώρο {n} συνδρομές από {name}",
    "{name} has been a member for {n} months": "{name}: μέλος για {n} μήνες",
    "{name} is raiding with {n} viewers": "Raid από {name} με {n} θεατές",
    "{name} redeemed {reward}": "{name}: εξαργύρωση {reward}",
    "{name} sent a Super Chat ({amount})": "Super Chat από {name} ({amount})",
    "{name} sent a Super Sticker ({amount})": "Super Sticker από {name} ({amount})",
    "{name} subscribed": "Νέα συνδρομή: {name}",
    "{name} subscribed for {n} months": "{name}: συνδρομή για {n} μήνες",
    "{n} bits": "{n} bits",
    "{n} h": "{n} ώ.",
    "{n} units": "{n} μονάδες",
    "{site} did not send it:": "Το {site} δεν το έστειλε:",
    "{site} said no:": "Το {site} αρνήθηκε:",
    "Server": "Διακομιστής",
    "Picked by Twitch": "Επιλογή του Twitch",
    "Find the fastest": "Εύρεση του ταχύτερου",
    "Testing…": "Δοκιμή…",
    "YouTube has ended this stream.": "Το YouTube τερμάτισε αυτή τη μετάδοση.",
    "Start a new one": "Έναρξη νέας",
    "YouTube has not started this stream yet.": "Το YouTube δεν έχει ξεκινήσει ακόμη αυτή τη μετάδοση.",
    "Open YouTube Studio": "Άνοιγμα YouTube Studio",
    "YouTube still shows your stream as open.": "Το YouTube δείχνει ακόμη ανοιχτή τη μετάδοσή σου.",
    "Glint tries again every 10 minutes.": "Το Glint δοκιμάζει ξανά κάθε 10 λεπτά.",
    "End it in YouTube Studio.": "Τερμάτισέ την στο YouTube Studio.",
    "It has ended": "Τελείωσε",
    "Glint's YouTube allowance for today is used up. It is back after midnight Pacific time.": "Το σημερινό όριο του Glint στο YouTube εξαντλήθηκε. Επιστρέφει μετά τα μεσάνυχτα, ώρα Ειρηνικού.",
    "Go live with your stream key?": "Μετάδοση με το κλειδί μετάδοσης;",
    "Your stream key still works. The title and who can watch are then the ones set on YouTube.": "Το κλειδί μετάδοσης λειτουργεί ακόμη. Ο τίτλος και το ποιος μπορεί να βλέπει είναι τότε όσα έχουν οριστεί στο YouTube.",
    "Leave YouTube out": "Χωρίς YouTube",
    "The YouTube chat limit for today is reached. The chat comes back after midnight Pacific time.": "Το σημερινό όριο για τη συνομιλία του YouTube εξαντλήθηκε. Η συνομιλία επιστρέφει μετά τα μεσάνυχτα, ώρα Ειρηνικού.",
    "Open YouTube chat": "Άνοιγμα συνομιλίας YouTube",
    "YouTube limits how much all Glint users can read together. On a long stream the chat gets slower, and it can stop for the day": "Το YouTube περιορίζει πόσα μπορούν να διαβάσουν μαζί όλοι οι χρήστες του Glint. Σε μεγάλη μετάδοση η συνομιλία γίνεται πιο αργή και μπορεί να σταματήσει για τη μέρα",
    "Twitch recommends up to {most} kbps. You send {n}.": "Το Twitch προτείνει έως {most} kbps. Στέλνεις {n}.",
    "Kick takes up to {most} kbps. You send {n}.": "Το Kick δέχεται έως {most} kbps. Στέλνεις {n}.",
    "Set {n} kbps": "Ορισμός σε {n} kbps",
  },
};

Glint.register({
  defaults: { service: "twitch", url: "", key: "", link: "", twitch: null, tw_title: "", tw_category: "", tw_tags: "", tw_sent: "", youtube: null, yt_title: "", yt_desc: "", yt_privacy: "public", yt_sent: "", dests: null, kick: null, kk_title: "", kk_category: "", yt_chat: false, alerts: null, commands: [], timers: [], rewards: [], clip_cmd: true, retry_secs: 300, adapt: true, drop_sounds: true, resume_auto: false, protect_twitch: false, protect_kick: false, yt_open: "", yt_ends: [], yt_units: null, tw_cat: null, kk_cat: null, kk_tags: "", kk_tags_sent: "", yt_cat: "", yt_tags: "", yt_tags_sent: "", yt_cats: null, tw_server: null, cat_recent: {}, per_game: {}, site_open: {} },
  pages: [{
    id: "stream",
    title: "Stream",
    icon: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="2.200"/><path d="M7.800 16.200a6 6 0 0 1 0-8.400M16.200 7.800a6 6 0 0 1 0 8.400M5 19A10 10 0 0 1 5 5M19 5a10 10 0 0 1 0 14"/></svg>',
    render: () => G.page("stream"),
    after: (c, root) => G.after(root, "stream"),
  }],
  settings: [{ title: "Stream", render: (c) => whereRows(c) }],
  topbar,
  onDrop: (paths, point) => G.drop(paths, point),
  actions: {
    toggle: (c) => G.refresh().then(() => (G.status().running ? G.stopStream() : go(c))),
  },
  busy: () => G.status().running,
  onSave: (c) => { if (!destsOf(c).youtube.on) { ytLeftOut = 0; if (G.status().running) { ytFinish(c); ytLive = ytNew(); typed.youtube = null; } } alertsOf(c); commandsOf(c); timersOf(c); rewardsOf(c); chatSites(c); G.pushLive(); },
  onAct: (name, el, c) => { if (!streamAct(name, el, c)) G.act(name, el); },
  start: (c) => {
    destsOf(c);
    G.join({
      ready: () => readySites(c),
      onAir: () => { const sites = airSites(c); return sites.length || !ytMaking ? sites : null; },
      line: () => lineOf(c),
      outs: (sites, sizes) => sites.map((id) => outOf(c, id, sizes)),
      tall: (sites) => sites.includes("tiktok"),
      tallKbps: () => destsOf(c).tiktok.kbps,
      texts: () => textsOf(c),
      added: () => { if (destsOf(c).youtube.on && siteUrl(c, "youtube")) ytBefore(c); },
      ended: (started) => { if (restarting) return; noteEnded(c, started); ytFinish(c); },
      refreshed: (was) => { live = G.status().running ? live || G.shape() : null; if (was && !G.status().running && !restarting) ytFinish(c); },
      tick: () => { ytWatch(c); twWatch(c); if (Date.now() - twKeptAt > 45 * 60000) twKeep(c); },
      live: () => { chatStart(c); wordsRun(); },
      studio: (open) => { if (open) chatStart(c); else if (!G.status().running) chatStop(); },
      chatLines: () => chat.msgs.filter((x) => !x.gone && x.kind !== "event").slice(-12).map((m) => [m.name, plainText(m)]),
      alertNow: () => chat.alertNow,
      alertCur: () => chat.alertCur,
      siteName: (id) => siteName(c, id),
      siteWord: (id) => ((siteState(id) || {}).state === "live" && !siteState(id).slow ? `${Math.round(+siteState(id).kbps || 0)} kbps` : shortWord(id)),
      tallOn: () => destsOf(c).tiktok.on,
      tallIcon: () => LOGO.tiktok,
      air: () => streamAirHtml(c),
      studioGo: () => (G.status().running
        ? `<button class="btn st-stop" data-pact="stop">${t("Stop streaming")}</button>`
        : `<button class="btn primary st-go" data-pact="go"${readySites(c).length ? "" : " disabled"} title="${esc(goTitle(c))}">${readySites(c).length ? `<span class="st-go-logos">${readySites(c).map((id) => LOGO[id]).join("")}</span>` : ""}${t("Go live")}</button>`),
      studioSide: () => `<aside class="st-chat">${chatHtml(c)}</aside>`,
      previewTop: () => previewTop(c),
      previewMenu: () => previewMenu(c),
      pageAfter: (root) => { menuPlace(root); prepare(c); },
      studioAfter: (root) => { chatAfter(c, root); chatStart(c); },
      docks: () => [{ id: "chat", title: t("Chat"), cls: "st-obs-chat", w: 1.5, body: () => `<aside class="st-chat st-chat-dock">${chatHtml(c)}</aside>`,
        after: (root) => { const box = root.querySelector(".st-chat-dock"); if (box) chatAfter(c, box); chatStart(c); } },
        { id: "feed", title: t("Mini Feed"), cls: "st-obs-feed", w: 1, extra: true, body: () => feedHtml(c), after: () => chatStart(c) },
        { id: "session", title: t("Session"), cls: "st-obs-session", w: 0.9, extra: true, body: () => sessionHtml(c) }],
      tabs: () => [["stream", t("Stream"), "first"], ...(interactionsHtml(c) ? [["inter", t("Interactions"), "last"]] : [])],
      tab: (id) => (id === "stream" ? whereRows(c) : id === "inter" ? interactionsHtml(c).replace(/^<div class="section st-inter"><h2>[^<]*<\/h2>/, '<div class="st-inter">') : ""),
      hotkeys: () => [["plugin:stream:toggle", t("Start / stop streaming")], ["record", t("Start / stop recording")]],
      controls: () => (G.status().running
        ? `<button class="btn st-obs-c on-air" data-pact="stop">${t("Stop Streaming")}</button>${restartBtn()}`
        : `<button class="btn st-obs-c" data-pact="go" title="${esc(goTitle(c))}">${t("Start Streaming")}</button>`),
      statusBar: () => streamStatusHtml(c),
      act: (name, el) => streamAct(name, el, c),
      modal: (id) => (id === "alerts" ? { title: t("Alerts"), cls: "st-al-dlg", body: alertWinHtml(c) } : null),
    });
    G.refresh().then(() => { if (G.status().running) { ytHere(c); chatStart(c); } });
    twRenew(c);
    ytRenew(c);
    infoBind(c);
    lookBack(c).catch(() => {});
  },
  lang: LANG,
});
