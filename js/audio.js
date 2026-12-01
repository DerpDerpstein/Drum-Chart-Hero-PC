/* Audio: decode stems into two buses (drums / everything else), play with a drum-volume blend,
   and provide a smoothed, output-latency-compensated song clock. */
(function (G) {
  'use strict';
  const SR = 48000;
  const AUDIO_EXT = /\.(opus|ogg|mp3|wav|flac|m4a|aac)$/i;

  function classifyStem(name) {
    const base = name.toLowerCase().replace(AUDIO_EXT, '');
    if (!AUDIO_EXT.test(name)) return null;
    if (/^preview/.test(base) || /^crowd/.test(base)) return null;
    if (/^drums?(_\d+)?$/.test(base)) return 'drums';
    if (/^(song|guitar|bass|rhythm|keys|vocals?(_\d+)?|backing|harmony|other)$/.test(base)) return 'rest';
    return null;
  }

  class AudioEngine {
    constructor() {
      this.ctx = null; this.drumsBuf = null; this.restBuf = null;
      this.sources = []; this.playing = false; this.startCtx = 0; this.startPos = 0;
      this.drumVol = 1; this.masterVol = 1; this.calibMs = 0; this.duration = 0;
      this._smooth = null;
      // second "backing" output: everything except drums, no metronome, no voice
      this.bk = { mode: 'off', pair: 4, deviceId: '', vol: 1, offsetMs: 0 };
      this.notes = []; // diagnostic messages for the app's audio log
      this.bkSrc = null; this.bkStatus = '';
    }
    ensureCtx() {
      if (!this.ctx) {
        this.ctx = new (G.AudioContext || G.webkitAudioContext)({ sampleRate: SR, latencyHint: this.latencyHint || 'playback' });
        // overall volume -> soft limiter (zero-latency waveshaper) -> speakers. Lets volume go above 100% without harsh clipping.
        this.master = this.ctx.createGain(); this.master.gain.value = this.masterVol;
        const pre = this.ctx.createGain(); pre.gain.value = 0.5; // curve below spans input -2..+2
        const lim = this.ctx.createWaveShaper(); lim.oversample = 'none';
        const n = 4097, curve = new Float32Array(n);
        for (let i = 0; i < n; i++) {
          const x = (i / (n - 1)) * 4 - 2, a = Math.abs(x);
          curve[i] = Math.sign(x) * (a <= 0.8 ? a : 0.8 + 0.2 * Math.tanh((a - 0.8) / 0.2));
        }
        lim.curve = curve; this.limiter = lim;
        this.master.connect(pre); pre.connect(lim); lim.connect(this.ctx.destination);
        this.drumGain = this.ctx.createGain(); this.drumGain.connect(this.master);
        this.restGain = this.ctx.createGain(); this.restGain.connect(this.master);
        this._watch(this.ctx, 'main');
      }
      return this.ctx;
    }

    /* ---- self-healing output ----
       If the sound device hiccups (USB dropout, Windows switching devices), Chrome may keep the
       audio context "running" into a silent placeholder output, or stall it. Detect that and
       rebuild everything on a fresh context. */
    _watch(ctx, which) {
      const flag = (why) => { if (ctx === this.ctx || ctx === this.ctx2) this._trouble = this._trouble || `${which} output ${why}`; };
      try { ctx.addEventListener('error', () => flag('error')); } catch (e) { /* older Chrome */ }
      ctx.onstatechange = () => { if (this.playing && ctx.state !== 'running' && ctx.state !== 'closed') ctx.resume().catch(() => {}); };
    }
    describe() {
      const c = this.ctx; if (!c) return 'no audio yet';
      const ms = (v) => Math.round((v || 0) * 1000);
      return `buffer ${this.latencyHint || 'playback'}, ${c.sampleRate} Hz, latency ${ms(c.baseLatency)}+${ms(c.outputLatency)} ms, ${c.destination.channelCount}/${c.destination.maxChannelCount} ch`
        + (this.ctx2 ? `, backing ctx ${this.ctx2.state}` : '');
    }
    /* call ~every 500 ms while playing; returns a reason string when the output needs rebuilding */
    health() {
      if (!this.playing || !this.ctx) { this._hc = null; this._trouble = null; return ''; }
      if (this._trouble) { const r = this._trouble; this._trouble = null; this._hc = null; return r; }
      const now = performance.now();
      const outT = (c) => { const ts = c && c.getOutputTimestamp ? c.getOutputTimestamp() : null; return ts && ts.contextTime > 0 ? ts.contextTime : null; };
      const snap = () => ({ at: now, t1: this.ctx.currentTime, t2: this.ctx2 ? this.ctx2.currentTime : 0, s1: this.ctx.state, o1: outT(this.ctx), o2: outT(this.ctx2) });
      if (!this._hc) { this._hc = snap(); return ''; }
      if (now - this._hc.at < 1500) return '';
      const prev = this._hc; this._hc = snap(); const cur = this._hc;
      const span = (now - prev.at) / 1000;
      this._stats();
      if (this.ctx.state !== 'running') { this.ctx.resume().catch(() => {}); if (prev.s1 !== 'running') return 'main output ' + this.ctx.state; return ''; }
      if (this.ctx.currentTime - prev.t1 < span * 0.5) return 'main output stalled';
      // the moment audio actually reaches the device stopped moving: the sound device isn't taking audio
      if (prev.o1 != null && cur.o1 != null && cur.o1 - prev.o1 < span * 0.5) return 'main device stopped taking audio';
      if (this.bk.mode === 'device' && this.bkSrc && prev.o2 != null && cur.o2 != null && cur.o2 - prev.o2 < span * 0.5) return 'backing device stopped taking audio';
      if (this.ctx2 && this.bk.mode === 'device' && this.bkSrc && this.ctx2.currentTime - prev.t2 < span * 0.5) return 'backing output stalled';
      return '';
    }
    /* Chrome's own glitch counters (where available): log when it had to fill gaps with silence */
    _stats() {
      const st = this.ctx && (this.ctx.playbackStats || this.ctx.playoutStats); if (!st) return;
      const snap = {}; for (const k in st) { const v = st[k]; if (typeof v === 'number' && /fallback|underrun|glitch/i.test(k)) snap[k] = v; }
      const prev = this._stat; this._stat = snap; if (!prev) return;
      const grew = Object.keys(snap).filter((k) => snap[k] > (prev[k] || 0));
      if (grew.length) this.notes.push('Chrome audio glitch: ' + grew.map((k) => `${k} +${+(snap[k] - (prev[k] || 0)).toFixed(3)}`).join(', '));
    }
    /* throw away the audio contexts and start fresh (decoded songs are kept). Returns where to resume. */
    async rebuild() {
      const was = this.playing; const pos = was ? this.rawTime() : this.startPos;
      this.stop(); this.playing = false;
      const old = [this.ctx, this.ctx2]; this.ctx = null; this.ctx2 = null;
      this.master = this.limiter = this.drumGain = this.restGain = this.metroGain = null;
      this.bkGain = this.bkMerger = this.bkGain2 = null; this._clickBufs = null; this._hc = null; this._trouble = null; this._stat = null;
      for (const c of old) if (c) { try { await c.close(); } catch (e) { /* */ } }
      this.ensureCtx(); this.rebuilds = (this.rebuilds || 0) + 1;
      return { was, pos };
    }

    /* files: [{name, file(File|Blob)}]; onProgress(text) */
    async load(files, onProgress) {
      this.stop();
      const ctx = this.ensureCtx();
      const stems = files.map((f) => ({ ...f, bus: f.mogg ? 'mogg' : classifyStem(f.name) })).filter((f) => f.bus);
      let drums = null, rest = null; const names = [];
      const grow = (buf, len) => {
        if (buf && buf.length >= len) return buf;
        const nb = ctx.createBuffer(2, len, ctx.sampleRate);
        if (buf) for (let c = 0; c < 2; c++) nb.copyToChannel(buf.getChannelData(c), c);
        return nb;
      };
      let i = 0;
      for (const s of stems) {
        onProgress && onProgress(`Decoding ${s.name} (${++i}/${stems.length})`);
        let buf;
        try { buf = await ctx.decodeAudioData(await s.file.arrayBuffer()); }
        catch (e) { console.warn('Could not decode', s.name, e); continue; }
        names.push(s.name);
        if (s.bus === 'mogg') { // Rock Band multitrack: route each channel by the song's channel map
          const r = mixMogg(ctx, buf, s.mogg);
          if (r.drums) drums = addInto(grow(drums, buf.length), r.drums);
          rest = addInto(grow(rest, buf.length), r.rest);
          continue;
        }
        let tgt;
        if (s.bus === 'drums') tgt = drums = grow(drums, buf.length); else tgt = rest = grow(rest, buf.length);
        for (let c = 0; c < 2; c++) {
          const src = buf.getChannelData(Math.min(c, buf.numberOfChannels - 1)); const dst = tgt.getChannelData(c);
          for (let k = 0; k < src.length; k++) dst[k] += src[k];
        }
      }
      const len = Math.max(drums ? drums.length : 0, rest ? rest.length : 0, 1);
      rest = grow(rest, len); if (drums) drums = grow(drums, len);
      this.drumsBuf = drums; this.restBuf = rest; this.duration = len / ctx.sampleRate;
      this.stemNames = names;
      return { hasDrumStem: !!drums, duration: this.duration, stems: this.stemNames };
    }
    get hasDrumStem() { return !!this.drumsBuf; }

    setDrumVolume(v) { this.drumVol = v; if (this.drumGain) this.drumGain.gain.setTargetAtTime(v, this.ctx.currentTime, 0.015); }
    setMasterVolume(v) { this.masterVol = v; if (this.master) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.015); }

    play(pos) {
      const ctx = this.ensureCtx(); if (ctx.state === 'suspended') ctx.resume();
      this.stop(true);
      const when = ctx.currentTime + 0.06;
      this.startCtx = when; this.startPos = pos; this.playing = true; this._smooth = null;
      const startAt = pos < 0 ? when - pos : when; const offs = Math.max(0, pos);
      this.drumGain.gain.value = this.drumVol; this.master.gain.value = this.masterVol;
      for (const [buf, bus] of [[this.restBuf, this.restGain], [this.drumsBuf, this.drumGain]]) {
        if (!buf || offs >= buf.duration) continue;
        const s = ctx.createBufferSource(); s.buffer = buf; s.connect(bus); s.start(startAt, offs);
        this.sources.push(s);
      }
      this._startBacking(when, pos);
    }
    stop(keepState) {
      for (const s of this.sources) { try { s.stop(); } catch (e) { /* */ } s.disconnect(); }
      this.sources = []; this.stopClicks(); this._stopBacking();
      if (!keepState) this.playing = false;
    }
    pause() { const t = this.rawTime(); this.stop(); this.startPos = t; return t; }

    /* song time of the sample being HEARD right now (reported output latency removed) */
    rawTime() {
      if (!this.playing) return this.startPos;
      const ctx = this.ctx; let ct;
      if (ctx.getOutputTimestamp) {
        const ts = ctx.getOutputTimestamp();
        if (ts && ts.performanceTime > 0 && ts.contextTime > 0) ct = ts.contextTime + (performance.now() - ts.performanceTime) / 1000;
      }
      if (ct == null) ct = ctx.currentTime - (ctx.outputLatency || 0) - (ctx.baseLatency || 0);
      return ct - this.startCtx + this.startPos;
    }
    /* smoothed clock for animation, with user calibration applied */
    time() {
      const raw = this.rawTime() - this.calibMs / 1000;
      if (!this.playing) { this._smooth = null; return raw; }
      const now = performance.now();
      if (!this._smooth) { this._smooth = { t: raw, at: now }; return raw; }
      let pred = this._smooth.t + (now - this._smooth.at) / 1000;
      const err = raw - pred;
      if (Math.abs(err) > 0.04) pred = raw; else pred += err * 0.08;
      this._smooth = { t: pred, at: now };
      return pred;
    }

    /* ================= OUTPUTS =================
       Main output = what you hear now (song + drums at your level + metronome).
       Backing output = the song with NO drums, NO metronome, NO voice, kept in sync, for recording covers.
       mode 'channels': extra channels of the main output device (e.g. rear jack of a 5.1/7.1 card) — sample-exact.
       mode 'device'  : a different output device; a second audio context is lined up through the
                        output timestamps and gently steered (inaudible ±0.1% speed) to stay in sync. */
    async setMainSink(id) {
      const ctx = this.ensureCtx();
      if (ctx.setSinkId && (ctx.sinkId || '') !== (id || '')) await ctx.setSinkId(id || '');
      this._routeBacking();
    }
    maxChannels() { return this.ensureCtx().destination.maxChannelCount || 2; }
    async setBacking(cfg) {
      const was = this.playing ? this.rawTime() : null;
      Object.assign(this.bk, cfg);
      if (this.bk.mode === 'device') {
        if (!this.ctx2) { this.ctx2 = new (G.AudioContext || G.webkitAudioContext)({ sampleRate: SR, latencyHint: this.latencyHint || 'playback' }); this._watch(this.ctx2, 'backing'); }
        if (this.ctx2.setSinkId && (this.ctx2.sinkId || '') !== (this.bk.deviceId || '')) await this.ctx2.setSinkId(this.bk.deviceId || '');
        if (this.ctx2.state === 'suspended') this.ctx2.resume().catch(() => {});
      } else if (this.ctx2) { this.ctx2.close().catch(() => {}); this.ctx2 = null; this.bkGain2 = null; }
      this._routeBacking();
      if (was != null) this.play(was); // re-line everything up
    }
    setBackingVolume(v) {
      this.bk.vol = v;
      for (const g of [this.bkGain, this.bkGain2]) if (g) g.gain.setTargetAtTime(v, g.context.currentTime, 0.015);
    }
    _routeBacking() {
      const ctx = this.ensureCtx(), dest = ctx.destination, bk = this.bk;
      if (this.bkGain) { this.bkGain.disconnect(); this.bkGain = null; }
      if (this.bkMerger) { this.bkMerger.disconnect(); this.bkMerger = null; }
      if (bk.mode === 'channels') {
        const n = Math.min(dest.maxChannelCount, Math.max(bk.pair + 2, 2));
        if (bk.pair + 2 > dest.maxChannelCount) { this.bkStatus = `This output only has ${dest.maxChannelCount} channels`; dest.channelCount = 2; return; }
        dest.channelCount = n; dest.channelCountMode = 'explicit'; dest.channelInterpretation = 'discrete';
        const r = buildPairRouting(ctx, dest, bk.pair, n); this.bkGain = r.gain; this.bkMerger = r.merger;
        this.bkGain.gain.value = bk.vol; this.bkStatus = '';
      } else {
        dest.channelCount = 2; dest.channelInterpretation = 'speakers';
        if (bk.mode === 'device' && this.ctx2) {
          if (!this.bkGain2) { this.bkGain2 = this.ctx2.createGain(); this.bkGain2.connect(this.ctx2.destination); }
          this.bkGain2.gain.value = bk.vol;
        }
        this.bkStatus = '';
      }
    }
    _stopBacking() {
      if (this.bkSrc) { try { this.bkSrc.stop(); } catch (e) { /* */ } this.bkSrc.disconnect(); this.bkSrc = null; }
      clearInterval(this._driftT); this._driftT = 0;
    }
    /* when = main-context time at which song position `pos` plays */
    _startBacking(when, pos) {
      this._stopBacking();
      const bk = this.bk; if (bk.mode === 'off' || !this.restBuf) return;
      // no separate drum track: send the clean full mix instead (still no metronome or voice)
      this.bkFull = !this.drumsBuf;
      const tag = this.bkFull ? ' · full mix (no drum stem)' : '';
      if (bk.mode === 'channels') {
        if (!this.bkGain) return;
        const s = this.ctx.createBufferSource(); s.buffer = this.restBuf; s.connect(this.bkGain);
        s.start(pos < 0 ? when - pos : when, Math.max(0, pos)); this.bkSrc = s; this.bkStatus = 'Backing: in sync (same device)' + tag;
        return;
      }
      const c2 = this.ctx2; if (!c2 || !this.bkGain2) return;
      if (c2.state === 'suspended') c2.resume().catch(() => {});
      // same moment in real (heard) time on both devices, plus the user's fine-tune
      let w2 = perfToCtx(c2, ctxToPerf(this.ctx, when) + bk.offsetMs); let p = pos;
      const minT = c2.currentTime + 0.03; if (w2 < minT) { p += minT - w2; w2 = minT; }
      this._bkBegin(w2, p);
      this._bkErr = null;
      this._driftT = setInterval(() => this._driftTick(), 400);
    }
    _bkBegin(w2, p) {
      const c2 = this.ctx2; if (this.bkSrc) { try { this.bkSrc.stop(); } catch (e) { /* */ } this.bkSrc.disconnect(); }
      const s = c2.createBufferSource(); s.buffer = this.restBuf; s.connect(this.bkGain2);
      s.start(p < 0 ? w2 - p : w2, Math.max(0, p));
      this.bkSrc = s; this.bkAnchor = { t: w2, p }; this.bkRate = 1;
    }
    /* compare what the two devices are playing at the same real moment; steer the backing speed a hair */
    _driftTick() {
      if (!this.playing || !this.bkSrc || !this.ctx2) return;
      const P = performance.now(), c2 = this.ctx2;
      const pos1 = perfToCtx(this.ctx, P) - this.startCtx + this.startPos;
      const pos2 = this.bkAnchor.p + (perfToCtx(c2, P) - this.bkAnchor.t) * this.bkRate;
      const err = pos2 - (pos1 - this.bk.offsetMs / 1000); // + = backing is ahead
      if (!isFinite(err)) return;
      this._bkErr = this._bkErr == null ? err : this._bkErr * 0.75 + err * 0.25;
      this.bkLastErrMs = this._bkErr * 1000;
      if (pos1 < 0.2) return; // still in the count-in
      if (Math.abs(this._bkErr) > 0.06) { // way off (device hiccup): line it up again
        const w2 = c2.currentTime + 0.05; const Q = ctxToPerf(c2, w2); // real time that start will be heard
        const p = perfToCtx(this.ctx, Q) - this.startCtx + this.startPos - this.bk.offsetMs / 1000;
        this._bkBegin(w2, p); this._bkErr = null; this.bkResyncs = (this.bkResyncs || 0) + 1; return;
      }
      const rate = 1 - Math.max(-0.001, Math.min(0.001, this._bkErr * 0.5));
      const now = c2.currentTime;
      this.bkAnchor = { t: now, p: this.bkAnchor.p + (now - this.bkAnchor.t) * this.bkRate };
      this.bkRate = rate; this.bkSrc.playbackRate.setValueAtTime(rate, now);
      this.bkStatus = `Backing: in sync (${Math.abs(this.bkLastErrMs) < 1 ? '<1' : Math.round(Math.abs(this.bkLastErrMs))} ms)` + (this.bkFull ? ' · full mix (no drum stem)' : '');
    }

    /* ---- metronome ---- */
    setMetronomeVolume(v) {
      this.metroVol = v; const ctx = this.ensureCtx();
      if (!this.metroGain) { this.metroGain = ctx.createGain(); this.metroGain.connect(this.master); this.metroGain.gain.value = v; }
      else this.metroGain.gain.setTargetAtTime(v, ctx.currentTime, 0.015);
    }
    /* schedule one click at AudioContext time `when` */
    click(when, accent) {
      const ctx = this.ensureCtx();
      if (!this.metroGain) this.setMetronomeVolume(this.metroVol != null ? this.metroVol : 0.7);
      this._clickBufs = this._clickBufs || { a: this.clickBuffer(true), b: this.clickBuffer(false) };
      const s = ctx.createBufferSource(); s.buffer = accent ? this._clickBufs.a : this._clickBufs.b;
      s.connect(this.metroGain); s.start(Math.max(when, ctx.currentTime));
      this.clicks = (this.clicks || []).filter((c) => c.end > ctx.currentTime);
      this.clicks.push({ s, end: when + 0.1 });
    }
    stopClicks() {
      for (const c of this.clicks || []) { try { c.s.stop(); } catch (e) { /* */ } c.s.disconnect(); }
      this.clicks = [];
    }
    /* AudioContext time at which song position `pos` (seconds) is played */
    ctxTimeOf(pos) { return this.startCtx + (pos - this.startPos); }

    /* Click sample for the metronome */
    clickBuffer(accent) {
      const ctx = this.ensureCtx(); const n = Math.round(ctx.sampleRate * 0.05);
      const b = ctx.createBuffer(1, n, ctx.sampleRate); const d = b.getChannelData(0);
      const f = accent ? 2000 : 1300;
      for (let i = 0; i < n; i++) { const tt = i / ctx.sampleRate; d[i] = Math.sin(2 * Math.PI * f * tt) * Math.exp(-tt * 90) * 0.9; }
      return b;
    }

    /* Planar mix for export: returns [L, R] Float32Arrays at SR, with preroll silence.
       clicks (optional): [{time (song seconds), acc}] mixed in at clickVol — the metronome as heard. */
    renderMix(drumVol, preroll, endPad, clicks, clickVol) {
      const len = this.restBuf.length; const pre = Math.round(preroll * SR); const post = Math.round((endPad || 0) * SR);
      const N = pre + len + post;
      const out = [new Float32Array(N), new Float32Array(N)];
      for (let c = 0; c < 2; c++) {
        const r = this.restBuf.getChannelData(c); const d = this.drumsBuf ? this.drumsBuf.getChannelData(c) : null;
        const o = out[c];
        for (let i = 0; i < len; i++) o[pre + i] = r[i] + (d ? d[i] * drumVol : 0);
      }
      if (clicks && clicks.length && clickVol > 0) {
        const cb = { a: this.clickBuffer(true).getChannelData(0), b: this.clickBuffer(false).getChannelData(0) };
        for (const k of clicks) {
          const at = Math.round((k.time + preroll) * SR); const src = k.acc ? cb.a : cb.b;
          if (at < 0 || at >= N) continue;
          for (let i = 0; i < src.length && at + i < N; i++) { const v = src[i] * clickVol; out[0][at + i] += v; out[1][at + i] += v; }
        }
      }
      for (const o of out) for (let i = 0; i < N; i++) { const v = o[i]; if (v > 1) o[i] = 1; else if (v < -1) o[i] = -1; }
      return out;
    }
  }

  function addInto(tgt, src) { for (let c = 0; c < 2; c++) { const d = tgt.getChannelData(c), x = src[c]; for (let k = 0; k < x.length; k++) d[k] += x[k]; } return tgt; }
  /* Rock Band MOGG: channels are listed per instrument in songs.dta (tracks), with pans (-1..1) and vols (dB).
     Drum channels go to the drum bus, everything else except crowd to the rest. If the drum channels are
     silent (many customs put the whole song on the last pair), there is no separate drum track. */
  function mixMogg(ctx, buf, m) {
    const n = buf.numberOfChannels, len = buf.length;
    const drumCh = new Set((m.tracks.drum || []).filter((c) => c < n));
    const crowd = new Set((m.crowd || []).filter((c) => c < n));
    const peak = (c) => { const d = buf.getChannelData(c); let p = 0; for (let k = 0; k < d.length; k += 61) { const v = Math.abs(d[k]); if (v > p) p = v; } return p; };
    const drumsHeard = [...drumCh].some((c) => peak(c) > 0.003);
    // full-mix customs often put the stereo song on two channels labelled as some instrument, centred: make it stereo again
    const audible = []; for (let c = 0; c < n; c++) if (!crowd.has(c) && peak(c) > 0.003) audible.push(c);
    const pans = m.pans.slice();
    if (!drumsHeard && audible.length === 2 && audible[1] === audible[0] + 1 && !(+pans[audible[0]]) && !(+pans[audible[1]])) { pans[audible[0]] = -1; pans[audible[1]] = 1; }
    const mk = () => [new Float32Array(len), new Float32Array(len)];
    const D = mk(), Rr = mk();
    for (let c = 0; c < n; c++) {
      if (crowd.has(c)) continue;
      const g = Math.pow(10, (+m.vols[c] || 0) / 20); const pan = Math.max(-1, Math.min(1, +pans[c] || 0));
      const gl = g * (pan <= 0 ? 1 : 1 - pan), gr = g * (pan >= 0 ? 1 : 1 + pan);
      const dst = drumCh.has(c) && drumsHeard ? D : Rr; const x = buf.getChannelData(c);
      if (gl) { const L = dst[0]; for (let k = 0; k < len; k++) L[k] += x[k] * gl; }
      if (gr) { const R = dst[1]; for (let k = 0; k < len; k++) R[k] += x[k] * gr; }
    }
    return { drums: drumsHeard ? D : null, rest: Rr };
  }

  /* real (performance.now) time at which context time t is HEARD, and the reverse */
  function ctxToPerf(ctx, t) {
    const ts = ctx.getOutputTimestamp && ctx.getOutputTimestamp();
    if (ts && ts.contextTime > 0 && ts.performanceTime > 0) return ts.performanceTime + (t - ts.contextTime) * 1000;
    return performance.now() + (t - ctx.currentTime + (ctx.outputLatency || 0) + (ctx.baseLatency || 0)) * 1000;
  }
  function perfToCtx(ctx, p) {
    const ts = ctx.getOutputTimestamp && ctx.getOutputTimestamp();
    if (ts && ts.contextTime > 0 && ts.performanceTime > 0) return ts.contextTime + (p - ts.performanceTime) / 1000;
    return ctx.currentTime + (p - performance.now()) / 1000 - (ctx.outputLatency || 0) - (ctx.baseLatency || 0);
  }
  /* stereo in -> output channels pair, pair+1 of an n-channel destination */
  function buildPairRouting(ctx, dest, pair, n) {
    const gain = ctx.createGain(); const split = ctx.createChannelSplitter(2); const merger = ctx.createChannelMerger(n);
    gain.connect(split); split.connect(merger, 0, pair); split.connect(merger, 1, pair + 1); merger.connect(dest);
    return { gain, merger };
  }

  /* 16-bit PCM stereo WAV */
  function encodeWav(L, R, sr) {
    const n = L.length, bytes = 44 + n * 4; const buf = new ArrayBuffer(bytes); const v = new DataView(buf);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, bytes - 8, true); w(8, 'WAVE'); w(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true); v.setUint32(24, sr, true);
    v.setUint32(28, sr * 4, true); v.setUint16(32, 4, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 4, true);
    const pcm = new Int16Array(buf, 44, n * 2);
    for (let i = 0, j = 0; i < n; i++) {
      const a = L[i], b = R[i];
      pcm[j++] = a < 0 ? Math.max(-32768, Math.round(a * 32768)) : Math.min(32767, Math.round(a * 32767));
      pcm[j++] = b < 0 ? Math.max(-32768, Math.round(b * 32768)) : Math.min(32767, Math.round(b * 32767));
    }
    return new Blob([buf], { type: 'audio/wav' });
  }

  G.DHAudio = { AudioEngine, classifyStem, SR, encodeWav, buildPairRouting, __mixMogg: mixMogg };
})(typeof window !== 'undefined' ? window : globalThis);
