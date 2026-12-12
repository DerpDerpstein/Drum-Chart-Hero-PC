/* Offline, frame-exact video export using WebCodecs (H.264 + AAC/Opus) into MP4. */
(function (G) {
  'use strict';
  const SR = 48000;

  async function pickVideoCodec(w, h, fps, bitrate) {
    const cands = ['avc1.640033', 'avc1.64002a', 'avc1.640028', 'avc1.4d0033', 'avc1.4d002a', 'avc1.42e033', 'avc1.42e02a', 'avc1.42e028'];
    for (const hw of ['prefer-hardware', 'no-preference']) for (const codec of cands) {
      const cfg = { codec, width: w, height: h, bitrate, framerate: fps, avc: { format: 'avc' }, hardwareAcceleration: hw, bitrateMode: 'variable', latencyMode: 'quality' };
      try { const r = await VideoEncoder.isConfigSupported(cfg); if (r.supported) return r.config || cfg; } catch (e) { /* next */ }
    }
    return null;
  }
  async function pickAudioCodec() {
    const cands = [
      { kind: 'aac', cfg: { codec: 'mp4a.40.2', sampleRate: SR, numberOfChannels: 2, bitrate: 192000, aac: { format: 'aac' } } },
      { kind: 'opus', cfg: { codec: 'opus', sampleRate: SR, numberOfChannels: 2, bitrate: 160000 } }
    ];
    for (const c of cands) { try { const r = await AudioEncoder.isConfigSupported(c.cfg); if (r.supported) return c; } catch (e) { /* next */ } }
    return null;
  }

  /* Encode a click through encoder+decoder to learn how many samples the codec shifts the audio by. */
  async function measureCodecDelay(ac) {
    const N = SR, imp = SR / 2;
    const sig = new Float32Array(N * 2);
    for (let i = 0; i < 48; i++) { const v = Math.sin(Math.PI * i / 48) * 0.9 * (i % 2 ? -1 : 1); sig[imp + i] = v; sig[N + imp + i] = v; }
    const chunks = []; let desc = null;
    const enc = new AudioEncoder({ output: (c, m) => { const d = new Uint8Array(c.byteLength); c.copyTo(d); chunks.push({ d, ts: c.timestamp, type: c.type, dur: c.duration }); if (m && m.decoderConfig && m.decoderConfig.description) desc = m.decoderConfig.description; }, error: (e) => { throw e; } });
    enc.configure(ac.cfg);
    const step = 2400;
    for (let p = 0; p < N; p += step) {
      const n = Math.min(step, N - p); const plane = new Float32Array(n * 2);
      plane.set(sig.subarray(p, p + n), 0); plane.set(sig.subarray(N + p, N + p + n), n);
      enc.encode(new AudioData({ format: 'f32-planar', sampleRate: SR, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round(p * 1e6 / SR), data: plane }));
    }
    await enc.flush(); enc.close();
    const out = [];
    const dec = new AudioDecoder({ output: (a) => { const n = a.numberOfFrames; const f = new Float32Array(n); a.copyTo(f, { planeIndex: 0, format: 'f32-planar' }); out.push(f); a.close(); }, error: (e) => { throw e; } });
    const dcfg = { codec: ac.cfg.codec, sampleRate: SR, numberOfChannels: 2 }; if (desc) dcfg.description = desc;
    dec.configure(dcfg);
    for (const c of chunks) dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: c.ts, duration: c.dur, data: c.d }));
    await dec.flush(); dec.close();
    let all = 0; for (const f of out) all += f.length;
    const cat = new Float32Array(all); let k = 0; for (const f of out) { cat.set(f, k); k += f.length; }
    let best = 0, bi = 0; for (let i = 0; i < cat.length; i++) { const v = Math.abs(cat[i]); if (v > best) { best = v; bi = i; } }
    if (best < 0.05) return 0;
    return bi - (imp + 24); // positive => decoded audio is late by this many samples
  }

  function waitQueue(enc, max) {
    if (enc.encodeQueueSize <= max) return Promise.resolve();
    return new Promise((res) => { const chk = () => (enc.encodeQueueSize <= max ? res() : setTimeout(chk, 2)); chk(); });
  }

  /* opts: { engine, chart, meta:{title,artist,art,diffLabel}, diff, noDoubleKick, drumVol, fps, width, height,
             lookahead, offsetSec, labels, preroll, onProgress(frac,msg), isCancelled() } */
  async function exportVideo(o) {
    if (typeof VideoEncoder === 'undefined' || typeof AudioEncoder === 'undefined') throw new Error('This browser lacks WebCodecs. Please use Chrome or Edge.');
    const W = o.width || 1080, H = o.height || 1920, fps = o.fps || 60;
    const bitrate = Math.round((W * H / (1080 * 1920)) * (fps >= 50 ? 9e6 : 6e6));
    const vcfg = await pickVideoCodec(W, H, fps, bitrate);
    if (!vcfg) throw new Error('No H.264 encoder available in this browser.');
    const ac = await pickAudioCodec();
    if (!ac) throw new Error('No AAC/Opus audio encoder available.');
    o.onProgress && o.onProgress(0, 'Measuring audio codec delay…');
    let delay = 0; try { delay = await measureCodecDelay(ac); } catch (e) { console.warn('delay probe failed', e); }

    const preroll = o.preroll != null ? o.preroll : 3;
    const tail = 2;
    const mix = o.engine.renderMix(o.drumVol, preroll, tail);
    const totalSamples = mix[0].length;
    const totalSec = totalSamples / SR;
    const nFrames = Math.ceil(totalSec * fps);

    const mux = new G.DHMp4.Mp4Muxer({ width: W, height: H }, { codec: ac.kind, sampleRate: SR, channels: 2 });
    let err = null;
    const venc = new VideoEncoder({ output: (c, m) => mux.addVideoChunk(c, m), error: (e) => { err = e; } });
    venc.configure(vcfg);
    const aenc = new AudioEncoder({ output: (c, m) => mux.addAudioChunk(c, m), error: (e) => { err = e; } });
    aenc.configure(ac.cfg);

    // audio feed (shifted by measured codec delay so decoded audio lands exactly on the video timeline)
    let aPos = Math.max(0, delay); const lead = delay < 0 ? -delay : 0; let aTs = 0;
    const AST = 4800;
    function feedAudioUntil(sec) {
      const target = Math.min(totalSamples, Math.round(sec * SR) + Math.max(0, delay));
      if (lead && aTs === 0) {
        const z = new Float32Array(lead * 2);
        aenc.encode(new AudioData({ format: 'f32-planar', sampleRate: SR, numberOfFrames: lead, numberOfChannels: 2, timestamp: 0, data: z }));
        aTs = lead;
      }
      while (aPos < target) {
        const n = Math.min(AST, target - aPos); const plane = new Float32Array(n * 2);
        plane.set(mix[0].subarray(aPos, aPos + n), 0); plane.set(mix[1].subarray(aPos, aPos + n), n);
        aenc.encode(new AudioData({ format: 'f32-planar', sampleRate: SR, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round(aTs * 1e6 / SR), data: plane }));
        aPos += n; aTs += n;
      }
    }

    const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(W, H) : Object.assign(document.createElement('canvas'), { width: W, height: H });
    const r = new G.DHRenderer.HighwayRenderer(canvas);
    r.setOptions(Object.assign({ lookahead: o.lookahead || 1.6, labels: o.labels !== false, header: true, progress: true, measureNumbers: !!o.measureNumbers }, o.rendererOpts || {}));
    r.setSong({ annotations: o.annotations || [], chart: o.chart, diff: o.diff, noDoubleKick: o.noDoubleKick, fiveLane: o.fiveLane, title: o.meta.title, artist: o.meta.artist, art: o.meta.art, duration: o.engine.duration, diffLabel: o.meta.diffLabel });

    const t0 = performance.now();
    const gop = fps * 2;
    for (let i = 0; i < nFrames; i++) {
      if (err) throw err;
      if (o.isCancelled && o.isCancelled()) { try { venc.close(); aenc.close(); } catch (e) { /* */ } throw new Error('cancelled'); }
      const tv = i / fps;
      r.draw(tv - preroll - (o.offsetSec || 0));
      const vf = new VideoFrame(canvas, { timestamp: Math.round(i * 1e6 / fps), duration: Math.round(1e6 / fps) });
      venc.encode(vf, { keyFrame: i % gop === 0 });
      vf.close();
      if (i % fps === 0) feedAudioUntil(tv + 1);
      await waitQueue(venc, 6);
      if (i % 15 === 0) {
        const el = (performance.now() - t0) / 1000; const sp = (i + 1) / fps / Math.max(0.001, el);
        o.onProgress && o.onProgress(i / nFrames, `Rendering ${Math.round(100 * i / nFrames)}% · ${sp.toFixed(1)}× real-time`);
        await new Promise((res) => setTimeout(res, 0));
      }
    }
    feedAudioUntil(totalSec + 1);
    o.onProgress && o.onProgress(0.99, 'Finishing…');
    await venc.flush(); await aenc.flush();
    venc.close(); aenc.close();
    if (err) throw err;
    return { blob: mux.finalize(), info: { video: vcfg.codec, audio: ac.cfg.codec, codecDelaySamples: delay, frames: nFrames } };
  }

  G.DHExport = { exportVideo, measureCodecDelay, pickAudioCodec, pickVideoCodec };
})(typeof window !== 'undefined' ? window : globalThis);
