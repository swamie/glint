# Building Glint

For whoever builds or changes Glint. Everything here works with this repository alone, except where it says that only the maintainer can do it. How to send a change is in [CONTRIBUTING.md](../CONTRIBUTING.md), how to report a security hole in [SECURITY.md](../SECURITY.md), and what each setting does in [guide.md](guide.md).

- [What you need](#what-you-need)
- [Build](#build)
- [The window without Windows](#the-window-without-windows)
- [Tests](#tests)
- [Layout](#layout)
- [Release](#release)
- [Signing](#signing)
- [Releasing a plugin](#releasing-a-plugin)

## What you need

| For | You need |
| --- | --- |
| Building Glint on Windows 10 or 11, 64 bit | Git, and [Rust](https://rustup.rs) with the GNU toolchain. The releases use Rust 1.100.1 |
| | MinGW-w64's `gcc` on `PATH`, for the parts written in C and for the icon. From [MSYS2](https://www.msys2.org): `pacman -S mingw-w64-x86_64-gcc`, then add `C:\msys64\mingw64\bin` to `PATH` |
| Running it | The WebView2 runtime (part of Windows 11), and FFmpeg 8.0 or newer on `PATH` or beside `Glint.exe` |
| Checking the code on Linux | Rust with `rustup target add x86_64-pc-windows-gnu`, and the package `gcc-mingw-w64-x86-64` |
| The window in a browser | Node 22 or newer |
| The tests | Linux with bash, git, Node 22 or newer, python3, and ffmpeg with libvpx-vp9 and libopus. The `preview` group also needs Rust |

No account, key or password is needed for any of this. The crates come from crates.io and the test tools from npm.

## Build

```
rustup toolchain install 1.100.1-x86_64-pc-windows-gnu --profile minimal
rustup override set 1.100.1-x86_64-pc-windows-gnu
cd src-tauri
cargo build --release
```

The first build takes a while. The UI in `ui/` is embedded at compile time, so there is no separate step for it. The results in `src-tauri\target\release`:

- `glint.exe` and `WebView2Loader.dll`, which must stay together
- `glint-setup.exe`, the installer

The Microsoft toolchain (MSVC) is not used and not tested: the release script copies `WebView2Loader.dll` out of a GNU build.

`.\release.ps1 -NoPublish -FreshSetup` builds the same files as a release into `dist\release`: `GlintSetup.exe`, `Glint-windows-x64.zip` and their checksums. Without `-FreshSetup` it may download the last official `GlintSetup.exe` instead of building one. Two builds of the same source are not the same byte for byte: the ZIP holds the time of its files.

Without Windows, `cargo check --locked --target x86_64-pc-windows-gnu --bins --tests` in `src-tauri` finds most mistakes.

### Your build beside an installed Glint

A build of yours is the real Glint in every way. It uses the same settings and clip list, only one of the two can run at a time, and it replaces itself with the official release as soon as there is a newer one. To keep them apart, set these before you build:

```
$env:GLINT_BUILD_TAG = "-dev.me"                          # shown after the version. Such a build never updates itself
$env:TAURI_CONFIG = '{"identifier":"app.glint.me"}'       # its own window data and its own "is it running" check
```

and this before you start it:

```
$env:GLINT_DATA_DIR = "C:\glint-dev"                      # its own settings, clip list, log and temporary files
```

| Variable | What it does |
| --- | --- |
| `GLINT_BUILD_TAG` | Read while building. `release.ps1` sets it itself: empty, or what `-DevTag` says |
| `TAURI_CONFIG` | Read while building. Changes to `tauri.conf.json`, as JSON |
| `GLINT_DATA_DIR` | Where Glint keeps its data. Most self-tests refuse to run without it |
| `GLINT_DEBUG_KEYS` | Writes every key press to the log. Never send such a log to anybody |
| `GLINT_SIGN_KEY` | Path of the signing key, if it is not in its usual place ([Signing](#signing)) |
| `GLINT_PUBLIC_REPO` | Another repository for `tools/release-check.sh` |
| `GLINT_LINUX`, `GLINT_CHECK_LINUX` | The parked Linux release ([Linux](#linux-parked)) |

If you give a changed Glint to other people, it needs another name and logo ([NOTICE](../NOTICE)), and these have to point to places of your own:

| What | Where |
| --- | --- |
| Updates | `REPO` in `src-tauri/src/update.rs`, and `src-tauri/src/setup.rs` for the installer |
| The plugin list | `REGISTRY` in `src-tauri/src/plugins.rs`, and `LOCKED` for plugins with a code |
| Polls | `ADDRESS_URL` in `src-tauri/src/polls.rs` (the server is in `server/polls`) |
| Bug reports and sign-ins | `REPORT_URL` in `src-tauri/src/bugreport.rs`, and the share server's address (the server is in `server/share`, without Music Jam's part) |
| The keys that updates are signed with | `src-tauri/src/signing_keys.rs` |
| The identifier | `src-tauri/tauri.conf.json` |

## The window without Windows

`ui/` is plain HTML, CSS and JavaScript. In a browser `ui/mock.js` stands in for the backend, with made-up clips and settings:

```
node tools/serve.js "$PWD"
```

Then open http://localhost:4173/ui/index.html. The port is fixed, so only one copy can run at a time. Recording, exports and everything else that needs the backend only pretend to work there.

## Tests

`tools/test-all.sh` runs every test that needs no Windows. Once, before the first run:

```
npm ci --prefix tools
npx --prefix tools playwright install --with-deps chromium
```

```
tools/test-all.sh                          everything
tools/test-all.sh server node contract     only these groups. They need no browser
tools/test-all.sh --list                   the groups and what is in them
```

`tools/known-failures.txt` lists the tests that are known to fail or need something special, with the reason. The plugin Music Jam and its tests are not public ([plugins/README.md](../plugins/README.md#music-jam)), so its tests are skipped. The same groups run on every pull request (`.github/workflows/ci.yml`). `build.yml` also builds Glint and runs the unit tests on Windows, and runs `tools/public-check.js`.

For a change in Rust, on Windows: `cargo test --bin glint` in `src-tauri`, and the same with `--features store` for the Microsoft Store version.

`node tools/public-check.js` looks through the files for keys, private files, workflow jobs that would run on somebody's own PC, and official plugins that differ from `plugins/index.json`. It names the file and line, never the key it found.

`node tools/verify/buffer/check.js --quick` and `node tools/verify/library/check.js --quick` check the models of the replay buffer and of the clip library. They need Java. See `.claude/skills/`.

### Self-tests

`tools/selftest.ps1 -Exe <glint.exe>` runs the self-tests that need no screen or sound card. In a fork, `gh workflow run windows.yml --ref <branch> -f run=test` runs them and the unit tests on GitHub's machines. On a PC, all of these run without any window:

```
glint.exe --hotkey-test report.json
glint.exe --bench report.json --height 1080 --fps 120 --secs 20 --clip 15
glint.exe --folders-test report.txt
glint.exe --buffer-test report.txt
glint.exe --capmode-test report.txt
glint.exe --monprev-test report.txt
glint.exe --speed-test report.txt
powershell -File tools\e2e.ps1 -Exe glint.exe
glint.exe --audio-test report.txt
glint.exe --websrc-test report.txt
glint.exe --blur-test in.mp4 out.mp4 report.txt
```

`--hotkey-test` injects `F13` combinations and checks binding resolution. `--bench` runs the real recorder, reports CPU, RAM, GPU encoder load and delivered frame rate, then saves a clip and verifies it with `ffprobe`; `--bitrate 50` sets a fixed rate and `--buffer ram|mixed|disk` (with `--ram-secs N`) chooses where the buffer lives. `--buffer-test` feeds the video and audio rings made-up data on a made-up clock and checks that clips cut across RAM and disk are byte-exact, that files are deleted as the buffer moves on, and that an unwritable folder falls back to RAM. `--folders-test` moves, renames and deletes library folders on scratch files, breaks the clip list in every way that could lose a clip (`cliplisttest.rs`), and refuses to run unless `GLINT_DATA_DIR` is set. `--capmode-test` checks the GAME / DESKTOP mode on made-up window lists and made-up audio (game detection, the capture arguments, waiting for a game, the tracks of a game-mode clip); it captures nothing. `--audio-test` lists the audio devices and checks how a device is chosen by name; it records nothing. `tools\e2e.ps1` is the editor's end-to-end test: `tools/e2e-scenarios.js` plays edits (split, remove, trim and restore, move, gaps, speed, a tail, an old project) through the real edit model under node and writes what each must export; `glint.exe --e2e-test` then exports every one and checks the length, which second of the source is on screen at sample times, and where the sound is heard. Glint itself never starts node. `--websrc-test` opens pages of a small local server in the windows of a Browser source and of Keystrokes and in a frame of a plain window, and checks that none of them can read a file through `asset.localhost`, that the pages load, and that a Browser source is still captured; its small windows open off the screen. It then shows an outside page in a frame of a page at the address of Glint's own, once with Tauri's asset handler (the outside page must get files there, or the test would notice nothing) and once with Glint's (`assets.rs`), and lists the headers of every kind of request that arrived. `--blur-test` renders one file through the Blur wrapper. `node tools/replace-test.js` checks "Replace the original clip" in the preview (the first-use question, the expected length sent, a failed check keeping both clips); the backend half (`replace_clips` refusing a tiny, unreadable or short export, and a path collision) is in `--folders-test`. `node tools/editmodel-fuzz.js [runs]` plays random edits (split, trim, move, gaps, speed, speed curves, undo) through the edit model and checks after every step that the model is still in one piece. Set `GLINT_DATA_DIR` to keep test output out of your real library.

### The rain test

What is really in each sound track, on a real PC. A made-up game, chat program and browser (`glint.exe` under other names) each play a soft rain of their own, and `rain.rs` finds every rain again in the tracks of clips and recordings, also under music or a call. **It can be heard, opens windows and opens the microphone, so ask whoever uses the PC first.** It never runs unless it is named:

- `tools/selftest.ps1 -Only rain`: 6 minutes, every case. `-Only rain-front`: a minute, only a full-screen app in front of the game.
- `-Only rain-long`: 16 minutes, what 1, 3 and 5 tracks cost and whether they stay together.
- the app test's step 18: the Record button.

The rules themselves (which tracks, their order, the Mix) are in `tracks.rs`, and `tools/audio-layout.json` lists every case for it and for the Recording page.

### The app test

`tools/app-test.ps1` uses the real window on your own Windows PC, for about 5 minutes. It opens windows and records the screen for a few seconds, which is deleted unseen. The build it tests needs an identifier of its own:

```
$env:TAURI_CONFIG = '{"identifier":"app.glint.apptest"}'
cargo build --release --bin glint                                (in src-tauri)
.\tools\app-test.ps1 -Exe src-tauri\target\release\glint.exe -Ff <folder with ffmpeg.exe> -Work C:\glint-app-test
```

`tools/app-test.js` makes a small library with ffmpeg, starts Glint with it, and drives the page over the DevTools protocol: library, viewer, editor and export, library window, closing with an unsaved edit, the screenshot editor (speed, saving, a crash in the middle of an edit), reading text, the corner preview, Recording page, replay buffer, exit. Each result is a PASS or FAIL line, and `-Only 4,5` runs only those steps. The log also holds three pictures of the window (the lines `JPEG <name>`, base64 to join). `tools/app-test.ps1` keeps the Glint you use out of it: the test build has an identifier of its own (the single instance lock and the WebView2 folder are named after it), its data, clips and temporary files are in the `-Work` folder, and your data folders, clips, autostart, shortcuts, associations and running Glint are compared before and after. It refuses an exe with the real identifier. It sends no clicks to the desktop, only to the page, and one key that no keyboard has (F14), for the screenshot of the corner preview. Nothing goes to the Recycle Bin or the clipboard. The replay buffer records the real screen for a few seconds, which is deleted unseen.

The `INFO memory` lines give the private working set of the window (each WebView2 process) and of Glint: 30 s after the library opened, 30 s after three clips were edited and closed, and then at rest. They have no limit. Run the test on two versions to compare them.

### Microsoft Store

`.\store\package.ps1` builds the Store version (`--features store`) into `dist\store\Glint-<version>-x64.msix`, with ffmpeg inside. That version never updates itself or downloads ffmpeg, and starts with Windows through a startup task (`store.rs`). Blur and plugins work as usual. `.\store\test-package.ps1` installs the package on your PC (which needs Developer Mode on), runs `Glint.exe --store-test` inside it and removes it again. A Glint or Blur that is already there is left as it was. `.\store\certify.ps1` runs Microsoft's certification kit. `node tools/store-ui-test.js` checks the UI in the preview. With `-Local` the package is only for trying. Without it, the package says that its source is under the tag of its version in swamie/glint, so only a package of a published release may be passed on. The listing and the steps to submit it are in `store/listing.md`. No script submits anything. Microsoft signs the package itself.

## Layout

```
src-tauri/src/
  recorder.rs   ffmpeg supervisor, MPEG-TS parser, replay ring (RAM and disk), snapshots
  spill.rs      the buffer's temporary files
  audio.rs      loopback + mic capture into wall-clock-anchored rings
  clip.rs       mux a snapshot to MP4; lossless trim
  hotkeys.rs    low-level keyboard hook and binding resolution
  library.rs    clip index, ffprobe, thumbnails
  blur.rs       blur-cli wrapper
  sound.rs      synthesised clip sounds
  denoise.rs    microphone noise suppression (RNNoise)
  games.rs      game detection, game list, icons
  gif.rs        export a clip as a GIF (palette filters, size limit)
  upscale.rs    upscale a clip for YouTube (nearest neighbour or Lanczos, hardware encoders)
  rules.rs      render rules: a chain of steps (color, Blur, upscale, compress, GIF, copy) as one job
  editor.rs     per-track audio, waveforms and film strip for the editor; export
  jobs.rs       background render queue
  plugins.rs    plugins: the marketplace, installing with checksums, what is installed, a plugin's processes and keybind actions
  import.rs     import from other clipping software
  rtc.rs        stands in for Music Jam's connections, which are not open source. Only the parked Linux version uses it
  lang.rs       the backend's own texts (notifications, tray) in other languages
  update.rs     update check and download from GitHub releases
  signed.rs     checks the signature of an update and of the plugin list; signing_keys.rs holds the public keys
  vername.rs    the names players see for the version numbers (ui/versions.js), relname.rs the name of a release on GitHub
  trial.rs      swaps the files of an update, and puts the old ones back when the new version keeps crashing
  setup.rs      GlintSetup.exe, the one-time installer (a second program in the same crate)
                setup_ui.rs its windows, setup_lang.rs its languages (en, ko, el), setup_defender.rs the optional Defender exclusion
  core.rs       shared state, settings application, status
  app.rs        Tauri window, tray, UI commands
  bench.rs      headless benchmark     keys.rs  hotkey self-test
plugins/        index.json (the marketplace's list, made by tools/plugin-index.js), official/ (the official plugins), builtin/ (the Record page), README.md (how to write one)
tools/          test-all.sh (every test that needs no Windows), i18n-check.js (translation coverage), serve.js (serve ui/ to a browser; mock.js stands in for the backend)
ui/             index.html, style.css, app.js (library), settings.js, keybinds.js, editor.js/.css (viewer, player, editor),
                editmodel.js (the edit model), timeline.js/.css, jobs.js/.css (renders button), importer.js/.css,
                blurpage.js/.css (Blur settings and live preview), themes.js, i18n.js and lang/ (translations),
                mock.js (browser preview only)
```

## Release

Releases are made by Glint's maintainer. This part says what a release is and what installed copies rely on.

`main` gets one commit with each release of Glint, and the tag of the release, `v` and the real version number, is on that commit. A plugin released in between gets a small commit of its own. From v2.7.7 on a tag holds the source of its version. Older tags hold none. How a pull request gets in is in [CONTRIBUTING.md](../CONTRIBUTING.md#how-it-gets-in).

Installed copies read these places, so they must stay as they are:

- the repository's name, `swamie/glint`, and the release that is marked as latest
- `Glint-windows-x64.zip` and `Glint-windows-x64.zip.sha256` on it, and `GlintSetup.exe` for new installs
- `plugins/` and `server/polls/address.txt` on `main`

Because of the last point, `main` is live: a change to an official plugin without a new `plugins/index.json` would stop that plugin from installing and updating for everyone.

### Version numbers and names

A release has two version numbers.
- The real number (2.7.2) is in Cargo.toml, the tag, the updater, the Store and `min_glint`. Installed copies take only a higher one, so it always goes up: 2.7.2, 2.7.3 and so on.
- Players see a name (2.1.1). `ui/versions.js` holds the pairs, one per line. After 2.0.10 came 2.1.0.
- Never release a real 2.1.1: it is lower than 2.7.1 and would reach nobody. `release.ps1` and `tools/release-check.sh` refuse a number that is not higher than the last release.
- The GitHub release has to be titled "Glint 2.1.1". Copies that do not know the new version, the installer and the website read its name there.
- Bug reports and the first line of the log show both: "2.1.1 (2.7.2)". In code use `verName(real)` or `vername::of(real)` for texts, and the real number for everything that compares. `node tools/version-names-test.js` checks it.

### The files

`.\release.ps1 -NoPublish -FreshSetup` builds the files of a release on any Windows PC ([Build](#build)). The text at the top of `release.ps1` explains its other switches. Publishing needs write access to swamie/glint, so only the maintainer can do it.

`GlintSetup.exe` stays the same file from release to release while its source does not change, because Windows judges every new unsigned file from zero. The tag of every release holds its source too.

Releases are built on the maintainer's PC today, not by GitHub, so GitHub has no proof of where the files come from. Each release lists the SHA-256 of its files. `tools/release-check.sh [tag]` checks a release. The updater never offers a release that lacks the ZIP: it says the download is not ready yet.

## Signing

There are two signatures, and they have nothing to do with each other.

| | Windows signature (Authenticode) | Glint's signature (minisign) |
| --- | --- | --- |
| On | `Glint.exe` and `GlintSetup.exe` | `Glint-windows-x64.zip` and `plugins/index.json` |
| Checked by | Windows and antivirus programs | Glint, before it installs an update or reads the plugin list |
| Protects against | a changed download, an unknown publisher | someone who gets into the GitHub account and replaces a release |
| Key | held by the signing service | a file on one PC, never on GitHub |
| Today | not there yet | the code is there, no key is set yet |

### Glint's signature

A checksum lies beside its file on GitHub, so somebody with the GitHub login could replace both. A signature needs a key that is not on GitHub. Glint uses [minisign](https://jedisct1.github.io/minisign/) (Ed25519), and `signed.rs` checks it.

| Signed file | Signature | Signed comment |
| --- | --- | --- |
| `Glint-windows-x64.zip` | `Glint-windows-x64.zip.minisig` on the release | `Glint-windows-x64.zip 2.7.3` |
| `plugins/index.json`, which holds the SHA-256 of every plugin file | `plugins/index.json.minisig` beside it | `plugins/index.json 20270101120000` |

Glint refuses an unknown key, a changed file, another kind of file and another version. The number of the plugin list is the time it was signed, and Glint refuses one lower than the highest it has seen on that PC. A missing signature is only written to the log while `signed::REFUSE_MISSING` is `false`.

The two public keys are in `src-tauri/src/signing_keys.rs`. While they are empty, nothing is signed. The secret keys never go into the repository, onto a server, into a workflow or into a chat. That is why the ZIP is signed on a PC and not on GitHub.

This does not cover the first download (`GlintSetup.exe`), a bad build that was signed, or `server/polls/address.txt`.

All commands are for Windows PowerShell in the root of this repository. The scripts download the official `minisign.exe` 2.0.1 from https://github.com/jedisct1/minisign/releases and check its SHA-256. They have not been run on Windows yet.

Once, to set it up:

```
.\tools\sign-setup.ps1
```

It asks for a passphrase for each of the two keys and prints two lines. Put them into `src-tauri\src\signing_keys.rs`, in place of the two lines with the same names, and commit that file. Copy `spare.key` to a USB stick, keep it somewhere else, and delete it from the PC. Keep a second copy of `in-use.key`, and write both passphrases down.

After that `.\release.ps1` and `.\tools\plugin-release.ps1 <id>` ask for the passphrase and do the rest. They stop when the signature is not right.

If the key in use is lost or stolen, sign with the spare one, in the window where you run the release, and make a new spare:

```
$env:GLINT_SIGN_KEY = "E:\spare.key"
.\tools\sign-setup.ps1 -Names spare-2
```

In `signing_keys.rs` the old spare key becomes `IN_USE` and the new one `SPARE`.

`tools/update-signature-test.sh` tests the updater on Linux with test keys. It also runs the updater of 2.7.1 against a signed release. The test files are made by `src-tauri/testdata/signed/make.sh`.

### Windows signature

Glint has none yet. Once it does, `$Publisher` at the top of `release.ps1` holds the name on the certificate, and the script then refuses every release in which `Glint.exe` or `GlintSetup.exe` lacks a valid signature by that name with a time stamp. `WebView2Loader.dll` carries Microsoft's own signature and is never signed again.

## Releasing a plugin

An official plugin reaches players as soon as `main` holds its new files and a `plugins/index.json` that lists them. Installed copies update it by themselves (`plugins.rs`, `auto_update`), except while it is busy. `tools/plugin-update-test.js` tests that in the preview. The maintainer does this with `tools/plugin-release.ps1`.

In a pull request, change the plugin's files and leave its version and `plugins/index.json` alone. The check for the plugin list fails until the plugin is released, which is expected.

Music Jam is released from a place that is not public. Only its entry in `plugins/index.json` is here.

## The logo

`src-tauri/icons/logo.svg` is the drawing: two stars, no background. After a change run `node tools/logo.js`. It needs nothing but Node and writes `icon.ico`, the PNG icons, the Store tiles, the website's favicon and the README picture. `--check` says whether they are up to date, `--show out.png` draws all sizes on a dark and a light taskbar. Sizes up to 32 px have a drawing of their own in the script (`DRAWN_ON_THE_PIXEL_GRID`), because the SVG gets soft edges there. Their small star has the big one's blue: its own is too pale for a light taskbar. The top bar and the website's header hold the same two paths as inline SVG: change those by hand. `icon.ico` is part of `GlintSetup.exe`, so the next release gets a new installer file. Change `DRAWING` in `polish.rs` too, so that Windows drops the picture it remembers. `node store/art/make.js` draws the two big pictures of the Store listing.

## Bug reports

Glint posts the report to the share Worker (`https://clips.glintclip.com/report`, source in `server/share`), and the Worker passes it on to a Discord webhook it holds as a secret. So every build can send reports, and the webhook cannot be pulled out of the app. The Worker allows one report per 30 seconds and 10 a day from one connection. Feedback and suggestions go the same way. A Worker that does not know suggestions yet treats them as bug reports, so deploy the Worker before a Glint that sends them. See `server/share/README.md`, "Bug reports, feedback and suggestions".

## Linux (parked)

Linux is not supported since 2026-12-11. Nothing was deleted, so it can come back: rename
`.github/workflows/linux.yml.disabled` to `linux.yml`, publish with `.\release.ps1 -WithLinux` and check with
`GLINT_CHECK_LINUX=1 tools/release-check.sh`.

`tools/build-linux.sh` builds an AppImage, a `.deb` and an `.rpm` (needs the Tauri CLI and, on Ubuntu,
`libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev patchelf rpm`). A plain
build is `cargo build --release --no-default-features --features custom-protocol` (the Windows installer
is left out). The parked "Linux build" workflow (linux.yml.disabled) did the same on every pull request.
What differs from Windows, and what was tested: [parked/linux.md](parked/linux.md).

The Linux code sits beside the Windows code: `plat.rs`, `win_linux.rs` (loaded as `win`), `pulse.rs`
(loaded as `cpal`), `hotkeys_linux.rs`, `lincap.rs`, `portal.rs`, and `#[cfg(not(windows))]` twins elsewhere.
Check both targets before a commit: `cargo check --no-default-features --features custom-protocol` on Linux and
`cargo check --target x86_64-pc-windows-gnu` (or a normal build on Windows).
