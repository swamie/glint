"use strict";
const ERRLOG_MAX = 20;
const errlogSaid = new Set();

const errlogPlaces = (stack) => [...String(stack || "").matchAll(/([\w.-]+\.(?:js|html)):(\d+):(\d+)/g)].slice(0, 3).map((m) => m[0]).join(" < ");

const ERRLOG_BUILT_IN = /^(TypeError|ReferenceError|RangeError|SyntaxError|URIError|EvalError|DOMException)$/;
function errlogText(kind, e, at = "") {
  if (typeof e === "string") return `${kind}: a text of ${e.length} characters`;
  if (!e || typeof e !== "object" || !("message" in e)) return `${kind}: ${e === null ? "null" : typeof e}${at && ` at ${at}`}`;
  const type = e.constructor?.name || "Error";
  const said = ERRLOG_BUILT_IN.test(type)
    ? `: ${String(e.message).replace(/"[^]*"|"[^]*$/g, '"..."').replace(/'([^']*)'/g, (all, w) => (/^[\w$.]{1,40}$/.test(w) ? all : "'...'")).replace(/[\w-]+:\/\/\S+/g, "<address>").slice(0, 200)}`
    : "";
  const where = errlogPlaces(e.stack) || at;
  return `${kind}: ${type === "DOMException" ? e.name : type}${said}${where && ` at ${where}`}`;
}

function errlogSend(text) {
  if (errlogSaid.has(text) || errlogSaid.size >= ERRLOG_MAX) return;
  errlogSaid.add(text);
  window.__TAURI__?.core?.invoke("ui_log", { text: errlogSaid.size === ERRLOG_MAX ? `${text} (the last one written in this run)` : text })?.catch?.(() => {});
}

window.addEventListener("error", (e) => {
  if (/ResizeObserver loop/.test(e.message)) return;
  errlogSend(errlogText("error", e.error ?? undefined, e.filename ? errlogPlaces(`${e.filename}:${e.lineno}:${e.colno}`) : ""));
});
window.addEventListener("unhandledrejection", (e) => errlogSend(errlogText("unhandled rejection", e.reason)));
