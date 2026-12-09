const DEFAULTS = { enabled: true, volume: 0.8, maxSeconds: 12, trigger: 'plays', debug: false, pageLog: 'all', normalize: true, onlyMine: false };
const $ = id => document.getElementById(id);
const status = $('status');

const dl = $('birdlist');
for (const b of WINGSPAN_BIRDS) { const o = document.createElement('option'); o.value = b.n; dl.appendChild(o); }

function link(href, text) {
  const a = document.createElement('a');
  a.href = href; a.target = '_blank'; a.rel = 'noopener'; a.textContent = text;
  return a;
}

const LICENSE_URLS = {
  'cc0': 'https://creativecommons.org/publicdomain/zero/1.0/',
  'cc-by': 'https://creativecommons.org/licenses/by/4.0/',
  'cc-by-nc': 'https://creativecommons.org/licenses/by-nc/4.0/',
  'cc-by-sa': 'https://creativecommons.org/licenses/by-sa/4.0/',
  'cc-by-nd': 'https://creativecommons.org/licenses/by-nd/4.0/',
  'cc-by-nc-sa': 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
  'cc-by-nc-nd': 'https://creativecommons.org/licenses/by-nc-nd/4.0/'
};

function showLast(s) {
  const lp = s.lastPlayed, le = s.lastError;
  if (le && (!lp || le.at > lp.at)) { status.textContent = '\u26a0 ' + le.msg; return; }
  if (!lp) return;
  status.textContent = `Last: ${lp.bird} \u2014 ${lp.a || 'unknown recordist'}${lp.pop ? ' (' + lp.pop + ')' : ''}`;
  const parts = [];
  if (lp.p) parts.push(link(lp.p, lp.src || 'source'));
  if (lp.l) {
    const lic = String(lp.l);
    parts.push(/^https?:/.test(lic) ? link(lic, 'license') : LICENSE_URLS[lic.toLowerCase()] ? link(LICENSE_URLS[lic.toLowerCase()], lic.toUpperCase()) : document.createTextNode(lic));
  }
  for (const p of parts) status.append(' \u00b7 ', p);
}

chrome.storage.local.get([...Object.keys(DEFAULTS), 'lastPlayed', 'lastError']).then(s => {
  s = { ...DEFAULTS, ...s };
  $('enabled').checked = s.enabled;
  $('onlyMine').checked = s.onlyMine;
  $('volume').value = s.volume; $('volVal').textContent = Math.round(s.volume * 100) + '%';
  $('maxSeconds').value = s.maxSeconds;
  $('trigger').value = s.trigger;
  $('debug').checked = s.debug;
  $('normalize').checked = s.normalize;
  $('pageLog').value = s.pageLog;
  showLast(s);
});

chrome.storage.onChanged.addListener(() =>
  chrome.storage.local.get(['lastPlayed', 'lastError']).then(showLast));

const save = (k, v) => chrome.storage.local.set({ [k]: v });
$('enabled').onchange = e => save('enabled', e.target.checked);
$('onlyMine').onchange = e => save('onlyMine', e.target.checked);
$('version').textContent = 'v' + chrome.runtime.getManifest().version;
$('sumVersion').textContent = 'v' + chrome.runtime.getManifest().version;
$('debug').onchange = e => save('debug', e.target.checked);
$('normalize').onchange = e => save('normalize', e.target.checked);
$('pageLog').onchange = e => save('pageLog', e.target.value);
$('trigger').onchange = e => save('trigger', e.target.value);
// Update the label while dragging; save once on release (keyboard changes also fire 'change').
$('volume').oninput = e => { $('volVal').textContent = Math.round(e.target.value * 100) + '%'; };
$('volume').onchange = e => save('volume', Number(e.target.value));
$('maxSeconds').onchange = e => {
  const raw = e.target.value.trim(), v = Number(raw);
  // Blank or invalid -> default; 0 = whole recording; anything else at least 1 s.
  const val = raw === '' || !Number.isFinite(v) || v < 0 ? DEFAULTS.maxSeconds : v === 0 ? 0 : Math.max(1, Math.round(v));
  e.target.value = val;
  save('maxSeconds', val);
};

// Same loose matching as the page: case, hyphen vs space and apostrophes don't matter.
const key = s => s.replace(/[\u2018\u2019\u02BC']/g, '').replace(/[\u2010-\u2013-]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
$('play').onclick = () => {
  const q = key($('test').value);
  const b = WINGSPAN_BIRDS.find(x => key(x.n) === q) ||
            WINGSPAN_BIRDS.find(x => key(x.n).includes(q));
  if (!q || !b) { status.textContent = 'Bird not in the Wingspan list.'; return; }
  status.textContent = `Looking up ${b.n} (${b.s})…`;
  chrome.runtime.sendMessage({ target: 'background', cmd: 'bird', n: b.n, s: b.s, force: true }).catch(() => {});
};
$('stop').onclick = () => chrome.runtime.sendMessage({ target: 'background', cmd: 'stop' }).catch(() => {});
$('clear').onclick = () => chrome.runtime.sendMessage({ target: 'background', cmd: 'clearCache' },
  r => { status.textContent = `Cleared ${r?.removed ?? 0} cached recordings.`; });
