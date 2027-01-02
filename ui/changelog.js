"use strict";

const wnReleases = () => [
  {
    version: "2.7.10", date: "2027-01-02",
    new: [
      { title: t("Separate tracks"), text: t("The game, Discord and everything else each get a track of their own in clips and recordings. Mute one in the editor and only that one is gone. You find the switch under Settings, Audio.") },
    ],
    improved: [
      t("The Export button shows the size, the frames a second and the file size you will get."),
      t("Glint asks before it replaces a clip with one of lower quality."),
      t("The tracks of the game and of single programs are exactly in time with the rest."),
    ],
    fixed: [
      t("A recording that starts while nothing moves on the screen no longer fails."),
      t("Keys you press after closing the export menu no longer choose another preset."),
      t("Older and newer clips in one project each play all of their sound once."),
    ],
  },
  {
    version: "2.7.9", date: "2027-01-01",
    new: [
      { title: t("Test your Streamlabs widgets"), text: t("Select a widget in Record or Stream, open Properties and press Follow, Tip or Raid. The alert plays in the preview.") },
    ],
    improved: [
      t("Projects with many clips are much lighter. Adding a clip no longer loads all pictures again."),
      t("The picture no longer stops for a moment at every cut in the editor."),
      t("Dragging the playhead over a long project shows pictures on the way."),
    ],
    fixed: [
      t("A window in which nothing worked could stay after Glint was opened twice in a row. That no longer happens."),
      t("Each clip on the timeline shows its own picture."),
      t("A zoomed clip stays zoomed in the preview while the next clip loads."),
      t("Visibility and category can be chosen again in the menu above the preview."),
      t("The settings of Record and Stream stay where they are when you choose something."),
      t("X, Y, W and H no longer cover their numbers."),
    ],
  },
  {
    version: "2.7.8", date: "2026-12-30",
    new: [
      { title: t("Move sources exactly"), text: t("Arrow keys move a source, Shift moves it further. Sources catch each other's edges, also while you size them.") },
      { title: t("Gain and Mono for your microphone"), text: t("In the filters of the mixer. Gain makes a quiet microphone up to 30 dB louder. Mono puts a voice that is only on one side on both.") },
      { title: t("Mouse buttons as keybinds"), text: t("Buttons 3, 4 and 5 work for every keybind, also for push to talk.") },
    ],
    improved: [
      t("Recordings, streams and clips move more evenly, above all on monitors with a high refresh rate."),
      t("If the graphics card's encoder fails, a recording or stream goes on with another one."),
      t("On a slow connection the bitrate drops sooner, and TikTok's picture has its own. Viewers see fewer frozen pictures."),
      t("You hear a sound when a recording or stream ends by itself, and Glint tells you why."),
      t("A recording stops in time when the drive is almost full, and the PC stays awake while you record."),
      t("MP4 recordings are ordinary MP4 files, and their markers are where you set them."),
      t("The mixer shows dB and is fine down to quiet. You hear a change while you drag."),
      t("Removing a source asks first, and Ctrl+Z brings it back within a minute."),
      t("When Glint's YouTube allowance for the day is used up, you can still go live there with your stream key."),
    ],
    fixed: [
      t("The sound no longer crackles or sounds rough, and nothing is heard twice in a stream."),
      t("Push to talk keeps the first and last word, and mute works the moment you press it."),
      t("A paused recording no longer holds sound from the pause."),
      t("With noise suppression, a microphone that is only on one side is no longer half as loud."),
      t("Colors are right in scenes and in JPG screenshots."),
      t("Text, chat, color correction and mirrored sources look the same in the preview and in the recording."),
      t("Scenes from OBS keep the place and size of their sources."),
      t("A YouTube stream that has ended no longer comes back by itself."),
      t("Twitch and Kick chat come back after a lost connection."),
      t("The screenshot editor tells you when it cannot open or save an edit."),
    ],
  },
  {
    version: "2.7.7", date: "2026-12-29",
    new: [
      { title: t("Docks that work like OBS"), text: t("Drag a dock by its title in Record or Stream. Put it beside another one, on it as a tab, or let it float.") },
    ],
    improved: [
      t("Glint is open source now. The code is on GitHub."),
      t("The live preview is as sharp as your screen, and rests while nothing on it changes."),
      t("The preview goes on while you change the size of the window."),
      t("Headings are in normal lettering."),
    ],
    fixed: [
      t("The live preview finds the right screen on a PC with two graphics cards."),
      t("A source no longer sticks to the mouse after you let go outside the window."),
    ],
  },
  {
    version: "2.7.6", date: "2026-12-29",
    fixed: [
      t("The Filters and Properties popups of Record and Stream have a solid background, and everything in them fits."),
      t("The sound filters show again in Studio Mode."),
    ],
  },
  {
    version: "2.7.5", date: "2026-12-29",
    new: [
      { title: t("New screenshot editor"), text: t("Full window, with layers, filters, backgrounds and templates. A saved edit can be opened again.") },
      { title: t("Clips as MP4 or MKV"), text: t("Clip format in Settings, Capture. MP4 stays the default.") },
      { title: t("Streams come back by themselves"), text: t("After a lost connection, a crash or a restart, Stream goes on with the same stream.") },
      { title: t("Title, category and tags on the preview"), text: t("Change them for Twitch, YouTube and Kick, also while you are live.") },
      { title: t("Streamlabs widgets, themes and OBS scenes"), text: t("Paste widget links, or drop a theme or an OBS scene file on the preview.") },
    ],
    improved: [
      t("The Game, Discord and app tracks hold only their own sound, in clips and in recordings."),
      t("The Record button saves the game, Discord and apps as tracks of their own."),
      t("A stream starts faster and uses less of the processor."),
      t("After a screenshot, a small preview in the corner has Edit, Copy and Delete. Settings, Interface turns it off."),
      t("What's new is now called Changelog and has a new look."),
    ],
    fixed: [
      t("A full-screen app in front of a game no longer takes the Game track."),
      t("One slow platform no longer holds up the others."),
      t("A scene with a video keeps its frame rate, and the video's sound stays in step."),
      t("The live preview no longer uses more and more memory while it is open."),
    ],
  },
  {
    version: "2.7.4", date: "2026-12-27",
    improved: [
      t("Glint opens at once when you closed it a short while ago. It stays ready in the tray for up to 30 minutes, and makes room when a game starts."),
      t("The window opens sooner when Glint has just started with Windows."),
    ],
  },
  {
    version: "2.7.3", date: "2026-12-26",
    improved: [
      t("Settings, Appearance shows a CSS theme as it really looks: the preview, dark or light, and the background."),
      t("Shorter texts in the tour, bug report, feedback and import."),
      t("The taskbar icon is as slim on a screen at 100 % as at 125 %."),
      t("Reload icon works at once."),
      t("Glint is quicker after it was in the background, and a playing clip uses less of the graphics card."),
    ],
    fixed: [
      t("A pinned taskbar icon no longer goes blank, and Reload icon repairs one that did."),
      t("A themed icon can be seen on a light and on a dark taskbar."),
      t("The tour's outline fits the button it points at."),
      t("The editor's drawing toolbar no longer puts the trash icon on a second line."),
    ],
  },
  {
    version: "2.7.2", date: "2026-12-26",
    new: [
      { title: t("Make your own theme"), text: t("One color, a gradient or soft spots, in Settings, Appearance. No CSS needed.") },
      { title: t("Tap or hold a key"), text: t("One key can do two things. Tap it for a clip, hold it to record.") },
      { title: t("Simpler settings"), text: t("Every subject has its own page. Clips and recordings share the Capture page.") },
    ],
    improved: [
      t("Versions have new names. This one is 2.1.1, and 2.7.1 is now called 2.1.0."),
      t("A library with thousands of clips opens faster and uses far less memory."),
      t("A new version that keeps crashing is undone by itself."),
      t("Get new versions early in Settings, Updates gives you a version a day or two sooner."),
      t("ffmpeg is a 106 MB download instead of 266 MB, and goes on after a lost connection."),
      t("The installer only adds Blur when you tick it."),
      t("Buttons that restart Glint ask first while a stream, a recording, a Music Jam or a render is running."),
      t("A bug report can be sent without a text, and leaves out names, titles and file names."),
      t("The tour is five short cards."),
      t("New logo and pause button."),
      t("The sound settings lost some rows: screenshot volume, interface sound style, pointer sounds and cutting a sound file."),
    ],
    fixed: [
      t("Recording with the graphics card works on GeForce GTX 900 and 10 cards."),
      t("Glint switches to another way of recording when an AMD or Intel encoder refuses the screen's picture."),
      t("A recording begins with a moving picture and its sound."),
      t("Every clip that could not be saved plays the failure sound."),
      t("Crossfades, zooms, pushes and slides keep the clip's color, canvas and speed in the export."),
      t("Text and pictures keep their color with Export and render with Blur."),
      t("Fades of text and pictures export at the clip's frame rate."),
      t("AV1 for recordings is gone, because it never worked. Recordings that used it are HEVC now."),
      t("A plugin that freezes the window is left out at the next start."),
    ],
  },
  {
    version: "2.7.1", date: "2026-12-25",
    improved: [
      t("Glint checks that a new version starts before it switches to it, and goes back if it does not."),
      t("The editor runs smoother with a large library."),
      t("The PC stays awake until an export is done."),
      t("Settings, Keybinds tells you when a game that runs as administrator blocks your keybinds."),
      t("A clip that could not be saved now has its own sound."),
      t("With polls on, the developer can now count how many copies of Glint are in use. No IP address is kept. Turn it off in Settings, Updates."),
      t("Glint asks before you quit while a stream, a recording or a render is running."),
    ],
    fixed: [
      t("A web page in a scene can no longer reach files on your PC."),
      t("Exports with several pieces keep their quality with a set bitrate or file size."),
      t("The File size setting keeps clips with several sound tracks under the limit."),
      t("Closing the window no longer loses an unsaved edit, a setting you just changed or the last steps of an export."),
      t("Renaming a clip in the editor no longer breaks its export."),
      t("A sound track you deleted in a project stays deleted."),
      t("The record and go-live keybinds work while Glint is in the tray."),
      t("Clipping comes back after a recording or stream, also when you closed the window."),
      t("Chat, alerts and web pages go on when you close the window during a stream."),
      t("A stream keeps trying to reconnect for 10 minutes when your internet drops."),
      t("Recordings set to Same as clips keep their sound after a still screen."),
      t("A change of refresh rate no longer empties the replay buffer."),
      t("Glint goes back to the graphics card after a short driver problem."),
      t("GAME mode records a second game that opens at the same size."),
      t("A power cut no longer empties your project list, and a stopped import leaves no half clips."),
      t("The Stream add-on no longer loses your Twitch sign-in."),
    ],
  },
  {
    version: "2.7.0", date: "2026-12-24", gold: true,
    new: [
      { title: t("Save your CSS as a theme"), text: t("Save as new preset in Settings, Appearance keeps a custom CSS theme with its real colors. Every theme tile now looks like its theme.") },
      { title: t("Rename in the editor"), text: t("Double-click the name at the top of the editor to rename the clip or project.") },
      { title: t("Cancel exports from Renders"), text: t("A running export has a Cancel button in the Renders list, also after you closed the window and opened it again.") },
    ],
    improved: [
      t("Projects with several clips export much faster."),
      t("Colors you pick in Settings, Appearance win over a theme's CSS, and text on them stays readable."),
      t("Cancelling the export of a project works right away."),
    ],
    fixed: [
      t("Exporting a project with many clips and sound tracks no longer fails."),
      t("Trimmed clips show the right part and stay in sync when a project is exported."),
      t("Some clips could not be exported with a gap on the timeline."),
    ],
  },
  {
    version: "2.6.0", date: "2026-12-22", gold: true,
    new: [
      { title: t("Suggest an idea"), text: t("The light bulb in the top bar sends your idea for Glint to the developers, with up to 3 screenshots.") },
      { title: t("Tidier clip names"), text: t("The file type, like .mp4 or .gif, moved from a clip's name to the details under it. File extension on clips in Settings, Appearance turns it off.") },
      { title: t("Web pages in your recording"), text: t("Add a web page, such as an overlay or a chat box, to a scene. On the Record page, add a source and pick Browser.") },
      { title: t("Right-click the canvas"), text: t("On the Record page, right-click the picture to fit, stretch, flip, turn, copy or rename the source you picked.") },
      { title: t("Alerts window in Stream"), text: t("The Stream add-on has an Alerts window. Set the text, picture, sound and animation of each alert and test it.") },
    ],
    improved: [
      t("Clip details in the clip viewer are on for everyone. You can turn them off in Settings, Appearance."),
      t("Custom CSS themes keep Glint's own corners, and their text stays readable."),
      t("The Record page and the Stream add-on have a sharper preview, sound meters that are always live, and take any bitrate you type."),
      t("Glint asks whether to pause clipping when a recording or a stream starts."),
      t("When a game blocks its own sound, clips in GAME mode use the desktop's sound instead."),
      t("The guide and the privacy page list everything Glint does online."),
    ],
    fixed: [
      t("Clips no longer drop out of the library after a power cut, on a full disk, or when the clips folder is away for a moment."),
      t("Sound in clips could run a little late after a short stall."),
      t("Game sound in clips was doubled, the second time a little late, when voice chat or music was louder than the game."),
      t("The picture of a clip could freeze when the game changed size or went full screen during it."),
      t("Recording and streaming work again with ffmpeg 9.1, the version Glint installs."),
      t("Pausing or splitting a recording no longer makes it hang, and short pauses are left out of the file."),
      t("Exports with a light effect or warmer colors work again."),
      t("The microphone filters on the Record page can be switched on."),
      t("Glint asks before you leave a clip with edits that are not saved."),
    ],
  },
  {
    version: "2.5.0", date: "2026-12-22", gold: true,
    new: [
      { title: t("Recording page"), text: t("Recording is built into Glint now. The new Recording page under Tools has scenes, sources, a mixer and filters, and the Record button in the top bar records what it sets.") },
      { title: t("Text mask"), text: t("A new Text mask overlay in the editor fills the picture with a color and shows your clip only through the letters.") },
      { title: t("Rotate, scale and fit the canvas"), text: t("Turn and scale each piece on the editor canvas. Pick None as the background to fit the canvas to the picture, with no black bars.") },
      { title: t("Color keyframes"), text: t("Color adjustments in the editor can change over time with keyframes.") },
      { title: t("Duplicate clips"), text: t("A new Duplicates filter in the library shows clips you have more than once.") },
      { title: t("Screenshot sound"), text: t("Screenshots can have their own sound, volume and sound file. Find it in Settings, Audio and sounds.") },
    ],
    improved: [
      t("The top bar is tidier: Pause, Screenshot and Record sit in one group, and a new version shows as a dot on the logo and at the top of What's new."),
      t("The clip viewer has a smaller header. Turn on Clip details in Settings, Appearance to see resolution, frame rate, length and size."),
      t("Capture, the editor, exports and the library are faster."),
      t("GAME mode says why the whole monitor is recorded when the game's window cannot be recorded alone."),
    ],
    fixed: [
      t("Importing two copies of a file into one folder no longer fails with \"File exists\"."),
      t("Undo works for edits that only change markers or row names in the editor."),
      t("A single full-length clip in the editor keeps its fades and zoom."),
      t("Uninstalling one copy of Glint keeps another copy's start with Windows entry."),
    ],
  },
  {
    version: "2.4.0", date: "2026-12-16", gold: true,
    new: [
      { title: t("Keybinds on any keyboard"), text: t("Keybinds now work on Swedish and other non-US keyboard layouts, including å, ä and ö."), go: "keybinds", label: t("Open Keybinds") },
      { title: t("Text alignment"), text: t("Line up text in the editor to the left, center or right. Find it under Overlays, Text.") },
      { title: t("New Overlays panel"), text: t("The Overlays panel in the editor shows only the settings of what you selected, in Content, Timing, Style and Animation. Select several overlays at once, and press Ctrl+D to duplicate.") },
      { title: t("Compact Pause button"), text: t("Make the Pause button in the top bar icon only. Right-click it, or go to Settings, Appearance.") },
    ],
    improved: [
      t("The Keybinds page is tidier and shows key names for your keyboard layout."),
    ],
    fixed: [
      t("The box that asks about an unsaved edit is tidier, and its Export button is readable on every theme."),
    ],
  },
  {
    version: "2.3.0", date: "2026-12-15", gold: true,
    new: [
      { title: t("Record"), text: t("Record for as long as you like with the Record button in the top bar. Pause, resume, split into a new file and drop markers, each with its own key.") },
      { title: t("Minimize to tray when a game starts"), text: t("Glint can hide in the tray when a game starts and come back when it closes. Clips from that session get an outline in the library. Turn it on in Settings, General.") },
      { title: t("Keystrokes add-on"), text: t("A new add-on shows the keys and mouse buttons you press on your screen, so they are in your desktop clips and streams.") },
      { title: t("Recording in the Stream add-on"), text: t("The Stream add-on has a Record page with a scene preview, its own recording quality, separate sound tracks, 120 and 144 fps, sound and picture filters, push to talk and markers.") },
    ],
    improved: [
      t("Export and render with Blur keeps your clips' highest frame rate."),
      t("The Export box in the editor is shorter."),
      t("The welcome tour ends with a Startup step for Start with Windows and the tray option."),
      t("Safer add-on publishing and updated parts under the hood."),
    ],
    fixed: [
      t("The picture no longer freezes after you jump to a spot and press play, in the editor and the viewer."),
    ],
  },
  {
    version: "2.2.3", date: "2026-12-13",
    new: [
      { title: t("Rotate the picture"), text: t("Turn the whole picture in the editor: Rotate left or right 90°, or any angle, with Zoom to fill to hide the corners. Find it under Clip, Canvas, or right-click the picture.") },
    ],
    improved: [
      t("The playback controls hide while you select, move or arrange something on the picture."),
    ],
  },
  {
    version: "2.2.2", date: "2026-12-13",
    new: [
      { title: t("Pick your language in Setup"), text: t("The installer has a language list on its first page. Glint starts in the language you pick.") },
      { title: t("Windows Security option in Setup"), text: t("Setup can ask Microsoft Defender to stop scanning the Glint folder. The box is off unless you tick it, and uninstalling Glint removes it again.") },
    ],
    improved: [
      t("Setup checks every download it makes before installing it."),
      t("Glint's files now show Glint as the publisher in Windows."),
    ],
    fixed: [
      t("Fewer false virus warnings when you download or update Glint."),
    ],
  },
  {
    version: "2.2.1", date: "2026-12-13", gold: true,
    new: [
      { title: t("Snapping"), text: t("In the editor, texts and shapes snap to the center, the edges, the safe margins and other items while you move them. Hold Alt to move freely, or turn Snapping off on the toolbar."), go: "editor", label: t("Open the editor") },
      { title: t("Stream to many sites at once"), text: t("The Stream add-on goes live on Twitch, YouTube, Kick, TikTok and your own server at the same time. TikTok gets a tall picture of its own.") },
      { title: t("Record while you stream"), text: t("The Stream add-on has a Record button and live sound meters in its mixer.") },
      { title: t("Chat and alerts on stream"), text: t("Show chat, follows, subs and other alerts on your stream, and let viewers use chat commands such as !clip.") },
    ],
    improved: [
      t("Sign in with Kick in the Stream add-on, and read Kick chat."),
      t("glintclip.com has a privacy policy and terms of use."),
    ],
    fixed: [
      t("Disconnecting Twitch in the Stream add-on now signs Glint out of your Twitch account too."),
    ],
  },
  {
    version: "2.2.0", date: "2026-12-13", gold: true,
    new: [
      { title: t("Transitions"), text: t("In the editor, click the diamond on a cut to add a dip to black or white, a flash, a zoom, a push, a slide or a crossfade. You can also drag one from the Effects tab onto a cut."), go: "editor", label: t("Open the editor") },
      { title: t("Impact glow"), text: t("A colored glow around the edges of the picture that flashes in and out on a big moment. Find it on the Effects tab."), go: "editor", label: t("Open the editor") },
      { title: t("Export settings"), text: t("The editor's Export tab lets you pick the resolution, frame rate, codec, quality, format, sound, file name and folder, and save your own presets."), go: "editor", label: t("Open the editor") },
      { title: t("Copy and paste between projects"), text: t("Duplicate a project, and copy clips, sounds, texts, effects and markers from one project into another with Ctrl+C and Ctrl+V."), go: "editor", label: t("Open the editor") },
      { title: t("Loop button"), text: t("The player's Loop button plays a clip forever or a set number of times. Right-click it to pick how many.") },
      { title: t("Drag clips out"), text: t("Drag clips from the library straight into Discord, Explorer or another app."), go: "library", label: t("Open the library") },
      { title: t("Clip key mode"), text: t("Choose whether the clip key saves on a single press, a double tap or when you hold it."), go: "capture", label: t("Open the setting") },
      { title: t("Move clips to any drive"), text: t("Folder, then Another drive or folder moves clips anywhere. They stay in your library."), go: "library", label: t("Open the library") },
    ],
    improved: [
      t("The Effects tab shows each effect as a tile."),
      t("Trimmed and edited clips get one clean name, such as Ace (edited)."),
      t("The Pause button animates, the screenshot button can be removed with a right-click, and the RAM tooltip is easier to read."),
      t("The Music Jam join code is spaced the same for everyone."),
    ],
    fixed: [
      t("Blur no longer smears the picture like paint when the clip has a color look. Color now goes on after Blur."),
      t("Smaller fixes in the editor and exports."),
    ],
  },
  {
    version: "2.1.0", date: "2026-12-12",
    new: [
      { title: t("Screenshot editor"), text: t("Crop and turn a screenshot and mark it up with arrows, boxes, text and pixelate. Open a screenshot and press Crop and edit, then save a copy, replace the original or copy it."), go: "library", label: t("Open the library") },
      { title: t("Screenshots of any monitor"), text: t("The screenshot key takes the monitor your mouse is on. Right-click the camera button in the top bar to pick a monitor or all of them."), go: "keybinds", label: t("Set a key") },
      { title: t("Markers"), text: t("In the editor, press M to put a marker at the playhead, even while it plays. Markers stay in place when you move or cut clips. Drag a flag to move it and double-click it to name it."), go: "editor", label: t("Open the editor") },
      { title: t("Move many blocks at once"), text: t("Ctrl+click, Shift+click or drag a box to select several color blocks, texts or shapes on the editor timeline, then drag them together."), go: "editor", label: t("Open the editor") },
    ],
    improved: [
      t("Thumbnails show for clips that had none, such as some clips from the NVIDIA app."),
      t("When thumbnails cannot be made, the message says why in one line, and Copy details lists every reason."),
      t("In the editor, muting the selected sound is now Shift+M."),
    ],
    fixed: [
      t("The editor preview could show the wrong part of a clip after a cut."),
      t("An added song stuttered at cuts in the editor preview. It now plays straight through."),
      t("Projects with a color block open again."),
    ],
  },
  {
    version: "2.0.0", date: "2026-12-11", gold: true, confetti: true,
    new: [
      { title: t("Glint 2"), text: t("A big update with screenshots, a smarter library, program audio tracks and a lot of polish. Thanks for clipping with Glint.") },
      { title: t("Screenshots"), text: t("Take a still picture of your screen with the camera button in the top bar or with its own key. Screenshots go in your library next to your clips, as PNG or JPG."), go: "keybinds", label: t("Set a key") },
      { title: t("GIFs in the library"), text: t("Exported GIFs show in the library with a GIF badge and play in their own viewer. The Show filter lists only clips, GIFs or screenshots."), go: "library", label: t("Open the library") },
      { title: t("Filter by how a clip was made"), text: t("The library's filters can show only trimmed clips, clips rendered with Blur or clips you edited."), go: "library", label: t("Open the library") },
      { title: t("Freeze frame"), text: t("In the editor, press H or right-click the timeline to hold the picture at the playhead for 2 seconds. Drag its ends to make it longer or shorter."), go: "editor", label: t("Open the editor") },
      { title: t("Folder icons"), text: t("Right-click a folder in the library and pick an icon for it.") },
      { title: t("Discord and program audio"), text: t("Record Discord, or any program you add with the + button, on its own audio track, so you can turn it down or mute it in the editor."), go: "settings:audio", label: t("Open the setting") },
      { title: t("Interface sound styles"), text: t("Interface sounds have a Style picker: Soft, Creamy, Breeze, Glass and Wood.") },
      t("The Stream plugin has a Studio with scenes, text, fades and a mixer, plus Twitch chat with mod tools. Update it under Tools, then Plugins."),
    ],
    improved: [
      t("Backdrops use much less of your computer and look the same."),
      t("Settings are easier to read, and picking a section glides straight to it."),
      t("Export with Blur keeps only the blurred clip. A setting keeps the plain export too if you want both."),
      t("In the editor, Done and Close offer to export a clip edit you have not saved."),
      t("The editor is quicker on big projects."),
      t("Blur has a new icon."),
    ],
    fixed: [
      t("The GAME button works again. With no game running it says so and lets you add one, with the real program icons."),
      t("When the graphics card cannot record, Glint shows why and stops trying again and again."),
      t("Clips on a drive that is unplugged keep their details in the library."),
      t("Updates that cannot be checked are not installed."),
      t("Smaller fixes in the editor and exports."),
    ],
  },
  {
    version: "0.1.79", date: "2026-12-07",
    new: [
      { title: t("Fade a clip's sound"), text: t("In the editor, drag the dot at a top corner of a clip on an audio track to fade its sound in or out."), go: "editor", label: t("Open the editor") },
      { text: t("On Linux with an NVIDIA card, a new setting under Startup draws the window with the graphics card for smoother playback in the editor. It is experimental and off by default."), go: "settings:general" },
    ],
    fixed: [
      t("On Linux, the editor's sound stops the moment you pause and stays in step with the picture."),
      t("On Linux, a clip's sound no longer stays silent in the editor after jumping to another place."),
      t("A phone video in a project no longer shrinks the other clips in the export."),
      t("On Linux, Blur keeps the sound in step on clips Glint records, its progress bar moves, and a failed render says what is missing."),
    ],
  },
  {
    version: "0.1.78", date: "2026-12-06",
    fixed: [
      t("On Linux, the editor plays more smoothly and scrubbing shows pictures while you drag."),
      t("On Linux, Glint is lighter in the background and makes no preview copies during a game."),
      t("On Linux, a program chosen for GAME mode by its file is found."),
      t("On Linux, games get their icons."),
      t("On Linux, clipping no longer asks the sound system for changes every few seconds."),
      t("On Linux, audio settings say System default, and bug reports hide your home folder."),
    ],
  },
  {
    version: "0.1.77", date: "2026-12-06",
    fixed: [
      t("On Linux, video in the editor no longer repeats one stretch or plays choppy."),
      t("A video dropped on an empty project now goes on the timeline."),
      t("Files with # or ? in their name can be dropped into the editor."),
      t("On Linux, Proton games are recognised as games."),
    ],
  },
  {
    version: "0.1.76", date: "2026-12-06",
    new: [
      t("New projects open with an empty timeline, so you can start with text, pictures and sound before adding clips."),
      t("The editor takes any video file, including .webm, .avi and phone videos, and has an Add video files button."),
    ],
    improved: [
      t("On Linux, clicking the picture plays or pauses the clip, and the play icon sits in the middle."),
      t("On Linux, the interface sounds are quieter."),
    ],
    fixed: [
      t("On Linux, the editor's sound no longer crackles while you trim."),
    ],
  },
  {
    version: "0.1.75", date: "2026-12-05",
    fixed: [
      t("On Linux, opening a clip no longer freezes Glint when the mouse moves at the same time."),
    ],
  },
  {
    version: "0.1.74", date: "2026-12-05",
    new: [
      { title: t("Text fonts"), text: t("Text in the editor can use a new font: three come with Glint, and every font installed on your computer is in the list too."), go: "editor", label: t("Open the editor") },
    ],
    improved: [
      t("On Linux, the clip viewer draws the picture with your graphics card, so clips play smoothly and use much less of your processor."),
    ],
    fixed: [
      t("On Linux, recording starts again at once when the screen mode or scale changes, instead of stopping for minutes."),
      t("On Linux, two folders whose names differ only in capital letters can no longer be made, as they mixed up their clips."),
      t("On Linux, the copy message explains that Discord needs its upload button for clips."),
    ],
  },
  {
    version: "0.1.73", date: "2026-12-03",
    improved: [
      t("On Linux, the light copies of your newest clips are made before you open them, and making a copy uses much less of your processor."),
    ],
    fixed: [
      t("Edits with several clips show their video again in the editor."),
      t("On Linux, clips play smoothly again after Glint updates itself."),
    ],
  },
  {
    version: "0.1.72", date: "2026-12-02",
    improved: [
      t("On Linux, clips recorded at a high frame rate play smoothly in Glint. The player shows a light 60 fps copy and exports still use the clip itself."),
      t("On Linux, the frame rate in the status bar is the one the desktop really sends."),
    ],
    fixed: [
      t("On Linux, only one GPU Screen Recorder runs for each capture, and it ends when Glint closes."),
      t("On Linux, when GPU Screen Recorder cannot start, the status bar shows its own reason."),
    ],
  },
  {
    version: "0.1.71", date: "2026-12-02",
    new: [
      { title: t("Lighter capture"), text: t("A new switch on the Capture page asks the graphics card for fewer pictures on high refresh screens, so recording uses less of it. It is off unless you turn it on."), go: "capture", label: t("Open Capture") },
    ],
  },
  {
    version: "0.1.70", date: "2026-12-02",
    new: [
      { title: t("Color blocks"), text: t("Add a solid color over the whole picture from the Overlays tab, such as a quick white flash. Pick its color, opacity, length and fades."), go: "editor", label: t("Open the editor") },
      { title: t("Zoom one clip only"), text: t("In the Zoom section, “This clip only” zooms just the clip under the playhead. The other clips keep their own zoom."), go: "editor", label: t("Open the editor") },
    ],
    improved: [
      t("Texts, pictures and color blocks have fade handles on the timeline, like clips."),
    ],
    fixed: [
      t("Playing an edit with several clips no longer pauses at a clip that runs to the end of its recording."),
      t("Playing an edit no longer shows footage you cut out, with the sound out of step."),
    ],
  },
  {
    version: "0.1.69", date: "2026-12-02",
    new: [
      { title: t("The editor gets an Effects tab"), text: t("Make the picture shake on every beat of your music, change brightness and contrast over time, ramp the speed, and crossfade between clips. Pieces can also fade in and out."), go: "editor", label: t("Open the editor") },
      { title: t("Set up for renders"), text: t("On the Capture page, “Set up for renders” picks 1080p, 240 fps (or the highest your screen shows) and a new near-lossless Render quality, for clips you will motion-blur and upscale. Recording gets heavier and files much larger."), go: "capture", label: t("Open Capture") },
      { title: t("HEVC and AV1 for upscales"), text: t("Upscale for YouTube can now make HEVC or AV1 files, which are smaller at the same quality. “Same size” makes a smaller copy of a clip without scaling it, handy for sending a file.") },
    ],
    improved: [
      t("Blur stops adding frames at 960 fps on high frame rate clips, so those renders finish sooner."),
      t("The library, the editor, starting an export, the film strip and the tray use less of your PC."),
      t("A still screen is no longer recorded at the full frame rate, which saves power and disk."),
      t("Colours look right in recordings made on the processor."),
    ],
    fixed: [
      t("Replacing the original clip on export now checks the new file first and asks the first time you use it, so a bad export can no longer take the original with it."),
    ],
  },
  {
    version: "0.1.68", date: "2026-12-01",
    new: [
      { title: t("Settings"), text: t("Settings is a place of its own. The gear at the bottom of the sidebar opens it, with its own list: General, Appearance, Audio and sounds, Capture, Keybinds, and Updates and program. Capture and Keybinds moved there from Tools."), go: "settings", label: t("Open Settings") },
      { title: t("Minimise Glint to the tray"), text: t("A keybind can now send Glint to the tray and bring it back with the same keys. It works in a game too."), go: "keybinds", label: t("Open Keybinds") },
      t("More things a keybind can do: open the library, the editor or Settings, favorite the last clip, and open the clips folder."),
    ],
    improved: [
      t("Keybinds warns you when keys are already taken, by another keybind, by Windows or by Glint's own window."),
      t("The lines beside sub-items in the sidebar are now one connected line."),
    ],
    fixed: [
      t("With two keybinds on the same keys, the wrong one could fire."),
    ],
  },
  {
    version: "0.1.67", date: "2026-11-28",
    improved: [
      t("Glint uses less memory while it records, saves a clip, exports and edits."),
      t("The clip overlay, the small notice when a clip is saved, is gone. It used a lot of memory for every clip and did not show over a fullscreen game."),
      t("Moving the mouse over the library is smoother."),
    ],
    fixed: [
      t("A recording that shows only black is now noticed and started again by itself."),
    ],
  },
  {
    version: "0.1.66", date: "2026-11-27",
    improved: [
      t("The files that plugins download now sit together under Plugin components, in Components."),
    ],
  },
  {
    version: "0.1.65", date: "2026-11-27",
    improved: [
      t("The credits are now a quiet link at the bottom of Settings."),
    ],
    fixed: [
      t("The game sound is no longer doubled in some clips."),
      t("Stream now captures only the game or window you choose."),
    ],
  },
  {
    version: "0.1.64", date: "2026-11-27",
    new: [
      t("Plugins update themselves. A new version of a plugin from the marketplace is installed in the background, and never while the plugin is in use, for example during a party or a live stream."),
    ],
    improved: [
      t("You can switch this off on the Plugins page. The Update button on a plugin still works."),
    ],
  },
  {
    version: "0.1.63", date: "2026-11-27",
    improved: [
      t("Glint now updates from its new home. Nothing changes for you: updates keep arriving as before."),
    ],
  },
  {
    version: "0.1.62", date: "2026-11-25",
    fixed: [
      t("Installing a plugin that needs a code now says so when the server has no code for it yet, instead of saying the code is wrong."),
    ],
  },
  {
    version: "0.1.61", date: "2026-11-25",
    new: [
      t("Party plugin: shows what is playing in the top bar and lets friends listen along with a party code. It is in Tools, then Plugins, and installs with a code from its maker."),
      t("Stream plugin: going live on YouTube no longer needs a stream key. Glint sets up the broadcast itself, and you can write its description and choose who can see it. Update Stream from Tools, then Plugins."),
    ],
    improved: [
      t("The RAM number in the status bar now matches Task Manager. It used to count shared memory several times, so it read far too high. Hover it to see what the memory is used for."),
      t("A minimized Glint window gives most of its memory back until you open it again."),
    ],
    fixed: [
      t("Clips keep saving when the Controlled folder access protection of Windows blocks the Videos folder. Glint keeps the clip in its own folder and shows which two programs to allow in Windows Security."),
    ],
  },
  {
    version: "0.1.60", date: "2026-11-24",
    new: [
      { title: t("Credits"), text: t("Settings now lists the projects Glint is built with, who made them and their licences."), go: "settings:program", label: t("Open Settings") },
      t("Stream plugin: Connect YouTube. Sign in with a short code and Glint gets your stream key by itself, so nothing has to be pasted. Update Stream from Tools, then Plugins."),
    ],
  },
  {
    version: "0.1.59", date: "2026-11-24",
    fixed: [
      t("The frame rate and resolution in Capture are now set for each monitor. Changing them on one monitor no longer changes the other, and a second monitor no longer shows 15 fps by mistake."),
    ],
  },
  {
    version: "0.1.58", date: "2026-11-24",
    new: [
      { title: t("A tour of Glint"), text: t("A short walk through the main parts of Glint. It starts by itself on a new install, and you can take it any time from Settings, under Updates."), go: "settings:program", label: t("Open the setting") },
    ],
    improved: [
      t("The Library is tidier. The game and folder filters, the sort order and the card size open from the funnel button."),
      t("Import, Rescan folder, Refresh thumbnails and Open folder are now in one menu, Manage."),
    ],  },
  {
    version: "0.1.57", date: "2026-11-23",
    fixed: [
      t("GAME mode records Valorant and other games it used to skip. Before, nothing was recorded and the clip key said no game is running."),
      t("Clips keep their full length when Glint has been recording for more than a day."),
      t("If your desktop sound or microphone cannot be opened, Glint keeps trying, and the rest keeps recording."),
      t("Saving a clip no longer gets stuck, and moving clips to another drive no longer leaves a second copy behind."),
    ],
  },
  {
    version: "0.1.56", date: "2026-11-22",
    new: [
      t("A new plugin, Vertical, a preview. It turns a clip into a tall 9:16 video for TikTok, YouTube Shorts and Instagram Reels. Get it from Tools, then Plugins, then right-click a clip and pick Export vertical."),
      t("Vertical can fill the screen, keep the whole picture over a blurred copy of itself, or follow the action. In the editor it also fits your subtitles to the tall picture."),
      t("Choose how long subtitle lines are: a few words at a time, one short line, or whole sentences."),
    ],
    improved: [
      t("Subtitles were rebuilt. They are made many times faster, get more words right, and each line is on screen while it is said. Update the Subtitles plugin under Tools, then Plugins."),
      t("Subtitles listen to your microphone first, so game sound and silence no longer turn into made-up lines."),
      { text: t("Exports with overlays or subtitles are faster, and share links upload faster."), feature: "share" },
      t("The library redraws faster when it holds many clips, and Glint starts a little quicker."),
      t("Updates download faster."),
    ],
    fixed: [
      t("The game's own sound track is recorded more reliably. Glint tries again when Windows refuses it, and follows the program that really plays the game's sound."),
      t("The key on the clip button sits in the exact middle of its keycap. It was one pixel too high."),
    ],
  },
  {
    version: "0.1.55", date: "2026-11-21",
    new: [
      t("A new plugin, Subtitles, a preview. It writes what is said in a clip on the picture, on your PC. Get it from Tools, then Plugins, and find it in the editor on the Overlays tab."),
      t("Fix the words of a subtitle, change its size, color and place, or save the subtitles as a file."),
      t("Stream 0.2, in Tools, then Plugins: set your Twitch title, category and tags from Glint, copy your stream's link, show only a game or one window, and give desktop sound, your microphone, the game, Discord and one more program a volume each, on the devices you pick."),
      t("Open the library in its own window from the editor's top bar, and drag clips from it onto the timeline."),
      t("Connect Twitch in the Stream plugin by signing in with a code, so no stream key has to be pasted."),
      t("A new setting, Export priority: choose how much of the processor an export in the editor may take."),
    ],
    improved: [
      t("Glint starts faster, and many parts of it do less work in the background."),
      t("The fullscreen button on the editor's video now shows the video alone in fullscreen. The button in the header and the F key still fullscreen the whole editor."),
      t("A keyframe can be added right next to another one, one frame apart."),
      t("When the Stream plugin needs your camera, Glint asks in a window of its own."),
      t("A pinned taskbar button, the Start menu entry and the desktop shortcut show the icon of your theme."),
    ],
    fixed: [
      t("A live stream no longer ends when you switch into or out of a fullscreen game. The picture pauses for a moment and the stream carries on."),
      t("If the connection to the streaming service drops, Glint connects again by itself and tells you when it cannot."),
    ],
  },
  {
    version: "0.1.54", date: "2026-11-21",
    new: [
      t("Plugins. Open Tools, then Plugins, to add extras made by Glint's developers. A plugin gets its own page, settings and keybinds, and you can switch it off at any time."),
      t("The first plugin is Stream, a preview. Go live on Twitch, YouTube or your own server, arrange your screen, cameras, pictures and blur boxes in a scene, and see when you are live in the top bar."),
      t("A new theme called Claude, with warm dark colors."),
    ],
    improved: [
      t("Monitors have the same number everywhere in Glint."),
      t("Glint tells you when a clip keybind saves a different monitor than the one you chose for capture."),
      t("The time readout in the editor is easier to read."),
    ],
    fixed: [
      t("The key shown on the Clip button no longer looks white at the bottom, and its letter sits in the middle."),
    ],
  },
  {
    version: "0.1.53", date: "2026-11-20",
    fixed: [
      t("Text you type in the bug report and feedback boxes is easy to read again. Before, it was dark on a dark background."),
    ],
  },
  {
    version: "0.1.52", date: "2026-11-20",
    improved: [
      t("Bug reports and feedback now reach the developer from every copy of Glint. Before, some copies could only point you to GitHub."),
      t("The monitor pictures in Settings are taken once when they come on screen instead of every second, so Glint uses less of your processor while Settings is open."),
    ],
    fixed: [
      t("Glint keeps recording the monitor you picked after a monitor is plugged in, turned off or made the main one. Before, your choice could jump to another screen."),
      t("A monitor connected to a second graphics card is recorded correctly. Before, Glint recorded a different monitor."),
      t("In the editor, a clip you only trimmed can be exported. Before, Glint said there was nothing to export."),
      t("In the editor, Desktop sound set to 0% stays silent in the export."),
      t("In the editor, after you cut out the part under the playhead, Play continues from where the playhead is instead of showing the removed part."),
    ],
  },
  {
    version: "0.1.51", date: "2026-11-19",
    improved: [
      { text: t("The editor's Overlays tab now shows the text and drawing tools with their names (Text, Rectangle, Arrow, Pen, Blur box, pictures and more). Before, they were only in the small bar over the picture, which was easy to miss.") },
    ],
  },
  {
    version: "0.1.50", date: "2026-11-18",
    new: [
      { feature: "share", title: t("Cloud tag and cloud-only clips."), text: t("A shared clip now shows a cloud tag on its card: click it to copy the link. After an upload Glint can delete the clip from this PC (it asks first, and the file goes to the Recycle Bin) and keep it in your library, where one click downloads it again."), go: "settings:program", label: t("Open the setting") },
      { feature: "share", title: t("Publisher names."), text: t("Before your first share you pick a publisher name of 2 to 16 characters. It shows on your shared clips and nobody else on your server can use it. If you run your own share server, update its Worker first.") },
    ],
  },
  {
    version: "0.1.49", date: "2026-11-18",
    new: [
      { feature: "share", title: t("Share links."), text: t("Upload a clip to your own Cloudflare storage and get a link that plays right inside Discord. It is optional and stays off until you set up your own server and enter its upload key in Settings. After that, right-click a clip and pick Share link."), go: "settings:program", label: t("Open the setting") },
    ],
  },
  {
    version: "0.1.48", date: "2026-11-18",
    improved: [
      { text: t("When GAME mode records your whole screen instead of only the game, the switch's menu and the status bar now say why and what you can do about it."), go: "capmode", label: t("Show me") },
    ],
    fixed: [
      t("In GAME mode, a game that goes from fullscreen to a window is recorded as a window again. Glint used to keep recording the whole screen around it, and nothing at all while another window was in front."),
      t("In GAME mode, a game that took a while to start could be recorded as the whole screen, with other windows in front of it, until it closed. This was seen with AMD graphics."),
      t("On Windows 10, and when Windows does not let apps hide the yellow capture border, GAME mode now records only the game instead of the whole screen. Windows may draw a yellow border around the game on your screen, but it is not in your clips."),
    ],
  },
  {
    version: "0.1.47", date: "2026-11-18",
    fixed: [
      t("Polls from the developer now show up within minutes. Some copies of Glint used to wait up to a day before looking for them."),
    ],
  },
  {
    version: "0.1.46", date: "2026-11-17", gold: true,
    new: [
      { title: t("Animated backdrops."), text: t("Five quiet moving backgrounds for Glint's pages: Snowfall, Aurora, Starfield, Fireflies and Drift. Pick one in Settings. They are off until you choose one, and they pause when Glint is not the window in front."), go: "settings:backdrop", label: t("Open the setting") },
      { title: t("Refresh thumbnails."), text: t("In the Library, press F5 to make missing clip pictures again, or Ctrl+F5 to make all of them again. The picture button beside “Rescan folder” does the same."), go: "library:thumbs", label: t("Open the Library") },
      { title: t("Tidier editor panels."), text: t("The right side of the editor has tabs: Clip, Color, Overlays and Export. The Export button is always in view, and the looks are in one list."), go: "editor", label: t("Open the Editor") },
      { title: t("This page."), text: t("What's new is easier to read, with links that take you to the new things. New features wear a small “New” tag until you next start Glint.") },
    ],
    improved: [
      { text: t("The GAME / DESKTOP switch shows a controller and a screen, so you see the mode at a glance."), go: "capmode", label: t("Show me") },
      t("Drag the top edge of the timeline to make it taller or shorter, however many sound rows it has. Double-click the edge to fit all the rows."),
      t("While you drag the start or the end of a clip on the timeline, the picture shows the frame you are cutting at."),
      { text: t("In GAME mode, a second monitor with its own clip key keeps recording."), go: "keybinds", label: t("Open Keybinds") },
      { text: t("Clip pictures are made more reliably, and one stuck clip no longer holds up the others."), go: "library", label: t("Open the Library") },
      t("A new choice in Settings, under Capture, lets an NVIDIA graphics card read the video while the editor exports. Exports are not faster, but your processor has less to do."),
    ],
    fixed: [
      t("Menus and dropdowns no longer close and open again while something is rendering."),
      t("Clicking a menu's arrow a second time closes the menu."),
      t("The poll card no longer covers the Export button in the editor."),
      t("An error box could pop up while your PC was restarting."),
    ],
  },
  {
    version: "0.1.45", date: "2026-11-17",
    new: [
      { title: t("Simpler sound rows."), text: t("The editor names a clip's sound rows by what they hold: Desktop, Mic, Game and Clip audio, and you no longer hear the same sound twice. Edits you already made open as they were, with an offer to tidy their rows. “Every track” shows all the rows again.") },
      { title: t("Temperature and Glow."), text: t("Two new sliders in the editor's Color section. Temperature makes the picture cooler or warmer; Glow lets bright parts shine softly. Glow makes an export take longer.") },
      { title: t("Six new looks."), text: t("Dark fantasy, Dreamy, Neon night, Cold, Golden hour and Faded film, with the other looks in the editor.") },
      { title: t("Polls."), text: t("Now and then a small card asks a short question about what Glint should do next. Only your answer is sent, with a random number that stands for this copy of Glint. You can turn polls off in Settings."), go: "settings:polls", label: t("Open the setting") },
    ],
    improved: [
      t("Volume above 100 percent no longer crackles: loud parts get louder without breaking up."),
      t("Smaller fixes in the editor and exports."),
    ],
  },
  {
    version: "0.1.44", date: "2026-11-16",
    improved: [
      t("Cuts in an exported video are clean: no picture at a cut is shown too briefly and none is skipped."),
      t("Videos cut into a great many pieces can be exported. Before, a montage with that many cuts was refused."),
      t("Exports with pictures or text on them are faster."),
    ],
    fixed: [
      t("An exported video could lose a frame at its end or at a cut, mostly with sped-up or slowed-down clips."),
    ],
  },
  {
    version: "0.1.43", date: "2026-11-16",
    fixed: [
      t("A project's card shows how long the edited video is, not the length of all the footage in it."),
    ],
  },
  {
    version: "0.1.42", date: "2026-11-16", gold: true,
    fixed: [
      t("An older project with newly added clips could refuse to export and say a clip was missing, although it was right there in the editor. It exports again."),
    ],
  },
  {
    version: "0.1.41", date: "2026-11-16", gold: true,
    new: [
      { title: t("Speed for each clip."), text: t("Make one clip slower or faster, from a quarter of its speed to four times, in the Speed section or with a right-click. Its sound follows.") },
      { title: t("Zoom."), text: t("Zoom into the picture and let the zoom move over time. Right-click the picture for “Zoom in here” and “Zoom out”, and drag the picture to move the zoom.") },
      { title: t("Sharpness."), text: t("A Sharpness slider in Color, next to brightness, contrast and saturation.") },
      { title: t("Stop an export."), text: t("Cancel an export while it runs. One that gets stuck stops by itself after a minute and tells you why.") },
      { title: t("Better game detection."), text: t("Glint finds the games you installed from Steam, Epic, Riot, Xbox, GOG, Ubisoft, Battle.net and EA. A game you pick stays picked, and when a game cannot be recorded on its own, Glint tells you instead of quietly recording your whole screen.") },
      { title: t("See your monitors."), text: t("Wherever you pick a monitor, Glint shows your monitors the way they are arranged, with a live picture of each.") },
    ],
    improved: [
      t("The editor opens right away. Sound waves and clip pictures fill in a moment later."),
      t("Adding clips to a project is instant, also in older projects."),
      t("A project can hold up to 500 clips and 4 hours of video. It used to be 20 clips and 30 minutes."),
      t("Cuts play smoothly in the preview."),
      t("Split cuts only what is selected: an added song is no longer cut with the video, and it has its own mute and volume."),
      t("Clips you selected move together when you drag one of them. Alt+Left and Alt+Right move them by one frame."),
      t("Closing a clip with unsaved changes asks first."),
    ],
    fixed: [
      t("Big montages no longer freeze halfway through an export."),
      t("An export no longer keeps running in the background after Glint is closed."),
      t("A project could open empty and lose its edit. That is fixed, and an edit that fails to open is never overwritten."),
      t("A long song on the timeline can be clicked anywhere, not only at its very end."),
      t("Smaller fixes in the editor and exports."),
    ],
  },
  {
    version: "0.1.40", date: "2026-11-16",
    new: [
      t("Drop video files into the editor to add them. They are imported into your Library and placed on the timeline where you drop them. Dropped on a single clip, they make it a project and your edit stays as it is."),
      t("Click a clip in the editor's Library list to preview it, with play and scrubbing. Double-click it to add it to the timeline."),
      t("Exporting a timeline with a gap asks first: go back to it, or export with black there."),
    ],
    fixed: [
      t("The selection box on the timeline slid away toward the corner when you let go. It now fades where it is and looks like the Library's."),
    ],
  },
  {
    version: "0.1.39", date: "2026-11-16",
    new: [
      t("Ungroup with U. Select a clip on the timeline and press U: its picture and each of its sounds (Desktop, Mic, Game) become separate clips. Move, trim, split or delete each one alone; what you hear does not change until you do."),
      t("Group with G. Select two or more clips (picture, sound, or both) and press G: they are selected, moved, split, trimmed and deleted together. U breaks the group apart again."),
      t("Audio clips go on any audio track. Drag a song or an ungrouped sound up or down onto any audio row, or below the last row for a new one. A row can hold several clips, and its mute and level act on all of them. Audio never drops onto a video row."),
    ],
    improved: [
      t("The ends of an audio clip are handles, like a video piece: drag inward to trim, back out to restore as far as the file has sound."),
    ],
  },
  {
    version: "0.1.38", date: "2026-11-16",
    new: [
      t("Projects use your original clips directly. A project is now only the list of its clips and your edit: adding clips is instant, no joined copy is made, and a project takes almost no disk space."),
      t("The editor plays each piece of a project from its own clip file, and the export reads the same files. A project whose pieces all come from one clip exports that clip directly."),
    ],
    improved: [
      t("If a clip of a project is deleted from the Library, the project still opens: its pieces are black and say which clip is missing. Deleting a clip that projects use now says so first."),
      t("Projects made before this version keep their working file and open as before."),
    ],
    fixed: [
      t("An added song or sound was silent wherever there was no video under it (in a gap, or after a moved piece). It is now heard everywhere its block lies on the timeline, with video under it or not."),
    ],
  },
  {
    version: "0.1.37", date: "2026-11-16",
    new: [
      t("Cutting really removes footage from the timeline. No greyed stretch stays behind: what is left are pieces, each its own block. A split makes two pieces, and dragging a piece moves only that piece."),
      t("Both ends of a piece are handles. Drag an end inward to trim it; drag it back out to bring back what was cut, as far as the clip has footage. At the limit the handle stops and says “No more footage”. Nothing is changed in the clip's file."),
      t("Drag a piece up onto a row above the video to lay it over the whole picture, with its sound as its own track."),
    ],
    improved: [
      t("Clips laid on the picture play in step with the video at every speed, across gaps and after the end."),
      t("Projects made before this version open with their cut-out parts as pieces and export exactly as before. “Hide cut parts” is gone: there is nothing left to hide."),
    ],
  },
  {
    version: "0.1.36", date: "2026-11-16",
    new: [
      t("The editor's main video row is free-form. Drag a clip to any time: dropped on empty space it sits exactly there and leaves a gap behind, dropped onto another clip it goes before or after it. A single clip can be moved later the same way."),
      t("Gaps: empty stretches on the video row are black and silent in the preview and in the export, while text, pictures and added songs go on over them. Click a gap and press Delete to close it, drag its edge to make it longer or shorter, or pick “Close all gaps”. “Cut out and leave a gap” (Shift+Delete) removes a piece without moving what comes after it."),
      t("A blade tool on the timeline (C): click the video or an overlay block to split it right there."),
    ],
    fixed: [
      t("In a project, the selection box in the Library list was cut off at the list's edge. It now follows the pointer, as on the Library page."),
    ],
  },
  {
    version: "0.1.35", date: "2026-11-16",
    new: [
      t("The editor fills the whole window while you edit, arranged like an editing program: the picture in the middle, the settings on the right, the library on the left in a project, the timeline along the bottom. Drag the borders, fold panels and sections, and use minimize, maximize and close without leaving the editor."),
      t("Pictures, GIFs and clips on the picture: add one with the button over the picture or by dropping the file, then move, resize, keyframe and crop it. A clip can bring its sound along as an audio row."),
      t("The timeline goes on past the end of the video: move the playhead there, and let texts, pictures and songs run on over a black picture. Everything on the picture shows as a block on its own row (V2, V3) that you can drag and trim."),
      t("Right-click the picture in the editor for a freeform crop: of a picture, GIF or clip you added, or of the clip itself."),
      t("Blur boxes can have round corners and a soft edge."),
      t("A heart button beside the bug button: give Glint one to five stars and tell us what you like or what should be better."),
    ],
    improved: [
      t("With an added audio file selected, the mouse wheel over it moves the song inside its block, so another part of it plays at the same place."),
      t("Timeline rows are named like an editor's (V1 for the picture, A1, A2 for the sound), with a timecode of the playhead and a + to add an audio file."),
      t("Turning Desktop audio or the microphone on or off no longer empties the replay buffer."),
    ],
    fixed: [
      t("With two monitors, clips could show the other monitor than the one chosen under Capture."),
      t("GAME mode with desktop sound: when the game plays on other headphones or speakers than the ones Glint records, the clip's first track held only the microphone. The game is now mixed into it."),
      t("An exported clip that took the place or the name of another file played the old file's sound until you skipped back."),
    ],
  },
  {
    version: "0.1.34", date: "2026-11-15",
    new: [
      t("Editor: an audio file you add (a song) plays on through every cut in the video. Cutting a part out no longer chops the song; the clip's own sound is still cut with the picture. A button on the file's row switches it back to being cut with the video."),
    ],
  },
  {
    version: "0.1.33", date: "2026-11-15",
    new: [
      t("GAME mode can record the desktop's sound too: the game's window with everything you hear. Turn Desktop audio on in Settings → Audio while GAME is chosen. Off, GAME records only the game's own sound and your microphone, as before."),
      t("Editor projects: rest the pointer on a clip in the Library list and it plays, without sound, in a small player beside the list."),
      t("Editor: any audio row can be deleted, the clip's own tracks too (the bin on the row). A deleted track is not in the export."),
      t("Keyframes: drag along a keyframe bar to scrub through the animation, and drag a diamond to move that keyframe to another time."),
      t("Editor shortcuts: a search box, and a right-click on a shortcut removes it."),
    ],
    improved: [
      t("With cut parts hidden, a trim bracket can be dragged back out to bring cut footage back: the cut parts show while you drag."),
      t("Waveforms are drawn twice as tall, and a button on the timeline shows or hides the names written on the audio."),
    ],
    fixed: [
      t("An added audio file lost its waveform when a project was closed and opened again."),
      t("An edit with every audio row muted was exported with its sound. It is silent now."),
    ],
  },
  {
    version: "0.1.32", date: "2026-11-15",
    new: [
      t("Settings → Audio has a mixer: a fader, a live level meter and an on / off button for Desktop audio, Microphone and Game audio. The faders set how loud each source is in your clips."),
    ],
    improved: [
      t("The categories under Settings in the sidebar are drawn as a tree."),
    ],
  },
  {
    version: "0.1.31", date: "2026-11-15",
    new: [
      t("Editor: crop the picture. Under Canvas, pick “Crop to a part of the picture” and drag the box, or its edges and corners, on the picture. The export is the box at its own size."),
      t("Custom clip sound: MP3 and other audio files work, not only WAV. The volume slider now applies to it, and you can choose the part of the file that is played by dragging the ends of its bar."),
      t("Settings has categories: Appearance, General, Audio and sounds, Clip overlay, Updates and program. They show under Settings in the sidebar."),
    ],
    improved: [
      t("The GAME / DESKTOP switch is narrower and has an arrow that opens its menu (pick the game, “This is not a game”); a right-click still opens it too."),
    ],
  },
  {
    version: "0.1.30", date: "2026-11-15",
    fixed: [
      t("The canvas preview (vertical formats) stuttered. It is now drawn once for each video frame instead of on every screen refresh, and the blurred background is done by the graphics card."),
      t("In the editor, Play at the end of the clip starts again from the beginning."),
    ],
  },
  {
    version: "0.1.29", date: "2026-11-15",
    improved: [
      t("The GAME / DESKTOP switch is a box like the other top bar buttons, and narrower."),
    ],
  },
  {
    version: "0.1.28", date: "2026-11-15",
    new: [
      t("A GAME / DESKTOP switch in the top bar. DESKTOP records the whole monitor and all the sound, as before. GAME records only the game: its window and its own sound, plus your microphone. Glint finds the game by itself; right-click the switch to pick it by hand or to say “This is not a game”."),
      t("Editor keyframes: text, shapes, drawings, blur boxes and canvas pieces can move and change size over time. Add a keyframe, move the playhead, drag the item, and it travels between the two, evenly or with Smooth."),
      t("Settings → Audio: pick which output device's sound is recorded and which microphone is used. If a chosen device is unplugged, Glint records the Windows default until it is back."),
      t("Render rules have a Canvas block: pick a layout you saved in the editor and the rule turns any clip into that vertical video in one click."),
    ],
    improved: [
      t("The editor's audio rows say what they hold: “Mic audio”, “Desktop audio” and the game's name for the game's own track."),
      t("Number boxes (Fade in, Fade out and the others) have Glint's own look, with small arrows to step the value."),
    ],
  },
  {
    version: "0.1.27", date: "2026-11-15",
    fixed: [
      t("In a window that was not maximized, the editor's player controls (play, the seek bar, volume, speed) did not react to clicks."),
      t("The hover sound no longer repeats while the pointer rests on a clip and the list is redrawn."),
    ],
  },
  {
    version: "0.1.26", date: "2026-11-15",
    new: [
      t("Editor: a Canvas for vertical videos. Pick 9:16 (TikTok, Shorts, Reels), 1:1, 4:5 or your own size, then choose which parts of the picture show and where: the gameplay in the middle, the kill feed zoomed above, the health bar below. Behind them is the clip blurred, black or a color."),
      t("Arrange the pieces on the picture: drag to move, a corner scales, an edge crops, the mouse wheel zooms. “Add a piece” lets you drag a box around what the piece should show."),
      t("Canvas layouts: ready-made ones for each shape, and your own, saved under “My layouts” and used on any clip with one click."),
    ],
    improved: [
      t("With a canvas, text, shapes, drawings and blur boxes are placed on the canvas."),
    ],
  },
  {
    version: "0.1.25", date: "2026-11-15",
    new: [
      t("Editor: put text, rectangles, ellipses, lines, arrows and freehand drawing on the picture, each for the time you choose. A blur box hides what is inside it: pick Blur and drag a box. Fade in and fade out for the start and the end of the clip."),
      t("A keybind that opens your newest clip in the editor: Keybinds → Edit the last clip."),
      t("Watching a clip fullscreen, the previous and next arrows show with the controls when the pointer moves, and the next clip opens without leaving fullscreen. Settings → Appearance sets how visible they are."),
      t("Right-click a text box for Glint's own Cut, Copy and Paste, in place of the browser's menu."),
    ],
    improved: [
      t("In the viewer, the previous and next arrows sit beside the clip instead of at the edges of the window."),
      t("Glint writes “color” everywhere."),
      t("In the import dialog, Medal's logo is the size of the others and Outplayed has its own mark."),
      t("In a render rule's Color block, “color panel” is a link that opens the editor at its color panel."),
    ],
    fixed: [
      t("A fix for the old-style window frame that could flash in for a moment while the window was resized fast."),
    ],
  },
  {
    version: "0.1.24", date: "2026-11-15",
    new: [
      t("Render rules: build a chain of steps from blocks (a color look, Blur, upscale, compress to a size, GIF, copy) and run it on a clip with one click, from the right-click menu, the viewer, or right after Export in the editor. Make them under Tools → Render rules."),
      t("Export as GIF: right-click a clip to make a GIF of it. You pick the size, the frames a second and an optional size limit; the GIF is saved beside the clip."),
      t("Upscale for YouTube: right-click a clip to save a 1080p, 1440p or 4K copy, sharp or smooth, so YouTube gives it more bitrate. It runs on your graphics card when it can."),
      t("Clip keys can save any length: choose Custom… on the Keybinds page and type minutes and seconds."),
      t("Tags on clip cards are back as a choice: under Settings → Appearance, pick which kinds (import, trim, edit, Blur, Discord and more) get a tag. None by default."),
      t("A new folder can get its color right away, in the same box as its name."),
      t("Drag the theme tiles under Settings → Appearance to put them in your own order."),
      t("In the editor, drag the bar under the tracks to make them taller. Double-click it to reset."),
    ],
    improved: [
      t("Blur shows its progress from the start. Before, Blur's percent only reached Glint near the end, so a render sat on “Starting Blur…” for most of its time. Clips that need preparing for Blur are also ready sooner."),
      t("Every dropdown opens Glint's own list, in the style of the right-click menu, with mouse and keyboard."),
      t("The key on the clip button keeps its edge at the bottom instead of fading into the button."),
      t("Discord Rich Presence is removed."),
    ],
    fixed: [
      t("The editor left empty space under the tracks, and with many tracks its toolbar scrolled away."),
    ],
  },
  {
    version: "0.1.23", date: "2026-11-15",
    new: [
      t("Export can replace the clip instead of saving a new one beside it. Tick “Replace the original clip” in the editor's Export box: the original goes to the Recycle Bin and the export takes its name, date and favourite. Glint remembers the choice."),
      t("In a project with several clips, the same option asks which of its clips the export replaces. The ticked clips go to the Recycle Bin and the others stay in your library."),
    ],
    improved: [],
    fixed: [
      t("After a project was exported, its Export button stayed greyed out until the next edit."),
    ],
  },
  {
    version: "0.1.22", date: "2026-11-15",
    new: [
      t("Editor page: pick several projects with Ctrl or Shift and a click, the tick on a card, or a box drawn over the cards. Rename or delete them together from the bar at the bottom, the right-click menu, F2 or Delete."),
    ],
    improved: [
      t("Adding clips to a project is much faster when the clips are not all alike (a capture next to an export or a Blur render). Only the clips that differ are converted; before, every clip was, and the whole project again with each add."),
      t("A 60 fps and a 120 fps capture of the same size now go into a project without any conversion."),
      t("A Blur render no longer looks stuck at 0 %: until Blur reports its first percent, Glint says “Starting Blur…” and the bar keeps moving."),
    ],
    fixed: [],
  },
  {
    version: "0.1.21", date: "2026-11-14",
    new: [],
    improved: [
      t("The title of a selection's right-click menu (“10 selected”) is set closer together."),
      t("Clip cards no longer carry a tag such as IMPORT, TRIM or DISCORD."),
    ],
    fixed: [],
  },
  {
    version: "0.1.20", date: "2026-11-14",
    new: [
      t("Theme presets: “+ New preset” saves the look you have as your own preset. Right-click a preset to rename, duplicate or delete it. Changing a color never alters the built-in themes: it makes a preset of yours instead."),
      t("Settings → Startup → When I close the window (X): keep Glint running in the tray, or quit. Quitting asks first if a render, compression or export is still running."),
    ],
    improved: [
      t("The colors and the custom CSS are in one “Customise colors” box that opens when you need it."),
      t("The clip button is simpler: your clip key as a keycap, then “Clip 30s”."),
      t("A colored folder is highlighted in its own color while it is open."),
      t("What's new: the section titles are a little bigger and sit closer to their lists."),
      t("Blur encodes on the graphics card by default on a new install, and uses the card this PC really has."),
    ],
    fixed: [
      t("Clicks that made their sound but did nothing: a button could be redrawn between the press and the release. Buttons now keep their click, and the sidebar's pages open the moment you press."),
    ],
  },
  {
    version: "0.1.19", date: "2026-11-14",
    new: [],
    improved: [
      t("Import shows Medal's own logo, used as Medal's brand page allows."),
    ],
    fixed: [],
  },
  {
    version: "0.1.18", date: "2026-11-14",
    new: [
      t("The installer is now a normal Windows setup window: choose the folder and what to install, watch the progress, and cancel at any time. Removing Glint has its own small window too."),
      t("Clip names: choose how new clips are named. Under Settings → Storage, drag Game, Date, Time, Length and your own words into any order, with a live preview."),
      t("Rename several clips at once: select them, right-click → Rename, and build the names from blocks, with numbering, a preview of every name and Undo."),
      t("Folder colors: right-click a folder → Color."),
      t("Viewer: arrows at the left and right go to the previous and the next clip (also Page Up and Page Down)."),
    ],
    improved: [
      t("Player: the volume sits on the left, as in other players. Right-click the back or forward button to set how far it jumps, from 1 to 30 seconds; Left and Right use the same step."),
      t("The clip button names its key: “F8 to clip the last 30s”."),
      t("A new Glint starts with one keybind: F8 saves the last 30 seconds. Keybinds you already have stay."),
      t("Import shows a logo in front of each program."),
      t("Settings → Match the taskbar icon to the theme has a Reload icon button, and the taskbar icon now really changes."),
    ],
    fixed: [
      t("The header of the right-click menu of a selection is lined up with its items."),
      t("Renaming a clip that was imported without copying no longer renames the other program's file."),
    ],
  },
  {
    version: "0.1.17", date: "2026-11-14",
    new: [
      t("Updates install by themselves. When a new version is out, Glint installs it and restarts in the tray, with clipping on or off as it was. It does this only while its window is closed and nothing is being rendered, exported or imported, and never while a game is running. Switch it off under Settings → Updates → Install updates automatically."),
    ],
    improved: [
      t("After any update, clipping carries on as it was: on if it was on, paused if you had paused it."),
    ],
    fixed: [],
  },
  {
    version: "0.1.16", date: "2026-11-14",
    new: [
      t("Editor: your editing sessions are now projects, kept on the new Editor page in the sidebar. Close one at any time and go on later. Add more clips from the library list beside the editor: click, Ctrl+click, Shift+click or drag a box, then double-click, press Enter or drag them onto the timeline."),
      t("Compress page in the sidebar: compress clips or any video file to the size you choose, see the resolution and bitrate each one will get before you start, and set the speed, audio, highest resolution and where the results go."),
      t("Settings → Appearance → Custom colors: set the accent, background, panels, text and more with Glint's own color picker (drag in the square, or type a hex or RGB value)."),
      t("Capture: an Apply recommended settings button picks settings from your graphics card, screen and memory, and shows each change before it is made."),
      t("Import: choose where the imported clips go: a folder for each game, one folder you name, or no folder."),
      t("A thank-you note at the bottom of Settings."),
    ],
    improved: [
      t("Library: the game and folder chips each fit on one line, with a “more” chip for the rest, and a trail beside the title shows the folder and game you are in."),
      t("Game icons: an imported game gets its real icon when the game is installed on this PC (Steam, Epic, Xbox, Riot, Ubisoft, GOG, shortcuts). Right-click a game and pick Find icon again to look once more."),
      t("Every Auto choice shows what it is using right now, such as Auto (NVIDIA NVENC)."),
    ],
    fixed: [
      t("Clips imported without copying are never moved: Sort by game and moving them to a folder now only file them in the library. Before, the other program's own files could be moved."),
      t("Imported Medal clips no longer end up in the main folder while the rest go to game folders, and a game is no longer listed twice under two spellings."),
      t("Windows' yellow capture border coming back when a game starts: Glint now waits for the new screen mode to settle before it restarts the capture, restarts it once more if the border shows, and the Capture page names the Windows setting to check."),
    ],
  },
  {
    version: "0.1.15", date: "2026-11-14",
    new: [],
    improved: [
      t("After an update Glint starts itself again directly, without a hidden PowerShell step in between. That step could make antivirus programs suspicious."),
    ],
    fixed: [],
  },
  {
    version: "0.1.14", date: "2026-11-14",
    new: [
      t("Edit together: the clips now open in the editor as separate clips, in the order you selected them. Drag a clip in the Clips strip to move it, or right-click it to move it or cut it out. Nothing is added to your library until you export."),
    ],
    improved: [
      t("Edit together keeps Desktop, Microphone and Game as separate tracks, even when the clips were recorded with different tracks."),
      t("A trim starts exactly where you set it: sound from before the start no longer comes back."),
      t("Settings → Components: ffmpeg can be installed again in one session, a failed install never leaves Glint without ffmpeg, and the replay buffer restarts only when it has to."),
    ],
    fixed: [
      t("With only the microphone and the game sound recorded, the main audio track now has both, so Discord and other players hear the game."),
      t("Settings → Components no longer stays on Installing after the window was opened again, and finds ffprobe beside an ffmpeg you chose yourself."),
      t("A clip that is waiting to be edited together can no longer be renamed or moved in the meantime."),
      t("If Blur's timing fix fails, the clip still renders."),
    ],
  },
  {
    version: "0.1.13", date: "2026-11-14",
    new: [],
    improved: [
      t("What's new: the text is set closer together."),
    ],
    fixed: [],
  },
  {
    version: "0.1.12", date: "2026-11-14",
    new: [],
    improved: [],
    fixed: [
      t("A trimmed clip that is exported again, compressed for Discord or joined no longer has its picture ahead of the sound. The trim now starts on the frame that was on screen, so it can begin a moment earlier than you asked."),
    ],
  },
  {
    version: "0.1.11", date: "2026-11-14",
    new: [
      t("Settings → Components checks for ffmpeg and Blur and installs anything missing. If ffmpeg is missing, the status bar has an Install ffmpeg button."),
      t("Edit together: select several clips, right-click, and they are joined, oldest first, into one new clip that opens in the editor with a split where each clip starts. Your original clips stay as they are."),
      t("Separate game audio track (Capture, off until you switch it on): a track with only the game's sound. In the editor, mute Desktop and keep Game to drop voice chat and music."),
      t("The taskbar icon can take your theme's color: Settings, next to the themes."),
    ],
    improved: [
      t("On Windows 10, Auto capture no longer shows the yellow border around the screen."),
      t("Clip cards: more room around the text, and the folder is shown only when it differs from the game."),
    ],
    fixed: [
      t("A trimmed clip rendered with Blur no longer has its sound out of step with the picture."),
      t("Clip thumbnails always show the whole frame, also with a custom theme and for stretched, ultrawide and portrait clips."),
    ],
  },
  {
    version: "0.1.10", date: "2026-11-13",
    new: [
      t("A keybind can switch the capture monitor: to the next monitor, or straight to one you pick. Your \"capture monitor\" clip keys, the tray and the Clip button follow it."),
    ],
    improved: [],
    fixed: [],
  },
  {
    version: "0.1.9", date: "2026-11-13",
    new: [
      t("Two keys for two monitors: in Keybinds, each clip keybind can pick its own monitor. Glint keeps a replay buffer for every monitor a keybind uses."),
    ],
    improved: [],
    fixed: [],
  },
  {
    version: "0.1.8", date: "2026-11-13",
    new: [
      t("Compress for Discord: right-click a clip and pick 10, 20, 50 or 500 MB. The smaller copy is saved next to it and put on the clipboard, ready to paste."),
      t("Interface sounds: soft sounds for clicks, switches, menus and results. They are off until you switch them on in Settings."),
      t("Trim brackets at both ends of the editor timeline: drag them to cut the start or the end of a clip."),
      t("What's new: this list. It opens once after each update, and any time from the logo or Settings → Updates."),
    ],
    improved: [
      t("The interface is drawn at a tighter size, so more fits in the window."),
    ],
    fixed: [
      t("On PCs where the graphics card's encoder could not take the capture (seen with AMD), Glint stayed at 0 fps. It now switches to a way that works by itself."),
    ],
  },
  {
    version: "0.1.7", date: "2026-11-13",
    new: [
      t("Bookmarks in the editor: right-click the timeline to add or remove one, and jump between them with N, Shift+N and Shift+P. Each clip keeps its own."),
    ],
    improved: [
      t("Every game is filed under one name (Overwatch 2 is Overwatch), and windows that are no game, such as a VPN, count as Desktop. This also applies to the clips you already have."),
      t("Minecraft Java Edition is recognised far more reliably."),
      t("The bug, update and renders buttons sit left of the search, and the renders button only shows while something is rendering."),
      t("Blur page: the comparison can be folded away, and the interpolation rates are plain lists."),
      t("The timeline's tooltips show your current shortcuts."),
    ],
    fixed: [],
  },
  {
    version: "0.1.6", date: "2026-11-13",
    new: [
      t("Report a bug from the top bar. The dialog shows everything that will be sent, and nothing leaves your PC until you press Send."),
      t("Double-click a clip's name to rename it. The file is renamed too."),
      t("A Fast render preset for Blur."),
    ],
    improved: [
      t("Folder chips run from the most clips to the fewest, and an empty Main folder is hidden unless you ask for it in Settings."),
      t("Slimmer window buttons, the sidebar toggle inside the sidebar and a clearer update button."),
      t("The status bar shows the current and highest frame rate and the memory Glint uses in total."),
    ],
    fixed: [
      t("The selection box could get stuck when the window lost the mouse."),
      t("Frames that arrived slightly early were dropped by the frame-rate limit."),
    ],
  },
  {
    version: "0.1.5", date: "2026-11-13",
    new: [
      t("Select several pieces on the editor timeline (Ctrl+click, Shift+click or drag a box) and right-click them to split, cut out, mute, solo, change the level or hide the picture."),
      t("Color correction for the selected pieces or the whole clip."),
      t("Full screen for the whole editor, and every editor shortcut can be changed in the Shortcuts panel."),
      t("\"Hide cut parts\" closes the gaps the cuts leave on the timeline."),
    ],
    improved: [
      t("The sidebar folds to icons, and Folders is one row that unfolds."),
      t("The logo moved to the top bar, and search is an icon until you use it."),
    ],
    fixed: [
      t("Esc with the timeline menu open closed the whole clip viewer."),
    ],
  },
  {
    version: "0.1.4", date: "2026-11-13",
    new: [
      t("Search the Settings page as you type. It also finds the Capture settings, which you can change right from the results."),
      t("Compact clip overlay: a saved clip shows as two stars in a small square."),
    ],
    improved: [
      t("Language is a normal Settings section with a list."),
      t("In the clip viewer, Blur links to the Blur page."),
    ],
    fixed: [],
  },
  {
    version: "0.1.3", date: "2026-11-13",
    new: [
      t("Choose where the replay buffer is kept: RAM and disk (the default), RAM only or disk only. A long buffer now needs far less memory."),
      t("Greek translation."),
    ],
    improved: [
      t("If the buffer folder cannot be written to or the drive is nearly full, the buffer stays in RAM."),
      t("The Korean translation covers the new texts."),
    ],
    fixed: [
      t("Open file location opened Documents instead of the clip's folder."),
    ],
  },
  {
    version: "0.1.2", date: "2026-11-13",
    new: [
      t("A setting to switch the daily update check off."),
    ],
    improved: [
      t("The clip overlay shows the clip length in your language."),
      t("The Korean translation was reviewed."),
    ],
    fixed: [
      t("Start with Windows now always starts the copy of Glint you are using."),
    ],
  },
  {
    version: "0.1.1", date: "2026-11-13",
    new: [],
    improved: [
      t("Clearer Korean wording in the library and the editor, and Korean text fits its buttons better."),
    ],
    fixed: [],
  },
  {
    version: "0.1.0", date: "2026-11-13",
    new: [
      t("Glint keeps the last minutes of your screen in memory and saves a clip when you press a key."),
      t("A clip library with folders, favourites and automatic game detection."),
      t("A timeline editor that exports your edit as a new clip."),
      t("Blur renders in a background queue."),
      t("Import clips from other clipping software."),
      t("Themes, a Korean translation and updates from inside the app."),
    ],
    improved: [],
    fixed: [],
  },
];

const WN_X = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
const WN_CHEV = '<svg class="wn-chev" viewBox="0 0 16 16" aria-hidden="true"><path d="m6 4 4 4-4 4"/></svg>';
const WN_LABEL_COLORS = { better: { onLight: "#1b7a5e", onDark: "#4ec49b" }, fixed: { onLight: "#55637d", onDark: "#92a6cc" } };
let wnCur = null;
let wnStarted = false;
let wnPrevSeen;

function wnDate(iso) {
  const d = new Date(`${iso}T12:00:00`);
  if (isNaN(d)) return iso;
  try { return d.toLocaleDateString(document.documentElement.lang || undefined, { year: "numeric", month: "short", day: "numeric" }); } catch { return iso; }
}

const WN_PAGES = { library: "library", favorites: "favorites", rendered: "rendered", editor: "editor", compress: "compress", rules: "rules", keybinds: "keybinds", capture: "recording", recording: "recording", blur: "blur", settings: "settings" };
const WN_SPOTS = {
  "settings:backdrop": { page: "settings", cat: "look", find: () => $("#view .bd-pick"), ok: () => typeof bdPickerHtml === "function" },
  "settings:polls": { page: "settings", cat: "program", find: () => $('#view [data-set="polls"]')?.closest(".row"), ok: () => typeof pollsSettingRow === "function" },
  "library:thumbs": { page: "library", find: () => $('#view [data-act="lib-menu"]'), ok: () => typeof thrStart === "function" },
  capmode: { find: () => $("#capmode-slot > *"), ok: () => !!$("#capmode-slot > *") },
};
function wnUrlOpener() {
  const tauri = window.__TAURI__;
  const fn = tauri?.opener?.openUrl || tauri?.shell?.open;
  return typeof fn === "function" ? fn : null;
}
function wnTarget(go) {
  const g = String(go || "");
  if (/^https?:\/\//i.test(g)) { const open = wnUrlOpener(); return open ? { url: g, open } : null; }
  const spot = WN_SPOTS[g];
  if (spot) { try { return spot.ok() ? spot : null; } catch { return null; } }
  const [p, cat] = g.split(":");
  const page = WN_PAGES[p];
  if (!page || !document.querySelector(`.side [data-page="${page}"]`)) return null;
  if (cat && !(page === "settings" && typeof setCats === "function" && setCats().some(([id]) => id === cat))) return null;
  return { page, cat: cat || "" };
}

async function wnGo(go) {
  const tg = wnTarget(go);
  if (!tg) return;
  wnClose();
  if (tg.url) { try { await tg.open(tg.url); } catch (e) { console.error("Glint: could not open", tg.url, e); } return; }
  if (tg.page) {
    const modal = $("#modal");
    if (modal && !modal.hidden) {
      if (typeof edCloseAsk === "function") await edCloseAsk(); else if (typeof closeClip === "function") closeClip();
      if (!modal.hidden) return;
    }
    goPage(tg.page, tg.cat || "");
  }
  if (!tg.find) return;
  setTimeout(() => {
    const el = tg.find();
    if (!el) return;
    el.scrollIntoView({ block: "center" });
    el.classList.remove("wn-flash");
    void el.offsetWidth;
    el.classList.add("wn-flash");
    setTimeout(() => el.classList.remove("wn-flash"), 1800);
  }, 0);
}

function wnItem(x) {
  if (typeof x === "string") return x ? { text: x } : null;
  if (x && x.feature === "share" && !(typeof shareFeature === "function" && shareFeature())) return null;
  return x && (x.text || x.title) ? x : null;
}
const wnShown = () => wnReleases().filter((r) => [...(r.new || []), ...(r.improved || []), ...(r.fixed || [])].some(wnItem));

function wnSummary(r) {
  if (r.summary) return r.summary;
  const items = [...(r.new || []), ...(r.improved || []), ...(r.fixed || [])].map(wnItem).filter(Boolean);
  const titles = items.filter((x) => x.title).map((x) => String(x.title).replace(/[.。]\s*$/, ""));
  if (titles.length) return titles.join(", ");
  return String(items[0]?.text || "").split(/(?<=[.!?。])\s/)[0];
}

function wnHtml() {
  const li = (x) => {
    const tg = x.go ? wnTarget(x.go) : null;
    const link = tg ? ` <button type="button" class="wn-go" data-wn-go="${esc(x.go)}">${esc(x.label || t("Open"))}<span aria-hidden="true">&nbsp;→</span></button>` : "";
    return `<li><span class="wn-txt">${x.title ? `<b class="wn-ttl">${esc(x.title)}</b> ` : ""}${esc(x.text || "")}</span>${link}</li>`;
  };
  const group = (kind, label, list) => {
    const items = (list || []).map(wnItem).filter(Boolean);
    return items.length ? `<div class="wn-grp wn-grp-${kind}"><h4 class="wn-lab">${esc(label)}</h4><ul>${items.map(li).join("")}</ul></div>` : "";
  };
  return wnShown().map((r, i) => `<details class="wn-rel${r.gold ? " wn-gold" : ""}" data-ver="${esc(r.version)}"${i === 0 ? " open" : ""}>
      <summary class="wn-top"><i class="wn-node" aria-hidden="true"></i><span class="wn-line"><h3 class="wn-ver">${esc(t("Version {v}", { v: verName(r.version) }))}</h3>${i === 0 ? `<span class="wn-latest">${esc(t("Latest"))}</span>` : ""}<span class="wn-when"><span class="wn-date">${esc(wnDate(r.date))}</span>${WN_CHEV}</span></span><span class="wn-sum">${esc(wnSummary(r))}</span></summary>
      <div class="wn-body">${group("new", t("New"), r.new)}${group("better", t("Improved"), r.improved)}${group("fixed", t("Fixed"), r.fixed)}</div>
    </details>`).join("");
}

function wnColorLabels() {
  const box = wnCur?.root.querySelector(".wn-box");
  if (!box) return;
  const ground = glintBackdrop(box), text = glintRgbToHex(glintCssColor(getComputedStyle(box).color)), set = glintIsDark(ground) ? "onDark" : "onLight";
  const wanted = { new: glintRgbToHex(rdColorVar(getComputedStyle(box), "accent")), better: WN_LABEL_COLORS.better[set], fixed: WN_LABEL_COLORS.fixed[set] };
  for (const [kind, color] of Object.entries(wanted)) box.style.setProperty(`--wn-${kind}`, rdNudge(color, text, ground, 4.5));
}

function wnFocusables(root) {
  return $$('button, summary, a[href], [tabindex]:not([tabindex="-1"])', root).filter((el) => !el.disabled && el.getClientRects().length > 0);
}

function wnOpen() {
  if (wnCur) return;
  if (typeof closeMenu === "function") closeMenu();
  const root = document.createElement("div");
  root.className = "wn-dlg";
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  root.setAttribute("aria-labelledby", "wn-title");
  root.innerHTML = `<div class="wn-box">
      <div class="wn-head"><h2 id="wn-title">${esc(t("Changelog"))}</h2><button type="button" class="btn sm wn-upd-check">${esc(t("Check for updates"))}</button><button type="button" class="wn-x" data-wn="close" data-sfx="close" title="${esc(t("Close"))}" aria-label="${esc(t("Close"))}">${WN_X}</button></div>
      <div class="wn-update" role="status" hidden></div>
      <div class="wn-main" tabindex="0">${wnHtml()}</div>
    </div>`;
  const dlg = { root, back: document.activeElement, downOnBack: false };
  dlg.onKey = (e) => {
    if (askKey) return;
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); wnClose(); }
    else if (e.key === "Tab") {
      e.preventDefault();
      const list = wnFocusables(root);
      if (!list.length) return;
      const i = list.indexOf(document.activeElement);
      list[i < 0 ? (e.shiftKey ? list.length - 1 : 0) : (i + (e.shiftKey ? -1 : 1) + list.length) % list.length].focus();
    }
  };
  dlg.onFocus = (e) => { if (wnCur === dlg && !root.contains(e.target)) $(".wn-x", root)?.focus({ preventScroll: true }); };
  window.addEventListener("keydown", dlg.onKey, true);
  document.addEventListener("focusin", dlg.onFocus, true);
  root.addEventListener("mousedown", (e) => { dlg.downOnBack = e.target === root; });
  root.addEventListener("click", (e) => {
    if (e.target === root) { if (dlg.downOnBack) wnClose(); return; }
    const go = e.target.closest("[data-wn-go]");
    if (go) { wnGo(go.dataset.wnGo); return; }
    if (e.target.closest('[data-wn="close"]')) wnClose();
  });
  const fs = document.fullscreenElement;
  (fs && !(fs instanceof HTMLMediaElement) ? fs : document.body).appendChild(root);
  wnCur = dlg;
  wnColorLabels();
  if (typeof updMarkSeen === "function") updMarkSeen();
  $(".wn-main", root).scrollTop = 0;
  $(".wn-x", root).focus({ preventScroll: true });
}

function wnClose() {
  const dlg = wnCur;
  if (!dlg) return;
  wnCur = null;
  window.removeEventListener("keydown", dlg.onKey, true);
  document.removeEventListener("focusin", dlg.onFocus, true);
  dlg.root.remove();
  if (dlg.back && dlg.back.isConnected && dlg.back !== document.body) dlg.back.focus?.({ preventScroll: true });
}

function wnStartup() {
  if (wnStarted || typeof S === "undefined" || !S.version) return;
  wnStarted = true;
  let seen = null;
  try { seen = localStorage.getItem("glint.seenVersion"); localStorage.setItem("glint.seenVersion", S.version); } catch { return; }
  wnPrevSeen = seen || "";
  if (seen && seen !== S.version) {
    wnOpen();
    wnConfettiOnce();
  }
  if (typeof ntStartup === "function") ntStartup();
  if (typeof tourStartup === "function") tourStartup();
  if (typeof sgStartup === "function") sgStartup();
}

function wnConfettiOnce() {
  const rel = wnReleases().find((r) => r.version === S.version);
  if (!rel || !rel.confetti) return;
  let done = [];
  try { done = JSON.parse(localStorage.getItem("glint.confetti") || "[]"); } catch { done = []; }
  if (!Array.isArray(done)) done = [];
  if (done.includes(S.version)) return;
  done.push(S.version);
  try { localStorage.setItem("glint.confetti", JSON.stringify(done)); } catch { return; }
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  wnConfetti();
}

function wnConfetti() {
  const cv = document.createElement("canvas");
  cv.className = "wn-confetti";
  cv.setAttribute("aria-hidden", "true");
  const fs = document.fullscreenElement;
  (fs && !(fs instanceof HTMLMediaElement) ? fs : document.body).appendChild(cv);
  const ctx = cv.getContext("2d");
  if (!ctx) { cv.remove(); return; }
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  let w = 0, h = 0;
  const size = () => { w = window.innerWidth; h = window.innerHeight; cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); };
  size();
  window.addEventListener("resize", size);
  const colors = ["#ff8a8a", "#ffc27a", "#fff07a", "#8ef0a0", "#7ad7ff", "#a99bff", "#f59bff"];
  const bits = [];
  for (let i = 0; i < 180; i++) {
    const left = i % 2 === 0;
    const ang = (left ? -60 : -120) + (Math.random() - 0.5) * 40;
    const speed = 11 + Math.random() * 9;
    bits.push({
      x: left ? -10 : w + 10, y: h * (0.75 + Math.random() * 0.2),
      vx: Math.cos(ang * Math.PI / 180) * speed * (w / 1400 + 0.4), vy: Math.sin(ang * Math.PI / 180) * speed * (h / 900 + 0.3),
      r: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.3, flip: Math.random() * Math.PI, vf: 0.08 + Math.random() * 0.12,
      bw: 6 + Math.random() * 6, bh: 4 + Math.random() * 4, c: colors[i % colors.length], delay: Math.floor(Math.random() * 12),
    });
  }
  const start = performance.now();
  const LIFE = 4200;
  let last = start;
  const frame = (now) => {
    const k = Math.min((now - last) / 16.7, 3);
    last = now;
    const age = now - start;
    ctx.clearRect(0, 0, w, h);
    ctx.globalAlpha = age > LIFE - 800 ? Math.max(0, (LIFE - age) / 800) : 1;
    for (const b of bits) {
      if (b.delay > 0) { b.delay -= k; continue; }
      b.vy += 0.32 * k; b.vx *= Math.pow(0.985, k); b.vy *= Math.pow(0.985, k);
      b.x += b.vx * k; b.y += b.vy * k; b.r += b.vr * k; b.flip += b.vf * k;
      if (b.y > h + 20) continue;
      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.rotate(b.r);
      ctx.scale(1, Math.cos(b.flip));
      ctx.fillStyle = b.c;
      ctx.fillRect(-b.bw / 2, -b.bh / 2, b.bw, b.bh);
      ctx.restore();
    }
    if (age < LIFE) requestAnimationFrame(frame);
    else { window.removeEventListener("resize", size); cv.remove(); }
  };
  requestAnimationFrame(frame);
}

document.getElementById("ver")?.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" && e.key !== " ") return;
  e.preventDefault();
  wnOpen();
});
wnStartup();
