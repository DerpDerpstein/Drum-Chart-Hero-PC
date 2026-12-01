/* Tiny MP4 (ISO BMFF) muxer: one H.264 video track + one AAC or Opus audio track.
   Samples are collected as Blob parts; moov is written at the end. */
(function (G) {
  'use strict';

  function u32(n) { return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]; }
  function u16(n) { return [(n >>> 8) & 255, n & 255]; }
  function u64(n) { const hi = Math.floor(n / 4294967296), lo = n >>> 0; return [...u32(hi), ...u32(lo)]; }
  function str(s) { return [...s].map((c) => c.charCodeAt(0)); }
  function box(type, ...parts) {
    const ps = parts.map((p) => (p instanceof Uint8Array ? p : new Uint8Array(p)));
    let n = 8; for (const p of ps) n += p.length;
    const o = new Uint8Array(n); o.set(u32(n), 0); o.set(str(type), 4); let k = 8;
    for (const p of ps) { o.set(p, k); k += p.length; }
    return o;
  }
  function fbox(type, ver, flags, ...parts) { return box(type, [ver, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255], ...parts); }
  function seq(list, fn) { const parts = list.map(fn); let n = 0; for (const a of parts) n += a.length; const o = new Uint8Array(n); let k = 0; for (const a of parts) { o.set(a, k); k += a.length; } return o; }
  function concat(arrs) { let n = 0; for (const a of arrs) n += a.length; const o = new Uint8Array(n); let p = 0; for (const a of arrs) { o.set(a, p); p += a.length; } return o; }
  const MATRIX = [...u32(0x00010000), ...u32(0), ...u32(0), ...u32(0), ...u32(0x00010000), ...u32(0), ...u32(0), ...u32(0), ...u32(0x40000000)];

  class Mp4Muxer {
    /* video: {width,height,timescale}, audio: {codec:'aac'|'opus', sampleRate, channels} */
    constructor(video, audio) {
      this.v = { ...video, timescale: video.timescale || 90000, samples: [], desc: null };
      this.a = audio ? { ...audio, timescale: audio.sampleRate, samples: [], desc: null } : null;
      this.parts = []; this.ftyp = box('ftyp', str('isom'), u32(512), str('isom'), str('iso2'), str('avc1'), str('mp41'));
      this.offset = 0; // offsets are relative to start of mdat payload; rebased in finalize()
    }
    _add(track, chunk, meta) {
      if (meta && meta.decoderConfig && meta.decoderConfig.description && !track.desc) {
        const d = meta.decoderConfig.description;
        track.desc = new Uint8Array(d instanceof ArrayBuffer ? d : d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength));
      }
      const data = new Uint8Array(chunk.byteLength); chunk.copyTo(data);
      track.samples.push({ offset: this.offset, size: data.length, pts: chunk.timestamp, dur: chunk.duration || 0, key: chunk.type === 'key' });
      this.parts.push(data); this.offset += data.length;
    }
    addVideoChunk(chunk, meta) { this._add(this.v, chunk, meta); }
    addAudioChunk(chunk, meta) { if (this.a) this._add(this.a, chunk, meta); }

    _stbl(tr, isVideo) {
      const ts = tr.timescale; const S = tr.samples;
      // decode order = arrival order; dts from sorted pts
      const ptsSorted = S.map((s) => s.pts).sort((a, b) => a - b);
      const toTs = (us) => Math.round(us * ts / 1e6);
      const dts = ptsSorted.map(toTs);
      const durs = [];
      for (let i = 0; i < S.length; i++) {
        let d = i + 1 < S.length ? dts[i + 1] - dts[i] : (S[i].dur ? toTs(S[i].dur) : (i > 0 ? durs[i - 1] : 1));
        durs.push(Math.max(1, d));
      }
      const stts = []; let cnt = 0;
      for (let i = 0; i < durs.length; i++) {
        if (i > 0 && durs[i] !== durs[i - 1]) { stts.push([cnt, durs[i - 1]]); cnt = 0; }
        cnt++;
      }
      if (cnt) stts.push([cnt, durs[durs.length - 1]]);
      const sttsB = fbox('stts', 0, 0, u32(stts.length), seq(stts, ([c, d]) => [...u32(c), ...u32(d)]));
      const ctsOff = S.map((s, i) => toTs(s.pts) - dts[i]);
      const needCtts = ctsOff.some((x) => x !== 0);
      const cttsB = needCtts ? fbox('ctts', 1, 0, u32(S.length), seq(ctsOff, (o) => [...u32(1), ...u32(o >>> 0)])) : null;
      const stsc = fbox('stsc', 0, 0, u32(1), u32(1), u32(1), u32(1));
      const stsz = fbox('stsz', 0, 0, u32(0), u32(S.length), seq(S, (s) => u32(s.size)));
      const base = this.base || 0;
      const big = this.useCo64;
      const stco = big ? fbox('co64', 0, 0, u32(S.length), seq(S, (s) => u64(s.offset + base))) : fbox('stco', 0, 0, u32(S.length), seq(S, (s) => u32(s.offset + base)));
      const keys = S.map((s, i) => (s.key ? i + 1 : 0)).filter(Boolean);
      const stss = isVideo ? fbox('stss', 0, 0, u32(keys.length), seq(keys, (k) => u32(k))) : null;
      const total = durs.reduce((a, b) => a + b, 0);
      return { box: box('stbl', this._stsd(tr, isVideo), sttsB, ...(cttsB ? [cttsB] : []), ...(stss ? [stss] : []), stsc, stsz, stco), duration: total };
    }
    _stsd(tr, isVideo) {
      let entry;
      if (isVideo) {
        entry = box('avc1', [0, 0, 0, 0, 0, 0], u16(1), u16(0), u16(0), u32(0), u32(0), u32(0),
          u16(tr.width), u16(tr.height), u32(0x00480000), u32(0x00480000), u32(0), u16(1),
          new Uint8Array(32), u16(0x0018), u16(0xffff), box('avcC', tr.desc || new Uint8Array(0)));
      } else if (tr.codec === 'opus') {
        // dOps from OpusHead (description) if present
        let preSkip = 312, gain = 0;
        if (tr.desc && tr.desc.length >= 19) { preSkip = tr.desc[10] | (tr.desc[11] << 8); gain = tr.desc[16] | (tr.desc[17] << 8); }
        const dOps = box('dOps', [0, tr.channels], u16(preSkip), u32(tr.sampleRate), u16(gain), [0]);
        entry = box('Opus', [0, 0, 0, 0, 0, 0], u16(1), u32(0), u32(0), u16(tr.channels), u16(16), u16(0), u16(0), u32(48000 * 65536 >>> 0), dOps);
      } else {
        const asc = tr.desc || new Uint8Array([0x11, 0x90]);
        const dsi = [0x05, asc.length, ...asc];
        const dcd = [0x04, 13 + dsi.length, 0x40, 0x15, 0, 0, 0, ...u32(192000), ...u32(192000), ...dsi];
        const esd = [0x03, 3 + dcd.length + 3, ...u16(0), 0, ...dcd, 0x06, 1, 0x02];
        entry = box('mp4a', [0, 0, 0, 0, 0, 0], u16(1), u32(0), u32(0), u16(tr.channels), u16(16), u16(0), u16(0),
          u32((tr.sampleRate * 65536) >>> 0), fbox('esds', 0, 0, esd));
      }
      return fbox('stsd', 0, 0, u32(1), entry);
    }
    _trak(tr, id, isVideo) {
      const st = this._stbl(tr, isVideo);
      const durMs = Math.round(st.duration * 1000 / tr.timescale);
      tr.durMs = durMs;
      const tkhd = fbox('tkhd', 0, 3, u32(0), u32(0), u32(id), u32(0), u32(durMs), u32(0), u32(0), u16(0), u16(0),
        u16(isVideo ? 0 : 0x0100), u16(0), MATRIX, u32(isVideo ? tr.width * 65536 : 0), u32(isVideo ? tr.height * 65536 : 0));
      const mdhd = fbox('mdhd', 0, 0, u32(0), u32(0), u32(tr.timescale), u32(st.duration), u16(0x55c4), u16(0));
      const hdlr = fbox('hdlr', 0, 0, u32(0), str(isVideo ? 'vide' : 'soun'), u32(0), u32(0), u32(0), str(isVideo ? 'VideoHandler' : 'SoundHandler'), [0]);
      const xmhd = isVideo ? fbox('vmhd', 0, 1, u16(0), u16(0), u16(0), u16(0)) : fbox('smhd', 0, 0, u16(0), u16(0));
      const dinf = box('dinf', fbox('dref', 0, 0, u32(1), fbox('url ', 0, 1)));
      return box('trak', tkhd, box('mdia', mdhd, hdlr, box('minf', xmhd, dinf, st.box)));
    }
    _moov() {
      const traks = [this._trak(this.v, 1, true)];
      if (this.a && this.a.samples.length) traks.push(this._trak(this.a, 2, false));
      const durMs = Math.max(this.v.durMs || 0, (this.a && this.a.durMs) || 0);
      const mvhd = fbox('mvhd', 0, 0, u32(0), u32(0), u32(1000), u32(durMs), u32(0x00010000), u16(0x0100), u16(0), u32(0), u32(0),
        MATRIX, new Uint8Array(24), u32(traks.length + 1));
      return box('moov', mvhd, ...traks);
    }
    /* "faststart" layout: ftyp, moov, mdat — plays/streams immediately on phones & Drive */
    finalize() {
      const mdatHdrLen = 16;
      this.useCo64 = this.offset + 64 * 1024 * 1024 > 0xffffffff;
      this.base = 0; const probe = this._moov();
      this.base = this.ftyp.length + probe.length + mdatHdrLen;
      const moov = this._moov();
      const mdatHdr = new Uint8Array([...u32(1), ...str('mdat'), ...u64(this.offset + mdatHdrLen)]);
      return new Blob([this.ftyp, moov, mdatHdr, ...this.parts], { type: 'video/mp4' });
    }
  }

  G.DHMp4 = { Mp4Muxer, concat };
})(typeof window !== 'undefined' ? window : globalThis);
