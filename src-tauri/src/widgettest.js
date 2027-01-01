// Runs in the pages of Streamlabs' widgets, in the preview and in the stream's own copy. A test is handed to the page as
// a message from Streamlabs' server, so the widget plays what it plays for a real one. The test itself is sent nowhere.
(() => {
  if (window.__glintWidget || !/(^|\.)streamlabs\.com$/.test(location.hostname)) return;
  const ENDS = "glint_test_ms", sockets = new Set(), Socket = window.WebSocket;
  const GLINT = ["http://tauri.localhost", "tauri://localhost"];
  window.WebSocket = class extends Socket { constructor(...a) { super(...a); sockets.add(this); this.addEventListener("close", () => sockets.delete(this)); } };
  // Most widgets of one account share a worker that holds the line and hands each event to all of them.
  const mine = new Set(), came = new Set(), Shared = window.SharedWorker;
  let worker = null, accounts = [];
  if (Shared) window.SharedWorker = class extends Shared {
    constructor(...a) {
      super(...a);
      const port = this.port, post = port.postMessage;
      port.postMessage = (m, ...more) => { if (m && m.method === "setConfig") accounts = Object.keys((m.arguments && m.arguments.platforms) || {}); return post.call(port, m, ...more); };
      port.addEventListener("message", (e) => {
        const d = e.data || {};
        if (d.type === "connected") worker = port;
        const of = [].concat((d.arguments || [])[0]).map((m) => m && m.payload && m.payload.glintTest).find(Boolean);
        if (of && !mine.has(of)) e.stopImmediatePropagation();
        else if (of) came.add(of);
      });
    }
  };
  const byWorker = (event) => {
    const id = Math.random().toString(36).slice(2), use = ["youtube_account", "kick_account", "facebook_account"].find((x) => accounts.includes(x));
    mine.add(id);
    worker.postMessage({ method: "onIOEvent", arguments: { ...event, ...(event.for === "twitch_account" && !accounts.includes(event.for) && use && /^(follow|subscription)$/.test(event.type) ? { for: use } : {}), message: event.message.map((m) => ({ ...m, glintTest: id })) } });
    return id;
  };
  const withSample = (ms) => {
    const u = new URL(location.href);
    for (const [k, v] of [["simulate", 1], [ENDS, ms]]) if (ms) u.searchParams.set(k, v); else u.searchParams.delete(k);
    location.replace(u);
  };
  const ms = +new URLSearchParams(location.search).get(ENDS);
  if (ms) setTimeout(withSample, Math.min(Math.max(ms, 1000), 60000), 0);
  /** `said`: "sent", "sample", "offline" (no line to Streamlabs) or "dead" (the link is no longer valid), and after a sent one "still" when nothing in the page moved. */
  window.__glintWidget = ({ event, sample }, said = () => {}) => {
    if (/^Oops!/.test(document.title)) return said("dead"), "dead";
    if (sample) return said("sample"), setTimeout(withSample, 50, sample), "sample";
    const line = [...sockets].filter((s) => s.readyState === 1 && /(^|\.)streamlabs\.com$/.test(new URL(s.url).hostname)).pop();
    if (!line && !worker) return said("offline"), "offline";
    let moves = 0;
    const watch = new MutationObserver(() => { moves++; });
    watch.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    const id = worker && byWorker(event);
    if (!worker) line.dispatchEvent(new MessageEvent("message", { data: `42${JSON.stringify(["event", event])}` }));
    // The worker drops an event of an account that is not connected. A picture that is painted cannot be watched this way.
    setTimeout(() => { watch.disconnect(); said((!worker || came.has(id)) && (moves || document.querySelector("canvas")) ? "sent" : "still"); }, 4000);
    return "sent";
  };
  window.addEventListener("message", (e) => {
    const ask = e.data && e.data.glintWidgetTest;
    // Only Glint's own preview may ask, not a page that shows a widget in itself.
    if (!ask || window.parent === window || window.parent !== window.top || e.source !== window.parent || !GLINT.includes(e.origin)) return;
    window.__glintWidget(ask, (said) => e.source.postMessage({ glintWidgetSaid: { id: ask.id, said } }, e.origin));
  });
})();
