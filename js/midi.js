/* Minimal Standard MIDI File parser (format 0/1). */
(function (G) {
  'use strict';

  function parseMidi(buf) {
    const d = new DataView(buf instanceof ArrayBuffer ? buf : buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    let p = 0;
    const u8 = () => d.getUint8(p++);
    const u16 = () => { const v = d.getUint16(p); p += 2; return v; };
    const u32 = () => { const v = d.getUint32(p); p += 4; return v; };
    const str = (n) => { let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(d.getUint8(p + i)); p += n; return s; };
    const vlq = () => { let v = 0, b; do { b = u8(); v = (v << 7) | (b & 0x7f); } while (b & 0x80); return v; };

    if (str(4) !== 'MThd') throw new Error('Not a MIDI file');
    const hlen = u32();
    const format = u16(), ntracks = u16(), division = u16();
    p = 8 + hlen;
    if (division & 0x8000) throw new Error('SMPTE time division not supported');

    const tracks = [];
    for (let t = 0; t < ntracks && p < d.byteLength; t++) {
      const id = str(4); const len = u32(); const end = p + len;
      if (id !== 'MTrk') { p = end; continue; }
      const track = { name: '', events: [] };
      let tick = 0, running = 0;
      while (p < end) {
        tick += vlq();
        let status = d.getUint8(p);
        if (status & 0x80) { p++; if (status < 0xf0) running = status; }
        else status = running;
        if (status === 0xff) {
          const type = u8(); const l = vlq(); const start = p;
          if (type === 0x51) {
            const us = (d.getUint8(p) << 16) | (d.getUint8(p + 1) << 8) | d.getUint8(p + 2);
            track.events.push({ tick, type: 'tempo', usPerBeat: us });
          } else if (type === 0x58) {
            track.events.push({ tick, type: 'timesig', num: d.getUint8(p), den: Math.pow(2, d.getUint8(p + 1)) });
          } else if (type >= 0x01 && type <= 0x0f) {
            let s = ''; for (let i = 0; i < l; i++) s += String.fromCharCode(d.getUint8(p + i));
            try { s = decodeURIComponent(escape(s)); } catch (e) { /* keep latin1 */ }
            if (type === 0x03 && !track.name) track.name = s.trim();
            track.events.push({ tick, type: 'text', metaType: type, text: s });
          }
          p = start + l;
        } else if (status === 0xf0 || status === 0xf7) {
          const l = vlq(); p += l;
        } else {
          const hi = status & 0xf0;
          if (hi === 0x80 || hi === 0x90) {
            const note = u8(), vel = u8();
            track.events.push({ tick, type: (hi === 0x90 && vel > 0) ? 'on' : 'off', note, vel, ch: status & 15 });
          } else if (hi === 0xc0 || hi === 0xd0) { p += 1; }
          else { p += 2; }
        }
      }
      p = end;
      tracks.push(track);
    }
    return { format, division, tracks };
  }

  /* Pair note-on/off into {tick, endTick, note, vel}. */
  function pairNotes(events) {
    const open = new Map(); const out = [];
    for (const e of events) {
      if (e.type === 'on') {
        const k = e.note;
        if (!open.has(k)) open.set(k, []);
        open.get(k).push(e);
      } else if (e.type === 'off') {
        const st = open.get(e.note);
        if (st && st.length) { const s = st.shift(); out.push({ tick: s.tick, endTick: e.tick, note: s.note, vel: s.vel }); }
      }
    }
    for (const [, st] of open) for (const s of st) out.push({ tick: s.tick, endTick: s.tick, note: s.note, vel: s.vel });
    out.sort((a, b) => a.tick - b.tick || a.note - b.note);
    return out;
  }

  G.DHMidi = { parseMidi, pairNotes };
})(typeof window !== 'undefined' ? window : globalThis);
