const fs = require("fs");
const path = require("path");
const assert = require("assert");

let def = null;
const Glint = { register: (d) => { def = d; }, ctx: { s: {} }, t: (s) => s, esc: (s) => String(s) };
new Function("Glint", "navigator", "document", fs.readFileSync(path.join(__dirname, "..", "plugins", "official", "subtitles", "subtitles.js"), "utf8"))(Glint, { hardwareConcurrency: 8 }, {});
const P = def._pure;
let n = 0;
const check = (name, fn) => { fn(); n++; console.log(`ok  ${name}`); };

check("times", () => {
  assert.strictEqual(P.fmtTime(62.54), "1:02.5");
  assert.strictEqual(P.srtTime(3723.0415), "01:02:03,042");
  assert.strictEqual(P.srtTime(0), "00:00:00,000");
});

check("an .srt file", () => {
  assert.strictEqual(P.srtText([{ from: 0.6, to: 2.5, text: "Hello" }, { from: 3, to: 4.25, text: "Two\nlines" }]),
    "1\n00:00:00,600 --> 00:00:02,500\nHello\n\n2\n00:00:03,000 --> 00:00:04,250\nTwo\nlines\n");
});

check("the files of the footage", () => {
  const foot = [{ at: 0, len: 4, speed: 1, path: "a.mp4", from: 10, tracks: [] }, { at: 4, len: 2, speed: 2, path: "b.mp4", from: 0, tracks: [{ index: 0, title: "Mix" }] }, { at: 6, len: 3, speed: 1, path: "a.mp4", from: 2, tracks: [{ index: 1, title: "Desktop" }] }];
  assert.deepStrictEqual(P.filesOf(foot), [{ path: "a.mp4", lo: 2, hi: 14, tracks: [{ index: 1, title: "Desktop" }] }, { path: "b.mp4", lo: 0, hi: 4, tracks: [{ index: 0, title: "Mix" }] }]);
});

check("which sound is listened to", () => {
  const glint = [{ index: 0, title: "Mix" }, { index: 1, title: "Desktop" }, { index: 2, title: "Microphone" }];
  assert.strictEqual(P.pickStream(glint, "all"), 0);
  assert.strictEqual(P.pickStream(glint, "mic"), 2);
  assert.strictEqual(P.pickStream(glint, "game"), 1);
  assert.strictEqual(P.pickStream([...glint, { index: 3, title: "Game" }], "game"), 3);
  assert.strictEqual(P.pickStream([{ index: 0, title: "Audio" }], "mic"), 0);
  assert.strictEqual(P.pickStream([], "all"), 0);
  assert.strictEqual(P.hasMic(glint), true);
  assert.strictEqual(P.hasMic([{ index: 0, title: "Mix" }, { index: 1, title: "Desktop" }]), false);
  assert.strictEqual(P.hasMic(undefined), false);
});

check("the voice detector's messages", () => {
  const log = "sherpa-onnx-vad --silero-vad-model=x a.wav b.wav\r\n\r\nVadModelConfig(silero_vad=SileroVadModelConfig(threshold=0.5, min_silence_duration=0.4))\r\n12.390 -- 18.220\n3.046 -- 6.828\n7 -- 7\nSaved to b.wav\n";
  assert.deepStrictEqual(P.parseVad(log), [{ a: 3.046, b: 6.828 }, { a: 12.39, b: 18.22 }]);
  assert.deepStrictEqual(P.parseVad(""), []);
});

check("the stretches the speech model is given", () => {
  assert.deepStrictEqual(P.planChunks([{ a: 0.05, b: 2 }, { a: 28, b: 29.95 }], 30), [{ a: 0, b: 2.15 }, { a: 27.85, b: 30 }]);
  assert.deepStrictEqual(P.planChunks([{ a: 1, b: 2 }, { a: 2.6, b: 4 }, { a: 9, b: 10 }], 30), [{ a: 0.85, b: 4.15 }, { a: 8.85, b: 10.15 }]);
  assert.deepStrictEqual(P.planChunks([{ a: 1, b: 9 }, { a: 9.5, b: 17 }], 30), [{ a: 0.85, b: 9.15 }, { a: 9.35, b: 17.15 }]);
  assert.deepStrictEqual(P.planChunks([{ a: 1, b: 2 }, { a: 2.6, b: 4 }], 30, { join: 0.2 }).length, 2);
  assert.deepStrictEqual(P.planChunks([{ a: 1, b: 13 }, { a: 13.1, b: 20 }], 30), [{ a: 0.85, b: 13.15 }, { a: 13.15, b: 20.15 }]);
  const long = P.planChunks([{ a: 0, b: 40 }], 40);
  assert.deepStrictEqual(long, [{ a: 0, b: 13.33 }, { a: 13.33, b: 26.67 }, { a: 26.67, b: 40 }]);
  assert.deepStrictEqual(P.planChunks([], 30), []);
});

check("how the sound is cut for them", () => {
  assert.deepStrictEqual(P.cutPlan([{ a: 2, b: 5 }, { a: 9, b: 12 }], 20), { cuts: [2, 5, 9, 12], piece: [1, 3] });
  assert.deepStrictEqual(P.cutPlan([{ a: 0, b: 5 }, { a: 9, b: 20 }], 20), { cuts: [5, 9], piece: [0, 2] });
  assert.deepStrictEqual(P.cutPlan([{ a: 1, b: 5 }, { a: 5, b: 9 }], 20), { cuts: [1, 5, 9], piece: [1, 2] });
  assert.deepStrictEqual(P.cutPlan([{ a: 0, b: 20 }], 20), { cuts: [], piece: [0] });
});

check("the engine's results", () => {
  const out = 'not json\r\n{"text": "Hi.", "tokens": [" Hi", "."], "timestamps": [0.5, 0.9], "durations": [0.3, 0.1], "ys_log_probs": [-0.1, -0.3]}\r\n{"text": "", "tokens": [], "timestamps": []}\n{broken\n';
  const res = P.parseResults(out);
  assert.strictEqual(res.length, 3);
  assert.strictEqual(res[0].text, "Hi.");
  assert.deepStrictEqual(res[2], {});
  assert.ok(Math.abs(P.confidence(res[0]) - (Math.exp(-0.1) + Math.exp(-0.3)) / 2) < 1e-9);
  assert.strictEqual(P.confidence(res[1]), null);
});

check("words from word pieces", () => {
  const res = { tokens: [" A", "sk", " not", ",", " you", "."], timestamps: [0.0, 0.24, 0.4, 0.6, 0.8, 1.0], durations: [0.24, 0.16, 0.2, 0.1, 0.2, 1.5] };
  assert.deepStrictEqual(P.wordsOf(res, 3), [{ text: "Ask", a: 0, b: 0.4, glue: false }, { text: "not,", a: 0.4, b: 0.6, glue: false }, { text: "you.", a: 0.8, b: 1, glue: false }]);
  const sv = { tokens: ["The", " tri", "bal", " ", "5", "0", " boys", "."], timestamps: [0.9, 1.3, 1.5, 1.9, 2.0, 2.1, 3.5, 4] };
  assert.deepStrictEqual(P.wordsOf(sv, 5), [{ text: "The", a: 0.9, b: 1.2, glue: false }, { text: "tribal", a: 1.3, b: 1.8, glue: false }, { text: "50", a: 2, b: 2.4, glue: false }, { text: "boys.", a: 3.5, b: 3.8, glue: false }]);
  const ja = P.wordsOf({ tokens: ["う", "ち", "の", "。"], timestamps: [0.5, 0.6, 0.7, 0.8] }, 2);
  assert.deepStrictEqual(ja.map((w) => [w.text, w.glue]), [["う", false], ["ち", true], ["の。", true]]);
  assert.deepStrictEqual(P.wordsOf({ tokens: [" ¿", "Qué", "?", " 🎵"], timestamps: [0, 0.1, 0.3, 0.5] }, 1).map((w) => w.text), ["¿Qué?"]);
  assert.deepStrictEqual(P.wordsOf({ tokens: [], timestamps: [], text: "" }, 1), []);
});

check("words without times are shared out over the stretch", () => {
  const w = P.wordsOf({ text: " Nice shot, mate", tokens: [" Nice", " shot", ",", " ma", "�"], timestamps: [] }, 2);
  assert.deepStrictEqual(w.map((x) => x.text), ["Nice", "shot,", "mate"]);
  assert.ok(w[0].a >= 0 && w[2].b <= 2 && w.every((x, i) => x.b > x.a && (!i || x.a >= w[i - 1].b)));
  assert.ok(w[1].b - w[1].a > w[0].b - w[0].a);
  assert.deepStrictEqual(P.spread("...", 2), []);
  const th = P.spread("สวัสดีครับผม", 2);
  assert.ok(th.length >= 2 && th.slice(1).every((x) => x.glue) && th.map((x) => x.text).join("") === "สวัสดีครับผม");
});

check("words on the timeline: plain, cut, reordered, sped up, removed", () => {
  const W = (text, a, b) => ({ text, a, b, glue: false });
  const by = { "a.mp4": [W("one", 1, 1.4), W("two", 1.5, 2), W("three", 5, 5.5), W("four", 9.8, 10.4)] };
  const flat = (ws) => ws.map((w) => [w.text, Math.round(w.a * 100) / 100, Math.round(w.b * 100) / 100, w.brk]);
  assert.deepStrictEqual(flat(P.wordsOnTimeline([{ at: 0, len: 20, speed: 1, path: "a.mp4", from: 0 }], by)), [["one", 1, 1.4, false], ["two", 1.5, 2, false], ["three", 5, 5.5, false], ["four", 9.8, 10.4, false]]);
  assert.deepStrictEqual(flat(P.wordsOnTimeline([{ at: 0, len: 6, speed: 1, path: "a.mp4", from: 4 }, { at: 6, len: 4, speed: 1, path: "a.mp4", from: 0 }], by)), [["three", 1, 1.5, false], ["one", 7, 7.4, true], ["two", 7.5, 8, false]]);
  assert.deepStrictEqual(flat(P.wordsOnTimeline([{ at: 0, len: 1.45, speed: 1, path: "a.mp4", from: 0 }, { at: 1.45, len: 10, speed: 1, path: "a.mp4", from: 1.45 }], by)).map((w) => w[3]), [false, false, false, false]);
  assert.deepStrictEqual(flat(P.wordsOnTimeline([{ at: 2, len: 4, speed: 2, path: "a.mp4", from: 0 }], by)), [["one", 2.5, 2.7, false], ["two", 2.75, 3, false], ["three", 4.5, 4.75, false]]);
  assert.deepStrictEqual(flat(P.wordsOnTimeline([{ at: 0, len: 20, speed: 1, path: "a.mp4", from: 0 }], by, (sec) => sec > 1.45 && sec < 8)), [["one", 1, 1.4, false], ["four", 9.8, 10.4, true]]);
});

check("lines from words", () => {
  const O = P.LENGTHS.medium;
  const say = (text, at, step = 0.3) => text.split(" ").map((w, i) => ({ text: w, a: at + i * step, b: at + i * step + step * 0.8, glue: false }));
  const a = P.captions([...say("Okay push them now.", 1), ...say("He is one shot!", 2.3), ...say("Nice", 8)], O);
  assert.deepStrictEqual(a.map((c) => c.text), ["Okay push them now.", "He is one shot!", "Nice"]);
  assert.deepStrictEqual([a[0].from, a[0].to, a[1].from], [0.95, 2.3, 2.3]);
  assert.strictEqual(a[1].to, 3.74);
  assert.strictEqual(a[2].to, 8.55);
  assert.deepStrictEqual(P.captions(say("Nice. Go.", 1), O).map((c) => c.text), ["Nice. Go."]);
  const long = P.captions(say("Ask not what your country can do for you", 0), O).map((c) => c.text);
  assert.deepStrictEqual(long, ["Ask not what your", "country can do for you"]);
  assert.deepStrictEqual(P.captions(say("After early nightfall, the yellow lamps would light up", 0), O).map((c) => c.text), ["After early nightfall,", "the yellow lamps would light up"]);
  for (const len of ["short", "medium", "long"]) {
    const all = P.captions(say("God as a direct consequence of the sin which man thus punished had given her a lovely child whose place was on that same dishonored bosom", 0), P.LENGTHS[len]);
    assert.ok(all.every((c) => P.widthOf(c.text) <= P.LENGTHS[len].max * 1.15 && c.text.split(" ").length <= P.LENGTHS[len].words), len);
    assert.ok(all.every((c, i) => c.to > c.from && (!i || c.from >= all[i - 1].to)), `${len}: lines never overlap`);
  }
  assert.ok(P.captions(say("one two three four five six seven eight", 0), P.LENGTHS.short).every((c) => c.text.split(" ").length <= 4));
  const cut = say("we go left then right", 0);
  cut[3].brk = true;
  assert.deepStrictEqual(P.captions(cut, O).map((c) => c.text), ["we go left", "then right"]);
  const ja = "うちの中学は弁当制で持っていけない場合は".split("").map((ch, i) => ({ text: ch, a: i * 0.2, b: i * 0.2 + 0.18, glue: i > 0 }));
  const jl = P.captions(ja, O);
  assert.ok(jl.length === 2 && jl.every((c) => !c.text.includes(" ")) && jl.map((c) => c.text).join("") === "うちの中学は弁当制で持っていけない場合は");
  assert.deepStrictEqual(P.captions([], O), []);
});

check("the engine's arguments", () => {
  const p = P.engineArgs("parakeet", "auto", 4);
  assert.ok(p.includes("--encoder={dl:model-parakeet}\\sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8\\encoder.int8.onnx") && p.includes("--model-type=nemo_transducer") && p.includes("--num-threads=4"));
  const w = P.engineArgs("whisper", "ko", 2);
  assert.ok(w.includes("--whisper-language=ko") && w.includes("--whisper-decoder={dl:model-whisper}\\sherpa-onnx-whisper-turbo\\turbo-decoder.int8.onnx"));
  for (const [code, , engine] of P.LANGS) assert.ok(P.ENGINES[engine], code);
});

check("wrapping", () => {
  const fits = (n) => (l) => l.length <= n;
  assert.deepStrictEqual(P.wrap("short one", fits(20)), ["short one"]);
  assert.deepStrictEqual(P.wrap("aaaa bbbb cccc dddd", fits(12)), ["aaaa bbbb", "cccc dddd"]);
  assert.deepStrictEqual(P.wrap("aaaa bbbb cccc dddd eeee ffff gggg", fits(10)), ["aaaa bbbb", "cccc dddd", "eeee ffff gggg"]);
  assert.deepStrictEqual(P.wrap("unbreakableword", fits(4)), ["unbreakableword"]);
});

check("a line's item on the picture", () => {
  const style = P.styleOf({ size: 5, place: "bottom", color: "#FFE14D", outline: false });
  const it = P.itemOf({ from: 1, to: 2, text: "aaaa bbbb cccc dddd" }, style, (l, size) => l.length * size, "o1");
  assert.deepStrictEqual(it, { id: "o1", kind: "text", from: 1, to: 2, x: 0.5, y: 0.81, text: "aaaa bbbb\ncccc dddd", color: "#FFE14D", size: 0.05, outline: false, align: "center", tag: "subtitles" });
  assert.strictEqual(P.placeY(1, 0.05, "top"), 0.07);
  assert.strictEqual(P.placeY(2, 0.05, "middle"), 0.44);
  assert.deepStrictEqual(P.styleOf({}), { size: 0.05, place: "bottom", color: "#ffffff", outline: true });
  assert.strictEqual(P.styleOf({ size: 99 }).size, 0.12);
});

check("the manifest's downloads", () => {
  const m = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "plugins", "official", "subtitles", "plugin.json"), "utf8"));
  for (const d of m.downloads) assert.ok(/^[a-z0-9-]+$/.test(d.id) && d.url.startsWith("https://") && /^[0-9a-f]{64}$/.test(d.sha256) && d.size > 0, d.id);
  const sherpa = m.downloads.find((d) => d.id === "sherpa");
  assert.ok(sherpa && sherpa.unzip && sherpa.run === "sherpa-onnx-offline.exe" && sherpa.run_also.includes("sherpa-onnx-vad.exe"));
  for (const name of [sherpa.run, ...sherpa.run_also, "onnxruntime.dll"]) assert.ok(sherpa.only.includes(`bin/${name}`), name);
  assert.ok(m.downloads.find((d) => d.id === "vad" && !d.unzip));
  for (const [name, e] of Object.entries(P.ENGINES)) {
    const d = m.downloads.find((x) => x.id === e.dl);
    assert.ok(d && d.unzip && d.url.endsWith(`/${e.dir}.tar.bz2`), name);
    for (const a of P.engineArgs(name, "en", 2)) { const f = /\\([^\\]+\.(?:onnx|txt))$/.exec(a); if (f) assert.ok(d.only.includes(f[1]), f[1]); }
  }
});

console.log(`${n} checks passed`);
