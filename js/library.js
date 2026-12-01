/* Song library: scan a Songs folder (File System Access handle or <input webkitdirectory> FileList). */
(function (G) {
  'use strict';

  /* ---- tiny IndexedDB store for the folder handle ---- */
  function idb() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('drum-highway', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
  }
  async function kvSet(k, v) { const db = await idb(); return new Promise((res, rej) => { const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(v, k); tx.oncomplete = res; tx.onerror = () => rej(tx.error); }); }
  async function kvGet(k) { const db = await idb(); return new Promise((res, rej) => { const tx = db.transaction('kv', 'readonly'); const q = tx.objectStore('kv').get(k); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }); }

  /* ---- settings ---- */
  const LS = {
    get(k, d) { try { const v = localStorage.getItem('dh:' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('dh:' + k, JSON.stringify(v)); } catch (e) { /* ignore */ } }
  };

  const CHART_FILES = ['notes.mid', 'notes.midi', 'notes.chart'];

  /* ---- .sng packages (Clone Hero's one-file song format) read straight from disk ----
     Only the small header (metadata + file list) is read up front; each file inside is
     sliced out and un-masked when it's actually needed. */
  async function sngIndex(file) {
    let len = Math.min(file.size, 1 << 16);
    for (;;) {
      const buf = await file.slice(0, len).arrayBuffer(); const dv = new DataView(buf); const u8 = new Uint8Array(buf);
      try {
        const need = (o, n) => { if (o + n > buf.byteLength) throw new RangeError('short'); };
        need(0, 26); if (String.fromCharCode(...u8.subarray(0, 6)) !== 'SNGPKG') throw new Error('Not a .sng file');
        const mask = u8.slice(10, 26); const big = (o) => { need(o, 8); return Number(dv.getBigUint64(o, true)); };
        const dec = new TextDecoder('utf-8'); const meta = {};
        const metaLen = big(26), metaCount = big(34); let q = 42;
        for (let i = 0; i < metaCount; i++) {
          need(q, 4); const kl = dv.getInt32(q, true); q += 4; need(q, kl); const k = dec.decode(u8.subarray(q, q + kl)); q += kl;
          need(q, 4); const vl = dv.getInt32(q, true); q += 4; need(q, vl); const v = dec.decode(u8.subarray(q, q + vl)); q += vl;
          meta[k.toLowerCase()] = v;
        }
        const p = 26 + 8 + metaLen; const count = big(p + 8); q = p + 16; const entries = [];
        for (let i = 0; i < count; i++) {
          need(q, 1); const nl = u8[q]; q += 1; need(q, nl + 16); const name = dec.decode(u8.subarray(q, q + nl)); q += nl;
          entries.push({ name, size: big(q), off: big(q + 8) }); q += 16;
        }
        return { meta, entries, mask };
      } catch (e) {
        if (e instanceof RangeError && len < file.size) { len = Math.min(file.size, len * 4); continue; }
        throw e;
      }
    }
  }
  function iniFromMeta(meta) {
    return '[song]\n' + Object.entries(meta).map(([k, v]) => `${k} = ${String(v).replace(/\r?\n/g, ' ')}`).join('\n') + '\n';
  }
  async function loadSng(song) {
    const file = await song.sngHandle.getFile(); const { meta, entries, mask } = await sngIndex(file);
    song.added = file.lastModified;
    const files = new Map();
    for (const e of entries) {
      files.set(e.name.toLowerCase(), { name: e.name, get: async () => {
        const u8 = new Uint8Array(await file.slice(e.off, e.off + e.size).arrayBuffer());
        for (let i = 0; i < u8.length; i++) u8[i] ^= mask[i & 15] ^ (i & 255);
        return new File([u8], e.name);
      } });
    }
    if (!files.has('song.ini')) files.set('song.ini', { name: 'song.ini', get: async () => new File([iniFromMeta(meta)], 'song.ini') });
    song.files = files;
  }

  /* A "song folder" = { id, path, files: Map(lowerName -> {name, get: () => Promise<File>}) } */
  async function scanHandle(root, onFound) {
    const out = [];
    async function walk(dir, path, depth, parent) {
      const files = new Map(); const subdirs = [];
      for await (const [name, h] of dir.entries()) {
        if (h.kind === 'file' && /\.sng$/i.test(name)) { // a one-file song package
          const p = path ? path + '/' + name : name;
          out.push({ id: p, path: p, folderName: name.replace(/\.sng$/i, ''), files: null, sngHandle: h, dir, notesName: name.replace(/\.sng$/i, '') + '.drum-notes.json', parent: dir, entryName: name });
          onFound && onFound(out.length);
        } else if (h.kind === 'file' && G.DHRB3 && (!/\.[a-z0-9]{1,5}$/i.test(name) || /rb3con$|\.con$/i.test(name))) { // Rock Band 3 package (no extension)
          try {
            const f = await h.getFile();
            if (await G.DHRB3.isCon(f)) { const p = path ? path + '/' + name : name; for (const s of await G.DHRB3.songsFromCon(h, p, dir)) out.push(s); onFound && onFound(out.length); continue; }
          } catch (e) { console.warn('Could not read Rock Band package', name, e); }
          files.set(name.toLowerCase(), { name, get: () => h.getFile() });
        } else if (h.kind === 'file') files.set(name.toLowerCase(), { name, get: () => h.getFile() });
        else if (depth < 4 && !name.startsWith('.')) subdirs.push([name, h]);
      }
      if (files.has('song.ini') || CHART_FILES.some((f) => files.has(f))) {
        const s = { id: path || dir.name, path: path || dir.name, folderName: dir.name, files, dir, notesName: 'drum-notes.json', parent: path ? parent : null, entryName: dir.name };
        out.push(s); onFound && onFound(out.length);
      }
      for (const [name, h] of subdirs) await walk(h, path ? path + '/' + name : name, depth + 1, dir);
    }
    await walk(root, '', 0, null);
    return out;
  }
  function scanFileList(list) {
    const byDir = new Map();
    for (const f of list) {
      const rel = f.webkitRelativePath || f.name; const parts = rel.split('/'); parts.shift(); // drop root folder name
      const name = parts.pop(); const dir = parts.join('/');
      if (!byDir.has(dir)) byDir.set(dir, new Map());
      byDir.get(dir).set(name.toLowerCase(), { name, get: async () => f });
    }
    const out = [];
    for (const [dir, files] of byDir) {
      if (files.has('song.ini') || CHART_FILES.some((f) => files.has(f))) out.push({ id: dir || 'root', path: dir, folderName: dir.split('/').pop() || 'Song', files });
    }
    return out;
  }

  async function readMeta(song) {
    if (song.sngHandle && !song.files) { try { await loadSng(song); } catch (e) { console.warn('Bad .sng', song.path, e); song.files = new Map(); } }
    let ini = {};
    const iniF = song.files.get('song.ini');
    if (iniF) { try { const f = await iniF.get(); if (!song.added) song.added = f.lastModified; ini = G.DHChart.parseIni(await f.text()); } catch (e) { /* ignore */ } }
    if (!song.added) { const cf = CHART_FILES.map((n) => song.files.get(n)).find(Boolean); if (cf) { try { song.added = (await cf.get()).lastModified; } catch (e) { /* */ } } }
    const strip = (s) => (s || '').replace(/<[^>]+>/g, '').trim();
    song.ini = ini;
    song.title = strip(ini.name) || song.folderName;
    song.artist = strip(ini.artist) || '';
    song.album = strip(ini.album) || '';
    song.charter = strip(ini.charter || ini.frets) || '';
    song.lengthMs = +ini.song_length || 0;
    song.diffDrums = ini.diff_drums != null ? +ini.diff_drums : -1;
    song.pro = String(ini.pro_drums || '').toLowerCase() === 'true';
    const names = [...song.files.values()].map((f) => f.name);
    if (song.rb3) {
      song.audioFiles = song.files.has('song.mogg') ? ['song.mogg'] : [];
      song.hasDrumStem = !!song.conMeta.tracks.drum && song.conMeta.multitrack;
    } else {
      song.audioFiles = names.filter((n) => G.DHAudio.classifyStem(n));
      song.hasDrumStem = names.some((n) => G.DHAudio.classifyStem(n) === 'drums');
    }
    song.chartFile = CHART_FILES.find((f) => song.files.has(f)) || null;
    song.artFile = ['album.png', 'album.jpg', 'album.jpeg', 'album.webp'].find((f) => song.files.has(f)) || null;
    return song;
  }

  async function loadChart(song) {
    if (!song.chartFile) throw new Error('No notes.mid or notes.chart in this folder');
    const f = await song.files.get(song.chartFile).get();
    if (song.chartFile.endsWith('.chart')) return G.DHChart.fromChart(await f.text(), song.ini || {});
    return G.DHChart.fromMidi(await f.arrayBuffer(), song.ini || {});
  }
  async function loadArt(song) {
    if (!song.artFile) return null;
    try { return await createImageBitmap(await song.files.get(song.artFile).get()); } catch (e) { return null; }
  }
  async function audioFileList(song) {
    const out = [];
    for (const n of song.audioFiles) { const e = song.files.get(n.toLowerCase()); out.push({ name: n, file: await e.get(), mogg: e.mogg }); }
    return out;
  }
  /* chart offset in seconds: song.ini delay (ms) or .chart Offset, plus user's per-song nudge */
  function chartOffsetSec(song, chart) {
    let base = 0;
    if (song.ini && song.ini.delay != null && song.ini.delay !== '') base = (+song.ini.delay || 0) / 1000;
    else if (chart && chart.chartOffset) base = chart.chartOffset;
    const user = LS.get('song:' + song.id, {}).offsetMs || 0;
    return base + user / 1000;
  }

  G.DHLib = { sngIndex, iniFromMeta, scanHandle, scanFileList, readMeta, loadChart, loadArt, audioFileList, chartOffsetSec, kvGet, kvSet, LS };
})(typeof window !== 'undefined' ? window : globalThis);
