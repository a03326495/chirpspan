# ChirpSpan sound-list builder

Builds `sounds.js` (the built-in recording for each Wingspan bird) for ChirpSpan.
`python3 build_sounds.py <birds.js> data/commons_cands.json data/inat_cands.json sounds.js` reproduces the
shipped v0.6.0 `sounds.js` byte for byte from the data in `data/` when `OVERRIDES` in `build_sounds.py` is emptied (v0.8.0 adds 14 hand-picked birds, see below).
Adding `data/levels.json` as a fifth argument also writes each file's stored loudness levels (see step 5).
`sounds.js` in this folder is that build, without levels.

## Pipeline
1. **collect_commons.js**, a browser console script run on commons.wikimedia.org (about 10 min).
   - Gets each species' Wikidata "audio" file (property P51), matched on scientific name (P225).
   - Searches Commons for audio files mentioning the scientific name.
   - Looks up every candidate's URL, size, license, artist, categories and **global usage** (number of pages on
     any Wikimedia wiki using the file, Wikidata excluded). That usage count is the popularity measure.
   - Drops spoken-word files (pronunciations like "En-us-black swan.oga", Lingua Libre "LL-Q…", Jèrriais "Jer-…",
     Spoken Wikipedia readings; matched by name prefix and by category), and files whose title and categories
     don't mention the bird (unless it's the P51 file).
   - Outputs `data/commons_cands.json` and the list of species with no used Commons file.
2. **collect_inat.js**, a browser console script run on a page that allows api.inaturalist.org calls
   (wikidata.org works). Only for species from step 1 without a used Commons file.
   - Resolves the exact iNaturalist taxon via `/v1/taxa` (exact name or synonym match).
   - Fetches up to 200 observations with sounds, keeps only that species and its subspecies, skips sounds
     without a Creative Commons license, ranks by **favorites**, then research grade.
   - Outputs `data/inat_cands.json`.
3. **build_sounds.py** applies the selection rule and writes `sounds.js`:
   - Commons file used on the most wiki pages, if any is used (files over 15 MB skipped when a smaller used
     one exists).
   - Otherwise the most-favorited iNaturalist sound.
   - Each bird gets a backup (the next candidate).
   - Commons files get direct upload.wikimedia.org URLs: `/x/xy/Name`, where xy is the first 2 hex digits of
     md5(Name). This was checked against the official URLs for all 744 candidates.
4. **Verify** that every URL in the new `sounds.js` loads, using an `<audio preload="metadata">` load test in
   a browser tab on each site.
   - v0.6.0: all 736 Commons and 503 iNaturalist files loaded.
   - Load iNaturalist files from a tab on static.inaturalist.org, and Commons files from a tab on
     commons.wikimedia.org.

5. **measure_levels.js** (v0.7.0+), run before each release: measures every file in `sounds.js` with the
   same rule the extension uses (`loudness.js`, which must stay identical to the extension's copy) and writes
   `data/levels.json`: per file, the quiet lead-in to skip (`t`), the gain for a 12 s clip (`g`), the gain
   that's safe for the whole file (`G`), plus a fingerprint. Then rebuild `sounds.js` with the levels:
   `python3 build_sounds.py <birds.js> data/commons_cands.json data/inat_cands.json sounds.js data/levels.json`.
   - Needs Node 18+ and ffmpeg (decodes at 32 kHz, like the extension). Downloads each file once
     (about 1.2 GB the first time, 3 at a time), then deletes it.
   - Later runs only re-measure what changed: Commons files are compared by the SHA-1 the Commons API
     reports, iNaturalist files by ETag and size. `data/levels_report.txt` lists new, changed and failed
     files; listen to the changed ones before releasing. `--force` re-measures everything, and so does any
     change to `loudness.js`.
   - Files that fail to measure get no stored levels; the extension then measures them itself if they're
     under ~4 MB, or plays them without normalization.

### Running the measuring step on Windows
1. Install Node.js and ffmpeg (once). In PowerShell:
   `winget install OpenJS.NodeJS.LTS` and `winget install Gyan.FFmpeg`, then close and reopen PowerShell.
   Check with `node --version` and `ffmpeg -version`.
2. `cd` into this folder, e.g. `cd $HOME\Documents\sound-list-builder`.
3. `node measure_levels.js sounds.js data\levels.json --species data\core_species.json`
   (`--species` limits it to the 180 base-game birds BGA offers, 336 files; leave it out to measure every set.
   Add `--contact <project page or email>` if you want; Wikimedia asks automated tools for one)
   (Wikimedia asks automated tools for a contact; it downloads Wikimedia files one at a time and logs each file)
4. Keep `data\levels.json` and `data\levels_report.txt` (the next run reads `levels.json`).

## Manual adjustments in the v0.6.0 data
- `data/inat_cands.json` includes **Alle alle** (Dovekie) by hand: `["1581007.m4a", 300877159, "cc-by-nc", "eva_pos", 0, 1]`.
  iNaturalist's `/v1/taxa?q=Alle alle` search doesn't return the species. This recording came from an earlier
  run and was checked to be that species.
- Four species lost their only used Commons file when spoken-word files were excluded (Black Vulture,
  Black-necked Grebe, Black-and-yellow Broadbill, Burrowing Owl). They were added to the iNaturalist run
  afterwards.
- Name overrides for iNaturalist (card-list name → iNaturalist name): Picoides borealis → Leuconotopicus
  borealis; Artamus leucoryn (typo in Wingsearch) → Artamus leucorynchus; Pica nuttallii → Pica nuttalli.

## Hand-picked recordings (v0.8.0)
`OVERRIDES` at the top of `build_sounds.py` replaces the automatic pick and backup for 14 base-game birds.
Each replacement was checked on a spectrogram and with the loudness rule:
- **Spotted Owl**: the Wikidata audio file for *Strix occidentalis* is actually a Barred Owl recording.
- **Red-breasted Merganser**: the Commons file has a Common Loon tremolo at 8-10 s.
- **Broad-winged Hawk**: the Commons file's loudest sound is another bird.
- **American White Pelican**: pelicans are nearly silent and the old pick's loudest sound is a songbird; now the
  wingbeats of a flock overhead (same recordist).
- **Too quiet to hear** (playtest "birds that make no sound"): Inca Dove, Red Crossbill, Northern Harrier,
  Painted Bunting, Mississippi Kite, Wilson's Snipe, Franklin's Gull, Prothonotary Warbler, Red-headed
  Woodpecker, Juniper Titmouse. Their old picks were 6-29 dB below the loudness target even at the +20 dB
  boost limit (Inca Dove's peaked around -40 dBFS), or mostly background noise. The replacements are the
  cleanest research-grade iNaturalist recordings of each.
- Still weak, no better open recording found: **Brown Pelican** (adults are nearly silent; the pick is
  mostly wind and surf).

The new files' levels were measured in Chrome with the same `loudness.js` (listed in
`data/levels_added_v080.json`; spot checks against stored levels matched within 0.001). Your
`data/levels.json` doesn't have them yet: the next `measure_levels.js` run measures them as new files.

## Results (v0.6.0)
- 670 of 707 birds covered: 407 from Commons, 263 from iNaturalist; all 170 BGA base-game birds covered.
- 37 birds have no openly licensed recording on either site.

## Lessons from building it
- iNaturalist's observations `taxon_name` filter is fuzzy: it returned a brown bear for *Tyrannus tyrannus*
  and wrong species for about 55 birds. Always resolve the taxon ID first.
- Commons search returns many spoken-word files. 217 were excluded, and 7 had been first picks before the
  filter was added.
- Commons rate-limits bursts ("You are making too many requests"); pace requests and retry.
- Chrome throttles timers in background tabs; use a Web Worker timer for long runs.
