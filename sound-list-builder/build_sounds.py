#!/usr/bin/env python3
"""Build ChirpSpan's sounds.js: the most popular recording (plus a backup) for each Wingspan bird.

Usage:  python3 build_sounds.py BIRDS_JS COMMONS_JSON INAT_JSON OUT_SOUNDS_JS [LEVELS_JSON]

Inputs (see README.md for how they were collected):
  BIRDS_JS      ChirpSpan's birds.js (common + scientific names)
  COMMONS_JSON  sci -> [[title, wikiPageUsage, license, artist, sizeBytes, isWikidataP51], ...]  (best first)
  INAT_JSON     sci -> {"c": [[file, observationId, license, recordist, faves, researchGrade], ...]}  (best first)
  LEVELS_JSON   optional; data/levels.json from measure_levels.js. Adds each file's stored loudness levels
                (lead-in to skip, gains) so the extension can stream built-in clips. Without it the output is
                the same as v0.6.0's sounds.js.

Selection rule per bird:
  1. If any Commons file is used on at least one wiki page: the most-used one (skipping files over 15 MB
     when a smaller used file exists); backup = next Commons candidate.
  2. Otherwise the most-favorited iNaturalist sound; backup = second iNaturalist sound, else best Commons file.
  3. Otherwise the best unused Commons file, if any.
"""
import json, hashlib, urllib.parse, re, sys, html
sys.stdout.reconfigure(encoding='utf-8', errors='replace')  # non-English names in messages on Windows

birds_js, commons_path, inat_path, out_path = sys.argv[1:5]
levels_path = sys.argv[5] if len(sys.argv) > 5 else None
cx = json.load(open(commons_path, encoding='utf-8'))
inat = json.load(open(inat_path, encoding='utf-8'))
birds = json.loads(open(birds_js, encoding='utf-8').read().split('WINGSPAN_BIRDS = ', 1)[1].rstrip().rstrip(';'))

def clean(a):
    """Strip 'some rights reserved' notes (several languages) from attributions."""
    a = html.unescape(a or '')
    a = re.sub(r'[，,]\s*(algunos|alguns|quelques|einige|alcuni|некоторые|some|no)\b.*$', '', a, flags=re.I)
    a = re.sub(r'[，,]\s*保留.*$|\s*สงวน.*$', '', a)
    return '' if a.lower() == 'no rights reserved' else a.strip()

def commons_url(title):
    """Direct upload.wikimedia.org URL: /x/xy/Name where xy = first 2 hex chars of md5(Name)."""
    f = title.replace(' ', '_'); h = hashlib.md5(f.encode()).hexdigest()
    return f'https://upload.wikimedia.org/wikipedia/commons/{h[0]}/{h[:2]}/' + urllib.parse.quote(f)

# Hand-picked recordings that replace the automatic choice (pick, backup), same format as sounds.js entries.
# Added in v0.8.0 after playtesting; each one was checked on a spectrogram. See README "Manual adjustments".
OVERRIDES = {
    # Spotted Owl: the Wikidata audio file (P51) for this species is a Barred Owl recording.
    'Strix occidentalis': [['i', '42653.wav', 28090889, 'cc-by-nc', 'emxpsc94', 1],
                           ['i', '543984.wav', 137239093, 'cc-by-nc', 'yelloweyedjunco', 1]],
    # Red-breasted Merganser: the Commons file has a Common Loon calling over it at 8-10 s.
    'Mergus serrator': [['i', '34563.wav', 22437251, 'cc-by-nc', 'ehjalmarson', 0],
                        ['i', '655405.wav', 156501795, 'cc-by-nc', 'csledge', 0]],
    # Broad-winged Hawk: the Commons file's loudest sound is another bird; these have 2-3 clear whistles each.
    'Buteo platypterus': [['i', '779580.wav', 175281378, 'cc-by-nc', 'andrewpaldrich', 0],
                          ['i', '265820.wav', 85235371, 'cc-by-nc', 'susanelliott', 1]],
    # American White Pelican: pelicans are nearly silent and the old pick's loudest sound is a songbird;
    # this one is the wingbeats of a flock flying low overhead.
    'Pelecanus erythrorhynchos': [['c', 'Pelecanus erythrorhynchos - American White Pelican XC175255.mp3', 'CC BY-SA 3.0', 'Jonathon Jongsma', 0],
                                  ['c', 'Pelecanus erythrorhynchos - American White Pelican XC175257.mp3', 'CC BY-SA 3.0', 'Jonathon Jongsma', 25]],
    # Birds that played too quietly to hear (playtest "no sound"): the old pick was more than 6 dB below the
    # loudness target even at the +20 dB boost limit, or mostly background noise. Replacements are the
    # cleanest research-grade iNaturalist recordings, checked on a spectrogram.
    'Columbina inca': [['i', '1683378.mp3', 324267678, 'cc-by-nc', 'acap_aves', 0],
                       ['i', '488055.wav', 124329516, 'cc-by-nc', 'mako252', 0]],
    'Loxia curvirostra': [['i', '1526308.wav', 290035958, 'cc-by-nc', 'brobin', 1],
                          ['i', '858815.m4a', 193682541, 'cc-by-nc', 'joefell', 1]],
    'Circus hudsonius': [['i', '471190.wav', 121725922, 'cc-by', 'dan_macneal', 0],
                         ['i', '1423641.m4a', 276274351, 'cc-by-nc', 'silveradojim', 0]],
    'Passerina ciris': [['i', '401970.wav', 112505369, 'cc0', 'stevestevens', 1],
                        ['i', '664910.m4a', 157651572, 'cc-by-nc', 'gingercoleman', 0]],
    'Ictinia mississippiensis': [['i', '784933.m4a', 176488821, 'cc-by-nc', 'stelluti', 0],
                                 ['i', '466224.mp3', 120966864, 'cc-by-nc', 'Kathy McAleese', 1]],
    'Gallinago delicata': [['i', '430988.wav', 116187599, 'cc-by-nc', 'teawren', 0],
                           ['i', '430245.mp3', 116102396, 'cc-by-nc', 'rroutledge', 1]],
    'Leucophaeus pipixcan': [['i', '1428978.wav', 277094216, 'cc-by', 'marykrieger', 0],
                             ['i', '1027846.m4a', 214612581, 'cc-by-nc', 'just_b_n_nature', 0]],
    'Protonotaria citrea': [['i', '416126.wav', 114207223, 'cc-by-nc', 'jmole', 0],
                            ['i', '195183.wav', 75229152, 'cc0', 'stevestevens', 0]],
    'Melanerpes erythrocephalus': [['i', '1912038.wav', 356478325, 'cc-by-nc', 'brobin', 0],
                                   ['i', '1859437.m4a', 349858697, 'cc-by-nc', 'thesoulflowers', 1]],
    'Baeolophus ridgwayi': [['i', '1485114.m4a', 284131522, 'cc-by', 'rbi_consultants', 0],
                            ['i', '1466875.m4a', 281644247, 'cc-by-nc', 'krasik', 0]],
}

out, stats = {}, {'commons': 0, 'inat': 0, 'commons_unused': 0, 'none': 0, 'override': 0}
for sci in dict.fromkeys(b['s'] for b in birds):
    if sci in OVERRIDES:
        out[sci] = OVERRIDES[sci]
        stats['override'] += 1
        continue
    c = cx.get(sci, [])
    used = [x for x in c if x[1] > 0]
    small_used = [x for x in used if x[4] <= 15e6]
    ic = (inat.get(sci) or {}).get('c') or []
    picks = []
    if used:
        top = (small_used or used)[0]
        picks.append(['c', top[0], html.unescape(top[2]), clean(top[3]), top[1]])
        picks += [['c', x[0], html.unescape(x[2]), clean(x[3]), x[1]] for x in [x for x in c if x is not top][:1]]
        stats['commons'] += 1
    elif ic:
        picks += [['i', x[0], x[1], x[2], clean(x[3]), x[4]] for x in ic[:2]]
        if c: picks.append(['c', c[0][0], html.unescape(c[0][2]), clean(c[0][3]), c[0][1]])
        stats['inat'] += 1
    elif c:
        picks.append(['c', c[0][0], html.unescape(c[0][2]), clean(c[0][3]), c[0][1]])
        stats['commons_unused'] += 1
    else:
        stats['none'] += 1
        continue
    out[sci] = picks[:2]

urls = {v[1]: commons_url(v[1]) for p in out.values() for v in p if v[0] == 'c'}

hdr = '''// Built-in recordings, keyed by scientific name; first entry is the pick, second a backup.
// ["c", file, license, artist, usage]               -> Wikimedia Commons file; usage = wiki pages using it
// ["i", file, observationId, license, recordist, faves] -> iNaturalist sound; faves = people who favorited it
// Pick = most popular: the most-used Commons file if one is used on any wiki page, otherwise the
// most-favorited iNaturalist observation. Generated 2026-11-26.
const WINGSPAN_SOUNDS_RAW = '''
tail = r''';

function commonsUrl(file) {
  // Direct upload.wikimedia.org path (avoids the Special:FilePath redirect). Built at generation time below.
  return WINGSPAN_COMMONS_URLS[file];
}

const WINGSPAN_SOUNDS = Object.fromEntries(Object.entries(WINGSPAN_SOUNDS_RAW).map(([sci, list]) => [sci, list.map(v => {
  if (v[0] === 'c') {
    const f = v[1].replace(/ /g, '_');
    return { u: commonsUrl(v[1]), p: 'https://commons.wikimedia.org/wiki/File:' + encodeURIComponent(f),
      l: v[2], a: v[3], src: 'Wikimedia Commons', pop: v[4] ? `used on ${v[4]} wiki page${v[4] > 1 ? 's' : ''}` : '' };
  }
  return { u: 'https://static.inaturalist.org/sounds/' + v[1], p: 'https://www.inaturalist.org/observations/' + v[2],
    l: v[3], a: v[4], src: 'iNaturalist', pop: v[5] ? `${v[5]} favorite${v[5] > 1 ? 's' : ''}` : '' };
})]));
'''
levels_js = ''
if levels_path:
    files = json.load(open(levels_path, encoding='utf-8'))['files']
    levels, missing = {}, []
    for p in out.values():
        for v in p:
            k = f'{v[0]}:{v[1]}'
            lv = files.get(k)
            if not lv:
                missing.append(k)
            elif k not in levels:
                levels[k] = [lv['t'], lv['g']] + ([lv['G']] if lv['G'] != lv['g'] else [])
    hdr = hdr.replace('Generated 2026-11-26.', 'Generated 2026-11-26.\n// WINGSPAN_LEVELS: "c:file" / "i:file" -> [start s, gain for 12 s clips, gain for the whole file if lower]\n// from measure_levels.js; clips without an entry are measured in the extension.')
    tail = tail.replace("""      l: v[2], a: v[3], src: 'Wikimedia Commons',""", """      ...lv(v), l: v[2], a: v[3], src: 'Wikimedia Commons',""").replace(
        """    l: v[3], a: v[4], src: 'iNaturalist',""", """    ...lv(v), l: v[3], a: v[4], src: 'iNaturalist',""").replace(
        """const WINGSPAN_SOUNDS = Object""", """// Stored loudness levels for a file, if measured: t = start, g = gain for 12 s clips, G = gain for the whole file.
function lv(v) {
  const x = WINGSPAN_LEVELS[v[0] + ':' + v[1]];
  return x ? { t: x[0], g: x[1], G: x[2] ?? x[1] } : {};
}

const WINGSPAN_SOUNDS = Object""")
    levels_js = ';\n\nconst WINGSPAN_LEVELS = ' + json.dumps(levels, ensure_ascii=False, separators=(',', ':'))
    print(f'levels: {len(levels)} files', f'| WITHOUT levels (measured live in the extension): {len(missing)}', *missing[:20], sep='\n  ' if missing else ' ')

open(out_path, 'w', encoding='utf-8', newline='\n').write(
    hdr + json.dumps(out, ensure_ascii=False, separators=(',', ':'))
    + ';\n\nconst WINGSPAN_COMMONS_URLS = ' + json.dumps(urls, ensure_ascii=False, separators=(',', ':')) + levels_js + tail)
print(stats, '| birds covered:', len(out), '| Commons URLs:', len(urls))
