# Glint plugins

A plugin is a folder of plain files that Glint loads from `%APPDATA%\Glint\plugins\<id>\`. Users get the official ones from **Tools → Plugins** in Glint.

```
plugins/
  index.json         the marketplace's list (generated when a plugin is published, never edited by hand)
  official/<id>/     one official plugin: plugin.json, its script, optional CSS, market.json
  builtin/<id>/      a part of Glint written as a plugin (see "Glint's own parts")
```

## plugin.json

```json
{
  "id": "stream",
  "name": "Stream",
  "version": "0.1.0",
  "description": "One or two sentences for the marketplace card.",
  "author": "Glint developers",
  "min_glint": "0.1.53",
  "ui": "stream.js",
  "css": "stream.css",
  "actions": [
    { "id": "toggle", "label": "Start / stop streaming", "process": "live",
      "started": "Stream started", "stopped": "Stream stopped" }
  ]
}
```

- `id` is the folder's name: lower-case letters, digits and dashes.
- `ui` is a script run in Glint's window each time it opens. `css` is optional.
- `actions` are what a keybind can carry. They are listed here, not in the script, because Glint's window (and every script in it) is gone while Glint sits in the tray. An action with a `process` starts or stops that process by itself; `started` and `stopped` are the overlay's words.
- `downloads` lists larger files the plugin needs but does not carry, such as a program or a model. See [Downloads](#downloads).
- `hosts` lists the web hosts the script may reach: `c.http({ method, url, headers, body })` makes an https request to one of them (`{ status, body }`, made by Glint's backend, redirects not followed) and `c.open(url)` opens a page on one of them in the user's browser. Any other address is refused.
- `api: true` asks for the local API (a port on 127.0.0.1 for a program of the plugin's own).
`market.json` beside it holds what only the marketplace card needs: `icon` (the `d` of one SVG path on a 24 x 24 grid) and `tag` (a short label such as "Preview").

### Licence

`plugin.json` has no field for a licence. The plugins in this repository are part of Glint and under its licence, the GNU General Public License, version 3 or later. Say the licence of your own plugin in a comment at the top of its script or in a `LICENSE` file beside it. It has to fit the GNU General Public License, version 3: see [CONTRIBUTING.md](../CONTRIBUTING.md#plugins).

### Music Jam

`index.json` also lists Music Jam (`party`), a separate plugin. Its source is not published, it is not in this repository or in `GlintSetup.exe`, and Glint's licence does not cover it. Glint downloads it from Glint's server once a code is entered (see [Plugins with a code](#plugins-with-a-code)). The files `src-tauri/src/rtc.rs`, `src-tauri/src/rtccmd.rs` and `server/share/src/party.js` only stand in for its parts here. [NOTICE](../NOTICE) has the details.

## The script

The script gets one argument, `Glint`, and registers what it adds:

```js
const { ctx, t, esc } = Glint;

Glint.register({
  defaults: { greeting: "Hello" },            // its settings' first values
  pages: [{                                   // pages under Tools
    id: "hello", title: "Hello", icon: '<svg viewBox="0 0 24 24">...</svg>',
    render: (c) => `<div class="page-head"><div><h1>${t("Hello")}</h1></div></div>
      <div class="section"><h2>${t("Greeting")}</h2>${c.row(t("Text"), "", c.text("greeting"))}</div>`,
    badge: (c) => "",                         // optional: a small label on its sidebar item
  }],
  settings: [{ title: "Hello", render: (c) => c.row(t("Text"), "", c.text("greeting")) }],  // sections in Settings, on the page Plugins. cat: "general", "look", "audio", "program" ... puts one on that page
  topbar: (c) => "",                          // markup for the top bar, made of Glint's own .btn buttons (e.g. "Streaming 1080p @ 60fps")
  actions: { toggle: (c) => c.render() },     // a keybind's action fired while the window is open
  onAct: (name, el, c) => {},                 // a click on an element with data-pact="name"
  onSave: (c) => {},                          // just before the settings are saved
  onProc: (status, c) => {},                  // one of its processes started or ended
  onDownload: (d, c) => {},                   // one of its downloads moved on: { id, phase, done, total, error }
  editor: {                                   // a section in the editor's side pane
    title: "Hello", tab: "overlays",          // tab: "clip" (the default), "color" or "overlays"
    render: (ed, c) => "",                    // its markup; `ed` is the open editor (below)
    onOpen: (ed, c) => {}, onSync: (ed, what, c) => {}, onClose: (ed, c) => {},
  },
  clipMenu: (clips, c) => [{ id: "hello", label: "Say hello", icon: "<svg>...</svg>" }],  // entries in a clip's right-click menu (Glint 0.1.56)
  onClipMenu: (id, clips, c) => {},           // one of them was picked, for these clips
  onDrop: (paths, point, c) => {},            // files dropped on Glint's window while one of its pages is open
  onAudio: (status, c) => {},                 // the sound it asked for changed state: { source, state, error } (Glint 0.1.60)
  onTick: (c) => {},                          // once a second while it holds the window open (Glint 0.1.60)
  busy: (c) => false,                        // true while something live must not be cut off by an update (Glint 0.1.64)
  start: (c) => {},                           // once, after everything is loaded
  lang: { ko: { "Hello": "안녕하세요" } },      // its texts in Glint's other languages
});
```

`ctx` (the `c` above):

| | |
|---|---|
| `c.s` | the plugin's own settings object. Saved inside Glint's settings file under `plugins.<id>`. |
| `c.row(name, hint, control)` | one settings row, as on Glint's own pages |
| `c.toggle(key)`, `c.select(key, [[value, label]], isNumber)`, `c.number(key, min, max)`, `c.text(key, { placeholder, password, width })` | controls bound to one of its settings. They save by themselves. |
| `c.save()`, `c.render()`, `c.chrome()` (top bar and sidebar only), `c.go(page)`, `c.flash(text, bad)`, `c.fail(error)` | save the settings, redraw, open a page, show a message |
| `c.glint` | Glint's own state, to read: `settings`, `status`, `monitors`, `hardware`, `version` |
| `c.proc.start(name, args, { audio, quiet, tool, program, out })`, `c.proc.stop(name)`, `c.proc.status(name)` | a process of the plugin: Glint's ffmpeg with the plugin's arguments, or (`tool`) a program from its downloads |
| `c.proc.run(name, args, { tool, program, out, onTick })` | start a process that does one job and wait for it: its last status (`code` 0 = it finished its work) |
| `c.dl.state()`, `c.dl.get(id)`, `c.dl.cancel(id)`, `c.dl.remove(id)` | the plugin's downloads: `[{ id, name, size, installed, busy }]`, fetch one, stop it, delete it |
| `c.work.read(name)`, `c.work.clear()` | a text file one of its processes wrote into the plugin's scratch folder (`{work}` in the arguments); empty that folder |
| `c.saveText(name, text)` | a save dialog for a text the plugin made (.srt, .vtt, .txt, .csv or .json): the path, or null when cancelled |
| `c.editor()` | the open editor (below), or null |
| `c.saveNow()`, `c.confirm({ title, text, ok, cancel })` | save and wait until the backend has the settings; Glint's own question: `"yes"`, `"no"`, or `null` when closed unanswered |
| `c.invoke(command, args)` | any of Glint's backend commands |
| `c.windows()`, `c.copy(text)` | the open windows, `[{ hwnd, title, exe, minimized }]`; put text on the clipboard |
| `c.clips.list()`, `c.clips.get(id)`, `c.clips.open(id)`, `c.clips.export(id, opts)` | (Glint 0.1.56) the library's clips, `{ id, title, path, width, height, duration, fps, game, folder, draft }`; open one in the editor; make a new clip from one with the editor's export (`opts` are the editor's export options), which resolves to the new clip and shows in the renders list while it runs |
| `c.media.now(have)`, `c.media.apps()` | (Glint 0.1.60) what is playing on this PC: `{ found, title, artist, album, app, exe, playing, source, pos_ms, dur_ms, art_key, art }` (`pos_ms` of `dur_ms` is where the track is, both 0 when the player does not say; `art` is the cover as a data URL, left out when you pass the `art_key` you already have); the programs that play sound right now, `[{ exe, name }]` |
| `c.audio.start(source, onChunk)`, `c.audio.keep()`, `c.audio.stop()` | (Glint 0.1.60) the live sound of one program (`"spotify.exe"`) or of everything but Glint (`"all"`). See [Live sound](#live-sound) |
| `c.keepOpen(on)` | (Glint 0.1.60) while on, the X button hides the window instead of closing the page, and `onTick` runs every second. The window is held until every plugin that asked for it has let go |
| `c.files.keep(path)`, `c.files.drop(path)`, `c.fileSrc(path)` | keep Glint's own copy of a picture the user gave the plugin (PNG, JPEG, GIF, WebP or BMP, up to 64 MB): `{ path, name, size }`; delete that copy; the address to show a local file from |

Use Glint's own markup (`page-head`, `section`, `row`, `btn`, `note`, `field`) and its CSS variables so a plugin's page looks like the rest of the program and follows the user's theme.

### Processes

`c.proc.start("live", args, { audio: true })` runs Glint's ffmpeg with `args`. It ends with Glint, its last messages come back in `status.log`, and an address in the arguments is never logged in full. `quiet: true` is for a short question to ffmpeg (its list of cameras, say): its end shows no message. With `audio: true` Glint writes its live desktop and microphone sound to the process's stdin as 16-bit stereo, and `{audio_rate}` in the arguments becomes its sample rate:

```
-f s16le -ar {audio_rate} -ac 2 -i pipe:0
```

`status.code` is the exit code once a process has ended by itself, and `status.error` stays empty when that is 0.

In the arguments, `{work}` is the plugin's own scratch folder (made when first used) and `{dl:<id>}` is one of its downloads: the file, or its folder when it was unzipped. For a downloaded program both are given in their short 8.3 form when the path has letters outside ASCII (a user named José), because many command line programs cannot open such a path.

`out: "result.json"` (Glint 0.1.56) keeps what a process prints: its stdout becomes that file in the scratch folder and everything it says on stderr becomes `result.json.log` beside it, both read with `c.work.read(name)`. Without it only the last 40 lines of stderr are kept, in `status.log`.

For a keybind to start a process while the window is closed, save the arguments in the plugin's settings from `onSave`:

```js
onSave: (c) => { c.s.procs = { live: { args: buildArgs(c), audio: true } }; }
```

### Downloads

A plugin's own files are small text files. Anything larger (a program, a model) is a download, listed in `plugin.json`:

```json
"downloads": [
  { "id": "sherpa", "name": "Speech engine", "url": "https://github.com/.../sherpa-onnx-v2.0.2-win-x64-shared-MT-Release-no-tts.tar.bz2",
    "sha256": "...", "size": 26896305, "unzip": true, "run": "sherpa-onnx-offline.exe", "run_also": ["sherpa-onnx-vad.exe"],
    "only": ["bin/sherpa-onnx-offline.exe", "bin/sherpa-onnx-vad.exe", "bin/onnxruntime.dll"] },
  { "id": "vad", "name": "Voice detector", "url": "https://.../silero_vad.onnx", "sha256": "...", "size": 643854 }
]
```

- Nothing is fetched until the script calls `c.dl.get(id)`, so say in the plugin's own page what will be downloaded and how large it is before the button that does it.
- `url` must be https and should name one exact file (a release tag, a commit), never "latest": Glint keeps the file only if its `size` and `sha256` match, and deletes it otherwise. An official plugin's `plugin.json` is itself checked against the marketplace's list, so these sums cannot be swapped on the way.
- `unzip: true` unpacks an archive into the download's folder: a zip, or (Glint 0.1.56) a `.tar.bz2`, which Glint unpacks itself because Windows 10's tar.exe cannot. For a `.tar.bz2`, `only` lists the files to keep, each the end of its path inside the archive; everything else is skipped.
- `run` names a program inside it (found up to three folders down): `c.proc.start(name, args, { tool: "<id>" })` runs that program instead of ffmpeg. `run_also` (Glint 0.1.56) names more programs of the same download; `{ tool: "<id>", program: "other.exe" }` runs one of them.
- Downloads live in `%APPDATA%\Glint\plugin-files\<id>\dl\`, outside the plugin's folder, so an update of the plugin keeps them. Removing the plugin deletes them.

### The editor

A plugin with `editor` gets a section in the editor's side pane whenever a clip or project is open there. `render(ed, c)` returns its markup (Glint's own `btn`, `field`, `check`, `e-sliders`, `small`, `progress`); a click on an element with `data-pact` goes to `onAct`. Call `ed.redraw()` to draw it again. `ed`:

| | |
|---|---|
| `ed.clip` | `{ id, title, path, width, height, duration, virtual }` |
| `ed.model` | the edit model (`ui/editmodel.js`), to read |
| `ed.change(fn)` | one undo step: `fn(model)` changes the model, the timeline and the picture follow |
| `ed.time()`, `ed.seek(sec)` | the playhead, in timeline seconds |
| `ed.footage()` | what the main row shows, in order: `[{ at, len, speed, path, from, tracks, missing }]` (timeline seconds `at` .. `at + len` show the file `path` from its second `from`) |
| `ed.removedAt(sec)`, `ed.outRange(from, to)` | whether a timeline second is cut out; a timeline range in seconds of the finished clip |
| `ed.picture()`, `ed.textWidth(text, size)` | the result's size in pixels; a line's width as a fraction of the picture's width |
| `ed.texts(tag)`, `ed.select(id)` | the text items on the picture that carry `tag`; select an item |
| `ed.export(extra)`, `ed.exporting` | (Glint 0.1.56) the editor's own Export, with `extra` added to its options: `{ fps_cap, max_kbps, label }` (at most this many frames a second, at most this many kbit/s, and the word in the new clip's name); whether an export is running |

`ed.textWidth(text, size, { width, height })` measures on a picture of another size, for a change that also changes the picture's shape.

The picture's shape is the model's `canvas` (`ui/canvas.js`): `null` for the clip's own, else `{ width, height, background: "blur" | "black" | "#rrggbb", pieces: [{ id, sx, sy, sw, sh, x, y, w, h }] }`, where each piece shows a box of the clip's picture (`s*`, fractions of it) in a box of the canvas. The Vertical plugin sets it inside `ed.change`.

Things on the picture are the model's `overlays`. A text item is `{ id, kind: "text", from, to, x, y, text, color, size, outline }` with positions and sizes as fractions of the picture; `align: "center"` makes `x` the middle of its lines and `align: "right"` their right edge (left is the default), and `tag` (the plugin's id) marks the items a plugin made so it can find them again. Items added this way are on the timeline, can be moved and retyped by the user, and are part of the export like any other.

### Live streams

A stream made of one ffmpeg ends whenever its capture does, and a screen capture ends every time a game enters or leaves exclusive fullscreen. `c.proc.live("live", spec)` keeps the two apart: one ffmpeg makes the picture, and Glint itself holds a connection to every platform.

- `spec.outs`: `[{ id, server, key, pid, width, height, kbps, again, args }]`, the places to send to. `pid` is the feed's video stream it gets (256 is the first). Glint connects with RTMP or RTMPS. For any other address it runs an ffmpeg with `args` instead (`{video}`, `{audio_rate}`, `{offset}`). In an update, `{ id, keep: true }` leaves a place as it is, and another number in `again` starts one again that gave up.
- `spec.retry_secs` (300; 0: no end), `spec.fixed_rate`, `spec.drop_sounds`: how long a broken connection is tried again, no lower bitrate on a slow line, and a sound for both.
- `spec.stand_in`: a second `feed` without captures, cameras or the graphics card, shown for as long as the real one fails while live.
- `spec.spare_feed` and `spec.spare_source`: a second `feed` with its `source`, taken for the rest of the run when the first one fails twice.
- `spec.on_cpu`: for each graphics card's encoder in `feed`, `{ encoder: "nvenc" | "amf" | "qsv", from, to, width, height, fps }`: `from` is its part of the arguments, word for word and in one piece, and `to` does the same on the processor. Glint puts it there when the encoder fails, and goes back when a test of `from` passes. `live.on_cpu` in the status names the encoder meanwhile.
- `spec.feed`: the feeder, which captures and encodes the picture and writes MPEG-TS to `pipe:1`. Glint starts a new one whenever it ends, hangs or has to change, and it takes over with its first keyframe. `{kbps@256:6000}` is a bitrate Glint may lower while the internet is slow, `256` being the stream id of the picture it belongs to (257 for the vertical one); each picture is lowered for itself. `{kbps:6000}`, without an id, follows whichever is lower. `{source}` in its filter graph is the capture, as frames the encoder takes (leave it out of a picture that does not show it: ffmpeg gives nothing while one goes unused); `{t0}` is the stream's start in microseconds, for a `setpts` that follows `(RTCTIME-{t0})/(TB*1000000)`, which keeps picture and sound in step over any number of feeders. Take the capture's own steps and read the clock from the pictures that waited least, as `STAMP` in `builtin/recording/recording.js` does: a page or a video in the scene holds pictures up, they leave the graph together, and those with the same time are dropped. The first picture waits while its encoder opens, so it would stand still for that time: move it to just before the second one with ffmpeg's `setts` bitstream filter, as `firstPictureOnTime` in `builtin/recording/recording.js` does.
- `spec.source`: `{ kind: "monitor" | "game" | "window", monitor, hwnd, exe, title, fps, cursor, width, height, encoder, raw }`. `game` is the game Glint sees: its window, its screen while it is in exclusive fullscreen, a black picture while it is minimized or gone. `raw: true` asks for plain BGRA frames, for a filter graph of the plugin's own.
- `spec.audio`: `{ desktop: { on, gain, device }, mic: { on, gain, device }, game: { on, gain }, apps: [{ exe, on, gain }] }`. Glint mixes these from captures of its own. `game` and `apps` are single programs' sound; `desktop` is everything a device plays, which includes them. `muted: true` on any of them, and `closed: true` on `mic` (push to talk with its key up), are silence while the device stays open.

`c.proc.update("live", { audio })` changes the sound at once while live, or with `at` (what a keybind's action got) from the moment the key was pressed; `{ source }` or `{ feed }` take effect with a new feeder. `c.proc.status` and `onProc` carry `live: { state: "starting" | "live" | "recovering", note, restarts, reconnects, showing, percent, stand_in, fps, frames, missing, outs }`. `outs[id]` is `{ state: "starting" | "live" | "reconnecting" | "failed", code, note, started, lost_at, next_at, kbps, slow, dropped, drops }`, times in Unix milliseconds. `spec.session` (any small object without keys) is kept for as long as the stream runs. After a crash or a restart `c.proc.left()` gives it back as `{ began, seen, ago, closed, by_itself, session }`, until the plugin goes live again or calls `c.proc.forget()`. `c.proc.restart(pc)` restarts Glint or the PC in the middle of it. Only `c.proc.stop` tells the platforms that the stream is over; when Glint closes or restarts they take it for a drop. `c.windows()` lists the open windows for a picker.

For the keybind, save the stream as `c.s.procs = { live: { live: spec } }`.

## Glint's own parts (built in)

`plugins/builtin/<id>/` holds parts of Glint written on this same API and carried inside the program
(`BUILTIN` in src-tauri/src/plugins.rs): always loaded first and always on, never listed in the
marketplace, updated, switched off or removed. Their pages sit in the sidebar with Glint's own tools.
They change with a Glint release, not on their own.

- `recording` (2.5): the Recording page. Scenes, sources, the mixer with filters and monitoring, its
  own recording, and the top bar's Record button and keybinds. It gives `window.GlintStudio`; the
  Stream plugin (0.11.0) calls `GlintStudio.join({...})` with what going live adds, and the one run
  (owned by `recording`) sends to every site while it records or not.

## Trying a plugin without publishing it

- **In Glint:** copy the plugin's folder to `%APPDATA%\Glint\plugins\<id>\` and restart Glint. The Plugins page lists it under "Installed by hand".

## Publishing an official plugin

Official plugins are published by the Glint maintainer. Glint reads the list and the files from `main` of this repository, and installed copies are offered "Update to x.y.z". To suggest a plugin or a change, open an issue or a pull request ([CONTRIBUTING.md](../CONTRIBUTING.md)).

Glint installs a plugin only if every downloaded file matches the size and SHA-256 in `plugins/index.json`, so a plugin changed without updating the list fails to install instead of installing something unlisted. GitHub can take a few minutes to serve a new list and new files together; an install in that window says to try again shortly.

## Updates

Glint installs a newer version of a marketplace plugin by itself, shortly after it starts and every 6 hours, unless the user switched "Update plugins automatically" off on the Plugins page. The files are checked against the list like a first install, and a failed or mismatched download leaves the old version in place. A plugin is never replaced while it is busy: one of its processes is running, a plugin holds the window open with `c.keepOpen(true)`, or its `busy` hook returns true. Use `busy` for anything live that is not one of those, such as a download or a connection that a restart would drop. The window that is open keeps the old script; the new files load the next time the window opens.

## Plugins with a code

A plugin with `"locked": true` in `index.json` is listed in the marketplace like any other, with a "Needs a code" mark and an "Enter code" button in place of Install. Glint does not download it from this repository: its files come from the share server (`https://clips.glintclip.com/plugin/<id>/<file>`), which hands one out only to a request that carries the plugin's code. Each file is still checked against the SHA-256 in `plugins/index.json`. The code a copy was installed with is kept in its receipt, so updates do not ask again unless the code was changed.

The codes are a secret held by the share server; they are never in this repository.

## What is playing

`c.media.now()` (Glint 0.1.60) is the track Windows knows about: Spotify, a browser tab (YouTube Music and any site that fills in its media session), Media Player and most music players. Players that tell Windows nothing (VLC, foobar2000, Winamp, MusicBee, AIMP) are read from their window title (`source: "window"`). `exe` is the player's program file in lower case, or `""` when Glint cannot tell. Glint asks Windows once a second while a plugin keeps asking and stops 15 seconds after the last question, so ask every second or two while you show it and not at all otherwise.

## Live sound

`c.audio.start(source, onChunk)` (Glint 0.1.60) sends your script the sound a program is playing, as it plays: `onChunk` gets `Int16Array` pieces of about 40 ms, 48 kHz stereo, and nothing while the source is silent. `source` is a program's file name (that program and everything it started) or `"all"` (everything this PC plays except Glint itself). It needs Windows 10 version 2004 or newer.

This is the user's sound, so the rules are strict:

- It reaches your `onChunk` and nothing else. Glint never writes it to a file or into the replay buffer. Do not save it either.
- Ask for it only while something needs it, and stop it (`c.audio.stop()`) the moment nothing does. Say on your page, and in the top bar while it runs, that sound is being shared and with whom.
- Call `c.audio.keep()` every few seconds. Without it for 20 seconds the sound stops by itself; it also stops when the page is loaded again or the window is gone. While it runs the tray icon's tip says so.
- `onAudio(status, c)` tells you when its state changes: `"waiting"` (the program is not running), `"capturing"`, `"failed"` (with `error`), `"stopped"`.

A plugin with live connections in the page (Music Jam's WebRTC links) calls `c.keepOpen(true)` while they are up: the X button then hides the window instead of destroying the page, so they carry on from the tray. A hidden page's own timers are slowed down, so use `onTick` as the clock for anything that must keep its pace. Call `c.keepOpen(false)` as soon as nothing needs the page. With "close to tray" off, X still quits Glint.

On Linux the window (WebKitGTK) has no `RTCPeerConnection`. `c.rtc.peer({ iceServers })` (Glint newer than 0.1.70, null where the page has WebRTC) gives an object shaped like one, as far as Music Jam uses it: audio is the plugin's sound tap, sent by Glint, and a listener's sound is played by Glint (the `track` event carries `player`, an `<audio>` stand-in with `volume`, `muted`, `play()` and `pause()`). Offers and answers come back complete (not trickled). See `PlugRtcPeer` in `ui/plugins.js`.

## Cameras

Glint's window never shows the browser's own "wants to use your cameras" prompt. A plugin that opens a camera in the window (`navigator.mediaDevices.getUserMedia`) asks first with `c.confirm`, saves the answer as `camera_access` (`"allow"` or `"deny"`) in its settings with `c.saveNow()`, and only then opens the camera. Glint's backend answers the window's camera request from that setting: allowed when an installed plugin that is switched on has `camera_access: "allow"`, refused otherwise. The microphone is always refused.

## Key and mouse overlay

`c.invoke("inputview_start", { plugin: c.id, spec })` (Glint 2.3.0, Windows) opens an overlay window that shows a web page fed with the user's key presses and mouse buttons, the way the Keystrokes plugin does. The window is see-through, stays on top, never takes the keyboard and lets every click through to what is under it.

`spec` is `{ url, keys, buttons, moves, wheel, x, y, width, height, zoom, opacity }`. `url` is an https page on a host from your manifest's `hosts`. `keys` are Windows virtual-key codes, `buttons` are 1 (left) to 5, `moves` and `wheel` say whether the page gets mouse movement and the wheel. Glint adds `ws=127.0.0.1:<port>` and `wsauth=<token>` to the page's query: the page opens that WebSocket, sends `{"type":"auth","token":…}` and then gets `key_pressed`, `key_released` (`rawcode`), `mouse_pressed`, `mouse_released` (`button`), `mouse_moved` (`dx`, `dy`) and `mouse_wheel` (`rotation`), the protocol of girlglock's input overlay.

These are the user's key presses, so the rules are strict:

- Glint reads and sends only the keys and buttons in `spec`. List what the page draws and nothing more, so that a password typed with other keys never leaves Glint.
- The feed is on this PC only (127.0.0.1), wants this run's token, and answers only a page from the overlay's own address. The page cannot leave its host, open windows, or use the camera, microphone or anything else that asks for permission.
- Say on your page what is shown and that it lands in desktop clips and streams.

`inputview_stop`, `inputview_status` (`{ on, plugin, connected, editing, x, y, width, height }`) and `inputview_edit({ on })` (a normal window frame to move and size it with, then back) complete it. To bring the overlay back when Glint starts, keep `inputview: { on, spec }` in your settings: Glint reads it at start. Switching the plugin off or uninstalling it closes the overlay.

`node tools/keystrokes-test.js` checks the Keystrokes plugin's link reading, and `ONLY=keystrokes node tools/plugins-test.js` its page.
