// The screenshot editor itself is in shot/ and is loaded when it is opened for the first time.
const SE_ICON = { edit: '<svg viewBox="0 0 24 24"><path d="M6 2.5V18h15.5M2.5 6H18v15.5"/><path d="m10 14 7-7"/></svg>' };
let SE = null;
let seLoads = null;

function seLoad() {
  return (seLoads ||= Promise.all([import("./shot/main.js"), new Promise((ok, no) => {
    const css = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "shot/shot.css", onload: ok, onerror: no });
    document.querySelector('link[href="lang/ko.css"]').before(css);
  })]).then(([m]) => m, (e) => { seLoads = null; throw e; }));
}

async function seOpen(c) {
  if (!c || SE) return;
  let shot;
  try { shot = await seLoad(); } catch (e) { return fail(e); }
  if (SE) return;
  if (S.player) { S.player.destroy(); S.player = null; }
  const m = document.getElementById("modal");
  S.open = c.id;
  m.hidden = false;
  SE = new shot.Editor(c, m, { leave: seCancel, saved: seSaved, savedFlat: seSavedFlat });
  await SE.load();
}

function seSaved(from, meta, replaced) {
  const was = from.clip;
  if (replaced) S.clips = S.clips.filter((x) => x.id !== was.id);
  if (!S.clips.some((x) => x.id === meta.id)) S.clips.push(meta);
  if (SE === from) {
    seClose();
    shotView(meta);
  }
  flash(replaced ? t("Screenshot replaced. The original is in the Recycle Bin.") : t("Saved as “{title}”", { title: meta.title }));
}

/** The picture is saved, its layers are not: they are still in the open edit. */
function seSavedFlat(meta) {
  if (!S.clips.some((x) => x.id === meta.id)) S.clips.push(meta);
  flash(t("Saved as “{title}”. Its layers could not be kept, so the edit stays open.", { title: meta.title }), true);
}

async function seCancel() {
  if (!SE || SE.busy) return;
  cpClose(false);
  SE.dialog?.();
  SE.writeDone();
  if (SE.dirty && !(await ask(t("Throw away the changes to this screenshot?"), t("Discard")))) return;
  if (!SE) return;
  const ed = SE, c = ed.clip;
  // What is still loading, or could not be opened, is not thrown away.
  if (ed.env.src) await ed.auto.drop();
  if (SE !== ed) return;
  seClose();
  if (c.path) shotView(c); else closeClip();
}

/** Before the window closes: the edit stays, and opens again with the screenshot. True when nothing would be lost. */
async function sePause() {
  if (!SE) return true;
  if (SE.busy) return false;
  SE.writeDone();
  SE.keep();
  try { await SE.auto.now(); } catch (e) { console.error("Glint: the edit could not be kept", e); await seCancel(); return !SE; }
  seClose();
  closeClip();
  return true;
}

const SE_PASTED = (id) => ({ id, title: t("Pasted picture"), path: "", kind: "shot" });
let sePasting = false;
async function sePaste(blob) {
  if (sePasting) return;
  sePasting = true;
  try {
    const id = await T.core.invoke("shot_paste", new Uint8Array(await blob.arrayBuffer()));
    await seOpen(SE_PASTED(id));
    if (SE?.clip.id !== id) await invoke("shot_draft_drop", { id });
  } catch (e) { fail(e); } finally { sePasting = false; }
}
document.addEventListener("paste", (e) => {
  if (SE || e.defaultPrevented || !S.settings || !isLib() || !$("#modal").hidden || !$("#confirm").hidden || e.target.closest?.("input, textarea, [contenteditable], [role=dialog]") || document.querySelector(".bug-dlg, .wn-dlg")) return;
  const file = [...(e.clipboardData?.files || [])].find((f) => /^image\/(png|jpeg|webp|bmp|gif)$/.test(f.type));
  if (!file) return;
  e.preventDefault();
  sePaste(file);
});

/** An edit that was open when Glint closed or stopped is offered once. */
async function seDrafts() {
  const ids = await invoke("shot_drafts"), id = ids?.at(-1), clip = id && (S.clips.find((c) => c.id === id) || (id.startsWith("paste") && SE_PASTED(id)));
  if (!clip || SE || S.open) return;
  document.getElementById("shot-done")?.remove();
  const bar = Object.assign(document.createElement("div"), { id: "shot-done", className: "flash shot-done" });
  bar.setAttribute("role", "status");
  bar.innerHTML = `<span>${esc(t("Unsaved screenshot edit"))}</span><button type="button" class="btn sm" data-do="open">${esc(t("Open"))}</button><button type="button" class="btn sm" data-do="drop">${esc(t("Discard"))}</button>`;
  document.body.append(bar);
  bar.addEventListener("click", (e) => {
    const b = e.target.closest("[data-do]");
    if (!b) return;
    bar.remove();
    if (b.dataset.do === "open") seOpen(clip); else invoke("shot_draft_drop", { id }).catch(fail);
  });
}

async function seBatch(clips) {
  try { await seLoad(); (await import("./shot/batch.js")).openBatch(clips); } catch (e) { fail(e); }
}

function seClose() {
  if (!SE) return;
  SE.end();
  SE = null;
}

const seKey = (e) => !!SE && SE.key(e);
