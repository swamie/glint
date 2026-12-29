import { newDoc } from "./doc.js";
import { formEvents, formHtml, optionsOf } from "./export.js";
import { ending, FORMATS, loadPicture, makePicture, sendMade } from "./io.js";
import { Looks } from "./look.js";
import { applyTemplate, loadTemplates } from "./templates.js";

async function one(clip, tpl, o) {
  const env = { src: await loadPicture(clip.path), skip: null, bare: false, assets: new Map(), look: new Looks() };
  try {
    const plain = newDoc(env.src.width, env.src.height), doc = tpl ? await applyTemplate(plain, tpl, env.assets) : plain, opts = optionsOf(o);
    const made = await makePicture(doc, env, { ...opts, format: o.format === "same" ? ending(clip.path) : o.format, ...(o.format === "same" ? { quality: 95 } : {}) });
    await sendMade(made, "copy", clip.id);
  } finally {
    env.look.end();
    env.src.close?.();
    for (const a of env.assets.values()) a.src.close?.();
  }
}

/** The same template, format and size for several screenshots. Each one gets a new copy. */
export async function openBatch(clips) {
  let all = [];
  try { all = await loadTemplates(); } catch (e) { console.error("Glint: the templates could not be read", e); }
  const o = { template: "", format: "same", quality: 90, scale: 100, limit: 0 }, box = $("#confirm");
  let running = false, stop = false;
  box.innerHTML = `<div class="confirm-box sx-dlg" role="dialog" aria-label="${esc(t("Edit screenshots"))}"><h3>${esc(t("Edit screenshots"))}<span>${clips.length}</span></h3><div class="sx-form"></div>
    <div class="confirm-row"><button type="button" class="btn" data-do="close">${esc(t("Cancel"))}</button><button type="button" class="btn primary" data-do="run">${esc(t("Save copies"))}</button></div></div>`;
  box.hidden = false;
  const form = box.querySelector(".sx-form"), first = () => `<label class="sx-row"><span>${esc(t("Template"))}</span><select class="field" data-tpl><option value="">${esc(t("None"))}</option>${all.map((x) => `<option value="${esc(x.file)}"${x.file === o.template ? " selected" : ""}>${esc(x.name)}</option>`).join("")}</select></label>`;
  const draw = () => { form.innerHTML = formHtml(o, { first: first(), formats: [["same", t("Original")], ...FORMATS], limits: true }); };
  const close = () => { box.hidden = true; box.innerHTML = ""; box.onclick = null; askKey = null; };
  const run = async () => {
    running = true;
    const go = box.querySelector('[data-do="run"]'), tpl = all.find((x) => x.file === o.template), failed = [];
    form.inert = go.disabled = true;
    let done = 0;
    for (const c of clips) {
      if (stop) break;
      go.textContent = `${done + failed.length + 1} / ${clips.length}`;
      try { await one(c, tpl, o); done++; } catch (e) { console.error("Glint: a screenshot could not be edited", c.path, e); failed.push(`${c.title}: ${e?.message || e}`); }
    }
    close();
    if (failed.length) flash(`${t("{n} could not be saved", { n: failed.length })}\n${failed.slice(0, 3).join("\n")}`, true, 8000);
    else flash(t("{n} screenshots saved", { n: done }));
  };
  const cancel = () => { if (running) stop = true; else close(); };
  box.onclick = (e) => {
    const b = e.target.closest("[data-do]");
    if (b?.dataset.do === "close" || (e.target === box && !running)) cancel();
    else if (b && !running) run();
  };
  askKey = (e) => { if (e.code === "Escape") cancel(); else if (e.code === "Enter" && !running && !e.target.closest?.("button, select")) run(); else return "pass"; };
  form.addEventListener("change", (e) => { if ("tpl" in e.target.dataset) o.template = e.target.value; });
  draw();
  formEvents(form, o, draw, () => {});
}
