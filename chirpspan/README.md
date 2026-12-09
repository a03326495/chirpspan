# ChirpSpan (Chrome extension)

Plays a bird's call when someone plays that bird in Wingspan on Board Game Arena (BGA).
It runs on its own: it reads the BGA game log in your browser and plays a public recording.
**No account or API key needed.**

## Install
See **INSTALL.txt**. Short version: unzip, go to `chrome://extensions`, turn on **Developer mode**
(and leave it on), click **Load unpacked**, and select the `chirpspan` folder.

## How it works
- **Detection** (`content.js`): watches BGA's game log for lines like
  `Leonash plays Forster's Tern in Wetland, paying …` (or "plays <bird>" with no habitat). This wording
  and the log structure were checked against a real BGA Wingspan replay (November 2026). Bird names are
  matched ignoring capitals, apostrophes and hyphen-vs-space, because BGA writes a few differently from
  the card list (e.g. "Eastern Screech Owl" for Eastern Screech-Owl). Draws, tucks, power activations
  ("Killdeer: … draws …") and chat messages are ignored. Log lines already on the page when it
  loads don't play, and neither do bursts that look like BGA redrawing history (a replay jump or
  reconnect): more than 6 lines at once that include more than 2 bird plays, or more than 30 lines.
  A single turn can add many lines at once, but plays at most 2 birds, so those still play.
  It also works in BGA replays, which run inside an iframe. On BGA pages that aren't a Wingspan game it
  stays idle: it only loads the bird list and starts watching once it finds a Wingspan game log, and then
  it watches only the log (`#logs`), not the whole page.
- **Recordings** (`sounds.js`): a built-in table covering 670 of the 707 Wingspan birds, including all 170
  base-game birds on BGA (plus expansions and promos). For each bird it picks the **most popular** recording:
  - If Wikimedia Commons has a recording of the bird that's used on any wiki page (Wikipedia articles etc.),
    the one used on the most pages (407 birds). Bald Eagle's, for example, is used on 59 pages.
  - Otherwise, the sound from the most-favorited iNaturalist observation of that exact species (263 birds).
    Only Creative Commons-licensed sounds are used.
  - Each bird also has a backup recording in case the first fails to load.
  - 14 base-game birds use hand-picked recordings instead (v0.8.0): a mislabeled file (Spotted Owl),
    recordings with another bird louder than the right one (Red-breasted Merganser, Broad-winged Hawk,
    American White Pelican), and 10 recordings too quiet to hear in a game. See the sound-list builder's README.
  - Spoken-word files (pronunciations, Spoken Wikipedia articles) are excluded. Every file in the table was
    checked to load (November 2026).
- **Fallbacks** (`background.js`): if a bird has no built-in recording, or its file fails to load,
  the extension looks it up live on iNaturalist (no key) by exact taxon ID.
  The live lookup also picks the most-favorited sound.
- **Only my birds** (popup option, off by default): plays calls only for birds you play. ChirpSpan finds out
  which player you are from BGA itself (`page_player.js`, a tiny script that runs in the page, reads BGA's
  player id and name and leaves them on the page for `content.js`), so there's no name to type in. When
  you're watching a game you aren't in, or it can't tell who you are, calls play for everyone and the
  panel says so.
- **Playback** (`offscreen.js`): one clip at a time, up to 3 queued, eased out over 1.2 s at the max length
  (12 s by default; 0 plays the full recording).
- **Volume normalization** (on by default; popup checkbox **Even out volume between recordings**): each clip
  gets one fixed gain that brings its loud parts to about −18 dBFS, limited so the clip's highest peak stays
  below −1 dBFS, and never more than +20 dB of boost (or −20 dB of cut). There's no limiter, compressor or
  soft clipping, so each call keeps its own dynamic range. Quiet lead-in at the start of a recording is
  skipped. The rule lives in `loudness.js`.
  - Built-in clips: the gain and start point are measured ahead of time by the sound-list builder and
    stored in `sounds.js`, so the clip streams straight from its site, starting at that point, without
    downloading the whole file.
  - Clips without stored levels (live iNaturalist lookups, or a file the builder couldn't measure) are
    downloaded and measured in the browser, but only if the file is under about 4 MB. Larger files play
    without normalization, and the panel says so.
  If a file can't be downloaded or decoded, it plays without normalization and the panel says so.
  A clip that never loads is skipped after 60 s.
## Log panel on the BGA page
A small box in the bottom-right corner of the game page shows what the extension is doing (drag its header to move it; it remembers where you put it):
- `Watching for birds being played` once it finds the game log (if this never appears, it isn't seeing the log).
- ℹ `Bird not recognized, no call played: "…"` if a play line names a bird that isn't in the card list.
- ℹ a warning if BGA is showing the game in a language other than English (no calls can play then).
- A line for each call played, e.g. `▶ Bald Eagle — Wikimedia Commons · National Park Service · +4 dB`
  (the last part is that clip's volume adjustment, plus how much quiet lead-in was skipped, if any;
  "no boost" means the file's site didn't allow the browser to boost it, so it plays at normal volume).
- ℹ notices (yellow): no recording exists for a bird, a built-in file failed and it's trying iNaturalist, or a call was skipped because 3 were already waiting.
- ⚠ errors (red): lookups that failed (network or site errors), playback that failed or timed out, or the extension being reloaded (refresh the page).

Click the title bar to collapse it (a red counter shows new problems while it's collapsed). 🗑 clears it; ✕ hides it until the next page load.
In the popup, **Log panel on the BGA page** sets it to show everything, only problems, or nothing.

## About
The popup's **About** section shows the version and credits the playtesters (BGA): Jason K87,
Hiddennessie, knuckes21 and loadedgoat.

## License
ChirpSpan is licensed under the GNU GPL v3 (see LICENSE.txt), the same license as the Wingsearch
bird list it uses. Recordings aren't included; they're streamed from Wikimedia Commons and
iNaturalist under their own licenses, many non-commercial. See CREDITS.md for details.

## Limits
- English BGA only: detection matches the English log wording and English bird names. The panel warns
  you if the page is in another language.
- 37 birds (all from expansions or promos) have no openly licensed recording on Wikimedia or iNaturalist,
  e.g. Smew, Tufted Puffin, King Vulture, Philippine Eagle. They stay silent, and the panel shows
  "No recording available for …".
- Desktop browsers only; extensions don't run on phones.

## Troubleshooting
Turn on **Debug logging** in the popup, open DevTools (F12) → Console on the game tab, and play a turn.
Every log line the extension sees is printed as `bird: …` (played), `no bird play: …` (ignored)
or `unrecognized bird: …`.
If BGA changes its wording, edit `playRe` in `content.js`, reload the extension in
`chrome://extensions`, then refresh the BGA tab.

## Reporting bugs
Open an issue at https://github.com/a03326495/chirpspan/issues (a free GitHub account is needed).
Say which bird and what happened, and paste the panel or console message if there is one.
