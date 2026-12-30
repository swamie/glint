"use strict";

const KB_TYPING = /^(Key[A-Z]|Digit\d|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Backquote|Comma|Period|Slash|IntlBackslash)$/;
const KB_US = { Backquote: "`", Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]", Backslash: "\\", Semicolon: ";", Quote: "'", Comma: ",", Period: ".", Slash: "/", IntlBackslash: "\\" };
const KB_NAMES = { ArrowLeft: "Left", ArrowRight: "Right", ArrowUp: "Up", ArrowDown: "Down", PageUp: "PgUp", PageDown: "PgDn", PrintScreen: "PrtSc", NumpadAdd: "Num +", NumpadSubtract: "Num -", NumpadMultiply: "Num *", NumpadDivide: "Num /", NumpadDecimal: "Num ." };
const KB_KEYS = /^(F([1-9]|1\d|2[0-4])|Key[A-Z]|Digit\d|Numpad\d|NumpadMultiply|NumpadAdd|NumpadSubtract|NumpadDecimal|NumpadDivide|Insert|Delete|Home|End|PageUp|PageDown|ArrowLeft|ArrowUp|ArrowRight|ArrowDown|Backquote|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Comma|Period|Slash|IntlBackslash|Space|Tab|Enter|Backspace|CapsLock|PrintScreen|ScrollLock|Pause|Mouse[345])$/;
const kbKeyOk = (code) => KB_KEYS.test(code || "");
const KB_ACCENTS = { "̀": "`", "́": "´", "̂": "^", "̃": "~", "̈": "¨", "̊": "°", "̌": "ˇ", "̧": "¸" };

function keyLabelFrom(code, layout) {
  if (!code) return "";
  if (KB_NAMES[code]) return KB_NAMES[code];
  if (KB_TYPING.test(code)) {
    const raw = layout ? (typeof layout.get === "function" ? layout.get(code) : layout[code]) : undefined;
    const ch = raw && (KB_ACCENTS[raw] || raw.trim());
    if (ch) { const up = ch.toUpperCase(); return ch.length === 1 && up.length === 1 ? up : ch; }
    if (layout) return code.replace(/^Key/, "").replace(/^Digit/, "");
    if (KB_US[code]) return KB_US[code];
  }
  return code.replace(/^Key/, "").replace(/^Digit/, "").replace(/^Numpad/, "Num ").replace(/^Mouse/, "Mouse ");
}

let kbLayout = null;
let kbLayoutSig = "";
const keyLabel = (code) => keyLabelFrom(code, kbLayout);
async function kbLayoutRefresh() {
  let next = null;
  try {
    const map = await navigator.keyboard.getLayoutMap();
    next = {};
    for (const [code, ch] of map) next[code] = ch;
    if (!Object.keys(next).length) next = null;
  } catch { }
  const sig = next ? JSON.stringify(next) : "";
  if (sig === kbLayoutSig) return false;
  kbLayout = next;
  kbLayoutSig = sig;
  return true;
}

if (typeof navigator !== "undefined") kbLayoutRefresh();

if (typeof module !== "undefined") module.exports = { keyLabelFrom, kbKeyOk, KB_KEYS, KB_TYPING };

