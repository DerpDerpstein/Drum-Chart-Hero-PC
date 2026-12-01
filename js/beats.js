/* Follow the band: some charts (often Rock Band customs of songs recorded without a click) use one fixed
   tempo while the band speeds up and slows down. The notes were placed by ear so they match the audio,
   but the chart's beat grid (and so the metronome) drifts off, by a quarter second or more.
   This finds the band's real beats with a tempo-guided beat tracker (dynamic programming, after Ellis 2007)
   on the drum notes plus the audio's attacks, checks how far the chart's grid strays from them, and if it
   strays, returns a corrected beat list that keeps the chart's bar structure. */
(function (G) {
  'use strict';
  const FPS = 100;

  // attack strength of the audio, FPS frames per second
  function audioOnsets(bufs) {
    const b0 = bufs.find(Boolean); if (!b0) return new Float32Array(0);
    const sr = b0.sampleRate, hop = Math.round(sr / FPS), n = Math.floor(b0.length / hop);
    const E = new Float32Array(n);
    for (const b of bufs) {
      if (!b) continue;
      for (let c = 0; c < b.numberOfChannels; c++) {
        const x = b.getChannelData(c); let prev = 0;
        for (let i = 0; i < n; i++) {
          let s = 0; const end = Math.min(x.length, (i + 1) * hop);
          for (let k = i * hop; k < end; k += 2) { const d = x[k] - prev; prev = x[k]; s += d * d; } // high-passed energy
          E[i] += s;
        }
      }
    }
    const O = new Float32Array(n); let last = Math.log(E[0] + 1e-6);
    for (let i = 1; i < n; i++) { const l = Math.log(E[i] + 1e-6); O[i] = Math.max(0, l - last); last = l; }
    const sorted = Float32Array.from(O).sort(); const p99 = sorted[Math.floor(sorted.length * 0.99)] || 1;
    for (let i = 0; i < n; i++) O[i] = Math.min(2, O[i] / p99);
    return O;
  }

  function track(O, period) { // period[i] = expected beat length (frames) at frame i
    const N = O.length, score = new Float32Array(N), back = new Int32Array(N).fill(-1), alpha = 100;
    for (let t = 0; t < N; t++) {
      const p = period[t], lo = Math.max(0, Math.floor(t - 2 * p)), hi = Math.floor(t - p / 2);
      let best = -Infinity, bk = -1;
      for (let q = lo; q < hi; q++) { const r = Math.log((t - q) / p); const v = score[q] - alpha * r * r; if (v > best) { best = v; bk = q; } }
      score[t] = O[t] + (bk >= 0 ? best : 0); back[t] = bk;
    }
    const tail = Math.max(0, Math.floor(N - period[N - 1] * 1.2)); let end = tail;
    for (let t = tail; t < N; t++) if (score[t] > score[end]) end = t;
    const out = []; for (let t = end; t >= 0; t = back[t]) out.push(t / FPS);
    return out.reverse();
  }

  /* chartBeats: [{time, kind, measure}]; notes: drum notes of one difficulty [{time, lane, kind}]; bufs: decoded audio */
  function analyze(chartBeats, notes, bufs) {
    if (!chartBeats || chartBeats.length < 8 || !notes || notes.length < 16) return { use: 'chart', reason: 'too few beats/notes' };
    const aud = audioOnsets(bufs); const N = aud.length; if (N < FPS * 10) return { use: 'chart', reason: 'too short' };
    // drum notes: kick and snare count most; they are exactly where the charter heard them
    const note = new Float32Array(N); const ks = [];
    for (const n of notes) {
      const i = Math.round(n.time * FPS); if (i < 0 || i >= N) continue;
      const w = (n.lane === -1 || n.lane === 0) ? 1 : 0.5; if (w === 1) ks.push(n.time);
      for (let d = -2; d <= 2; d++) if (i + d >= 0 && i + d < N) note[i + d] += w * [0.25, 0.5, 1, 0.5, 0.25][d + 2];
    }
    const O = new Float32Array(N); for (let i = 0; i < N; i++) O[i] = 0.5 * aud[i] + note[i];
    // expected beat length from the chart's tempo map
    const cb = chartBeats.map((b) => b.time); const period = new Float32Array(N); let j = 0;
    for (let i = 0; i < N; i++) {
      const t = i / FPS; while (j < cb.length - 2 && cb[j + 1] <= t) j++;
      period[i] = Math.max(0.2, Math.min(2, cb[Math.min(j + 1, cb.length - 1)] - cb[j] || 0.5)) * FPS;
    }
    const bt = track(O, period);
    // position of each tracked beat on the chart's grid, unwrapped so a slow drift stays continuous
    const pos = (t) => { let lo = 0, hi = cb.length - 1; if (t <= cb[0]) return (t - cb[0]) / (cb[1] - cb[0]); if (t >= cb[hi]) return hi + (t - cb[hi]) / (cb[hi] - cb[hi - 1]);
      while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cb[m] <= t) lo = m; else hi = m; } return lo + (t - cb[lo]) / (cb[hi] - cb[lo]); };
    const phi = []; let prev = null;
    for (const t of bt) { const p = pos(t); let f = p - Math.round(p); if (prev != null) { while (f - prev > 0.5) f -= 1; while (f - prev < -0.5) f += 1; } phi.push(f); prev = f; }
    // judge only where the drummer plays (the intro may have no drums)
    const ksSorted = ks.slice().sort((a, b) => a - b); let ki = 0;
    const drummed = bt.map((t) => { while (ki < ksSorted.length && ksSorted[ki] < t - 1.2) ki++; return ki < ksSorted.length && ksSorted[ki] <= t + 1.2; });
    const dIdx = phi.map((_, i) => i).filter((i) => drummed[i]); if (dIdx.length < 8) return { use: 'chart', reason: 'not enough drumming' };
    const med = dIdx.map((i) => phi[i]).sort((a, b) => a - b)[dIdx.length >> 1]; const shift = Math.round(med);
    for (let i = 0; i < phi.length; i++) phi[i] -= shift;
    const msAt = (i) => Math.abs(phi[i]) * (period[Math.min(N - 1, Math.round(bt[i] * FPS))] / FPS) * 1000;
    const errs = dIdx.map(msAt).sort((a, b) => a - b);
    const p90 = errs[Math.floor(errs.length * 0.9)], max = errs[errs.length - 1];
    if (p90 < 35) return { use: 'chart', driftMs: Math.round(p90), maxMs: Math.round(max) };
    // build the corrected beat list: snap to a kick/snare hit when one is right there, keep the chart's bar numbers
    const beats = []; let used = -1; let k2 = 0;
    for (let i = 0; i < bt.length; i++) {
      let t = bt[i];
      while (k2 < ksSorted.length && ksSorted[k2] < t - 0.045) k2++;
      if (k2 < ksSorted.length && Math.abs(ksSorted[k2] - t) <= 0.045) t = ksSorted[k2];
      const idx = Math.round(pos(bt[i]) - phi[i]);
      const src = chartBeats[Math.max(0, Math.min(chartBeats.length - 1, idx))];
      const fresh = idx !== used; used = idx;
      beats.push({ time: t, kind: fresh && src && src.kind === 'measure' ? 'measure' : 'beat', measure: src ? src.measure : 0 });
    }
    // keep it strictly increasing
    for (let i = 1; i < beats.length; i++) if (beats[i].time <= beats[i - 1].time) beats[i].time = beats[i - 1].time + 0.05;
    return { use: 'band', beats, driftMs: Math.round(p90), maxMs: Math.round(max) };
  }

  G.DHBeats = { analyze };
})(typeof window !== 'undefined' ? window : globalThis);
