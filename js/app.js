/* Drum Chart Hero PC — UI glue (16:9 desktop layout) */
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const { LS } = DHLib;
  const DIFF_LABEL = { expert: 'Expert', hard: 'Hard', medium: 'Medium', easy: 'Easy' };
  const DIFF_ORDER = ['expert', 'hard', 'medium', 'easy'];
  const PREROLL = 3;

  // PC settings live under their own key; first run inherits sync/volume choices from the phone version if it ran here
  const RES = { '1080L': [1920, 1080], '720L': [1280, 720], '1080P': [1080, 1920], '720P': [720, 1280] };
  const settings = Object.assign({ calibMs: 0, lookahead: 1.6, labels: true, doubleKick: true, fiveLane: false, measure: false, drumVol: 100, exFps: 60, metro: false, metroVol: 70, metroAccent: true, masterVol: 100 },
    LS.get('settings', {}), { exRes: '1080L', hwScale: 0.8, focus: false, dimPanels: true, noteScale: 1.8, speak: false, speakLead: 1.0, speakVoice: '', speakVol: 100, speakRate: 1.1, followBand: true, libSort: 'added', audioBuffer: 'playback', outMain: '', outMainLabel: '', bkMode: 'off', bkPair: 4, bkDevice: '', bkDeviceLabel: '', bkVol: 100, bkOffset: 0 }, LS.get('pcSettings', {}));
  if (!RES[settings.exRes]) settings.exRes = '1080L';
  const saveSettings = () => LS.set('pcSettings', settings);
  const audioLogList = LS.get('audioLog', []);
  // persistent audio event log (survives closing the app) for tracking down dropouts
  function audioLog(msg) {
    const line = `${new Date().toLocaleString()} · ${msg}`;
    audioLogList.unshift(line); audioLogList.length = Math.min(audioLogList.length, 60); LS.set('audioLog', audioLogList);
    console.warn('[audio]', msg); const el = document.getElementById('audioLog'); if (el) el.textContent = audioLogList.slice(0, 12).join('\n');
  }

  const engine = new DHAudio.AudioEngine();
  engine.calibMs = settings.calibMs; engine.metroVol = settings.metroVol / 100; engine.masterVol = settings.masterVol / 100;
  const stage = $('#stage');
  const hw = $('#hw');
  const renderer = new DHRenderer.HighwayRenderer(hw);

  let songs = []; const selected = new Set();
  let cur = null; // { song, chart, art, diff, offsetSec, metroBeats }
  let queue = null; // song ids when playing from a playlist
  let raf = 0;

  function show(id) { document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === id)); }
  function toast(msg, ms) { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('on'), ms || 1400); }
  function sizeCanvas(c) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.round(stage.clientWidth * dpr), h = Math.round(stage.clientHeight * dpr);
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; return true; }
    return false;
  }
  function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

  /* ================= LIBRARY ================= */
  const canFolder = !!window.showDirectoryPicker;
  const isTouch = matchMedia('(pointer: coarse)').matches;
  // Songs live only in the Songs folder on disk. The browser remembers which folder (a handle), never the songs.
  let folderSongs = [], root = null;
  try { indexedDB.deleteDatabase('dh-songs'); } catch (e) { /* remove the short-lived in-browser song store */ }
  async function loadFromHandle(handle) {
    root = handle; needsReconnect = false; $('#reopenFolder').style.display = 'none';
    $('#songlist').innerHTML = '<div class="empty">Scanning…</div>';
    const found = await DHLib.scanHandle(handle, (n) => { $('#songlist').innerHTML = `<div class="empty">Scanning… ${n} songs</div>`; });
    await Promise.all(found.map((s) => DHLib.readMeta(s)));
    found.forEach((s) => { s.source = 'folder'; });
    folderSongs = found; mergeSongs();
  }
  function mergeSongs() {
    if ($('#rescanBtn')) $('#rescanBtn').style.display = root && !needsReconnect ? '' : 'none';
    songs = sortSongs([...folderSongs]);
    [...selected].forEach((s) => { if (!songs.includes(s)) selected.delete(s); });
    renderPlaylists(); renderList(); updateStorage();
  }
  const cmp = (a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });
  const noThe = (x) => (x || '').replace(/^the\s+/i, '');
  function sortSongs(list) {
    const by = settings.libSort;
    if (by === 'added') return list.sort((a, b) => (b.added || 0) - (a.added || 0) || cmp(a.artist + a.title, b.artist + b.title));
    if (by === 'title') return list.sort((a, b) => cmp(noThe(a.title), noThe(b.title)) || cmp(a.artist, b.artist));
    const byArtist = (a, b) => cmp(noThe(a.artist), noThe(b.artist)) || cmp(a.title, b.title);
    if (by === 'diff') { const d = (s) => (s.diffDrums >= 0 ? s.diffDrums : 99); return list.sort((a, b) => d(a) - d(b) || byArtist(a, b)); } // easiest first, unrated last
    if (by === 'stem') return list.sort((a, b) => (b.hasDrumStem ? 1 : 0) - (a.hasDrumStem ? 1 : 0) || byArtist(a, b)); // drum stem first, then full mix only
    return list.sort((a, b) => cmp(noThe(a.artist), noThe(b.artist)) || cmp(a.title, b.title));
  }
  function setSort(v) { settings.libSort = v; saveSettings(); songs = sortSongs(songs); renderSortUi(); renderList(); }
  function renderSortUi() { seg($('#libSort'), settings.libSort, setSort); }
  function updateStorage() {
    const el = $('#storageInfo'); if (!el) return;
    el.innerHTML = root ? `📁 <b>${esc(root.name)}</b> · ${folderSongs.length} song${folderSongs.length === 1 ? '' : 's'}` : '';
  }
  function renderList() {
    const q = $('#search').value.trim().toLowerCase();
    const pl = activePlaylist();
    const base = pl ? pl.songs.map((id) => songs.find((s) => s.id === id)).filter(Boolean) : songs;
    const list = base.filter((s) => !q || (s.title + ' ' + s.artist + ' ' + s.album + ' ' + s.charter).toLowerCase().includes(q));
    shownIds = list.map((s) => s.id);
    const el = $('#songlist');
    if (!songs.length) {
      if (needsReconnect && root) {
        el.innerHTML = `<div class="empty reconnect"><div style="font-size:42px">📁</div><b style="font-size:20px">Reconnect your Songs folder “${esc(root.name)}”</b><br>
          <button class="btn primary" id="reconnectBig" style="margin:16px 0 12px;font-size:16px;padding:12px 22px">↻ Open “${esc(root.name)}”</button><br>
          When Chrome asks, choose <b>Allow on every visit</b> and it will open by itself from now on.</div>`;
        $('#reconnectBig').onclick = reconnectFolder; return;
      }
      el.innerHTML = `<div class="empty"><b>${root ? 'No songs in “' + esc(root.name) + '” yet.' : 'No songs yet.'}</b><br><br>${root ? '' : 'Click <b>📁 Songs folder</b> and pick your Clone Hero / Rock Band songs folder.<br>'}Download songs (.zip or .sng), then click <b>＋ Import</b> or drop them on this window.<br>Each import is saved into your Songs folder.<br><br>
        <a class="btn primary" href="https://www.enchor.us/" target="_blank" rel="noopener">🎵 Enchor</a> <a class="btn primary" href="https://rhythmverse.co/" target="_blank" rel="noopener">🎸 Rhythmverse</a>
        ${canFolder ? '' : '<br><br><span style="font-size:.88em">Folder access and video export need <b>Chrome</b> or <b>Edge</b>.</span>'}</div>`;
      updateBatchBtn(); return;
    }
    el.innerHTML = list.map((s) => {
      const len = s.lengthMs ? DHRenderer.fmtTime(s.lengthMs / 1000) : '';
      const dots = s.diffDrums >= 0 ? `<span class="dots" title="Drum difficulty ${s.diffDrums}/6">${[0, 1, 2, 3, 4, 5].map((k) => `<i class="${k < s.diffDrums ? 'on' : ''}"></i>`).join('')}</span>` : '';
      return `<div class="song${selected.has(s) ? ' sel' : ''}" data-i="${songs.indexOf(s)}" tabindex="0">
        ${canFolder ? `<input type="checkbox" tabindex="-1" ${selected.has(s) ? 'checked' : ''} title="Select (Space)">` : ''}
        ${s.artFile ? '<img alt="" data-art>' : '<div class="noart"></div>'}
        <div class="meta"><div class="t">${esc(s.title)}</div><div class="a">${esc(s.artist)}</div>
        <div class="tags">${dots}${len ? `<span class="tag">${len}</span>` : ''}${s.rb3 ? `<span class="tag rb3" title="Rock Band 3 file${s.packSize > 1 ? ' (pack of ' + s.packSize + ')' : ''}">RB3</span>` : ''}${s.hasDrumStem ? '<span class="tag good">DRUM STEM</span>' : '<span class="tag warn">FULL MIX ONLY</span>'}${!s.chartFile ? '<span class="tag warn">NO CHART</span>' : ''}${s.charter ? `<span class="charter">${esc(s.charter)}</span>` : ''}</div></div>
        <button class="addpl" title="Add to playlist" aria-label="Add to playlist">＋</button>
        ${pl ? '<button class="del" data-unlist title="Remove from this playlist" aria-label="Remove from playlist">−</button>' : ''}</div>`;
    }).join('') || (pl && !base.length
      ? '<div class="empty"><b>This playlist is empty.</b><br><br>Go to <b>All songs</b> and tap <b>＋</b> on a song to add it here.</div>'
      : '<div class="empty">No matches.</div>');
    el.querySelectorAll('.song').forEach((card) => {
      const s = songs[+card.dataset.i];
      const cb = card.querySelector('input');
      if (cb) cb.addEventListener('click', (e) => { e.stopPropagation(); e.target.checked ? selected.add(s) : selected.delete(s); card.classList.toggle('sel', e.target.checked); updateBatchBtn(); });
      const del = card.querySelector('.del');
      if (del && del.hasAttribute('data-unlist')) del.addEventListener('click', (e) => {
        e.stopPropagation(); pl.songs = pl.songs.filter((id) => id !== s.id); savePlaylists(); renderPlaylists(); renderList();
        toast('Removed from ' + pl.name);
      });
      card.querySelector('.addpl').addEventListener('click', (e) => { e.stopPropagation(); openAddToPlaylist(s); });
      card.addEventListener('click', () => { lastOpenedId = s.id; queue = pl ? shownIds.slice() : null; openSong(s); });
      const img = card.querySelector('img[data-art]');
      if (img) artObserver.observe(img), img._song = s;
    });
    updateBatchBtn();
  }
  const artObserver = new IntersectionObserver((entries) => {
    for (const en of entries) {
      if (!en.isIntersecting) continue; artObserver.unobserve(en.target);
      const s = en.target._song;
      (s._artUrl ? Promise.resolve(s._artUrl) : s.files.get(s.artFile).get().then((f) => (s._artUrl = URL.createObjectURL(f)))).then((u) => { en.target.src = u; });
    }
  }, { root: $('#songlist'), rootMargin: '200px' });
  function updateBatchBtn() {
    const b = $('#batchBtn'); b.disabled = !selected.size; b.textContent = selected.size ? `⬇ Export ${selected.size}` : '⬇ Export selected';
    const d = $('#deleteSel'); d.style.display = selected.size ? '' : 'none'; d.textContent = `🗑 Delete ${selected.size}`;
    $('#clearSel').style.display = selected.size ? '' : 'none';
  }
  $('#clearSel').addEventListener('click', () => { selected.clear(); renderList(); updateBatchBtn(); });
  /* delete selected songs from the Songs folder (permanent: browsers can't use the Recycle Bin) */
  $('#deleteSel').addEventListener('click', async () => {
    const list = [...selected]; if (!list.length) return;
    const names = list.slice(0, 6).map((s) => '• ' + (s.artist ? s.artist + ' - ' : '') + s.title).join('\n') + (list.length > 6 ? `\n…and ${list.length - 6} more` : '');
    if (!confirm(`Permanently delete ${list.length} song${list.length === 1 ? '' : 's'} from your Songs folder “${root ? root.name : ''}”?\n\n${names}\n\nThis deletes the files from your disk and can't be undone (they don't go to the Recycle Bin).`)) return;
    try { if (root && root.requestPermission && (await root.requestPermission({ mode: 'readwrite' })) !== 'granted') { toast('Chrome needs permission to change the Songs folder'); return; } } catch (e) { /* */ }
    let ok = 0; const fails = [];
    for (const s of list) {
      try {
        if (!s.parent) throw new Error('it is the Songs folder itself');
        await s.parent.removeEntry(s.entryName, { recursive: true });
        if (s.sngHandle) { try { await s.parent.removeEntry(s.notesName); } catch (e) { /* no notes */ } }
        playlists.forEach((p) => { p.songs = p.songs.filter((id) => id !== s.id); });
        try { localStorage.removeItem('dh:song:' + s.id); localStorage.removeItem('dh:notes:' + s.id); } catch (e) { /* */ }
        ok++;
      } catch (e) { fails.push(`${s.title}: ${e.message}`); }
    }
    savePlaylists(); selected.clear();
    await loadFromHandle(root);
    toast(`Deleted ${ok} song${ok === 1 ? '' : 's'}` + (fails.length ? ` · ${fails.length} failed` : ''), 2500);
    if (fails.length) alert('Could not delete:\n' + fails.join('\n'));
  });
  renderSortUi();
  $('#rescanBtn').addEventListener('click', () => { if (root) loadFromHandle(root).then(() => toast(`${folderSongs.length} songs in “${root.name}”`)); });

  /* ---- keyboard: arrows move between songs, Enter opens, Space ticks (for a keyboard across the room) ---- */
  let lastOpenedId = null;
  const cards = () => [...$('#songlist').querySelectorAll('.song')];
  function moveFocus(dir) {
    const cs = cards(); if (!cs.length) return;
    const i = cs.indexOf(document.activeElement);
    if (i < 0) { cs[0].focus(); return; }
    const cols = Math.max(1, cs.filter((c) => c.offsetTop === cs[0].offsetTop).length);
    let j = i;
    if (dir === 'left') j = i - 1; else if (dir === 'right') j = i + 1;
    else if (dir === 'up') j = i - cols; else if (dir === 'down') j = i + cols;
    else if (dir === 'home') j = 0; else if (dir === 'end') j = cs.length - 1;
    else if (dir === 'pgup') j = i - cols * 3; else if (dir === 'pgdn') j = i + cols * 3;
    cs[Math.max(0, Math.min(cs.length - 1, j))].focus();
  }
  document.addEventListener('keydown', (e) => {
    if (!$('#lib').classList.contains('active') || anySheet() || $('#findMenu').classList.contains('on')) return;
    const inSearch = document.activeElement === $('#search');
    if (inSearch) { if (e.key === 'ArrowDown' || e.key === 'Enter') { e.preventDefault(); moveFocus('home'); } return; }
    if (document.activeElement && document.activeElement.tagName === 'INPUT') return;
    const map = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down', Home: 'home', End: 'end', PageUp: 'pgup', PageDown: 'pgdn' };
    const card = document.activeElement && document.activeElement.classList && document.activeElement.classList.contains('song') ? document.activeElement : null;
    if (map[e.key]) { e.preventDefault(); moveFocus(map[e.key]); }
    else if (card && e.key === 'Enter') { e.preventDefault(); card.click(); }
    else if (card && e.key === ' ') { e.preventDefault(); const cb = card.querySelector('input[type=checkbox]'); if (cb) cb.click(); }
    else if (e.key === '/') { e.preventDefault(); $('#search').focus(); }
    else if ((e.key === 'f' || e.key === 'F') && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); toggleFullscreen(); }
  });
  function refocusLastSong() {
    const c = lastOpenedId && cards().find((x) => songs[+x.dataset.i] && songs[+x.dataset.i].id === lastOpenedId);
    if (c) { c.focus({ preventScroll: true }); c.scrollIntoView({ block: 'nearest' }); }
  }

  /* ---- search box clear (x) ---- */
  const syncClear = () => { $('#searchClear').style.display = $('#search').value ? '' : 'none'; };
  $('#search').addEventListener('input', syncClear);
  $('#searchClear').addEventListener('click', () => { $('#search').value = ''; syncClear(); renderList(); $('#search').focus(); });

  /* ---- Find songs menu ---- */
  $('#findBtn').addEventListener('click', (e) => { e.stopPropagation(); $('#findMenu').classList.toggle('on'); if ($('#findMenu').classList.contains('on')) $('#findMenu a').focus(); });
  document.addEventListener('click', (e) => { if (!e.target.closest('#findMenu')) $('#findMenu').classList.remove('on'); });
  $('#findMenu').addEventListener('keydown', (e) => {
    const as = [...$('#findMenu').querySelectorAll('a')]; const i = as.indexOf(document.activeElement);
    if (e.key === 'Escape') { $('#findMenu').classList.remove('on'); $('#findBtn').focus(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); as[(i + 1) % as.length].focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); as[(i - 1 + as.length) % as.length].focus(); }
  });
  $('#findMenu').querySelectorAll('a').forEach((a) => a.addEventListener('click', () => $('#findMenu').classList.remove('on')));

  $('#search').addEventListener('input', renderList);
  document.addEventListener('keydown', (e) => {
    if (!$('#lib').classList.contains('active') || anySheet()) return;
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyF') { e.preventDefault(); $('#search').focus(); $('#search').select(); }
    else if (e.key === 'Escape' && document.activeElement === $('#search')) { $('#search').value = ''; syncClear(); renderList(); $('#search').blur(); }
  });
  if (!canFolder) { $('#pickFolder').style.display = 'none'; $('#batchBtn').style.display = 'none'; }
  let needsReconnect = false;
  // Chrome needs one click per session to re-allow a saved folder, unless you chose "Allow on every visit"
  async function reconnectFolder() {
    try { if ((await root.requestPermission({ mode: 'readwrite' })) === 'granted') { needsReconnect = false; loadFromHandle(root); } }
    catch (e) { alert(e.message); }
  }
  async function pickRoot() {
    const h = await window.showDirectoryPicker({ id: 'dh-songs', mode: 'readwrite' });
    DHLib.kvSet('root', h).catch(() => {});
    await loadFromHandle(h); return h;
  }
  $('#pickFolder').addEventListener('click', async () => {
    try { await pickRoot(); } catch (e) { if (e.name !== 'AbortError') alert('Could not open folder: ' + e.message); }
  });
  const perm = async (h, mode) => { try { return h.queryPermission ? await h.queryPermission({ mode }) : 'granted'; } catch (e) { return 'prompt'; } };
  if (canFolder) (async () => {
    try {
      const h = await DHLib.kvGet('root'); if (!h) return mergeSongs();
      if ((await perm(h, 'read')) === 'granted') return loadFromHandle(h);
      root = h; needsReconnect = true; const b = $('#reopenFolder'); b.style.display = ''; b.textContent = `↻ Reopen “${h.name}”`;
      b.onclick = reconnectFolder;
      mergeSongs();
    } catch (e) { mergeSongs(); }
  })();
  else setTimeout(mergeSongs);

  /* ---- playlists ---- */
  let playlists = LS.get('playlists', []); // [{ id, name, songs: [songId] }]
  let activePl = LS.get('activePl', null);
  let shownIds = [];
  const savePlaylists = () => LS.set('playlists', playlists);
  const activePlaylist = () => playlists.find((p) => p.id === activePl) || null;
  function setActivePlaylist(id) { activePl = id; LS.set('activePl', id); renderPlaylists(); renderList(); $('#songlist').scrollTop = 0; }
  function createPlaylist(name) {
    const p = { id: 'pl' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: name.trim().slice(0, 60), songs: [] };
    playlists.push(p); savePlaylists(); return p;
  }
  function renderPlaylists() {
    const pl = activePlaylist(); if (!pl && activePl) activePl = null;
    const have = new Set(songs.map((s) => s.id));
    const count = (p) => p.songs.filter((id) => have.has(id)).length;
    $('#plbar').innerHTML = `<button class="chip ${pl ? '' : 'on'}" data-pl="">All songs<small>${songs.length}</small></button>`
      + playlists.map((p) => `<button class="chip ${pl === p ? 'on' : ''}" data-pl="${p.id}">${esc(p.name)}<small>${count(p)}</small></button>`).join('')
      + '<button class="chip add" id="newPlChip">＋ New playlist</button>';
    $('#plbar').querySelectorAll('[data-pl]').forEach((b) => b.addEventListener('click', () => setActivePlaylist(b.dataset.pl || null)));
    $('#newPlChip').addEventListener('click', () => askName('New playlist', '', (name) => { const p = createPlaylist(name); setActivePlaylist(p.id); toast('Click ＋ on songs in All songs to add them', 2400); }));
    const head = $('#plhead');
    head.classList.toggle('on', !!pl);
    if (pl) {
      head.innerHTML = `<h3>${esc(pl.name)}</h3><button class="btn" id="plRename">✎ Rename</button><button class="btn" id="plDelete">🗑 Delete</button>`;
      $('#plRename').onclick = () => askName('Rename playlist', pl.name, (name) => { pl.name = name; savePlaylists(); renderPlaylists(); });
      $('#plDelete').onclick = () => {
        if (!confirm(`Delete the playlist “${pl.name}”? (The songs stay in your library.)`)) return;
        playlists = playlists.filter((p) => p !== pl); savePlaylists(); setActivePlaylist(null);
      };
    } else head.innerHTML = '';
  }
  function askName(title, initial, onSave) {
    const sh = $('#nameSheet'), inp = $('#nameInput');
    $('#nameTitle').textContent = title; inp.value = initial || ''; sh.classList.add('on');
    setTimeout(() => inp.focus(), 50);
    const done = (ok) => {
      const v = inp.value.trim();
      if (ok && !v) { inp.focus(); return; }
      sh.classList.remove('on'); $('#nameSave').onclick = $('#nameCancel').onclick = inp.onkeydown = null;
      if (ok) onSave(v);
    };
    $('#nameSave').onclick = () => done(true); $('#nameCancel').onclick = () => done(false);
    inp.onkeydown = (e) => { if (e.key === 'Enter') done(true); else if (e.key === 'Escape') done(false); };
  }
  let addPlSong = null;
  function openAddToPlaylist(song) {
    addPlSong = song; $('#addPlTitle').textContent = `Add “${song.title}” to…`; $('#addPlNew').value = '';
    renderAddPl(); $('#addPlSheet').classList.add('on');
  }
  function renderAddPl() {
    const s = addPlSong; const el = $('#addPlList');
    el.innerHTML = playlists.length ? playlists.map((p) => `<label class="plrow"><input type="checkbox" data-id="${p.id}" ${p.songs.includes(s.id) ? 'checked' : ''}><span>${esc(p.name)}</span><small>${p.songs.length}</small></label>`).join('')
      : '<p class="note">No playlists yet. Name one below to create it and add this song.</p>';
    el.querySelectorAll('input').forEach((cb) => cb.addEventListener('change', () => {
      const p = playlists.find((x) => x.id === cb.dataset.id); if (!p) return;
      if (cb.checked) { if (!p.songs.includes(s.id)) p.songs.push(s.id); } else p.songs = p.songs.filter((id) => id !== s.id);
      savePlaylists(); renderAddPl();
    }));
  }
  function addPlCreate() {
    const v = $('#addPlNew').value.trim(); if (!v) { $('#addPlNew').focus(); return; }
    const p = createPlaylist(v); p.songs.push(addPlSong.id); savePlaylists(); $('#addPlNew').value = ''; renderAddPl();
    toast('Added to ' + p.name);
  }
  $('#addPlCreate').addEventListener('click', addPlCreate);
  $('#addPlNew').addEventListener('keydown', (e) => { if (e.key === 'Enter') addPlCreate(); });
  const closeAddPl = () => { $('#addPlSheet').classList.remove('on'); renderPlaylists(); renderList(); };
  $('#addPlDone').addEventListener('click', closeAddPl);
  $('#addPlSheet').addEventListener('click', (e) => { if (e.target.id === 'addPlSheet') closeAddPl(); });
  $('#nameSheet').addEventListener('click', (e) => { if (e.target.id === 'nameSheet') $('#nameCancel').click(); });

  /* ---- import: unzip .zip / .sng into the Songs folder ---- */
  let pendingFiles = null;
  async function writable() { return root && (await perm(root, 'readwrite')) === 'granted'; }
  // Picking a folder or granting permission each need their own click, so this small dialog walks through it.
  function folderStep(files) {
    pendingFiles = files || null;
    const go = $('#fdGo');
    if (!canFolder) { alert('Importing needs Chrome or Edge (to save into your Songs folder).'); return; }
    if (!root) {
      $('#fdTitle').textContent = 'Choose your Songs folder';
      $('#fdNote').innerHTML = 'Imported songs are unzipped into your Songs folder on this PC, next to your other songs. Nothing is stored in the browser.<br><br>When Chrome asks, allow it to <b>edit files</b> in that folder so it can save the songs there.';
      go.textContent = '📁 Choose Songs folder';
      go.onclick = async () => { try { await pickRoot(); afterFolder(); } catch (e) { if (e.name !== 'AbortError') alert(e.message); } };
    } else {
      $('#fdTitle').textContent = `Allow saving to “${root.name}”`;
      $('#fdNote').innerHTML = `Imported songs are unzipped into <b>${esc(root.name)}</b>. Chrome needs your OK to save files there (once per session).`;
      go.textContent = 'Allow';
      go.onclick = async () => { try { if ((await root.requestPermission({ mode: 'readwrite' })) === 'granted') { if (!folderSongs.length) loadFromHandle(root); afterFolder(); } } catch (e) { alert(e.message); } };
    }
    $('#folderSheet').classList.add('on');
  }
  function afterFolder() {
    const go = $('#fdGo');
    if (pendingFiles) { const f = pendingFiles; pendingFiles = null; $('#folderSheet').classList.remove('on'); importFiles(f); return; }
    $('#fdTitle').textContent = 'Ready'; $('#fdNote').innerHTML = `Songs will be saved into <b>${esc(root.name)}</b>. Now pick the .zip / .sng files.`;
    go.textContent = '＋ Choose .zip / .sng files';
    go.onclick = () => { $('#folderSheet').classList.remove('on'); $('#importInput').click(); };
  }
  $('#fdCancel').addEventListener('click', () => { pendingFiles = null; $('#folderSheet').classList.remove('on'); });
  $('#importBtn').addEventListener('click', async () => { if (await writable()) $('#importInput').click(); else folderStep(); });
  $('#importInput').addEventListener('change', async (e) => {
    const fs = [...e.target.files]; e.target.value = ''; if (!fs.length) return;
    if (await writable()) importFiles(fs); else folderStep(fs);
  });
  // drag and drop .zip / .sng onto the library
  const lib = $('#lib'); let dragDepth = 0;
  lib.addEventListener('dragenter', (e) => { if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); dragDepth++; lib.classList.add('dropping'); } });
  lib.addEventListener('dragover', (e) => { if ([...e.dataTransfer.types].includes('Files')) e.preventDefault(); });
  lib.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; lib.classList.remove('dropping'); } });
  lib.addEventListener('drop', async (e) => {
    e.preventDefault(); dragDepth = 0; lib.classList.remove('dropping');
    const fs = [...e.dataTransfer.files].filter((f) => /\.(zip|sng)$/i.test(f.name) || !/\.[a-z0-9]{1,5}$/i.test(f.name) || /rb3con$|\.con$/i.test(f.name));
    if (!fs.length) { toast('Drop .zip, .sng or Rock Band song files to import'); return; }
    if (await writable()) importFiles(fs); else folderStep(fs);
  });

  async function importFiles(files) {
    const sheet = $('#importSheet'); const logEl = $('#imLog'); const bar = $('#imBar');
    sheet.classList.add('on'); logEl.textContent = ''; $('#imClose').disabled = true; $('#imTitle').textContent = `Importing into “${root.name}”…`; $('#imOpen').style.display = 'none';
    const lg = (m) => { logEl.textContent += m + '\n'; logEl.scrollTop = 1e9; };
    let ok = 0, skip = 0, n = 0; const done = [];
    for (const f of files) {
      n++; bar.style.width = (100 * (n - 1) / files.length) + '%';
      try {
        const res = await DHImport.importFile(f, root, (m) => { $('#imStatus').textContent = m; });
        for (const r of res) {
          if (r.skipped) { skip++; lg('• ' + r.folder + ' — already in your Songs folder, left as is'); }
          else { ok++; done.push(r.folder); lg('✓ ' + r.folder); }
        }
      } catch (e) { console.error(e); lg('✗ ' + f.name + ': ' + (e.message || e)); }
    }
    bar.style.width = '100%'; $('#imStatus').textContent = '';
    $('#imTitle').textContent = ok ? `Imported ${ok} song${ok === 1 ? '' : 's'}` : (skip ? 'Already in your Songs folder' : 'Nothing imported');
    $('#imClose').disabled = false;
    await loadFromHandle(root);
    const target = done[0] || null;
    if (files.length === 1 && ok + skip === 1) {
      const name = target || logEl.textContent.match(/^• (.*) — /m)?.[1];
      const s = folderSongs.find((x) => x.path === name || x.path.startsWith(name + '/'));
      if (s) { $('#imOpen').style.display = ''; $('#imOpen').onclick = () => { sheet.classList.remove('on'); openSong(s); }; }
    }
  }
  $('#imClose').addEventListener('click', () => $('#importSheet').classList.remove('on'));

  /* ================= PLAYER ================= */
  function loading(on, text) { $('#loading').classList.toggle('on', on); if (text) $('#loadingText').textContent = text; }

  /* If the chart's beat grid drifts away from the band (fixed-tempo charts of songs played without a click),
     use the band's real beats for the metronome, beat lines and note snapping. */
  function followBand(song, chart, diffs) {
    chart.gridBeats = chart.gridBeats || chart.beats;
    chart.beats = chart.gridBeats; chart.followsBand = null;
    if (settings.followBand === false || !window.DHBeats) return;
    try {
      const off = DHLib.chartOffsetSec(song, chart), t0 = performance.now();
      const notes = (chart.difficulties.expert || chart.difficulties[diffs[0]] || []).map((n) => ({ time: n.time + off, lane: n.lane }));
      const r = DHBeats.analyze(chart.gridBeats.map((b) => ({ ...b, time: b.time + off })), notes, [engine.restBuf, engine.drumsBuf]);
      if (r.use === 'band') {
        chart.beats = r.beats.map((b) => ({ ...b, time: b.time - off }));
        chart.followsBand = r;
        audioLog(`Beat grid of “${song.title}” drifts from the band (90% within ${r.driftMs} ms, worst ${r.maxMs} ms): metronome follows the band (${Math.round(performance.now() - t0)} ms to analyse)`);
        setTimeout(() => toast(`This chart's beat grid drifts from the band (up to ${r.maxMs} ms): the metronome follows the band`, 4000), 2200);
      }
    } catch (e) { console.warn('beat analysis failed', e); chart.beats = chart.gridBeats; }
  }

  async function openSong(song, opts) {
    opts = opts || {};
    if (!opts.autoplay && !settings.focus) { settings.focus = true; saveSettings(); $('#player').classList.add('focus'); } // songs always open with panels hidden; H shows them
    show('player'); pushNav('player'); sizeCanvas(hw); loading(true, 'Loading chart…');
    engine.stop();
    try {
      const chart = await DHLib.loadChart(song);
      const diffs = DIFF_ORDER.filter((d) => chart.difficulties[d]);
      if (!diffs.length) throw new Error('This chart has no drum part.');
      const saved = LS.get('song:' + song.id, {});
      const diff = diffs.includes(saved.diff) ? saved.diff : diffs[0];
      const art = await DHLib.loadArt(song);
      loading(true, 'Decoding audio…');
      const info = await engine.load(await DHLib.audioFileList(song), (t) => loading(true, t));
      if (!info.stems.length) throw new Error('No playable audio files found (song.opus, drums.opus…).');
      if (!outputsApplied || outErr) await applyOutputs(true, true);
      closeEditor();
      followBand(song, chart, diffs);
      cur = { song, chart, art, diff, diffs, offsetSec: DHLib.chartOffsetSec(song, chart), metroBeats: buildMetroBeats(chart.beats || []), secIdx: -2, annots: await loadAnnots(song) };
      fillSongPanel(); applySong(); renderSections(); renderNotesList(); syncQuick();
      const mb = $('#mixbox'); const dv = $('#drumVol');
      mb.classList.toggle('disabled', !info.hasDrumStem); dv.disabled = !info.hasDrumStem;
      mb.title = info.hasDrumStem ? 'Blend between full mix and drumless mix' : 'This song has no separate drums track, so drums can\'t be removed';
      if (info.hasDrumStem) { dv.value = settings.drumVol; engine.setDrumVolume(settings.drumVol / 100); $('#drumVal').textContent = settings.drumVol + '%'; }
      else { dv.value = 100; engine.setDrumVolume(1); $('#drumVal').textContent = 'NO DRUM STEM'; }
      engine.startPos = -PREROLL; engine.playing = false;
      loading(false); setPlayIcon(); updateNextBtn();
      startLoop();
      audioLog(`Opened “${song.artist ? song.artist + ' - ' : ''}${song.title}” · ${engine.describe()}` + (settings.bkMode !== 'off' ? ` · drumless → ${settings.bkMode === 'channels' ? 'outputs ' + (settings.bkPair + 1) + '–' + (settings.bkPair + 2) : 'second device'}` : ''));
      if (opts.autoplay) togglePlay(); else toast(isTouch ? 'Tap ▶ to play' : 'Press Space to play', 1800);
    } catch (e) {
      console.error(e); loading(false); backToLibrary(); alert('Could not open song: ' + e.message);
    }
  }
  /* ---- playlist "next" ---- */
  function nextInQueue() {
    if (!queue || !cur) return null;
    const i = queue.indexOf(cur.song.id);
    for (let k = i + 1; k < queue.length; k++) { const s = songs.find((x) => x.id === queue[k]); if (s) return s; }
    return null;
  }
  function updateNextBtn() { const n = nextInQueue(); const b = $('#nextBtn'); b.style.display = n ? '' : 'none'; if (n) b.title = 'Next: ' + n.title; }
  $('#nextBtn').addEventListener('click', () => { const n = nextInQueue(); if (n) openSong(n, { autoplay: true }); });

  /* ---- metronome: clicks scheduled on the audio clock, locked to the chart's tempo map ---- */
  function buildMetroBeats(beats) {
    const B = beats.map((b) => ({ time: b.time, acc: b.kind === 'measure' }));
    if (B.length > 1) { // extend backwards through the count-in
      const iv = B[1].time - B[0].time; const m = B.findIndex((b, i) => i > 0 && b.acc); const bpb = m > 0 ? m : 4;
      for (let k = 1; iv > 0.15 && B[0].time - iv > -PREROLL - 1; k++) B.unshift({ time: B[0].time - iv, acc: k % bpb === 0 });
    }
    return B;
  }
  let metroIdx = -1;
  function metroTick() {
    if (!settings.metro || !engine.playing || !cur || !cur.metroBeats) return;
    const now = engine.ctx.currentTime; const B = cur.metroBeats; const off = cur.offsetSec;
    if (metroIdx < 0) {
      const posNow = engine.startPos + Math.max(0, now - engine.startCtx);
      metroIdx = 0; while (metroIdx < B.length && B[metroIdx].time + off < posNow + 0.01) metroIdx++;
    }
    while (metroIdx < B.length) {
      const when = engine.ctxTimeOf(B[metroIdx].time + off);
      if (when > now + 0.3) break;
      if (when >= now - 0.005) engine.click(when, settings.metroAccent && B[metroIdx].acc);
      metroIdx++;
    }
  }
  function resetMetro() { metroIdx = -1; engine.stopClicks(); }
  function setMetro(on) {
    settings.metro = on; saveSettings(); resetMetro();
    if ($('#optMetro')) $('#optMetro').checked = on;
    if ($('#qMetro')) $('#qMetro').checked = on;
    toast(on ? 'Metronome on' : 'Metronome off');
  }

  /* where the highway goes: centred in the gap between the side panels, as tall as the screen allows */
  function highwayLayout() {
    if (settings.focus) return { hwAvailW: null, hwCx: null, annotRight: null }; // renderer leaves room for its own header column
    // offsets ignore the slide-in transform, so this is right even mid-animation
    const lp = $('#leftPanel'), rp = $('#rightPanel'); const k = hw.width / Math.max(1, hw.clientWidth);
    const l = lp.offsetLeft + lp.offsetWidth, r = rp.offsetLeft;
    if (!(r - l > 50)) return { hwAvailW: null, hwCx: null, annotRight: null };
    // when the song has notes, keep a strip on the right of the highway for them
    const gut = cur && cur.annots && cur.annots.length ? Math.min((r - l) * 0.42, Math.max(150, (r - l) * 0.16 * settings.noteScale)) : 0;
    return { hwAvailW: Math.max(60, (r - l - 48 - gut) * k), hwCx: (l + r - gut) / 2 * k, annotRight: (r - 14) * k };
  }
  function applySong() {
    if (!cur) return;
    renderer.setOptions(Object.assign({ noteScale: settings.noteScale, lookahead: settings.lookahead, labels: settings.labels, measureNumbers: settings.measure, hwScale: settings.hwScale,
      header: settings.focus, progress: settings.focus }, highwayLayout()));
    renderer.setSong({ annotations: cur.annots, chart: cur.chart, diff: cur.diff, noDoubleKick: !settings.doubleKick, fiveLane: settings.fiveLane === true, title: cur.song.title, artist: cur.song.artist, art: cur.art, duration: engine.duration, diffLabel: DIFF_LABEL[cur.diff] });
  }
  function startLoop() {
    cancelAnimationFrame(raf);
    let lastUi = 0;
    const loop = (ts) => {
      if (sizeCanvas(hw)) applySong();
      const t = engine.time();
      renderer.draw(t - cur.offsetSec);
      if (ed) positionEditor(t - cur.offsetSec);
      speech.tick(t - cur.offsetSec);
      metroTick();
      if (engine.playing && t > engine.duration + 1) { engine.pause(); engine.startPos = engine.duration; setPlayIcon(); showUi(); releaseWake(); }
      if (ts - lastUi > 120) {
        lastUi = ts;
        if (!seeking) $('#seek').value = Math.round(1000 * Math.max(0, t) / Math.max(1, engine.duration));
        $('#timeLbl').innerHTML = `${DHRenderer.fmtTime(Math.max(0, t))}<small>/ ${DHRenderer.fmtTime(engine.duration)}</small>`;
        updateSection(t - cur.offsetSec);
        updateBkStat();
        const sick = engine.health(); if (sick) recoverAudio(sick);
        while (engine.notes.length) audioLog(engine.notes.shift());
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
  }
  function togglePlay() {
    if (!cur) return;
    speech.reset();
    if (engine.playing) { engine.pause(); showUi(); releaseWake(); }
    else { if (ed) closeEditor(); let p = engine.startPos; if (p >= engine.duration - 0.5) p = -PREROLL; engine.play(p); resetMetro(); hideUiSoon(); keepAwake(); }
    setPlayIcon();
  }
  function setPlayIcon() {
    $('#player').classList.toggle('paused', !engine.playing);
    $('#playBtn').innerHTML = engine.playing
      ? '<svg viewBox="0 0 24 24"><rect x="5" y="4" width="5" height="16" rx="1"/><rect x="14" y="4" width="5" height="16" rx="1"/></svg>'
      : '<svg viewBox="0 0 24 24"><path d="M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z"/></svg>';
  }
  function seekTo(pos) {
    pos = Math.max(-PREROLL, Math.min(engine.duration, pos));
    speech.reset();
    if (engine.playing) { engine.play(pos); resetMetro(); } else engine.startPos = pos;
  }
  let seeking = false;
  $('#seek').addEventListener('input', (e) => { seeking = true; seekTo(e.target.value / 1000 * engine.duration); });
  $('#seek').addEventListener('change', () => { seeking = false; });
  $('#playBtn').addEventListener('click', togglePlay);
  $('#drumVol').addEventListener('input', (e) => { const v = +e.target.value; settings.drumVol = v; saveSettings(); engine.setDrumVolume(v / 100); $('#drumVal').textContent = v + '%'; });
  $('#backBtn').addEventListener('click', () => (history.state && history.state.dh ? history.back() : backToLibrary()));
  function backToLibrary() { closeEditor(); speech.reset(); engine.stop(); releaseWake(); cancelAnimationFrame(raf); cur = null; queue = null; $('#player').classList.remove('dim'); show('lib'); setTimeout(refocusLastSong, 50); }

  /* Android back button / browser history */
  function pushNav(name) { if (!history.state || history.state.dh !== name) history.pushState({ dh: name }, ''); }
  window.addEventListener('popstate', () => {
    document.querySelectorAll('.sheet.on').forEach((x) => { if (!exporting) x.classList.remove('on'); });
    if ($('#player').classList.contains('active')) backToLibrary();
  });

  /* keep the screen on while playing */
  let wakeLock = null;
  async function keepAwake() { try { if ('wakeLock' in navigator && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); } } catch (e) { /* ignore */ } }
  function releaseWake() { try { wakeLock && wakeLock.release(); } catch (e) { /* */ } wakeLock = null; }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && cur && engine.playing) { togglePlay(); }
  });

  /* ================= HIGHWAY: drag to scrub, click a beat to add a note ================= */
  const viewTime = () => engine.time() - cur.offsetSec; // chart time at the strike line
  function setViewTime(tc) { seekTo(tc + cur.offsetSec + engine.calibMs / 1000); }
  const canvasXY = (e) => { const r = hw.getBoundingClientRect(), k = hw.width / Math.max(1, r.width); return { x: (e.clientX - r.left) * k, y: (e.clientY - r.top) * k, k }; };
  let ptr = null;
  hw.addEventListener('pointerdown', (e) => {
    if (!cur || anySheet() || e.button > 0) return;
    const p = canvasXY(e);
    const bar = renderer.progressAt(p.x, p.y);
    ptr = { id: e.pointerId, cx: e.clientX, cy: e.clientY, p, moved: false, wasPlaying: engine.playing, grab: viewTime() + renderer.dtAtY(p.y), bar: bar != null };
    if (ptr.bar) seekTo(bar * engine.duration); // progress bar (panels hidden): tap = jump, drag = scrub
    try { hw.setPointerCapture(e.pointerId); } catch (err) { /* */ }
  });
  hw.addEventListener('pointermove', (e) => {
    if (!ptr || e.pointerId !== ptr.id) return;
    if (ptr.bar) { const c = canvasXY(e); const f = renderer.progressAt(c.x, renderer.canvas.height - renderer.canvas.height * (renderer.geom().land ? 0.026 : 0.022)); if (f != null) seekTo(f * engine.duration); return; }
    if (!ptr.moved) {
      if (Math.hypot(e.clientX - ptr.cx, e.clientY - ptr.cy) < 6) return;
      ptr.moved = true; if (engine.playing) togglePlay(); // dragging pauses
      ptr.grab = viewTime() + renderer.dtAtY(ptr.p.y); $('#player').classList.add('dragging');
    }
    setViewTime(ptr.grab - renderer.dtAtY(canvasXY(e).y)); // keep the spot you grabbed under the pointer
  });
  const endPtr = (e) => {
    if (!ptr || e.pointerId !== ptr.id) return; const p = ptr; ptr = null; $('#player').classList.remove('dragging');
    if (p.bar || p.moved || e.type === 'pointercancel') return;
    if (p.wasPlaying) togglePlay(); else clickHighway(p.p.x, p.p.y);
  };
  hw.addEventListener('pointerup', endPtr); hw.addEventListener('pointercancel', endPtr);
  // mouse wheel while paused: step one beat at a time
  let wheelAcc = 0;
  hw.addEventListener('wheel', (e) => {
    if (!cur || engine.playing || anySheet()) return; e.preventDefault();
    wheelAcc += e.deltaY; if (Math.abs(wheelAcc) < 40) return;
    const dir = Math.sign(wheelAcc); wheelAcc = 0; stepBeat(dir);
  }, { passive: false });
  function stepBeat(dir) {
    const B = cur.chart.beats || []; const tc = viewTime(); let tgt = null;
    if (dir > 0) { for (const b of B) if (b.time > tc + 0.005) { tgt = b.time; break; } }
    else for (let i = B.length - 1; i >= 0; i--) if (B[i].time < tc - 0.005) { tgt = B[i].time; break; }
    if (tgt != null) setViewTime(tgt);
  }

  /* bar / beat names, drummer style: "Bar 12 · 3&" */
  function beatLabel(time) {
    const B = (cur && cur.chart.beats) || []; if (!B.length) return DHRenderer.fmtTime(Math.max(0, time));
    let lo = 0, hi = B.length; while (lo < hi) { const m = (lo + hi) >> 1; if (B[m].time <= time + 1e-4) lo = m + 1; else hi = m; }
    const i = lo - 1; if (i < 0) return 'Count-in';
    let k = i; while (k > 0 && B[k].kind !== 'measure') k--;
    let sub = ''; const nx = B[i + 1];
    if (nx) {
      const f = (time - B[i].time) / (nx.time - B[i].time);
      if (f > 0.06) { const c = [[0.25, 'e'], [1 / 3, 'trip'], [0.5, '&'], [2 / 3, 'let'], [0.75, 'a']].sort((a, b) => Math.abs(a[0] - f) - Math.abs(b[0] - f))[0]; sub = Math.abs(c[0] - f) < 0.05 ? c[1] : '+'; }
    }
    return `Bar ${B[i].measure} · ${i - k + 1}${sub}`;
  }
  // the beat or note nearest to a point on the highway
  function snapAtY(y) {
    const tc = viewTime(), look = settings.lookahead;
    const cands = [];
    for (const b of cur.chart.beats || []) { if (b.time < tc - 0.4) continue; if (b.time > tc + look) break; cands.push(b.time); }
    for (const n of renderer.notes || []) { if (n.time < tc - 0.4) continue; if (n.time > tc + look) break; cands.push(n.time); }
    let best = null, bd = Infinity;
    for (const c of cands) { const d = Math.abs(renderer.yAtDt(c - tc) - y); if (d < bd) { bd = d; best = c; } }
    return best != null ? best : tc + renderer.dtAtY(y);
  }
  function clickHighway(x, y) {
    const hit = (renderer.annotHits || []).find((h) => x >= h.x && x <= h.x + h.w && y >= h.y && y <= h.y + h.h);
    if (hit) return openEditor(hit.a.time, hit.a);
    if (!renderer.onHighway(x, y)) return; // only the highway itself adds notes
    const t = snapAtY(y);
    const same = cur.annots.find((a) => Math.abs(a.time - t) < 0.01);
    if (same) return openEditor(same.time, same);
    openEditor(t, null, ed && !ed.a ? $('#aeText').value : '');
  }

  /* ---- note editor (small box beside the highway) ---- */
  let ed = null;
  function openEditor(time, a, keepText) {
    if (engine.playing) togglePlay();
    ed = { time, a };
    renderer.setOptions({ selTime: time, selLabel: beatLabel(time) });
    $('#aeWhere').textContent = beatLabel(time);
    $('#aeText').value = a ? a.text : (keepText || '');
    $('#aeDel').style.display = a ? '' : 'none';
    $('#aeSave').textContent = a ? 'Save' : 'Add note';
    $('#annEd').classList.add('on'); positionEditor(viewTime());
    setTimeout(() => { $('#aeText').focus(); $('#aeText').select(); }, 0);
  }
  function closeEditor() {
    ed = null; renderer.setOptions({ selTime: null, selLabel: null });
    $('#annEd').classList.remove('on'); if (document.activeElement === $('#aeText')) $('#aeText').blur();
  }
  function positionEditor(tc) {
    const box = $('#annEd'), k = hw.width / Math.max(1, hw.clientWidth);
    const dt = ed.time - tc; const y = renderer.yAtDt(dt) / k; const rail = renderer.railXAt(dt) / k;
    const rp = $('#rightPanel'); const maxR = settings.focus ? hw.clientWidth - 12 : rp.offsetLeft - 10;
    let left = rail + 18; if (left + box.offsetWidth > maxR) left = maxR - box.offsetWidth;
    box.style.left = Math.max(8, left) + 'px';
    box.style.top = Math.max(8, Math.min(hw.clientHeight - box.offsetHeight - 8, y - 34)) + 'px';
  }
  function commitEditor() {
    if (!ed) return; const txt = $('#aeText').value.trim().slice(0, 120);
    const was = cur.annots.length;
    if (ed.a) { if (txt) ed.a.text = txt; else cur.annots = cur.annots.filter((x) => x !== ed.a); }
    else if (txt) cur.annots.push({ time: ed.time, text: txt });
    else return closeEditor();
    notesChanged(was, txt ? (ed.a ? 'Note saved' : 'Note added') : 'Note deleted');
  }
  function deleteEditorNote() {
    if (!ed || !ed.a) return; const was = cur.annots.length;
    cur.annots = cur.annots.filter((x) => x !== ed.a); notesChanged(was, 'Note deleted');
  }
  async function notesChanged(was, msg) {
    cur.annots.sort((a, b) => a.time - b.time); closeEditor();
    if (!was !== !cur.annots.length) applySong(); else renderer.setAnnotations(cur.annots); // first note / last note changes the layout
    renderNotesList(); renderSections();
    const ok = await saveAnnots(cur.song, cur.annots);
    toast(ok ? msg : msg + ' (kept in this browser — couldn\'t write to the song folder)', ok ? 1200 : 3200);
  }
  $('#aeSave').addEventListener('click', commitEditor);
  $('#aeDel').addEventListener('click', deleteEditorNote);
  $('#aeCancel').addEventListener('click', closeEditor);
  $('#aeText').addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); commitEditor(); } else if (e.key === 'Escape') { e.preventDefault(); closeEditor(); }
  });
  function addNoteHere() { // N key: the beat or note closest to the strike line
    if (!cur) return; const tc = viewTime(); let best = null, bd = Infinity;
    for (const b of cur.chart.beats || []) { const d = Math.abs(b.time - tc); if (d < bd) { bd = d; best = b.time; } if (b.time > tc + 2) break; }
    for (const n of renderer.notes || []) { if (n.time < tc - 1) continue; if (n.time > tc + 1) break; const d = Math.abs(n.time - tc); if (d < bd) { bd = d; best = n.time; } }
    const t = best != null ? best : tc; const same = cur.annots.find((a) => Math.abs(a.time - t) < 0.01);
    openEditor(same ? same.time : t, same || null);
  }

  /* ---- where notes are kept: drum-notes.json inside a song folder, or "<Song>.drum-notes.json" next to a .sng ---- */
  const notesName = (song) => song.notesName || 'drum-notes.json';
  const cleanNotes = (a) => (Array.isArray(a) ? a : []).filter((n) => n && isFinite(n.time) && typeof n.text === 'string' && n.text.trim())
    .map((n) => ({ time: +n.time, text: n.text.trim().slice(0, 120) })).sort((a, b) => a.time - b.time);
  async function loadAnnots(song) {
    if (song.dir) {
      try { const fh = await song.dir.getFileHandle(notesName(song)); return cleanNotes(JSON.parse(await (await fh.getFile()).text()).notes); }
      catch (e) { if (e.name !== 'NotFoundError') console.warn('Could not read ' + notesName(song), e); }
    }
    return cleanNotes(LS.get('notes:' + song.id, []));
  }
  async function saveAnnots(song, list) {
    const data = { app: 'Drum Chart Hero', version: 1, song: `${song.artist ? song.artist + ' - ' : ''}${song.title}`,
      notes: list.map((n) => ({ time: Math.round(n.time * 10000) / 10000, where: beatLabel(n.time), text: n.text })) };
    try {
      if (!song.dir) throw new Error('no song folder');
      if (song.dir.queryPermission && (await song.dir.queryPermission({ mode: 'readwrite' })) !== 'granted'
        && (await song.dir.requestPermission({ mode: 'readwrite' })) !== 'granted') throw new Error('no permission to save');
      const fh = await song.dir.getFileHandle(notesName(song), { create: true });
      const w = await fh.createWritable(); await w.write(JSON.stringify(data, null, 2)); await w.close();
      try { localStorage.removeItem('dh:notes:' + song.id); } catch (e) { /* */ }
      return true;
    } catch (e) { console.warn('Notes saved in browser instead:', e); LS.set('notes:' + song.id, list); return false; }
  }
  function renderNotesList() {
    const el = $('#noteList'); const list = cur.annots;
    $('#noteCount').textContent = list.length ? `(${list.length})` : '';
    el.innerHTML = list.length ? list.map((n, i) => `<button class="secitem note" data-i="${i}"><small>${esc(beatLabel(n.time))}</small><span>${esc(n.text)}</span></button>`).join('')
      : '<div class="secnone">Pause, then click a beat on the highway (or press <kbd>N</kbd>) to add a note — e.g. “splash, not crash”.</div>';
    el.querySelectorAll('.secitem').forEach((b) => b.addEventListener('click', () => {
      const n = cur.annots[+b.dataset.i]; if (!n) return; if (engine.playing) togglePlay();
      setViewTime(n.time - Math.min(1.2, settings.lookahead * 0.6)); openEditor(n.time, n);
    }));
  }

  // while playing, the side panels fade back so the highway stands out; moving the mouse brings them back
  let hideT = 0;
  function showUi() { $('#player').classList.remove('dim'); clearTimeout(hideT); }
  function hideUiSoon() { clearTimeout(hideT); hideT = setTimeout(() => { if (engine.playing && !anySheet() && settings.dimPanels) $('#player').classList.add('dim'); }, 2500); }
  $('#player').addEventListener('pointermove', () => { showUi(); if (engine.playing) hideUiSoon(); });

  /* ---- side panels: song info, sections, quick controls ---- */
  function fillSongPanel() {
    const s = cur.song;
    $('#pTitle').textContent = s.title; $('#pTitle').title = s.title;
    $('#pArtist').textContent = s.artist;
    $('#pCharter').textContent = [s.album, s.charter ? 'charted by ' + s.charter : ''].filter(Boolean).join(' · ');
    const img = $('#pArt'); img.removeAttribute('src'); img.style.display = 'none';
    if (s.artFile) (s._artUrl ? Promise.resolve(s._artUrl) : s.files.get(s.artFile).get().then((f) => (s._artUrl = URL.createObjectURL(f))))
      .then((u) => { if (cur && cur.song === s) { img.src = u; img.style.display = ''; } }).catch(() => {});
    $('#pDiff').textContent = DIFF_LABEL[cur.diff].toUpperCase() + ' DRUMS';
  }
  function renderSections() {
    const secs = cur.chart.sections || []; const dur = Math.max(1, engine.duration);
    $('#seekTicks').innerHTML = secs.map((sc) => `<i style="left:${Math.min(100, 100 * (sc.time + cur.offsetSec) / dur).toFixed(2)}%" title="${esc(sc.name)}"></i>`).join('')
      + (cur.annots || []).map((n) => `<i class="n" style="left:${Math.max(0, Math.min(100, 100 * (n.time + cur.offsetSec) / dur)).toFixed(2)}%"></i>`).join('');
    const el = $('#secList');
    if (!secs.length) { el.innerHTML = '<div class="secnone">This chart has no section markers. Use the seek bar or ← → instead.</div>'; return; }
    el.innerHTML = secs.map((sc, i) => `<button class="secitem" data-i="${i}"><span>${esc(sc.name)}</span><small>${DHRenderer.fmtTime(Math.max(0, sc.time + cur.offsetSec))}</small></button>`).join('');
    el.querySelectorAll('.secitem').forEach((b) => b.addEventListener('click', () => jumpToSection(+b.dataset.i)));
    cur.secIdx = -2;
  }
  const SEC_LEAD = 1.5; // start a little before the section so you can count in
  function jumpToSection(i) {
    const secs = cur && cur.chart.sections; if (!secs || !secs[i]) return;
    seekTo(secs[i].time + cur.offsetSec - SEC_LEAD); toast(secs[i].name, 1000);
  }
  function sectionIndexAt(tc) { const secs = (cur && cur.chart.sections) || []; let k = -1; for (let i = 0; i < secs.length; i++) { if (secs[i].time <= tc + 0.05) k = i; else break; } return k; }
  function updateSection(tc) {
    const k = sectionIndexAt(tc); if (k === cur.secIdx) return; cur.secIdx = k;
    const secs = cur.chart.sections || [];
    $('#pSection').textContent = k >= 0 ? secs[k].name.toUpperCase() : (tc < 0 ? 'GET READY' : '');
    const el = $('#secList'); el.querySelectorAll('.secitem.on').forEach((b) => b.classList.remove('on'));
    const b = el.querySelector(`.secitem[data-i="${k}"]`);
    if (b) { b.classList.add('on'); const top = b.offsetTop - el.offsetTop, h = el.clientHeight; if (top < el.scrollTop || top > el.scrollTop + h - b.offsetHeight) el.scrollTo({ top: Math.max(0, top - h / 3), behavior: 'smooth' }); }
  }
  function stepSection(d) {
    if (!cur) return; const secs = cur.chart.sections || []; if (!secs.length) return;
    const tc = engine.time() - cur.offsetSec + SEC_LEAD; let k = sectionIndexAt(tc);
    if (d < 0 && k >= 0 && tc - secs[k].time < SEC_LEAD + 1.5) k--; // pressing again goes further back
    jumpToSection(Math.max(0, Math.min(secs.length - 1, d > 0 ? k + 1 : k)));
  }
  function setDiff(d) {
    if (!cur || !cur.diffs.includes(d)) return;
    cur.diff = d; const k = 'song:' + cur.song.id; const o = LS.get(k, {}); o.diff = d; LS.set(k, o);
    applySong(); $('#pDiff').textContent = DIFF_LABEL[d].toUpperCase() + ' DRUMS'; syncQuick(); if ($('#settingsSheet').classList.contains('on')) updateSettingsUi();
  }
  function setSpeed(v) { settings.lookahead = 3.8 - v; saveSettings(); applySong(); syncQuick(); }
  function setWidth(v) { settings.hwScale = +v; saveSettings(); applySong(); syncQuick(); }
  function syncQuick() {
    if (!cur) return;
    $('#qDiff').innerHTML = cur.diffs.map((d) => `<button data-d="${d}" class="${d === cur.diff ? 'on' : ''}">${DIFF_LABEL[d]}</button>`).join('');
    $('#qDiff').querySelectorAll('button').forEach((b) => b.onclick = () => setDiff(b.dataset.d));
    $('#qSpeed').value = speedFromLook(settings.lookahead); $('#qSpeedVal').textContent = (1.6 / settings.lookahead).toFixed(2) + '×';
    $('#qWidth').value = settings.hwScale; $('#qWidthVal').textContent = Math.round(settings.hwScale * 100) + '%';
    $('#qMetro').checked = settings.metro;
    $('#qSpeak').checked = settings.speak;
  }
  $('#qSpeed').addEventListener('input', (e) => setSpeed(+e.target.value));
  $('#qWidth').addEventListener('input', (e) => setWidth(+e.target.value));
  $('#qMetro').addEventListener('change', (e) => setMetro(e.target.checked));
  $('#qSpeak').addEventListener('change', (e) => setSpeak(e.target.checked));
  [$('#qSpeed'), $('#qWidth'), $('#drumVol'), $('#seek'), $('#qMetro'), $('#qSpeak')].forEach((r) => r.addEventListener('change', () => r.blur())); // keep arrow keys for seeking
  function setFocus(on) {
    settings.focus = on; saveSettings(); $('#player').classList.toggle('focus', on); applySong();
    toast(on ? 'Panels hidden · press H to show' : 'Panels shown', 1200);
  }
  $('#player').classList.toggle('focus', !!settings.focus);
  $('#focusBtn').addEventListener('click', () => setFocus(true));
  $('#unfocusBtn').addEventListener('click', () => setFocus(false));
  $('#focusLibBtn').addEventListener('click', () => $('#backBtn').click());
  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else document.documentElement.requestFullscreen().catch(() => toast('Full screen not available'));
  }
  $('#fsBtn').addEventListener('click', toggleFullscreen);
  $('#focusFsBtn').addEventListener('click', toggleFullscreen);
  $('#libFsBtn').addEventListener('click', (e) => { toggleFullscreen(); e.currentTarget.blur(); });
  function syncFsButtons() {
    const on = !!document.fullscreenElement;
    for (const id of ['#libFsBtn', '#focusFsBtn']) { const b = $(id); b.textContent = on ? '⛶ Exit full screen' : '⛶ Full screen'; b.title = (on ? 'Exit full screen' : 'Full screen') + ' (F)'; }
  }
  document.addEventListener('fullscreenchange', syncFsButtons);
  // don't leave player buttons focused, or Space would press them again instead of play/pause
  $('#player').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) b.blur(); });
  function nudgeDrums(d) {
    if (!cur || !engine.hasDrumStem) { toast('No separate drum track in this song'); return; }
    const v = Math.max(0, Math.min(100, settings.drumVol + d)); settings.drumVol = v; saveSettings();
    engine.setDrumVolume(v / 100); $('#drumVol').value = v; $('#drumVal').textContent = v + '%'; toast(`Drums ${v}%`, 800);
  }
  const anySheet = () => !!document.querySelector('.sheet.on');

  function nudgeOffset(d) {
    if (!cur) return;
    const k = 'song:' + cur.song.id; const o = LS.get(k, {}); o.offsetMs = Math.round((o.offsetMs || 0) + d); LS.set(k, o);
    cur.offsetSec = DHLib.chartOffsetSec(cur.song, cur.chart); resetMetro(); updateSettingsUi();
    toast(`Song offset ${o.offsetMs > 0 ? '+' : ''}${o.offsetMs} ms`);
  }

  document.addEventListener('keydown', (e) => {
    if (!$('#player').classList.contains('active') || anySheet()) return;
    const t = e.target, typing = t.isContentEditable || t.tagName === 'TEXTAREA' || (t.tagName === 'INPUT' && t.type !== 'range' && t.type !== 'checkbox');
    if (typing) return; // Backspace etc. edit the text field as usual
    if (e.target.tagName === 'INPUT' && e.target.type === 'range' && /^Arrow|^Page|^Home$|^End$/.test(e.key)) e.target.blur();
    switch (e.code) {
      case 'Space': e.preventDefault(); togglePlay(); break;
      case 'ArrowLeft': e.preventDefault(); seekTo(engine.time() - 5); break;
      case 'ArrowRight': e.preventDefault(); seekTo(engine.time() + 5); break;
      case 'ArrowUp': e.preventDefault(); nudgeDrums(10); break;
      case 'ArrowDown': e.preventDefault(); nudgeDrums(-10); break;
      case 'PageUp': e.preventDefault(); stepSection(-1); break;
      case 'PageDown': e.preventDefault(); stepSection(1); break;
      case 'KeyH': setFocus(!settings.focus); break;
      case 'KeyN': e.preventDefault(); addNoteHere(); break;
      case 'Comma': if (!engine.playing) stepBeat(-1); break;
      case 'Period': if (!engine.playing) stepBeat(1); break;
      case 'KeyF': if (!e.ctrlKey && !e.metaKey) toggleFullscreen(); break;
      case 'BracketLeft': nudgeOffset(-5); break;
      case 'BracketRight': nudgeOffset(5); break;
      case 'Escape': if (ed) closeEditor(); else if (!document.fullscreenElement) $('#backBtn').click(); break;
      case 'Backspace': if (e.repeat) break; e.preventDefault(); if (ed) closeEditor(); else $('#backBtn').click(); break; // song → library; works in full screen, where Esc only leaves full screen
      case 'Home': seekTo(-PREROLL); break;
      case 'KeyM': setMetro(!settings.metro); break;
      case 'KeyR': setSpeak(!settings.speak); break;
    }
  });

  /* ================= SETTINGS ================= */
  const speedFromLook = (l) => 3.8 - l;
  function updateSettingsUi() {
    if (!cur) return;
    $('#diffSeg').innerHTML = cur.diffs.map((d) => `<button data-d="${d}" class="${d === cur.diff ? 'on' : ''}">${DIFF_LABEL[d]}</button>`).join('');
    $('#diffSeg').querySelectorAll('button').forEach((b) => b.onclick = () => setDiff(b.dataset.d));
    $('#hwScale').value = settings.hwScale; $('#hwScaleVal').textContent = Math.round(settings.hwScale * 100) + '% of screen height';
    $('#optDim').checked = settings.dimPanels;
    $('#optFollowBand').checked = settings.followBand !== false;
    $('#followBandInfo').textContent = cur && cur.chart.followsBand ? `This song: following the band (the chart's grid is off by up to ${cur.chart.followsBand.maxMs} ms).` : (cur ? 'This song: the chart\'s beat grid matches the band.' : '');
    $('#noteScale').value = settings.noteScale; $('#noteScaleVal').textContent = Math.round(settings.noteScale * 100) + '%';
    $('#optSpeak').checked = settings.speak;
    $('#speakLead').value = settings.speakLead; $('#speakLeadVal').textContent = settings.speakLead.toFixed(1) + ' s';
    $('#speakVol').value = settings.speakVol; $('#speakVolOut').textContent = settings.speakVol + '%';
    $('#speakRate').value = settings.speakRate; $('#speakRateVal').textContent = settings.speakRate.toFixed(2) + '×';
    fillVoices(); updateOutputUi(); updateBufferUi();
    $('#speed').value = speedFromLook(settings.lookahead);
    $('#speedVal').textContent = (1.6 / settings.lookahead).toFixed(2) + '×';
    const om = LS.get('song:' + cur.song.id, {}).offsetMs || 0;
    $('#offOut').textContent = (om > 0 ? '+' : '') + om + ' ms';
    const iniDelay = cur.song.ini && +cur.song.ini.delay ? ` (+ ${cur.song.ini.delay} ms from song.ini)` : '';
    $('#offVal').textContent = iniDelay;
    $('#latOut').textContent = Math.round(settings.calibMs) + ' ms';
    $('#optMetro').checked = settings.metro; $('#metroVol').value = settings.metroVol; $('#metroVolOut').textContent = settings.metroVol + '%';
    $('#optMetroAccent').checked = settings.metroAccent;
    $('#masterVol').value = settings.masterVol; $('#masterVolOut').textContent = settings.masterVol + '%';
    $('#optLabels').checked = settings.labels; $('#optDoubleKick').checked = settings.doubleKick; $('#optFiveLane').checked = settings.fiveLane === true; $('#optMeasure').checked = settings.measure;
  }
  $('#settingsBtn').addEventListener('click', () => { updateSettingsUi(); updateWavUi(); $('#wavStatus').textContent = ''; $('#settingsSheet').classList.add('on'); showUi(); });
  $('#settingsClose').addEventListener('click', () => $('#settingsSheet').classList.remove('on'));
  $('#settingsSheet').addEventListener('click', (e) => { if (e.target.id === 'settingsSheet') e.target.classList.remove('on'); });
  $('#speed').addEventListener('input', (e) => { setSpeed(+e.target.value); updateSettingsUi(); });
  $('#hwScale').addEventListener('input', (e) => { setWidth(+e.target.value); updateSettingsUi(); });
  $('#optDim').addEventListener('change', (e) => { settings.dimPanels = e.target.checked; saveSettings(); });
  $('#optFollowBand').addEventListener('change', (e) => {
    settings.followBand = e.target.checked; saveSettings();
    if (cur) { followBand(cur.song, cur.chart, cur.diffs); cur.metroBeats = buildMetroBeats(cur.chart.beats || []); resetMetro(); applySong(); }
    updateSettingsUi();
  });
  $('#noteScale').addEventListener('input', (e) => { settings.noteScale = +e.target.value; saveSettings(); applySong(); updateSettingsUi(); });
  $('#optSpeak').addEventListener('change', (e) => setSpeak(e.target.checked));
  $('#speakLead').addEventListener('input', (e) => { settings.speakLead = +e.target.value; saveSettings(); updateSettingsUi(); });
  $('#speakVol').addEventListener('input', (e) => { settings.speakVol = +e.target.value; saveSettings(); updateSettingsUi(); });
  $('#speakRate').addEventListener('input', (e) => { settings.speakRate = +e.target.value; saveSettings(); updateSettingsUi(); });
  $('#speakVoice').addEventListener('change', (e) => { settings.speakVoice = e.target.value; saveSettings(); speech.say('Splash, not crash'); });
  $('#speakTest').addEventListener('click', () => speech.say((cur && cur.annots[0] && cur.annots[0].text) || 'Splash, not crash'));

  /* ================= AUDIO OUTPUTS: in-ear mix + drumless backing track =================
     Main output: what you hear now. Backing output: the song without drums, metronome or voice,
     in sync, e.g. sound card rear jack -> mixer 19/20, so it can be recorded next to your drum mics. */
  let outputsApplied = false, outErr = '', outDevices = [];
  const bkCfg = () => ({ mode: settings.bkMode, pair: settings.bkPair, deviceId: settings.bkDevice, vol: settings.bkVol / 100, offsetMs: settings.bkOffset });
  /* Chrome only reveals output devices to a page that holds microphone permission. For a page opened
     from a file, that permission can last only while the mic is open, so everything that needs it
     (listing outputs AND switching to them) happens while a short-lived mic stream is still open. */
  const realOuts = (devs) => devs.filter((d) => d.deviceId && d.deviceId !== 'default');
  function micErr(e) {
    const n = e && e.name;
    if (n === 'NotAllowedError' || n === 'SecurityError') return 'Microphone permission is blocked for this page. Click the icon left of the address bar → Site settings → Microphone: Allow, then try again.';
    if (n === 'NotReadableError' || n === 'AbortError') return 'Windows is blocking microphone access. Windows Settings → Privacy & security → Microphone → turn on “Let desktop apps access your microphone”, then try again.';
    if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'No microphone/input found. Chrome needs one (the L-20 counts) before it will list outputs.';
    return 'Could not get permission (' + (n || e) + ').';
  }
  async function enumOuts() {
    const md = navigator.mediaDevices; if (!md || !md.enumerateDevices) return [];
    return (await md.enumerateDevices()).filter((d) => d.kind === 'audiooutput' && d.deviceId !== 'communications');
  }
  async function openMic() { // resolves to a stream (keep it open while listing / switching) or throws
    return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  }
  const closeMic = (st) => { if (st) st.getTracks().forEach((t) => t.stop()); };
  // saved device ids can change between sessions: fall back to the saved name
  function resolveId(id, label) {
    if (!id) return '';
    if (outDevices.some((d) => d.deviceId === id)) return id;
    const m = label && outDevices.find((d) => d.label === label);
    return m ? m.deviceId : id;
  }
  // the real device behind an id ('' / 'default' = whatever Windows' default is)
  function physical(id) {
    const d = outDevices.find((x) => x.deviceId === (id || 'default'));
    return d && d.label ? d.label.replace(/^(Default|Communications) - /i, '').trim() : (id || 'default');
  }
  const backingSameAsMain = () => settings.bkMode === 'device' && physical(settings.bkDevice) === physical(settings.outMain);
  async function applySinks() {
    settings.outMain = resolveId(settings.outMain, settings.outMainLabel);
    settings.bkDevice = resolveId(settings.bkDevice, settings.bkDeviceLabel);
    await engine.setMainSink(settings.outMain);
    // never send the drumless track to the same output as the main mix: they'd just add up (doubled, too loud)
    await engine.setBacking(backingSameAsMain() ? { mode: 'off' } : bkCfg());
  }
  async function applyOutputs(quiet, allowPrompt) {
    const errs = []; let mic = null;
    const wantsDevice = !!settings.outMain || (settings.bkMode === 'device' && !!settings.bkDevice);
    try {
      try { await applySinks(); }
      catch (e) {
        // not allowed yet: open the mic briefly (asks once if needed), then switch while it's open
        if (!wantsDevice || !(allowPrompt || e.name === 'NotAllowedError')) throw e;
        mic = await openMic(); outDevices = await enumOuts(); await applySinks();
      }
    } catch (e) {
      errs.push(e.name === 'NotAllowedError' ? 'Your chosen outputs need permission: click “Find audio outputs” in Settings'
        : (/NotFound/.test(e.name) ? 'A chosen output device is not connected: using the Windows default' : 'Could not switch outputs (' + e.name + ')'));
      try { await engine.setMainSink(''); } catch (_) { /* */ }
      try { await engine.setBacking({ mode: settings.bkMode === 'channels' ? 'channels' : 'off' }); } catch (_) { /* */ }
      if (settings.bkMode !== 'channels') engine.bk.mode = 'off';
    } finally { closeMic(mic); }
    if (!errs.length && backingSameAsMain()) errs.push('Backing output is the same device as the main output, so it is switched off. Pick a different device (e.g. the L-20’s 3-4 output)');
    saveSettings();
    outputsApplied = true; outErr = errs.join(' · ');
    updateOutputUi(); if (outErr && !quiet) toast(outErr, 4000); else if (outErr) setTimeout(() => toast(outErr, 4000), 1900);
  }
  async function findOutputs() {
    const el = $('#outReport'); el.textContent = 'Asking Chrome for your audio outputs…'; el.className = 'note outreport';
    let mic = null, err = '';
    try {
      outDevices = await enumOuts();
      if (!realOuts(outDevices).length) { mic = await openMic(); outDevices = await enumOuts(); }
      if (settings.outMain || settings.bkDevice) await applySinks().catch(() => {});
    } catch (e) { err = micErr(e); } finally { closeMic(mic); }
    const outs = realOuts(outDevices);
    updateOutputUi();
    if (err) { el.textContent = err; el.classList.add('bad'); return; }
    if (!outs.length) {
      el.innerHTML = 'Chrome reported only the default output. Check that the device shows up in <b>Control Panel → Sound → Playback</b>. Meanwhile you can make it the <b>Windows default</b> output and use “More jacks on main output”.';
      el.classList.add('bad'); return;
    }
    el.innerHTML = `Chrome sees ${outs.length} output${outs.length === 1 ? '' : 's'}: ` + outs.map((d) => `<b>${esc(devName(d))}</b>`).join(', ');
    if (!outs.some((d) => /zoom|l-?20/i.test(d.label))) el.innerHTML += '<br>No ZOOM / L-20 output in that list: Windows isn\'t offering it as a playback device.';
  }
  const devName = (d) => d.deviceId === 'default' ? 'Windows default' + (d.label ? ' (' + d.label.replace(/^Default - /, '') + ')' : '') : (d.label || 'Output ' + d.deviceId.slice(0, 6));
  function fillDeviceSelect(sel, value, devs) {
    const opts = [{ deviceId: '', label: '' }].concat(devs.filter((d) => d.deviceId && d.deviceId !== 'default'));
    sel.innerHTML = opts.map((d) => `<option value="${esc(d.deviceId)}"${d.deviceId === value ? ' selected' : ''}>${d.deviceId ? esc(devName(d)) : 'Windows default output'}</option>`).join('')
      + (value && !opts.some((d) => d.deviceId === value) ? `<option value="${esc(value)}" selected>Saved device (click Find audio outputs)</option>` : '');
  }
  function updateOutputUi() {
    if (!$('#outMain')) return;
    fillDeviceSelect($('#outMain'), settings.outMain, outDevices);
    fillDeviceSelect($('#bkDevice'), settings.bkDevice, outDevices);
    seg($('#bkMode'), settings.bkMode, (v) => { settings.bkMode = v; saveSettings(); applyOutputs(false, true); });
    const maxCh = engine.ctx ? engine.maxChannels() : 2;
    seg($('#bkPair'), String(settings.bkPair), (v) => { settings.bkPair = +v; saveSettings(); applyOutputs(); });
    $('#bkPair').querySelectorAll('button').forEach((b) => { b.disabled = +b.dataset.v + 2 > maxCh; });
    $('#bkPairField').style.display = settings.bkMode === 'channels' ? '' : 'none';
    $('#bkDevField').style.display = settings.bkMode === 'device' ? '' : 'none';
    $('#bkLevelRow').style.display = settings.bkMode === 'off' ? 'none' : '';
    $('#bkChInfo').textContent = engine.ctx ? `(main output has ${maxCh} channels)` : '';
    $('#bkStereoHelp').style.display = settings.bkMode === 'channels' && engine.ctx && maxCh < 4 ? '' : 'none';
    $('#bkVol').value = settings.bkVol; $('#bkVolOut').textContent = settings.bkVol + '%';
    $('#bkOffOut').textContent = (settings.bkOffset > 0 ? '+' : '') + settings.bkOffset + ' ms';
    $('#outStatus').textContent = outErr || (settings.bkMode === 'off' ? '' : (engine.bkStatus || 'Backing output ready'));
    updateBkStat();
  }
  function updateBkStat() {
    const el = $('#bkStat'); if (!el) return;
    if (settings.bkMode === 'off') { el.textContent = ''; return; }
    const where = settings.bkMode === 'channels' ? `outputs ${settings.bkPair + 1}–${settings.bkPair + 2}` : 'second output';
    el.textContent = `🎚 Drumless → ${where}` + (engine.bkStatus ? ' · ' + engine.bkStatus.replace(/^Backing: /, '') : '');
    el.classList.toggle('warn', /silent|only has|permission|not found/i.test(engine.bkStatus + outErr));
  }
  const labelOf = (id) => { const d = outDevices.find((x) => x.deviceId === id); return d ? d.label : ''; };
  $('#outMain').addEventListener('change', (e) => { settings.outMain = e.target.value; settings.outMainLabel = labelOf(e.target.value); saveSettings(); applyOutputs(false, true); });
  $('#bkDevice').addEventListener('change', (e) => { settings.bkDevice = e.target.value; settings.bkDeviceLabel = labelOf(e.target.value); saveSettings(); applyOutputs(false, true); });
  $('#bkVol').addEventListener('input', (e) => { settings.bkVol = +e.target.value; saveSettings(); engine.setBackingVolume(settings.bkVol / 100); updateOutputUi(); });
  document.querySelectorAll('[data-bkoff]').forEach((b) => b.addEventListener('click', () => {
    settings.bkOffset = Math.max(-500, Math.min(500, settings.bkOffset + +b.dataset.bkoff)); saveSettings();
    engine.bk.offsetMs = settings.bkOffset; if (engine.playing) engine.play(engine.rawTime()); updateOutputUi();
  }));
  $('#findOutputs').addEventListener('click', findOutputs);
  enumOuts().then((d) => { outDevices = d; }).catch(() => {});
  const idSet = (ds) => realOuts(ds).map((d) => d.deviceId).sort().join('|');
  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) navigator.mediaDevices.addEventListener('devicechange', async () => {
    const d = await enumOuts(); const changed = realOuts(d).length && idSet(d) !== idSet(outDevices);
    if (realOuts(d).length && realOuts(outDevices).length) {
      const names = (ds) => realOuts(ds).map((x) => x.label || x.deviceId.slice(0, 6));
      const was = names(outDevices), now = names(d);
      const gone = was.filter((n) => !now.includes(n)), back = now.filter((n) => !was.includes(n));
      if (gone.length || back.length) audioLog(`Windows sound devices changed: ${gone.length ? 'REMOVED ' + gone.join(', ') : ''}${gone.length && back.length ? ' · ' : ''}${back.length ? 'ADDED ' + back.join(', ') : ''}`);
    }
    if (realOuts(d).length || !realOuts(outDevices).length) outDevices = d; updateOutputUi();
    if (changed && engine.ctx && cur) setTimeout(() => recoverAudio('sound devices changed'), 700); // a USB device dropped/returned
  });

  /* ---- audio dropout recovery ---- */
  let recovering = false;
  async function recoverAudio(reason) {
    if (recovering) return; recovering = true;
    const t0 = performance.now();
    if (reason !== 'manual') audioLog(`DROPOUT: ${reason} (was: ${engine.describe()})`);
    try {
      const r = await engine.rebuild();
      await applyOutputs(true, false);
      engine.setDrumVolume(engine.hasDrumStem ? settings.drumVol / 100 : 1);
      engine.setMetronomeVolume(settings.metroVol / 100);
      if (r.was) { engine.play(r.pos); resetMetro(); speech.reset(); } else engine.startPos = r.pos;
      setPlayIcon();
      const msg = reason === 'manual' ? 'Audio reconnected' : `Audio output dropped (${reason}): reconnected`;
      toast(msg, reason === 'manual' ? 1200 : 3000);
      audioLog(`${reason === 'manual' ? 'Manual reconnect' : 'Reconnected'} in ${((performance.now() - t0) / 1000).toFixed(1)} s → ${engine.describe()}${outErr ? ' · ' + outErr : ''}`);
    } catch (e) { console.error(e); audioLog('Reconnect FAILED: ' + e.message); toast('Could not reconnect audio: ' + e.message, 3500); }
    finally { recovering = false; }
  }
  document.querySelectorAll('.reconnectAudio').forEach((b) => b.addEventListener('click', () => recoverAudio('manual')));
  engine.latencyHint = settings.audioBuffer;
  function updateBufferUi() {
    seg($('#audioBuffer'), settings.audioBuffer, (v) => {
      settings.audioBuffer = v; saveSettings(); engine.latencyHint = v; updateBufferUi();
      if (engine.ctx) recoverAudio('manual');
    });
  }
  $('#audioLog').textContent = audioLogList.slice(0, 12).join('\n');
  $('#copyAudioLog').addEventListener('click', async () => {
    const txt = `Drum Chart Hero audio log (${location.href})\nNow: ${engine.describe()}\n` + audioLogList.join('\n');
    try { await navigator.clipboard.writeText(txt); toast('Audio log copied'); } catch (e) { toast('Could not copy'); }
  });
  $('#clearAudioLog').addEventListener('click', () => { audioLogList.length = 0; LS.set('audioLog', []); $('#audioLog').textContent = ''; });

  /* ================= READ NOTES ALOUD =================
     Uses the computer's own speech voices (Web Speech API, works offline on Windows).
     Each note is spoken "speakLead" seconds before its beat so you hear it in time.
     Only during live play: browsers can't record these voices into an exported video. */
  const hasSpeech = 'speechSynthesis' in window;
  function pickVoice() {
    if (!hasSpeech) return null; const vs = speechSynthesis.getVoices(); if (!vs.length) return null;
    const chosen = settings.speakVoice && vs.find((v) => v.voiceURI === settings.speakVoice); if (chosen) return chosen;
    const lang = (navigator.language || 'en').slice(0, 2).toLowerCase();
    const mine = vs.filter((v) => (v.lang || '').toLowerCase().startsWith(lang));
    const pool = mine.length ? mine : vs;
    return pool.find((v) => /natural|neural/i.test(v.name)) || pool.find((v) => v.localService && /zira|aria|jenny|david|mark|samantha/i.test(v.name)) || pool.find((v) => v.default) || pool[0];
  }
  function fillVoices() {
    const sel = $('#speakVoice'); if (!sel) return;
    if (!hasSpeech) { sel.innerHTML = '<option>Not available in this browser</option>'; sel.disabled = true; return; }
    const vs = speechSynthesis.getVoices(); const cur0 = pickVoice();
    sel.innerHTML = vs.length ? vs.map((v) => `<option value="${esc(v.voiceURI)}"${cur0 && v.voiceURI === cur0.voiceURI ? ' selected' : ''}>${esc(v.name)} (${esc(v.lang)})${v.localService ? '' : ' · online'}</option>`).join('')
      : '<option>Loading voices…</option>';
  }
  if (hasSpeech) speechSynthesis.addEventListener ? speechSynthesis.addEventListener('voiceschanged', fillVoices) : (speechSynthesis.onvoiceschanged = fillVoices);
  const speech = {
    last: null, fresh: true,
    reset() { this.last = null; this.fresh = true; if (hasSpeech) speechSynthesis.cancel(); },
    say(text) {
      if (!hasSpeech || !text) return;
      const u = new SpeechSynthesisUtterance(text); const v = pickVoice();
      if (v) { u.voice = v; u.lang = v.lang; }
      u.rate = settings.speakRate; u.volume = Math.max(0, Math.min(1, settings.speakVol / 100));
      speechSynthesis.cancel(); speechSynthesis.speak(u); // a new note always wins over an old one still talking
    },
    tick(tc) {
      if (!cur || !engine.playing || !settings.speak || !hasSpeech || !cur.annots.length) { this.last = tc; return; }
      const lead = settings.speakLead;
      if (this.fresh) { // just started playing: catch a note that's already inside its warning window
        this.fresh = false; this.last = tc;
        const up = cur.annots.find((a) => a.time - tc > 0.15 && a.time - tc <= lead);
        if (up) this.say(up.text);
        return;
      }
      if (this.last == null || tc < this.last || tc - this.last > 0.5) { this.last = tc; return; } // jumped: don't replay a backlog
      for (const a of cur.annots) { const at = a.time - lead; if (at > this.last && at <= tc) { this.say(a.text); } }
      this.last = tc;
    }
  };
  function setSpeak(on) {
    if (on && !hasSpeech) { toast('Read-aloud needs Chrome or Edge'); return; }
    settings.speak = on; saveSettings(); speech.reset();
    if ($('#qSpeak')) $('#qSpeak').checked = on; if ($('#optSpeak')) $('#optSpeak').checked = on;
    toast(on ? 'Notes will be read aloud' : 'Read-aloud off', 1000);
  }
  document.querySelectorAll('[data-off]').forEach((b) => b.addEventListener('click', () => nudgeOffset(+b.dataset.off)));
  $('#optLabels').addEventListener('change', (e) => { settings.labels = e.target.checked; saveSettings(); applySong(); });
  $('#optDoubleKick').addEventListener('change', (e) => { settings.doubleKick = e.target.checked; saveSettings(); applySong(); });
  $('#optFiveLane').addEventListener('change', (e) => { settings.fiveLane = e.target.checked; saveSettings(); applySong(); });
  $('#optMeasure').addEventListener('change', (e) => { settings.measure = e.target.checked; saveSettings(); applySong(); });
  $('#optMetro').addEventListener('change', (e) => setMetro(e.target.checked));
  $('#masterVol').addEventListener('input', (e) => {
    settings.masterVol = +e.target.value; saveSettings();
    $('#masterVolOut').textContent = settings.masterVol + '%';
    engine.setMasterVolume(settings.masterVol / 100);
  });
  $('#optMetroAccent').addEventListener('change', (e) => { settings.metroAccent = e.target.checked; saveSettings(); });
  $('#metroVol').addEventListener('input', (e) => {
    settings.metroVol = +e.target.value; saveSettings(); $('#metroVolOut').textContent = settings.metroVol + '%';
    engine.setMetronomeVolume(settings.metroVol / 100);
    if (!settings.metro && settings.metroVol > 0) { settings.metro = true; saveSettings(); $('#optMetro').checked = true; resetMetro(); }
  });
  document.querySelectorAll('[data-lat]').forEach((b) => b.addEventListener('click', () => {
    settings.calibMs = Math.max(-300, Math.min(800, Math.round(settings.calibMs + +b.dataset.lat)));
    engine.calibMs = settings.calibMs; saveSettings(); updateSettingsUi();
  }));

  /* ================= EXPORT ================= */
  let exportMode = null; let cancelExport = false; let exporting = false;
  function seg(el, val, onPick) {
    el.querySelectorAll('button').forEach((b) => { b.classList.toggle('on', b.dataset.v == val); b.onclick = () => { el.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); onPick(b.dataset.v); }; });
  }
  let exOpts = {};
  function openExport(mode) {
    exportMode = mode; cancelExport = false;
    const single = mode === 'single';
    const hasDrums = single ? engine.hasDrumStem : [...selected].some((s) => s.hasDrumStem);
    exOpts = { drumVol: hasDrums ? settings.drumVol : 100, res: settings.exRes, fps: settings.exFps, diff: single ? cur.diff : 'expert' };
    const fmtNote = '16:9 fits a laptop or TV; 9:16 fits a phone.';
    $('#exportTitle').textContent = single ? 'Export video' : `Export ${selected.size} songs`;
    $('#exportNote').textContent = single
      ? `Renders an MP4 (H.264 + AAC) faster than real time. ${fmtNote} Pick your Google Drive folder to build your library.`
      : `Choose an output folder (e.g. your Google Drive folder). Each song is saved as “Artist - Title.mp4” (16:9 files end in “(16x9)”). ${fmtNote} Keep this tab open while it works.`;
    const ed = $('#exDrum'); ed.value = exOpts.drumVol; ed.disabled = !hasDrums;
    $('#exDrumVal').textContent = hasDrums ? exOpts.drumVol + '%' + (single ? '' : ' (songs without a drum stem keep full mix)') : 'No drum stem';
    seg($('#exRes'), exOpts.res, (v) => { exOpts.res = v; settings.exRes = v; saveSettings(); });
    seg($('#exFps'), exOpts.fps, (v) => { exOpts.fps = +v; settings.exFps = +v; saveSettings(); });
    const dl = single ? cur.diffs : DIFF_ORDER;
    $('#exDiff').innerHTML = dl.map((d) => `<button data-v="${d}">${DIFF_LABEL[d]}</button>`).join('');
    seg($('#exDiff'), exOpts.diff, (v) => { exOpts.diff = v; });
    $('#exSkipWrap').style.display = single ? 'none' : '';
    $('#exProgressWrap').style.display = 'none'; $('#exLog').textContent = ''; $('#exBar').style.width = '0';
    $('#exGo').disabled = false; $('#exGo').textContent = single ? 'Choose where to save…' : 'Choose output folder…';
    $('#exCancel').textContent = 'Cancel';
    $('#exportSheet').classList.add('on');
  }
  $('#exDrum').addEventListener('input', (e) => { exOpts.drumVol = +e.target.value; $('#exDrumVal').textContent = e.target.value + '%'; });
  $('#exportBtn').addEventListener('click', () => { if (engine.playing) togglePlay(); $('#settingsSheet').classList.remove('on'); showUi(); openExport('single'); });

  /* ---- WAV audio exports (from Settings) ---- */
  function updateWavUi() {
    if (!cur) return;
    const has = engine.hasDrumStem;
    const nd = document.querySelector('[data-wav="nodrums"]'); nd.disabled = !has;
    $('#wavNoDrumsDesc').textContent = has ? 'Every track except the drum stem' : 'Not available: this song has no separate drum track';
    const parts = [has ? `Drums at ${settings.drumVol}%` : 'Full mix (no drum stem)'];
    parts.push(settings.metro ? `metronome at ${settings.metroVol}% with a ${PREROLL} s count-in` : 'metronome off');
    $('#wavHeardDesc').textContent = parts.join(', ');
  }
  function wavName(kind) {
    const base = `${cur.song.artist ? cur.song.artist + ' - ' : ''}${cur.song.title}`;
    const tag = kind === 'clean' ? 'full mix' : kind === 'nodrums' ? 'no drums' : 'as heard';
    return `${base} (${tag})`.replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 150) + '.wav';
  }
  $('#settingsSheet').addEventListener('input', () => updateWavUi());
  $('#settingsSheet').addEventListener('change', () => updateWavUi());
  let wavBusy = false;
  document.querySelectorAll('[data-wav]').forEach((btn) => btn.addEventListener('click', async () => {
    if (!cur || wavBusy) return;
    const kind = btn.dataset.wav; if (kind === 'nodrums' && !engine.hasDrumStem) return;
    if (engine.playing) togglePlay();
    const name = wavName(kind);
    let target = null;
    if (window.showSaveFilePicker) {
      try { target = await window.showSaveFilePicker({ suggestedName: name, id: 'dh-audio', types: [{ description: 'WAV audio', accept: { 'audio/wav': ['.wav'] } }] }); }
      catch (e) { if (e.name !== 'AbortError') alert(e.message); return; }
    }
    wavBusy = true; const st = $('#wavStatus'); st.textContent = 'Rendering audio…';
    await new Promise((r) => setTimeout(r, 30));
    try {
      let mix;
      if (kind === 'clean') mix = engine.renderMix(1, 0, 0);
      else if (kind === 'nodrums') mix = engine.renderMix(0, 0, 0);
      else {
        const dv = engine.hasDrumStem ? settings.drumVol / 100 : 1;
        if (settings.metro && settings.metroVol > 0) {
          const clicks = cur.metroBeats.filter((b) => b.time + cur.offsetSec >= -PREROLL).map((b) => ({ time: b.time + cur.offsetSec, acc: settings.metroAccent && b.acc }));
          mix = engine.renderMix(dv, PREROLL, 0, clicks, settings.metroVol / 100);
        } else mix = engine.renderMix(dv, 0, 0);
      }
      const blob = DHAudio.encodeWav(mix[0], mix[1], DHAudio.SR); mix = null;
      if (target) await writeBlob(target, blob); else downloadBlob(blob, name);
      st.textContent = `✓ Saved “${name}” (${(blob.size / 1048576).toFixed(1)} MB)`;
    } catch (e) { console.error(e); st.textContent = '✗ ' + e.message; }
    wavBusy = false;
  }));
  $('#batchBtn').addEventListener('click', () => openExport('batch'));
  $('#exCancel').addEventListener('click', () => { if (exporting) { cancelExport = true; log('Cancelling…'); } else $('#exportSheet').classList.remove('on'); });
  function log(m) { const l = $('#exLog'); l.textContent += m + '\n'; l.scrollTop = 1e9; }
  function fileName(song, drumVol, diff, hasDrumStem) {
    let n = `${song.artist ? song.artist + ' - ' : ''}${song.title}`;
    const [rw, rh] = RES[exOpts.res] || RES['1080L']; if (rw > rh) n += ' (16x9)';
    if (hasDrumStem && drumVol === 0) n += ' (no drums)'; else if (hasDrumStem && drumVol < 100) n += ` (drums ${drumVol}%)`;
    if (diff !== 'expert') n += ` [${DIFF_LABEL[diff]}]`;
    return n.replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 150) + '.mp4';
  }
  async function writeBlob(handle, blob) { const w = await handle.createWritable(); await w.write(blob); await w.close(); }
  function downloadBlob(blob, name) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 5000); }

  async function renderOne(song, chart, art, diff, drumVol, annots) {
    const [W, H] = RES[exOpts.res] || RES['1080L'];
    const d = chart.difficulties[diff] ? diff : DIFF_ORDER.find((x) => chart.difficulties[x]);
    return DHExport.exportVideo({
      engine, chart, diff: d, noDoubleKick: !settings.doubleKick, fiveLane: settings.fiveLane === true, drumVol: engine.hasDrumStem ? drumVol / 100 : 1,
      fps: exOpts.fps, width: W, height: H, lookahead: settings.lookahead, labels: settings.labels, measureNumbers: settings.measure,
      offsetSec: DHLib.chartOffsetSec(song, chart), preroll: PREROLL, rendererOpts: { hwScale: settings.hwScale },
      annotations: $('#exNotes').checked ? annots : [],
      meta: { title: song.title, artist: song.artist, art, diffLabel: DIFF_LABEL[d] },
      onProgress: (f, m) => { $('#exBar').style.width = (f * 100).toFixed(1) + '%'; $('#exLog').dataset.status = m; setStatus(m); },
      isCancelled: () => cancelExport
    });
  }
  let statusLine = '';
  function setStatus(m) { const l = $('#exLog'); const base = l.textContent.endsWith(statusLine) ? l.textContent.slice(0, l.textContent.length - statusLine.length) : l.textContent; statusLine = '› ' + m; l.textContent = base + statusLine; }
  function commitStatus() { statusLine = ''; const l = $('#exLog'); l.textContent = l.textContent.replace(/› [^\n]*$/, ''); }

  $('#exGo').addEventListener('click', async () => {
    const single = exportMode === 'single';
    let target;
    try {
      if (single) {
        const name = fileName(cur.song, exOpts.drumVol, exOpts.diff, engine.hasDrumStem);
        target = window.showSaveFilePicker ? await window.showSaveFilePicker({ suggestedName: name, id: 'dh-exports', types: [{ description: 'MP4 video', accept: { 'video/mp4': ['.mp4'] } }] }) : { download: name };
      } else {
        if (!window.showDirectoryPicker) { alert('Batch export needs Chrome or Edge.'); return; }
        target = await window.showDirectoryPicker({ id: 'dh-exports', mode: 'readwrite' });
      }
    } catch (e) { if (e.name !== 'AbortError') alert(e.message); return; }

    exporting = true; cancelExport = false;
    $('#exGo').disabled = true; $('#exCancel').textContent = 'Stop';
    $('#exProgressWrap').style.display = ''; $('#exLog').textContent = '';
    const t0 = performance.now();
    try {
      if (single) {
        const res = await renderOne(cur.song, cur.chart, cur.art, exOpts.diff, exOpts.drumVol, cur.annots);
        commitStatus();
        if (target.download) downloadBlob(res.blob, target.download); else await writeBlob(target, res.blob);
        log(`✓ Saved (${(res.blob.size / 1048576).toFixed(1)} MB) in ${((performance.now() - t0) / 1000).toFixed(0)} s`);
        log(`  ${res.info.video} + ${res.info.audio}, codec delay comp ${res.info.codecDelaySamples} samples`);
        // restore player audio state
        engine.setDrumVolume(engine.hasDrumStem ? settings.drumVol / 100 : 1);
      } else {
        const list = [...selected]; let i = 0, ok = 0;
        const existing = new Set(); for await (const [n] of target.entries()) existing.add(n.toLowerCase());
        for (const song of list) {
          if (cancelExport) break;
          i++;
          const name = fileName(song, exOpts.drumVol, exOpts.diff, song.hasDrumStem);
          if ($('#exSkip').checked && existing.has(name.toLowerCase())) { log(`[${i}/${list.length}] skip (exists): ${name}`); continue; }
          log(`[${i}/${list.length}] ${song.artist} - ${song.title}`);
          try {
            const chart = await DHLib.loadChart(song);
            const art = await DHLib.loadArt(song);
            setStatus('Decoding audio…');
            await engine.load(await DHLib.audioFileList(song));
            const res = await renderOne(song, chart, art, exOpts.diff, exOpts.drumVol, await loadAnnots(song));
            commitStatus();
            const fh = await target.getFileHandle(name, { create: true });
            await writeBlob(fh, res.blob); ok++;
            log(`   ✓ ${name} (${(res.blob.size / 1048576).toFixed(1)} MB)`);
          } catch (e) { commitStatus(); if (e.message === 'cancelled') break; log(`   ✗ ${e.message}`); console.error(e); }
        }
        log(`Done: ${ok} exported in ${((performance.now() - t0) / 60000).toFixed(1)} min.`);
      }
    } catch (e) {
      commitStatus(); log(e.message === 'cancelled' ? 'Cancelled.' : '✗ ' + e.message); console.error(e);
    }
    exporting = false; $('#exCancel').textContent = 'Close'; $('#exGo').disabled = false; $('#exGo').textContent = single ? 'Export again…' : 'Run again…';
    $('#exBar').style.width = '100%';
  });

  if (!window.showSaveFilePicker || typeof VideoEncoder === 'undefined') $('#exportBtn').style.display = 'none';
  window.addEventListener('resize', () => { if (cur) { sizeCanvas(hw); applySong(); } });
  document.addEventListener('fullscreenchange', () => { if (cur) requestAnimationFrame(() => { sizeCanvas(hw); applySong(); }); });
  // offline cache only when hosted on a real website; on the local launcher (localhost) always load the latest files
  if ('serviceWorker' in navigator) {
    if (location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW', e));
    else navigator.serviceWorker.getRegistrations().then((rs) => rs.forEach((r) => r.unregister())).catch(() => {});
  }
  setPlayIcon();
  window.DH = { applyOutputs, engine, settings, openSong, renderer, get ed() { return ed; }, get songs() { return songs; }, get cur() { return cur; }, renderOne: (...a) => renderOne(...a), exOpts: () => exOpts, setExOpts: (o) => Object.assign(exOpts, o) };
})();
