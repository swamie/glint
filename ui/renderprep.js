"use strict";

const RENDERPREP_SHOW_444 = false;

function renderPrepTarget(mon) {
  const hz = Math.max(60, +mon?.hz || 60);
  const fps = [240, 180, 120, 60].find((f) => f <= hz) || 60;
  return { fps, height: +mon?.height > 1080 ? 1080 : 0 };
}

function renderPrepIsOn(s, mon) {
  const want = renderPrepTarget(mon);
  return s.quality === "render" && !s.bitrate && capGet("fps", s, mon) === want.fps && capGet("height", s, mon) === want.height;
}

const renderPrepNvenc = (s, st) => s.encoder === "nvenc" || (s.encoder === "auto" && (!st.encoder || st.encoder === "nvenc"));

function renderPrepRows(s, mon, st) {
  const want = renderPrepTarget(mon);
  const size = want.height ? `${want.height}p` : t("Native");
  const on = renderPrepIsOn(s, mon);
  const prep = row(
    t("Set up for renders"),
    t("{size} at {fps} fps with Render quality. Heavier to record, and clips get much larger.", { size, fps: want.fps }),
    `<button class="btn sm" data-render-prep${on ? " disabled" : ""}>${esc(on ? t("Already set") : t("Use these settings"))}</button>`);
  const nv = renderPrepNvenc(s, st || {});
  // Hidden until it has been checked on Windows that Glint's own player, thumbnails and editor
  // show these clips (WebView2 may not decode H.264 4:4:4). The recorder still honours the setting
  // (settings.json "chroma444": true), and a PC where it is already on keeps the row to switch it off.
  const chroma = !RENDERPREP_SHOW_444 && !s.chroma444 ? "" : row(
    t("Full colour detail (4:4:4)"),
    t("Sharper small text and HUD edges. Experimental, and NVIDIA only.")
      + `<br>${t("Clips get larger, and Discord, phones and most browsers cannot play them. In Blur, use RIFE or turn Interpolate off.")}`
      + (nv ? "" : `<br><b>${t("Your encoder is not NVIDIA's, so this has no effect now.")}</b>`),
    toggle("chroma444"));
  return prep + chroma;
}

if (typeof document !== "undefined" && typeof window !== "undefined") {
  document.addEventListener("click", (e) => {
    const b = e.target.closest?.("[data-render-prep]");
    if (!b || b.disabled) return;
    const want = renderPrepTarget(capMon());
    capSet("fps", want.fps);
    capSet("height", want.height);
    S.settings.quality = "render";
    S.settings.bitrate = 0;
    saveSettings(true);
    flash(t("Capture is set up for renders: {fps} fps, Render quality.", { fps: want.fps }));
  });
}
