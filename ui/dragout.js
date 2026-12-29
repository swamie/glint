"use strict";

const dragHue = (s) => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };

function dragPicture(clip, n, img) {
  const k = Math.max(1, Math.min(3, window.devicePixelRatio || 1)), W = 176, H = 99 + 28;
  const cv = document.createElement("canvas");
  cv.width = Math.round(W * k);
  cv.height = Math.round(H * k);
  const g = cv.getContext("2d"), css = getComputedStyle(document.documentElement), col = (v, d) => css.getPropertyValue(v).trim() || d;
  g.scale(k, k);
  g.fillStyle = col("--raised-2", "#151b27");
  g.beginPath();
  g.roundRect(0, 0, W, H, 7);
  g.fill();
  g.save();
  g.beginPath();
  g.roundRect(4, 4, W - 8, 95, 5);
  g.clip();
  const grad = g.createLinearGradient(0, 0, W, 99), h = dragHue(clip.game);
  grad.addColorStop(0, `hsl(${h} 45% 22%)`);
  grad.addColorStop(1, `hsl(${(h + 50) % 360} 50% 12%)`);
  g.fillStyle = grad;
  g.fillRect(4, 4, W - 8, 95);
  if (img) {
    const s = Math.max((W - 8) / img.width, 95 / img.height), w = img.width * s, hh = img.height * s;
    g.drawImage(img, 4 + (W - 8 - w) / 2, 4 + (95 - hh) / 2, w, hh);
  }
  g.restore();
  g.fillStyle = col("--text", "#e8edf6");
  g.font = "600 12px 'Segoe UI', system-ui, sans-serif";
  g.textBaseline = "middle";
  let title = String(clip.title || "");
  while (title.length > 1 && g.measureText(title).width > W - 16) title = title.slice(0, -2).trimEnd() + "…";
  g.fillText(title, 8, 99 + 13);
  if (n > 1) {
    const label = String(n), bw = Math.max(22, g.measureText(label).width + 12);
    g.fillStyle = col("--accent", "#62b6f7");
    g.beginPath();
    g.roundRect(W - bw - 8, 8, bw, 20, 10);
    g.fill();
    g.fillStyle = col("--accent-ink", "#051322");
    g.font = "700 12px 'Segoe UI', system-ui, sans-serif";
    g.textAlign = "center";
    g.fillText(label, W - 8 - bw / 2, 18.5);
  }
  return cv.toDataURL("image/png");
}

async function dragThumb(clip) {
  if (!clip?.thumb) return null;
  try {
    const res = await fetch(window.__TAURI__.core.convertFileSrc(clip.thumb, window.GLINT_FILES));
    if (!res.ok) return null;
    return await createImageBitmap(await res.blob());
  } catch { return null; }
}

async function dragOutFiles(clips, bitmap) {
  clips = (clips || []).filter((c) => c && typeof c.path === "string" && c.path);
  if (!clips.length) return null;
  let image;
  try { image = dragPicture(clips[0], clips.length, bitmap || null); }
  catch (e) { console.warn("Glint: no drag picture", e); image = dragPicture(clips[0], clips.length, null); }
  const core = window.__TAURI__.core, Channel = core.Channel;
  let result = null;
  const onEvent = Channel ? new Channel() : null;
  if (onEvent) onEvent.onmessage = (m) => { result = m?.result ?? null; };
  await core.invoke("plugin:drag|start_drag", { item: clips.map((c) => c.path), image, options: { mode: "copy" }, onEvent });
  return result;
}
