// Plays one clip at a time. Tries each candidate URL until one plays, caps it at maxSeconds
// with a short fade-out, then reports back.
//
// Volume evening-out ("normalize", on by default) applies one fixed gain per clip (see loudness.js):
// - Built-in clips carry stored levels from the sound-list builder (t = seconds of quiet lead-in to skip,
//   g = gain for the default 12 s clip, G = gain safe for the whole recording). They stream through an
//   <audio> element that starts at t, so nothing is downloaded beyond what plays. A gain above 1 needs
//   Web Audio, which needs the file host to allow cross-origin reads; if it doesn't, the clip plays without
//   the boost.
// - Clips without stored levels (live iNaturalist lookups, or any clip the builder couldn't measure)
//   are downloaded and decoded to measure them, but only if the file is under MAX_DECODE_BYTES.
//   Larger files stream without evening out.

const L = ChirpLoudness;
const MAX_DECODE_BYTES = 4e6;    // ~4 MB: keeps decoded audio (32 kHz float) to a few tens of MB at most
const FETCH_TIMEOUT_MS = 20000;  // stays under Chrome's 30 s silence limit for the audio page
// Fade-out at the clip length: 1.2 s on an S-shaped (raised cosine) curve, so the call eases out instead of
// dropping off a straight line. loudness.js still checks peaks over its own FADE_S (0.8 s); past that point
// this curve is at most a quarter of the clip's level, so stored gains stay safe and need no re-measuring.
const FADE_S = 1.2;
const FADE_STEPS = 64;
const fadeCurve = from => Float32Array.from({ length: FADE_STEPS }, (_, i) =>
  from * 0.5 * (1 + Math.cos(Math.PI * i / (FADE_STEPS - 1))));

let ctx = null;                  // shared AudioContext
let audio = null;                // <audio> element (streaming path)
let graph = null;                // Web Audio nodes of the clip now playing: { gain, src } or { gain, node, el }
let timer = null;
let fade = null;
let job = null;                  // { id, bird, abort }

const send = msg => chrome.runtime.sendMessage({ target: 'background', ...msg }).catch(() => {});
const clampVol = v => Math.min(1, Math.max(0, v ?? 0.8));
const dB = g => 20 * Math.log10(g);

function stopAudio() {
  clearTimeout(timer); clearInterval(fade);
  if (audio) { audio.onended = audio.onerror = audio.onplaying = null; audio.pause(); audio.removeAttribute('src'); audio.load(); audio = null; }
  if (graph) {
    if (graph.src) { graph.src.onended = null; try { graph.src.stop(); } catch (e) {} }
    try { (graph.src || graph.node).disconnect(); } catch (e) {}
    graph.gain.disconnect();
    graph = null;
  }
}

function end(error, allFailed = false) {
  if (!job) return;
  const { id, abort } = job;
  job = null;
  abort.abort();
  stopAudio();
  send({ cmd: 'ended', id, error, allFailed });
}

async function getContext() {
  // 32 kHz keeps everything up to 16 kHz (above any bird call) and cuts decoded-audio memory.
  if (!ctx) ctx = new AudioContext({ sampleRate: L.SAMPLE_RATE });
  if (ctx.state !== 'running') {
    await Promise.race([ctx.resume(), new Promise(r => setTimeout(r, 1500))]);
    if (ctx.state !== 'running') throw new Error('audio output is blocked');
  }
  return ctx;
}

// ---------- streaming through an <audio> element ----------
function fadeOut(a) {
  if (graph && graph.el === a) {
    const t = ctx.currentTime;
    graph.gain.gain.cancelScheduledValues(t);
    graph.gain.gain.setValueCurveAtTime(fadeCurve(graph.gain.gain.value), t, FADE_S);
    timer = setTimeout(() => { if (a === audio) end(); }, FADE_S * 1000);
    return;
  }
  const curve = fadeCurve(a.volume), steps = 24;
  let i = 0;
  fade = setInterval(() => {
    if (a !== audio) { clearInterval(fade); return; }
    i++;
    a.volume = Math.max(0, Math.min(1, curve[Math.min(FADE_STEPS - 1, Math.round(i / steps * (FADE_STEPS - 1)))]));
    if (i >= steps) end();
  }, (FADE_S * 1000) / steps);
}

// gain: evening-out gain (1 = none); start: seconds to skip; note: why the clip isn't evened out, if so.
async function playStream(list, idx, opts, thisJob, { gain = 1, start = 0, note = '', stored = false, cors = true } = {}) {
  stopAudio();
  const rec = list[idx];
  const vol = clampVol(opts.volume);
  const level = gain * vol;
  const a = new Audio();
  audio = a;

  let boost = level > 1 && cors;
  if (boost) {
    try {
      const ac = await getContext();
      if (a !== audio || job !== thisJob) return; // stopped or replaced while waiting
      a.crossOrigin = 'anonymous'; // Web Audio only gets the samples if the host allows cross-origin reads
      const el = ac.createMediaElementSource(a);
      const g = ac.createGain();
      g.gain.value = level;
      el.connect(g).connect(ac.destination);
      graph = { node: el, gain: g, el: a };
    } catch (e) {
      if (a !== audio || job !== thisJob) return;
      boost = false;
      note = note || `no boost: ${e.message}`;
    }
  }
  if (!boost) a.volume = Math.min(1, level);
  const applied = boost ? gain : Math.min(1, level) / (vol || 1);

  let started = false;
  a.onerror = () => {
    if (a !== audio) return;
    if (started) { end(`${thisJob.bird}: playback stopped (${(a.error && a.error.message) || 'network error'})`); return; }
    if (boost) {
      // Most likely the host doesn't allow cross-origin reads. Play the same file without the boost.
      playStream(list, idx, opts, thisJob, { gain, start, stored, cors: false, note: 'no boost: file host blocks cross-origin audio' });
      return;
    }
    thisJob.lastErr = (a.error && a.error.message) || 'load error';
    tryPlay(list, idx + 1, opts, thisJob);
  };
  a.onended = () => { if (a === audio) end(); };
  a.onplaying = () => {
    if (a !== audio) return;
    a.onplaying = null;
    started = true;
    const norm = gain === 1 && !stored
      ? { off: true, note }
      : { gainDb: dB(applied), lead: start, stored, note };
    send({ cmd: 'playing', id: thisJob.id, bird: thisJob.bird, rec, skipped: idx, duration: a.duration - start, norm });
    const max = Number(opts.maxSeconds) || 0;
    if (max > 0) timer = setTimeout(() => { if (a === audio) fadeOut(a); }, max * 1000);
  };
  a.src = rec.u + (start >= 0.05 ? `#t=${start.toFixed(2)}` : '');
  a.play().catch(err => {
    // Load failures also fire onerror (handled above); anything else is fatal for this clip.
    if (a === audio && err.name !== 'AbortError' && err.name !== 'NotSupportedError') end(`Playback blocked: ${err.message}`);
  });
}

// ---------- download, decode and measure (clips without stored levels) ----------
class TooLarge extends Error {}

async function fetchSmall(url, signal) {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const len = Number(res.headers.get('content-length') || 0);
  if (len > MAX_DECODE_BYTES) { res.body?.cancel().catch(() => {}); throw new TooLarge(); }
  const reader = res.body.getReader();
  const parts = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_DECODE_BYTES) { reader.cancel().catch(() => {}); throw new TooLarge(); } // no content-length
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out.buffer;
}

async function playDecoded(rec, opts, thisJob) {
  const timeout = setTimeout(() => thisJob.abort.abort(), FETCH_TIMEOUT_MS);
  let bytes;
  try { bytes = await fetchSmall(rec.u, thisJob.abort.signal); }
  finally { clearTimeout(timeout); }
  if (job !== thisJob) return false;
  const ac = await getContext();
  const buffer = await ac.decodeAudioData(bytes);
  bytes = null;
  if (job !== thisJob) return false;

  const max = Number(opts.maxSeconds) || 0;
  const channels = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) channels.push(buffer.getChannelData(c));
  const { start, gain } = L.analyze(channels, buffer.sampleRate, max);
  const vol = clampVol(opts.volume);
  const playLen = buffer.duration - start;

  stopAudio();
  const src = ac.createBufferSource();
  src.buffer = buffer;
  const g = ac.createGain();
  g.gain.value = gain * vol;
  src.connect(g).connect(ac.destination);
  graph = { src, gain: g };
  const now = ac.currentTime;
  if (max > 0 && playLen > max) {
    g.gain.setValueCurveAtTime(fadeCurve(gain * vol), now + max, FADE_S);
    src.start(now, start, max + FADE_S);
  } else {
    src.start(now, start);
  }
  src.onended = () => { if (graph && graph.src === src) end(); };
  return { gainDb: dB(gain), lead: start, duration: playLen };
}

// ---------- choosing a path ----------
async function tryPlay(list, idx, opts, thisJob) {
  if (job !== thisJob) return;
  if (idx >= list.length) { end(`Could not load any recording for ${thisJob.bird}${thisJob.lastErr ? ' (' + thisJob.lastErr + ')' : ''}`, true); return; }
  const rec = list[idx];
  if (opts.normalize === false) { playStream(list, idx, opts, thisJob); return; }

  if (Number.isFinite(rec.g)) {
    // Stored levels: g covers clips up to CLIP_S (+ fade); G (when present) the whole recording.
    const max = Number(opts.maxSeconds) || 0;
    const gain = max > 0 && max <= L.CLIP_S ? rec.g : (rec.G ?? rec.g);
    playStream(list, idx, opts, thisJob, { gain, start: rec.t || 0, stored: true });
    return;
  }

  try {
    const r = await playDecoded(rec, opts, thisJob);
    if (r === false || job !== thisJob) return;
    send({ cmd: 'playing', id: thisJob.id, bird: thisJob.bird, rec, skipped: idx, duration: r.duration,
           norm: { gainDb: r.gainDb, lead: r.lead } });
  } catch (e) {
    if (job !== thisJob) return;
    // A fresh AbortController for the fallback (the timeout may have aborted the old one).
    thisJob.abort = new AbortController();
    if (/HTTP 4\d\d/.test(e.message)) { thisJob.lastErr = e.message; tryPlay(list, idx + 1, opts, thisJob); return; }
    playStream(list, idx, opts, thisJob, { note: e instanceof TooLarge ? 'file too large to measure' : (e.message || String(e)) });
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target !== 'offscreen') return;
  if (msg.cmd === 'stop') { if (job) end(); }
  else if (msg.cmd === 'play') {
    if (job) end(); // interrupt anything still playing
    job = { id: msg.id, bird: msg.bird, abort: new AbortController() };
    tryPlay(msg.list || [], 0, msg, job);
  }
  sendResponse({ ok: true });
});
