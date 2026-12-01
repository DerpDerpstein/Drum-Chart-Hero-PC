/* Import Enchor .zip / .sng files by unzipping them into the user's Songs folder on disk (File System Access API). */
(function (G) {
  'use strict';
  const KEEP = /^(song\.ini|notes\.(mid|midi|chart)|album\.(png|jpe?g|webp)|background\.(png|jpe?g|webp)|[a-z0-9_]+\.(opus|ogg|mp3|wav|flac|m4a))$/i;

  /* ---------------- ZIP ---------------- */
  async function readZip(file) {
    const buf = await file.arrayBuffer(); const dv = new DataView(buf); const u8 = new Uint8Array(buf);
    let eocd = -1;
    for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('Not a valid zip file');
    let count = dv.getUint16(eocd + 10, true), cdOff = dv.getUint32(eocd + 16, true);
    if (cdOff === 0xffffffff || count === 0xffff) { // zip64
      const loc = eocd - 20;
      if (loc >= 0 && dv.getUint32(loc, true) === 0x07064b50) {
        const z = Number(dv.getBigUint64(loc + 8, true));
        count = Number(dv.getBigUint64(z + 32, true)); cdOff = Number(dv.getBigUint64(z + 48, true));
      }
    }
    const dec = new TextDecoder('utf-8');
    const entries = []; let p = cdOff;
    for (let n = 0; n < count; n++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      const method = dv.getUint16(p + 10, true);
      let csize = dv.getUint32(p + 20, true), usize = dv.getUint32(p + 24, true);
      const nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true);
      let lho = dv.getUint32(p + 42, true);
      const name = dec.decode(u8.subarray(p + 46, p + 46 + nl));
      let x = p + 46 + nl; const xe = x + xl;
      while (x + 4 <= xe) { // zip64 extra
        const id = dv.getUint16(x, true), sz = dv.getUint16(x + 2, true); let q = x + 4;
        if (id === 1) {
          if (usize === 0xffffffff) { usize = Number(dv.getBigUint64(q, true)); q += 8; }
          if (csize === 0xffffffff) { csize = Number(dv.getBigUint64(q, true)); q += 8; }
          if (lho === 0xffffffff) { lho = Number(dv.getBigUint64(q, true)); }
        }
        x += 4 + sz;
      }
      p = xe + cl;
      if (name.endsWith('/') || name.startsWith('__MACOSX') || /(^|\/)\./.test(name)) continue;
      entries.push({ name, method, csize, usize, lho });
    }
    return entries.map((e) => ({
      path: e.name,
      async blob() {
        const lnl = dv.getUint16(e.lho + 26, true), lxl = dv.getUint16(e.lho + 28, true);
        const start = e.lho + 30 + lnl + lxl;
        const raw = new Blob([u8.subarray(start, start + e.csize)]);
        if (e.method === 0) return raw;
        if (e.method === 8) return new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
        throw new Error('Unsupported zip compression in ' + e.name);
      }
    }));
  }

  /* ---------------- SNG ---------------- */
  async function readSng(file) {
    const buf = await file.arrayBuffer(); const dv = new DataView(buf); const u8 = new Uint8Array(buf);
    const magic = String.fromCharCode(...u8.subarray(0, 6));
    if (magic !== 'SNGPKG') throw new Error('Not a .sng file');
    const mask = u8.slice(10, 26); let p = 26;
    const big = (o) => Number(dv.getBigUint64(o, true));
    const dec = new TextDecoder('utf-8');
    const metaLen = big(p); const metaCount = big(p + 8); let q = p + 16; const meta = {};
    for (let i = 0; i < metaCount; i++) {
      const kl = dv.getInt32(q, true); q += 4; const k = dec.decode(u8.subarray(q, q + kl)); q += kl;
      const vl = dv.getInt32(q, true); q += 4; const v = dec.decode(u8.subarray(q, q + vl)); q += vl;
      meta[k] = v;
    }
    p = p + 8 + metaLen;
    const fileCount = big(p + 8); q = p + 16; const files = [];
    for (let i = 0; i < fileCount; i++) {
      const nl = u8[q]; q += 1; const name = dec.decode(u8.subarray(q, q + nl)); q += nl;
      const size = big(q), off = big(q + 8); q += 16;
      files.push({ name, size, off });
    }
    return {
      meta,
      files: files.map((f) => ({
        path: f.name,
        async blob() {
          const out = u8.slice(f.off, f.off + f.size);
          for (let i = 0; i < out.length; i++) out[i] ^= mask[i & 15] ^ (i & 255);
          return new Blob([out]);
        }
      }))
    };
  }

  /* ---------------- write into the Songs folder on disk ----------------
     Chrome refuses to let web pages create .ini files on disk (it lists .ini as a dangerous
     download type), so a song can't be saved as a folder with song.ini in it. Instead every
     import becomes ONE .sng file in the Songs folder: Clone Hero reads .sng natively, and so
     does this app. A .sng is copied as-is; a .zip is packed into a .sng (song.ini becomes its
     metadata). An existing file with the same name is never overwritten. */
  function safeName(s) { return (s || 'Song').replace(/[\\/:*?"<>|~\u0000-\u001f]+/g, '_').replace(/\s+/g, ' ').replace(/[. ]+$/, '').trim().slice(0, 120) || 'Song'; }
  async function exists(dir, name) { try { await dir.getFileHandle(name); return true; } catch (e) { return false; } }
  async function writeOut(dest, name, blob, onStatus) {
    if (await exists(dest, name)) return { folder: name, skipped: true };
    onStatus && onStatus('Saving ' + name);
    const fh = await dest.getFileHandle(name, { create: true });
    const w = await fh.createWritable(); await w.write(blob); await w.close();
    return { folder: name, skipped: false };
  }
  /* SNGPKG v1: header, metadata pairs, file index (absolute offsets), then every file XOR-masked */
  async function buildSng(meta, files, onStatus) {
    const enc = new TextEncoder(); const mask = crypto.getRandomValues(new Uint8Array(16));
    const pairs = Object.entries(meta).filter(([k]) => k).map(([k, v]) => [enc.encode(k), enc.encode(String(v))]);
    const datas = [];
    for (const f of files) {
      onStatus && onStatus('Packing ' + f.name);
      datas.push({ name: enc.encode(f.name).slice(0, 255), data: new Uint8Array(await (await f.blob()).arrayBuffer()) });
    }
    const metaLen = 8 + pairs.reduce((a, [k, v]) => a + 8 + k.length + v.length, 0);
    const idxLen = 8 + datas.reduce((a, d) => a + 17 + d.name.length, 0);
    const dataStart = 26 + 8 + metaLen + 8 + idxLen + 8;
    const head = new Uint8Array(dataStart); const dv = new DataView(head.buffer); let p = 0;
    head.set(enc.encode('SNGPKG'), 0); dv.setUint32(6, 1, true); head.set(mask, 10); p = 26;
    dv.setBigUint64(p, BigInt(metaLen), true); p += 8; dv.setBigUint64(p, BigInt(pairs.length), true); p += 8;
    for (const [k, v] of pairs) { dv.setInt32(p, k.length, true); p += 4; head.set(k, p); p += k.length; dv.setInt32(p, v.length, true); p += 4; head.set(v, p); p += v.length; }
    dv.setBigUint64(p, BigInt(idxLen), true); p += 8; dv.setBigUint64(p, BigInt(datas.length), true); p += 8;
    let off = dataStart;
    for (const d of datas) { head[p++] = d.name.length; head.set(d.name, p); p += d.name.length; dv.setBigUint64(p, BigInt(d.data.length), true); p += 8; dv.setBigUint64(p, BigInt(off), true); p += 8; off += d.data.length; }
    dv.setBigUint64(p, BigInt(off - dataStart), true);
    for (const d of datas) { const u = d.data; for (let i = 0; i < u.length; i++) u[i] ^= mask[i & 15] ^ (i & 255); }
    return new Blob([head, ...datas.map((d) => d.data)], { type: 'application/octet-stream' });
  }

  /* Import one .zip or .sng into dest (the Songs folder). Returns [{ folder: fileName, skipped }]. */
  async function importFile(file, dest, onStatus) {
    const lower = file.name.toLowerCase();
    const head = new Uint8Array(await file.slice(0, 6).arrayBuffer());
    if (G.DHRB3 && await G.DHRB3.isCon(file)) { // Rock Band 3 package: keep the original file, the library reads it directly
      onStatus && onStatus('Checking ' + file.name);
      const songs = await G.DHRB3.songsFromCon({ name: file.name, getFile: async () => file }, '', null);
      if (!songs.length) throw new Error(file.name + ': no songs in this Rock Band package');
      return [await writeOut(dest, safeName(file.name), file, onStatus)];
    }
    const isSng = String.fromCharCode(...head) === 'SNGPKG' || lower.endsWith('.sng');
    const isZip = (head[0] === 0x50 && head[1] === 0x4b) || lower.endsWith('.zip');
    if (isSng) {
      onStatus && onStatus('Checking ' + file.name);
      const { entries } = await G.DHLib.sngIndex(file);
      if (!entries.some((e) => /^notes\.(mid|midi|chart)$/i.test(e.name))) throw new Error(file.name + ' has no notes.mid / notes.chart');
      return [await writeOut(dest, safeName(file.name.replace(/\.sng$/i, '')) + '.sng', file, onStatus)];
    }
    if (isZip) {
      onStatus && onStatus('Unzipping ' + file.name);
      const entries = await readZip(file);
      const byDir = new Map();
      for (const e of entries) {
        const parts = e.path.split('/'); const name = parts.pop(); const d = parts.join('/');
        if (!byDir.has(d)) byDir.set(d, []);
        byDir.get(d).push({ name, blob: e.blob });
      }
      const out = [];
      for (const [d, list] of byDir) {
        if (!list.some((f) => /^notes\.(mid|midi|chart)$/i.test(f.name))) continue;
        const iniF = list.find((f) => /^song\.ini$/i.test(f.name));
        const meta = iniF ? G.DHChart.parseIni(await (await iniF.blob()).text()) : {};
        const keep = list.filter((f) => KEEP.test(f.name) && f !== iniF);
        const base = safeName(d.split('/').pop() || file.name.replace(/\.zip$/i, ''));
        const blob = await buildSng(meta, keep, onStatus);
        out.push(await writeOut(dest, base + '.sng', blob, onStatus));
      }
      for (const e of entries) { // .sng files and Rock Band packages inside a zip
        const nm = e.path.split('/').pop();
        if (/\.sng$/i.test(nm)) { out.push(...await importFile(new File([await e.blob()], nm), dest, onStatus)); continue; }
        if (G.DHRB3 && !/\.[a-z0-9]{1,5}$/i.test(nm) || /rb3con$|\.con$/i.test(nm)) {
          const f = new File([await e.blob()], nm);
          if (await G.DHRB3.isCon(f)) out.push(...await importFile(f, dest, onStatus));
        }
      }
      if (!out.length) throw new Error(file.name + ' contains no song (needs notes.mid or notes.chart)');
      return out;
    }
    throw new Error(file.name + ': not a song file (import .zip, .sng or Rock Band 3 files)');
  }

  G.DHImport = { importFile, readZip, readSng, buildSng };
})(typeof window !== 'undefined' ? window : globalThis);
