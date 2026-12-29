import { outSize } from "./frame.js";
import { finished, newCanvas } from "./render.js";

export async function loadPicture(path) {
  const answer = await fetch(fileSrc(path));
  if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
  return createImageBitmap(await answer.blob());
}

export const ending = (path) => (/\.jpe?g$/i.test(path) ? "jpg" : /\.webp$/i.test(path) ? "webp" : "png");
export const FORMATS = [["png", "PNG"], ["jpg", "JPG"], ["webp", "WebP"]];
const MIME = { jpg: "image/jpeg", webp: "image/webp" };

const send = (made, to, id = "", layers = false) => T.core.invoke("screenshot_out", made.body, { headers: { "x-id": id, "x-to": to, "x-kind": made.kind, "x-width": String(made.w), "x-height": String(made.h), "x-format": made.format, "x-layers": layers ? "1" : "" } });

/** The canvas as it goes to Glint. Of a PNG only the pixels go over: Glint makes the file, eight times faster than here. */
async function encoded(canvas, format, quality) {
  const { width: w, height: h } = canvas;
  if (format === "png") return { kind: "rgba", format, w, h, quality, body: new Uint8Array(canvas.getContext("2d").getImageData(0, 0, w, h).data.buffer) };
  let from = canvas;
  if (format === "jpg") {
    from = newCanvas(w, h);
    const x = from.getContext("2d");
    x.fillStyle = "#fff";
    x.fillRect(0, 0, w, h);
    x.drawImage(canvas, 0, 0);
  }
  const blob = await new Promise((ok, no) => from.toBlob((b) => (b?.type === MIME[format] ? ok(b) : no(new Error(t("The picture could not be made.")))), MIME[format], quality / 100));
  if (from !== canvas) from.width = 0;
  return { kind: "file", format, w, h, quality, size: blob.size, body: new Uint8Array(await blob.arrayBuffer()) };
}

const fontsOf = (doc) => fontsReadyFor(doc.layers.filter((l) => l.type === "text").map((l) => ({ kind: "text", font: l.font })));

/**
 * The finished picture in a format. `scale` makes it smaller, `limit` is the most bytes the file may have: first the
 * quality goes down, then the size. `going` ends it early once the answer is no longer wanted.
 */
export async function makePicture(doc, env, { format, quality = 95, scale = 1, limit = 0, measure = false }, going = () => true) {
  await fontsOf(doc);
  const full = outSize(doc);
  let canvas = finished(doc, env, scale);
  const make = async (q) => {
    const made = await encoded(canvas, format, q);
    if (made.size === undefined && (limit || measure)) made.size = (await send(made, "size")).size;
    return made;
  };
  try {
    let made = await make(quality);
    for (let round = 0; limit && made.size > limit && round < 8; round++) {
      if (!going()) return null;
      if (format !== "png" && round === 0) {
        let low = Math.min(40, quality), high = quality;
        made = await make(low);
        while (made.size <= limit && high - low > 2) {
          if (!going()) return null;
          const q = Math.round((low + high) / 2), next = await make(q);
          if (next.size <= limit) { low = q; made = next; } else high = q;
        }
        continue;
      }
      // Fewer pixels: the file shrinks a little less than they do.
      scale = Math.max(1 / Math.min(full.w, full.h), scale * Math.min(0.92, Math.sqrt(limit / made.size) * 0.96));
      canvas.width = 0;
      canvas = finished(doc, env, scale);
      made = await make(format === "png" ? quality : Math.min(quality, 80));
    }
    return going() ? made : null;
  } finally { canvas.width = 0; }
}

export const sendMade = send;
/** The quick way: in the format of the original, at full size. */
export const sendPicture = async (ed, to) => send(await makePicture(ed.doc, ed.env, { format: ending(ed.clip.path) }), to, ed.clip.id, true);
