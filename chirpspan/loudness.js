// The volume-evening rule, shared by offscreen.js (for clips without stored levels) and the
// sound-list builder's measure_levels.js (which stores levels for the built-in clips in sounds.js).
// Keep the builder's copy identical to this file.
//
// One fixed gain per clip, chosen so the loud parts of the clip land near TARGET_RMS (about -18 dBFS),
// but never so much that the clip's highest peak goes over PEAK_TARGET (-1 dBFS), and never more than
// MAX_GAIN. No limiter, compressor or soft clipping, so each call keeps its own dynamic range.
(function (root) {
  const L = {
    TARGET_RMS: 0.12,   // about -18 dBFS for the loud parts of a clip
    PEAK_TARGET: 0.89,  // -1 dBFS: highest sample after gain stays below this (margin for decoder differences)
    MAX_GAIN: 10,       // +20 dB at most
    MIN_GAIN: 0.1,      // -20 dB at most
    CLIP_S: 12,         // clip length the stored "g" levels are measured for (the popup's default)
    FADE_S: 0.8,        // fade-out after the clip length; counted in the peak check
    WIN_S: 0.05,        // 50 ms analysis windows
    SAMPLE_RATE: 32000, // offscreen.js decodes at this rate; the builder decodes at the same rate

    // channels: array of Float32Array (one per channel), all the same length.
    // clipSeconds: how much plays after the start point (0 = the whole recording).
    // Returns { start, gain, gainFull, duration, loud, peak, peakFull }:
    //   start     seconds of quiet lead-in to skip
    //   gain      gain for a clip of clipSeconds (+ fade) from start
    //   gainFull  gain that is safe for playing everything from start to the end
    analyze(channels, sampleRate, clipSeconds = L.CLIP_S) {
      const ch = channels.length, n = ch ? channels[0].length : 0;
      const win = Math.max(1, Math.round(sampleRate * L.WIN_S));
      const nWin = Math.max(1, Math.ceil(n / win));
      const rms = new Float32Array(nWin), peak = new Float32Array(nWin);
      for (let w = 0; w < nWin; w++) {
        let sum = 0, pk = 0;
        const a = w * win, b = Math.min(n, a + win);
        for (let i = a; i < b; i++) {
          let v = 0;
          for (let c = 0; c < ch; c++) {
            const x = channels[c][i];
            v += x;
            const ax = x < 0 ? -x : x; if (ax > pk) pk = ax;   // peak per channel (what can actually clip)
          }
          v /= ch;
          sum += v * v;
        }
        rms[w] = Math.sqrt(sum / Math.max(1, b - a));
        peak[w] = pk;
      }
      const pct = (arr, p) => {
        if (!arr.length) return 0;
        const s = Float32Array.from(arr).sort();
        return s[Math.min(s.length - 1, Math.floor(p * s.length))];
      };
      const max = (arr, a, b) => { let m = 0; for (let i = a; i < b; i++) if (arr[i] > m) m = arr[i]; return m; };

      // Skip quiet lead-in: start just before the first window that reaches a quarter of the loud level.
      const loudAll = pct(rms, 0.95);
      let startWin = 0;
      if (loudAll > 1e-4) {
        const thr = loudAll * 0.25;
        while (startWin < nWin && rms[startWin] < thr) startWin++;
        startWin = Math.max(0, startWin - 3);                 // keep 150 ms of run-up
        if (startWin >= nWin - 20) startWin = 0;               // nothing loud enough: play from the start
      }
      const duration = n / sampleRate;
      const start = (startWin * win) / sampleRate;
      const winsFor = s => Math.ceil((s * sampleRate) / win);
      const loudEnd = clipSeconds > 0 ? Math.min(nWin, startWin + winsFor(clipSeconds)) : nWin;
      const peakEnd = clipSeconds > 0 ? Math.min(nWin, startWin + winsFor(clipSeconds + L.FADE_S)) : nWin;

      const loud = pct(rms.subarray(startWin, loudEnd), 0.95);
      const pk = max(peak, startWin, peakEnd);
      const pkFull = max(peak, startWin, nWin);
      const pick = p => {
        let g = loud > 1e-5 ? L.TARGET_RMS / loud : 1;
        g = Math.min(L.MAX_GAIN, Math.max(L.MIN_GAIN, g));
        if (p > 0) g = Math.min(g, L.PEAK_TARGET / p);
        return g;
      };
      return { start, gain: pick(pk), gainFull: pick(pkFull), duration, loud, peak: pk, peakFull: pkFull };
    }
  };
  if (typeof module === 'object' && module.exports) module.exports = L;
  else root.ChirpLoudness = L;
})(globalThis);
