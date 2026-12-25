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
  twitch: { name: "Twitch", url: "rtmp://live.twitch.tv/app" },
  youtube: { name: "YouTube", url: "rtmp://a.rtmp.youtube.com/live2" },
  kick: { name: "Kick", url: "rtmps://fa723fc1b171.global-contribute.live-video.net/app" },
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
function siteUrl(c, id) {
  const d = destsOf(c)[id];
  const base = (["kick", "tiktok", "custom"].includes(id) ? d.url || SITE[id].url : SITE[id].url).trim().replace(/\/+$/, "");
  const key = siteKey(c, id);
  if (!/^rtmps?:\/\/\S+$/i.test(base) || (!key && id !== "custom")) return "";
  return key ? `${base}/${key}` : base;
}
/** The sites switched on that have what they need: where Go live sends. */
const readySites = (c) => SITES.filter((id) => destsOf(c)[id].on && siteUrl(c, id));
const wantSites = (c) => SITES.filter((id) => destsOf(c)[id].on);
/** The sites the running stream sends to, as Glint has them. */
const liveSites = () => (G.status().running && G.run().live && G.run().live.outs ? SITES.filter((id) => G.run().live.outs[id]) : []);
const siteState = (id) => (G.status().running && G.run().live && G.run().live.outs && G.run().live.outs[id]) || null;

/** The picture's frame rate (the main sender's progress) and what the sites take together: "60 fps · 11998 kbps". */
function stats() {
  const line = [...(G.status().log || [])].reverse().find((l) => l.startsWith("frame="));
  const fps = line && /fps=\s*([\d.]+)/.exec(line);
  const kbps = liveSites().reduce((n, id) => n + (+(siteState(id) || {}).kbps || 0), 0);
  return [fps && `${Math.round(+fps[1])} fps`, kbps > 0 && `${Math.round(kbps)} kbps`].filter(Boolean).join(" · ");
}
/** Each site live now, as a mark with a dot: green live, amber connecting, red gave up. */
const siteDot = (id) => { const st = (siteState(id) || {}).state; return st === "live" ? "live" : st === "failed" ? "bad" : "wait"; };
function sitesBadge(c, sites = liveSites()) {
  return sites.map((id) => `<span class="st-site-chip ${siteDot(id)}" title="${esc(`${siteName(c, id)}: ${siteWord(id)}`)}">${LOGO[id]}</span>`).join("");
}
function siteWord(id) {
  const st = siteState(id) || {};
  if (st.state === "live") return t("Live");
  if (st.state === "failed") return `${t("Stopped")}${st.note ? `: ${st.note}` : ""}`;
  if (st.state === "reconnecting") return t("Connecting again…");
  return t("Connecting…");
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
  return statusNote(c, lv);
}
/** While live: one small pill per site under the page title, with its mark, how it is doing, and a copy-link button. */
function sitesStatusHtml(c) {
  const sites = liveSites();
  if (!sites.length) return "";
  return `<div class="st-live-sites">${sites.map((id) => {
    const st = siteState(id) || {}, dot = siteDot(id);
    const word = st.state === "live" ? (st.kbps ? `${Math.round(st.kbps)} kbps` : t("Live")) : st.state === "failed" ? t("Stopped") : t("Connecting");
    const watch = st.state === "live" && id === "youtube" ? ytWatching() : "";
    const link = linkOf(c, id) ? `<button class="st-ib" data-pact="copy-link" data-site="${id}" title="${esc(t("Copy your {site} link", { site: siteName(c, id) }))}">${ICON.copy}</button>` : "";
    return `<span class="st-live-site ${dot}" title="${esc(`${siteName(c, id)}: ${siteWord(id)}`)}">${LOGO[id]}<i class="st-dot"></i><span>${esc(word)}${watch ? ` · ${esc(watch)}` : ""}</span>${link}</span>`;
  }).join("")}</div>`;
}
function statusNote(c, lv) {
  if (lv.state === "recovering") return `<div class="note">${t("The screen capture stopped and is starting again. The stream is still up.")}</div>`;
  if (G.status().running && lv.showing === "card") return `<div class="note">${G.liveKind() === "game" ? `${t("No game is on screen, so viewers see a black picture until it is back.")} ${t("A game in a window that cannot be captured by itself is not shown either: set it to fullscreen or borderless.")}` : t("The window is closed or minimized, so viewers see a black picture until it is back.")}</div>`;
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
    if (category) {
      // The category by its exact name, else the first one Twitch finds for the words.
      let g = await twApi(c, "GET", `games?name=${encodeURIComponent(category)}`);
      let hit = g.data.data && g.data.data[0];
      if (!hit) { g = await twApi(c, "GET", `search/categories?first=1&query=${encodeURIComponent(category)}`); hit = g.data.data && g.data.data[0]; }
      if (!hit) throw new Error(t("Twitch has no category called {name}", { name: category }));
      body.game_id = hit.id; c.s.tw_category = hit.name;
    } else body.game_id = "";
    const r = await twApi(c, "PATCH", `channels?broadcaster_id=${encodeURIComponent(twAccount(c).id)}`, body);
    if (r.status !== 204 && r.status !== 200) throw new Error(r.data.message || t("Twitch did not take the change"));
    c.s.tw_title = title; c.s.tw_tags = tags.join(", ");
    c.s.tw_sent = JSON.stringify([title, c.s.tw_category, tags.join(", ")]);
    twInfo = { ...twInfo, busy: false, done: Date.now() };
    c.save();
  } catch (e) { twInfo = { ...twInfo, busy: false, error: String(e.message || e) }; }
  c.render();
}
function infoRows(c) {
  if (!twAccount(c)) return "";
  if (!twCanManage(c)) return c.row(t("Title and category"), t("To set your stream's title, category and tags from Glint, connect Twitch once more: Glint asks for that permission now"), `<button class="btn sm" data-pact="tw-on">${t("Connect again")}</button>`);
  twReadInfo(c);
  const hint = twInfo.error ? `${t("Twitch did not take the change:")} ${esc(twInfo.error)}` : Date.now() - twInfo.done < 6000 ? t("Updated on Twitch") : c.s.tw_title && JSON.stringify([String(c.s.tw_title).trim(), String(c.s.tw_category || "").trim(), twTags(c.s.tw_tags).join(", ")]) !== c.s.tw_sent ? t("Not on Twitch yet. It is also sent when you go live") : t("Works while you are live too");
  return c.row(t("Title"), t("What viewers see above your stream"), c.text("tw_title", { placeholder: t("Stream title"), width: 340 }))
    + c.row(t("Category"), t("The game or kind of stream, by its name on Twitch"), c.text("tw_category", { placeholder: "Just Chatting", width: 260 }))
    + c.row(t("Tags"), t("Up to 10, with commas between them"), c.text("tw_tags", { placeholder: "English, FPS", width: 340 }))
    + c.row(t("Update on Twitch"), hint, `<button class="btn sm${twInfo.busy ? "" : " primary"}" data-pact="tw-info"${twInfo.busy ? " disabled" : ""}>${twInfo.busy ? t("Updating…") : t("Update")}</button>`);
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
function twRows(c) {
  if (!twClient(c)) return "";
  const acc = twAccount(c);
  if (twSign) return c.row(t("Approve Glint on Twitch"), t("Your browser opened twitch.tv. Check that it shows this code, then press Authorize there"),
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
   YouTube counts every API call against one daily allowance for all of Glint's users (10,000 units; a
   read is 1, a change is 50, going live is 100), so this asks little: the live stream is looked at once a minute. */
const YT_CLIENT_ID = "1002324857453-dbgq5r5rqdsfrporkkn9cdaj9ttoq4l8.apps.googleusercontent.com"; // Glint's OAuth client (type "TVs and Limited Input devices"). Public. Empty: the Stream page only offers the stream key.
const YT_SCOPE = "https://www.googleapis.com/auth/youtube"; // the channel, its stream key, and the live stream's title
const YT_TOKENS = "https://clips.glintclip.com/yt/token";
const YT_API = "https://www.googleapis.com/youtube/v3/";
const YT_FORM = ["Content-Type: application/x-www-form-urlencoded"];
const ytOn = (c) => typeof c.http === "function" && !!YT_CLIENT_ID;
const ytAccount = (c) => (c.s.youtube && c.s.youtube.refresh ? c.s.youtube : null);
let ytSign = null; // signing in right now: { code, uri, timer }
let ytError = "";
let ytLive = { run: 0, id: "", title: "", viewers: null, at: 0, tries: 0, busy: false, error: "" }; // the live stream as YouTube has it
let ytInfo = { busy: false, error: "", done: 0 };

/** Why Google or YouTube said no, in their words. */
const ytWhy = (r, fallback) => (r.data.error && typeof r.data.error === "object" ? r.data.error.message : r.data.error_description || (typeof r.data.error === "string" ? r.data.error : "")) || fallback;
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
  const r = await ytTokens(c, { refresh_token: acc.refresh });
  if (r.status === 200 && r.data.access_token) { c.s.youtube = { ...acc, access: r.data.access_token, until: ytUntil(r.data) }; c.save(); return true; }
  // Access was taken back (or ran out): nothing from the channel is kept once Glint may no longer read it.
  if (r.data.error === "invalid_grant") { c.s.youtube = { expired: true }; c.save(); c.render(); }
  return false;
}
/** A call to YouTube's API as the account. A token that ran out is renewed first, or once after a refusal. */
async function ytApi(c, method, path, body) {
  if (!ytAccount(c) || (!(ytAccount(c).until > Date.now()) && !(await ytFresh(c)))) return { status: 401, data: {} };
  const call = () => twCall(c, { method, url: YT_API + path, headers: [`Authorization: Bearer ${ytAccount(c).access}`, ...(body ? ["Content-Type: application/json"] : [])], body: body ? JSON.stringify(body) : undefined });
  let r = await call();
  if (r.status === 401 && (await ytFresh(c))) r = await call();
  return r;
}
/** Whose account this is and that channel's stream key, into the settings. `pick`: the user just signed in, so YouTube becomes the service. */
async function ytLoad(c, pick) {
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
  const key = one ? String(one.cdn.ingestionInfo.streamName) : "";
  const old = c.s.youtube.key || "";
  c.s.youtube = { ...c.s.youtube, id: ch.id, name: (ch.snippet && ch.snippet.title) || ch.id, key, stream: one ? one.id : "", read: Date.now() };
  if (pick) destsOf(c).youtube.on = true;
  void old;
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
          ytStop(); await c.saveNow(); return c.render();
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
  ytLive = { ...ytLive, id: "", viewers: null, error: "" };
  c.save(); c.render();
}
/** When Glint opens: a fresh token, and once a day the key again in case it was reset on YouTube. */
async function ytRenew(c) {
  if (!ytAccount(c) || !ytOn(c)) return;
  try {
    // YouTube's rules: channel data kept longer than 30 days must be read again or deleted.
    const read = +ytAccount(c).read || 0;
    if (!(await ytFresh(c))) {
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
   seconds for the first two minutes, then once a minute) and from then on reads it once a minute. */
async function ytWatch(c) {
  if (!G.status().running || !liveSites().includes("youtube") || !ytAccount(c) || !ytOn(c)) return;
  if (ytLive.run !== G.status().started) ytLive = { run: G.status().started, id: "", title: "", viewers: null, at: Date.now(), tries: 0, busy: false, error: "" };
  const mine = ytLive;
  if (mine.busy || Date.now() - mine.at < (mine.id || mine.tries >= 6 ? 60000 : 20000)) return;
  mine.busy = true; mine.at = Date.now();
  try {
    if (!mine.id) {
      mine.tries++;
      const r = await ytApi(c, "GET", "liveBroadcasts?part=snippet,status&broadcastStatus=active&broadcastType=all&maxResults=5");
      const b = r.status === 200 && r.data.items && r.data.items[0];
      mine.error = r.status === 200 || r.status === 401 ? "" : ytWhy(r, "");
      if (b) {
        mine.id = b.id; mine.title = (b.snippet && b.snippet.title) || ""; mine.chat = (b.snippet && b.snippet.liveChatId) || mine.chat || "";
        // The title box follows YouTube while it is empty; a title typed in it goes to YouTube.
        if (!String(c.s.yt_title || "").trim()) { c.s.yt_title = mine.title; if (!String(c.s.yt_desc || "").trim()) c.s.yt_desc = (b.snippet && b.snippet.description) || ""; c.save(); if (ytLive === mine) c.render(); }
        if (ytLive === mine) ytSendInfo(c, true);
      }
    } else {
      const r = await ytApi(c, "GET", `videos?part=snippet,liveStreamingDetails&id=${encodeURIComponent(mine.id)}`);
      if (r.status === 200) {
        const v = r.data.items && r.data.items[0], d = (v && v.liveStreamingDetails) || {};
        mine.error = "";
        if (!v || d.actualEndTime) { mine.gone = mine.id; mine.id = ""; mine.viewers = null; mine.tries = 0; }
        else { mine.viewers = d.concurrentViewers == null ? null : Math.max(0, +d.concurrentViewers || 0); mine.title = (v.snippet && v.snippet.title) || mine.title; mine.chat = d.activeLiveChatId || mine.chat || ""; }
      } else if (r.status !== 401) mine.error = ytWhy(r, "");
    }
  } catch (e) { /* offline: asked again next time */ }
  mine.busy = false;
  if (ytLive !== mine) return;
  const el = document.querySelector(".st-yt");
  if (el) el.outerHTML = ytLiveHtml(c);
  c.chrome();
}
const ytWatching = () => (G.status().running && ytLive.id && ytLive.viewers != null ? t("{n} watching", { n: ytLive.viewers }) : "");
/** The Stream page's line while live on YouTube. */
function ytLiveHtml(c) {
  if (!G.status().running || !liveSites().includes("youtube") || !ytAccount(c) || !ytOn(c)) return "";
  if (ytLive.run === G.status().started && ytLive.id) return `<div class="note st-yt"><b>${t("Live on YouTube.")}</b> ${[ytWatching(), esc(ytLive.title)].filter(Boolean).join(" · ")}</div>`;
  if (ytLive.run === G.status().started && ytLive.error) return `<div class="note st-yt">${t("YouTube did not say how the stream is doing:")} ${esc(ytLive.error)}</div>`;
  return `<div class="note st-yt">${t("Waiting for YouTube to show the stream…")}</div>`;
}
/* The stream's title, description and who can see it. With an account, Glint makes the broadcast on
   YouTube itself when you go live (so it is private or unlisted from its first second, not after),
   ties it to the channel's key and lets YouTube start and end it with the stream. A stream that Glint
   did not make (started by the keybind while the window was closed) is found a little later and
   brought in line. */
const YT_SEE = ["public", "unlisted", "private"];
const ytWant = (c) => ({ title: String(c.s.yt_title || "").replace(/[<>]/g, "").trim().slice(0, 100), desc: String(c.s.yt_desc || "").replace(/[<>]/g, "").trim().slice(0, 5000), see: YT_SEE.includes(c.s.yt_privacy) ? c.s.yt_privacy : "public" });
const ytSentKey = (w) => JSON.stringify([w.title, w.desc, w.see]);
/** Make the broadcast for the stream that is about to start: its id. Throws with YouTube's reason. */
async function ytCreate(c) {
  const acc = ytAccount(c), w = ytWant(c);
  const title = w.title || t("{name} live", { name: acc.name });
  const made = await ytApi(c, "POST", "liveBroadcasts?part=snippet,status,contentDetails", { snippet: { title, description: w.desc, scheduledStartTime: new Date().toISOString() }, status: { privacyStatus: w.see }, contentDetails: { enableAutoStart: true, enableAutoStop: true } });
  if (made.status !== 200 || !made.data.id) throw new Error(ytWhy(made, t("YouTube did not answer")));
  const tied = await ytApi(c, "POST", `liveBroadcasts/bind?part=id&id=${encodeURIComponent(made.data.id)}&streamId=${encodeURIComponent(acc.stream)}`);
  if (tied.status !== 200) { ytDrop(c, made.data.id); throw new Error(ytWhy(tied, t("YouTube did not answer"))); }
  c.s.yt_sent = ytSentKey({ ...w, title });
  return { id: made.data.id, title, chat: (made.data.snippet && made.data.snippet.liveChatId) || "" };
}
/** A broadcast that was made and then not used. */
const ytDrop = (c, id) => { ytApi(c, "DELETE", `liveBroadcasts?id=${encodeURIComponent(id)}`).catch(() => {}); };
/** Send the title, description and visibility to the live stream. `quiet`: when a stream is found, and only when something differs. */
async function ytSendInfo(c, quiet) {
  const w = ytWant(c), id = ytLive.id;
  if (ytInfo.busy || !ytAccount(c) || !G.status().running || !id) return;
  if (quiet && (!w.title || ytSentKey(w) === c.s.yt_sent)) return;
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
    const st = { privacyStatus: w.see };
    if (it.status && typeof it.status.selfDeclaredMadeForKids === "boolean") st.selfDeclaredMadeForKids = it.status.selfDeclaredMadeForKids;
    const r = await ytApi(c, "PUT", "liveBroadcasts?part=snippet,status", { id, snippet, status: st });
    if (r.status !== 200) throw new Error(ytWhy(r, t("YouTube did not take the change")));
    c.s.yt_title = w.title; c.s.yt_desc = w.desc; c.s.yt_privacy = w.see; c.s.yt_sent = ytSentKey(w); ytLive.title = w.title;
    ytInfo = { busy: false, error: "", done: Date.now() };
    c.save();
  } catch (e) { ytInfo = { ...ytInfo, busy: false, error: String(e.message || e) }; }
  c.render();
}
function ytInfoRows(c) {
  const found = G.status().running && ytLive.run === G.status().started && !!ytLive.id;
  if (!YT_SEE.includes(c.s.yt_privacy)) c.s.yt_privacy = "public";
  const changed = found && ytSentKey(ytWant(c)) !== c.s.yt_sent;
  const hint = ytInfo.error ? `${t("YouTube did not take the change:")} ${esc(ytInfo.error)}` : Date.now() - ytInfo.done < 6000 ? t("Updated on YouTube") : changed ? t("Not on YouTube yet") : found ? t("Changes the stream that is live now") : t("Used when you go live. While live, Update sends changes");
  return c.row(t("Stream Title"), "", c.text("yt_title", { placeholder: t("Stream title"), width: 340 }))
    + c.row(t("Description"), "", `<textarea class="field st-desc" data-set="${c.key("yt_desc")}" maxlength="5000" rows="3" spellcheck="false" placeholder="${esc(t("Optional"))}">${esc(c.s.yt_desc || "")}</textarea>`)
    + c.row(t("Visibility"), c.s.yt_privacy === "private" ? t("Only you, and people you invite on YouTube") : c.s.yt_privacy === "unlisted" ? t("Anyone with the link. It is not listed on your channel") : t("Everyone. It is listed on your channel"), c.select("yt_privacy", [["public", t("Public")], ["unlisted", t("Unlisted")], ["private", t("Private")]]))
    + c.row(t("Update on YouTube"), hint, `<button class="btn sm${ytInfo.busy || !found ? "" : " primary"}" data-pact="yt-info"${ytInfo.busy || !found ? " disabled" : ""}>${ytInfo.busy ? t("Updating…") : t("Update")}</button>`);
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
const KICK_API = "https://api.kick.com/public/v1/";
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
  const r = await kickServer(c, "token", { refresh_token: acc.refresh });
  if (r.status === 200 && r.data.access_token) { c.s.kick = { ...acc, access: r.data.access_token, refresh: r.data.refresh_token || acc.refresh, until: kickUntil(r.data) }; await c.saveNow().catch(() => {}); return true; }
  if (r.status === 400 || r.status === 401) { c.s.kick = { ...acc, refresh: "", access: "", expired: true }; c.save(); c.render(); }
  return false;
}
async function kickApi(c, method, path, body) {
  if (!(await kickFresh(c))) return { status: 401, data: { message: t("Sign in to Kick again") } };
  return twCall(c, { method, url: KICK_API + path, headers: [`Authorization: Bearer ${c.s.kick.access}`, "Accept: application/json", ...(body ? ["Content-Type: application/json"] : [])], body: body ? JSON.stringify(body) : undefined });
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
function kickOff(c) {
  kickStop();
  const acc = c.s.kick;
  if (acc && acc.access) twCall(c, { method: "POST", url: `https://id.kick.com/oauth/revoke?${new URLSearchParams({ token: acc.access, token_hint_type: "access_token" })}` }).catch(() => {});
  c.s.kick = null;
  c.save(); chatRestart(c); c.render();
}
function kickRows(c) {
  if (!kickOn(c)) return "";
  const acc = kickAccount(c);
  if (kickSign) return c.row(t("Approve Glint on Kick"), t("Your browser opened kick.com. Press Allow there, then come back"), `<button class="btn sm" data-pact="kk-open">${t("Open Kick")}</button><button class="btn sm" data-pact="kk-cancel">${t("Cancel")}</button>`);
  if (acc) return c.row(t("Kick account"), t("Signed in as: {name}", { name: esc(acc.name || acc.slug || "") }), `<button class="btn sm" data-pact="kk-off">${t("Disconnect")}</button>`);
  const hint = kickError ? `${t("Could not sign in:")} ${esc(kickError)}` : c.s.kick && c.s.kick.expired ? t("Kick asks you to sign in again") : t("Sign in to send chat messages, moderate, and set the title from Glint");
  return c.row(t("Kick account"), hint, `<button class="btn sm primary" data-pact="kk-on">${t("Connect Kick")}</button>`);
}
/** The stream's title and category on Kick. */
function kickInfoRows(c) {
  const hint = kickInfo.error ? `${t("Kick did not take the change:")} ${esc(kickInfo.error)}` : Date.now() - kickInfo.done < 6000 ? t("Updated on Kick") : t("Works while you are live too");
  return c.row(t("Stream Title"), "", c.text("kk_title", { placeholder: t("Stream title"), width: 340 }))
    + c.row(t("Category"), "", c.text("kk_category", { placeholder: "Just Chatting", width: 260 }))
    + c.row(t("Update on Kick"), hint, `<button class="btn sm${kickInfo.busy ? "" : " primary"}" data-pact="kk-info"${kickInfo.busy ? " disabled" : ""}>${kickInfo.busy ? t("Updating…") : t("Update")}</button>`);
}
async function kickSendInfo(c) {
  const acc = kickAccount(c);
  if (!acc || kickInfo.busy) return;
  kickInfo = { ...kickInfo, busy: true, error: "" };
  c.render();
  try {
    const body = { stream_title: String(c.s.kk_title || "").trim().slice(0, 140) };
    const cat = String(c.s.kk_category || "").trim();
    if (cat) {
      const found = await kickApi(c, "GET", `categories?q=${encodeURIComponent(cat)}`);
      const list = (found.data && found.data.data) || [];
      const pick = list.find((x) => String(x.name).toLowerCase() === cat.toLowerCase()) || list[0];
      if (!pick) throw new Error(t("Kick has no category called {name}", { name: cat }));
      body.category_id = pick.id;
    }
    const r = await kickApi(c, "PATCH", "channels", body);
    if (r.status < 200 || r.status >= 300) throw new Error(kickWhy(r, String(r.status)));
    kickInfo = { busy: false, error: "", done: Date.now() };
  } catch (e) { kickInfo = { ...kickInfo, busy: false, error: String(e.message || e) }; }
  c.render();
}
/** Where the stream goes: each site as a row with its mark and a switch; a site that is on shows what it needs under it. */
function whereRows(c) {
  const d = destsOf(c), on = wantSites(c);
  const kbps = on.reduce((n, id) => n + (SITE[id].tall ? d.tiktok.kbps : Math.max(500, +c.s.bitrate || 6000)) + 160, 0);
  const many = on.length > 1 ? `<div class="st-sites-sum">${t("Going live on {n} sites at once needs about {mbps} Mbps of steady upload.", { n: on.length, mbps: (kbps / 1000).toFixed(1) })}${on.includes("tiktok") ? ` ${t("TikTok gets its own tall picture, which your graphics card encodes beside the other one.")}` : ""}</div>` : "";
  return `<div class="st-sites">${SITES.map((id) => siteHtml(c, id)).join("")}</div>${many}`;
}
/** A site's line under its name: signed in, ready, live, or what it still needs. */
function siteSub(c, id) {
  const d = destsOf(c)[id], st = siteState(id);
  if (st) return siteWord(id);
  const acc = id === "twitch" ? twAccount(c) : id === "youtube" && ytOn(c) ? ytAccount(c) : id === "kick" ? kickAccount(c) : null;
  if (!d.on) return acc ? t("Signed in as {name}", { name: acc.name || acc.login || "" }) : "";
  if (siteUrl(c, id)) return acc ? t("Signed in as {name}", { name: acc.name || acc.login || "" }) : t("Ready");
  if (id === "tiktok" || id === "custom" || (id === "kick" && !d.key)) return id === "custom" && !d.url ? t("Add the server address") : t("Add the server address and stream key");
  return t("Add your stream key, or sign in");
}
function siteHtml(c, id) {
  const d = destsOf(c)[id];
  const head = `<div class="st-site-head">${LOGO[id]}<span class="st-site-txt"><b>${esc(siteName(c, id))}</b><span class="st-site-sub">${esc(siteSub(c, id))}</span></span>${c.toggle(`dests.${id}.on`)}</div>`;
  return `<div class="st-site${d.on ? " on" : ""}" data-site="${id}">${head}${d.on ? `<div class="st-site-body">${siteRows(c, id)}</div>` : ""}</div>`;
}
/** A text box for one of a site's settings. */
const siteText = (c, id, field, opts = {}) => `<input class="field" type="${opts.password ? "password" : "text"}" data-set="${c.key(`dests.${id}.${field}`)}" value="${esc(destsOf(c)[id][field] ?? "")}" placeholder="${esc(opts.placeholder || "")}" spellcheck="false" autocomplete="off" style="width:${opts.width || 300}px">`;
const keyRow = (c, id, hint) => c.row(t("Stream key"), hint, `${siteText(c, id, "key", { password: !showKey, width: 260 })}<button class="btn sm" data-pact="showkey">${showKey ? t("Hide") : t("Show")}</button>`);
function siteRows(c, id) {
  const d = destsOf(c)[id];
  if (id === "twitch") return twRows(c) + (twAccount(c) ? "" : keyRow(c, id, t("From your Twitch dashboard, under Settings, Stream. Anyone who has it can stream as you. It is saved on this PC, in Glint's settings file"))) + infoRows(c);
  if (id === "youtube") {
    const acc = ytOn(c) ? ytAccount(c) : null;
    return ytRows(c) + (acc && acc.key ? "" : keyRow(c, id, t("From YouTube Studio, under Go live, Stream. Anyone who has it can stream as you. It is saved on this PC, in Glint's settings file"))) + (acc ? ytInfoRows(c) + c.row(t("Chat in Glint"), t("Off by default. An hour of chat uses about 1,800 of the 10,000 YouTube units Glint has each day, shared by everyone"), c.toggle("yt_chat")) : "");
  }
  if (id === "kick") return kickRows(c) + c.row(t("Server address"), t("Stream URL on your Kick dashboard, under Settings, Stream URL and Key. Glint fills in Kick's usual one when this is empty"), siteText(c, id, "url", { placeholder: SITE.kick.url, width: 340 }))
    + keyRow(c, id, t("From the same page. Anyone who has it can stream as you"))
    + (kickAccount(c) ? kickInfoRows(c) : c.row(t("Channel name"), t("Your name on kick.com: for your link and to read your chat"), siteText(c, id, "channel", { placeholder: "kick.com/…", width: 220 })));
  if (id === "tiktok") return c.row(t("Get your key"), t("TikTok gives a stream key to accounts it lets go live from a computer. On TikTok LIVE Center, set a title and press Go LIVE, then copy the Server URL and Stream Key here. The key changes when you log out of TikTok"), `<button class="btn sm" data-pact="tt-open">${t("Open LIVE Center")}</button>`)
    + c.row(t("Server address"), t("Server URL, as TikTok shows it"), siteText(c, id, "url", { placeholder: "rtmp://", width: 340 }))
    + keyRow(c, id, t("Stream Key, as TikTok shows it"))
    + c.row(t("Bitrate"), t("For the tall picture. TikTok suggests about 2500 to 4000 kbps"), `<input class="field" type="number" data-set="${c.key("dests.tiktok.kbps")}" data-num min="1000" max="8000" step="250" value="${d.kbps}" style="width:100px"> kbps`)
    + c.row(t("Vertical layout"), t("TikTok shows the tall picture. Arrange each scene's sources for it in the Studio or on the preview below, under Vertical"), `<button class="btn sm" data-pact="layout-tall">${t("Edit vertical layout")}</button>`)
    + c.row(t("TikTok user name"), t("Optional. For your link while you are live"), siteText(c, id, "user", { placeholder: "@", width: 200 }));
  return c.row(t("Name"), t("Optional. How this server is called in Glint"), siteText(c, id, "name", { placeholder: t("Custom server"), width: 220 }))
    + c.row(t("Server address"), t("Starts with rtmp:// or rtmps://"), siteText(c, id, "url", { placeholder: "rtmp://", width: 340 }))
    + keyRow(c, id, t("If the server asks for one"))
    + c.row(t("Your stream's link"), t("Optional. Where viewers watch you: Glint offers it to copy while you are live and after"), c.text("link", { placeholder: "https://", width: 340 }));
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
/** YouTube's chat is read by asking YouTube every 10 seconds, which spends Glint's shared YouTube allowance: only when switched on. */
const ytChatOn = (c) => destsOf(c).youtube.on && c.s.yt_chat === true && !!ytAccount(c) && ytOn(c);
const chatsOn = (c) => [twChatOn(c) && "twitch", kkChatOn(c) && "kick", ytChatOn(c) && "youtube"].filter(Boolean);
/** Where a new message goes: the chats picked (all that can send, until one is unpicked). */
function sendTo(c) {
  const can = [twChatOn(c) && chat.tw.state === "on" && "twitch", kkChatOn(c) && kickAccount(c) && chat.kk.state === "on" && "kick", ytChatOn(c) && chat.yt.state === "on" && "youtube"].filter(Boolean);
  return chat.to ? can.filter((id) => chat.to.has(id)) : can;
}

function chatStart(c) {
  if (!chatWanted() || typeof WebSocket !== "function") return;
  if (!chat.tw.ws && chat.tw.state !== "error" && twChatOn(c)) twOpen(c, EVENTSUB, null);
  if (!chat.kk.ws && chat.kk.state !== "error" && kkChatOn(c)) kkOpen(c);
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
function lost(c, k) {
  const x = chat[k], ws = x.ws;
  x.ws = null;
  if (ws) try { ws.close(); } catch (e) { /* gone */ }
  if (!chatWanted()) return;
  x.state = "connecting"; paintChat(c);
  clearTimeout(x.retry);
  x.retry = setTimeout(() => { if (chatWanted() && !chat[k].ws) (k === "tw" ? twOpen(c, EVENTSUB, null) : kkOpen(c)); }, Math.min(30000, 1000 * 2 ** x.tries++));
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
    if (old) { try { old.close(); } catch (e) { /* gone */ } return; }
    twSubscribe(c, p.session.id);
  } else if (type === "session_reconnect" && p.session && /^wss:\/\//.test(p.session.reconnect_url || "")) twOpen(c, p.session.reconnect_url, chat.tw.ws);
  else if (type === "notification" && p.subscription) twEvent(c, p.subscription.type, p.event || {});
  else if (type === "revocation") failed(c, "tw", t("Twitch stopped sending the chat. Connect Twitch again."));
}
/** Ask Twitch for the channel's chat on this connection, what moderators take away, and (with their permissions) the alerts and channel points. */
async function twSubscribe(c, session) {
  const acc = twAccount(c);
  if (!acc) return failed(c, "tw", t("Connect your Twitch account to see your chat."));
  const me = { broadcaster_user_id: acc.id, user_id: acc.id };
  const subs = [["channel.chat.message", "1", me], ["channel.chat.message_delete", "1", me], ["channel.chat.clear_user_messages", "1", me], ["channel.chat.clear", "1", me],
    ["channel.follow", "2", { broadcaster_user_id: acc.id, moderator_user_id: acc.id }], ["channel.subscribe", "1", { broadcaster_user_id: acc.id }], ["channel.subscription.message", "1", { broadcaster_user_id: acc.id }],
    ["channel.subscription.gift", "1", { broadcaster_user_id: acc.id }], ["channel.cheer", "1", { broadcaster_user_id: acc.id }], ["channel.raid", "1", { to_broadcaster_user_id: acc.id }],
    ["channel.channel_points_custom_reward_redemption.add", "1", { broadcaster_user_id: acc.id }]];
  for (const [type, version, condition] of subs) {
    let r;
    try { r = await twApi(c, "POST", "eventsub/subscriptions", { type, version, condition, transport: { method: "websocket", session_id: session } }); } catch (e) { r = { status: 0, data: { message: String(e.message || e) } }; }
    if (r.status !== 202 && type === subs[0][0]) return failed(c, "tw", `${t("Twitch did not open the chat:")} ${(r.data && r.data.message) || r.status}`);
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
const YT_CHAT_MS = 10000; // each ask costs 5 of Glint's shared 10,000 YouTube units a day
const ytReason = (r) => { const e = r.data && r.data.error; return (e && e.errors && e.errors[0] && e.errors[0].reason) || ""; };
/** Ask YouTube for new chat messages, then again in 10 seconds. Waits (without asking YouTube) until the stream's chat is known. */
async function ytPoll(c) {
  const x = chat.yt;
  clearTimeout(x.retry); x.retry = 0;
  if (!chatWanted() || !ytChatOn(c) || x.state === "error") return;
  const id = G.status().running && ytLive.run === G.status().started ? ytLive.chat || "" : "";
  if (!id) { if (x.state !== "waiting") { x.state = "waiting"; paintChat(c); } x.retry = setTimeout(() => ytPoll(c), 5000); return; }
  if (x.chatId !== id) Object.assign(x, { chatId: id, page: "", first: true });
  const q = new URLSearchParams({ liveChatId: id, part: "snippet,authorDetails", maxResults: "200" });
  if (x.page) q.set("pageToken", x.page);
  let r;
  try { r = await ytApi(c, "GET", `liveChat/messages?${q}`); } catch (e) { r = { status: 0, data: {} }; }
  if (chat.yt !== x || !ytChatOn(c)) return;
  if (r.status === 200) {
    const old = x.first;
    Object.assign(x, { state: "on", error: "", tries: 0, first: false, page: r.data.nextPageToken || x.page });
    for (const it of r.data.items || []) ytItem(c, it, old);
    paintChat(c); chatTexts(c);
    x.retry = setTimeout(() => ytPoll(c), Math.max(YT_CHAT_MS, +r.data.pollingIntervalMillis || 0));
    return;
  }
  const why = ytReason(r);
  if (why === "quotaExceeded" || why === "dailyLimitExceeded") return failed(c, "yt", t("Glint's YouTube allowance for today is used up. YouTube chat comes back after midnight Pacific time."));
  if (why === "liveChatEnded") return failed(c, "yt", t("This stream's YouTube chat has ended."));
  if (why === "liveChatDisabled") return failed(c, "yt", t("Chat is switched off for this stream on YouTube."));
  // A chat that is not ready yet, a token being renewed, no connection: asked again, less and less often.
  x.state = "connecting"; x.error = ytWhy(r, String(r.status || ""));
  x.retry = setTimeout(() => ytPoll(c), Math.min(60000, YT_CHAT_MS * 2 ** x.tries++));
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
  if (r.status !== 200 || !room) throw new Error(r.status === 404 ? t("Kick has no channel called {name}", { name: d.channel }) : t("Kick did not let Glint read the chat ({status})", { status: r.status }));
  Object.assign(d, { room: String(room), roomOf: d.channel, chanId: String(r.data.id || "") });
  c.save();
  return d;
}
async function kkOpen(c) {
  chat.kk.state = "connecting"; paintChat(c);
  let d;
  try { d = await kkRoom(c); } catch (e) { return failed(c, "kk", String(e.message || e)); }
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
  if (now - (chat.said[key] || 0) < (word === "!clip" ? 10000 : 1000)) return;
  if (word === "!clip" && c.s.clip_cmd !== false && isMod(m)) {
    chat.said[key] = now + 10000; // twenty seconds between clips
    c.invoke("clip_now", { seconds: typeof quickSecs === "function" ? quickSecs() : 30 })
      .then(() => { ctx.flash(t("Clip saved from chat by {name}", { name: m.name })); say(c, m.site, t("Clip saved")).catch(() => {}); })
      .catch((e) => say(c, m.site, `${t("Could not save the clip:")} ${String(e.message || e).slice(0, 120)}`).catch(() => {}));
    return;
  }
  const args = text.split(/\s+/).slice(1);
  if (["!commands", "!addcom", "!editcom", "!delcom"].includes(word)) { chat.said[key] = now - 7000; return editFromChat(c, m, word, args); }
  if ((word === "!title" || word === "!game") && !commandsOf(c).some((x) => x.cmd === word)) {
    chat.said[key] = now - 5000;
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
  if (def[3] && !twHas(c, def[3])) { c.flash(t("Connect Twitch once more (Stream page) to allow /{name}: Glint asks for that permission now", { name: name }), true); return true; }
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
/** What the chat panel says instead of messages, or "". */
function chatNote(c) {
  const d = destsOf(c);
  if (!chatsOn(c).length) {
    if (d.twitch.on && twAccount(c) && !twCanChat(c)) return t("To use chat, connect Twitch once more: Glint asks for the chat permissions now.");
    if (d.twitch.on && !twAccount(c)) return t("Connect your Twitch account on the Stream page to see and answer your chat here.");
    if (d.kick.on) return t("Add your Kick channel name on the Stream page to see your chat here.");
    if (d.youtube.on && ytAccount(c) && c.s.yt_chat !== true) return t("YouTube chat is off. Switch on Chat in Glint under YouTube on the Stream page.");
    return d.tiktok.on ? t("Chat works with Twitch, Kick and YouTube. TikTok chat is not in Glint yet.") : t("Chat works with Twitch, Kick and YouTube.");
  }
  if (typeof WebSocket !== "function") return t("This version of Glint cannot open the chat.");
  const states = [twChatOn(c) && chat.tw, kkChatOn(c) && chat.kk, ytChatOn(c) && chat.yt].filter(Boolean);
  if (states.every((x) => x.state === "error")) return states.map((x) => x.error).join(" ");
  if (!chat.msgs.length && states.every((x) => x.state === "waiting" || x.state === "error")) return t("Your YouTube chat shows here once you are live on YouTube.");
  if (!chat.msgs.length && states.some((x) => x.state === "connecting" || x.state === "off")) return t("Connecting to your chat…");
  return "";
}
function chatListParts(c) {
  const note = chatNote(c);
  if (note) return { head: `<div class="st-none st-chat-note">${esc(note)}${twAccount(c) && !twCanChat(c) && destsOf(c).twitch.on ? `<button class="btn sm" data-pact="tw-on">${t("Connect again")}</button>` : chat.tw.state === "error" || chat.kk.state === "error" || chat.yt.state === "error" ? `<button class="btn sm" data-pact="chat-retry">${t("Try again")}</button>` : ""}</div>`, msgs: [] };
  const errs = [chat.tw.state === "error" && twChatOn(c) && `${SITE.twitch.name}: ${chat.tw.error}`, chat.kk.state === "error" && kkChatOn(c) && `${SITE.kick.name}: ${chat.kk.error}`, chat.yt.state === "error" && ytChatOn(c) && `${SITE.youtube.name}: ${chat.yt.error}`].filter(Boolean);
  const top = errs.length ? `<div class="st-none st-chat-note">${esc(errs.join(" "))}<button class="btn sm" data-pact="chat-retry">${t("Try again")}</button></div>` : "";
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
  root.addEventListener("contextmenu", (e) => {
    const who = e.target.closest(".st-who");
    if (!who) return;
    e.preventDefault(); e.stopPropagation();
    chat.open = who.dataset.mid; paintChat(c);
  });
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
  const reconnect = d.twitch.on && twAccount(c) && !twCanAlerts(c) ? c.row(t("Twitch permissions"), t("To see follows, subs, bits, raids and channel points, connect Twitch once more: Glint asks for those permissions now"), `<button class="btn sm" data-pact="tw-on">${t("Connect again")}</button>`)
    : d.twitch.on && twAccount(c) && !MOD_SCOPES.every((x) => twHas(c, x)) ? c.row(t("Twitch permissions"), t("For /vip, /slow, /shoutout, /announce, /raid and /warn in the chat, connect Twitch once more: Glint asks for those permissions now"), `<button class="btn sm" data-pact="tw-on">${t("Connect again")}</button>`) : "";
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
async function go(c) {
  const sites = readySites(c);
  if (!sites.length) return c.flash(t("Switch on where to stream and add its stream key first"), true);
  if (typeof c.proc.live !== "function") return c.flash(t("Update Glint to go live with this version of Stream"), true);
  // Nobody goes live with a whole screen without having said so.
  if (!G.chosen() && typeof c.confirm === "function") {
    // By a keybind while Glint is in the tray or behind a game nobody sees the question: only the game then.
    const a = !inSight() ? "yes" : await c.confirm({ title: t("Sources"), text: t("The stream is set to show your whole screen, with everything on it: your desktop, your other windows, your messages. Glint can show only the game instead."), ok: t("Only the game"), cancel: t("Whole screen") });
    if (!a) return;
    G.setSource(a === "yes" ? "game" : "monitor");
    await (typeof G.ctx.saveNow === "function" ? G.ctx.saveNow() : G.ctx.save());
  }
  try {
    ended = null;
    // On YouTube with an account, Glint makes the broadcast first: title, description and who can watch are right from the start.
    let made = null;
    if (sites.includes("youtube") && ytMakes(c)) {
      try { made = await ytCreate(c); } catch (e) { return c.flash(`${t("YouTube did not set up the stream:")} ${String(e.message || e)}`, true); }
    }
    try { await G.startStream(sites); } catch (e) { if (made) ytDrop(c, made.id); throw e; }
    if (made) { ytLive = { run: G.status().started, id: made.id, title: made.title, chat: made.chat, viewers: null, at: Date.now(), tries: 0, busy: false, error: "" }; c.save(); }
    chatTexts(c);
    live = G.shape();
    twSendInfo(c, true); // a title typed and not sent yet goes with the stream
  } catch (e) { c.fail(e); }
}
/** With a YouTube account whose key is the one used, Glint makes each broadcast itself. */
const ytMakes = (c) => ytOn(c) && !!ytAccount(c) && !!ytAccount(c).stream && siteKey(c, "youtube") === ytAccount(c).key;
/** YouTube switched on while live: its broadcast is made first, as at Go live. */
async function ytBefore(c) {
  if (!ytMakes(c) || (ytLive.run === G.status().started && ytLive.id)) return;
  try { const made = await ytCreate(c); ytLive = { run: G.status().started, id: made.id, title: made.title, chat: made.chat, viewers: null, at: Date.now(), tries: 0, busy: false, error: "" }; c.save(); }
  catch (e) { c.flash(`${t("YouTube did not set up the stream:")} ${String(e.message || e)}`, true); }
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
  if (name === "tt-open") return done(c.open("https://livecenter.tiktok.com/producer"));
  if (name === "kk-on") return done(kickConnect(c));
  if (name === "kk-open") return done(kickSign && c.open(kickSign.uri));
  if (name === "kk-cancel") { kickStop(); c.render(); return true; }
  if (name === "kk-off") return done(kickOff(c));
  if (name === "kk-info") return done(kickSendInfo(c));
  if (name === "tw-on") return done(twConnect(c));
  if (name === "tw-open") return done(twSign && c.open(twSign.uri));
  if (name === "tw-cancel") { twStop(); c.render(); return true; }
  if (name === "tw-off") {
    twStop();
    const acc = c.s.twitch;
    if (acc && acc.access) twCall(c, { method: "POST", url: "https://id.twitch.tv/oauth2/revoke", headers: ["Content-Type: application/x-www-form-urlencoded"], body: new URLSearchParams({ client_id: twClient(c), token: acc.access }).toString() }).catch(() => {});
    c.s.twitch = null; c.save(); c.render(); return true;
  }
  if (name === "tw-info") return done(twSendInfo(c, false));
  if (name === "yt-on") return done(ytConnect(c));
  if (name === "yt-privacy") return done(c.open(LEGAL.privacy));
  if (name === "yt-open") return done(ytSign && c.open(ytSign.uri));
  if (name === "yt-cancel") { ytStop(); c.render(); return true; }
  if (name === "yt-off") return done(ytOff(c));
  if (name === "yt-info") return done(ytSendInfo(c, false));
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
    "Connect Twitch once more (Stream page) to allow /{name}: Glint asks for that permission now": "/{name}을(를) 쓰려면 방송 페이지에서 Twitch를 다시 연결하세요. 이제 그 권한을 요청해요",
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
    "To see follows, subs, bits, raids and channel points, connect Twitch once more: Glint asks for those permissions now": "팔로우, 구독, 비트, 레이드, 채널 포인트를 보려면 Twitch를 다시 연결하세요. 이제 그 권한을 요청해요",
    "For /vip, /slow, /shoutout, /announce, /raid and /warn in the chat, connect Twitch once more: Glint asks for those permissions now": "채팅에서 /vip, /slow, /shoutout, /announce, /raid, /warn을 쓰려면 Twitch를 다시 연결하세요. 이제 그 권한을 요청해요",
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
    "To use chat, connect Twitch once more: Glint asks for the chat permissions now.": "채팅을 쓰려면 Twitch를 한 번 더 연결하세요. 이제 Glint가 채팅 권한을 요청해요.",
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
    "To set your stream's title, category and tags from Glint, connect Twitch once more: Glint asks for that permission now": "Glint에서 방송 제목과 카테고리, 태그를 정하려면 Twitch를 한 번 더 연결해 주세요. 이제 Glint가 그 권한을 요청해요",
    "Connect again": "다시 연결",
    "Twitch did not take the change:": "Twitch가 변경을 받아들이지 않았어요:",
    "Updated on Twitch": "Twitch에 반영됐어요",
    "Not on Twitch yet. It is also sent when you go live": "아직 Twitch에 반영되지 않았어요. 방송을 시작할 때도 전송돼요",
    "Works while you are live too": "방송 중에도 바꿀 수 있어요",
    "Title": "제목",
    "What viewers see above your stream": "시청자가 방송 위에서 보는 문구",
    "Stream title": "방송 제목",
    "Category": "카테고리",
    "The game or kind of stream, by its name on Twitch": "게임이나 방송 종류를 Twitch에 있는 이름으로 적어 주세요",
    "Tags": "태그",
    "Up to 10, with commas between them": "최대 10개, 쉼표로 구분",
    "Update on Twitch": "Twitch에 반영",
    "Updating…": "반영하는 중…",
    "Update": "반영",
    "Your stream's link": "내 방송 링크",
    "Optional. Where viewers watch you: Glint offers it to copy while you are live and after": "선택 사항이에요. 시청자가 방송을 보는 주소로, 방송 중과 방송 후에 Glint에서 복사할 수 있어요",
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
    "Changes the stream that is live now": "지금 방송 중인 스트림에 반영돼요",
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
    "Not on YouTube yet": "아직 YouTube에 반영되지 않았어요",
    "Used when you go live. While live, Update sends changes": "방송을 시작할 때 적용돼요. 방송 중에는 반영을 누르면 바뀌어요",
    "Description": "설명",
    "Optional": "선택 사항",
    "Stream Title": "방송 제목",
    "Signed in as: {name}": "로그인한 계정: {name}",
    "Visibility": "공개 범위",
    "Only you, and people you invite on YouTube": "나와 YouTube에서 초대한 사람만",
    "Anyone with the link. It is not listed on your channel": "링크가 있는 누구나. 채널에는 표시되지 않아요",
    "Everyone. It is listed on your channel": "모두. 채널에 표시돼요",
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
    "Your browser opened twitch.tv. Check that it shows this code, then press Authorize there": "브라우저에 twitch.tv가 열렸어요. 이 코드가 보이는지 확인하고 거기서 승인을 눌러 주세요",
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
    "Custom server": "사용자 지정 서버",
    "Server address": "서버 주소",
    "Starts with rtmp:// or rtmps://": "rtmp:// 또는 rtmps:// 로 시작해요",
    "Stream key": "스트림 키",
    "Only the game": "게임만",
    "Whole screen": "화면 전체",
    "The stream is set to show your whole screen, with everything on it: your desktop, your other windows, your messages. Glint can show only the game instead.": "지금은 화면 전체가 방송되도록 되어 있어요. 바탕 화면, 다른 창, 메시지까지 모두 나가요. 대신 게임만 보여 줄 수도 있어요.",
    "A game in a window that cannot be captured by itself is not shown either: set it to fullscreen or borderless.": "단독으로 캡처할 수 없는 창 모드 게임도 나가지 않아요. 전체 화면이나 테두리 없는 창으로 바꿔 주세요.",
    "Connecting again…": "다시 연결 중…",
    "Connecting": "연결 중",
    "Copy your {site} link": "{site} 링크 복사",
    "Copy link": "링크 복사",
    "Sign in to Kick again": "Kick에 다시 로그인해 주세요",
    "Kick did not say whose account this is": "Kick이 누구의 계정인지 알려 주지 않았어요",
    "The sign-in ran out before it was approved. Try again.": "승인하기 전에 로그인 시간이 만료됐어요. 다시 시도해 주세요.",
    "Kick refused the sign-in": "Kick이 로그인을 거부했어요",
    "Approve Glint on Kick": "Kick에서 Glint 승인하기",
    "Your browser opened kick.com. Press Allow there, then come back": "브라우저에 kick.com이 열렸어요. 거기서 허용을 누른 다음 돌아오세요",
    "Open Kick": "Kick 열기",
    "Kick account": "Kick 계정",
    "Kick asks you to sign in again": "Kick에 다시 로그인해야 해요",
    "Sign in to send chat messages, moderate, and set the title from Glint": "로그인하면 Glint에서 채팅을 보내고, 채팅을 관리하고, 제목을 정할 수 있어요",
    "Connect Kick": "Kick 연결",
    "Kick did not take the change:": "Kick에 변경 사항이 반영되지 않았어요:",
    "Updated on Kick": "Kick에 반영됐어요",
    "Update on Kick": "Kick에 반영",
    "Kick has no category called {name}": "Kick에 {name}(이)라는 카테고리가 없어요",
    "Going live on {n} sites at once needs about {mbps} Mbps of steady upload.": "사이트 {n}곳에 동시에 방송하려면 업로드 속도가 약 {mbps} Mbps로 꾸준히 나와야 해요.",
    "TikTok gets its own tall picture, which your graphics card encodes beside the other one.": "TikTok에는 별도의 세로 화면을 보내요. 그래픽 카드가 다른 화면과 함께 인코딩해요.",
    "Signed in as {name}": "{name}(으)로 로그인됨",
    "Ready": "준비됨",
    "Add the server address": "서버 주소를 추가하세요",
    "Add the server address and stream key": "서버 주소와 스트림 키를 추가하세요",
    "Add your stream key, or sign in": "스트림 키를 추가하거나 로그인하세요",
    "From your Twitch dashboard, under Settings, Stream. Anyone who has it can stream as you. It is saved on this PC, in Glint's settings file": "Twitch 대시보드의 설정, 스트림에 있어요. 이 키를 아는 사람은 누구나 내 이름으로 방송할 수 있어요. 이 PC의 Glint 설정 파일에 저장돼요",
    "From YouTube Studio, under Go live, Stream. Anyone who has it can stream as you. It is saved on this PC, in Glint's settings file": "YouTube 스튜디오의 라이브 스트리밍 시작, 스트림에 있어요. 이 키를 아는 사람은 누구나 내 이름으로 방송할 수 있어요. 이 PC의 Glint 설정 파일에 저장돼요",
    "Chat in Glint": "Glint에서 채팅 보기",
    "Off by default. An hour of chat uses about 1,800 of the 10,000 YouTube units Glint has each day, shared by everyone": "기본으로 꺼져 있어요. 채팅을 한 시간 쓰면 모든 사용자가 함께 쓰는 Glint의 하루 YouTube 사용량 10,000 중 약 1,800을 써요",
    "Stream URL on your Kick dashboard, under Settings, Stream URL and Key. Glint fills in Kick's usual one when this is empty": "Kick 대시보드의 설정, 스트림 URL 및 키에 있는 스트림 URL이에요. 비워 두면 Glint가 Kick의 기본 주소를 사용해요",
    "From the same page. Anyone who has it can stream as you": "같은 페이지에 있어요. 이 키를 아는 사람은 누구나 내 이름으로 방송할 수 있어요",
    "Channel name": "채널 이름",
    "Your name on kick.com: for your link and to read your chat": "kick.com에서 쓰는 이름이에요. 내 링크를 만들고 채팅을 읽는 데 써요",
    "Get your key": "키 받기",
    "TikTok gives a stream key to accounts it lets go live from a computer. On TikTok LIVE Center, set a title and press Go LIVE, then copy the Server URL and Stream Key here. The key changes when you log out of TikTok": "TikTok은 컴퓨터 방송이 허용된 계정에 스트림 키를 줘요. TikTok LIVE Center에서 제목을 정하고 Go LIVE를 누른 다음, 서버 URL과 스트림 키를 여기에 복사하세요. TikTok에서 로그아웃하면 키가 바뀌어요",
    "Open LIVE Center": "LIVE Center 열기",
    "Server URL, as TikTok shows it": "TikTok에 표시된 서버 URL",
    "Stream Key, as TikTok shows it": "TikTok에 표시된 스트림 키",
    "For the tall picture. TikTok suggests about 2500 to 4000 kbps": "세로 화면에 적용돼요. TikTok은 약 2500~4000 kbps를 권장해요",
    "Vertical layout": "세로 배치",
    "TikTok shows the tall picture. Arrange each scene's sources for it in the Studio or on the preview below, under Vertical": "TikTok에는 세로 화면이 나가요. 스튜디오나 아래 미리 보기의 세로에서 장면마다 소스를 배치하세요",
    "Edit vertical layout": "세로 배치 편집",
    "TikTok user name": "TikTok 사용자 이름",
    "Optional. For your link while you are live": "선택 사항. 방송 중에 내 링크를 만드는 데 써요",
    "Optional. How this server is called in Glint": "선택 사항. Glint에서 이 서버를 부르는 이름이에요",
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
    "Go live from Glint on Twitch, YouTube, Kick, TikTok or any RTMP server, several at once, with a vertical picture for TikTok. Read and moderate your Twitch, Kick and YouTube chat, with alerts, chat commands, timed messages and channel points. Streams the scene of Glint's Recording page, so a recording and the stream share one capture. Adds a Stream page under Tools and a keybind to start and stop.": "Glint에서 Twitch, YouTube, Kick, TikTok이나 RTMP 서버로 방송하세요. 여러 곳에 동시에 방송할 수 있고, TikTok에는 세로 화면을 보내요. Twitch, Kick, YouTube 채팅을 읽고 관리하고, 알림, 채팅 명령어, 예약 메시지, 채널 포인트를 쓸 수 있어요. Glint 녹화 페이지의 장면을 방송하므로 녹화와 방송이 캡처 하나를 함께 써요. 도구에 방송 페이지와 시작/종료 단축키를 추가해요.",
    "Member": "회원",
    "OG": "OG",
    "Founder": "창립 구독자",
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
    "Connect Twitch once more (Stream page) to allow /{name}: Glint asks for that permission now": "Σύνδεσε ξανά το Twitch (σελίδα Μετάδοσης) για την /{name}: το Glint ζητά τώρα αυτή την άδεια",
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
    "To see follows, subs, bits, raids and channel points, connect Twitch once more: Glint asks for those permissions now": "Για ακολουθήσεις, συνδρομές, bits, raids και πόντους καναλιού, σύνδεσε ξανά το Twitch: το Glint ζητά τώρα αυτές τις άδειες",
    "For /vip, /slow, /shoutout, /announce, /raid and /warn in the chat, connect Twitch once more: Glint asks for those permissions now": "Για /vip, /slow, /shoutout, /announce, /raid και /warn στη συνομιλία, σύνδεσε ξανά το Twitch: το Glint ζητά τώρα αυτές τις άδειες",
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
    "To use chat, connect Twitch once more: Glint asks for the chat permissions now.": "Για τη συνομιλία, σύνδεσε ξανά το Twitch: το Glint ζητά τώρα και τα δικαιώματα συνομιλίας.",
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
    "To set your stream's title, category and tags from Glint, connect Twitch once more: Glint asks for that permission now": "Για να ορίζεις τίτλο, κατηγορία και ετικέτες της μετάδοσης από το Glint, σύνδεσε ξανά το Twitch: το Glint ζητά πλέον αυτή την άδεια",
    "Connect again": "Σύνδεση ξανά",
    "Twitch did not take the change:": "Το Twitch δεν δέχτηκε την αλλαγή:",
    "Updated on Twitch": "Ενημερώθηκε στο Twitch",
    "Not on Twitch yet. It is also sent when you go live": "Δεν έχει σταλεί ακόμη στο Twitch. Στέλνεται και όταν ξεκινάς μετάδοση",
    "Works while you are live too": "Λειτουργεί και κατά τη μετάδοση",
    "Title": "Τίτλος",
    "What viewers see above your stream": "Αυτό που βλέπουν οι θεατές πάνω από τη μετάδοσή σου",
    "Stream title": "Τίτλος μετάδοσης",
    "Category": "Κατηγορία",
    "The game or kind of stream, by its name on Twitch": "Το παιχνίδι ή το είδος της μετάδοσης, με το όνομά του στο Twitch",
    "Tags": "Ετικέτες",
    "Up to 10, with commas between them": "Έως 10, χωρισμένες με κόμματα",
    "Update on Twitch": "Ενημέρωση στο Twitch",
    "Updating…": "Ενημέρωση…",
    "Update": "Ενημέρωση",
    "Your stream's link": "Ο σύνδεσμος της μετάδοσής σου",
    "Optional. Where viewers watch you: Glint offers it to copy while you are live and after": "Προαιρετικό. Εκεί όπου σε βλέπουν οι θεατές: το Glint τον προσφέρει για αντιγραφή κατά τη μετάδοση και μετά",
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
    "Changes the stream that is live now": "Αλλάζει τη μετάδοση που είναι τώρα ζωντανή",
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
    "Not on YouTube yet": "Δεν έχει σταλεί ακόμη στο YouTube",
    "Used when you go live. While live, Update sends changes": "Ισχύει όταν ξεκινάς μετάδοση. Κατά τη μετάδοση, η Ενημέρωση στέλνει τις αλλαγές",
    "Description": "Περιγραφή",
    "Optional": "Προαιρετικό",
    "Stream Title": "Τίτλος μετάδοσης",
    "Signed in as: {name}": "Συνδεδεμένος ως: {name}",
    "Visibility": "Ορατότητα",
    "Only you, and people you invite on YouTube": "Μόνο εσύ και όσοι προσκαλέσεις στο YouTube",
    "Anyone with the link. It is not listed on your channel": "Όποιος έχει τον σύνδεσμο. Δεν εμφανίζεται στο κανάλι σου",
    "Everyone. It is listed on your channel": "Όλοι. Εμφανίζεται στο κανάλι σου",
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
    "Your browser opened twitch.tv. Check that it shows this code, then press Authorize there": "Ο περιηγητής σου άνοιξε το twitch.tv. Έλεγξε ότι δείχνει αυτόν τον κωδικό και πάτησε εκεί Εξουσιοδότηση",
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
    "Custom server": "Προσαρμοσμένος διακομιστής",
    "Server address": "Διεύθυνση διακομιστή",
    "Starts with rtmp:// or rtmps://": "Ξεκινά με rtmp:// ή rtmps://",
    "Stream key": "Κλειδί μετάδοσης",
    "Only the game": "Μόνο το παιχνίδι",
    "Whole screen": "Ολόκληρη η οθόνη",
    "The stream is set to show your whole screen, with everything on it: your desktop, your other windows, your messages. Glint can show only the game instead.": "Η μετάδοση είναι ρυθμισμένη να δείχνει ολόκληρη την οθόνη σου, με ό,τι έχει πάνω: την επιφάνεια εργασίας, τα άλλα παράθυρα, τα μηνύματά σου. Το Glint μπορεί να δείχνει μόνο το παιχνίδι.",
    "A game in a window that cannot be captured by itself is not shown either: set it to fullscreen or borderless.": "Ούτε ένα παιχνίδι σε παράθυρο που δεν καταγράφεται μόνο του φαίνεται: βάλε το σε πλήρη οθόνη ή σε παράθυρο χωρίς περίγραμμα.",
  },
};

Glint.register({
  defaults: { service: "twitch", url: "", key: "", link: "", twitch: null, tw_title: "", tw_category: "", tw_tags: "", tw_sent: "", youtube: null, yt_title: "", yt_desc: "", yt_privacy: "public", yt_sent: "", dests: null, kick: null, kk_title: "", kk_category: "", yt_chat: false, alerts: null, commands: [], timers: [], rewards: [], clip_cmd: true },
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
  onSave: (c) => { destsOf(c); alertsOf(c); commandsOf(c); timersOf(c); rewardsOf(c); chatSites(c); G.pushLive(); },
  onAct: (name, el, c) => { if (!streamAct(name, el, c)) G.act(name, el); },
  start: (c) => {
    destsOf(c);
    G.join({
      ready: () => readySites(c),
      outs: (sites) => sites.map((id) => ({ id, args: G.outArgs(siteUrl(c, id), !!SITE[id].tall) })),
      tall: (sites) => sites.includes("tiktok"),
      tallKbps: () => destsOf(c).tiktok.kbps,
      texts: () => textsOf(c),
      added: (sites) => { if (sites.includes("youtube")) ytBefore(c); },
      ended: (started) => noteEnded(c, started),
      refreshed: () => { live = G.status().running ? live || G.shape() : null; },
      tick: () => { ytWatch(c); twWatch(c); },
      live: () => chatStart(c),
      studio: (open) => { if (open) chatStart(c); else if (!G.status().running) chatStop(); },
      chatLines: () => chat.msgs.filter((x) => !x.gone && x.kind !== "event").slice(-12).map((m) => [m.name, plainText(m)]),
      alertNow: () => chat.alertNow,
      alertCur: () => chat.alertCur,
      siteName: (id) => siteName(c, id),
      tallOn: () => destsOf(c).tiktok.on,
      tallIcon: () => LOGO.tiktok,
      air: () => streamAirHtml(c),
      studioGo: () => (G.status().running
        ? `<button class="btn st-stop" data-pact="stop">${t("Stop streaming")}</button>`
        : `<button class="btn primary st-go" data-pact="go"${readySites(c).length ? "" : " disabled"} title="${esc(goTitle(c))}">${readySites(c).length ? `<span class="st-go-logos">${readySites(c).map((id) => LOGO[id]).join("")}</span>` : ""}${t("Go live")}</button>`),
      studioSide: () => `<aside class="st-chat">${chatHtml(c)}</aside>`,
      studioAfter: (root) => { chatAfter(c, root); chatStart(c); },
      docks: () => [{ id: "chat", title: t("Chat"), cls: "st-obs-chat", w: 1.5, body: () => `<aside class="st-chat st-chat-dock">${chatHtml(c)}</aside>`,
        after: (root) => { const box = root.querySelector(".st-chat-dock"); if (box) chatAfter(c, box); chatStart(c); } },
        { id: "feed", title: t("Mini Feed"), cls: "st-obs-feed", w: 1, extra: true, body: () => feedHtml(c), after: () => chatStart(c) },
        { id: "session", title: t("Session"), cls: "st-obs-session", w: 0.9, extra: true, body: () => sessionHtml(c) }],
      tabs: () => [["stream", t("Stream"), "first"], ...(interactionsHtml(c) ? [["inter", t("Interactions"), "last"]] : [])],
      tab: (id) => (id === "stream" ? whereRows(c) : id === "inter" ? interactionsHtml(c).replace(/^<div class="section st-inter"><h2>[^<]*<\/h2>/, '<div class="st-inter">') : ""),
      hotkeys: () => [["plugin:stream:toggle", t("Start / stop streaming")], ["record", t("Start / stop recording")]],
      controls: () => (G.status().running
        ? `<button class="btn st-obs-c on-air" data-pact="stop">${t("Stop Streaming")}</button>`
        : `<button class="btn st-obs-c" data-pact="go" title="${esc(goTitle(c))}">${t("Start Streaming")}</button>`),
      statusBar: () => streamStatusHtml(c),
      act: (name, el) => streamAct(name, el, c),
      modal: (id) => (id === "alerts" ? { title: t("Alerts"), cls: "st-al-dlg", body: alertWinHtml(c) } : null),
    });
    G.refresh().then(() => { if (G.status().running) chatStart(c); });
    twRenew(c);
    ytRenew(c);
  },
  lang: LANG,
});
