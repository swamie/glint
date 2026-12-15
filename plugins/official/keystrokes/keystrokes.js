// Keystrokes: the keys and mouse buttons you press, as an overlay on the screen.
// An official Glint plugin (plugins/official/keystrokes in Glint's repository).
//
// The overlay itself is the input overlay by girlglock (https://overlay.girlglock.com,
// github.com/girlglock/input-overlay, GPL-3.0). It is a web page, loaded from its author's site into
// a see-through window that Glint keeps on top of the screen; none of its files are part of Glint or
// of this plugin. On its own that page needs a helper program to tell it what is pressed. Here Glint
// is that helper (src-tauri/src/inputview.rs, keyfeed.rs).
//
// What this script does:
//   - reads the overlay link (the configurator's "copy url": the look and the layout, packed into
//     its `cfg` part) and works out which keys and mouse parts that layout shows;
//   - asks Glint for the overlay window with exactly that list. Glint passes on those keys and
//     nothing else, so what is typed on other keys never reaches the page;
//   - keeps where the window was put, its size and its opacity.
//
// The page is somebody else's. It gets the presses of the keys it shows, on this PC, and nothing
// from Glint: no settings, no clips, no names.
const { t, esc } = Glint;
const ID = "keystrokes";
const HOST = "overlay.girlglock.com";
const PROJECT = "https://github.com/girlglock/input-overlay";
// The layout Glint ships with: number row, QWER, ASDF, modifiers, mouse buttons, wheel, A/D history and a mouse pad.
const DEFAULT_LINK = "https://overlay.girlglock.com/?cfg=eNp1ld1O2zAUx9_FF1yVKm6allXKRQdDm8Y0Bki7QMhy45PEwnUy26VEE5fTHmPaG-4R5nyVxjFE9MPHv7__Pj49foSKZKLYk6QQhYqjJF0s2cmjHeWSJoY_AUkLabrwWVA_w_Am64KY1g_DTdgNzpcbtmhDxc4ILqEPpPVzzBytlzZ_TbAxqSjjOx3PWwubQjFQ3SDhTECM20ipQGuiE1oPdWNU8i01vJBElwDMTg2CEyqpKDIiIAPJSMqFINuCQczlEyjDZXaS0S2UlBFZkATSeLiFPWcmb1ezimETa-yndMtFFa8Vp-KaP4PoDAvWxK3MtthpIEZRLogGqbndOzeVtTWMCZCZyVu3x-M5z3Jh_w3Z4oOczm2SGNeGygRar1e0sm7j-5_IVCWgFaqNYDRBe7TCE5Q3r89oFS2ms2iCKrQKJkjQDQg7F6OXyQCcjUGMZ9MROHPB0AMuzqbLERm65HxMzsZO5y5m6KYDa3cHNGjAbrM9fLd-7-I_xque4T5DDv7NhfeezYbLqRf-7sLggd-FfaYc-oNLK0-2Iu-mb1xUQGp0zlPTSsxGWetOuhe4_fjp8s4VoR73waG0HIW1S2tflfTl5S7vwsyzdXwoMYe-cOnUQ_vRS1_iEqPE2_XWl3ovcX53c-VTocL4RF4rzxVaX41OQJc06WoobDBfKh2Z2-v1-aCU2nZSW-r9LDqpYLoIG7UwxJ6O8QWPZVTdpt7UiYJgJDJoHzpRhRCghpk58HM8aiMare7RqZ3_78_fX-3bb_RwJMlluTO2hWpTqOr44NuMWdXT137YfbJtN3kE9hmqRr4v9rbyHiaouTDsjYNWRu1g0tm-re-a-jdgvR1a9lc7V9Cyn6nAftdwwRUk9QXVjo_SaG-h1mrUWY3cc5jXbeLl4T_jjFXg";
const DEFAULTS = { on: false, link: DEFAULT_LINK, size: 100, opacity: 100, x: null, y: null, width: 0, height: 0 };
const ICON_K = '<svg viewBox="0 0 24 24"><rect x="2" y="6.500" width="20" height="11" rx="2"/><path d="M6 10.500h.010M10 10.500h.010M14 10.500h.010M18 10.500h.010M7.500 14h9"/></svg>';

const st = {
  parsed: null,      // the link last read: { link, ok, error, ... } (parseLink)
  reading: null,     // the read in flight
  status: { on: false },
  old: false,        // this Glint has no overlay window (older than the plugin needs)
  error: "",         // why the overlay did not show
  applied: "",       // the spec Glint was last asked to show, as text
  size: null,        // the Size the window's measures were last scaled for
  timer: 0,
};

/* ---------- pure helpers (tested under Node: tools/keystrokes-test.js) ---------- */

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

// The overlay's names for keys, and the Windows key code each one is (its "rawcode").
const KEYS = (() => {
  const k = {};
  for (let i = 0; i < 26; i++) k["key_" + String.fromCharCode(97 + i)] = 65 + i;
  for (let i = 0; i < 10; i++) { k["key_" + i] = 48 + i; k["key_numpad_" + i] = 96 + i; }
  for (let i = 1; i <= 24; i++) k["key_f" + i] = 111 + i;
  return Object.assign(k, {
    key_escape: 27, key_minus: 189, key_equals: 187, key_backspace: 8, key_printscreen: 44, key_scrolllock: 145, key_pause: 19,
    key_insert: 45, key_delete: 46, key_home: 36, key_end: 35, key_pageup: 33, key_pagedown: 34, key_tab: 9,
    key_openbracket: 219, key_closebracket: 221, key_backslash: 220, key_capslock: 20, key_semicolon: 186, key_apostrophe: 222,
    key_enter: 13, key_leftshift: 160, key_comma: 188, key_period: 190, key_slash: 191, key_rightshift: 161,
    key_leftctrl: 162, key_leftwin: 91, key_leftalt: 164, key_space: 32, key_rightalt: 165, key_rightwin: 92, key_menu: 93, key_rightctrl: 163,
    key_leftarrow: 37, key_uparrow: 38, key_rightarrow: 39, key_downarrow: 40, key_numlock: 144,
    key_numpad_divide: 111, key_numpad_multiply: 106, key_numpad_subtract: 109, key_numpad_add: 107, key_numpad_enter: 108, key_numpad_decimal: 110,
    key_iso_backslash: 226,
  });
})();
const BUTTONS = { mouse_left: [1], mouse_right: [2], mouse_middle: [3], mouse_4: [4], mouse_5: [5], mouse_side: [4, 5] };
const WHEEL = ["scroller", "scroll_up", "scroll_down", "scroll_updown"];

/** "W" for key_w, "LEFT SHIFT" for key_leftshift: a key's name for the "Shown" list. */
function keyName(code) {
  return code.replace(/^key_/, "").replace(/^(left|right)(?=shift|ctrl|alt|win|arrow)/, "$1 ").replace(/^(up|down)arrow$/, "$1 arrow").replace(/^(open|close)bracket$/, "$1 bracket").replace(/_/g, " ").toUpperCase();
}

/**
 * What a layout shows, from its text (the link's keyLayout, as JSON): every key and mouse part it
 * names. The whole text is searched for the overlay's own names instead of walking its structure,
 * which has several shapes (objects, short lists, "key_a|key_b" pairs, a history's tracked keys).
 * -> { keys: [key code], names: [overlay name], buttons: [1..5], wheel, moves, gamepad }
 */
function shownIn(layout) {
  const found = new Set(String(layout).match(/[a-z$][a-z0-9_]*/g) || []);
  const names = [...found].filter((n) => Object.hasOwn(KEYS, n)).sort((a, b) => KEYS[a] - KEYS[b]);
  const buttons = [...new Set([...found].flatMap((n) => (Object.hasOwn(BUTTONS, n) ? BUTTONS[n] : [])))].sort();
  return {
    names,
    keys: names.map((n) => KEYS[n]),
    buttons,
    wheel: WHEEL.some((n) => found.has(n)),
    moves: found.has("mouse_pad"),
    gamepad: [...found].some((n) => n.startsWith("gp_")),
  };
}

/** How large a window the layout wants at 100%, from its items' boxes: { width, height } (a guess that errs large; the window is see-through). */
function layoutSize(layout) {
  let items = null;
  try { items = JSON.parse(layout); } catch { /* another shape: the default below */ }
  const boxes = (Array.isArray(items) ? items : []).filter((i) => i && typeof i === "object" && !Array.isArray(i) && [i.x, i.y, i.w, i.h].every(Number.isFinite));
  if (!boxes.length) return { width: 700, height: 320 };
  const U = 56.25; // one key and the gap after it
  const l = Math.min(...boxes.map((b) => b.x)), tp = Math.min(...boxes.map((b) => b.y));
  const r = Math.max(...boxes.map((b) => b.x + b.w * U)), bt = Math.max(...boxes.map((b) => b.y + b.h * U));
  return { width: clamp(Math.round(r - l + 80), 160, 3000), height: clamp(Math.round(bt - tp + 80), 120, 2000) };
}

/** Unpack what the overlay packs (deflate, as web-safe Base64): the text, or null. */
async function inflate(packed) {
  try {
    const bin = atob(String(packed).replace(/-/g, "+").replace(/_/g, "/"));
    const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
    return await new Response(stream).text();
  } catch {
    return null;
  }
}

/**
 * Read an overlay link.
 * -> { link, ok: true, query, shown, size } where `query` is the page's settings as plain query
 *    text (without the link's own connection parts: Glint adds its own), or { link, ok: false, error }.
 */
async function parseLink(link) {
  const bad = (error) => ({ link, ok: false, error });
  let url;
  try { url = new URL(String(link).trim()); } catch { return bad("link"); }
  if (url.protocol !== "https:" || url.hostname.toLowerCase() !== HOST || url.port || url.username) return bad("host");
  let params = url.searchParams;
  if (params.has("cfg")) {
    const text = await inflate(params.get("cfg"));
    if (text == null) return bad("read");
    const inner = new URLSearchParams(text);
    if (!inner.has("keyLayout") && params.has("keyLayout")) inner.set("keyLayout", params.get("keyLayout"));
    params = inner;
  } else {
    params = new URLSearchParams(params);
  }
  for (const k of ["cfg", "ws", "wsauth"]) params.delete(k);
  let layout = params.get("keyLayout") || "";
  if (!layout) return bad([1, 2, 3, 4, 5].some((n) => params.has("customLayoutRow" + n)) || params.has("customLayoutMouse") ? "old" : "empty");
  if (!/^[[{]/.test(layout)) layout = (await inflate(layout)) || "";
  const shown = shownIn(layout);
  if (!shown.keys.length && !shown.buttons.length && !shown.wheel && !shown.moves) return bad("empty");
  // The mouse pad can light up while the left button is held: it needs to hear that button.
  if (shown.moves && params.get("mouse_trail_highlight_m1") === "1" && !shown.buttons.includes(1)) shown.buttons = [1, ...shown.buttons];
  return { link, ok: true, query: params.toString(), shown, size: layoutSize(layout) };
}

/** What Glint is asked to show (inputview_start's spec), from a read link and the plugin's settings. */
function specFor(parsed, s) {
  const zoom = clamp(Number.isFinite(+s.size) && +s.size ? +s.size : 100, 50, 200) / 100;
  const own = +s.width > 0 && +s.height > 0;
  return {
    url: `https://${HOST}/?${parsed.query}`,
    keys: parsed.shown.keys,
    buttons: parsed.shown.buttons,
    moves: parsed.shown.moves,
    wheel: parsed.shown.wheel,
    x: Number.isFinite(s.x) && Number.isFinite(s.y) ? Math.round(s.x) : null,
    y: Number.isFinite(s.x) && Number.isFinite(s.y) ? Math.round(s.y) : null,
    width: Math.round(own ? +s.width : parsed.size.width * zoom),
    height: Math.round(own ? +s.height : parsed.size.height * zoom),
    zoom,
    opacity: clamp(Number.isFinite(+s.opacity) && +s.opacity ? +s.opacity : 100, 20, 100) / 100,
  };
}

/* ---------- the overlay ---------- */

const WHY = {
  link: "This is not a link.",
  host: "Paste a link from overlay.girlglock.com.",
  read: "This link could not be read. Copy it again from the configurator.",
  old: "This link uses an old layout format. Open it in the configurator and copy a new link.",
  empty: "This layout has no keys or mouse parts.",
};

/** The current link, read (once per link). */
function read(c) {
  const link = String(c.s.link || "").trim() || DEFAULT_LINK;
  if (st.parsed && st.parsed.link === link) return Promise.resolve(st.parsed);
  if (st.reading && st.reading.link === link) return st.reading.done;
  const done = parseLink(link).then((p) => {
    if (st.reading && st.reading.link === link) { st.parsed = p; st.reading = null; }
    return p;
  });
  st.reading = { link, done };
  return done;
}

/** What is kept for Glint's start: the overlay comes back with Glint, before its window is opened. */
function keep(c) {
  if (!st.parsed || st.parsed.link !== (String(c.s.link || "").trim() || DEFAULT_LINK)) return; // not read yet: what was kept stays
  if (st.parsed.ok) c.s.inputview = { on: !!c.s.on, spec: specFor(st.parsed, c.s) };
  else if (c.s.inputview) c.s.inputview.on = false;
}

/** Make what shows match the settings: show, show anew after a change, or hide. */
async function apply(c) {
  if (st.old) return;
  try {
    if (!c.s.on) {
      st.error = "";
      if (st.status.on || st.applied) st.status = await c.invoke("inputview_stop");
      st.applied = "";
      return;
    }
    const p = await read(c);
    if (!p.ok) {
      st.error = t(WHY[p.error] || WHY.read);
      if (st.status.on) st.status = await c.invoke("inputview_stop");
      st.applied = "";
      return;
    }
    const spec = specFor(p, c.s), text = JSON.stringify(spec);
    if (text === st.applied && st.status.on) return;
    st.status = await c.invoke("inputview_start", { plugin: ID, spec });
    st.applied = text;
    st.error = "";
    // The page takes a moment to load and connect: the state line follows.
    for (const ms of [1500, 4000, 9000]) setTimeout(() => refresh(c), ms);
  } catch (e) {
    st.error = String(e?.message ?? e);
    st.status = { on: false };
    st.applied = "";
  }
}

async function refresh(c) {
  try { st.status = (await c.invoke("inputview_status")) || { on: false }; } catch { return; }
  const el = document.querySelector(".ks-state");
  if (el) el.outerHTML = stateLine();
}

function stateLine() {
  const s = st.status;
  const text = st.old ? t("Update Glint to use Keystrokes") : !s.on ? t("Hidden") : s.editing ? t("Being moved") : s.connected ? t("Showing") : t("Loading the overlay…");
  return `<span class="ks-state${s.on && s.connected ? " on" : ""}">${esc(text)}</span>`;
}

async function toggle(c) {
  c.s.on = !c.s.on;
  await read(c);
  await apply(c);
  if (c.s.on && st.error) c.s.on = false;
  keep(c);
  c.save(true);
  if (st.error) c.flash(st.error, true);
}

async function move(c) {
  if (!st.status.on) return c.flash(t("Show the overlay first"), true);
  try {
    const was = !!st.status.editing;
    st.status = await c.invoke("inputview_edit", { on: !was });
    if (was && Number.isFinite(st.status.x)) {
      // Where it was left is kept, and is what Glint already shows: no need to show it anew.
      Object.assign(c.s, { x: st.status.x, y: st.status.y, width: st.status.width, height: st.status.height });
      st.size = c.s.size;
      if (st.parsed?.ok) st.applied = JSON.stringify(specFor(st.parsed, c.s));
      keep(c);
    }
    c.save(true);
  } catch (e) { c.fail(e); }
}

function renderPage(c) {
  const s = c.s, p = st.parsed && st.parsed.link === (String(s.link || "").trim() || DEFAULT_LINK) ? st.parsed : null;
  if (!p) read(c).then(() => c.render());
  const editing = !!st.status.editing;
  const slider = (name, min, max, step) => `<input class="range" type="range" min="${min}" max="${max}" step="${step}" data-set="${c.key(name)}" data-num value="${+s[name] || 100}"><span class="range-val">${+s[name] || 100}%</span>`;
  const shown = p && p.ok ? [...p.shown.names.map(keyName), ...(p.shown.buttons.length ? [t("Mouse buttons")] : []), ...(p.shown.wheel ? [t("Mouse wheel")] : []), ...(p.shown.moves ? [t("Mouse movement")] : [])] : [];
  const problem = st.old ? "" : st.error || (p && !p.ok ? t(WHY[p.error] || WHY.read) : "");
  return `<div class="page-head"><div><h1>${esc(t("Keystrokes"))}</h1><div class="sub">${esc(t("The keys and mouse buttons you press, shown on your screen"))}</div></div>
      <button type="button" class="btn primary" data-pact="toggle"${st.old ? " disabled" : ""}>${esc(s.on ? t("Hide overlay") : t("Show overlay"))}</button></div>
    ${problem ? `<div class="note bad">${esc(problem)}</div>` : ""}
    <div class="section"><h2>${esc(t("Overlay"))}</h2>
      ${c.row(t("Status"), "", stateLine())}
      ${c.row(t("Position"), editing ? t("Drag the overlay by its title bar and size it by its edges, then press Done") : t("Move the overlay anywhere on your screens"), `<div class="ks-btns"><button type="button" class="btn${editing ? " primary" : ""}" data-pact="move">${esc(editing ? t("Done") : t("Move"))}</button><button type="button" class="btn" data-pact="reset"${editing ? " disabled" : ""}>${esc(t("Reset"))}</button></div>`)}
      ${c.row(t("Size"), "", slider("size", 50, 200, 5))}
      ${c.row(t("Opacity"), "", slider("opacity", 20, 100, 5))}
    </div>
    <div class="section"><h2>${esc(t("Layout"))}</h2>
      ${c.row(t("Overlay link"), t("Change the keys, colors and font in the configurator, copy its link and paste it here"), `<div class="ks-btns">${c.text("link", { placeholder: `https://${HOST}/?cfg=…`, width: 280 })}<button type="button" class="btn" data-pact="configure">${esc(t("Open configurator"))}</button></div>`)}
      ${shown.length ? c.row(t("Shown"), t("Only these are read. Every other key is ignored"), `<div class="ks-shown">${shown.map((n) => `<span>${esc(n)}</span>`).join("")}</div>`) : ""}
      ${p && p.ok && p.shown.gamepad ? c.row(t("Gamepad"), t("Gamepad parts of a layout are not shown yet"), "") : ""}
      ${c.row(t("Default layout"), "", `<button type="button" class="btn" data-pact="default"${(String(s.link || "").trim() || DEFAULT_LINK) === DEFAULT_LINK ? " disabled" : ""}>${esc(t("Restore"))}</button>`)}
    </div>
    <div class="section"><h2>${esc(t("Good to know"))}</h2>
      <ul class="ks-facts">
        <li>${esc(t("The overlay is in clips and streams of the whole screen. GAME mode records only the game's window, so the overlay is not in those clips."))}</li>
        <li>${esc(t("A game in exclusive fullscreen covers the overlay. Use borderless or windowed fullscreen."))}</li>
        <li>${esc(t("Glint passes only the keys listed above to the overlay, on this PC. Nothing you type is saved."))}</li>
        <li>${esc(t("The overlay is a web page loaded from overlay.girlglock.com, so it needs an internet connection when it is shown."))}</li>
      </ul>
    </div>
    <div class="section"><h2>${esc(t("Credits"))}</h2>
      <div class="ks-credit"><div><b>${esc(t("Input overlay by girlglock"))}</b><span>${esc(t("The overlay and its configurator are girlglock's work, used from overlay.girlglock.com. Licence: GPL-3.0."))}</span></div>
        <button type="button" class="btn" data-pact="project">${esc(t("Project page"))}</button></div>
    </div>`;
}

Glint.register({
  defaults: { ...DEFAULTS },
  pages: [{
    id: "keystrokes", title: "Keystrokes", icon: ICON_K,
    render: renderPage,
    badge: () => (st.status.on ? t("On") : ""),
  }],
  actions: { toggle: (c, info) => { if (!info?.up) toggle(c).catch(c.fail); } },
  onAct: (name, el, c) => {
    switch (name) {
      case "toggle": return void toggle(c).catch(c.fail);
      case "move": return void move(c);
      case "reset":
        Object.assign(c.s, { x: null, y: null, width: 0, height: 0 });
        keep(c);
        c.save(true);
        return void apply(c).then(() => c.render());
      case "default":
        c.s.link = DEFAULT_LINK;
        Object.assign(c.s, { width: 0, height: 0 });
        return void read(c).then(() => { keep(c); c.save(true); return apply(c); }).then(() => c.render());
      case "configure": return void c.open((String(c.s.link || "").trim() || DEFAULT_LINK)).catch(c.fail);
      case "project": return void c.open(PROJECT).catch(c.fail);
    }
  },
  // Any setting was changed (Size, Opacity, the link): what is kept for the start follows, and so does what shows.
  onSave: (c) => {
    // A window the user sized keeps its shape when Size changes.
    if (st.size != null && +c.s.size !== +st.size && +c.s.width > 0 && +st.size > 0) {
      const k = +c.s.size / +st.size;
      c.s.width = Math.round(c.s.width * k);
      c.s.height = Math.round(c.s.height * k);
    }
    st.size = c.s.size;
    keep(c);
    clearTimeout(st.timer);
    st.timer = setTimeout(() => {
      if (st.status.editing) return;
      const link = String(c.s.link || "").trim() || DEFAULT_LINK;
      const fresh = !st.parsed || st.parsed.link !== link;
      // A new link: what is kept for Glint's start is this one's (or nothing, if it cannot be read).
      read(c).then(() => { if (fresh) { keep(c); c.save(); } return apply(c); }).then(() => { if (fresh || st.error) c.render(); else refresh(c); });
    }, 400);
  },
  busy: () => !!st.status.editing,
  start: async (c) => {
    st.size = c.s.size;
    try { st.status = (await c.invoke("inputview_status")) || { on: false }; } catch { st.old = true; }
    if (st.old || !st.status || typeof st.status.on !== "boolean") { st.old = true; st.status = { on: false }; return; }
    await read(c);
    // Glint brought the overlay back at its start, from what was kept: that is what shows now.
    if (st.status.on && c.s.on && c.s.inputview?.spec) st.applied = JSON.stringify(st.parsed?.ok ? specFor(st.parsed, c.s) : c.s.inputview.spec);
    await apply(c);
    c.chrome();
  },
  lang: {
    ko: {
      "Shows the keys and mouse buttons you press as an overlay on your screen, so they are in your desktop clips and streams. Pick your own layout and colors. Uses the input overlay by girlglock.": "누르는 키와 마우스 버튼을 화면 위 오버레이로 보여 줘서 데스크톱 클립과 방송에 담겨요. 레이아웃과 색을 직접 고를 수 있어요. girlglock의 입력 오버레이를 사용해요.",
      "Keystrokes": "키 입력",
      "Show / hide keystrokes": "키 입력 표시 / 숨기기",
      "The keys and mouse buttons you press, shown on your screen": "누르는 키와 마우스 버튼을 화면에 표시해요",
      "Show overlay": "오버레이 표시",
      "Hide overlay": "오버레이 숨기기",
      "Overlay": "오버레이",
      "Status": "상태",
      "Hidden": "숨김",
      "Showing": "표시 중",
      "Being moved": "이동 중",
      "Loading the overlay…": "오버레이를 불러오는 중…",
      "Update Glint to use Keystrokes": "키 입력을 쓰려면 Glint를 업데이트하세요",
      "Position": "위치",
      "Move the overlay anywhere on your screens": "오버레이를 화면 어디로든 옮길 수 있어요",
      "Drag the overlay by its title bar and size it by its edges, then press Done": "제목 표시줄을 끌어 옮기고 가장자리를 끌어 크기를 맞춘 뒤 완료를 누르세요",
      "Move": "이동",
      "Done": "완료",
      "Reset": "초기화",
      "Size": "크기",
      "Opacity": "불투명도",
      "Layout": "레이아웃",
      "Overlay link": "오버레이 링크",
      "Change the keys, colors and font in the configurator, copy its link and paste it here": "설정 페이지에서 키, 색, 글꼴을 바꾸고 링크를 복사해 여기에 붙여 넣으세요",
      "Open configurator": "설정 페이지 열기",
      "Shown": "표시되는 입력",
      "Only these are read. Every other key is ignored": "이 입력만 읽어요. 다른 키는 모두 무시해요",
      "Gamepad": "게임패드",
      "Gamepad parts of a layout are not shown yet": "레이아웃의 게임패드 부분은 아직 표시되지 않아요",
      "Default layout": "기본 레이아웃",
      "Restore": "복원",
      "Mouse buttons": "마우스 버튼",
      "Mouse wheel": "마우스 휠",
      "Mouse movement": "마우스 움직임",
      "Good to know": "알아 두세요",
      "The overlay is in clips and streams of the whole screen. GAME mode records only the game's window, so the overlay is not in those clips.": "오버레이는 화면 전체를 담는 클립과 방송에 들어가요. GAME 모드는 게임 창만 녹화하므로 그 클립에는 오버레이가 없어요.",
      "A game in exclusive fullscreen covers the overlay. Use borderless or windowed fullscreen.": "전체 화면 전용 모드의 게임은 오버레이를 가려요. 테두리 없는 창 모드나 창 전체 화면을 쓰세요.",
      "Glint passes only the keys listed above to the overlay, on this PC. Nothing you type is saved.": "Glint는 위에 나온 키만 이 PC 안에서 오버레이에 전달해요. 입력한 내용은 저장되지 않아요.",
      "The overlay is a web page loaded from overlay.girlglock.com, so it needs an internet connection when it is shown.": "오버레이는 overlay.girlglock.com에서 불러오는 웹 페이지라서 표시할 때 인터넷 연결이 필요해요.",
      "Credits": "크레딧",
      "Input overlay by girlglock": "girlglock의 입력 오버레이",
      "The overlay and its configurator are girlglock's work, used from overlay.girlglock.com. Licence: GPL-3.0.": "오버레이와 설정 페이지는 girlglock의 작품이며 overlay.girlglock.com에서 불러와 사용해요. 라이선스: GPL-3.0.",
      "Project page": "프로젝트 페이지",
      "On": "켜짐",
      "Show the overlay first": "먼저 오버레이를 표시하세요",
      "This is not a link.": "링크가 아니에요.",
      "Paste a link from overlay.girlglock.com.": "overlay.girlglock.com의 링크를 붙여 넣으세요.",
      "This link could not be read. Copy it again from the configurator.": "이 링크를 읽지 못했어요. 설정 페이지에서 다시 복사하세요.",
      "This link uses an old layout format. Open it in the configurator and copy a new link.": "이 링크는 예전 레이아웃 형식이에요. 설정 페이지에서 열어 새 링크를 복사하세요.",
      "This layout has no keys or mouse parts.": "이 레이아웃에는 키나 마우스 부분이 없어요.",
    },
    el: {
      "Shows the keys and mouse buttons you press as an overlay on your screen, so they are in your desktop clips and streams. Pick your own layout and colors. Uses the input overlay by girlglock.": "Δείχνει τα πλήκτρα και τα κουμπιά του ποντικιού που πατάς ως επικάλυψη στην οθόνη σου, ώστε να φαίνονται στα κλιπ και τις μεταδόσεις της επιφάνειας εργασίας. Διάλεξε τη δική σου διάταξη και χρώματα. Χρησιμοποιεί την επικάλυψη εισόδου του girlglock.",
      "Keystrokes": "Πλήκτρα",
      "Show / hide keystrokes": "Εμφάνιση / απόκρυψη πλήκτρων",
      "The keys and mouse buttons you press, shown on your screen": "Τα πλήκτρα και τα κουμπιά του ποντικιού που πατάς, στην οθόνη σου",
      "Show overlay": "Εμφάνιση επικάλυψης",
      "Hide overlay": "Απόκρυψη επικάλυψης",
      "Overlay": "Επικάλυψη",
      "Status": "Κατάσταση",
      "Hidden": "Κρυφή",
      "Showing": "Εμφανίζεται",
      "Being moved": "Μετακινείται",
      "Loading the overlay…": "Φόρτωση της επικάλυψης…",
      "Update Glint to use Keystrokes": "Ενημέρωσε το Glint για να χρησιμοποιήσεις τα Πλήκτρα",
      "Position": "Θέση",
      "Move the overlay anywhere on your screens": "Μετακίνησε την επικάλυψη οπουδήποτε στις οθόνες σου",
      "Drag the overlay by its title bar and size it by its edges, then press Done": "Σύρε την επικάλυψη από τη γραμμή τίτλου, άλλαξε το μέγεθος από τις άκρες και πάτησε Τέλος",
      "Move": "Μετακίνηση",
      "Done": "Τέλος",
      "Reset": "Επαναφορά",
      "Size": "Μέγεθος",
      "Opacity": "Αδιαφάνεια",
      "Layout": "Διάταξη",
      "Overlay link": "Σύνδεσμος επικάλυψης",
      "Change the keys, colors and font in the configurator, copy its link and paste it here": "Άλλαξε πλήκτρα, χρώματα και γραμματοσειρά στη σελίδα ρύθμισης, αντίγραψε τον σύνδεσμο και επικόλλησέ τον εδώ",
      "Open configurator": "Άνοιγμα σελίδας ρύθμισης",
      "Shown": "Εμφανίζονται",
      "Only these are read. Every other key is ignored": "Διαβάζονται μόνο αυτά. Κάθε άλλο πλήκτρο αγνοείται",
      "Gamepad": "Χειριστήριο",
      "Gamepad parts of a layout are not shown yet": "Τα μέρη χειριστηρίου μιας διάταξης δεν εμφανίζονται ακόμα",
      "Default layout": "Προεπιλεγμένη διάταξη",
      "Restore": "Επαναφορά",
      "Mouse buttons": "Κουμπιά ποντικιού",
      "Mouse wheel": "Ροδέλα ποντικιού",
      "Mouse movement": "Κίνηση ποντικιού",
      "Good to know": "Καλό να ξέρεις",
      "The overlay is in clips and streams of the whole screen. GAME mode records only the game's window, so the overlay is not in those clips.": "Η επικάλυψη φαίνεται στα κλιπ και τις μεταδόσεις ολόκληρης της οθόνης. Η λειτουργία GAME καταγράφει μόνο το παράθυρο του παιχνιδιού, οπότε η επικάλυψη δεν υπάρχει σε εκείνα τα κλιπ.",
      "A game in exclusive fullscreen covers the overlay. Use borderless or windowed fullscreen.": "Ένα παιχνίδι σε αποκλειστική πλήρη οθόνη καλύπτει την επικάλυψη. Χρησιμοποίησε λειτουργία χωρίς περίγραμμα ή πλήρη οθόνη σε παράθυρο.",
      "Glint passes only the keys listed above to the overlay, on this PC. Nothing you type is saved.": "Το Glint περνά στην επικάλυψη μόνο τα παραπάνω πλήκτρα, μέσα σε αυτόν τον υπολογιστή. Τίποτα από όσα πληκτρολογείς δεν αποθηκεύεται.",
      "The overlay is a web page loaded from overlay.girlglock.com, so it needs an internet connection when it is shown.": "Η επικάλυψη είναι ιστοσελίδα που φορτώνεται από το overlay.girlglock.com, οπότε χρειάζεται σύνδεση στο διαδίκτυο όταν εμφανίζεται.",
      "Credits": "Συντελεστές",
      "Input overlay by girlglock": "Επικάλυψη εισόδου από girlglock",
      "The overlay and its configurator are girlglock's work, used from overlay.girlglock.com. Licence: GPL-3.0.": "Η επικάλυψη και η σελίδα ρύθμισής της είναι έργο του girlglock και χρησιμοποιούνται από το overlay.girlglock.com. Άδεια: GPL-3.0.",
      "Project page": "Σελίδα έργου",
      "On": "Ενεργό",
      "Show the overlay first": "Εμφάνισε πρώτα την επικάλυψη",
      "This is not a link.": "Αυτό δεν είναι σύνδεσμος.",
      "Paste a link from overlay.girlglock.com.": "Επικόλλησε έναν σύνδεσμο από το overlay.girlglock.com.",
      "This link could not be read. Copy it again from the configurator.": "Ο σύνδεσμος δεν διαβάστηκε. Αντίγραψέ τον ξανά από τη σελίδα ρύθμισης.",
      "This link uses an old layout format. Open it in the configurator and copy a new link.": "Ο σύνδεσμος χρησιμοποιεί παλιά μορφή διάταξης. Άνοιξέ τον στη σελίδα ρύθμισης και αντίγραψε νέο σύνδεσμο.",
      "This layout has no keys or mouse parts.": "Αυτή η διάταξη δεν έχει πλήκτρα ή μέρη ποντικιού.",
    },
  },
  _pure: { KEYS, keyName, shownIn, layoutSize, inflate, parseLink, specFor, DEFAULT_LINK },
});
