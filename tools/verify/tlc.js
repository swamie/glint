'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { spawn } = require('child_process');

const TLA_VERSION = '1.7.4';
const TLA_URL = `https://github.com/tlaplus/tlaplus/releases/download/v${TLA_VERSION}/tla2tools.jar`;
const TLA_SHA256 = '936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88';
const ROOT = path.resolve(__dirname, '..', '..');

function cacheDir() {
  const base = process.env.LOCALAPPDATA || process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
  return path.join(base, 'glint-verify');
}

function download(url, dest, hops = 0) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'glint-verify' } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && hops < 5) {
        res.resume();
        return resolve(download(res.headers.location, dest, hops + 1));
      }
      if (res.statusCode !== 200) return reject(new Error(`download failed: HTTP ${res.statusCode}`));
      const out = fs.createWriteStream(dest);
      res.pipe(out);
      out.on('finish', () => out.close(resolve));
      out.on('error', reject);
    }).on('error', reject);
  });
}

const sha256 = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

async function jar() {
  const dir = cacheDir();
  const file = path.join(dir, `tla2tools-${TLA_VERSION}.jar`);
  if (fs.existsSync(file) && sha256(file) === TLA_SHA256) return file;
  fs.mkdirSync(dir, { recursive: true });
  console.log(`Downloading TLA+ tools ${TLA_VERSION} to ${dir}`);
  const tmp = file + '.part';
  await download(TLA_URL, tmp);
  const got = sha256(tmp);
  if (got !== TLA_SHA256) {
    fs.rmSync(tmp, { force: true });
    throw new Error(`tla2tools.jar checksum mismatch: ${got}`);
  }
  fs.renameSync(tmp, file);
  return file;
}

function config(check, bug, bounds, only) {
  let cfg = fs.readFileSync(path.join(check.dir, `${check.spec}.cfg`), 'utf8');
  cfg = cfg.replace(/Bug = .*/, `Bug = ${check.bug(bug)}`);
  for (const [name, value] of Object.entries(bounds)) cfg = cfg.replace(new RegExp(`\\b${name} = .*`), `${name} = ${value}`);
  if (only) cfg = cfg.replace(/INVARIANTS\n(?: +\w+\n)+/, `INVARIANTS\n    ${only}\n`);
  return cfg;
}

function coverage(check) {
  const md = fs.readFileSync(check.skill, 'utf8');
  const rows = [];
  const sec = md.split(/^## Coverage\s*$/m)[1] || '';
  for (const line of sec.split('\n')) {
    if (/^## /.test(line)) break;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    if (cells.length < 3 || !cells[0].startsWith('`')) continue;
    const ticks = (c) => [...c.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    const [file] = ticks(cells[0]);
    const [code] = ticks(cells[1]);
    const region = ticks(cells[2]);
    rows.push({ file, code, from: region[0], to: region[1], sum: ticks(cells[cells.length - 1])[0], line });
  }
  return rows;
}

function piece(src, { code, from, to }) {
  const [type, name] = code.includes('::') ? code.split('::') : [null, code];
  let at = 0;
  if (type) {
    const m = new RegExp(`^impl(?:<[^>]*>)?\\s+(?:[\\w:]+\\s+for\\s+)?${type}\\b`, 'm').exec(src);
    if (!m) return null;
    at = m.index;
  }
  const f = new RegExp(`\\bfn\\s+${name}\\s*[<(]`, 'g');
  f.lastIndex = at;
  const m = f.exec(src);
  if (!m) return null;
  let i = src.indexOf('{', m.index);
  let depth = 0;
  const start = src.lastIndexOf('\n', m.index) + 1;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) break;
  }
  let body = src.slice(start, i + 1);
  if (from) {
    const a = body.indexOf(from);
    const b = body.indexOf(to, a);
    if (a < 0 || b < 0) return null;
    body = body.slice(body.lastIndexOf('\n', a) + 1, body.indexOf('\n', b));
  }
  return body;
}

function checksum(r) {
  const code = piece(fs.readFileSync(path.join(ROOT, r.file), 'utf8').replace(/\r\n/g, '\n'), r);
  return code === null ? null : crypto.createHash('sha256').update(code).digest('hex').slice(0, 12);
}

function drift(check) {
  const rows = coverage(check);
  if (!rows.length) throw new Error(`no covered code listed in ${check.skill}`);
  const changed = [];
  for (const r of rows) {
    const now = checksum(r);
    const label = `${r.file} ${r.code}${r.from ? ` (from "${r.from}")` : ''}`;
    if (now === null) changed.push(`${label}: not found`);
    else if (now !== r.sum) changed.push(`${label}: changed`);
  }
  return changed;
}

function accept(check) {
  let md = fs.readFileSync(check.skill, 'utf8');
  for (const r of coverage(check)) {
    const now = checksum(r);
    if (now === null) throw new Error(`${r.file} ${r.code}: not found`);
    md = md.replace(r.line, () => r.line.replace(/`[^`]*`(\s*\|\s*)$/, (_, end) => `\`${now}\`${end}`));
  }
  fs.writeFileSync(check.skill, md);
}

async function tlc(jarFile, check, { bug = '', bounds = {}, only, workers = 'auto' }) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'glint-tlc-'));
  try {
    fs.copyFileSync(path.join(check.dir, `${check.spec}.tla`), path.join(work, `${check.spec}.tla`));
    fs.writeFileSync(path.join(work, `${check.spec}.cfg`), config(check, bug, bounds, only));
    const out = await new Promise((resolve, reject) => {
      // TLC unpacks its own modules into the temp folder, where runs at the same time would share them.
      const java = spawn('java', ['-XX:+UseParallelGC', `-Djava.io.tmpdir=${work}`, '-cp', jarFile, 'tlc2.TLC', '-workers', String(workers),
        '-metadir', path.join(work, 'states'), '-config', `${check.spec}.cfg`, `${check.spec}.tla`], { cwd: work });
      let text = '';
      java.stdout.on('data', (d) => { text += d; });
      java.stderr.on('data', (d) => { text += d; });
      java.on('error', (e) => reject(new Error(`could not run java (${e.message}); install Java 11 or newer`)));
      java.on('close', () => resolve(text));
    });
    const m = out.match(/Invariant (\w+) is violated/);
    const ok = out.includes('Model checking completed. No error has been found.');
    if (!ok && !m) throw new Error(`TLC did not finish:\n${out.split('\n').slice(-30).join('\n')}`);
    return { ok, broken: m ? m[1] : null, out };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

function trace(out) {
  const i = out.indexOf('Error: The behavior up to this point is:');
  return i < 0 ? '' : out.slice(i).split('\n').filter((l) => !/^Picked up/.test(l)).join('\n');
}

async function mutants(jarFile, check) {
  const todo = Object.entries(check.mutants).flatMap(([bug, m]) => (m.breaks || m).map((rule) => [bug, rule, { ...check.quick, ...m.bounds }]));
  const plain = [...new Set(todo.map(([, , bounds]) => JSON.stringify(bounds)))];
  for (const bounds of plain) {
    const r = await tlc(jarFile, check, { bounds: JSON.parse(bounds) });
    if (!r.ok) {
      console.log(`Without a deliberate break ${r.broken} fails already (${bounds}), so the breaks prove nothing:\n${trace(r.out)}`);
      return 1;
    }
  }
  let missed = 0;
  const worker = async () => {
    while (todo.length) {
      const [bug, rule, bounds] = todo.shift();
      const r = await tlc(jarFile, check, { bug, bounds, only: rule, workers: 1 });
      const caught = r.broken === rule;
      if (!caught) missed++;
      console.log(`${caught ? 'caught' : 'MISSED'}  ${bug}: ${caught ? `breaks ${rule}` : `${rule} still holds`}`);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(4, os.cpus().length)) }, worker));
  console.log(missed ? `${missed} break(s) not caught: the model is too weak` : 'Every deliberate break was caught.');
  return missed ? 1 : 0;
}

async function main(check) {
  const args = process.argv.slice(2);
  const quick = args.includes('--quick');
  if (args.includes('--accept')) accept(check);
  const changed = drift(check);
  if (args.includes('--drift') || args.includes('--accept')) {
    console.log(changed.length ? `Changed since the model was last matched to the code:\n  ${changed.join('\n  ')}` : 'No covered code changed.');
    return changed.length ? 1 : 0;
  }
  if (changed.length) {
    console.log(`WARNING: covered code changed; the model may no longer describe it:\n  ${changed.join('\n  ')}\n`);
  }
  const jarFile = await jar();
  if (args.includes('--mutants')) return mutants(jarFile, check);
  const bug = args.includes('--bug') ? args[args.indexOf('--bug') + 1] : '';
  const t0 = Date.now();
  for (const bounds of quick ? [check.quick] : check.full || [{}]) {
    const r = await tlc(jarFile, check, { bug, bounds });
    if (!r.ok) {
      const cfg = path.join(cacheDir(), `${check.spec}-broken.cfg`);
      fs.writeFileSync(cfg, config(check, bug, bounds));
      console.log(`Rule broken: ${r.broken} (the run stops at the first one)\n${trace(r.out)}\nConfig of this run: ${cfg}`);
      return 1;
    }
    const states = ([...r.out.matchAll(/([\d,]+) distinct states found/g)].pop() || [])[1] || '?';
    const set = Object.entries(bounds).map(([name, value]) => `${name} = ${value}`).join(', ');
    console.log(`${check.name}: every rule holds (${states} distinct states, ${quick ? 'quick' : 'full'} bounds${set && `: ${set}`}, ${Math.round((Date.now() - t0) / 1000)} s).`);
  }
  if (changed.length) console.log(`That is the code the model was last matched to, not the code here: ${changed.length} covered piece(s) changed since. Bring the model in line with them first.`);
  return 0;
}

/** One model: its folder, spec, verify skill, quick and full bounds (over the .cfg) and the deliberate breaks it must catch. */
module.exports = (check) => main({ ...check, skill: path.join(ROOT, '.claude', 'skills', check.skill, 'SKILL.md') }).then((code) => process.exit(code), (e) => {
  console.error(e.message);
  process.exit(2);
});
