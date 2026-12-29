> **Parked 2026-12-11.** Glint is Windows only for now. This page is kept for when Linux support comes back.

# Glint on Linux

Status: a first port. It builds, starts, records and clips on Linux, and the Windows build is untouched.
It was written for Bazzite (Fedora Atomic, KDE Plasma on Wayland) first. What was tested and what was
not is listed at the end. Every release has a Linux AppImage beside the Windows files.

## Install (Bazzite, Fedora, most desktops)

1. Download `Glint-linux-x86_64.AppImage` from the latest release
   (https://github.com/swamie/glint/releases/latest/download/Glint-linux-x86_64.AppImage),
   or build it: `tools/build-linux.sh appimage`.
2. `chmod +x Glint-linux-x86_64.AppImage`, then start it. On Bazzite, Gear Lever can add it to the menu.
3. The first start on Wayland shows the desktop's own "share your screen" dialog. Choose every screen
   you want to clip and keep "remember this" ticked. Later starts do not ask.
4. For clip keys that work inside every game, let Glint read the keyboard directly:
   Bazzite: `ujust add-user-to-input-group`, other systems: `sudo usermod -aG input $USER`.
   Sign out and in again. Without this Glint still gets keys, with the limits under "Keybinds".

A `.deb` and an `.rpm` are built too. On Bazzite the AppImage is the simple way: the system image is
read-only, so an rpm would have to be layered.

## Bazzite KDE with an NVIDIA card

This is the setup the port is aimed at first.

- Wayland session (Bazzite's default): the desktop shares the screen, GStreamer reads it and encodes
  with NVENC (`nvh264enc`). The frames are meant to stay on the card (`glupload`, shaders, encoder).
  If that chain gives no picture twice, Glint tries the same encoder through system memory, then x264.
  If GStreamer has no `nvh264enc`, ffmpeg's `h264_nvenc` encodes instead.
- X11 session: ffmpeg `x11grab` and `h264_nvenc`.
- Glint's window: WebKit's DMA-BUF renderer is turned off on NVIDIA (`WEBKIT_DISABLE_DMABUF_RENDERER=1`),
  which otherwise shows an empty window or a Wayland protocol error with NVIDIA's driver.
- Clip playback in the window: Glint allows WebKit's player to read `asset://` addresses
  (`WEBKIT_GST_ALLOWED_URI_PROTOCOLS=asset`; WebKitGTK 2.50+ refuses them otherwise and clips stay
  black at 0:00). On NVIDIA the window's player decodes on the CPU with openh264 instead of NVDEC or
  VA-API (`GST_PLUGIN_FEATURE_RANK`); `GLINT_WEBVIEW_HWDEC=1` keeps the GPU decoders.
- The AppImage is built on Ubuntu 24.04, so it needs a system at least that new (Bazzite and Fedora 40+ are).
- `glint.log` (`~/.local/share/Glint/glint.log`) names the encoder that passed its test and the whole
  GStreamer pipeline of each capture. Send it when something is off.
- `GLINT_PW_MAXRATE=1` asks KDE for no more pictures than the clip's frame rate. Worth trying on a
  high refresh monitor; it is off by default because it is unproven on KDE.

## The AppImage and the system's programs

The AppImage carries the libraries of Glint's window (WebKitGTK, GTK, GStreamer's plugins for the
window's sound and video). They are older than Bazzite's own. Every program Glint starts from the
system (ffmpeg, ffprobe, curl, gst-launch, parec, pactl) therefore gets an environment without the
image's paths (`plat::clean_env`): with them, ffmpeg and curl failed to start on Bazzite ("version
GNUTLS_3_7_7 not found", "undefined symbol nghttp2_option_set_...").

The window's interface sounds and clip playback use the GStreamer plugins inside the image (PulseAudio
output, MP4, OpenH264, NVDEC, AAC). FFmpeg's libraries are not among them: the build has no
`gstreamer1.0-libav`, and the workflow fails if a `libav*` file is found in the image.

## What Glint uses from the system

Glint ships none of these, and never downloads them on Linux:

| For | Program | Package |
| --- | --- | --- |
| Encoding, clips, exports | `ffmpeg`, `ffprobe` | ffmpeg (already on Bazzite) |
| Screen on Wayland | `gst-launch-1.0`, `pipewiresrc`, the desktop's portal | gstreamer1, pipewire-gstreamer, xdg-desktop-portal |
| Hardware encoding on Wayland | `vah264enc` (AMD, Intel), `nvh264enc` (NVIDIA) | gstreamer1-plugins-bad-free |
| Sound | `pactl`, `parec`, `paplay` | pulseaudio-utils (works with PipeWire) |
| Downloads, updates | `curl` | curl |

Settings, Components shows what is missing.

## Games at full frame rate: GPU Screen Recorder

On Wayland, OBS records the screen through the desktop portal and PipeWire, as Glint does, but it keeps every picture on the graphics card from PipeWire to the encoder. Glint does the same by running GPU Screen Recorder (Flathub `com.dec05eba.gpu_screen_recorder`, or the system's `gpu-screen-recorder`) in place of GStreamer. Settings, Components has an Install button for it (a user Flatpak, no password). With Capture method on Auto, Glint uses it whenever it is installed, and falls back to GStreamer if it gives no pictures twice.

- "GPU Screen Recorder (portal)": the screen the desktop shares. It asks once, then a kept token (`gsr-portal-<n>.token` in Glint's data folder) reopens it silently.
- "GPU Screen Recorder (monitor)": reads the monitor directly (KMS), every picture the card shows whatever the compositor sends. It asks for the password once for its small helper.

It writes Matroska to ffmpeg, which only repackages it (`-c:v copy`) and sets the H.264 level to 5.2 so the window's player can decode 1440p at 240 fps. Sound still comes from Glint's own PulseAudio capture. glint.log shows its frame rate lines ("GPU Screen Recorder: ... fps").

## The window's player and heavy clips

On NVIDIA the window decodes video on the CPU with openh264 (one core). A 1080p clip at 180 fps and 40 Mbit/s decodes at about a third of its speed, so the player showed some 30 pictures a second and fell behind. For clips over 75 fps, over 1080 lines or over 25 Mbit/s the player gets a light copy instead (`preview.rs`): 60 fps, at most 1080 lines, about 8 Mbit/s, all sound tracks copied. ffmpeg makes it (NVENC, else x264) at low priority the first time the clip is opened; the player moves over to it when it is ready. Copies live in `previews` in Glint's data folder, 3 GB at most. Exports, Blur and share links always read the clip itself. `GLINT_NO_PREVIEW=1` turns this off.

## How it works

| Part | Windows | Linux |
| --- | --- | --- |
| Screen | ffmpeg `gfxcapture` / `ddagrab` | Wayland: portal, PipeWire, GStreamer, then ffmpeg. X11: ffmpeg `x11grab` |
| Encoder | NVENC, AMF, Quick Sync, x264 | NVENC, VAAPI (AMD and Intel), x264 |
| Sound | WASAPI loopback (cpal) | monitor sources and playback streams through `parec` |
| Game sound only | per-process loopback | the game's playback stream (`parec --monitor-stream`) |
| Keybinds | keyboard hook | evdev, else the GlobalShortcuts portal (Wayland), else X11 raw keys |
| Windows, games | Win32 | X11 / XWayland (EWMH), `/proc`; Proton and Wine games are named by their `.exe` |
| Now playing | SMTC | MPRIS |
| Data folder | `%APPDATA%\Glint` | `~/.local/share/Glint` |
| Start at sign-in | Run key | `~/.config/autostart/glint.desktop` |
| Updates | zip swap | the AppImage replaces itself; deb and rpm copies are updated by the package manager |

Switches for trouble: `GLINT_FORCE_X11=1` (treat the session as X11), `GLINT_HOTKEYS=evdev|x11|portal`,
`GLINT_GST_KEEPALIVE=<ms>` (0 turns off re-sending the last picture on a still screen),
`GLINT_PW_MAXRATE=1` (frame-rate cap at the PipeWire source).

## Not the same as on Windows

- Wayland, screen: the desktop asks once which screens to share. Glint cannot skip that dialog.
- Wayland, GAME mode: a Wayland desktop shares whole screens, so GAME mode records the game's monitor,
  not its window alone. On X11 the window is recorded.
- Keybinds on Wayland without the `input` group: the desktop's global shortcuts (GlobalShortcuts
  portal) are used. KDE asks once to confirm Glint's shortcuts. The key is then taken from the game
  (it does not also type, e.g. "[") and a press with an extra modifier held does not count. X11 raw
  keys come last: KDE hides character keys such as "[" from them while another window is in front,
  so such a keybind typed into the game instead of clipping.
- Native Wayland windows are not listed (window list, game detection by window). Games run through
  XWayland or Gamescope's nested X server, so they are seen. Steam's Game Mode session (Gamescope as the
  whole desktop) is not supported yet: use Desktop Mode.
- The monitor preview in Settings is empty on Wayland.
- Program icons are not read from `.exe` files, and the product name of an `.exe` is not read.
- Exports and Blur use NVENC or x264. VAAPI is used for the replay buffer only.
- Blur: no installer. Install Blur for Linux yourself; its console mode is not used.
- Plugin sound "everything" includes Glint's own sounds.
- WebRTC: the WebKitGTK in the AppImage (Ubuntu's) is built without it, so `RTCPeerConnection` does not
  exist in the window. Glint makes Music Jam's connections itself. That part is not open source, so a Linux build
  from the public source has no jams.
  Plugins reach it as `c.rtc` (null where the page has WebRTC).
- Helper programs are ended when Glint exits or is signalled, but not when Glint is killed outright
  (Windows uses a job object for that).
- Store scan finds Steam and Heroic libraries. Epic, GOG, Xbox, EA and Ubisoft folders are Windows only.
- Controlled folder access, the yellow capture border and the WebView2 memory trim do not exist here.
- Capture priority: ffmpeg runs at normal priority (raising it needs rights a user does not have).

## Tested, and not

Tested in a container (Ubuntu 24.04, software rendering, no graphics card):

- The build, the `.deb` and AppImage bundles, and the self-tests `lincap`, `session`, `polls`, `jobs`, `audio`.
- The AppImage started in the same X11 session, recorded and saved a clip.
- X11 (Xvfb): the window opens, the replay buffer runs through `x11grab` and x264, desktop sound is
  recorded through PipeWire's PulseAudio server, the clip key (F8, X11 raw keys) saved a 25 s clip with sound.
- Wayland (headless sway): Glint starts, asks the portal, and handles its refusal. The chain
  PipeWire, GStreamer, Matroska, ffmpeg, MPEG-TS was run by hand against a PipeWire test source:
  60 fps, one keyframe a second.

Not tested, because it needs a real desktop or a graphics card:

- Bazzite itself, KDE's portal dialog and restore token, more than one monitor.
- VAAPI and NVENC, on both capture paths. The NVIDIA chain on Wayland (`glupload` into `nvh264enc`) was only
  checked up to the encoder: the GL part ran here with software rendering, the encoder needs the card.
- Glint's window on NVIDIA's driver.
- evdev keybinds, the GlobalShortcuts portal, the tray icon, start at sign-in.
- Game detection with real Steam and Proton games, game-only sound.
- The AppImage updating itself, the editor's exports, Blur, plugins, share links, Stream, Party.

Self-tests written around Windows paths (`capmode`, `import`, `deps`, parts of `buffer` and `update`)
do not pass on Linux and are not run there.
