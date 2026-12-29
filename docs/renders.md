# Renders

A "render" is a clip made to look as clean as it can, the way montage editors do it: record at a high frame rate, blend the frames down to 60 fps for smooth motion blur, grade, then upscale for YouTube. This page says how Glint does each step and what was decided, with reasons.

## The steps in Glint

| Step | Where | Notes |
|---|---|---|
| Record | Capture, "Set up for renders" | 1080p, 240 fps (or the highest of 180/120/60 the monitor shows), Render quality (CQ 17) |
| Optional 4:4:4 | Capture, "Full colour detail (4:4:4)" | NVIDIA only, experimental, off by default |
| Cut | Editor or trim | A plain trim is a lossless cut |
| Motion blur | Blur page | f0e's Blur, run as a separate program |
| Upscale | Right-click, Upscale for YouTube | Sharp (nearest neighbour) to 4K; H.264, HEVC or AV1 |
| Share a file | Same dialog, Format AV1, Same size | A small copy without scaling |

## Decisions

**Blur stays the engine. Smoothie is a later option.** Smoothie-RS is a fork of Blur. Both run VapourSynth with the same plugins (SVPFlow, RIFE, MVTools) and encode with FFmpeg, both are GPL-3.0, and Blur has since taken over Smoothie's blending code. What Smoothie has that Blur lacks: flowblur (an optical-flow smear on top of blending, like RSMB), artifact masks for HUDs, LUTs, and free-form encoder arguments. If those are wanted, Smoothie can be added as a second optional engine beside Blur:

- Downloaded on request and run as a separate program, like Blur. Never bundled: its package includes SVPFlow, whose rendering half is closed source with no redistribution grant.
- Driven by a generated `recipe.ini` and `-i` / `-o` / `--override`; progress has to be read from FFmpeg's stats lines, since Smoothie prints no percent of its own.
- Its releases are nightly builds only, so a tag has to be pinned and tested like Blur's.

**Blur stays at v2.23 for now.** v2.45 is the newest, but its config is not the one Glint writes: the GPU type moved out of the per-clip config into Blur's own app settings, the RIFE GPU number is gone, and Blur now rewrites the config file it reads. The command line (`-i`, `-o`), the config beside the input and the "% complete" lines are unchanged. Moving up needs a Windows run of `--blur-start-test` and `--blur-sync-test` against v2.45, and `for_this_pc` (which fits the GPU type to the PC) has to be redone for the new layout. Until then a newer Blur can be pointed at by hand in Settings.

**Interpolation stops at 960 fps.** Blur's default of 5x turns a 240 fps clip into 1200 fps. Smoothie's default target is 960 fps, and 16 blended frames per output frame is already past what can be told apart, so a multiplier is lowered to stay at or under 960 (`blur::fit_interpolation`).

**4:4:4 is opt-in.** It only helps hard coloured edges (HUD text, crosshairs). Reports on whether the gain is visible are mixed, the files do not play in browsers, Discord or on phones, SVPFlow rejects them, and only NVENC encodes H.264 4:4:4 in hardware.

**Recording stays H.264.** HEVC decodes slowest in editors and few editors import AV1. HEVC and AV1 are offered where they pay: the upload and the shared file.

## What is not built

- A frame-blend with FFmpeg alone (no Blur install) for clips already at 240 fps or more. Plausible with `tmix`, untested against Blur's output.
- The YouTube upscale as a button inside the editor's Export box. Today: export, then Upscale, or a render rule with an Upscale step chosen under "Then run".
- 4:4:4 on AMD and Intel cards (their H.264 encoders do not have it).
