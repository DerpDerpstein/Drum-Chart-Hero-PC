/* Rock Band 3 support: Xbox 360 "CON"/"LIVE" packages (STFS) as downloaded from Rhythmverse etc.
   A package holds songs/songs.dta (metadata + audio channel map), <id>.mid (the chart, same MIDI
   format the app already reads), <id>.mogg (multichannel Ogg Vorbis behind a small header) and
   <id>_keep.png_xbox (album art, DXT-compressed). Packs can hold several songs. */
(function (G) {
  'use strict';
  const BLOCK = 0x1000;

  /* ---------------- STFS (Xbox 360 package) ---------------- */
  async function readSlice(file, off, len) { return new Uint8Array(await file.slice(off, off + len).arrayBuffer()); }
  const u24le = (b, o) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);
  const u24be = (b, o) => (b[o] << 16) | (b[o + 1] << 8) | b[o + 2];
  const u32be = (b, o) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];

  async function isCon(file) {
    if (!file || file.size < 0xC000) return false;
    const m = String.fromCharCode(...await readSlice(file, 0, 4));
    return m === 'CON ' || m === 'LIVE' || m === 'PIRS';
  }

  async function openStfs(file) {
    const head = await readSlice(file, 0, 0x3A0);
    const hs = u32be(head, 0x340);
    const vd = head.subarray(0x379, 0x379 + 0x24);
    const shift = (((hs + 0xFFF) & 0xF000) >> 12) === 0xB ? 0 : 1;
    const base = ((hs + 0xFFF) & 0xF000) + (BLOCK << shift);
    const fix = (n) => { let a = 0; if (n >= 0xAA) a += ((Math.floor(n / 0xAA)) + 1) << shift; if (n >= 0x70E4) a += ((Math.floor(n / 0x70E4)) + 1) << shift; return a + n; };
    const blockOff = (n) => base + fix(n) * BLOCK;
    const hashOff = (n) => { const g = Math.floor(n / 0xAA); return base + (fix(g * 0xAA) - 1) * BLOCK + (n % 0xAA) * 0x18; };
    const title = new TextDecoder('utf-16be').decode(head.subarray(0x411, 0x511)).split('\u0000')[0];
    const ftCount = vd[3] | (vd[4] << 8), ftStart = u24le(vd, 5);
    // file table
    const entries = []; let n = ftStart;
    for (let i = 0; i < ftCount; i++) {
      const blk = await readSlice(file, blockOff(n), BLOCK);
      for (let k = 0; k < BLOCK; k += 0x40) {
        if (!blk[k]) continue;
        const flags = blk[k + 0x28], nl = flags & 0x3f;
        entries.push({
          name: new TextDecoder('latin1').decode(blk.subarray(k, k + nl)), dir: !!(flags & 0x80),
          blocks: u24le(blk, k + 0x29), start: u24le(blk, k + 0x2f),
          parent: (blk[k + 0x32] << 8 | blk[k + 0x33]) << 16 >> 16, size: u32be(blk, k + 0x34)
        });
      }
      n = u24be(await readSlice(file, hashOff(n), 0x18), 0x15);
    }
    const pathOf = (e) => { const parts = [e.name]; let p = e.parent; let guard = 0; while (p >= 0 && entries[p] && guard++ < 32) { parts.unshift(entries[p].name); p = entries[p].parent; } return parts.join('/'); };
    entries.forEach((e) => { e.path = pathOf(e); });
    // read a file by following the block chain in the hash tables
    async function read(e) {
      const out = new Uint8Array(e.blocks * BLOCK); let b = e.start;
      for (let i = 0; i < e.blocks; i++) {
        // read runs of consecutive blocks in one go (they almost always are)
        let run = 1; const chain = [b];
        while (i + run < e.blocks && run < 64) {
          const next = u24be(await readSlice(file, hashOff(chain[chain.length - 1]), 0x18), 0x15);
          if (next !== chain[chain.length - 1] + 1 || fix(next) !== fix(chain[chain.length - 1]) + 1) { chain.next = next; break; }
          chain.push(next); run++;
        }
        const data = await readSlice(file, blockOff(chain[0]), run * BLOCK);
        out.set(data, i * BLOCK);
        i += run - 1;
        b = chain.next != null ? chain.next : u24be(await readSlice(file, hashOff(chain[chain.length - 1]), 0x18), 0x15);
      }
      return out.subarray(0, e.size);
    }
    const files = entries.filter((e) => !e.dir);
    return { title, files, read, find: (re) => files.find((e) => re.test(e.path)) };
  }

  /* ---------------- songs.dta (Rock Band's S-expression metadata) ---------------- */
  function parseDta(text) {
    let i = 0; const n = text.length;
    function skip() { for (;;) { while (i < n && /\s/.test(text[i])) i++; if (text[i] === ';') { while (i < n && text[i] !== '\n') i++; continue; } break; } }
    function atom() {
      const c = text[i];
      if (c === '"' || c === "'") { const q = c; let s = ''; i++; while (i < n && text[i] !== q) { if (text[i] === '\\' && i + 1 < n) i++; s += text[i++]; } i++; return s; }
      let s = ''; while (i < n && !/[\s()'";]/.test(text[i])) s += text[i++];
      return /^-?\d+(\.\d+)?$/.test(s) ? +s : s;
    }
    function list() {
      const out = []; i++; // (
      for (;;) { skip(); if (i >= n) return out; if (text[i] === ')') { i++; return out; } out.push(text[i] === '(' ? list() : atom()); }
    }
    const top = []; for (;;) { skip(); if (i >= n) break; if (text[i] === '(') top.push(list()); else atom(); }
    return top;
  }
  // [key, ...values] lists -> lookups
  const kv = (node, key) => Array.isArray(node) ? node.find((x) => Array.isArray(x) && x[0] === key) : null;
  const val = (node, key) => { const x = kv(node, key); return x ? x[1] : undefined; };
  const DRUM_TIERS = [124, 151, 178, 242, 345, 448];

  function songsFromDta(text) {
    return parseDta(text).filter((s) => Array.isArray(s) && typeof s[0] === 'string').map((s) => {
      const song = kv(s, 'song') || [];
      const tracks = {}; const tr = kv(song, 'tracks');
      const trList = tr ? (Array.isArray(tr[1]) && Array.isArray(tr[1][0]) ? tr[1] : tr.slice(1)) : [];
      for (const t of trList) if (Array.isArray(t) && typeof t[0] === 'string') tracks[t[0]] = Array.isArray(t[1]) ? t[1] : t.slice(1);
      const arr = (k) => { const x = kv(song, k); return x ? (Array.isArray(x[1]) ? x[1] : x.slice(1)) : []; };
      const rank = kv(s, 'rank'); const dr = rank ? val(rank, 'drum') : undefined;
      const author = (text.match(/;Song authored by (.+)/) || [])[1];
      // Magma customs say whether the audio is a real multitrack; without that line, trust the drum channel map
      const mt = text.match(new RegExp(';CustomID=' + String(s[0]).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[\\s\\S]*?;Multitrack=(\\d)')) || text.match(/;Multitrack=(\d)/);
      return {
        id: s[0], name: val(s, 'name') || s[0], artist: val(s, 'artist') || '', album: val(s, 'album_name') || '',
        year: val(s, 'year_released') || '', genre: val(s, 'genre') || '', lengthMs: val(s, 'song_length') || 0,
        path: String(val(song, 'name') || ('songs/' + s[0] + '/' + s[0])),
        tracks, pans: arr('pans'), vols: arr('vols'), crowd: arr('crowd_channels'),
        diffDrums: dr ? (dr > 0 ? DRUM_TIERS.filter((t) => dr >= t).length : -1) : -1,
        charter: author ? author.trim() : '', origin: val(s, 'game_origin') || '',
        multitrack: mt ? mt[1] === '1' : !!tracks.drum
      };
    });
  }
  function iniFor(m) {
    return '[song]\n' + Object.entries({
      name: m.name, artist: m.artist, album: m.album, year: m.year, genre: m.genre, charter: m.charter,
      song_length: m.lengthMs, diff_drums: m.diffDrums, pro_drums: 'True', delay: 0
    }).filter(([, v]) => v !== '' && v != null).map(([k, v]) => `${k} = ${v}`).join('\n') + '\n';
  }

  /* ---------------- MOGG -> Ogg Vorbis ---------------- */
  function moggToOgg(u8) {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const ver = dv.getUint32(0, true), off = dv.getUint32(4, true);
    if (ver !== 0x0A) throw new Error(ver >= 0x0B && ver <= 0x10 ? 'This song\'s audio is encrypted (official Rock Band DLC); it can\'t be played here.' : 'Unknown MOGG version ' + ver);
    return u8.subarray(off);
  }

  /* ---------------- png_xbox (DXT1 / DXT5, 16-bit byte-swapped) -> PNG blob ---------------- */
  function rgb565(c) { return [((c >> 11) & 31) * 255 / 31, ((c >> 5) & 63) * 255 / 63, (c & 31) * 255 / 31]; }
  async function pngXboxToBlob(u8) {
    const fmt = u8[1], w = u8[7] | (u8[8] << 8), h = u8[9] | (u8[10] << 8);
    const dxt5 = fmt === 8 || u8[2] === 0x18; const bs = dxt5 ? 16 : 8;
    const src = u8.subarray(32); const sw = new Uint8Array(Math.min(src.length, (w / 4) * (h / 4) * bs));
    for (let i = 0; i + 1 < sw.length; i += 2) { sw[i] = src[i + 1]; sw[i + 1] = src[i]; } // Xbox stores 16-bit words big-endian
    const px = new Uint8ClampedArray(w * h * 4); let p = 0;
    for (let by = 0; by < h / 4; by++) for (let bx = 0; bx < w / 4; bx++, p += bs) {
      const o = p + (dxt5 ? 8 : 0);
      const c0 = sw[o] | (sw[o + 1] << 8), c1 = sw[o + 2] | (sw[o + 3] << 8);
      const a = rgb565(c0), b = rgb565(c1); const pal = [a, b];
      if (c0 > c1 || dxt5) { pal.push(a.map((v, k) => (2 * v + b[k]) / 3), a.map((v, k) => (v + 2 * b[k]) / 3)); }
      else { pal.push(a.map((v, k) => (v + b[k]) / 2), [0, 0, 0]); }
      let alpha = null;
      if (dxt5) {
        const a0 = sw[p], a1 = sw[p + 1]; const ap = [a0, a1];
        if (a0 > a1) for (let k = 1; k < 7; k++) ap.push(((7 - k) * a0 + k * a1) / 7); else { for (let k = 1; k < 5; k++) ap.push(((5 - k) * a0 + k * a1) / 5); ap.push(0, 255); }
        let bits = 0n; for (let k = 0; k < 6; k++) bits |= BigInt(sw[p + 2 + k]) << BigInt(8 * k);
        alpha = []; for (let k = 0; k < 16; k++) alpha.push(ap[Number((bits >> BigInt(3 * k)) & 7n)]);
      }
      const idx = sw[o + 4] | (sw[o + 5] << 8) | (sw[o + 6] << 16) | (sw[o + 7] << 24);
      for (let k = 0; k < 16; k++) {
        const x = bx * 4 + (k & 3), y = by * 4 + (k >> 2); const c = pal[(idx >>> (2 * k)) & 3]; const q = (y * w + x) * 4;
        px[q] = c[0]; px[q + 1] = c[1]; px[q + 2] = c[2]; px[q + 3] = alpha ? alpha[k] : 255;
      }
    }
    const cv = new OffscreenCanvas(w, h); cv.getContext('2d').putImageData(new ImageData(px, w, h), 0, 0);
    return cv.convertToBlob({ type: 'image/png' });
  }

  /* ---------------- library entries ---------------- */
  /* one library song per song inside the package; files map looks like a normal song folder */
  async function songsFromCon(handle, path, dir) {
    const file = await handle.getFile(); const pkg = await openStfs(file);
    const dtaE = pkg.find(/(^|\/)songs\.dta$/i); if (!dtaE) throw new Error('No songs.dta in package');
    const dtaText = new TextDecoder('latin1').decode(await pkg.read(dtaE));
    const metas = songsFromDta(dtaText);
    return metas.map((m) => {
      const id = m.path.split('/').pop();
      const midE = pkg.find(new RegExp('(^|/)' + escRe(id) + '\\.mid$', 'i'));
      const moggE = pkg.find(new RegExp('(^|/)' + escRe(id) + '\\.mogg$', 'i'));
      const artE = pkg.find(new RegExp('(^|/)' + escRe(id) + '_keep\\.png_xbox$', 'i'));
      const files = new Map();
      files.set('song.ini', { name: 'song.ini', get: async () => new File([iniFor(m)], 'song.ini') });
      if (midE) files.set('notes.mid', { name: 'notes.mid', get: async () => new File([await pkg.read(midE)], 'notes.mid') });
      if (artE) files.set('album.png', { name: 'album.png', get: async () => new File([await pngXboxToBlob(await pkg.read(artE))], 'album.png') });
      if (moggE) files.set('song.mogg', { name: 'song.mogg', mogg: m, get: async () => new File([moggToOgg(await pkg.read(moggE))], 'song.ogg') });
      const base = handle.name;
      return {
        id: (path ? path : base) + (metas.length > 1 ? '#' + id : ''), path: path || base, folderName: m.name,
        files, dir, conHandle: handle, conMeta: m, added: file.lastModified, rb3: true,
        notesName: base + (metas.length > 1 ? '.' + id : '') + '.drum-notes.json', parent: dir, entryName: base, packSize: metas.length
      };
    });
  }
  const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  G.DHRB3 = { isCon, openStfs, parseDta, songsFromDta, songsFromCon, moggToOgg, pngXboxToBlob };
})(typeof window !== 'undefined' ? window : globalThis);
