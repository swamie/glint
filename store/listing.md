# Microsoft Store listing and submission

The texts of Glint's page in the Microsoft Store, for whoever submits it in Partner Center. Everything here must be true of the Store version.

## Store page

**Name:** Glint - Game Clipper (Store ID 9PJQGJSMTW32, https://apps.microsoft.com/detail/9PJQGJSMTW32)

**Category:** Photo & video

**Short description**

Press a key to save the last moments of your game as a clip. Then cut it and add text, music and motion blur.

**Description**

Three optional parts of Glint use software from other makers, and only when you add them: motion blur downloads Blur by f0e, the Subtitles plugin downloads the sherpa-onnx speech engine, and the Keystrokes plugin shows the online overlay at overlay.girlglock.com.

Glint keeps the last moments of your game or desktop ready while you play. Press F8 and they are saved as a clip.

Clips stay on your PC. You do not need an account.

- Edit on a real timeline: cut, speed up, zoom, and add text, blur boxes and music.
- Keep game, voice chat and microphone on separate tracks.
- Find clips by game, name them, and star the best ones.
- Compress a clip for Discord, export a GIF, or upscale for YouTube.
- Import clips from Medal, ShadowPlay, Outplayed and SteelSeries Moments.
- Pick a theme, change the colors, or write your own CSS.

Optional plugins, added from inside Glint:

- Stream: go live on Twitch, YouTube, Kick, TikTok or your own server.
- Subtitles: turn speech into subtitles, on your own PC.
- Vertical: turn a clip into a 9:16 video for TikTok, Shorts and Reels.
- Keystrokes: show the keys and mouse buttons you press.

Uninstalling Glint keeps your clips, but can delete your settings, clip names and stars.

Glint includes FFmpeg, licensed under the GPL version 3. Its licence and the details of its source code are in ffmpeg-LICENSE.txt and ffmpeg-SOURCE.txt in the app's folder.

Glint is free software under the GNU General Public License, version 3. The source code is at https://github.com/swamie/glint, under the tag of this version.

If you already use Glint from glintclip.com, the Store version copies your settings and clip list the first time it starts. Then remove the other one, so that only one of them starts with Windows.

**Search terms (up to 7):** clip, replay, game recorder, screen recorder, highlights, video editor, instant replay

**Screenshots:** `docs/images/library.webp`, `editor.webp`, `plugins.webp`, `themes.webp`, saved as PNG. **Store logos:** `store/art/` (`node store/art/make.js` for the two big ones, `node tools/logo.js` for the tiles).

**Korean and Greek:** `store/listing-ko-el.md`.

**System requirements:** Windows 10 version 2004 or newer, 64-bit. A graphics card with a hardware video encoder is recommended.

**Privacy policy:** https://glintclip.com/privacy.html

**Website:** https://glintclip.com

**Support:** https://github.com/swamie/glint/issues

**Licence terms:** GNU General Public License version 3, https://www.gnu.org/licenses/gpl-3.0.txt. Without terms of our own the Store's standard terms apply, and they forbid what the GPL allows.

## Pricing and availability

Free, all markets, public, discoverable, as soon as possible. No trial.

## Properties

Personal information: answer **Yes**, the app can send it. Bug reports can hold a contact the user types, and the Stream plugin signs in to accounts. Share links are switched off in this version, so the listing does not name them.

## Age rating questions

Answer for an app, not a game. Glint has no content of its own that needs a rating. Yes: users interact and share (live streaming, stream chat, music jams), users can block others and chat is moderated (the streamer can ban, time out and delete messages), and content outside the first download is reachable (plugins, stream chat). No: reporting users inside the app, limiting interaction to invited friends, purchases, gambling, location sharing, web browsing, and shared content as the main purpose.

## Why Glint needs runFullTrust

> Glint is a desktop screen recorder. It captures the screen and per-app sound through Windows' desktop APIs, runs FFmpeg as a separate program to encode video, uses a keyboard hook so the clip key works while a game is in front, and lists running programs to tell which game is being played. These need a full-trust desktop app. Glint never asks for administrator rights.

`microphone` is for the user's own voice track. It can be turned off in Glint.

## Notes for the reviewer

> No account is needed.
>
> 1. Start Glint. Clipping starts with the switch in the top bar.
> 2. Wait ten seconds, then press F8. A clip appears in the Library.
> 3. Click the clip to open it in the editor.
>
> The package includes FFmpeg. Glint does not update itself: updates come from the Store.
>
> Optional downloads, each started by the user:
> - Blur (motion blur), from its maker's GitHub releases. It installs for the current user, without administrator rights. Settings, Components.
> - Plugins, from Glint's own list. They are written by Glint's developer, and add the features named in the description. Plugins the user added also update themselves.
> - The list also shows Music Jam, a plugin still in private testing that needs an invite code. Nothing else depends on it.
> - The Keystrokes plugin opens the web page overlay.girlglock.com in its own window.
> - The Subtitles plugin's speech engine and speech model, from their maker's GitHub releases.
>
> Glint checks every downloaded file against a SHA-256 checksum and discards it if it does not match.

## Before you submit

1. `store/identity.json` holds the values from Partner Center (Product identity). Change it only if they change there.
2. Turn on Developer Mode (Settings, System, For developers) and quit Glint from its tray icon. Run `.\store\package.ps1`, then `.\store\test-package.ps1`. It must pass. `-Local` builds a package that is only for trying. The certification kit is part of the Windows SDK and needs an administrator window: with the SDK installed, run `store\certify.ps1` there. Microsoft runs the same checks after you submit.
3. Run `.\store\test-package.ps1 -Keep`, which leaves the package installed, and check:
   - a game records, F8 saves a clip with sound, and the clip opens in the editor;
   - Start with Windows works after signing out and in, and Glint starts in the tray;
   - Blur installs and renders a clip, and one plugin installs;
   - with GlintSetup.exe's Glint installed first, its settings and clips show up, and still do after that Glint is removed;
   - after uninstalling, the clips are still in their folder.
4. swamie/glint must have a tag with this version (for example `v2.7.7`) that holds the source you built from, so that the source link in the description is true. The release makes that tag.
5. Upload the `.msix` and submit.

## Updating

Raise the version as for any release, run `.\store\package.ps1`, and upload the new package. The Store refuses a version it already has.

If Microsoft objects to a download, leave that part out of the Store version and submit again.
