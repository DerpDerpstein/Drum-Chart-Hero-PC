/* Drum highway renderer (Canvas 2D). Stateless per frame: draw(t) depends only on t,
   so the same code drives live playback and frame-exact video export. */
(function (G) {
  'use strict';

  const COLORS = {
    red: '#ff2b3a', yellow: '#ffd21a', blue: '#1f8fff', green: '#22d34a', orange: '#ff8c00', kick: '#ff8c00'
  };
  const LANES4 = ['red', 'yellow', 'blue', 'green'];
  const LANES5 = ['red', 'yellow', 'blue', 'orange', 'green'];
  const LABELS4 = ['SNARE', 'HI-HAT\nTOM 1', 'RIDE\nTOM 2', 'CRASH\nFLOOR'];
  const LABELS4_BASIC = ['SNARE', 'TOM 1', 'TOM 2', 'FLOOR'];
  const LABELS5 = ['SNARE', 'HI-HAT', 'TOM', 'CRASH', 'FLOOR'];

  function mkCanvas(w, h) {
    if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
    const c = document.createElement('canvas'); c.width = w; c.height = h; return c;
  }
  function shade(hex, f) { // f>0 lighten, f<0 darken
    const n = parseInt(hex.slice(1), 16); let r = n >> 16, g = (n >> 8) & 255, b = n & 255;
    if (f >= 0) { r += (255 - r) * f; g += (255 - g) * f; b += (255 - b) * f; }
    else { r *= 1 + f; g *= 1 + f; b *= 1 + f; }
    return `rgb(${r | 0},${g | 0},${b | 0})`;
  }
  function rgba(hex, a) { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`; }
  function rr(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x, y, w, h, r) : ctx.rect(x, y, w, h); }

  /* ---------- sprites ---------- */
  const SW = 256, SH = 112;
  function tomSprite(col, accent) {
    const c = mkCanvas(SW, SH), x = c.getContext('2d');
    const pad = 10, w = SW - pad * 2, h = SH - pad * 2;
    if (accent) { x.shadowColor = '#fff'; x.shadowBlur = 14; }
    rr(x, pad, pad, w, h, h / 2); x.fillStyle = '#0b0b10'; x.fill(); x.shadowBlur = 0;
    const g = x.createLinearGradient(0, pad, 0, pad + h);
    g.addColorStop(0, shade(col, 0.35)); g.addColorStop(0.45, col); g.addColorStop(1, shade(col, -0.45));
    rr(x, pad + 5, pad + 5, w - 10, h - 10, (h - 10) / 2); x.fillStyle = g; x.fill();
    x.globalAlpha = 0.55; rr(x, pad + 22, pad + 10, w - 44, h * 0.28, h * 0.14); x.fillStyle = '#fff'; x.fill(); x.globalAlpha = 1;
    x.lineWidth = accent ? 7 : 4; x.strokeStyle = accent ? '#ffffff' : 'rgba(255,255,255,0.85)';
    rr(x, pad + 3, pad + 3, w - 6, h - 6, (h - 6) / 2); x.stroke();
    return c;
  }
  /* 5-lane (Guitar Hero style) -> 4-lane Pro (Rock Band style), the usual mapping:
     red -> red tom, yellow -> yellow cymbal, blue -> blue tom, orange -> green cymbal, green -> green (floor) tom.
     When orange and green land together, the orange cymbal moves to blue (or yellow) so neither is lost. Cached per chart+difficulty. */
  function fourLane(ch, diff) {
    const cache = ch._four || (ch._four = {});
    if (cache[diff]) return cache[diff];
    const list = ch.difficulties[diff] || [];
    const byTick = new Map();
    for (const n of list) { if (n.lane < 0) continue; const k = n.tick != null ? n.tick : n.time; (byTick.get(k) || byTick.set(k, []).get(k)).push(n); }
    const out = [];
    for (const n of list) {
      if (n.lane < 0) { out.push(n); continue; }
      const m = Object.assign({}, n);
      if (n.lane === 0) { m.lane = 0; m.kind = 'tom'; }
      else if (n.lane === 1) { m.lane = 1; m.kind = 'cymbal'; }
      else if (n.lane === 2) { m.lane = 2; m.kind = 'tom'; }
      else if (n.lane === 4) { m.lane = 3; m.kind = 'tom'; }
      else if (n.lane === 3) {
        m.kind = 'cymbal'; m.lane = 3;
        const same = byTick.get(n.tick != null ? n.tick : n.time) || [];
        const has = (l) => same.some((x) => x.lane === l);
        if (has(4)) m.lane = !has(2) ? 2 : (!has(1) ? 1 : -2);
        if (m.lane === -2) continue; // all four pads already hit: drop the extra cymbal
      }
      out.push(m);
    }
    const map = [0, 1, 2, 3, 3];
    const rolls = ((ch.rolls && ch.rolls[diff]) || []).map((r) => Object.assign({}, r, { lanes: [...new Set(r.lanes.map((l) => map[l]))] }));
    return (cache[diff] = { notes: out, rolls });
  }

  function cymbalSprite(col, accent) {
    const c = mkCanvas(SW, SH), x = c.getContext('2d');
    const path = (k) => { // pointed "lens" cymbal shape, inset by k
      x.beginPath();
      x.moveTo(6 + k, SH * 0.52); x.lineTo(SW * 0.2 + k * 0.6, 8 + k); x.lineTo(SW * 0.8 - k * 0.6, 8 + k);
      x.lineTo(SW - 6 - k, SH * 0.52); x.lineTo(SW * 0.8 - k * 0.6, SH - 8 - k); x.lineTo(SW * 0.2 + k * 0.6, SH - 8 - k); x.closePath();
    };
    if (accent) { x.shadowColor = '#fff'; x.shadowBlur = 14; }
    path(0); x.fillStyle = '#0b0b10'; x.fill(); x.shadowBlur = 0;
    const g = x.createLinearGradient(0, 8, 0, SH - 8);
    g.addColorStop(0, shade(col, 0.4)); g.addColorStop(0.5, col); g.addColorStop(1, shade(col, -0.5));
    path(6); x.fillStyle = g; x.fill();
    // metallic center bell
    const cg = x.createRadialGradient(SW / 2, SH * 0.45, 2, SW / 2, SH * 0.5, SW * 0.22);
    cg.addColorStop(0, 'rgba(255,255,255,0.95)'); cg.addColorStop(0.35, 'rgba(255,255,255,0.55)'); cg.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = cg; x.beginPath(); x.ellipse(SW / 2, SH * 0.5, SW * 0.26, SH * 0.3, 0, 0, Math.PI * 2); x.fill();
    x.lineWidth = accent ? 7 : 4; x.strokeStyle = accent ? '#fff' : 'rgba(255,255,255,0.9)'; path(3); x.stroke();
    return c;
  }
  function kickSprite(col) {
    const W = 1024, H = 52; const c = mkCanvas(W, H), x = c.getContext('2d');
    rr(x, 2, 2, W - 4, H - 4, H / 2); x.fillStyle = '#0b0b10'; x.fill();
    const g = x.createLinearGradient(0, 0, 0, H); g.addColorStop(0, shade(col, 0.45)); g.addColorStop(0.5, col); g.addColorStop(1, shade(col, -0.5));
    rr(x, 7, 7, W - 14, H - 14, (H - 14) / 2); x.fillStyle = g; x.fill();
    x.globalAlpha = 0.5; rr(x, 30, 10, W - 60, 10, 5); x.fillStyle = '#fff'; x.fill(); x.globalAlpha = 1;
    x.lineWidth = 3; x.strokeStyle = 'rgba(255,255,255,0.8)'; rr(x, 5, 5, W - 10, H - 10, (H - 10) / 2); x.stroke();
    return c;
  }
  function padSprite(col) {
    const c = mkCanvas(SW, SH), x = c.getContext('2d');
    const pad = 8, w = SW - pad * 2, h = SH - pad * 2;
    rr(x, pad, pad, w, h, h / 2); x.fillStyle = 'rgba(0,0,0,0.65)'; x.fill();
    x.lineWidth = 9; x.strokeStyle = col; rr(x, pad + 5, pad + 5, w - 10, h - 10, (h - 10) / 2); x.stroke();
    x.lineWidth = 2; x.strokeStyle = 'rgba(255,255,255,0.6)'; rr(x, pad + 12, pad + 12, w - 24, h - 24, (h - 24) / 2); x.stroke();
    return c;
  }

  class HighwayRenderer {
    constructor(canvas) {
      this.canvas = canvas; this.ctx = canvas.getContext('2d');
      this.opts = { lookahead: 1.6, labels: true, header: true, laneCount: 4 };
      this.sprites = {}; this.song = null; this.bgArt = null;
    }
    setOptions(o) { Object.assign(this.opts, o); }
    sprite(key, fn) { return this.sprites[key] || (this.sprites[key] = fn()); }

    /* song: { chart, diff, title, artist, album, art(ImageBitmap|null), duration, offset } */
    setSong(song) {
      this.song = song;
      const ch = song.chart;
      const five = ch.lanes === 5 && song.fiveLane === true; // 5-lane charts fold onto the 4-lane Rock Band highway unless asked not to
      this.laneNames = five ? LANES5 : LANES4;
      this.laneLabels = five ? LABELS5 : (ch.pro ? LABELS4 : LABELS4_BASIC);
      const src = ch.lanes === 5 && !five ? fourLane(ch, song.diff) : { notes: ch.difficulties[song.diff] || [], rolls: (ch.rolls && ch.rolls[song.diff]) || [] };
      this.notes = src.notes.filter((n) => !(n.doubleKick && song.noDoubleKick));
      this.rolls = src.rolls;
      this.setAnnotations(song.annotations || []);
      this.bgArt = null;
      if (song.art) {
        const W = this.canvas.width, H = this.canvas.height;
        const b = mkCanvas(Math.round(W / 4), Math.round(H / 4)); const x = b.getContext('2d');
        const s = Math.max(b.width / song.art.width, b.height / song.art.height);
        try { x.filter = 'blur(10px) brightness(0.35) saturate(1.3)'; } catch (e) { /* ignore */ }
        x.drawImage(song.art, (b.width - song.art.width * s) / 2, (b.height - song.art.height * s) / 2, song.art.width * s, song.art.height * s);
        this.bgArt = b;
      }
    }

    /* Portrait (9:16) keeps the original phone layout. Landscape (16:9) gives the highway the full
       height: the strike line sits as low as the kick bar + labels allow, and the width is a fraction
       of the height (hwScale), limited to the space between the side panels (hwAvailW, centred on hwCx). */
    /* ---- your own text notes on the chart: [{ time (chart s), text }] ---- */
    setAnnotations(list) { this.annots = (list || []).slice().sort((a, b) => a.time - b.time); }
    /* screen <-> time, for dragging and clicking the highway (canvas pixels; dt relative to the drawn time) */
    dtAtY(y) {
      const g = this.geom(); y = Math.max(g.topY, y);
      const z = Math.max(-0.35, (g.sY - g.vY) / Math.max(1e-3, y - g.vY) - 1);
      return z / g.Zfar * this.opts.lookahead;
    }
    yAtDt(dt) { const g = this.geom(); const z = dt / this.opts.lookahead * g.Zfar; return g.vY + (g.sY - g.vY) / (1 + z); }
    /* is canvas point (x, y) on the highway itself (not the background beside it)? */
    onHighway(x, y) {
      const g = this.geom(); if (y < g.topY - 10 || y > g.H) return false;
      const z = Math.max(-0.3, (g.sY - g.vY) / Math.max(1e-3, y - g.vY) - 1);
      const half = 0.56 * g.nearW / (1 + z);
      return Math.abs(x - g.cx) <= half;
    }
    /* the progress bar drawn when the side panels are hidden: returns 0..1 if (x, y) is on it */
    progressAt(x, y) {
      if (!this.opts.progress) return null;
      const g = this.geom(), { W, H } = g; let x0, x1, yb;
      if (g.land) { yb = H - H * 0.026; x0 = W * 0.035 + H * 0.06; x1 = W * 0.965 - H * 0.06; }
      else { yb = H - H * 0.022; x0 = W * 0.06; x1 = W * 0.94; }
      if (Math.abs(y - yb) > H * 0.03 || x < x0 - 20 || x > x1 + 20) return null;
      return Math.max(0, Math.min(1, (x - x0) / (x1 - x0)));
    }
    railXAt(dt, side) { const g = this.geom(); const z = dt / this.opts.lookahead * g.Zfar; return g.cx + (side || 0.5) * g.nearW / (1 + z); }

    geom() {
      const W = this.canvas.width, H = this.canvas.height, o = this.opts;
      const nL = this.laneNames ? this.laneNames.length : 4;
      const land = W > H * 1.1;
      const farScale = o.farScale || 0.36;
      let nearW, cx = W / 2, sY, topY, u;
      if (land) {
        const avail = o.hwAvailW != null ? o.hwAvailW : W * 0.55;
        nearW = Math.max(60, Math.min(avail, H * (o.hwScale || 0.8) * (nL === 5 ? 1.1 : 1)));
        if (o.hwCx != null) cx = o.hwCx;
        u = nearW / 994;
        const gemH = (nearW / nL) * 0.86 * SH / SW, kickH = gemH * 0.42;
        const fs = Math.round(26 * u);
        const below = gemH * 0.42 + kickH * 1.3 + (o.labels ? 14 * u + fs * 2.4 : 0) + (o.progress !== false ? H * 0.055 : H * 0.022);
        sY = H - below; topY = H * 0.022;
      } else {
        nearW = W * (nL === 5 ? 0.96 : 0.92);
        sY = H * (o.strikeFrac || 0.835); topY = H * (o.header ? 0.135 : 0.04);
        u = W / 1080;
      }
      const vY = (topY - sY * farScale) / (1 - farScale);
      const Zfar = 1 / farScale - 1;
      return { W, H, sY, topY, vY, Zfar, nearW, cx, land, u };
    }

    draw(t) {
      const ctx = this.ctx, g = this.geom(), { W, H } = g;
      const look = this.opts.lookahead; const song = this.song;
      const scaleAt = (z) => 1 / (1 + z);
      const yAt = (z) => g.vY + (g.sY - g.vY) * scaleAt(z);
      const xAt = (xw, z) => g.cx + xw * g.nearW * scaleAt(z);
      const zOf = (dt) => (dt / look) * g.Zfar;
      const nL = this.laneNames.length; const laneW = 1 / nL;
      const laneX = (i) => -0.5 + laneW * (i + 0.5);

      // background
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
      const bg = ctx.createLinearGradient(0, 0, 0, H); bg.addColorStop(0, '#0c0d0e'); bg.addColorStop(1, '#050505');
      ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
      if (this.bgArt) { ctx.globalAlpha = 0.9; ctx.drawImage(this.bgArt, 0, 0, W, H); ctx.globalAlpha = 1; }

      // highway surface
      const zNear = -0.07;
      ctx.beginPath();
      ctx.moveTo(xAt(-0.5, zNear), yAt(zNear)); ctx.lineTo(xAt(0.5, zNear), yAt(zNear));
      ctx.lineTo(xAt(0.5, g.Zfar), yAt(g.Zfar)); ctx.lineTo(xAt(-0.5, g.Zfar), yAt(g.Zfar)); ctx.closePath();
      const hg = ctx.createLinearGradient(0, g.topY, 0, g.sY);
      hg.addColorStop(0, 'rgba(15,16,17,0.92)'); hg.addColorStop(1, 'rgba(27,28,30,0.96)');
      ctx.fillStyle = hg; ctx.fill();
      // lane tint stripes
      for (let i = 0; i < nL; i++) {
        const a = laneX(i) - laneW / 2, b = laneX(i) + laneW / 2;
        ctx.beginPath(); ctx.moveTo(xAt(a, zNear), yAt(zNear)); ctx.lineTo(xAt(b, zNear), yAt(zNear));
        ctx.lineTo(xAt(b, g.Zfar), yAt(g.Zfar)); ctx.lineTo(xAt(a, g.Zfar), yAt(g.Zfar)); ctx.closePath();
        const lg = ctx.createLinearGradient(0, g.topY, 0, g.sY);
        lg.addColorStop(0, rgba(COLORS[this.laneNames[i]], 0.0)); lg.addColorStop(1, rgba(COLORS[this.laneNames[i]], 0.07));
        ctx.fillStyle = lg; ctx.fill();
      }
      // rolls / swells
      for (const r of this.rolls) {
        if (r.end < t || r.start > t + look) continue;
        const z0 = Math.max(zNear, zOf(r.start - t)), z1 = Math.min(g.Zfar, zOf(r.end - t));
        for (const li of r.lanes) {
          const a = laneX(li) - laneW * 0.42, b = laneX(li) + laneW * 0.42;
          ctx.beginPath(); ctx.moveTo(xAt(a, z0), yAt(z0)); ctx.lineTo(xAt(b, z0), yAt(z0));
          ctx.lineTo(xAt(b, z1), yAt(z1)); ctx.lineTo(xAt(a, z1), yAt(z1)); ctx.closePath();
          ctx.fillStyle = rgba(COLORS[this.laneNames[li]], 0.28); ctx.fill();
        }
      }
      // lane dividers
      ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(255,255,255,0.10)';
      for (let i = 1; i < nL; i++) { const xw = -0.5 + laneW * i; ctx.beginPath(); ctx.moveTo(xAt(xw, zNear), yAt(zNear)); ctx.lineTo(xAt(xw, g.Zfar), yAt(g.Zfar)); ctx.stroke(); }
      // beat lines
      const beats = song.chart.beats || [];
      let bi = lowerBound(beats, t - 0.2);
      for (; bi < beats.length && beats[bi].time <= t + look; bi++) {
        const b = beats[bi]; const z = zOf(b.time - t); if (z < zNear) continue;
        const s = scaleAt(z); const y = yAt(z);
        const isM = b.kind === 'measure';
        ctx.strokeStyle = isM ? 'rgba(255,255,255,0.55)' : 'rgba(255,255,255,0.18)';
        ctx.lineWidth = (isM ? 6 : 2.5) * s * g.u;
        ctx.beginPath(); ctx.moveTo(xAt(-0.5, z), y); ctx.lineTo(xAt(0.5, z), y); ctx.stroke();
        if (isM && this.opts.measureNumbers) {
          ctx.fillStyle = 'rgba(255,255,255,0.35)'; ctx.font = `600 ${Math.round(22 * s * g.u)}px system-ui, sans-serif`;
          ctx.textAlign = 'right'; ctx.textBaseline = 'middle'; ctx.fillText(String(b.measure), xAt(-0.5, z) - 8 * s, y);
        }
      }
      // section markers on highway
      for (const sec of song.chart.sections || []) {
        if (sec.time < t || sec.time > t + look) continue;
        const z = zOf(sec.time - t); const s = scaleAt(z); const y = yAt(z);
        ctx.strokeStyle = 'rgba(120,220,255,0.7)'; ctx.lineWidth = 3 * s * g.u;
        ctx.setLineDash([12 * s * g.u, 10 * s * g.u]); ctx.beginPath(); ctx.moveTo(xAt(-0.5, z), y); ctx.lineTo(xAt(0.5, z), y); ctx.stroke(); ctx.setLineDash([]);
        ctx.font = `700 ${Math.round(30 * s * g.u)}px system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
        ctx.fillStyle = 'rgba(160,230,255,0.95)'; ctx.fillText(sec.name.toUpperCase(), g.cx, y - 6 * s * g.u);
      }
      // side rails
      for (const side of [-0.5, 0.5]) {
        ctx.strokeStyle = 'rgba(200,210,255,0.85)'; ctx.lineWidth = 5 * g.u;
        ctx.shadowColor = 'rgba(140,160,255,0.9)'; ctx.shadowBlur = 12 * g.u;
        ctx.beginPath(); ctx.moveTo(xAt(side, zNear), yAt(zNear)); ctx.lineTo(xAt(side, g.Zfar), yAt(g.Zfar)); ctx.stroke();
      }
      ctx.shadowBlur = 0;

      // strike line + pads
      const sy = yAt(0);
      ctx.fillStyle = 'rgba(255,255,255,0.92)'; ctx.fillRect(xAt(-0.5, 0), sy - 3 * g.u, g.nearW, 6 * g.u);
      const laneWpx = g.nearW * laneW;
      const gemW = laneWpx * 0.86, gemH = gemW * SH / SW;
      // kick target bar
      const kickH = gemH * 0.42;
      ctx.drawImage(this.sprite('padkick', () => padSprite(COLORS.kick)), xAt(-0.49, 0), sy + gemH * 0.42, g.nearW * 0.98, kickH * 1.3);
      for (let i = 0; i < nL; i++) {
        const col = COLORS[this.laneNames[i]];
        ctx.drawImage(this.sprite('pad' + i + col, () => padSprite(col)), xAt(laneX(i), 0) - gemW * 0.53, sy - gemH * 0.53, gemW * 1.06, gemH * 1.06);
      }

      // your notes: an amber line across the highway at each one, and the beat you've selected
      const annVis = (this.annots || []).filter((a) => a.time - t > -0.6 && a.time - t <= look * 1.02);
      for (const a of annVis) {
        const z = zOf(a.time - t); if (z < zNear) continue; const s = scaleAt(z), y = yAt(z);
        ctx.strokeStyle = 'rgba(255,190,70,0.85)'; ctx.lineWidth = 4 * s * g.u; ctx.setLineDash([16 * s * g.u, 9 * s * g.u]);
        ctx.beginPath(); ctx.moveTo(xAt(-0.5, z), y); ctx.lineTo(xAt(0.5, z), y); ctx.stroke(); ctx.setLineDash([]);
      }
      if (this.opts.selTime != null) {
        const z = zOf(this.opts.selTime - t);
        if (z >= zNear && z <= g.Zfar) {
          const s = scaleAt(z), y = yAt(z);
          ctx.shadowColor = 'rgba(255,255,255,0.9)'; ctx.shadowBlur = 14 * g.u;
          ctx.strokeStyle = '#fff'; ctx.lineWidth = 5 * s * g.u;
          ctx.beginPath(); ctx.moveTo(xAt(-0.53, z), y); ctx.lineTo(xAt(0.53, z), y); ctx.stroke(); ctx.shadowBlur = 0;
          if (this.opts.selLabel) {
            ctx.font = `800 ${Math.round(24 * g.u * (0.7 + 0.3 * s))}px system-ui, sans-serif`; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
            ctx.fillStyle = '#fff'; ctx.fillText(this.opts.selLabel, xAt(-0.53, z) - 10 * g.u, y);
          }
        }
      }

      // notes: collect visible
      const notes = this.notes;
      let ni = lowerBound(notes, t - 0.25);
      const vis = [];
      for (; ni < notes.length && notes[ni].time <= t + look * 1.02; ni++) vis.push(notes[ni]);
      // hit flashes (notes just passed)
      const FL = 0.16;
      for (const n of vis) {
        const age = t - n.time; if (age < 0 || age > FL) continue;
        const a = 1 - age / FL;
        if (n.lane < 0) {
          const gy = sy + gemH * 0.42 + kickH * 0.65;
          const kg = ctx.createRadialGradient(g.cx, gy, 0, g.cx, gy, g.nearW * 0.55);
          kg.addColorStop(0, rgba(COLORS.kick, 0.55 * a)); kg.addColorStop(1, rgba(COLORS.kick, 0));
          ctx.fillStyle = kg; ctx.beginPath(); ctx.ellipse(g.cx, gy, g.nearW * 0.55, gemH * 1.3, 0, 0, Math.PI * 2); ctx.fill();
        } else {
          const col = COLORS[this.laneNames[n.lane]]; const cx = xAt(laneX(n.lane), 0);
          const r = gemW * (0.55 + (1 - a) * 0.5);
          const rg = ctx.createRadialGradient(cx, sy, 0, cx, sy, r);
          rg.addColorStop(0, `rgba(255,255,255,${0.9 * a})`); rg.addColorStop(0.35, rgba(col, 0.75 * a)); rg.addColorStop(1, rgba(col, 0));
          ctx.fillStyle = rg; ctx.beginPath(); ctx.ellipse(cx, sy, r, r * 0.6, 0, 0, Math.PI * 2); ctx.fill();
        }
      }
      // draw far -> near; kicks under pads at same time
      for (let i = vis.length - 1; i >= 0; i--) {
        const n = vis[i]; if (n.lane >= 0) continue; this.drawNote(n, t, g, zOf, scaleAt, yAt, xAt, laneX, laneW);
      }
      for (let i = vis.length - 1; i >= 0; i--) { const n = vis[i]; if (n.lane < 0) continue; this.drawNote(n, t, g, zOf, scaleAt, yAt, xAt, laneX, laneW); }

      // fade into distance
      const fadeH = H * 0.09;
      const fg = ctx.createLinearGradient(0, g.topY - 2, 0, g.topY + fadeH);
      fg.addColorStop(0, 'rgba(9,9,10,1)'); fg.addColorStop(1, 'rgba(9,9,10,0)');
      ctx.fillStyle = fg;
      if (g.land) { // fade only the far end of the highway, not the whole width of the screen
        const zf = g.Zfar * 1.03, x0 = xAt(-0.55, zf), x1 = xAt(0.55, zf);
        const zb = Math.max(0, (g.sY - (g.topY + fadeH)) / Math.max(1, (g.topY + fadeH) - g.vY)), xb0 = xAt(-0.55, zb), xb1 = xAt(0.55, zb);
        ctx.beginPath(); ctx.moveTo(x0, g.topY - 4); ctx.lineTo(x1, g.topY - 4); ctx.lineTo(xb1, g.topY + fadeH); ctx.lineTo(xb0, g.topY + fadeH); ctx.closePath(); ctx.fill();
      } else ctx.fillRect(0, g.topY - 2, W, fadeH + 2);

      // lane labels
      if (this.opts.labels) {
        const ly = sy + gemH * 0.42 + kickH * 1.3 + (g.land ? 14 * g.u : H * 0.022);
        const fs = g.land ? Math.round(26 * g.u) : Math.round(H * 0.0135);
        ctx.font = `800 ${fs}px system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
        for (let i = 0; i < nL; i++) {
          ctx.fillStyle = COLORS[this.laneNames[i]];
          const lines = this.laneLabels[i].split('\n');
          lines.forEach((ln, k) => ctx.fillText(ln, xAt(laneX(i), 0), ly + k * fs * 1.15));
        }
        ctx.fillStyle = COLORS.kick; ctx.textBaseline = 'middle'; ctx.font = `800 ${Math.round(fs * 0.85)}px system-ui, sans-serif`;
        ctx.fillText('KICK', g.cx, sy + gemH * 0.42 + kickH * 0.65);
      }
      this.drawAnnotations(t, g, annVis, zOf, scaleAt, yAt, xAt);
      if (this.opts.header) (g.land ? this.drawHeaderSide(t, g) : this.drawHeader(t, g));
      if (this.opts.progress !== false) this.drawProgress(t, g);
    }

    /* text bubbles to the right of the highway; they ride the highway and light up as they reach the line */
    drawAnnotations(t, g, list, zOf, scaleAt, yAt, xAt) {
      this.annotHits = [];
      if (!list.length) return;
      const ctx = this.ctx, { W, H } = g, u = g.u;
      const right = this.opts.annotRight != null ? this.opts.annotRight : W - H * 0.02;
      for (let i = list.length - 1; i >= 0; i--) { // far first, so nearer ones sit on top
        const a = list[i]; const dt = a.time - t;
        const z = Math.max(0, zOf(dt)), s = scaleAt(z), y = yAt(z);
        const alpha = dt < 0 ? Math.max(0, 1 + dt / 0.6) : Math.min(1, (g.Zfar * 1.02 - z) / (g.Zfar * 0.12));
        if (alpha <= 0) continue;
        const hot = dt < 0.2 && dt > -0.6;
        // text size follows the screen (not the highway), times the "Note text size" setting
        const base = (g.land ? H * 0.024 : W * 0.026) * (this.opts.noteScale || 1.8);
        const fs = Math.round(base * (0.7 + 0.3 * s)); const pad = fs * 0.45;
        const rail = xAt(0.5, z);
        let x = rail + 16 * u; let maxW = right - x - pad * 2;
        let overlap = false;
        if (maxW < fs * 6) { maxW = Math.max(fs * 6, Math.min(fs * 11, right - g.cx)); x = right - maxW - pad * 2; overlap = true; } // no room beside it: sit over the right lanes
        ctx.font = `700 ${fs}px system-ui, sans-serif`;
        const lines = wrap(ctx, a.text, maxW, 4);
        const tw = Math.max(...lines.map((l) => ctx.measureText(l).width));
        const bw = tw + pad * 2, bh = lines.length * fs * 1.22 + pad * 1.2, by = y - bh / 2;
        ctx.globalAlpha = alpha;
        if (!overlap) { ctx.strokeStyle = 'rgba(255,190,70,0.8)'; ctx.lineWidth = Math.max(2.5 * u, fs * 0.08); ctx.beginPath(); ctx.moveTo(rail, y); ctx.lineTo(x, y); ctx.stroke(); }
        if (hot) { ctx.shadowColor = 'rgba(255,180,40,0.95)'; ctx.shadowBlur = 26 * u; }
        rr(ctx, x, by, bw, bh, Math.min(bh / 2, fs * 0.6)); ctx.fillStyle = hot ? 'rgba(255,176,32,0.96)' : 'rgba(34,24,8,0.9)'; ctx.fill(); ctx.shadowBlur = 0;
        ctx.lineWidth = Math.max(2 * u, fs * 0.06); ctx.strokeStyle = 'rgba(255,190,70,0.9)'; ctx.stroke();
        ctx.fillStyle = hot ? '#1a0e00' : '#ffe2a8'; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
        lines.forEach((ln, k) => ctx.fillText(ln, x + pad, by + pad * 0.6 + k * fs * 1.22));
        ctx.globalAlpha = 1;
        this.annotHits.push({ a, x, y: by, w: bw, h: bh });
      }
    }

    drawNote(n, t, g, zOf, scaleAt, yAt, xAt, laneX, laneW) {
      const ctx = this.ctx; const dt = n.time - t; if (dt < -0.001) return; // auto-hit: vanish at the line
      const z = zOf(dt); if (z > g.Zfar * 1.02) return;
      const s = scaleAt(z); const y = yAt(z);
      const laneWpx = g.nearW * laneW * s;
      const fadeIn = Math.min(1, (g.Zfar * 1.02 - z) / (g.Zfar * 0.12));
      ctx.globalAlpha = fadeIn;
      if (n.lane < 0) {
        const w = g.nearW * s * 0.98, h = g.nearW * laneW * 0.86 * SH / SW * 0.42 * s * 1.15;
        ctx.drawImage(this.sprite('kick', () => kickSprite(COLORS.kick)), xAt(-0.49, z), y - h / 2, w, h);
      } else {
        const col = COLORS[this.laneNames[n.lane]];
        const key = n.kind + col + (n.accent ? 'A' : '');
        const spr = this.sprite(key, () => (n.kind === 'cymbal' ? cymbalSprite(col, n.accent) : tomSprite(col, n.accent)));
        let w = laneWpx * (n.kind === 'cymbal' ? 0.92 : 0.86); let h = w * SH / SW;
        if (n.ghost) { w *= 0.72; h *= 0.72; ctx.globalAlpha = fadeIn * 0.6; }
        const cx = xAt(laneX(n.lane), z);
        if (n.flam) { // ghost grace-note just ahead
          const z2 = z + 0.035 * g.Zfar; const s2 = scaleAt(z2);
          const w2 = w * s2 / s * 0.8, h2 = h * s2 / s * 0.8;
          const a0 = ctx.globalAlpha; ctx.globalAlpha = a0 * 0.55;
          ctx.drawImage(spr, xAt(laneX(n.lane), z2) - w2 / 2, yAt(z2) - h2 / 2, w2, h2); ctx.globalAlpha = a0;
        }
        ctx.drawImage(spr, cx - w / 2, y - h / 2, w, h);
      }
      ctx.globalAlpha = 1;
    }

    drawHeader(t, g) {
      const ctx = this.ctx, { W, H } = g, s = this.song;
      const pad = W * 0.045; const art = H * 0.07;
      let x = pad;
      if (s.art) {
        ctx.save(); rr(ctx, pad, pad, art, art, 12 * W / 1080); ctx.clip(); ctx.drawImage(s.art, pad, pad, art, art); ctx.restore();
        x = pad + art + W * 0.03;
      }
      ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.fillStyle = '#fff';
      const fT = Math.round(H * 0.024);
      ctx.font = `800 ${fT}px system-ui, sans-serif`;
      ctx.fillText(fit(ctx, s.title || '', W - x - pad), x, pad + art * 0.06);
      ctx.font = `500 ${Math.round(fT * 0.72)}px system-ui, sans-serif`; ctx.fillStyle = 'rgba(255,255,255,0.75)';
      ctx.fillText(fit(ctx, s.artist || '', W - x - pad), x, pad + art * 0.06 + fT * 1.25);
      // current section pill
      const secs = this.song.chart.sections || [];
      let cur = null; for (const sc of secs) { if (sc.time <= t + 0.05) cur = sc; else break; }
      const label = cur ? cur.name.toUpperCase() : (t < 0 ? 'GET READY' : '');
      if (label) {
        ctx.font = `700 ${Math.round(fT * 0.62)}px system-ui, sans-serif`;
        const tw = ctx.measureText(label).width; const ph = fT * 1.1; const py = pad + art * 0.06 + fT * 2.3;
        rr(ctx, x, py, tw + fT, ph, ph / 2); ctx.fillStyle = 'rgba(120,220,255,0.18)'; ctx.fill();
        ctx.fillStyle = 'rgba(170,235,255,1)'; ctx.textBaseline = 'middle'; ctx.fillText(label, x + fT / 2, py + ph / 2);
      }
      if (s.diffLabel) {
        ctx.font = `800 ${Math.round(fT * 0.55)}px system-ui, sans-serif`; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
        ctx.fillStyle = 'rgba(255,255,255,0.5)'; ctx.fillText(s.diffLabel.toUpperCase(), W - pad, pad + art * 0.06 + fT * 2.3 + fT * 0.55);
      }
    }

    /* 16:9 header: big cover + title in the column to the left of the highway */
    drawHeaderSide(t, g) {
      const ctx = this.ctx, { H } = g, s = this.song;
      const colW = g.cx - g.nearW * 0.62; const pad = H * 0.05; const innerW = colW - pad * 1.6;
      if (innerW < H * 0.14) return this.drawHeader(t, g);
      const x = pad; let y = pad;
      if (s.art) {
        const art = Math.min(innerW, H * 0.32);
        ctx.save(); rr(ctx, x, y, art, art, H * 0.014); ctx.clip(); ctx.drawImage(s.art, x, y, art, art); ctx.restore();
        ctx.strokeStyle = 'rgba(255,255,255,0.12)'; ctx.lineWidth = 2; rr(ctx, x, y, art, art, H * 0.014); ctx.stroke();
        y += art + H * 0.035;
      }
      const fT = Math.round(Math.min(H * 0.04, innerW * 0.1));
      ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.fillStyle = '#fff';
      ctx.font = `800 ${fT}px system-ui, sans-serif`;
      for (const ln of wrap(ctx, s.title || '', innerW, 2)) { ctx.fillText(ln, x, y); y += fT * 1.18; }
      ctx.font = `500 ${Math.round(fT * 0.66)}px system-ui, sans-serif`; ctx.fillStyle = 'rgba(255,255,255,0.75)';
      ctx.fillText(fit(ctx, s.artist || '', innerW), x, y + fT * 0.1); y += fT * 1.25;
      const secs = s.chart.sections || [];
      let cur = null; for (const sc of secs) { if (sc.time <= t + 0.05) cur = sc; else break; }
      const label = cur ? cur.name.toUpperCase() : (t < 0 ? 'GET READY' : '');
      y += fT * 0.35;
      if (label) {
        ctx.font = `700 ${Math.round(fT * 0.5)}px system-ui, sans-serif`;
        const txt = fit(ctx, label, innerW - fT); const tw = ctx.measureText(txt).width; const ph = fT * 0.95;
        rr(ctx, x, y, tw + fT, ph, ph / 2); ctx.fillStyle = 'rgba(120,220,255,0.18)'; ctx.fill();
        ctx.fillStyle = 'rgba(170,235,255,1)'; ctx.textBaseline = 'middle'; ctx.fillText(txt, x + fT / 2, y + ph / 2);
        y += ph + fT * 0.4;
      }
      if (s.diffLabel) {
        ctx.font = `800 ${Math.round(fT * 0.46)}px system-ui, sans-serif`; ctx.textBaseline = 'top';
        ctx.fillStyle = 'rgba(255,255,255,0.5)'; ctx.fillText(s.diffLabel.toUpperCase() + ' DRUMS', x, y);
      }
    }

    drawProgress(t, g) {
      const ctx = this.ctx, { W, H } = g, dur = this.song.duration || 1;
      if (g.land) return this.drawProgressWide(t, g);
      const y = H - H * 0.022, x0 = W * 0.06, x1 = W * 0.94, bh = Math.max(4, H * 0.003);
      ctx.fillStyle = 'rgba(255,255,255,0.15)'; rr(ctx, x0, y, x1 - x0, bh, bh / 2); ctx.fill();
      const p = Math.max(0, Math.min(1, t / dur));
      ctx.fillStyle = 'rgba(255,255,255,0.85)'; rr(ctx, x0, y, (x1 - x0) * p, bh, bh / 2); ctx.fill();
      for (const sc of this.song.chart.sections || []) { const sx = x0 + (x1 - x0) * Math.min(1, sc.time / dur); ctx.fillStyle = 'rgba(120,220,255,0.6)'; ctx.fillRect(sx - 1, y - bh, 2, bh * 3); }
      ctx.font = `600 ${Math.round(H * 0.011)}px system-ui, sans-serif`; ctx.fillStyle = 'rgba(255,255,255,0.6)';
      ctx.textBaseline = 'bottom'; ctx.textAlign = 'left'; ctx.fillText(fmtTime(Math.max(0, t)), x0, y - bh);
      ctx.textAlign = 'right'; ctx.fillText(fmtTime(dur), x1, y - bh);
    }
    drawProgressWide(t, g) {
      const ctx = this.ctx, { W, H } = g, dur = this.song.duration || 1;
      const bh = Math.max(4, H * 0.005), y = H - H * 0.026, x0 = W * 0.035 + H * 0.06, x1 = W * 0.965 - H * 0.06;
      ctx.fillStyle = 'rgba(255,255,255,0.15)'; rr(ctx, x0, y - bh / 2, x1 - x0, bh, bh / 2); ctx.fill();
      const p = Math.max(0, Math.min(1, t / dur));
      ctx.fillStyle = 'rgba(255,255,255,0.85)'; rr(ctx, x0, y - bh / 2, (x1 - x0) * p, bh, bh / 2); ctx.fill();
      for (const sc of this.song.chart.sections || []) { const sx = x0 + (x1 - x0) * Math.min(1, sc.time / dur); ctx.fillStyle = 'rgba(120,220,255,0.6)'; ctx.fillRect(sx - 1, y - bh * 1.5, 2, bh * 3); }
      ctx.font = `600 ${Math.round(H * 0.019)}px system-ui, sans-serif`; ctx.fillStyle = 'rgba(255,255,255,0.7)'; ctx.textBaseline = 'middle';
      ctx.textAlign = 'right'; ctx.fillText(fmtTime(Math.max(0, t)), x0 - H * 0.012, y);
      ctx.textAlign = 'left'; ctx.fillText(fmtTime(dur), x1 + H * 0.012, y);
    }
  }

  function wrap(ctx, s, maxW, maxLines) {
    const words = String(s).split(/\s+/).filter(Boolean); const lines = []; let line = '';
    for (let i = 0; i < words.length; i++) {
      const tryL = line ? line + ' ' + words[i] : words[i];
      if (ctx.measureText(tryL).width <= maxW || !line) { line = tryL; continue; }
      if (lines.length === maxLines - 1) { line = fit(ctx, line + ' ' + words.slice(i).join(' '), maxW); lines.push(line); return lines; }
      lines.push(line); line = words[i];
    }
    if (line) lines.push(fit(ctx, line, maxW));
    return lines;
  }
  function fit(ctx, s, maxW) { if (ctx.measureText(s).width <= maxW) return s; while (s.length > 1 && ctx.measureText(s + '…').width > maxW) s = s.slice(0, -1); return s + '…'; }
  function lowerBound(arr, t) { let lo = 0, hi = arr.length; while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m].time < t) lo = m + 1; else hi = m; } return lo; }
  function fmtTime(s) { s = Math.floor(s); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }

  G.DHRenderer = { HighwayRenderer, COLORS, fmtTime };
})(typeof window !== 'undefined' ? window : globalThis);
