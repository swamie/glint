"use strict";

const THUMB_IMG_STYLE = "position:absolute;inset:0;width:100%;height:100%;object-fit:contain;object-position:50% 50%;background:#000;display:block";

function gameFolderName(game) {
  const g = String(game || "");
  if (!g.trim().replace(/^\.+|\.+$/g, "").trim()) return "Other";
  const cleaned = g.replace(/[<>:"/\\|?*\u0000-\u001f\u007f-\u009f]/g, " ").split(/\s+/).filter(Boolean).join(" ").replace(/^[. ]+|[. ]+$/g, "");
  return cleaned ? [...cleaned].slice(0, 60).join("") : "Clip";
}

function folderDiffers(c) {
  const f = String(c.folder || "").toLowerCase();
  if (!f) return false;
  return f !== String(c.game || "").toLowerCase() && f !== gameFolderName(c.game).toLowerCase();
}

function win10CaptureHint() {
  const build = (S.hardware && S.hardware.windows_build) || 0;
  if (!build || build >= 22000) return "";
  return `<br><span style="color:var(--warn)">${t("Windows 10 shows a yellow border with Graphics Capture, so Auto uses Desktop Duplication.")}</span>`;
}

function cssColorHex(value) {
  const v = String(value || "").trim();
  if (!v) return "";
  const probe = document.createElement("i");
  probe.style.color = "";
  probe.style.color = v;
  if (!probe.style.color) return "";
  probe.style.display = "none";
  document.body.append(probe);
  const rgb = getComputedStyle(probe).color;
  probe.remove();
  const m = rgb.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/);
  if (!m) return "";
  return "#" + m.slice(1, 4).map((n) => Math.round(Math.min(255, Math.max(0, +n))).toString(16).padStart(2, "0")).join("");
}

let iconSent = "";
function themeIconArgs() {
  const on = !!S.settings.icon_theme;
  const css = getComputedStyle(document.documentElement);
  const accent = on ? cssColorHex(css.getPropertyValue("--accent")) : "";
  const accent2 = on ? cssColorHex(css.getPropertyValue("--accent-2")) : "";
  return { on, accent, accent2 };
}
function syncThemeIcon() {
  if (typeof S === "undefined" || !S.settings || !window.__TAURI__ || (S.settings.icon_theme && glintCssIsLoading())) return;
  const { on, accent, accent2 } = themeIconArgs();
  const key = `${on}|${accent}|${accent2}`;
  if (key === iconSent) return;
  iconSent = key;
  invoke("set_app_icon", { on, accent, accent2 }).catch(() => {});
  if (on && accent && (S.settings.icon_accent !== accent || (S.settings.icon_accent_2 || "") !== accent2)) {
    S.settings.icon_accent = accent;
    S.settings.icon_accent_2 = accent2;
    saveSettings();
  }
}

{
  const apply = window.applyGlintTheme;
  window.applyGlintTheme = (id, css) => {
    apply(id, css);
    setTimeout(syncThemeIcon, 0);
  };
}
for (const end of ["load", "error"]) document.addEventListener(end, (e) => { if (e.target.id === "custom-css") syncThemeIcon(); }, true);
document.addEventListener("change", (e) => {
  if (e.target?.dataset?.set === "icon_theme") setTimeout(syncThemeIcon, 0);
});

function iconReloadButton() {
  return `<button type="button" class="btn sm" data-icon-reload title="${esc(t("Set the window, taskbar, tray and shortcut icons again"))}">${ICON.refresh}${esc(t("Reload icon"))}</button>`;
}
document.addEventListener("click", async (e) => {
  const btn = e.target.closest?.("[data-icon-reload]");
  if (!btn || !S.settings) return;
  const args = themeIconArgs();
  iconSent = `${args.on}|${args.accent}|${args.accent2}`;
  btn.disabled = true;
  try {
    const done = await invoke("reload_app_icon", args);
    if (args.on && args.accent && (S.settings.icon_accent !== args.accent || (S.settings.icon_accent_2 || "") !== args.accent2)) {
      S.settings.icon_accent = args.accent;
      S.settings.icon_accent_2 = args.accent2;
      saveSettings();
    }
    flash(done && done.tray === false ? t("Icon reloaded on the window. The tray icon could not be changed.") : t("Icon reloaded"));
  } catch (err) { fail(err); } finally { btn.disabled = false; }
});
