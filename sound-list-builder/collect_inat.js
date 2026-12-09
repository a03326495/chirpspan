// Step 2: collect iNaturalist candidates for the species Commons didn't cover.
// Run in the browser DevTools console on a page whose security policy allows calls to
// api.inaturalist.org (https://www.wikidata.org works). Paste the __NEED_INAT list from step 1 into NEED.
// ~1 species per 2-4 s (iNaturalist asks for <= ~60 requests/min). A Web Worker timer is used so
// Chrome doesn't throttle the pacing while the tab is in the background.
// When done, run `copy(JSON.stringify(window.__INAT))` and save as data/inat_cands.json.
//
// Output: sci -> {"c": up to 2 [file, observationId, license, recordist, faves, researchGrade]},
// sorted by favorites, then research grade, then smaller formats (m4a/mp3/ogg over wav).
const NEED = [/* paste __NEED_INAT here */];

(async () => {
  let tick;
  try {
    const w = new Worker(URL.createObjectURL(new Blob(['onmessage=e=>setTimeout(()=>postMessage(e.data),e.data)'], { type: 'text/javascript' })));
    tick = ms => new Promise(r => { const h = () => { w.removeEventListener('message', h); r(); }; w.addEventListener('message', h); w.postMessage(ms); });
  } catch (e) { tick = ms => new Promise(r => setTimeout(r, ms)); }
  const getJSON = async url => {
    for (let i = 0; i < 6; i++) {
      const r = await fetch(url);
      if (r.status === 429 || r.status >= 500) { await tick(5000 * (i + 1)); continue; }
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }
    throw new Error('rate limited');
  };
  // Names in the card list that iNaturalist doesn't recognize directly.
  const override = { 'Picoides borealis': 'Leuconotopicus borealis', 'Artamus leucoryn': 'Artamus leucorynchus', 'Pica nuttallii': 'Pica nuttalli' };
  const out = {}, err = [];
  for (const [k, s] of NEED.entries()) {
    try {
      const q = override[s] || s;
      // Resolve the exact taxon first. Don't use the observations `taxon_name` filter: it matches
      // fuzzily (it returned a brown bear for "Tyrannus tyrannus").
      const tj = await getJSON(`https://api.inaturalist.org/v1/taxa?q=${encodeURIComponent(q)}&per_page=10`);
      const R = tj.results || [];
      const tx = R.find(t => t.name === q) || R.find(t => t.matched_term === q);   // exact name, or a synonym
      await tick(700);
      if (!tx) { err.push(s + ': no taxon'); continue; }
      const oj = await getJSON(`https://api.inaturalist.org/v1/observations?taxon_id=${tx.id}&sounds=true&order_by=votes&per_page=200`);
      const c = [];
      for (const o of oj.results || []) {
        // Only that species or its subspecies.
        if (!(o.taxon && (o.taxon.id === tx.id || (o.taxon.ancestor_ids || []).includes(tx.id)))) continue;
        for (const snd of o.sounds || []) if (snd.file_url && snd.license_code)   // skip "all rights reserved"
          c.push([snd.file_url.match(/sounds\/(\d+\.\w+)/)?.[1] || snd.file_url, o.id, snd.license_code,
            (snd.attribution || '').replace(/^\(c\)\s*/, '').replace(/,\s*(some|no|algunos|alcuni|einige|quelques|некоторые)\b.*$|[，,]\s*保留.*$|\s*สงวน.*$/i, '').trim().slice(0, 40),
            o.faves_count || 0, o.quality_grade === 'research' ? 1 : 0]);
      }
      c.sort((a, b) => (b[4] - a[4]) || (b[5] - a[5]) || ((/\.(m4a|mp3|ogg)$/i.test(b[0]) ? 1 : 0) - (/\.(m4a|mp3|ogg)$/i.test(a[0]) ? 1 : 0)));
      if (c.length) out[s] = { c: c.slice(0, 2) };
    } catch (e) { err.push(s + ': ' + e.message); }
    if (k % 25 === 0) console.log('iNat', k, '/', NEED.length);
    await tick(700);
  }
  window.__INAT = out;
  console.log('done:', Object.keys(out).length, 'species with sounds; problems:', err);
})();
