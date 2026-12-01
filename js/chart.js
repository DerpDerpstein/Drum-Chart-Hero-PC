/* Converts notes.mid / notes.chart into a normalized drum chart. */
(function (G) {
  'use strict';

  const DIFFS = ['expert', 'hard', 'medium', 'easy'];
  const MIDI_BASE = { easy: 60, medium: 72, hard: 84, expert: 96 };
  const DIFF_INDEX = { easy: 0, medium: 1, hard: 2, expert: 3 };

  /* ---------- tempo map ---------- */
  function buildTempoMap(tempos, res) {
    tempos = tempos.slice().sort((a, b) => a.tick - b.tick);
    if (!tempos.length || tempos[0].tick > 0) tempos.unshift({ tick: 0, usPerBeat: 500000 });
    const map = []; let sec = 0;
    for (let i = 0; i < tempos.length; i++) {
      const t = tempos[i];
      if (i > 0) { const pv = map[map.length - 1]; sec = pv.sec + (t.tick - pv.tick) * pv.usPerBeat / 1e6 / res; }
      if (map.length && map[map.length - 1].tick === t.tick) map[map.length - 1] = { tick: t.tick, sec, usPerBeat: t.usPerBeat };
      else map.push({ tick: t.tick, sec, usPerBeat: t.usPerBeat });
    }
    return map;
  }
  function makeTickToSec(map, res) {
    return function (tick) {
      let lo = 0, hi = map.length - 1;
      while (lo < hi) { const m = (lo + hi + 1) >> 1; if (map[m].tick <= tick) lo = m; else hi = m - 1; }
      const s = map[lo];
      return s.sec + (tick - s.tick) * s.usPerBeat / 1e6 / res;
    };
  }

  function buildBeats(timeSigs, res, endTick, t2s) {
    const ts = timeSigs.slice().sort((a, b) => a.tick - b.tick);
    if (!ts.length || ts[0].tick > 0) ts.unshift({ tick: 0, num: 4, den: 4 });
    const beats = []; let tsi = 0; let tick = 0; let measure = 1;
    while (tick <= endTick + res * 4) {
      while (tsi + 1 < ts.length && ts[tsi + 1].tick <= tick) tsi++;
      const sig = ts[tsi];
      const beatLen = res * 4 / sig.den;
      const nextTs = tsi + 1 < ts.length ? ts[tsi + 1].tick : Infinity;
      for (let b = 0; b < sig.num; b++) {
        const bt = tick + b * beatLen;
        if (bt >= nextTs) { tick = nextTs; break; }
        beats.push({ time: t2s(bt), kind: b === 0 ? 'measure' : 'beat', measure });
        if (b === sig.num - 1) tick = bt + beatLen;
      }
      measure++;
      if (beats.length > 20000) break;
    }
    return beats;
  }

  function prettySection(raw) {
    let s = raw.replace(/^\[|\]$/g, '').trim();
    let m = s.match(/^section\s+(.*)$/i) || s.match(/^prc_(.*)$/i);
    if (!m) return null;
    s = m[1].replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
    s = s.replace(/\b([a-z])/g, (c) => c.toUpperCase());
    s = s.replace(/\b(\d+)([a-z])\b/gi, '$1$2');
    return s;
  }

  /* ---------- notes.mid ---------- */
  function fromMidi(buf, ini) {
    const midi = G.DHMidi.parseMidi(buf);
    const res = midi.division;
    const tempos = [], sigs = [];
    for (const tr of midi.tracks) for (const e of tr.events) {
      if (e.type === 'tempo') tempos.push(e);
      else if (e.type === 'timesig') sigs.push(e);
    }
    const map = buildTempoMap(tempos, res);
    const t2s = makeTickToSec(map, res);

    const findTrack = (name) => midi.tracks.find((t) => t.name.toUpperCase() === name);
    let drums = findTrack('PART DRUMS') || findTrack('PART DRUM') || findTrack('PART REAL_DRUMS_PS');
    const eventsTrack = findTrack('EVENTS');

    const sections = [];
    for (const tr of [eventsTrack].filter(Boolean)) for (const e of tr.events) {
      if (e.type !== 'text') continue;
      const nm = prettySection(e.text); if (nm) sections.push({ time: t2s(e.tick), name: nm });
    }

    let maxTick = 0;
    for (const tr of midi.tracks) for (const e of tr.events) if (e.tick > maxTick) maxTick = e.tick;

    const out = { source: 'mid', resolution: res, sections, difficulties: {}, rolls: {}, lanes: 4, pro: false, hasDrums: !!drums };
    if (drums) {
      const notes = G.DHMidi.pairNotes(drums.events);
      const texts = drums.events.filter((e) => e.type === 'text');
      const dynamics = texts.some((e) => /ENABLE_CHART_DYNAMICS/i.test(e.text));
      const fiveLane = String(ini.five_lane_drums || '').toLowerCase() === 'true' || notes.some((n) => n.note === 101 || n.note === 89 || n.note === 77 || n.note === 65);
      const toms = { 2: [], 3: [], 4: [] };
      for (const n of notes) { if (n.note >= 110 && n.note <= 112) toms[n.note - 108].push(n); }
      const hasTomMarkers = toms[2].length + toms[3].length + toms[4].length > 0;
      const proFlag = String(ini.pro_drums || '').toLowerCase() === 'true';
      const pro = !fiveLane && (proFlag || hasTomMarkers);
      out.lanes = fiveLane ? 5 : 4; out.pro = pro || fiveLane;

      const inRange = (list, tick) => list.some((r) => tick >= r.tick && tick < Math.max(r.endTick, r.tick + 1));
      const flams = notes.filter((n) => n.note === 109);
      const rollMarks = notes.filter((n) => n.note === 126 || n.note === 127);

      // disco flip ranges per difficulty
      const disco = { easy: [], medium: [], hard: [], expert: [] };
      const discoOpen = {};
      for (const e of texts) {
        const m = e.text.match(/\[?mix\s+(\d)\s+drums\d+([a-z]*)\]?/i);
        if (!m) continue;
        const dn = ['easy', 'medium', 'hard', 'expert'][+m[1]]; if (!dn) continue;
        const flag = (m[2] || '').toLowerCase();
        if (flag === 'd') { if (discoOpen[dn] == null) discoOpen[dn] = e.tick; }
        else if (discoOpen[dn] != null) { disco[dn].push({ tick: discoOpen[dn], endTick: e.tick }); discoOpen[dn] = null; }
      }
      for (const dn in discoOpen) if (discoOpen[dn] != null) disco[dn].push({ tick: discoOpen[dn], endTick: Infinity });

      for (const dn of DIFFS) {
        const base = MIDI_BASE[dn];
        const list = [];
        for (const n of notes) {
          let off = n.note - base;
          let doubleKick = false;
          if (dn === 'expert' && n.note === 95) { off = 0; doubleKick = true; }
          if (off < 0 || off > (fiveLane ? 5 : 4)) continue;
          const time = t2s(n.tick);
          if (off === 0) { list.push({ time, tick: n.tick, lane: -1, kind: 'kick', doubleKick }); continue; }
          let lane = off - 1; // 0 red,1 yellow,2 blue,3 green/orange,4 green(5L)
          let kind = 'tom';
          if (fiveLane) { kind = (lane === 1 || lane === 3) ? 'cymbal' : 'tom'; }
          else if (pro && off >= 2) { kind = inRange(toms[off], n.tick) ? 'tom' : 'cymbal'; }
          if (!fiveLane && inRange(disco[dn], n.tick)) {
            if (lane === 0) { lane = 1; kind = pro ? 'cymbal' : 'tom'; }
            else if (lane === 1 && kind === 'cymbal') { lane = 0; kind = 'tom'; }
          }
          const nt = { time, tick: n.tick, lane, kind };
          if (dynamics) { if (n.vel >= 127) nt.accent = true; else if (n.vel <= 1) nt.ghost = true; }
          if (flams.length && inRange(flams, n.tick)) nt.flam = true;
          list.push(nt);
        }
        list.sort((a, b) => a.time - b.time || a.lane - b.lane);
        out.difficulties[dn] = list;
        // rolls/swells (shown on expert & hard like RB/CH)
        out.rolls[dn] = (dn === 'expert' || dn === 'hard') ? rollMarks.map((r) => {
          const lanesIn = new Set(list.filter((x) => x.lane >= 0 && x.tick >= r.tick && x.tick < r.endTick).map((x) => x.lane));
          return { start: t2s(r.tick), end: t2s(r.endTick), lanes: [...lanesIn].slice(0, r.note === 126 ? 1 : 2) };
        }).filter((r) => r.lanes.length) : [];
        if (!list.length) delete out.difficulties[dn];
      }
    }
    const lastNote = Math.max(0, ...Object.values(out.difficulties).map((l) => l.length ? l[l.length - 1].tick : 0));
    out.beats = buildBeats(sigs, res, Math.max(maxTick, lastNote), t2s);
    out.endTime = t2s(Math.max(maxTick, lastNote));
    out.tempoMap = map;
    return out;
  }

  /* ---------- notes.chart ---------- */
  function fromChart(text, ini) {
    const secs = {}; let cur = null;
    for (let line of text.split(/\r?\n/)) {
      line = line.trim();
      if (!line) continue;
      const h = line.match(/^\[(.+)\]$/);
      if (h) { cur = h[1]; secs[cur] = []; continue; }
      if (line === '{' || line === '}' || !cur) continue;
      secs[cur].push(line);
    }
    let res = 192; let offset = 0;
    for (const l of secs.Song || []) {
      const m = l.match(/^(\w+)\s*=\s*"?([^"]*)"?$/); if (!m) continue;
      if (m[1] === 'Resolution') res = +m[2] || 192;
      if (m[1] === 'Offset') offset = parseFloat(m[2]) || 0;
    }
    const tempos = [], sigs = [];
    for (const l of secs.SyncTrack || []) {
      const m = l.match(/^(\d+)\s*=\s*(\w+)\s+(\d+)(?:\s+(\d+))?/); if (!m) continue;
      const tick = +m[1];
      if (m[2] === 'B') tempos.push({ tick, usPerBeat: 60e6 / (+m[3] / 1000) });
      else if (m[2] === 'TS') sigs.push({ tick, num: +m[3], den: Math.pow(2, m[4] != null ? +m[4] : 2) });
    }
    const map = buildTempoMap(tempos, res);
    const t2s = makeTickToSec(map, res);
    const sections = [];
    for (const l of secs.Events || []) {
      const m = l.match(/^(\d+)\s*=\s*E\s+"?([^"]*)"?/); if (!m) continue;
      const nm = prettySection(m[2]); if (nm) sections.push({ time: t2s(+m[1]), name: nm });
    }
    const names = { expert: 'ExpertDrums', hard: 'HardDrums', medium: 'MediumDrums', easy: 'EasyDrums' };
    const allNotes = [];
    for (const dn of DIFFS) for (const l of secs[names[dn]] || []) { const m = l.match(/^\d+\s*=\s*N\s+(\d+)/); if (m) allNotes.push(+m[1]); }
    const fiveLane = String(ini.five_lane_drums || '').toLowerCase() === 'true' || allNotes.includes(5);
    const out = { source: 'chart', resolution: res, sections, difficulties: {}, rolls: {}, lanes: fiveLane ? 5 : 4, pro: true, chartOffset: offset, hasDrums: false };
    let maxTick = 0;
    for (const dn of DIFFS) {
      const lines = secs[names[dn]]; if (!lines) continue;
      out.hasDrums = true;
      const byTick = new Map(); const rolls = [];
      for (const l of lines) {
        const m = l.match(/^(\d+)\s*=\s*([NS])\s+(\d+)\s+(\d+)/); if (!m) continue;
        const tick = +m[1], v = +m[3], len = +m[4];
        if (tick > maxTick) maxTick = tick;
        if (m[2] === 'S') { if (v === 65 || v === 66) rolls.push({ tick, endTick: tick + len, n: v }); continue; }
        if (!byTick.has(tick)) byTick.set(tick, []);
        byTick.get(tick).push(v);
      }
      const list = [];
      for (const [tick, vals] of byTick) {
        const time = t2s(tick);
        const set = new Set(vals);
        for (const v of vals) {
          if (v === 0 || v === 32) { list.push({ time, tick, lane: -1, kind: 'kick', doubleKick: v === 32 }); continue; }
          if (v < 1 || v > (fiveLane ? 5 : 4)) continue;
          const lane = v - 1; let kind = 'tom';
          if (fiveLane) kind = (lane === 1 || lane === 3) ? 'cymbal' : 'tom';
          else if (v >= 2 && set.has(64 + v)) kind = 'cymbal';
          const nt = { time, tick, lane, kind };
          if (set.has(33 + v)) nt.accent = true;
          if (set.has(39 + v)) nt.ghost = true;
          if (set.has(109)) nt.flam = true;
          list.push(nt);
        }
      }
      list.sort((a, b) => a.time - b.time || a.lane - b.lane);
      if (!list.length) continue;
      out.difficulties[dn] = list;
      out.rolls[dn] = rolls.map((r) => {
        const lanesIn = new Set(list.filter((x) => x.lane >= 0 && x.tick >= r.tick && x.tick < r.endTick).map((x) => x.lane));
        return { start: t2s(r.tick), end: t2s(r.endTick), lanes: [...lanesIn].slice(0, r.n === 65 ? 1 : 2) };
      }).filter((r) => r.lanes.length);
    }
    out.beats = buildBeats(sigs, res, maxTick, t2s);
    out.endTime = t2s(maxTick);
    out.tempoMap = map;
    return out;
  }

  function parseIni(text) {
    const o = {};
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*([^=\[;#]+?)\s*=\s*(.*?)\s*$/);
      if (m) o[m[1].toLowerCase()] = m[2];
    }
    return o;
  }

  G.DHChart = { fromMidi, fromChart, parseIni, DIFFS };
})(typeof window !== 'undefined' ? window : globalThis);
