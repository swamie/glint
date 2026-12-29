export function fakeBucket() {
  const store = new Map();
  let seq = 0;
  return {
    store,
    async get(k) { const o = store.get(k); return o ? { etag: o.etag, body: o.body, json: async () => JSON.parse(o.body), text: async () => o.body } : null; },
    async put(k, v, opts = {}) {
      const want = opts.onlyIf && opts.onlyIf.etagMatches;
      if (want && (!store.has(k) || store.get(k).etag !== want)) return null;
      const o = { body: v instanceof ArrayBuffer ? new TextDecoder().decode(v) : String(v), etag: `e${++seq}` };
      store.set(k, o);
      return { key: k, etag: o.etag };
    },
    async delete(k) { store.delete(k); },
    async list() { return { objects: [], truncated: false }; },
  };
}
