// Step 1: collect Wikimedia Commons candidates for every Wingspan bird.
// Run in the browser DevTools console on https://commons.wikimedia.org (same-origin API calls).
// Takes ~10 minutes (Commons rate-limits; requests are paced and retried).
// When done, run `copy(JSON.stringify(window.__COMMONS))` and save as data/commons_cands.json.
//
// Output: sci -> up to 2 candidates [title, wikiPageUsage, license, artist, sizeBytes, isWikidataP51],
// sorted by wiki-page usage (excluding Wikidata), then P51, then smaller size.
(async () => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const api = 'https://commons.wikimedia.org/w/api.php?format=json&origin=*&';
  const getJSON = async url => {
    for (let i = 0; i < 8; i++) {
      const r = await fetch(url); const t = await r.text();
      if (r.status === 429 || /^You are making too many/i.test(t)) { await sleep(3000 * (i + 1)); continue; }
      return JSON.parse(t);
    }
    throw new Error('rate limited repeatedly');
  };

  // Bird list: Wingsearch database (same commit as ChirpSpan's birds.js).
  const m = await (await fetch('https://raw.githubusercontent.com/navarog/wingsearch/43e5036/src/assets/data/master.json')).json();
  const birds = {}; for (const x of m) { const n = (x['Common name'] || '').trim(), s = (x['Scientific name'] || '').trim(); if (n && s && !birds[n]) birds[n] = s; }
  const sci = [...new Set(Object.values(birds))];
  const names = {}; for (const [n, s] of Object.entries(birds)) (names[s] ||= []).push(n);

  // 1a. Wikidata "audio" (P51) files for each species, matched on taxon name (P225).
  const p51 = {};
  for (let i = 0; i < sci.length; i += 200) {
    const vals = sci.slice(i, i + 200).map(s => JSON.stringify(s)).join(' ');
    const q = `SELECT ?name ?a WHERE { VALUES ?name { ${vals} } ?s wdt:P225 ?name . ?s wdt:P51 ?a }`;
    const j = await (await fetch('https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent(q))).json();
    for (const b of j.results.bindings) (p51[b.name.value] ||= []).push(decodeURIComponent(b.a.value.split('FilePath/')[1]).replace(/_/g, ' '));
  }

  // 1b. Commons full-text search for audio files mentioning the scientific name.
  const cands = {};
  for (const [k, s] of sci.entries()) {
    const set = new Set((p51[s] || []).map(t => 'File:' + t));
    const j = await getJSON(api + 'action=query&list=search&srnamespace=6&srlimit=15&srsearch=' + encodeURIComponent(`filetype:audio "${s}"`));
    for (const r of (j.query || {}).search || []) set.add(r.title);
    cands[s] = [...set];
    if (k % 50 === 0) console.log('search', k, '/', sci.length);
    await sleep(250);
  }

  // 1c. Details: URL, size, license, artist, categories, and global usage (pages on any wiki using the file).
  const titles = [...new Set(Object.values(cands).flat())];
  const info = {};
  for (let i = 0; i < titles.length; i += 25) {
    let cont = {};
    for (let guard = 0; guard < 40; guard++) {
      const params = new URLSearchParams({ action: 'query', titles: titles.slice(i, i + 25).join('|'), prop: 'imageinfo|globalusage|categories',
        iiprop: 'url|size|mime|extmetadata', iiextmetadatafilter: 'LicenseShortName|Artist', gulimit: '500', cllimit: '500', ...cont });
      const j = await getJSON(api + params);
      for (const p of Object.values((j.query || {}).pages || {})) {
        const o = info[p.title] ||= { usage: 0, wd: 0, cats: [] };
        if (p.imageinfo) { const ii = p.imageinfo[0], em = ii.extmetadata || {}; o.url = ii.url; o.size = ii.size;
          o.lic = em.LicenseShortName && em.LicenseShortName.value; o.artist = em.Artist && em.Artist.value.replace(/<[^>]+>/g, '').trim().slice(0, 80); }
        for (const u of p.globalusage || []) { if (u.wiki === 'www.wikidata.org') o.wd++; else o.usage++; }
        for (const c of p.categories || []) if (!o.cats.includes(c.title)) o.cats.push(c.title);
        if (p.missing !== undefined) o.missing = true;
      }
      if (!j.continue) break;
      cont = j.continue; await sleep(200);
    }
    if (i % 250 === 0) console.log('details', i, '/', titles.length);
    await sleep(250);
  }

  // 1d. Filter and rank.
  const key = s => (s || '').toLowerCase().replace(/^(file|category):/, '').replace(/[_\-]/g, ' ').replace(/['’]/g, '').replace(/\s+/g, ' ');
  // Spoken word: pronunciation files ("En-us-…", "Fr-Paris--…", "Jer-…", Lingua Libre "LL-Q…") and Spoken Wikipedia readings.
  const langPrefix = /^File:(LL-Q\d+|Jer-|(En|De|Fr|Es|It|Nl|Pt|Ru|Pl|Sv|Ja|Zh|Ko|Ca|Eu|Fi|Da|Nb|No|Nn|Cs|Hu|El|Tr|Uk|He|Ar|Id|Ms|La|Eo|Cy|Ga|Gd|Is|Et|Lv|Lt|Sk|Sl|Hr|Sr|Bg|Ro|Vi|Th|Hi|Bn|Ta|Fa|Ur|Af|Sq|Hy|Az|Be|Bs|Ka|Kk|Mk|Mn|Ne|Si|Sw|Tl|Yi)(-[a-z]{2,4})?-)/;
  const badCat = /pronunciation|lingua libre|spoken |spoken$|audio files of speech|recordings of words|words in /i;
  const okExt = t => /\.(ogg|oga|opus|mp3|wav|flac|m4a|mpga)$/i.test(t);
  const out = {};
  for (const s of sci) {
    const p = new Set((p51[s] || []).map(t => 'File:' + t));
    const keys = [key(s), ...(names[s] || []).map(key)];
    const list = [];
    for (const t of cands[s] || []) {
      const o = info[t];
      if (!o || o.missing || !o.url || !okExt(t)) continue;
      if (langPrefix.test(t) || /pronunciation|pronounce/i.test(t) || o.cats.some(c => badCat.test(c))) continue;
      // Relevance: a Wikidata P51 file, or the title/categories mention the scientific or common name.
      const hay = [key(t), ...o.cats.map(key)];
      if (!(p.has(t) || hay.some(h => keys.some(k => h.includes(k))))) continue;
      list.push([t.replace(/^File:/, ''), o.usage, o.lic || '', (o.artist || '').slice(0, 40), o.size || 0, p.has(t) ? 1 : 0]);
    }
    list.sort((a, b) => (b[1] - a[1]) || (b[5] - a[5]) || (a[4] - b[4]));
    if (list.length) out[s] = list.slice(0, 2);
  }
  window.__COMMONS = out;
  // Species that still need iNaturalist data (no Commons file used on any wiki page):
  window.__NEED_INAT = sci.filter(s => !(out[s] && out[s][0][1] > 0));
  console.log('done:', Object.keys(out).length, 'species with candidates;', window.__NEED_INAT.length, 'need iNaturalist');
  console.log('copy(JSON.stringify(__COMMONS))  then  copy(JSON.stringify(__NEED_INAT))');
})();
