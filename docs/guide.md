# Glint guide

The full reference. For the short version see the [README](../README.md).

Glint keeps the last minutes of your screen in a replay buffer and saves a clip when you press a key. There is no account, and your clips stay on your PC unless you send them somewhere. [What Glint does online](#what-glint-does-online) lists everything that uses the internet.

## Install

Download **GlintSetup.exe** from the [latest release](https://github.com/swamie/glint/releases/latest) and run it. It installs Glint for your Windows account (no administrator rights needed) and fetches what Glint needs, all from GitHub releases:

| What | From | Notes |
| --- | --- | --- |
| Glint | github.com/swamie/glint | to `%LOCALAPPDATA%\Programs\Glint` |
| ffmpeg, ffprobe | github.com/GyanD/codexffmpeg | 106 MB; skipped if a suitable ffmpeg is already on PATH |
| Blur v2.23 | github.com/f0e/blur | optional, not ticked (about 125 MB) |
| WebView2 runtime | microsoft.com | only if missing; Windows 11 has it built in |

Pick the folder and what to install (ffmpeg, Blur, shortcuts). If the connection drops, Retry continues the download. Uninstalling asks whether to remove your settings too; your clips always stay. The installer is not code-signed, so Windows SmartScreen may show "Windows protected your PC": choose More info → Run anyway.

For scripts, `GlintSetup.exe --yes` installs with the defaults and no window, and writes what it did to `%TEMP%\GlintSetup.log`. Other flags: `--dir <folder>`, `--lang <en|ko|el>`, `--no-ffmpeg`, `--force-ffmpeg`, `--blur`, `--no-shortcuts`, `--no-launch`, `--autostart`, `--defender-exclusion`, `--uninstall`.

Glint is also in the [Microsoft Store](https://apps.microsoft.com/detail/9PJQGJSMTW32). That version has ffmpeg inside, updates through the Store, and Windows shows no warning for it. Use one of the two, not both.

The first page has a Language list (English, 한국어, Ελληνικά); Glint starts in the language you pick.

**If Microsoft Defender blocks or removes Glint.** Glint is not code-signed yet, so Defender sometimes flags it by mistake. The installer can add the Glint folder to Defender's exclusions (off by default; Windows asks for administrator permission, and removing Glint removes the exclusion). To do it yourself: Windows Security, Virus & threat protection, Manage settings, Exclusions, Add or remove exclusions, Add an exclusion, Folder, then the Glint folder (normally `%LOCALAPPDATA%\Programs\Glint`). Defender then no longer scans files in that folder, so only do this if you trust Glint.

**Updates.** Glint checks GitHub for a newer release about once a day, and the logo in the top bar gets a dot when there is one. Click the logo, then "Update to vx.y.z". The download's SHA-256 is checked against the release's checksum file. Settings → Updates turns the daily check off.

**Automatic install.** With "Install updates automatically" on (the default), Glint updates and restarts in the tray once its window has been closed for three minutes and no render, compression, export, import, install or game is running. If a game starts during the download, Glint restarts after the game.

**New versions early.** "Get new versions early" (off by default) gives you test versions a day or two before everybody else. Turn it off and Glint keeps the version it has until a newer one is out for everybody.

**When a new version does not work on your PC.** If a new version ends badly three times in a row right after the update, Glint puts the version before back and does not install that one by itself again.

- **Stack:** Rust + Tauri 2 (WebView2 UI, plain HTML/CSS/JS, no Node build step).
- **Capture:** one `ffmpeg` process: Windows Graphics Capture → GPU scaler → hardware H.264 (NVENC / AMF / Quick Sync, x264 fallback) → MPEG-TS on a pipe.
- **Buffer:** encoded video, split at keyframes, plus desktop audio (WASAPI loopback) and the microphone as PCM. By default the newest 30 seconds are in RAM and everything older is in temporary files; it can also be all RAM or all disk (see Replay buffer).
- **Clip:** video is stream-copied (no re-encode); audio is encoded to AAC. Track 1 = mix, track 2 = desktop, track 3 = microphone.

## Requirements

- Windows 10/11 with WebView2 (preinstalled on Windows 11).
- `ffmpeg` 8.0 or newer on `PATH`, or next to `Glint.exe`, or set in Settings. Older builds lack `gfxcapture`; Glint then falls back to Desktop Duplication. If the graphics card's encoder accepts no frames from the capture (seen with AMD's AMF on integrated Radeon graphics), Glint feeds it through system memory instead, and if that fails too it encodes with x264 on the CPU; the log says which. While x264 stands in for the card, Glint tests the card's encoder again after 5 minutes (less often if it keeps failing on the real capture) and goes back to it by itself.
- Optional: [blur](https://github.com/f0e/blur) v2 for the "Render with Blur" button. Glint looks for `blur-cli.exe` in `%LOCALAPPDATA%\Glint\blur`, then in a `blur` folder beside `Glint.exe`, then on `PATH`.

## Use

Run `dist\Glint.exe`. Keep `WebView2Loader.dll` beside it; the exe will not start without that file. Default keys:

| Key | Action |
| --- | --- |
| `F8` | Save the last 30 s |

Add, remove and rebind under **Settings → Keybinds**. A keybind can save a clip, pause clipping, show or hide Glint, open the library, the editor or Settings, edit or favorite the last clip, open the clips folder, or switch the capture monitor. One key can carry several bindings; the one with the most matching modifiers wins, and an extra modifier (such as `Ctrl` held to crouch) falls back to the plain key. The game still gets every key press. The middle and side buttons of a mouse can be keybinds too. The buffer length follows the longest clip keybind.

**Two monitors.** Each clip keybind can save the capture monitor (the default) or a particular one. Glint keeps a replay buffer for every monitor a keybind uses, so each extra monitor uses the graphics card, memory and disk again. Measured with a second monitor: about 120 MB more memory, CPU under 1 %.

**What GAME mode records.** Glint decides what the game is from your own picks and "never" list, the installed libraries it reads from disk (Steam, Epic, Riot, Xbox, GOG, Ubisoft, Battle.net, EA), games played before, and the window itself. Launchers, browsers, chat apps and overlays are never games. The status line says what is recorded: the game's window, its monitor (exclusive fullscreen, or a window that cannot be captured while it is in front), nothing while it is minimized, or that Glint is waiting for the game. `glint.exe --live-check <folder>` writes monitor pictures and what detection sees into a folder, for diagnosing.

**Switching the capture monitor.** A keybind with the action "Switch the capture monitor" steps through the monitors or goes to a particular one. It changes the monitor setting under Capture. A monitor that was not buffered before starts with an empty buffer.

**Components.** Settings → Components lists ffmpeg, ffprobe and Blur (optional), says which are missing or too old, and installs them: ffmpeg 8.1.2 from the GyanD builds on GitHub (ffmpeg 9 cannot use NVENC on GeForce GTX 900 and 10 cards) and Blur 2.23 from its own releases. ffmpeg goes beside Glint.exe, or into `%LOCALAPPDATA%\Glint\bin` when that folder cannot be written.

**Separate tracks.** Settings → Audio → "Separate tracks" (on by default) gives the game, Discord, every program added to the mixer and everything else ("Other") a track of their own, beside your microphone. No sound is in two of them, so in the editor each can be turned down or muted alone. Mix, the first track, holds all of it and is what other players play. It needs Windows 10 version 2004 or newer. When a program's sound cannot be captured on its own (an anti-cheat can refuse it), the clip keeps one Desktop track with everything, as with the setting off. With it off, "Separate game audio track" and "Discord audio" add a track beside Desktop, which still holds them.

**Edit together.** Select two or more clips, right-click → Edit together. They open in the editor as a project, in the order you selected them. The project references the original files: nothing is copied, the clips are not changed, and the library gets a new clip only when you export. Clips of the same format are joined without re-encoding; clips that differ are re-encoded to match. If a clip of a project is deleted from the library, its pieces are black and the export names the missing clip. Projects made by 0.1.37 or earlier keep their working file (in `.drafts` inside the clips folder).

**The yellow border.** Windows Graphics Capture draws a yellow border around what it captures. It is on your screen only, never in the clip. Windows 11 lets Glint hide it while Settings → Privacy & security → Screenshot borders → "Let desktop apps turn off the screenshot border" is on. Where it cannot be hidden, capture method Auto uses Desktop Duplication for DESKTOP mode, which has no border. GAME mode still shows it; choose Desktop Duplication by hand to avoid it, and GAME mode then records the game's whole monitor. If the border keeps coming back on Windows 11, switch that Windows setting off and on again.

**Taskbar icon.** Settings → Appearance → "Match the taskbar icon to the theme" colors Glint's taskbar and tray icon with the theme's accent (`--accent`, `--accent-2`), a custom theme's included.

Keys are read by a global keyboard hook. Windows does not feed that hook while Glint's own window has focus, so the window matches the same keybinds itself in that case; a press that arrives both ways is counted once. If Medal is still running it also reacts to `F8`: quit it or rebind one of the two.

**Games that run as administrator.** Windows hides key presses from Glint while a program that runs as administrator is in front, so no keybind works there. Genshin Impact, Honkai: Star Rail and Zenless Zone Zero start this way. To use keybinds in such a game, quit Glint from its tray icon, then right-click Glint in the Start menu and choose Run as administrator. "Start with Windows" always starts Glint without administrator rights, so do this again after each sign-in.

Every key press that fires, and every clip saved or failed, is written to `%APPDATA%\Glint\glint.log`. Start Glint with the environment variable `GLINT_DEBUG_KEYS=1` to log every key event the hook sees.

**Still screens.** Glint never adds duplicate frames, so the frame rate is "up to" the setting: a game delivers the full rate, a quiet desktop far fewer. A clip of a still screen keeps its full length. The status bar shows "screen still" at those times.

**Quality for renders.** Quality has a fifth level, **Render**: near-lossless, for clips you will motion-blur or grade and encode again. "Set up for renders" sets it with 1080p and the highest of 240, 180, 120 or 60 fps your monitor can show. Files are much larger and recording is heavy; if games stutter, go back to your old settings. See [renders.md](renders.md).

**Full colour detail (4:4:4).** An experimental setting, not shown in the Capture page yet (it waits for a check on Windows that Glint's own player and editor can show these clips; `"chroma444": true` in settings.json turns it on for the brave). For NVIDIA cards it records colour at full resolution instead of half (H.264 High 4:4:4). Small text, crosshairs and HUD edges stay crisp. It is off by default: clips get larger, Discord, phones and most browsers cannot play them (share links and editor exports are converted), and Blur's SVP interpolation does not accept them (use RIFE, or turn Interpolate off).

**Colours.** Recordings carry their colour tags. With NVIDIA's encoder taking frames straight from the capture, the matrix is BT.601 (the encoder's own, tagged as such, so players that read tags show it right); where ffmpeg converts the frames itself (x264, and the system-memory fallback) the video is BT.709, limited range, the standard for HD.

**Clips and recordings.** Settings → Capture has a switch at the top: Clips for the replay buffer, Recordings for the Record button. Each side has its own settings in the same order. "Same settings as clips" makes recordings follow the clips: they then hold what the replay buffer captures, with no extra load, so clipping has to be on. Format, audio tracks and folder stay their own. The Record page's Settings window shows the same settings. Clip format and Recording format are MP4 or MKV, each for its own side. A new clip format is used from the next clip on, and clips in the replay buffer are kept. Files made from a clip have a format of their own: Export asks for it, and share links and Compress for Discord always make an MP4.

**Bitrate.** Auto (set by Quality) or a fixed rate from 5 to 100 Mbps. A still screen uses less than the fixed rate. 50 Mbps for 10 minutes is 3.75 GB.

**Replay buffer.** Capture → Replay buffer chooses where those gigabytes live.

| Setting | RAM | Disk | Notes |
| --- | --- | --- | --- |
| RAM + disk (default) | the newest 30 s (15 s to 2 min, your choice) | everything older | Clips up to the RAM length are saved straight from RAM |
| RAM only | the whole buffer | nothing | Fastest; a 10-minute buffer at 50 Mbps is about 4 GB of RAM |
| Disk only | about one second of video, ten of audio | the whole buffer | Lowest RAM use |

The files are temporary: `%LOCALAPPDATA%\Glint\buffer` unless you pick another folder (an SSD is best), written in 64 MB pieces that are deleted as the buffer moves past them, and removed when clipping stops or Glint quits; leftovers from a crash are cleared at the next start. Video is written at the capture bitrate while the picture moves (about 6 MB/s at 50 Mbps) and hardly at all while it is still; silent audio is not written. If the folder cannot be written or its drive has less than 1 GB free, the buffer stays in RAM and the Capture page says so. A buffer barely longer than its RAM part (longest clip under about 40 s) stays in RAM in the default mode. Changing the setting restarts the buffer.

Clips go to `Videos\Glint`. Settings, the clip index and thumbnails live in `%APPDATA%\Glint`.

Closing the window keeps the recorder in the tray. A fresh window stays ready out of sight for up to 30 minutes (5 minutes with less than 8 GB of free memory), so Glint opens at once. It takes about 110 MB and no processor time, and it goes when a game starts, when less than 3 GB is free, or when the time is over. After that the UI costs no memory. `Glint.exe --minimized` starts straight to the tray.

**Editor projects.** Tools → Editor lists your projects: the clips in each, your cuts, their order, levels and colors, saved as you work. Add clips from the list beside the editor by double-clicking or dragging them. A project stays in the list after an export until you delete it. Ctrl+click, Shift+click or a selection box selects several to rename or delete.

**Replace the original clip.** With this tick in the Export box, the original goes to the Recycle Bin and the export gets its name, date and favourite. In a project, Glint lists the clips and you tick the ones that go to the Recycle Bin. A clip that a render still uses is not replaced.

## Player

Clips open in Glint's own player. `Space` play/pause, `←` `→` 5 s (`Shift` 1 s), `,` `.` one frame, `↑` `↓` volume, `M` mute, `L` loop, `F` fullscreen. In trim mode drag the two handles on the timeline or press `I` / `O` to set the start and end at the playhead. Trims are lossless and snap to keyframes (one per second).

**Previous and next clip.** The arrows beside the clip (or Page Up and Page Down) open the clip before and after this one, in the library's order. They work in fullscreen too.

**Jumps.** Right-click the back or forward button to choose how far it jumps (1 to 30 seconds). The Left and Right keys use the same step; Shift + Left/Right stays at 1 second.

## Clip sound, microphone

**Audio mixer.** Settings → Audio has a strip for Desktop audio, Microphone and Game audio, each with a fader (-40 to +12 dB, double-click for 0 dB) and an on / off button. A fader changes new clips only.

**How sharp a screenshot is.** In a game, and whenever the clips have the full size of the screen, a screenshot is the last picture of the replay buffer: the moment of the key press, with the resolution of your clips. When the clips are smaller than the screen (Settings, Resolution) and no game or full-screen program is open, Glint takes the picture from the screen itself. That is sharper and comes a little later. With clipping paused it always comes from the screen.

**Editing a screenshot.** Open a screenshot and choose Edit, right-click it in the library, or paste a picture into the library with Ctrl+V. After a screenshot key, a small preview in the corner has Edit, Copy and Delete; it never shows while a game runs, and Settings, Interface turns it off. Every arrow, box, text and pixelated area is a layer: click it to move, change or delete it, also after other changes, and use the Layers list to rename, hide, lock and reorder. The mouse wheel zooms, holding Space moves the picture, Compare shows the original. Copy puts the result on the clipboard, Save copy keeps the original, and the menu beside it has Export, Save as and Replace original (the original goes to the Recycle Bin). Export makes a PNG, JPG or WebP, smaller if you like, shows the file size and can keep it under a limit such as Discord's 20 MB. What was under Hide is not in the saved file.

With nothing selected, the right side has the settings of the picture itself. Size gives it a shape or an exact size (YouTube thumbnail 1280 × 720, Discord banner 960 × 540, X post 1600 × 900). Adjust has exposure, contrast, color and more, and Auto sets them for you. Filters has twelve looks with a strength, and Save as filter keeps your own. Background puts the screenshot on a color, a gradient, a blurred copy of itself or your own picture, with rounded corners and a shadow. Templates keeps size, filter, background and watermarks under one name, to use again with one click. Select several screenshots in the library and choose Edit screenshots to give all of them a template, a format or a size.

Glint keeps an edit while you work on it, so a crash or a closed window loses nothing, and a saved screenshot can be edited again with its layers. For that, the layers and the original picture stay in Glint's own folder on your PC (`shot-editor`), never in the saved picture. They go when you delete the screenshot.

Copy text reads the text in a part of the picture with the text recognition of Windows, on your PC. It knows the languages that are installed in Windows.

Tools and their keys: Select (V), Crop (C), Pen (B), Highlighter (H), Eraser, Arrow (A, also bent, with two ends or as a line), Rectangle (R), Ellipse (E), Text (T, also as a speech bubble), Step (N, numbered circles), Hide (P), Spotlight (S), Magnifier, Picture (from a file, pasted or dropped, and logos kept as watermarks) and Eyedropper (I). Hide has three types: a solid box is the safe one for private things, because light blur and small blocks can sometimes be worked out. Shift keeps shapes even and lines straight, Alt moves without snapping.

**Clip sound.** Sixteen built-in sounds, or your own WAV, MP3 or other audio file (the first 15 seconds). Screenshots can have a sound of their own. If a clip cannot be saved, a low falling tone follows; Glint's window and the log say why.

**One key, two actions.** Settings, Keybinds, "When held" gives a keybind a second action: tap F9 to save a clip, hold it to start or stop a recording. The normal action then fires when you let the key go. "Hold time" sets how long is a hold. Starting and stopping a recording by key plays a sound (Settings, Sounds, "Recording sound").

**Microphone noise suppression.** RNNoise, applied to the microphone when a clip is saved. The microphone becomes mono. Measured on synthetic speech with added noise: noise-only passages fell from -39 dB to -81 dB, and 10 minutes of audio took 1.3 s.

**Mono microphone.** An audio interface often puts the microphone on one side only. With this on, clips and recordings have the voice on both, as loud as the louder side. Every added input of the Studio's mixer has a switch of its own, in its filters.

**Audio devices.** Settings → Audio. "Desktop audio device" is the output whose sound is recorded (the headphones or speakers the game plays on), "Microphone device" the microphone; "Default" follows the Windows default device. If a chosen device is unplugged, Glint records the default one and says so, and uses the chosen one again when it is back. A change applies at once without restarting the video capture. The desktop audio, microphone, noise suppression and game audio track switches are in the same section.

**From the command line.** With Glint running, `Glint.exe --clip` saves a clip of the shortest clip keybind's length. Useful for macro keys and scripts.

## Game or Desktop

The switch at the right of the top bar chooses what is recorded. **DESKTOP** (the default) records the whole monitor and everything the PC plays. **GAME** records only the game: the picture is the game's own window, the sound is the game's own sound plus your microphone when it is on, so nothing else on the desktop (other windows, voice chat, music) is in the clip. A game-mode clip has the tracks Mix (game and microphone), Game and Microphone.

In GAME mode the buffer runs only while a game does. After the game closes, a clip key still saves the last moments until the buffer ages out. The clip's size follows the game's window (the Capture height still caps it). If a game's window cannot be captured, Glint records its monitor and keeps the game-only sound; the status then says "whole screen".

Right-click the switch to choose the game: "Detect the game automatically", a list of the running programs that have a window to pick one by hand, and "This is not a game" for a wrong guess. Picks and "not a game" marks are remembered by program name.

With desktop sound on in GAME mode, the first track of a clip always holds everything that was recorded: if the game plays on other headphones or speakers than the ones Glint records (a headset with separate game and chat devices), the game's own sound is mixed into it.

## Games

A window counts as a game if its program is in a short table of known games, sits in a game store's folder (Steam, Epic, Riot, Xbox, Ubisoft, EA, GOG, a `Games` folder), or covers the whole monitor. Browsers, launchers, players and tools are excluded. Minecraft (Java) is recognised by its window title or its launcher's folder. A game stays "the game being played" until its process ends. Clips are tagged with it, or with "Desktop" when no game is running. Fix a wrong guess with right-click → Game.

Every game is filed under one name: "Overwatch 2" and "Overwatch" are the same chip, and "Minecraft 1.8.9" is Minecraft. Clips another program saved as plain screen recordings stay under Desktop until you set their game.

Each game seen is remembered in `%APPDATA%\Glint\games.json` with its icon, taken from the game's executable into `%APPDATA%\Glint\icons`. The Library shows one chip per game with that icon; click to filter, right-click to pick your own icon image.

**Icons.** A game Glint has seen running gets the icon of its program. A game that only came in with imported clips gets its icon when the game is installed on this PC: Glint looks in Steam, Epic, Xbox, Riot, Ubisoft, GOG, Roblox, the installed-programs list and Start menu shortcuts, by name, without going online. A game that is not installed keeps its colored letter. Right-click a game chip → Find icon again looks once more; Change icon takes a picture of your own.

## Monitors

The monitor chosen under Capture (and a keybind's own monitor) is named to ffmpeg by its Windows handle, or by its place among the graphics card's outputs for Desktop Duplication, not by a number: ffmpeg counts monitors in another order than Glint on some PCs, which made clips show the other monitor.

## Stretched resolutions

A stretched resolution (such as 4:3 shown full-screen on a wider display) reaches any screen capture as a narrow picture. With Capture → Aspect ratio on Auto, Glint widens the clip to the display's own shape: 2160×1440 on a 16:9 display is saved as 2560×1440. Ultrawide and 16:10 screens are not touched. You can also choose a fixed ratio or "As captured".

## Render rules, GIF and upscaling

**Render rules.** Tools → Render rules. A rule is a row of blocks: Canvas (a layout saved in the editor), Color, Blur, Upscale, Compress, GIF and Copy. Drag blocks to order them, drag one out to remove it, click one for its options. Canvas and Color go first, only Copy can follow GIF, and Copy is last. Run a rule from a clip's right-click menu, the viewer's side panel, or the editor's Export box ("Then run"). Only the final result is kept, as "<clip> (<rule name>)". A step with nothing to do is skipped.

**Export as GIF.** Right-click a clip → Export as GIF…. Pick the width, the frames a second (10 to 50) and a size limit if you want one: a GIF over it is made again smaller. The whole clip becomes the GIF, so trim first. It has no sound, is saved beside the clip and is not added to the library.

**Upscale for YouTube.** Right-click a clip → Upscale for YouTube…. YouTube gives 1440p and 4K uploads more bitrate. Upscaling adds no detail and the file gets much bigger, so do it last. Pick the size, Sharp (best for games) or Smooth, and the quality. **Format** is H.264 (plays everywhere), HEVC (about a third smaller) or AV1 (smallest; slow without an RTX 40, RX 7000, Arc or newer). A picture wider than 4096 px comes out as HEVC. With HEVC or AV1, **Same size** makes a smaller copy without scaling.

## Themes

Settings → Appearance has thirteen color themes. Custom CSS, applied after the theme, can restyle anything; the colors are CSS variables (`--bg`, `--panel`, `--raised`, `--raised-2`, `--line`, `--line-2`, `--text`, `--muted`, `--dim`, `--accent`, `--accent-2`, `--accent-ink`), so `:root { --accent: #ff4fd8; }` is a one-line recolor. Text that a theme makes too hard to read is corrected on each part of the window (`ui/readable.js`), and the corners stay Glint's own unless "Theme changes the corners" is on.

**Custom colors.** Settings → Appearance → Customise colors lists the colors on screen now: accent, background, panels, buttons and cards, lines, text, secondary text. Click a swatch to pick a color, or type a hex or R G B value. Enter keeps it, Esc cancels. A color you change wins over the custom CSS, except where the CSS uses `!important`; the row then says "Set by custom CSS".

**Presets.** Drag the theme tiles to reorder them. "New preset" starts from the picked theme's own colors; "Save as new preset" keeps the look on screen, colors and CSS together. Changes to a theme become part of a preset only when you save them. "Save changes" replaces the preset you are on and asks first. "Reset all" goes back to what is saved. Right-click a preset to rename, duplicate or delete it.

**Closing the window.** Settings → General → "When I close the window (X)": "Keep Glint running in the tray" (the buffer keeps running and the clip keys still work; quit from the tray icon) or "Quit Glint" (everything stops; Glint asks first if a render, compression or export is still running). An edit of a clip that is not exported yet is asked about first, also with Alt+F4 and with Quit in the tray menu.

## Library

The sidebar folds to a strip of icons with the button at the left of the top bar. Folders sit under one "Folders" row there, closed until you open it (it opens by itself while clips are being dragged); the folder chips above the grid run from the fullest folder to the emptiest. Search is an icon in the top bar that opens when clicked or with Ctrl K.

Double-click a clip's name to rename it in place (Enter saves, Esc cancels). Renaming also renames the file on disk; characters Windows does not allow are dropped and a name already in use gets " (2)". The status bar's right side reads `current/max FPS`, CPU, and the memory of the whole program (Glint, the replay buffer in RAM, ffmpeg and the window's WebView), counted like Task Manager's Memory column (private working set), so the two agree. Hover the number to see how much is the replay buffer, the recording and the window; the window's share is freed while Glint sits in the tray, and a minimized window gives most of it back.

Right-click a clip for its menu: open, copy file, favorite, rename, set the game, move to a folder, open in the editor (trim), render with Blur, open file location, select, delete. On a selection of several clips the menu acts on all of them. Right-click a folder to rename or delete it. Folders are also listed in the sidebar; drop dragged clips on one to move them.

Drag across the grid to draw a selection box. `Ctrl` or `Shift` while dragging adds to the selection. `Ctrl`+click or the tick box on a card toggles one clip, `Shift`+click selects a range, `Ctrl`+`A` selects everything in view, `Esc` clears. While clips are selected a plain click selects instead of opening.

The bar that appears moves the selection to a folder, favorites it, copies the files to the clipboard, or sends them to the Recycle Bin (`Delete`). Dragging a selected clip carries the whole selection: drop it on a folder chip to move it there.

**Game folders.** With Settings → Storage → Game folders on, each new clip is saved into a subfolder named after its game (`Videos\Glint\Overwatch\…`), which also shows as a library folder. The game is the product name of the app in the foreground when the key is pressed; "Desktop" when that is the shell. "Sort by game" in Settings moves the clips that sit loose in the clips folder into their game's folder and leaves clips you filed yourself alone. Changing a clip's game from the right-click menu moves it to the new game's folder if it was still in its old game's folder.

Folders are real subfolders of the clips folder, one level deep. Moving a clip moves its file; a name clash in the target gets " (2)" added, never an overwrite. Deleting a folder moves its clips back to the clips folder first and deletes no clip. Rescan also picks up videos you put into those subfolders yourself.

**Chip rows.** The game chips and the folder chips each stay on one line; "{n} more" opens the rest and "Show fewer" closes them again. While a folder or game filter is on, a trail beside the title (`All clips › folder › game`) steps back.

**Clip names.** Settings → Storage → Clip names decides how new clips are named. Drag the blocks Game, Date, Time, Length and Text (your own words) into any order, drag one out or press × to remove it, click a block under Add to put it in; the preview shows a name as it will be. With only Game and Time a clip is called `Overwatch 13-35-44`. Two clips that would get the same file name get ` (2)` as before.

**Rename several clips.** Select clips, right-click → Rename {n} clips…. The same blocks build the names, plus Number (in the order you selected the clips; choose the start and the digits) and Current name. The list shows every old and new name before anything changes; afterwards Undo puts the old names back. A clip a job is using is left out, and a clip imported without copying only changes its name inside Glint: the other program's file is never renamed.

**Folder colors.** Right-click a folder in the sidebar or on its chip → Color: eight colors, Custom… (Glint's color picker) or No color. The folder's icon and a marker take the color; renaming the folder keeps it.

## Editor

Open a clip and press **Edit** (or right-click → Open in editor). Under the video is a timeline: a ruler, the video as a film strip, and one row per audio source with its waveform (desktop audio, microphone, and any audio files you add).

- **Cut.** Split at the playhead, select a piece, delete it. `I` / `O` trim the start and end. Drag a cut to move it, double-click it to join the pieces again.
- **Audio per piece.** Each piece of each audio row can be muted or set from 0 to 200 %. Each row also has its own mute and volume.
- **Add audio.** Drop audio files on the window, or press Add audio: each becomes a new row that can be moved and trimmed.
- **Speed** 0.25x to 4x (pitch kept) and **Color** (presets, four sliders, your own presets) in the side column.
- **Trim brackets.** A bracket stands at each end of the part that is kept. Drag one inward to crop the start or the end, back out to give footage back; `I` and `O` do the same to the playhead. Right-click a bracket to reset that side.
- **Select.** Click a piece, Ctrl+click to add or remove one, Shift+click for a block, or drag across the lanes to draw a selection box. The toolbar buttons and shortcuts act on everything selected.
- **Right-click** a piece for its menu: split here, cut out or restore, and per piece of one track: mute, level (25 to 200 %), solo (silence the other tracks there), or on the video row hide the picture (black, the audio plays on).
- **Hide cut parts** (the menu, the toolbar toggle or `H`) closes the cut-out parts up, so the timeline shows the clip as it will be saved. A thin mark stays where something was cut; right-click it to restore that part.
- **Color per piece.** The Color pane works on the selected pieces, or on the whole clip when nothing is selected.
- **Text, shapes, drawing and blur.** Pick a tool over the picture (Text, Rectangle, Ellipse, Line, Arrow, Pen, Blur box) and click or drag on the picture. With Select, drag an item to move it, drag its handles to resize it, double-click a text to edit it, press Delete to remove it. Color, thickness, fill and the time on screen are in the side column.
- **Fade.** Fade in and Fade out (seconds, 0 = off): the picture fades from and to black at the start and the end of the exported clip, and the sound with it.
- **Crop.** Under Canvas, choose "Crop to a part of the picture" and drag the box, its edges or corners. What is outside is cut away, and the exported clip has the box's size in pixels.
- **Canvas (vertical videos).** Pick a shape: 9:16, 1:1, 4:5, 16:9 or a custom size (1080 × 1920 is the usual one). Layouts place the pieces in one click: Fill, Whole picture, Gameplay and two strips, Gameplay and one strip. "Arrange the pieces" shows each piece as a box: drag it to move it, a corner to resize it, an edge to crop it; the mouse wheel zooms, and Alt turns snapping off. "The clip's picture" shows where each piece is cut from. "Save this layout…" keeps it under "My layouts" for other clips. An export with a canvas is always a re-encode.
- **Keyframes.** Text, shapes, drawings, blur boxes and canvas pieces can move and change size over time. Select the item, click "Add a keyframe", move the playhead, then drag or resize the item: it travels between the two. After the first keyframe, every move sets one at the playhead. Click a diamond on the time bar to go to it. "Smooth" makes the movement start and stop gently.
- **The workspace.** Drag the borders between the parts to size them; double-click one to reset it. The buttons in the top row fold the library and the settings away. Sizes and folds are remembered.
- **Rows on the timeline.** The video is V1. Texts, shapes, blur boxes, pictures, GIFs and clips are blocks on rows above it (V2, V3 ...): drag a block to move it, an end to trim it, up or down to change what is in front. Blocks snap to the playhead, cuts, bookmarks and each other (hold Alt for no snapping). The sound rows are A1, A2 ...; the + at their end adds an audio file.
- **After the video.** A block or an added audio file can run past the end of the video. The export is then that long, with a black picture.
- **Pieces.** Cutting never changes the clip's file. Delete takes the selected piece off the timeline and closes up; Shift+Delete leaves a gap. Drag an end inward to trim, outward to bring footage back; at the end of the clip the tip says "No more footage". Pulling an end out never overwrites: later pieces move along. Drag a piece onto a row above V1 to lay it over the picture, with its sound as an audio row. Projects from earlier versions open and export the same.
- **Groups, and audio clips.** A piece on V1 and its own sound are a group: selected, moved, split, trimmed and deleted together. **U** ungroups it, so that each track becomes an audio clip of its own. **G** groups two or more selected things. An audio clip can be dragged onto any audio row, or below the last row for a new one. Where clips on a row overlap, both are heard. A row's mute and level act on everything on it.
- **Speed per clip.** Select a piece and set its speed (0.25x to 4x) in the Speed section or by right-click. Its own sound follows with the pitch kept, and later pieces move along. The whole-result speed multiplies on top. Added songs, ungrouped sounds and overlays keep timeline speed.
- **Split, and moving a selection.** Split (S) cuts only what is selected. With nothing selected it cuts the piece under the playhead and its own sound, never an added song. Drag one of several selected things to move them all; Alt+Left / Alt+Right nudge by a frame (Shift: ten).
- **Zoom and sharpness.** The Zoom section sets a zoom (100 to 500 %) with keyframes at the playhead. Right-click the picture for "Zoom in here" and "Zoom out", or drag on the picture to move the zoom. Color has a Sharpness slider.
- **Cancelling an export.** A running export has a Cancel button. One that makes no new frame for 60 seconds is ended with a message and a way to see the log.
- **Frame-exact cuts.** In an export every cut, picture and sound together, moves to the nearest frame of its clip (half a frame at most).
- **Audio rows by role.** A project shows at most Desktop, Mic, Game and Clip audio, whatever each recorder named its tracks. A ready-made mix is left out when a clip also has its own tracks. "Every track" shows all rows.
- **Levels over 100 %.** A limiter in the preview and the export keeps loud sound from distorting.
- **Temperature, Glow and more looks.** Color has Temperature (cool to warm) and Glow (the bright parts bleed light; an export with Glow takes longer). Looks: None, Vivid, Punchy, Soft, Bright, Moody, Black and white, Dark fantasy, Dreamy, Neon night, Cold, Golden hour, Faded film.

- **Reading video on the graphics card.** Settings → General → "Read video on the graphics card when exporting" (off by default, NVIDIA) lowers processor load during exports (measured: 48 % less on plain cuts, 17 % less with overlays and color). Exports do not get faster.

**Backdrops.** Settings → Appearance → Backdrop: None (the default) or one of five animated backgrounds. It stops while Glint is not the window in front, in the editor and viewer, and when Windows asks for reduced motion.

**Thumbnails.** F5 in the Library makes missing thumbnails, Ctrl+F5 makes all of them again.

**GAME mode and other monitors.** In GAME mode the game is recorded as before, and every other monitor that a clip key names keeps its own buffer; switching between GAME and DESKTOP does not restart those.

**Polls from the developer.** Now and then the developer asks a short question in a small card. Asking for polls sends a random number made for this install, a few times a day. The server also uses that number to count how many copies of Glint are in use: it keeps it with the last day it asked, and deletes it after 90 days without asking. Answering sends the number, your answer and a comment if you wrote one. Turn it off under Settings → Updates; then Glint asks nothing and is not counted. The server is in `server/polls` (one Python file and a setup script for Ubuntu); Glint reads its address from `server/polls/address.txt` in this repository, and shows no polls while that file is empty.

<!-- Held back from public builds until the server side is released (ui/share.js, SHARE_PUBLIC). Put this back then:
**Share links (optional).** Right-click a clip → Share link uploads it through a Worker that you host on your own Cloudflare account and copies a link that plays inside Discord as an embed. Off until you enter your Worker's address and token under Settings → Share links. Glint does not provide a hosted service for this.
-->
- **Moving clips.** Drag a clip on V1 to any time. In empty space it sits exactly there; dropped onto another clip it goes before or after it and the rest moves along. A gap is black and silent in the export. Click a gap and press Delete to close it; "Close all gaps" is in its menu.
- **Blade.** C turns the blade on, Esc off. A click on V1 or on an overlay block splits it there.
- **Slipping a song.** With an added audio file selected, scroll over it to play another part of the file at the same place (Shift: 0.05 s, Ctrl: 1 s).
- **Pictures, GIFs and clips on the picture.** The last tool over the picture, or dropping a file on the player, adds a PNG, JPG, WebP or BMP picture, a GIF or a video clip as an item. A GIF loops. An animated WebP shows as a still.
- **Crop an item.** Right-click a picture, GIF or clip item and choose Crop, then drag its edges and corners. The same menu has Bring to front, Send to back, Duplicate and Delete.
- **Round blur.** A blur box has "Round corners" (up to a full ellipse) and "Soft edge" (the blur fades out toward the edge), in the preview and in the export.
- **Fullscreen** (the button beside Done, or `F`) puts the whole editor on the full screen. Esc leaves it.
- **Shortcuts.** The keyboard button lists every editor shortcut. Click one and press the new keys to change it; a key taken from another command is named. Reset one or all.
- **Zoom** the timeline with Ctrl + wheel, `+` / `-`, or Fit.
- **Export**, or **Export and render with Blur**. The preview plays what the export will produce: cuts are skipped and levels applied.

A clip that is only trimmed is exported without re-encoding. Anything else is re-encoded on the graphics card (or with x264). Changing audio produces one mixed track; otherwise all tracks are kept.

Shortcuts in edit mode (also under the Shortcuts button): Space play/pause; S split; Delete cut out or restore the selected piece; M mute it; Up / Down its level; I / O trim; [ / ] previous / next cut; Left / Right 5 s (Shift 1 s); , / . one frame; + / - zoom; Shift+F fit; Ctrl+Z undo; Ctrl+Y redo; Ctrl+E export; Esc leave.

## Renders

Renders and exports run in the background, also after you close the window. A button in the top bar lists them with progress and Cancel (Settings → Interface → Renders button can show it always or never). "At once" (1 to 4) sets how many run together. Quitting Glint stops running renders.

## Import

Library → Import brings in clips recorded by NVIDIA ShadowPlay / NVIDIA app, Medal, Outplayed and SteelSeries GG Moments, or from any folder. Glint finds each program's clips folder, lists what is there grouped by game (from the folder layout, the file name, or Medal's own index), and adds what you tick. By default files stay where they are and are only listed; "Copy them into Glint's folder" copies them (into game folders if that setting is on). The originals are never moved, changed or deleted.

**Where imported clips go.** The import dialog asks: a folder for each game, one folder you name (the source's name by default), or no folder. Clips left where they are (not copied) are filed in a library folder by name only: Glint never moves, renames or changes another program's files, also not with "Sort by game" or when you move the clip to another folder.

**Logos in the import dialog.** NVIDIA's and SteelSeries' marks come from the Simple Icons set (CC0), Medal's from [medal.tv/brand](https://medal.tv/brand). All are trademarks of their owners. Glint is not sponsored or endorsed by any of them, and the files in `ui/logos` are not part of Glint's own code.

## Compress for Discord

Right-click a clip → Compress for Discord → 10, 20, 50 or 500 MB. Glint re-encodes a copy and lowers the resolution and frame rate only as far as the size needs. The copy is saved beside the original as "… (Discord 10MB).mp4" and put on the clipboard. A clip already under the size, or too long for it, is refused.

**Compress page.** Tools → Compress does the same for several clips or any video file, to a preset size or your own.

## Interface sounds, Changelog

Settings → Sounds → Interface sounds switches on sounds for clicks, switches, menus and results (off by default). They are recorded into the replay buffer like any other sound.

Clicking the logo, or Settings → Updates → Changelog, lists what each release added, improved and fixed. It opens by itself once after an update.

## What Glint does online

The [privacy policy](https://glintclip.com/privacy.html) has the details. Every server Glint contacts sees your IP address, as with any website.

| What | When | Where | What is sent |
|---|---|---|---|
| Update check and updates | Once a day, or when you press the button. Settings → Updates turns it off | GitHub | Nothing about you or the PC |
| Plugin list, plugins and their updates | When you open the Plugins page; with plugins installed, also after a start and every 6 hours | GitHub | Nothing about you or the PC |
| A plugin with a code | When you type the code, and when that plugin updates | Glint's server | The code |
| ffmpeg, Blur, the Subtitles speech program and model | When they are installed | GitHub | Nothing about you or the PC |
| WebView2, which draws Glint's window | When the installer finds it missing; Windows keeps it up to date | Microsoft | An ordinary download |
| Bug report, feedback, suggestion | Only when you press Send | Glint's server, then the developer's private Discord channel | What the dialog shows |
| Polls | A few times a day, and when you vote. Settings → Updates turns it off | The poll server, whose address Glint reads from GitHub | A random install number; with a vote, your answer and comment |
| Music Jam | While you start, join or host a jam | Glint's server, Cloudflare, Google, and the PCs in the jam | Your name in the jam, connection details with your IP address (the others in the jam can see it), and from the host the music and track details, encrypted |
| Stream | While you are live, signed in or reading chat | Twitch, YouTube, Kick (its chat runs on Pusher), TikTok or your own server. YouTube and Kick sign-ins also pass through Glint's server, which does not save the tokens | Your stream, sign-in, chat messages and the changes you make |
| Browser source | While a scene has one | The page you added | What a browser sends to that page |
| Keystrokes | While the plugin draws its keys | overlay.girlglock.com | Your key layout. The page then gets the keys you press from Glint on this PC, to draw them |
| Custom CSS theme | When a theme loads fonts or pictures from the web | The sites the theme names | An ordinary download |
| Share links (off, and hidden in the public version) | When you share a clip | The server set in Settings | The clip, a preview picture, its title, game, length and size, and the name you set |

## Reporting a bug

The bug button in the top bar opens a dialog: what happened (you can leave it empty), optionally how to reach you, and whether to include the end of Glint's log. "What will be sent" shows everything first: your text, details about this PC and Glint (Glint and Windows version, graphics card and driver, processor, monitors, ffmpeg version, capture and replay buffer state, recent capture errors, the video encoder in use, memory use, language) and, unless you untick the box, the log's last 150 lines. Glint takes out your Windows name, your PC's name, the titles of clips and projects, and the names of files and folders first; the names of games, programs and sound devices stay. Nothing is sent until you press Send; it then goes through Glint's server to the developer's private Discord channel. One report per 30 seconds.

**Feedback.** The heart button beside it is Rate Glint: one to five stars, a comment and, if you want, how to reach you. Like a bug report it shows exactly what will be sent, nothing leaves the PC until you press Send, and it goes to the same place as the bug reports (no log file, only the Glint version and the language).

**Suggestions.** The light bulb button next to it takes an idea for Glint, your name if you want to be credited when the idea is added, and up to 3 screenshots. Add them from a file, paste them with Ctrl+V or drop them on the dialog. Glint shows what will be sent, and nothing leaves the PC until you press Send.

## Recommended settings, interface size, language

- Capture settings that suit this PC carry a blue outline; others offer "Use recommended". Choosing an encoder made for another brand of card, or the CPU encoder, asks first.
- Settings → Interface → Interface size scales the whole window (70 % to 150 %).
- The search box at the top of the Settings sidebar searches every page. A click on a result's title opens its page.
- Settings → Language switches language (English, Korean, Greek). Texts are looked up by their English wording in `ui/lang/<code>-*.js`; a text without a translation shows in English. `node tools/i18n-check.js ui ko` (or `el`) lists texts that still lack a translation.
- "Copy AI prompt" under Custom theme (CSS) copies a prompt that explains Glint's theme variables to an AI, so it can write a theme for you.

**Apply recommended settings.** The button at the top of Capture picks settings for this PC's graphics card, screen, memory and Windows version, lists every change with its reason, and applies them after you agree. Results differ from PC to PC.

## Plugins

**Tools → Plugins** lists the official plugins. Install puts one in `%APPDATA%\Glint\plugins\`; it works after a restart of Glint. A plugin can add its own page under Tools, sections in Settings, and actions for Keybinds. Each has a switch to turn it off without removing it.

Only official plugins can be installed from there for now. Glint downloads a plugin's files from this repository and installs them only if every file matches the listed size and SHA-256. Music Jam asks for a code and comes from Glint's server instead. Its source is not published. A plugin folder you put in `%APPDATA%\Glint\plugins\` by hand still loads and is marked as not from the marketplace. Plugins update themselves every 6 hours, never while they are in use; **Update plugins automatically** turns that off.

**Stream (preview).** Go live to Twitch, YouTube, Kick, TikTok or any RTMP server from a Stream page under Tools, with a "Start / stop streaming" keybind that also works while the window is closed. It streams a scene: the screen plus cameras, pictures and blur boxes, with Glint's desktop and microphone sound.

**Subtitles (preview).** "Make subtitles" in the editor's Overlays tab turns the speech in a clip into texts on the picture. Edit a line in the list, or move and retime it like any text. "Save .srt file" writes a subtitle file for the finished clip. Speech is read by [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) with Parakeet (English and European languages) or Whisper turbo (Korean, Japanese and others). They are downloaded from GitHub the first time (about 28 MB, then 490 or 560 MB) and then work without internet. The sound never leaves the PC.

For plugin authors and for publishing one: [plugins/README.md](../plugins/README.md).

## Blur

The Blur page has a live preview of the original and the blurred motion with the current settings. A line under it says when a combination would do nothing.

The Blur page has every setting of blur v2's config file, with blur's own names and defaults. Two are fixed: `preview` is off (Glint has no preview window) and `detailed filenames` is off (Glint names the output).

"Render with Blur" hard-links the clip into a private job folder with a generated `.blur-config.cfg` and runs `blur-cli` there; blur reads a config beside the input before its global one. The `-c` flag is not used: 1.92 hangs on it and 2.23 did not pick the file up. A render that prints nothing for 3 minutes is cancelled.

Blur must sit on a short path. Its bundled VapourSynth fails with "Failed to initialize VSScript" when the full path of its files nears Windows' 260-character limit.

**Stop at 960 fps.** With a multiplier as the interpolated rate, Glint lowers it so that interpolation never goes past 960 fps: a 240 fps clip gets 4x instead of 5x, and clips above 480 fps are not interpolated. Past that point the render only gets slower. Turn it off, or type the rate as a number, to get exactly what you ask for.

## Measured (RTX 5060 Ti, i5-11600, 2160×1440 @ 280 Hz)

Recorder cost while buffering, video + desktop audio + mic. CPU is the share of the whole 12-thread CPU.

| Output | Delivered fps | CPU | ffmpeg RAM | Glint RAM | NVENC load | 10 s clip save |
| --- | --- | --- | --- | --- | --- | --- |
| 1080×720 @ 60 | 60.0 | 0.95 % | 95 MB | 17 MB | 12 % | 0.86 s |
| 1620×1080 @ 60 | 59.9 | 0.81 % | 110 MB | 17 MB | 18 % | 0.92 s |
| 2160×1440 @ 60 | 59.7 | 0.71 % | 130 MB | 17 MB | 22 % | 0.67 s |
| 2160×1440 @ 120 | 119.9 | 1.21 % | 131 MB | 17 MB | 30 % | 0.61 s |
| 2160×1440 @ 240 | 239.9 | 1.69 % | 131 MB | 17 MB | 42 % | 0.85 s |
| 2160×1440 @ 280 | 280.1 | 1.77 % | 131 MB | 17 MB | 41 % | 1.08 s |
| 1620×1080 @ 280 | 280.0 | 2.03 % | 111 MB | 17 MB | 31 % | 1.11 s |

"Glint RAM" excludes the replay buffer itself, which is shown live in the status bar.

These rows were measured with an earlier capture chain that encoded every frame. The current chain drops duplicates, so its load is the same or lower (0.49 % CPU at 2160×1440 @ 60 on a quiet desktop).

10-minute run at 2160×1440 @ 60 (mostly static desktop): 60.00 fps over 616 s, 0.70 % CPU, 154 MB of video and 234 MB of audio in the buffer. Writing the 10-minute clip took 22 s, before the audio encoder was made about twice as fast.

Fixed bitrate was checked with a synthetic noise source: 50 Mbps asked, 54 Mbps delivered including MPEG-TS overhead. It was not measured on real footage.

Not measured: load while a GPU-bound game is running, and audio/video sync to the frame.
