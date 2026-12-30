# Glint share links

Optional. A Cloudflare Worker that stores clips in your own R2 bucket and gives
each one a link. Pasted in Discord, the link unfurls as an embed with a blue
side bar, the clip's title in bold, an "uploader · game" line and an inline
video player.

Glint only uses it after you put the Worker's address and upload key into
Settings → Share links. Without them, Glint never uploads anything.

## What it costs

Nothing on Cloudflare's free tier, as long as you stay inside it: R2 gives
10 GB of storage and free downloads, Workers give 100,000 requests a day. A
Discord view is a few requests. `MAX_MB` in `wrangler.toml` (9000 by default)
makes the Worker refuse uploads before the bucket passes it; lower it if you
want a smaller cap. Settings → Share links → Check shows how much is used.

## Setting it up (once)

You need a free Cloudflare account and Node.js.

1. In the Cloudflare dashboard, open **R2** and enable it (it asks for a card
   even on the free plan; nothing is charged within the free limits).
2. In this folder:

       npx wrangler login
       npx wrangler r2 bucket create glint-clips
       npx wrangler secret put UPLOAD_TOKEN
       npx wrangler deploy

   For `UPLOAD_TOKEN`, paste a long random string, for example the output of
   `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
   `deploy` prints the address, such as `https://glint-share.<you>.workers.dev`.
3. In Glint: Settings → Share links. Paste the address and the same upload key,
   set your name, press **Check**.
4. Right-click a clip → **Share link**. The link is copied when the upload is done.

## Bug reports, feedback and suggestions

The same Worker takes the bug reports, feedback and suggestions that Glint's
bug, heart and light bulb buttons send (`POST /report`) and passes them on to a
Discord channel.
The Discord webhook is a secret of the Worker, so it is not in the app.

1. In Discord: the channel's settings → Integrations → Webhooks → New Webhook
   → Copy Webhook URL.
2. In this folder:

       npx wrangler secret put BUG_WEBHOOK_URL
       npx wrangler deploy

   and paste the webhook URL when asked. In the dashboard instead: the Worker →
   Settings → Variables and Secrets → Add → type Secret, name
   `BUG_WEBHOOK_URL`.

Optional, set the same way:

- `BUG_PING_IDS`: Discord user ids to mention on each bug report, separated
  by commas. Feedback and suggestions never mention anyone.
- `FEEDBACK_WEBHOOK_URL`: a second webhook if feedback should go to another
  channel. Without it feedback goes to `BUG_WEBHOOK_URL`.
- `SUGGESTION_WEBHOOK_URL`: the same for suggestions. Without it they go where
  feedback goes.
- `REPORT_GAP_S` (30), `REPORT_PER_IP_DAY` (10), `REPORT_PER_DAY` (300): the
  limits. One connection may send one report per 30 seconds and 10 a day, and
  the Worker passes on at most 300 a day in all.

Until `BUG_WEBHOOK_URL` is set, Glint shows "Bug reports are not set up on the
server yet." when someone presses Send. The Worker rebuilds every message
before it reaches Discord: one embed of plain text, no links or linked pictures,
no mentions other than `BUG_PING_IDS`, a log of at most 256 KB. A suggestion can
carry three JPEG screenshots of at most 1 MB each.

`node test/report.test.mjs` checks the route with a fake bucket and a fake
Discord.

## YouTube sign-in (Stream plugin)

The Stream plugin's "Connect YouTube" signs in with Google's device code flow.
Google wants the OAuth client's secret when the code is turned into tokens and
each time a token is renewed, and a secret cannot be shipped in the app, so the
plugin asks this Worker (`POST /yt/token`). The Worker adds the secret, asks
Google and passes the answer back. It keeps and logs nothing.

1. In Google Cloud: APIs & Services → Credentials → the OAuth client of type
   "TVs and Limited Input devices" → copy its client secret.
2. In this folder:

       npx wrangler secret put YT_CLIENT_SECRET
       npx wrangler deploy

   and paste the secret when asked. In the dashboard instead: the Worker →
   Settings → Variables and Secrets → Add → type Secret, name
   `YT_CLIENT_SECRET`, then Deploy.

The client ID is public and is in the code (`YT_CLIENT_ID` in `src/index.js`
and in the plugin's `stream.js`). A variable named `YT_CLIENT_ID` on the Worker
replaces the Worker's copy.

Until `YT_CLIENT_SECRET` is set, the plugin shows "YouTube sign-in is not set
up on Glint's server yet" and nothing else changes.

Things to know:

- While the Google app is in Testing, only its test users can sign in (100 at
  most) and Google ends each sign-in after 7 days, so they connect again every
  week. Publishing the app and passing Google's verification lifts both.
- The YouTube Data API allows 10,000 units a day for the whole project, shared
  by every Glint user, until midnight Pacific time. The plugin spends 2 on a
  sign-in (3 if Glint makes the stream key), 2 a day per connected user when
  Glint opens, 2 on each Go live (3 with a category, 54 with tags), 1 a minute
  while live (1 every five minutes while Glint is out of sight), 2 on a change
  of title, description or visibility and 1 on ending it. A look at the chat is
  5, a message 20, a timeout or a ban 200. More is asked for in Google Cloud
  (YouTube API quota extension form).
- `POST /yt/chat` hands out the units for chat, 500 at a time, so that all
  chats together leave enough for going live: 6,000 a day, or as many as a
  variable named `YT_CHAT_UNITS` on the Worker says. Raise it when Google grants
  more. Until this Worker has the route, each Glint keeps to 2,000 a day.

`node test/yt.test.mjs` checks the route with a fake Google.

## Kick sign-in (Stream plugin)

Streaming to Kick needs only the Stream URL and key from the Kick dashboard.
Signing in lets Glint send chat messages, moderate, and set the title and
category. Kick uses OAuth with PKCE and sends the browser back to a web
address, so `GET /kick/back` keeps the code for 10 minutes (R2,
`kick/<state>.json`) and the plugin fetches it with `POST /kick/token`, which
adds the app's secret and asks Kick for the tokens. Renewals go the same way.

1. On kick.com: Settings → Developer → Create app. Redirect URL:
   `https://clips.glintclip.com/kick/back`. Scopes: user:read, channel:read,
   channel:write, chat:write, moderation:ban, moderation:chat_message:manage.
2. Put the app's client ID in `KICK_CLIENT_ID` in the plugin's `stream.js`
   (empty hides "Connect Kick") and in `KICK_CLIENT_ID_DEFAULT` in
   `src/index.js` (or a Worker variable named `KICK_CLIENT_ID`).
3. In this folder:

       npx wrangler secret put KICK_CLIENT_SECRET
       npx wrangler deploy

Until `KICK_CLIENT_SECRET` is set, `/kick/token` answers "Kick sign-in is not
set up on the server yet". Kick's chat is read without signing in, from the
public Pusher feed kick.com itself uses (not part of Kick's official API).

`node test/kick.test.mjs` checks the routes with a fake Kick.

## Stream categories (Stream plugin)

`GET /stream/categories` gives the most watched categories of Twitch and Kick, so
that Glint finds one while it is typed. The daily cron reads them into R2
(`stream/categories.json`). Kick uses `KICK_CLIENT_SECRET` from above. Twitch
needs an app of its own with a secret (dev.twitch.tv, Register Your Application,
type "Confidential"), because Glint's own Twitch app has none:

    npx wrangler secret put TWITCH_CLIENT_ID
    npx wrangler secret put TWITCH_CLIENT_SECRET

Without them the Twitch list stays empty, and each Glint reads it once a day with
its own user's sign-in. `node test/categories.test.mjs` checks it with fakes.

## Locked plugins

A locked plugin is shown in Glint's marketplace to everyone but installs only
with a code. The files it installs are kept in the bucket
(`plugins/<id>/<file>`), and
`GET /plugin/<id>/<file>` hands one out only when the request's
`X-Plugin-Code` header is that plugin's code. The codes are one secret, one
`id=code` per line (or separated by commas), each code 6 characters or more. Use a
long random one.

    npx wrangler secret put PLUGIN_CODES        # for example: party=YOUR-CODE-HERE

(In the dashboard: Workers, glint-share, Settings, Variables and Secrets, add
a Secret named PLUGIN_CODES.) A value that is only the code, with no `id=`,
is the code of every locked plugin. A code is compared without spaces, quotes
or regard to case, and typing the whole `party=CODE` line in Glint works too.
When the secret is missing or holds no usable code for the plugin, the answer
is 503 ("The server has no code for this plugin yet") instead of 403. Ten wrong codes in ten minutes make a connection wait. Change
the secret to change a code: copies already installed keep working and are
asked for the new code at their next update.

The files are published with the publish key: `node tools/plugin-publish.js <id>`
in the repository (see plugins/README.md), which sends each one with
`PUT /plugin/<id>/<file>`. Test: `node test/plugin.test.mjs`.

Give publishing its own key, so the share links' upload key cannot change
plugin files:

    npx wrangler secret put PUBLISH_TOKEN       # a long random string, not the upload key

Once it is set, only that key publishes (the upload key gets 401). Without it
the upload key still publishes, as before. On the PC, set `GLINT_PUBLISH_KEY`
to the same value before `tools\plugin-release.ps1` (`GLINT_UPLOAD_KEY` is
still read when `GLINT_PUBLISH_KEY` is not set).

## Daily clean-up

The cron in `wrangler.toml` (`[triggers]`, 03:17 UTC) deletes once a day:
rate-limit counters older than 2 days (`r/`, `pl/`) and Kick sign-ins older than
an hour (`kick/`). Clips and publisher names are not touched. Test:
`node test/sweep.test.mjs`.

## Settings (`wrangler.toml`, `[vars]`)

- `EMBED_COLOR`: the embed's side bar, `#3B82F6` (blue).
- `MAX_MB`: most the bucket may hold, in MB.
- `EMBED_LINE`: where the "uploader · game" line goes. `description` puts it
  under the title. If Discord does not show it there, set `site_name`: Discord
  then shows it as a small grey line above the title.
- `PUBLIC_BASE` (optional): links use this address instead of the workers.dev
  one, if you add a custom domain to the Worker.

## Testing the embed

Discord caches each link's embed. After changing a setting and running
`npx wrangler deploy` again, paste the link with something new on the end,
such as `?v=2`, to see the new version.

## What matches Medal's embed and what does not

Matches: the colored side bar (blue here), the bold title, the "uploader ·
game" line, the large inline player with the clip's picture.

Does not: the two buttons under Medal's embed ("Follow on Medal", "Download for
PC"). Discord draws those only for its own partner apps; a web page cannot ask
for them. The share page itself has a Download button for people who open the
link in a browser.

## Limits worth knowing

- Discord may not play very large videos inline. Glint warns above 100 MB;
  trim or compress such clips first.
- Deleting a link (right-click → Delete from cloud) removes the video, but
  Discord may keep showing the picture in old messages for a while.
- An upload that Glint abandons (closed mid-upload) leaves parts that R2
  removes on its own after about a week.

## How it works

`src/index.js` is the Worker, with a few helpers in `src/shared.js`. The server's
part of the Music Jam plugin is not open source: in the public repository
`src/party.js` only answers 404. Everything else works without it.

Clips live under `c/<id>/` as
`video.mp4`, `thumb.jpg` and `meta.json`. Glint prepares an H.264/AAC MP4 with
the index at the front (copying H.264 clips as they are, encoding HEVC, AV1 or
VP9 ones), then uploads it in 16 MiB pieces through the Worker's multipart API,
so clips of any size fit under the Worker's 100 MB request limit.

`test/smoke.sh` checks the whole flow against `npx wrangler dev` (local, no
Cloudflare account needed):

    echo 'UPLOAD_TOKEN=test-key' > .dev.vars
    npx wrangler dev --port 8799 &
    bash test/smoke.sh http://127.0.0.1:8799 test-key some-video.mp4

## Publisher names

Before the first share, Glint asks for a publisher name (2 to 16 characters) and
claims it here with `POST /api/names`. A name has one holder per Worker: whoever
claimed it first, in any letter case. Glint keeps a random secret in its settings
as the proof, and an upload under a name is refused unless that secret matches.
Changing the name in Glint frees the old one. Names are stored in the bucket as
`n/<name>.json` (the name and a SHA-256 of the secret); delete that object to free
a name by hand.

## Cloud-only clips

After an upload Glint can delete the clip from the PC and keep it in the library
with a cloud tag. It checks first that the cloud copy is there and complete, and
the local file goes to the Recycle Bin. "Redownload" fetches `/v/<id>.mp4` back.
The cloud copy is the file that was shared (first audio track, at most 1080p 60
when it had to be converted), not always the original recording.
