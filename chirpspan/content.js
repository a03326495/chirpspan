// Watches the Board Game Arena (BGA) Wingspan game log for new "X plays <bird> in <habitat>" lines.
// Verified against a BGA replay (Nov 2026): entries are <div class="log" id="log_N"> inside #logs,
// e.g. "Leonash plays Forster's Tern in Wetland, paying". Chat messages (dockedlog_N / .chatlog) are ignored.
//
// This script is injected into every BGA page and frame (the manifest can't tell a Wingspan replay frame
// from other games by URL), so until the page is a Wingspan game with a #logs element it does nothing but
// a cheap check every few seconds. Only then does it fetch the bird list, build its patterns and watch #logs.
(() => {
  const isWingspan = () =>
    /wingspan/i.test(location.pathname + location.search) || /wingspan/i.test(document.title);
  const CHECK_MS = 3000;

  let state = 'idle'; // idle -> loading -> started
  async function check() {
    if (state !== 'idle' || !isWingspan() || !document.querySelector('#logs')) return;
    state = 'loading';
    let birds;
    try {
      birds = (await chrome.runtime.sendMessage({ target: 'background', cmd: 'birds' }))?.birds;
    } catch (e) { birds = null; } // extension reloaded or removed; try again on the next check
    if (!Array.isArray(birds)) { state = 'idle'; return; }
    state = 'started';
    clearInterval(poll);
    start(birds);
  }
  const poll = setInterval(check, CHECK_MS);
  check();

  function start(WINGSPAN_BIRDS) {
  const norm = s => s.replace(/[‘’ʼ]/g, "'").replace(/[‐-–]/g, '-').replace(/\s+/g, ' ');
  // Matching key: BGA writes some names differently from the card list ("Eastern Screech Owl" vs
  // "Eastern Screech-Owl", "Greater Prairie Chicken" vs "Greater Prairie-Chicken"), so compare
  // lowercase text with hyphens treated as spaces and apostrophes ignored.
  const key = s => norm(s).toLowerCase().replace(/-/g, ' ').replace(/'/g, '').replace(/\s+/g, ' ');
  const byName = new Map(WINGSPAN_BIRDS.map(b => [key(b.n), b]));
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const names = [...byName.keys()].sort((a, b) => b.length - a.length).map(esc); // longest first
  const birdRe = new RegExp(`(?<![A-Za-z])(${names.join('|')})(?![A-Za-z])`, 'i');
  const playRe = /\bplays? (.+?) in (?:the |their )?(?:Forest|Grassland|Wetland)\b/i;
  // Also accept "plays <known bird> ..." without a habitat (e.g. other placements), but only
  // when a known bird name comes right after "plays".
  const birdAfterPlayRe = new RegExp(`\\bplays? (${names.join('|')})(?![A-Za-z])`, 'i');

  let settings = { enabled: true, trigger: 'plays', debug: false, pageLog: 'all', onlyMine: false };
  const KEYS = Object.keys(settings);
  chrome.storage.local.get(KEYS).then(s => Object.assign(settings, s));
  chrome.storage.onChanged.addListener(ch => {
    for (const k of KEYS) if (ch[k]) settings[k] = ch[k].newValue;
    if (ch.pageLog) panel.applySetting();
    if (ch.onlyMine) mineNoted = false;
  });
  const log = (...a) => settings.debug && console.log('[ChirpSpan]', ...a);

  // ---------- on-page log panel ----------
  // The extension's own flycatcher icon (icons/icon32.png), inlined so the page needs no access to extension files.
  const ICON = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAACPUlEQVR42r2XP2vbQBjGf3dWl1B/gAxa8gmCp3TIkIKzqHTOJ7DrUhAEbglkcaCLJkFpm46dDJkcSheNHuJJ9DuokA+QkMW11CEnc1Zk649lv9OdbN3zvM/73OleMRjfCJ4jAd4Dn4Aj4DWQ/rZpJF7HfgSmwBcVRrfp2lIPBPAdGANdoN0gOIBQYdTWa481lgCEBGLgG9AH5nreaHgdGwAVRjEw9zp2X2PGEnCAHjDTiki2EJqEVGEkgZnXsXuAI4FzXX/ZsOyLUGFkkhAaKwHOpTacAFrbyDqVP0OoBQivYx9JYK+JxQNXEbgqN/Ps2Ig9q46Zss8Oj88A6PreyvfMMphkZF3ww+OzBfA68KKw6tb3z2S0NDflr0LGasJsKZkVdV7rBVm39utA8t7LG6swakaBMpmv+t9WTr0qClYmkHV/1RKZ8pcyYfpCFvTh6gKA9uXn2uClFciC5xGp65e1BAJXrQWvSqKSCbPnuhmT04PGDLqTXVCZwK6yzyWwS/AXBHYNXtoDReBDZ7A5gVXZNw2+f+ezf+cvf47zwMtIXhbcBAS4f+MuEXgy74Vla90EOPBkBa6aAieT04O46GZcR+4VMdfln4rHaOo8XF38AmZDZ2ClvUHgqqWrVXZeB1xnnwD/gFfAO3Hfe8vQGVzr7mhuNA4bkTAJGLLHmkAL+AH0xWB8k+6Er7o/fHEwVSWRgmfqba5xDXxMTZjo5x+A30Xtedf3Ckn8HP19HowWuysBFu05cAuIru/xHzwN7SabFEUrAAAAAElFTkSuQmCC';
  // A small box in the corner of the BGA page. Shadow DOM keeps BGA's CSS out.
  // Shows calls played (level "info"), missing recordings ("warn") and errors ("error").
  const panel = (() => {
    let host = null, box = null, list = null, countEl = null;
    let collapsed = false, unseen = 0;
    const MAX = 40;
    const shows = level => settings.pageLog === 'all' || (settings.pageLog === 'problems' && level !== 'info');

    function build() {
      host = document.createElement('div');
      host.id = 'chirpspan-log';
      const root = host.attachShadow({ mode: 'open' });
      root.innerHTML = `
        <style>
          .box { position: fixed; right: 10px; bottom: 10px; z-index: 2147483000; width: 340px;
                 font: 12px/1.35 system-ui, sans-serif; color: #222; background: rgba(255,255,255,.96);
                 border: 1px solid #9aa; border-radius: 6px; box-shadow: 0 2px 10px rgba(0,0,0,.25); }
          .hdr { display: flex; align-items: center; gap: 6px; padding: 4px 6px; background: #2f5d50; color: #fff;
                 border-radius: 5px 5px 0 0; cursor: move; user-select: none; touch-action: none; }
          .hdr b { flex: 1; font-weight: 600; display: flex; align-items: center; gap: 5px; }
          .hdr img { width: 16px; height: 16px; border-radius: 3px; }
          .hdr button { all: unset; cursor: pointer; padding: 0 4px; font-size: 13px; }
          .count { background: #c0392b; border-radius: 8px; padding: 0 6px; font-size: 11px; display: none; }
          .list { max-height: 160px; overflow-y: auto; padding: 2px 0; }
          .row { padding: 2px 8px; border-top: 1px solid #eee; word-wrap: break-word; }
          .row time { color: #888; margin-right: 6px; font-variant-numeric: tabular-nums; }
          .info  { color: #1d4d2e; }
          .warn  { color: #8a5a00; background: #fff8e5; }
          .error { color: #a12020; background: #fdecec; }
          .collapsed .list { display: none; }
          .collapsed { width: auto; }
          .collapsed .hdr { border-radius: 5px; }
        </style>
        <div class="box">
          <div class="hdr" title="Drag to move, click to collapse/expand">
            <b><img src="${ICON}" alt="">ChirpSpan</b><span class="count"></span>
            <button class="clear" title="Clear log">\u{1F5D1}</button>
            <button class="close" title="Hide (change in the extension popup)">✕</button>
          </div>
          <div class="list" role="log" aria-live="polite"></div>
        </div>`;
      box = root.querySelector('.box');
      list = root.querySelector('.list');
      countEl = root.querySelector('.count');
      const hdr = root.querySelector('.hdr');
      // Drag the header to move the panel. Position is kept as distance from the bottom-right
      // corner (so it stays put when the window is resized) and remembered across pages.
      let drag = null, dragged = false;
      hdr.addEventListener('pointerdown', e => {
        if (e.button !== 0 || e.target.closest('button')) return;
        const r = box.getBoundingClientRect();
        drag = { dx: e.clientX - r.left, dy: e.clientY - r.top, x0: e.clientX, y0: e.clientY };
        dragged = false;
        hdr.setPointerCapture(e.pointerId);
      });
      hdr.addEventListener('pointermove', e => {
        if (!drag) return;
        if (!dragged && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 4) return;
        dragged = true;
        const r = box.getBoundingClientRect();
        placeAt(innerWidth - (e.clientX - drag.dx) - r.width, innerHeight - (e.clientY - drag.dy) - r.height);
      });
      const endDrag = () => {
        if (drag && dragged) chrome.storage.local.set({ panelPos: pos }).catch(() => {});
        drag = null;
      };
      hdr.addEventListener('pointerup', endDrag);
      hdr.addEventListener('pointercancel', endDrag);
      hdr.addEventListener('click', e => {
        if (e.target.closest('button')) return;
        if (dragged) { dragged = false; return; }
        collapsed = !collapsed;
        box.classList.toggle('collapsed', collapsed);
        placeAt(pos.right, pos.bottom);
        if (!collapsed) { unseen = 0; countEl.style.display = 'none'; }
      });
      root.querySelector('.clear').addEventListener('click', () => { list.textContent = ''; unseen = 0; countEl.style.display = 'none'; });
      root.querySelector('.close').addEventListener('click', () => { host.remove(); host = null; hiddenByUser = true; });
      (document.body || document.documentElement).appendChild(host);
      placeAt(pos.right, pos.bottom);
    }

    // Distance of the panel from the right and bottom edges of the window.
    let pos = { right: 10, bottom: 10 };
    chrome.storage.local.get('panelPos').then(s => {
      const p = s.panelPos;
      if (p && Number.isFinite(p.right) && Number.isFinite(p.bottom)) { pos = p; if (box) placeAt(pos.right, pos.bottom); }
    }).catch(() => {});
    function placeAt(right, bottom) {
      if (!box) return;
      const r = box.getBoundingClientRect();
      // Keep the whole header on screen.
      right = Math.min(Math.max(right, 0), Math.max(0, innerWidth - r.width));
      bottom = Math.min(Math.max(bottom, 0), Math.max(0, innerHeight - r.height));
      pos = { right: Math.round(right), bottom: Math.round(bottom) };
      box.style.right = pos.right + 'px';
      box.style.bottom = pos.bottom + 'px';
    }
    addEventListener('resize', () => placeAt(pos.right, pos.bottom));

    let hiddenByUser = false;
    function add(level, text) {
      if (!shows(level) || hiddenByUser) return;
      if (!host || !host.isConnected) build();
      const row = document.createElement('div');
      row.className = 'row ' + level;
      const t = document.createElement('time');
      t.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      row.append(t, (level === 'error' ? '⚠ ' : level === 'warn' ? 'ℹ ' : '') + text);
      list.prepend(row);
      while (list.children.length > MAX) list.lastChild.remove();
      if (pos.bottom > 0) placeAt(pos.right, pos.bottom); // taller box: keep header on screen
      if (collapsed && level !== 'info') { unseen++; countEl.textContent = unseen; countEl.style.display = 'inline'; }
    }
    function applySetting() {
      if (settings.pageLog === 'off' && host) { host.remove(); host = null; }
      hiddenByUser = false;
    }
    return { add, applySetting };
  })();

  chrome.runtime.onMessage.addListener(msg => {
    if (msg.target === 'page' && msg.cmd === 'log') panel.add(msg.level, msg.text);
  });


  // A game-log entry: .log / log_N inside #logs, never a chat message.
  const isEntry = el =>
    el?.nodeType === 1 && !el.classList.contains('chatlog') &&
    (/^log_\d+$/.test(el.id) || el.classList.contains('log')) && !!el.closest('#logs');
  const entryOf = el => { for (let e = el; e && e !== document.body; e = e.parentElement) if (isEntry(e)) return e; return null; };

  let announced = false;
  function announce() {
    if (announced || !armed || !isWingspan() || !document.querySelector('#logs')) return;
    announced = true;
    panel.add('info', settings.enabled ? 'Watching for birds being played' : 'Extension is turned off (enable it in the popup)');
    const lang = (document.documentElement.lang || '').toLowerCase();
    if (lang && !lang.startsWith('en'))
      panel.add('warn', `BGA is showing this game in "${lang}". ChirpSpan only understands the English game log, so no calls will play. Switch BGA to English to use it.`);
  }

  const seen = new WeakSet();
  const recent = new Map(); // bird -> time, drops duplicate lines
  let armed = false;        // ignore the backlog BGA renders on page load

  function birdIn(text) {
    const k = key(text);
    if (settings.trigger === 'any') {
      const m = birdRe.exec(k);
      return m && byName.get(m[1].toLowerCase());
    }
    const direct = birdAfterPlayRe.exec(k);
    if (direct) return byName.get(direct[1].toLowerCase());
    const p = playRe.exec(text);
    if (!p) return null;
    const m = birdRe.exec(key(p[1]));
    if (!m) {
      log('unrecognized bird:', p[1]);
      panel.add('warn', `Bird not recognized, no call played: "${p[1].trim()}"`);
      return null;
    }
    return byName.get(m[1].toLowerCase());
  }

  // ---------- "Only my birds" ----------
  // page_player.js (running in the page's own world) leaves BGA's idea of who this browser is on <html>.
  function me() {
    try { return JSON.parse(document.documentElement.dataset.chirpspanPlayer || 'null'); } catch (e) { return null; }
  }
  // Who did this log line: BGA wraps player names in <span class="playername">; otherwise the words before "play(s)".
  function actorOf(entry, text) {
    const pn = entry.querySelector('.playername');
    if (pn && pn.textContent.trim()) return norm(pn.textContent).trim();
    const m = /^(.*?)\s+plays?\b/i.exec(text);
    return m ? m[1].trim() : '';
  }
  let mineNoted = false; // told the panel once that "Only my birds" can't work here
  function isMine(entry, text) {
    const p = me();
    if (!p || p.spectator || !p.name) {
      if (!mineNoted) {
        mineNoted = true;
        panel.add('warn', p && p.spectator
          ? 'You are watching, not playing, so "Only my birds" is off here: calls play for every player.'
          : 'Couldn\'t tell which player you are yet, so calls play for every player.');
      }
      return true;
    }
    const actor = key(actorOf(entry, text)), name = key(p.name);
    return actor === name || actor === 'you' || actor.endsWith(' ' + name);
  }

  function handle(entry) {
    seen.add(entry);
    const text = norm(entry.textContent || '').trim();
    if (!text) return;
    const bird = birdIn(text);
    if (!bird) { log('no bird play:', text); return; }
    if (settings.onlyMine && !isMine(entry, text)) { log('not my bird:', bird.n, '|', text); return; }
    const now = Date.now();
    if (now - (recent.get(bird.n) || 0) < 4000) return;
    recent.set(bird.n, now);
    log('bird:', bird.n, '|', text);
    try {
      chrome.runtime.sendMessage({ target: 'background', cmd: 'bird', n: bird.n, s: bird.s })
        .catch(e => { if (/context invalidated|receiving end/i.test(e?.message || '')) orphaned(bird); });
    } catch (e) {
      orphaned(bird);
    }
  }

  // The extension was reloaded, updated or removed; this copy of the script can't reach it any more.
  let isOrphaned = false;
  function orphaned(bird) {
    if (isOrphaned) return;
    isOrphaned = true;
    obs.disconnect();
    panel.add('error', `Couldn't play ${bird.n}: ChirpSpan was reloaded or updated. Refresh this page.`);
  }

  const obs = new MutationObserver(muts => {
    const fresh = new Set();
    for (const m of muts) for (const node of m.addedNodes) {
      if (node.nodeType !== 1) continue;
      const e = entryOf(node);
      if (e) { if (!seen.has(e)) fresh.add(e); }
      else node.querySelectorAll?.('#logs .log, [id^="log_"]').forEach(x => isEntry(x) && !seen.has(x) && fresh.add(x));
    }
    if (!fresh.size) return;
    announce(); // #logs may appear after the page first loads
    if (!armed || !settings.enabled || !isWingspan()) { fresh.forEach(e => seen.add(e)); return; }
    // A burst of many entries can mean BGA re-rendered history (replay jump, reconnect): don't play that.
    // But one live turn can also add many lines at once (play, pay, power, draw, lay eggs…), and skipping
    // those silenced real plays. A single turn plays at most 2 birds, so only treat a burst as history when
    // it holds more than 2 bird plays (or is very long).
    const playsIn = [...fresh].map(e => {
      const t = norm(e.textContent || '');
      const d = birdAfterPlayRe.exec(key(t)), p = playRe.exec(t);
      return d ? byName.get(d[1].toLowerCase()).n : p ? p[1].trim() : null;
    }).filter(Boolean);
    if (fresh.size > 30 || (fresh.size > 6 && playsIn.length > 2)) {
      log('skipping bulk render of', fresh.size, 'entries');
      fresh.forEach(e => seen.add(e));
      const skipped = playsIn;
      if (skipped.length) panel.add('warn', `Page caught up on ${fresh.size} log lines at once; skipped calls for ${skipped.slice(0, 3).join(', ')}${skipped.length > 3 ? ` and ${skipped.length - 3} more` : ''}`);
      return;
    }
    // Oldest first: BGA prepends new entries, so reverse document order.
    [...fresh].sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? 1 : -1)).forEach(handle);
  });
  // Watch only the game log. BGA may replace #logs (e.g. jumping around a replay), so re-attach if it does.
  let logsEl = null;
  function attach() {
    if (isOrphaned) return;
    const el = document.querySelector('#logs');
    if (!el || el === logsEl) return;
    logsEl = el;
    obs.disconnect();
    el.querySelectorAll('.log, [id^="log_"]').forEach(e => isEntry(e) && seen.add(e)); // existing lines are history
    obs.observe(el, { childList: true, subtree: true });
    log('watching #logs; frame =', location.pathname);
    announce();
  }
  attach();
  setInterval(() => { if (!logsEl || !logsEl.isConnected) attach(); }, CHECK_MS);

  setTimeout(() => {
    document.querySelectorAll('#logs .log, #logs [id^="log_"]').forEach(e => isEntry(e) && seen.add(e));
    armed = true;
    log('armed; frame =', location.pathname);
    announce();
  }, 4000);
  }
})();
