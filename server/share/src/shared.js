export const NOINDEX = { "X-Robots-Tag": "noindex" };

export async function sha256Hex(text) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha(text) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function readCount(env, k) {
  const o = await env.BUCKET.get(k);
  if (!o) return { n: 0, last: 0 };
  try { return await o.json(); } catch { return { n: 0, last: 0 }; }
}

export async function underLimit(env, what, ip, slot, max, add) {
  const k = `pl/${slot}/${what}-${await sha(`${ip}|${slot}`)}.json`;
  const c = await readCount(env, k);
  if (c.n >= max) return false;
  if (add) await env.BUCKET.put(k, JSON.stringify({ n: c.n + 1, last: Date.now() }), { httpMetadata: { contentType: "application/json" } });
  return true;
}
