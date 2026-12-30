"use strict";

window.GLINT_LANGS = { en: { name: "English", dict: {} } };
let glintLang = "en";

function glintAddLanguage(code, name, dict) {
  const lang = window.GLINT_LANGS[code] || (window.GLINT_LANGS[code] = { name, dict: {} });
  lang.name = name;
  Object.assign(lang.dict, dict);
}

function glintSetLanguage(code) {
  glintLang = window.GLINT_LANGS[code] ? code : "en";
  document.documentElement.lang = glintLang;
  try { localStorage.setItem("glint.lang", glintLang); } catch {}
  return glintLang;
}

const GLINT_LINUX = /Linux/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent);
/* What a copied clip can be pasted into. Linux: Discord takes only pasted pictures there (a pasted video does
   nothing, whatever the clipboard holds), so the message says how to send a clip to it instead. */
function copiedText() {
  return GLINT_LINUX ? t("Clip copied. Paste it into a folder or chat. Discord on Linux only takes pasted pictures: use its + button to upload the clip.") : t("Clip copied. Paste it anywhere.");
}

/** `own`: a plugin's texts, which go before the app's: "Cut" is another word for a clip than between two scenes. */
function t(text, vars, own) {
  const dict = window.GLINT_LANGS[glintLang]?.dict;
  let s = own?.[text] || (dict && dict[text]) || text;
  if (vars) s = s.replace(/\{(\w+)\}/g, (whole, key) => (key in vars ? String(vars[key]) : whole));
  if (GLINT_LINUX) s = s.replace(/\b(blur-cli|ffmpeg|ffprobe|vspipe)\.exe\b/g, "$1");
  if (GLINT_LINUX && s.includes("Windows")) s = s.replace(/\bthe Windows default\b/g, "the system default").replace(/\bWindows default\b/g, "System default").replace(" Needs Windows 10 version 2004 or newer.", "").replace("Not available on this version of Windows.", "Not available here: the sound server's tools (pactl, parec) were not found.");
  return s;
}

try { glintLang = localStorage.getItem("glint.lang") || "en"; } catch {}
