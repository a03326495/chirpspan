// Service worker: picks recordings for a bird and hands them to the offscreen page to play.
// Sources, in order: the built-in list in sounds.js (Wikimedia Commons via Wikidata, or iNaturalist),
// then a live iNaturalist lookup.

importScripts('sounds.js', 'birds.js'); // WINGSPAN_SOUNDS: { "Genus species": [{u, l, a, src, p, t?, g?, G?}] }; WINGSPAN_BIRDS

const DEFAULTS = { enabled: true, volume: 0.8, maxSeconds: 12, trigger: 'plays', debug: false, normalize: true };
const INAT_API = 'https://api.inaturalist.org/v1/observations';

async function getSettings() {
  return { ...DEFAULTS, ...(await chrome.storage.local.get(Object.keys(DEFAULTS))) };
}

// ---------- iNaturalist (no key) ----------
// Resolve the exact taxon first: the observations "taxon_name" filter does fuzzy matching
// (e.g. it returns a brown bear for "Tyrannus tyrannus").
async function inatTaxonId(sci) {
  const res = await fetch(`https://api.inaturalist.org/v1/taxa?q=${encodeURIComponent(sci)}&per_page=10`);
  if (!res.ok) throw new Error(`iNaturalist HTTP ${res.status}`);
  const r = (await res.json()).results || [];
  const t = r.find(t => t.name === sci) || r.find(t => t.matched_term === sci);
  return t ? t.id : null;
}

async function inatCandidates(sci) {
  const cacheKey = 'inat:' + sci;
  const cached = (await chrome.storage.local.get(cacheKey))[cacheKey];
  if (cached) return cached;
  const id = await inatTaxonId(sci);
  if (!id) return [];
  const res = await fetch(`${INAT_API}?taxon_id=${id}&sounds=true&order_by=votes&per_page=50`);
  if (!res.ok) throw new Error(`iNaturalist HTTP ${res.status}`);
  const data = await res.json();
  const list = [];
  for (const o of data.results || []) {
    const t = o.taxon || {};
    if (t.id !== id && !(t.ancestor_ids || []).includes(id)) continue; // wrong species
    for (const s of o.sounds || []) {
      if (s.file_url && s.license_code) // skip "all rights reserved" sounds
        list.push({ u: s.file_url, l: s.license_code, a: s.attribution, src: 'iNaturalist',
          p: `https://www.inaturalist.org/observations/${o.id}`, rg: o.quality_grade === 'research', faves: o.faves_count || 0 });
    }
  }
  // Most popular first (most favorited observation), then research-grade, then smaller formats.
  const tie = c => (c.rg ? 0 : 2) + (/\.(m4a|mp3|ogg)/i.test(c.u) ? 0 : 1);
  const top = list.sort((x, y) => (y.faves - x.faves) || (tie(x) - tie(y))).slice(0, 3);
  if (top.length) await chrome.storage.local.set({ [cacheKey]: top }); // don't cache "none": recordings may be added later
  return top;
}

// ---------- on-page log ----------
// Sends a line to the log panel in the BGA tab/frame that reported the bird.
function notify(item, level, text) {
  console[level === 'error' ? 'warn' : 'log']('[ChirpSpan]', text);
  if (!item || item.tabId == null) return; // e.g. the popup's Test button
  chrome.tabs.sendMessage(item.tabId, { target: 'page', cmd: 'log', level, text }, { frameId: item.frameId ?? 0 })
    .catch(() => {}); // tab closed or navigated away
}

class NoRecording extends Error {}

async function candidates(item) {
  const { s: sci, retry } = item;
  if (retry) {
    const tried = retry.map(u => u.split('?')[0]);
    return (await inatCandidates(sci)).filter(c => !tried.includes(c.u.split('?')[0]));
  }
  const out = [...(WINGSPAN_SOUNDS[sci] || [])];
  if (!out.length) out.push(...await inatCandidates(sci));
  return out;
}

// ---------- offscreen audio ----------
let creating = null;
async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  creating ??= chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['AUDIO_PLAYBACK'],
    justification: 'Play bird call recordings'
  }).catch(e => { if (!/single offscreen/i.test(e.message)) throw e; })
    .finally(() => { creating = null; });
  await creating;
}

const queue = [];
let busy = false;
let current = null; // id of the clip now playing
let currentItem = null;
let watchdog = null;

function finish(id, allFailed) {
  if (id !== current) return; // stale "ended" from an earlier clip
  // Every built-in URL failed to load: try a live iNaturalist lookup once.
  if (allFailed && currentItem && !currentItem.retry) queue.unshift({ ...currentItem, retry: currentItem.tried || [] });
  current = null;
  currentItem = null;
  busy = false;
  clearTimeout(watchdog);
  playNext();
}

// Chrome stops an idle extension service worker after ~30 s, which would drop the queue and
// in-flight state during long clips. Calling an extension API resets that timer.
let keepAlive = null;
function updateKeepAlive() {
  const needed = busy || queue.length > 0;
  if (needed && !keepAlive) keepAlive = setInterval(() => chrome.runtime.getPlatformInfo(), 20000);
  if (!needed && keepAlive) { clearInterval(keepAlive); keepAlive = null; }
}

// Watchdog: if the audio page never reports back, give up on the clip and move on.
const LOAD_TIMEOUT_S = 60; // covers a 20 s download attempt plus plain-playback fallback
function armWatchdog(id, item, seconds, what) {
  clearTimeout(watchdog);
  watchdog = setTimeout(() => {
    if (current !== id) return;
    notify(item, 'error', `${item.n}: ${what} (timed out); skipping`);
    setLastError(`${item.n}: ${what} (timed out)`);
    chrome.runtime.sendMessage({ target: 'offscreen', cmd: 'stop' }).catch(() => {});
    finish(id);
  }, seconds * 1000);
}

const setLastError = msg => chrome.storage.local.set({ lastError: { msg, at: Date.now() } });

async function playNext() {
  updateKeepAlive();
  if (busy || !queue.length) return;
  busy = true;
  updateKeepAlive();
  const item = queue.shift();
  const id = crypto.randomUUID();
  current = id;
  currentItem = item;
  try {
    const s = await getSettings();
    let list;
    try {
      list = await candidates(item);
    } catch (e) {
      throw new Error(`Couldn't look up a recording for ${item.n}: ${e.message}`);
    }
    if (current !== id) return; // stopped while looking up
    item.tried = list.map(c => c.u);
    if (!list.length) {
      throw new NoRecording(item.retry
        ? `No working recording for ${item.n} (${item.s}): built-in file failed and iNaturalist has no other licensed recording`
        : `No recording available for ${item.n} (${item.s})`);
    }
    const playMsg = { target: 'offscreen', cmd: 'play', id, bird: item.n, list, volume: s.volume, maxSeconds: s.maxSeconds, normalize: s.normalize };
    for (let attempt = 0; ; attempt++) {
      await ensureOffscreen();
      if (current !== id) return; // stopped while opening the audio page
      try { await chrome.runtime.sendMessage(playMsg); break; }
      catch (e) { if (attempt >= 1) throw new Error(`Audio player didn't respond: ${e.message}`); }
    }
    // Loading watchdog; replaced by a length-based one once the clip starts playing.
    armWatchdog(id, item, LOAD_TIMEOUT_S, 'recording never finished loading');
  } catch (e) {
    if (current !== id) return;
    notify(item, e instanceof NoRecording ? 'warn' : 'error', e.message);
    await setLastError(e.message);
    finish(id);
  }
}

function stopAll() {
  queue.length = 0;
  chrome.runtime.sendMessage({ target: 'offscreen', cmd: 'stop' }).catch(() => {});
  if (current) finish(current);
}

// v0.7 removed the optional xeno-canto source: forget its API key and cached picks.
chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get(null).then(all =>
    chrome.storage.local.remove(Object.keys(all).filter(k => k === 'apiKey' || k.startsWith('xc:'))));
});

chrome.storage.onChanged.addListener(ch => {
  if (ch.enabled && ch.enabled.newValue === false) stopAll();
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target !== 'background') return;
  switch (msg.cmd) {
    case 'bird': {
      const item = { n: msg.n, s: msg.s, tabId: sender.tab?.id, frameId: sender.frameId };
      getSettings().then(s => {
        if (!s.enabled && !msg.force) return;
        if (msg.force) queue.unshift(item);
        else if (queue.length < 3) queue.push(item);
        else { notify(item, 'warn', `Skipped ${item.n}: 3 calls already waiting`); return; }
        playNext();
      });
      sendResponse({ ok: true });
      break;
    }
    case 'playing':
      if (msg.id === current) {
        chrome.storage.local.set({ lastPlayed: { bird: msg.bird, ...msg.rec, at: Date.now() } });
        getSettings().then(s => {
          if (msg.id !== current) return;
          const cap = Number(s.maxSeconds) || 0;
          const dur = Number.isFinite(msg.duration) && msg.duration > 0 ? msg.duration : 600;
          const playFor = cap > 0 ? Math.min(cap + 2, dur) : dur; // +2 s covers the fade-out
          armWatchdog(msg.id, currentItem, Math.ceil(playFor) + 20, 'playback never finished');
        });
        const r = msg.rec || {};
        const n = msg.norm || {};
        const normText = n.off
          ? (n.note ? ` · volume not evened out (${n.note})` : '')
          : Number.isFinite(n.gainDb)
            ? ` · ${n.gainDb >= 0 ? '+' : ''}${n.gainDb.toFixed(0)} dB${n.lead >= 0.5 ? `, skipped ${n.lead.toFixed(1)} s of quiet` : ''}${n.note ? ` (${n.note})` : ''}`
            : '';
        notify(currentItem, 'info', `▶ ${msg.bird} — ${r.src || 'recording'}${r.a ? ' · ' + r.a : ''}${normText}` +
          (msg.skipped ? ` (${msg.skipped} file${msg.skipped > 1 ? 's' : ''} failed to load first)` : ''));
      }
      sendResponse({ ok: true });
      break;
    case 'ended':
      if (msg.id === current && msg.error) {
        if (msg.allFailed && currentItem && !currentItem.retry) {
          notify(currentItem, 'warn', `Built-in recording for ${currentItem.n} failed to load; trying iNaturalist…`);
        } else {
          notify(currentItem, 'error', msg.error);
          setLastError(msg.error);
        }
      }
      finish(msg.id, msg.allFailed);
      sendResponse({ ok: true });
      break;
    case 'birds': // the page script asks for the list only once it has found a Wingspan game log
      sendResponse({ birds: WINGSPAN_BIRDS });
      break;
    case 'stop':
      stopAll();
      sendResponse({ ok: true });
      break;
    case 'clearCache':
      chrome.storage.local.get(null).then(all => {
        const keys = Object.keys(all).filter(k => k.startsWith('inat:'));
        chrome.storage.local.remove(keys).then(() => sendResponse({ removed: keys.length }));
      });
      return true; // async response
  }
});
