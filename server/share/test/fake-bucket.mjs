export function fakeBucket() {
  const store = new Map();
  let seq = 0;
  // As with the real one, an answer takes a moment, and others ask in the meantime.
  const answered = () => new Promise((next) => setImmediate(next));
  return {
    store,
    async get(k) { await answered(); const o = store.get(k); return o ? { etag: o.etag, body: o.body, json: async () => JSON.parse(o.body), text: async () => o.body } : null; },
    async put(k, v, opts = {}) {
      await answered();
      const want = opts.onlyIf && opts.onlyIf.etagMatches;
      if (want && (!store.has(k) || store.get(k).etag !== want)) return null;
      if (opts.onlyIf && opts.onlyIf.etagDoesNotMatch === "*" && store.has(k)) return null;
      const o = { body: v instanceof ArrayBuffer ? new TextDecoder().decode(v) : String(v), etag: `e${++seq}` };
      store.set(k, o);
      return { key: k, etag: o.etag };
    },
    async delete(k) { store.delete(k); },
    async list() { return { objects: [], truncated: false }; },
  };
}
