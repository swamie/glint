<p align="center">
  <img src="docs/images/icon.png" alt="Glint" width="96" />
</p>

<h1 align="center">Glint</h1>

<p align="center">
  <strong>Lightweight clipper with everything you need.</strong><br/>
  Press a key to record the last moments of your game or desktop.
</p>

<p align="center">
  <a href="https://github.com/swamie/glint/releases/latest"><img alt="Download the latest release" src="https://img.shields.io/badge/Download-latest%20release-62b6f7?style=flat-square" /></a>
  <img alt="Windows 10 and 11" src="https://img.shields.io/badge/Windows-10%20%7C%2011-62b6f7?style=flat-square" />
</p>

<p align="center">
  <a href="https://github.com/swamie/glint/releases/latest/download/GlintSetup.exe"><strong>Windows</strong></a> ·
  <a href="https://apps.microsoft.com/detail/9PJQGJSMTW32">Microsoft Store</a> ·
  <a href="https://glintclip.com">glintclip.com</a> ·
  <a href="docs/guide.md">Guide</a>
</p>

<p align="center">
  <img src="docs/images/library.webp" alt="Glint's library with clips sorted by game" />
</p>

## Features

<table>
<tr>
<td width="40%" valign="middle">

### Inbuilt Editor

Cut, speed up, zoom, add text, blur and music on a real timeline. Game, voice chat and mic stay on separate tracks.

</td>
<td width="60%"><img src="docs/images/editor.webp" alt="Editor" /></td>
</tr>
<tr>
<td width="40%" valign="middle">

### Build on what you need

Optional plugins for streaming, subtitles and vertical videos for TikTok, Shorts and Reels.

</td>
<td width="60%"><img src="docs/images/plugins.webp" alt="Plugins" /></td>
</tr>
<tr>
<td width="40%" valign="middle">

### Personalisation

Pick a theme, change the colors, or write your own CSS.

</td>
<td width="60%"><img src="docs/images/themes.webp" alt="Themes" /></td>
</tr>
</table>

**Native rendering.** Add interpolated motion blur and colour correction to your clips. It renders on your own PC.

<p align="center">
  <img src="docs/images/before-after.webp" alt="A clip before and after motion blur, and before and after colour correction" />
</p>

**Light on your PC.** Glint uses about a third of the resources of apps like Medal, and about 1% CPU while it waits for your key.

It also has compress for Discord, GIF export, upscale for YouTube, and import from Medal, ShadowPlay, Outplayed and SteelSeries Moments.

## Install

1. Download [GlintSetup.exe](https://github.com/swamie/glint/releases/latest/download/GlintSetup.exe).
2. Run it. If Windows shows "Windows protected your PC", choose More info, then Run anyway. Windows flags it because Glint is [unsigned](https://learn.microsoft.com/windows/apps/package-and-deploy/smartscreen-reputation). If Microsoft Defender blocks Glint, the installer's optional Windows Security page can add the Glint folder to Defender's exclusions ([details](docs/guide.md)).
3. Press `F8` in a game.

Each [release](https://github.com/swamie/glint/releases/latest) lists the SHA-256 of its files. To compare your download: `Get-FileHash GlintSetup.exe` in PowerShell.

Glint updates itself.

More in the [guide](docs/guide.md). Writing a plugin? See [plugins/README.md](plugins/README.md).

## Source code

Glint is free software, and its source code is in this repository. Each version from 2.7.7 on (Glint shows it as 2.1.6) has a tag with its number, and the tag holds its source. The older tags hold none. Glint shows the address for your version under Settings, Credits.

| What you have, from 2.7.7 on | Its source |
| --- | --- |
| Glint from the installer or the ZIP, and `GlintSetup.exe` itself | the tag of that release, named on the [release page](https://github.com/swamie/glint/releases) |
| Glint from the Microsoft Store | the tag that `SOURCE.txt` in the app's folder links to. FFmpeg comes with this version, and its source is described in `ffmpeg-SOURCE.txt` |
| FFmpeg and Blur that the installer downloaded | their makers: [FFmpeg's build](https://github.com/GyanD/codexffmpeg/releases) and [Blur](https://github.com/f0e/blur) |

Music Jam is a separate plugin that needs a code. It is not in this repository, and its source is not published ([NOTICE](NOTICE)).

To build Glint yourself, see [docs/dev.md](docs/dev.md). To help, see [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

Copyright (C) 2026 the Glint developers. Glint is under the [GNU General Public License, version 3](LICENSE), and comes without any warranty. Its own files may also be used under any later version. [NOTICE](NOTICE) lists the few files with other terms, such as fonts and pictures of games.

The licence does not cover the name Glint or the star logo. If you pass on a changed version, give it another name and logo, and please run your own server for it ([server/](server), which holds everything but Music Jam's part).

## Credits

Glint is built on other people's work: FFmpeg, Blur by f0e (tekno), Tauri, RNNoise, sherpa-onnx and more. The full list with licences is at [glintclip.com/credits](https://glintclip.com/credits.html), in the app under Settings, and in `THIRD_PARTY_LICENSES.txt` beside Glint.exe.

<p align="center">
  <sub><a href="https://glintclip.com">glintclip.com</a> · Found a bug? Use the bug button in the app.</sub>
</p>
