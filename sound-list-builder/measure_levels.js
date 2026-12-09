#!/usr/bin/env node
// Measures every recording listed in ChirpSpan's sounds.js and stores, per file, where its quiet lead-in
// ends and the gain that evens out its volume. build_sounds.py then writes these into sounds.js, so the
// extension can stream built-in clips instead of downloading and decoding them.
//
// Usage:  node measure_levels.js SOUNDS_JS LEVELS_JSON [--force] [--contact URL_OR_EMAIL] [--species LIST_JSON]
//   SOUNDS_JS    the sounds.js to measure (picks and backups)
//   LEVELS_JSON  read (results of the last run) and rewritten; e.g. data/levels.json
//   --force      measure every file again, even unchanged ones
//   --contact    added to the User-Agent; Wikimedia asks automated tools for a contact (also CHIRPSPAN_CONTACT)
//   --species    JSON list of scientific names to measure (e.g. data/core_species.json, the 180 base-game birds
//                BGA offers). Levels already saved for other birds are kept. Without it, every bird is measured.
//
// Wikimedia files download one at a time with a pause between them; iNaturalist files run in their own
// queue. When a site answers "too many requests" (429), every download from that site waits as asked,
// and the wait is logged. Results are saved after every file, so stopping early loses nothing.
//
// Needs Node 18+ and ffmpeg on the PATH. Uses loudness.js from this folder, which must be identical
// to the extension's loudness.js (the same rule runs in the extension for clips without stored levels).
//
// Unchanged files are skipped: Commons files by their SHA-1 from the Commons API, iNaturalist files by
// the ETag and size the server reports. Files whose fingerprint changed since the last run are measured
// again and listed as "changed" in the report, so you can listen to them before a release.

const fs = require('fs'), os = require('os'), path = require('path'), vm = require('vm'), crypto = require('crypto');
const { spawn } = require('child_process');
const L = require('./loudness.js');

const COMMONS_API = process.env.CHIRPSPAN_COMMONS_API || 'https://commons.wikimedia.org/w/api.php';
const INAT_BASE = process.env.CHIRPSPAN_INAT_BASE || 'https://static.inaturalist.org/sounds/';
const COMMONS_GAP_MS = 1000;      // pause between Wikimedia downloads
const INAT_CONCURRENCY = 2;
const TIMEOUT_MS = 10 * 60 * 1000; // give up on one request after 10 minutes

const args = process.argv.slice(2);
const force = args.includes('--force');
const opt = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const optVals = new Set(['--contact', '--species'].map(n => args.indexOf(n)).filter(i => i >= 0).map(i => i + 1));
const contact = (opt('--contact') ?? process.env.CHIRPSPAN_CONTACT ?? '').trim();
const speciesPath = opt('--species');
const [soundsPath, levelsPath] = args.filter((a, i) => !a.startsWith('--') && !optVals.has(i));
if (!soundsPath || !levelsPath) { console.error('Usage: node measure_levels.js SOUNDS_JS LEVELS_JSON [--force] [--contact URL_OR_EMAIL]'); process.exit(2); }
const UA = `ChirpSpan-sound-list-builder/0.7 (personal, non-commercial loudness check${contact ? '; ' + contact : ''})`;
const stamp = () => new Date().toTimeString().slice(0, 8);

const RULE = crypto.createHash('sha1').update(fs.readFileSync(path.join(__dirname, 'loudness.js'))).digest('hex').slice(0, 10);
async function pool(list, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < list.length) await fn(list[i++]); }));
}
const titleKey = t => t.replace(/_/g, ' '); // Commons treats _ and space alike
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- what to measure ----------
function readSounds(file) {
  const code = fs.readFileSync(file, 'utf8') + '\n;({ WINGSPAN_SOUNDS_RAW, WINGSPAN_COMMONS_URLS })';
  const { WINGSPAN_SOUNDS_RAW: raw, WINGSPAN_COMMONS_URLS: urls } = vm.runInNewContext(code, {});
  const items = new Map();
  for (const [sci, list] of Object.entries(raw)) for (const v of list) {
    const key = `${v[0]}:${v[1]}`;
    if (items.has(key)) { items.get(key).birds.push(sci); continue; }
    items.set(key, { key, kind: v[0], file: v[1], url: v[0] === 'c' ? urls[v[1]] : INAT_BASE + v[1], birds: [sci] });
  }
  return [...items.values()];
}

// ---------- network ----------
// One "pause until" per host: a 429 from a site holds back every request to that site.
const pauseUntil = new Map();
async function waitForHost(host) {
  for (let t; (t = (pauseUntil.get(host) || 0) - Date.now()) > 0;) await sleep(t);
}
function retryAfterMs(res, i) {
  const h = res.headers.get('retry-after');
  const n = Number(h);
  if (h && Number.isFinite(n)) return n * 1000;
  const d = h ? Date.parse(h) - Date.now() : NaN;
  return Number.isFinite(d) && d > 0 ? d : 5000 * 2 ** i;
}
async function get(url, opts = {}, tries = 5) {
  const host = new URL(url).host;
  for (let i = 0; ; i++) {
    await waitForHost(host);
    try {
      const res = await fetch(url, { ...opts, signal: AbortSignal.timeout(TIMEOUT_MS), headers: { 'User-Agent': UA, ...(opts.headers || {}) } });
      if ((res.status === 429 || res.status >= 500) && i < tries - 1) {
        const ms = retryAfterMs(res, i);
        res.body?.cancel().catch(() => {});
        pauseUntil.set(host, Math.max(pauseUntil.get(host) || 0, Date.now() + ms));
        console.log(`${stamp()}  ${host} answered HTTP ${res.status}${res.headers.get('retry-after') ? ` (Retry-After: ${res.headers.get('retry-after')})` : ''}; pausing that site ${Math.round(ms / 1000)} s`);
        continue;
      }
      return res;
    } catch (e) {
      if (i >= tries - 1) throw e;
      console.log(`${stamp()}  ${host}: ${e.message}; retrying`);
      await sleep(3000 * 2 ** i);
    }
  }
}

// SHA-1 of each Commons file, from the Commons API (50 titles per request).
async function commonsFingerprints(items) {
  const out = new Map();
  for (let i = 0; i < items.length; i += 50) {
    const batch = items.slice(i, i + 50);
    const body = new URLSearchParams({ action: 'query', prop: 'imageinfo', iiprop: 'sha1|size', format: 'json',
      formatversion: '2', titles: batch.map(x => 'File:' + x.file).join('|') });
    const res = await get(COMMONS_API, { method: 'POST', body });
    if (!res.ok) throw new Error(`Commons API HTTP ${res.status}`);
    const data = await res.json();
    const norm = new Map((data.query?.normalized || []).map(n => [n.to, n.from]));
    for (const p of data.query?.pages || []) {
      const asked = titleKey((norm.get(p.title) || p.title).replace(/^File:/, ''));
      const ii = p.imageinfo?.[0];
      if (ii) out.set(asked, { sha1: ii.sha1, size: ii.size });
    }
    await sleep(300);
  }
  return out;
}

async function headFingerprint(url) {
  try {
    const res = await get(url, { method: 'HEAD', redirect: 'follow' }, 2);
    if (!res.ok) return null;
    const etag = res.headers.get('etag'), size = Number(res.headers.get('content-length') || 0);
    return etag || size ? { etag: etag || '', size } : null;
  } catch (e) { return null; }
}

// ---------- decoding and measuring ----------
function run(cmd, argv) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, argv, { stdio: ['ignore', 'pipe', 'pipe'] });
    const out = [], err = [];
    p.stdout.on('data', d => out.push(d));
    p.stderr.on('data', d => err.push(d));
    p.on('error', reject);
    p.on('close', code => code === 0 ? resolve(Buffer.concat(out))
      : reject(new Error(`${cmd} exited ${code}: ${Buffer.concat(err).toString().trim().split('\n').slice(-2).join(' ')}`)));
  });
}

// Parses ffmpeg's 32-bit float WAV output into one Float32Array per channel.
function parseWav(buf) {
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') throw new Error('not a WAV stream');
  let pos = 12, channels = 0, rate = 0, bits = 0;
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4), size = buf.readUInt32LE(pos + 4);
    if (id === 'fmt ') { channels = buf.readUInt16LE(pos + 10); rate = buf.readUInt32LE(pos + 12); bits = buf.readUInt16LE(pos + 22); }
    if (id === 'data') {
      if (bits !== 32 || !channels) throw new Error('unexpected WAV format');
      const start = pos + 8;
      const end = size && size !== 0xFFFFFFFF ? Math.min(buf.length, start + size) : buf.length;
      const frames = Math.floor((end - start) / (4 * channels));
      const ab = buf.buffer.slice(buf.byteOffset + start, buf.byteOffset + start + frames * 4 * channels);
      const all = new Float32Array(ab);
      const chans = Array.from({ length: channels }, () => new Float32Array(frames));
      for (let f = 0, k = 0; f < frames; f++) for (let c = 0; c < channels; c++) chans[c][f] = all[k++];
      return { chans, rate };
    }
    pos += 8 + size + (size & 1);
  }
  throw new Error('no audio data in WAV stream');
}

async function measure(item) {
  const res = await get(item.url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`download HTTP ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  const sha1 = crypto.createHash('sha1').update(bytes).digest('hex');
  const tmp = path.join(os.tmpdir(), `chirpspan-${process.pid}-${crypto.randomBytes(4).toString('hex')}${path.extname(item.file)}`);
  fs.writeFileSync(tmp, bytes);
  try {
    const wav = await run('ffmpeg', ['-v', 'error', '-nostdin', '-i', tmp, '-map', '0:a:0', '-vn',
      '-ar', String(L.SAMPLE_RATE), '-c:a', 'pcm_f32le', '-f', 'wav', '-']);
    const { chans, rate } = parseWav(wav);
    if (!chans[0].length) throw new Error('decoded to zero samples');
    const a = L.analyze(chans, rate, L.CLIP_S);
    const floor = (x, d) => Math.floor(x * 10 ** d) / 10 ** d;
    return {
      t: floor(a.start, 2), g: floor(a.gain, 3), G: floor(a.gainFull, 3), dur: Math.round(a.duration * 10) / 10,
      loudDb: Math.round(20 * Math.log10(Math.max(a.loud, 1e-9)) * 10) / 10,
      peakDb: Math.round(20 * Math.log10(Math.max(a.peakFull, 1e-9)) * 10) / 10,
      sha1, bytes: bytes.length, etag: res.headers.get('etag') || ''
    };
  } finally { fs.rmSync(tmp, { force: true }); }
}

// ---------- main ----------
(async () => {
  try { await run('ffmpeg', ['-version']); }
  catch (e) { console.error('ffmpeg not found. Install it and make sure "ffmpeg -version" works in this window.'); process.exit(1); }

  const items = readSounds(soundsPath);
  const old = fs.existsSync(levelsPath) ? JSON.parse(fs.readFileSync(levelsPath, 'utf8')) : {};
  const oldFiles = old.files || {};
  // Each file records the loudness.js version it was measured with (older files: the file-wide one).
  const ruleOf = f => f.rule || old.rule;
  const ruleChanged = Object.values(oldFiles).some(f => ruleOf(f) !== RULE);
  if (ruleChanged) console.log('loudness.js changed since the last run: measuring every file again.');
  console.log(`${items.length} files in ${soundsPath} (${items.filter(x => x.kind === 'c').length} Commons, ${items.filter(x => x.kind === 'i').length} iNaturalist)`);
  const species = speciesPath ? new Set(JSON.parse(fs.readFileSync(speciesPath, 'utf8'))) : null;
  const scope = species ? items.filter(x => x.birds.some(b => species.has(b))) : items;
  if (species) console.log(`Measuring only the ${species.size} species in ${speciesPath}: ${scope.length} files (${scope.filter(x => x.kind === 'c').length} Commons, ${scope.filter(x => x.kind === 'i').length} iNaturalist)`);

  console.log('Checking Commons fingerprints…');
  const cfp = await commonsFingerprints(scope.filter(x => x.kind === 'c'));

  // iNaturalist has no fingerprint API: ask the server for ETag and size (HEAD), several at a time.
  const ifp = new Map();
  const heads = scope.filter(x => x.kind === 'i' && oldFiles[x.key]);
  if (heads.length) console.log('Checking iNaturalist fingerprints…');
  await pool(heads, 6, async it => ifp.set(it.key, await headFingerprint(it.url)));

  const files = {}, report = { unchanged: [], new: [], changed: [], remeasured: [], failed: [] };
  const todo = [];
  // Partial saves keep files not yet re-checked this run, so stopping early loses nothing.
  const save = () => {
    const current = Object.fromEntries(Object.entries(oldFiles).filter(([, f]) => ruleOf(f) === RULE)); // drop levels from an older rule
    const all = { ...current, ...files };
    const keep = new Set(items.map(x => x.key));
    const sorted = Object.fromEntries(Object.keys(all).filter(k => keep.has(k)).sort().map(k => [k, all[k]]));
    fs.writeFileSync(levelsPath, JSON.stringify({
      about: 'ChirpSpan loudness levels per file, from measure_levels.js. t = seconds of lead-in to skip; g = gain for a 12 s clip; G = gain safe for the whole file; rule = loudness.js version.',
      rule: RULE, generated: new Date().toISOString(), files: sorted
    }, null, 1) + '\n');
  };
  for (const it of scope) {
    const prev = oldFiles[it.key];
    let same = false;
    if (prev && it.kind === 'c') {
      const fp = cfp.get(titleKey(it.file));
      same = !!(fp && prev.sha1 === fp.sha1);
    } else if (prev) {
      const fp = ifp.get(it.key);
      same = !!(fp && prev.bytes === fp.size && (!fp.etag || !prev.etag || prev.etag === fp.etag));
    }
    if (prev && same && !force && ruleOf(prev) === RULE) { files[it.key] = prev; report.unchanged.push(it.key); continue; }
    todo.push({ it, prev, why: !prev ? 'new' : (same ? 'remeasured' : 'changed') });
  }

  console.log(`${report.unchanged.length} unchanged, ${todo.length} to measure…`);
  if (!contact) console.log('No --contact given. Wikimedia asks automated tools for one; without it, it may slow or refuse downloads.');
  save();
  let done = 0;
  const one = async ({ it, prev, why }) => {
    try {
      let m;
      for (let i = 0; ; i++) { // retry a download that drops partway
        try { m = await measure(it); break; }
        catch (e) { if (i >= 2 || /HTTP 4\d\d|ffmpeg|WAV|zero samples/.test(e.message)) throw e; await sleep(3000 * (i + 1)); }
      }
      if (it.kind === 'c' && cfp.get(titleKey(it.file)) && cfp.get(titleKey(it.file)).sha1 !== m.sha1)
        console.warn(`  note: ${it.file}: downloaded bytes don't match the Commons SHA-1`);
      files[it.key] = { ...m, rule: RULE, measured: new Date().toISOString().slice(0, 10) };
      report[why].push(it.key + (why === 'changed' ? `  (gain ${prev.g} -> ${m.g}, start ${prev.t} -> ${m.t})` : ''));
    } catch (e) {
      report.failed.push(`${it.key}  (${e.message})`);
      if (prev && ruleOf(prev) === RULE) files[it.key] = prev; // keep old levels only if measured with today's rule
    }
    done++;
    const f = files[it.key];
    console.log(`${stamp()}  ${done}/${todo.length}  ${it.key}  ${report.failed.at(-1)?.startsWith(it.key + '  ') ? 'FAILED' : `gain ${f.g}`}`);
    save(); // a stopped run keeps its work
  };
  // Wikimedia: one file at a time with a pause. iNaturalist: its own small queue, so neither holds up the other.
  await Promise.all([
    pool(todo.filter(x => x.it.kind === 'c'), 1, async x => { await one(x); await sleep(COMMONS_GAP_MS); }),
    pool(todo.filter(x => x.it.kind !== 'c'), INAT_CONCURRENCY, one),
  ]);

  save();

  const lines = [`ChirpSpan levels report, ${new Date().toISOString()}`, `rule ${RULE}`, ''];
  for (const [k, list] of Object.entries(report)) {
    lines.push(`${k}: ${list.length}`);
    if (k !== 'unchanged') for (const x of list) lines.push('  ' + x);
  }
  const reportPath = path.join(path.dirname(levelsPath), 'levels_report.txt');
  fs.writeFileSync(reportPath, lines.join('\n') + '\n');
  console.log(Object.entries(report).map(([k, v]) => `${k}: ${v.length}`).join(', '));
  console.log(`Wrote ${levelsPath} and ${reportPath}`);
  if (report.changed.length) console.log('Some files changed on the server since the last run; see the report and listen to them.');
  if (report.failed.length) { console.log(`${report.failed.length} files failed; see the report. Running again retries them.`); process.exitCode = 1; }
})().catch(e => { console.error(e); process.exit(1); });
