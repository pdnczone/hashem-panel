// ---- dashboard ----
const NA = 'N/A';
const fmtBytes = n => {
  if (n == null) return NA;
  const u = ['B','KB','MB','GB','TB'];
  let i = 0, v = n;
  while (v >= 1024 && i < u.length-1) { v /= 1024; i++; }
  return (i === 0 ? v : v.toFixed(1)) + ' ' + u[i];
};
const fmtRate = bps => {
  if (bps == null || !isFinite(bps)) return NA;
  const u = ['B/s','KB/s','MB/s','GB/s'];
  let i = 0, v = bps;
  while (v >= 1024 && i < u.length-1) { v /= 1024; i++; }
  return v.toFixed(1) + ' ' + u[i];
};
// Axis labels share the unit of the top gridline (0.5 MB/s, not 512 KB/s),
// with at most one decimal and none when whole.
const fmtAxis = (bps, unit) => {
  const u = ['B/s','KB/s','MB/s','GB/s'];
  const i = Math.max(0, Math.min(3, Math.round(Math.log(unit || 1) / Math.log(1024))));
  return (Math.round((bps || 0) / Math.pow(1024, i) * 10) / 10) + ' ' + u[i];
};
const fmtSecs = s => {
  if (s == null) return NA;
  const d = Math.floor(s/86400), h = Math.floor(s%86400/3600), m = Math.floor(s%3600/60);
  if (d > 0) return d + 'd ' + h + 'h';
  if (h > 0) return h + 'h ' + m + 'm';
  return m + 'm';
};
const dr = (k, v) => `<div class="dr"><span class="k">${esc(k)}</span><span>${esc(v ?? NA)}</span></div>`;
let dashRange = '24h';
document.querySelectorAll('[data-range]').forEach(b => b.onclick = () => {
  dashRange = b.dataset.range;
  document.querySelectorAll('[data-range]').forEach(x => x.setAttribute('aria-pressed', x === b));
  const cv = $('trafficChart');
  if (cv) { cv._forceAnim = true; cv._ymax = null; }
  refreshDash();
});

function hydrateCachedTraffic() {
  try {
    const raw = localStorage.getItem('hashem_traffic_cache');
    if (!raw) return;
    const cache = JSON.parse(raw);
    if (!cache || !cache.traffic) return;
    const t = cache.traffic;
    setTraffic(t, null, null);
    if (cache.history && cache.history.length >= 2) {
      setTimeout(() => {
        drawChart(cache.history, false);
        if (typeof drawActivityChart === 'function') drawActivityChart(cache.history, false);
      }, 20);
    }
  } catch (e) {}
}
try { hydrateCachedTraffic(); } catch (e) {}

// Throughput chart: cumulative counters to interval rate.
function drawChart(hist, isDown) {
  const cv = $('trafficChart');
  if (!cv) return;
  cv._isDown = isDown;
  if (hist) cv._hist = hist;

  const light = (document.body && document.body.dataset.t === 'light') ||
    (document.documentElement && document.documentElement.dataset.t === 'light');

  // Palette: cyan download, violet upload, down red.
  const C_GRID = light ? 'rgba(0,0,0,0.07)' : 'rgba(255,255,255,0.06)';
  const C_AXIS = light ? 'rgba(24,24,27,0.65)' : 'rgba(255,255,255,0.6)'; // >= 4.5:1 on the card
  const C_IDLE = light ? 'rgba(24,24,27,0.65)' : 'rgba(255,255,255,0.6)';

  const dpr = window.devicePixelRatio || 1;
  const W = cv.clientWidth || (cv.parentElement ? cv.parentElement.clientWidth : 600) || 600;
  const H = 260;
  if (cv.width !== W * dpr || cv.height !== H * dpr) {
    cv.width = W * dpr;
    cv.height = H * dpr;
  }
  const ctx = cv.getContext('2d');

  const padL = 46, padR = 10, padT = 18, padB = 24;
  const iw = Math.max(10, W - padL - padR), ih = Math.max(10, H - padT - padB);
  cv._padL = padL;
  cv._iw = iw;

  const pts = (hist || []).filter(p => p && p.t != null);
  if (pts.length < 2) {
    if (cv._animId) { cancelAnimationFrame(cv._animId); cv._animId = null; }
    cv._peak = null; cv._peakRange = null;
    cv._ymax = null; cv._viewNow = null;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = C_IDLE; ctx.font = '12px -apple-system, system-ui, sans-serif'; ctx.textAlign = 'center';
    if (pts.length === 0) {
      ctx.fillText('No history yet', W/2, H/2 - 9);
      ctx.fillText('collecting every 5s while the panel runs', W/2, H/2 + 9);
    } else {
      ctx.fillText('Collecting… need at least 2 samples', W/2, H/2);
    }
    return;
  }

  // per-interval bytes/sec for up & down
  const series = [];
  const hi = {down: pts[0].down || 0, up: pts[0].up || 0};
  // Bytes moved from a to b. A drop is a reset and counts nothing; climbing
  // back from a dip to the value before it is measured from that value. Older
  // panels stored a 0 point when they read no interface, and the way back up
  // drew the whole lifetime total as one interval: a spike of hundreds of MB/s
  // that grew with the total.
  const moved = (a, b, k) => {
    const av = a[k] != null ? a[k] : hi[k], bv = b[k] != null ? b[k] : av;
    let d = Math.max(0, bv - av);
    if (av < hi[k] && bv >= hi[k]) d = bv - hi[k];
    if (bv >= hi[k] || bv > av) hi[k] = bv; // growth below it: a real reset, new baseline
    return d;
  };
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i-1], b = pts[i];
    const dt = (b.t - a.t) || 1;
    const dd = moved(a, b, 'down') / dt, du = moved(a, b, 'up') / dt;
    const dtot = dd + du;
    // Above 100 Gbit/s is a counter glitch, not traffic: older panels added the
    // whole main-NIC counter when the tunnel interface went away.
    const GLITCH = 12.5e9;
    if (dd > GLITCH || du > GLITCH || dtot > 2 * GLITCH) continue;
    series.push({t: b.t, down: dd, up: du, total: dtot, conns: b.conns || 0});
  }
  cv._series = series;

  const vals = series.filter(Boolean);
  if (!vals.length) {
    if (cv._animId) { cancelAnimationFrame(cv._animId); cv._animId = null; }
    cv._peak = null; cv._peakRange = null;
    cv._ymax = null; cv._viewNow = null;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = C_IDLE; ctx.font = '12px -apple-system, system-ui, sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('Waiting for traffic…', W/2, H/2);
    return;
  }

  // Nice ceiling in the 1024-based unit the axis prints, so the four gridlines
  // read 20 / 15 / 10 / 5 MB/s instead of 18.6 / 14.0 / 9.3 GB/s.
  const LADDER = [1, 1.2, 1.6, 2, 4, 6, 8, 10];
  const unitOf = v => Math.pow(1024, Math.max(0, Math.min(3, Math.floor(Math.log(Math.max(v, 1)) / Math.log(1024)))));
  const niceCeil = val => {
    const v = val || 1, u = unitOf(v), x = v / u, p = Math.pow(10, Math.floor(Math.log10(x)));
    return LADDER.find(n => n * p >= x - 1e-9) * p * u;
  };

  let rawMax = 0;
  vals.forEach(p => { rawMax = Math.max(rawMax, p.down || 0, p.up || 0); });
  const candidate = niceCeil(rawMax * 1.1);

  const isFirstShow = !cv._hasDrawn;
  const rangeChanged = cv._drawnRange !== dashRange;
  const forceAnim = !!cv._forceAnim;

  if (rangeChanged) cv._ymax = null;

  let max;
  const stored = (cv._ymax && cv._ymax.range === dashRange) ? cv._ymax.nice : null;
  if (stored == null) {
    max = candidate;
  } else if (candidate > stored) {
    max = candidate;
  } else if (candidate < stored * 0.15) {
    // a spike left the visible range: rescale at once instead of a rung per poll
    max = candidate;
  } else if (candidate < stored * 0.6) {
    // one nice-rung down per draw: next lower 1/2/5 step below stored
    const rung = v => { const u = unitOf(v), x = v / u, p = Math.pow(10, Math.floor(Math.log10(x)));
      const lower = LADDER.filter(k => k * p < x - 1e-9).pop(); return (lower ? lower * p : 0.8 * p) * u; };
    max = Math.max(candidate, rung(stored));
  } else {
    max = stored;
  }
  cv._ymax = { range: dashRange, nice: max };

  const t0 = pts[0].t;
  const t1 = pts[pts.length - 1].t;
  cv._t0 = t0;
  cv._t1 = t1;

  // The drawn view (time window and ceiling). A poll does not jump to the new
  // one: it glides there from what is on screen, so new samples slide in from
  // the right and the scale eases up or down.
  const target = { t0, t1, max };
  let vt0 = t0, vt1 = t1, vmax = max;
  const X = t => padL + ((t - vt0) / ((vt1 - vt0) || 1)) * iw;
  const Y = v => padT + ih - (v / (vmax || 1)) * ih;

  // Build precise point sequences
  const getSeq = key => {
    return series.map((p, i) => p ? { x: X(p.t), y: Y(p[key]), val: p[key], i, t: p.t } : null).filter(Boolean);
  };

  let seqUl = getSeq('up');
  let seqDl = getSeq('down');

  // Sticky peak detection on download series.
  let curMaxPt = null;
  for (const pt of seqDl) {
    if (!curMaxPt || pt.val > curMaxPt.val) curMaxPt = pt;
  }

  let peakPt = null;
  if (rangeChanged || isFirstShow || forceAnim || !cv._peak || cv._peakRange !== dashRange) {
    // Reset/re-seed peak from current visible max
    if (curMaxPt && curMaxPt.val > 0) {
      cv._peak = { val: curMaxPt.val, x: curMaxPt.x, t: curMaxPt.t };
      peakPt = curMaxPt;
    } else {
      cv._peak = null;
      peakPt = null;
    }
    cv._peakRange = dashRange;
  } else {
    // Moves only when a new point EXCEEDS stored val with hysteresis (new > stored*1.02)
    if (curMaxPt && curMaxPt.val > cv._peak.val * 1.02) {
      cv._peak = { val: curMaxPt.val, x: curMaxPt.x, t: curMaxPt.t };
      peakPt = curMaxPt;
    } else {
      // Stored peak point still visible in series?
      let match = null;
      if (cv._peak.t != null) {
        match = seqDl.find(p => p.t === cv._peak.t);
        if (!match) {
          // If downsample shifted timestamp slightly, find closest within 60s
          let minDt = Infinity;
          for (const p of seqDl) {
            const dt = Math.abs(p.t - cv._peak.t);
            if (dt < minDt && dt <= 60) { minDt = dt; match = p; }
          }
        }
      }
      if (match) {
        cv._peak.x = match.x;
        cv._peak.val = match.val;
        cv._peak.t = match.t;
        peakPt = match;
      } else {
        // Stored peak point scrolled out of view: re-seed from current visible max
        if (curMaxPt && curMaxPt.val > 0) {
          cv._peak = { val: curMaxPt.val, x: curMaxPt.x, t: curMaxPt.t };
          peakPt = curMaxPt;
        } else {
          cv._peak = null;
          peakPt = null;
        }
      }
    }
  }

  const peakT = peakPt ? peakPt.t : null;
  // Re-project the sequences for the view being drawn.
  const applyView = v => {
    vt0 = v.t0; vt1 = v.t1; vmax = v.max;
    seqUl = getSeq('up'); seqDl = getSeq('down');
    if (peakT != null) peakPt = seqDl.find(p => p.t === peakT) || peakPt;
  };

  // Monotone cubic (Fritsch-Carlson): smooth like a spline, but it never
  // overshoots a sample, so an idle stretch stays on the baseline instead of
  // dipping below zero next to a burst.
  const traceCurve = seq => {
    ctx.beginPath();
    const n = seq.length;
    if (!n) return;
    ctx.moveTo(seq[0].x, seq[0].y);
    if (n === 1) { ctx.lineTo(seq[0].x + 0.01, seq[0].y); return; }
    const d = [], m = new Array(n);
    for (let i = 0; i < n - 1; i++) {
      const dx = seq[i + 1].x - seq[i].x;
      d.push(dx ? (seq[i + 1].y - seq[i].y) / dx : 0);
    }
    m[0] = d[0]; m[n - 1] = d[n - 2];
    for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
    for (let i = 0; i < n - 1; i++) {
      if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
      const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
      if (s > 9) { const k = 3 / Math.sqrt(s); m[i] = k * a * d[i]; m[i + 1] = k * b * d[i]; }
    }
    for (let i = 0; i < n - 1; i++) {
      const p = seq[i], q = seq[i + 1], h = (q.x - p.x) / 3;
      ctx.bezierCurveTo(p.x + h, p.y + h * m[i], q.x - h, q.y - h * m[i + 1], q.x, q.y);
    }
  };

  // Colors follow the legend tokens (--info download, --sc upload). A stopped
  // tunnel greys both lines: the history is stale, not an alarm. The strokes
  // fade in from the left, so the recent end reads strongest.
  const cDl = tokenRGB(isDown ? '--dim' : '--info'), cUl = tokenRGB(isDown ? '--dim' : '--sc');
  const hGrad = (c, a0, a1) => {
    const g = ctx.createLinearGradient(padL, 0, padL + iw, 0);
    g.addColorStop(0, rgba(c, a0)); g.addColorStop(1, rgba(c, a1));
    return g;
  };
  const gradDl = hGrad(cDl, 0.45, 1), gradUl = hGrad(cUl, 0.3, isDown ? 0.6 : 1);
  const colDlEnd = rgba(cDl, 1), colUlEnd = rgba(cUl, isDown ? 0.6 : 1);
  const gradFill = ctx.createLinearGradient(0, padT, 0, padT + ih);
  gradFill.addColorStop(0, rgba(cDl, light ? 0.2 : 0.3)); gradFill.addColorStop(0.6, rgba(cDl, light ? 0.05 : 0.08)); gradFill.addColorStop(1, rgba(cDl, 0));
  const gradFillUl = ctx.createLinearGradient(0, padT, 0, padT + ih);
  gradFillUl.addColorStop(0, rgba(cUl, light ? 0.12 : 0.16)); gradFillUl.addColorStop(1, rgba(cUl, 0));
  const glow = !isDown && !light;

  // Pre-compute x tick labels
  const fmtTick = t => {
    const d = new Date(t * 1000);
    const z = tzParts(d);
    return (dashRange === '1h' || dashRange === '24h')
      ? z.hh + ':' + z.mm
      : z.M + ' ' + z.D;
  };
  const approxLabel = 64, nTicks = Math.max(2, Math.min(6, Math.floor(iw / approxLabel)));

  // Frame renderer
  const renderFrame = (progress, pulsePhase) => {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    ctx.strokeStyle = C_GRID; ctx.lineWidth = 1;
    ctx.fillStyle = C_AXIS; ctx.font = '12px -apple-system, system-ui, sans-serif'; ctx.textAlign = 'left';
    for (let g = 0; g <= 4; g++) {
      const y = Math.round(padT + ih * g / 4) + 0.5, val = vmax * (1 - g / 4);
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(W - padR, y); ctx.stroke();
      ctx.fillText(fmtAxis(val, unitOf(vmax)), 4, y + 3);
    }

    ctx.fillStyle = C_AXIS; ctx.font = '12px -apple-system, system-ui, sans-serif'; ctx.textAlign = 'center';
    for (let k = 0; k < nTicks; k++) {
      const tickTime = vt0 + ((vt1 - vt0) * k) / (nTicks - 1);
      const x = X(tickTime);
      const gx = Math.round(x) + 0.5;
      ctx.beginPath(); ctx.moveTo(gx, padT); ctx.lineTo(gx, padT + ih); ctx.stroke();
      ctx.fillText(fmtTick(tickTime), Math.min(Math.max(x, padL + 20), W - padR - 20), H - 7);
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL - 2, 0, (iw + 4) * Math.max(0, Math.min(1, progress)), H);
    ctx.clip();

    if (seqUl.length) {
      traceCurve(seqUl);
      const lastU = seqUl[seqUl.length - 1];
      ctx.lineTo(lastU.x, padT + ih); ctx.lineTo(seqUl[0].x, padT + ih); ctx.closePath();
      ctx.fillStyle = gradFillUl; ctx.fill();
      traceCurve(seqUl);
      ctx.strokeStyle = gradUl; ctx.lineWidth = 1.8; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      if (glow) { ctx.shadowColor = rgba(cUl, 0.5); ctx.shadowBlur = 8; }
      ctx.stroke(); ctx.shadowBlur = 0;

      const lastUl = seqUl[seqUl.length - 1];
      ctx.beginPath(); ctx.arc(lastUl.x, lastUl.y, 2.5, 0, Math.PI * 2);
      ctx.fillStyle = colUlEnd; ctx.fill();
    }

    if (seqDl.length) {
      traceCurve(seqDl);
      const lastDl = seqDl[seqDl.length - 1];
      ctx.lineTo(lastDl.x, padT + ih);
      ctx.lineTo(seqDl[0].x, padT + ih);
      ctx.closePath();
      ctx.fillStyle = gradFill;
      ctx.fill();
    }

    if (seqDl.length) {
      traceCurve(seqDl);
      ctx.strokeStyle = gradDl; ctx.lineWidth = 2.4; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      if (glow) { ctx.shadowColor = rgba(cDl, 0.6); ctx.shadowBlur = 12; }
      ctx.stroke(); ctx.shadowBlur = 0;
    }

    ctx.restore();

    if (peakPt && peakPt.val > 0 && progress >= Math.min(1, Math.max(0.2, (peakPt.x - padL) / iw))) {
      const px = peakPt.x, py = peakPt.y;
      const peakTxt = tr('', 'Peak') + ' ' + fmtRate(peakPt.val);
      ctx.font = '600 12px -apple-system, system-ui, sans-serif';
      const tw = ctx.measureText(peakTxt).width;
      const tagW = Math.round(tw + 12), tagH = 17;

      // Nudge flag away from active hover tooltip.
      let placeAbovePeak = (py - tagH - 12) >= padT;
      try {
        const tipEl = document.querySelector('.ent-chart-tip');
        if (tipEl && tipEl.style.display !== 'none') {
          const tipX = (cv.offsetLeft || 0) + (parseFloat(tipEl.style.left) || 0);
          if (Math.abs(tipX - px) < tagW + 40) placeAbovePeak = false;
        }
      } catch (_) { /* tooltip overlap check is cosmetic */ }
      const placeAbove = placeAbovePeak;
      const tagY = placeAbove ? (py - 12 - tagH / 2) : (py + 12 + tagH / 2);
      let tagX = px - tagW / 2;
      if (tagX < padL + 4) tagX = padL + 4;
      if (tagX + tagW > W - padR - 4) tagX = W - padR - 4 - tagW;

      const peakBorder = rgba(cDl, 0.45), peakTxtCol = rgba(cDl, 1), peakDotCol = rgba(cDl, 1), peakGlow = rgba(cDl, 0.6);

      ctx.beginPath();
      ctx.moveTo(px, placeAbove ? (py - 3) : (py + 3));
      ctx.lineTo(px, placeAbove ? (tagY + tagH / 2) : (tagY - tagH / 2));
      ctx.strokeStyle = peakBorder;
      ctx.lineWidth = 1;
      ctx.stroke();

      const rx = 4;
      if (ctx.roundRect) ctx.roundRect(tagX, tagY - tagH / 2, tagW, tagH, rx);
      else ctx.rect(tagX, tagY - tagH / 2, tagW, tagH);
      ctx.fillStyle = light ? 'rgba(255,255,255,0.94)' : 'rgba(15,23,42,0.88)';
      ctx.fill();
      ctx.strokeStyle = peakBorder;
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = peakTxtCol;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(peakTxt, tagX + tagW / 2, tagY);

      ctx.beginPath(); ctx.arc(px, py, 3.5, 0, Math.PI * 2);
      ctx.fillStyle = peakDotCol;
      ctx.shadowColor = peakGlow; ctx.shadowBlur = 6;
      ctx.fill(); ctx.shadowBlur = 0;
      ctx.beginPath(); ctx.arc(px, py, 1.5, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff'; ctx.fill();
    }

    if (seqDl.length && progress >= 1) {
      const lastDl = seqDl[seqDl.length - 1];
      if (isDown) {
        ctx.beginPath(); ctx.arc(lastDl.x, lastDl.y, 3, 0, Math.PI * 2);
        ctx.fillStyle = colDlEnd; ctx.fill();
      } else if (prefersReduced) {
        ctx.beginPath(); ctx.arc(lastDl.x, lastDl.y, 5, 0, Math.PI * 2);
        ctx.fillStyle = rgba(cDl, 0.25);
        ctx.fill();
        ctx.beginPath(); ctx.arc(lastDl.x, lastDl.y, 3, 0, Math.PI * 2);
        ctx.fillStyle = colDlEnd; ctx.fill();
        ctx.beginPath(); ctx.arc(lastDl.x, lastDl.y, 1.3, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff'; ctx.fill();
      } else {
        const ripR = 3.5 + pulsePhase * 7.5;
        const ripAlpha = (1 - pulsePhase) * (light ? 0.45 : 0.65);
        ctx.beginPath(); ctx.arc(lastDl.x, lastDl.y, ripR, 0, Math.PI * 2);
        ctx.strokeStyle = rgba(cDl, ripAlpha.toFixed(2));
        ctx.lineWidth = 1.5; ctx.stroke();

        ctx.beginPath(); ctx.arc(lastDl.x, lastDl.y, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = rgba(cDl, light ? 0.22 : 0.3);
        ctx.fill();

        ctx.beginPath(); ctx.arc(lastDl.x, lastDl.y, 3, 0, Math.PI * 2);
        ctx.fillStyle = colDlEnd;
        ctx.shadowColor = colDlEnd; ctx.shadowBlur = light ? 5 : 8;
        ctx.fill(); ctx.shadowBlur = 0;

        ctx.beginPath(); ctx.arc(lastDl.x, lastDl.y, 1.3, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff'; ctx.fill();
      }
    }

    // Hover: a guide line and a ring on both lines at the hovered sample.
    const hv = cv._hoverT;
    if (hv != null && progress >= 1 && seqDl.length) {
      const near = seq => seq.reduce((b, p) => (!b || Math.abs(p.t - hv) < Math.abs(b.t - hv)) ? p : b, null);
      const pd = near(seqDl), pu = near(seqUl);
      const gx = Math.round(pd.x) + 0.5;
      ctx.save();
      ctx.setLineDash([3, 4]);
      ctx.strokeStyle = light ? 'rgba(24,24,27,0.3)' : 'rgba(255,255,255,0.3)';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(gx, padT); ctx.lineTo(gx, padT + ih); ctx.stroke();
      ctx.restore();
      for (const [p, c] of [[pu, colUlEnd], [pd, colDlEnd]]) {
        if (!p) continue;
        ctx.beginPath(); ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = light ? '#ffffff' : '#0f172a'; ctx.fill();
        ctx.lineWidth = 2; ctx.strokeStyle = c; ctx.stroke();
      }
    }
  };

  // Determine animation need
  const prefersReduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const shouldAnimate = !prefersReduced && (isFirstShow || rangeChanged || forceAnim);
  cv._hasDrawn = true;
  cv._drawnRange = dashRange;
  cv._forceAnim = false;
  cv._dataSig = dashRange + '_' + (isDown ? '1' : '0') + '_' + (light ? '1' : '0') + '_' + Math.round(W);

  if (cv._animId) { cancelAnimationFrame(cv._animId); cv._animId = null; }

  // The view on screen when this poll arrived (mid-glide if the last one
  // has not finished): the glide starts from there.
  const fromView = (!prefersReduced && !shouldAnimate && cv._viewNow) ? cv._viewNow : null;
  const GLIDE = 900;
  const glideStart = performance.now();
  const ease = p => p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
  const lerp = (a, b, k) => a + (b - a) * k;
  // Returns true while the glide is still moving.
  const stepView = now => {
    if (!fromView) { applyView(target); cv._viewNow = target; return false; }
    const p = Math.min(1, (now - glideStart) / GLIDE), k = ease(p);
    const v = { t0: lerp(fromView.t0, target.t0, k), t1: lerp(fromView.t1, target.t1, k), max: lerp(fromView.max, target.max, k) };
    applyView(v);
    cv._viewNow = v;
    return p < 1;
  };
  const phase = () => isDown || prefersReduced ? 0 : (Date.now() % 1600) / 1600;
  cv._redraw = () => renderFrame(1, phase());

  // One loop draws the glide and the pulse on the newest sample; a stopped
  // tunnel has no pulse, so its loop ends with the glide.
  const startLoop = () => {
    if (cv._animId) cancelAnimationFrame(cv._animId);
    const step = now => {
      if (document.hidden || ($('tab-dashboard') && $('tab-dashboard').hidden)) {
        applyView(target); cv._viewNow = target;
        cv._animId = null;
        return;
      }
      const moving = stepView(now);
      renderFrame(1, phase());
      cv._animId = (moving || !isDown) ? requestAnimationFrame(step) : null;
    };
    step(performance.now());
  };

  if (prefersReduced) {
    applyView(target); cv._viewNow = target;
    renderFrame(1, 0);
  } else if (shouldAnimate) {
    applyView(target); cv._viewNow = target;
    const animStart = performance.now();
    const DURATION = 800;
    const animStep = now => {
      const p = Math.min(1, (now - animStart) / DURATION);
      renderFrame(1 - Math.pow(1 - p, 4), 0);
      if (p < 1) cv._animId = requestAnimationFrame(animStep);
      else startLoop();
    };
    cv._animId = requestAnimationFrame(animStep);
  } else {
    startLoop();
  }
}
// Times show in the panel's zone (Tehran unless HASHEM_DISPLAY_TZ says
// otherwise), not the browser's, so they match the Logs page. The server's
// own zone is never changed (panel/display_tz.go). The dashboard reports the
// zone in display_tz; "" (HASHEM_DISPLAY_TZ=server) uses the browser's.
let DISPLAY_TZ = 'Asia/Tehran';
const _tzFmt = {};
function tzOpt(o) {
  if (!DISPLAY_TZ) return o;
  try { new Intl.DateTimeFormat('en-US', { timeZone: DISPLAY_TZ }); } catch (e) { return o; }
  return Object.assign({ timeZone: DISPLAY_TZ }, o);
}
// tzParts: month name, day and zero-padded clock of d in that zone.
function tzParts(d) {
  const key = DISPLAY_TZ || '-';
  try {
    const f = _tzFmt[key] || (_tzFmt[key] = new Intl.DateTimeFormat('en-US', tzOpt({ month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })));
    const o = {};
    f.formatToParts(d).forEach(x => { o[x.type] = x.value; });
    return { M: o.month, D: Number(o.day), hh: o.hour, mm: o.minute, ss: o.second };
  } catch (e) {
    const p = n => String(n).padStart(2, '0');
    return { M: ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][d.getMonth()], D: d.getDate(), hh: p(d.getHours()), mm: p(d.getMinutes()), ss: p(d.getSeconds()) };
  }
}
async function refreshDash() {
  const set = (id, v) => { const el = $(id); if (el) el.textContent = v; };
  const setHTML = (id, v) => { const el = $(id); if (el) el.innerHTML = v; };
  const chip = (txt, cls) => '<span class="badge ' + (cls || '') + '"><span class="dot"></span>' + esc(txt) + '</span>';
  try {
    const d = await api('/api/dashboard?range=' + dashRange);
    if (d && 'display_tz' in d && (d.display_tz || '') !== DISPLAY_TZ) { DISPLAY_TZ = d.display_tz || ''; }
    if (!d || typeof d !== 'object') return;
    window._lastDash = d;
    // a foreign server's other Iran hubs count and draw as its first one does
    d.peers = (d.peers || []).concat(hubLinks(d.hubs), g6Links(d.g6));
    const on = !!d.online;
    const peers = d.peers || [];
    // every other tunnel: peers, other Iran hubs and IPv6 GRE links (merged above)
    const nPeers = peers.length || d.peer_count || 0;
    { const g0 = $('dashGrid'); if (g0) g0.classList.remove('dash-loading'); }
    const multi = nPeers > 0;
    const bObj = d.bagher || {};
    window._lastBagher = bObj;
    const bagherUp = !!(bObj.is_active || bObj.enabled || bObj.connected);
    // Fresh install: nothing to be "down" yet, so no red state (onboarding card explains next steps).
    const xrLinks = d.xray || [];
    const unset = window._hashemEmpty === true && !on && !bagherUp && !xrLinks.length;
    // a server whose only tunnel is Xray is as healthy as its links
    const xrOnly = xrLinks.length && !on && !(d.gre || {}).exists && !(d.frp || {}).svc;
    const state = dashState(d, unset, bagherUp || (xrOnly && xrLinks.some(x => x.link === 'up' || x.link === 'listening')));
    const g = d.gre || {}, f = d.frp || {};
    const role = String(d.role || g6Role(d.g6)).toLowerCase();
    const iran = /iran|master/.test(role), foreign = /foreign/.test(role);
    const engine = engLabel(d.active_engine);
    // The tunnel made in Setup is one more server next to the peers (the map
    // draws it too), so "3 servers" must count it, unless it is a peer itself.
    const hasMain = multi && !d.base_peer && !!(g.exists || f.up || f.svc);
    const nSrv = nPeers + (hasMain ? 1 : 0);
    const upPeers = peers.filter(p => p.gre_up || p.frp_up).length + (hasMain && (g.exists || f.up) ? 1 : 0);

    // Hero: overall state, the link between the two servers, latency.
    const hero = $('dashHero');
    if (hero) hero.dataset.state = state;
    set('kpiStatus', tr('', { unset: 'Not set up', ok: 'Healthy', warn: 'Degraded', err: 'Down' }[state]));
    const reasons = d.reasons || [];
    set('kpiStatusSub', state === 'unset' ? tr('', 'Run Setup to create the tunnel')
      : (state !== 'ok' && reasons.length) ? reasons[0]
      : multi ? upPeers + ' / ' + nSrv + ' ' + tr('', 'tunnels up')
      : state === 'ok' ? tr('', 'All links are working') : tr('', 'No link is answering'));
    set('heroLocalName', tr('', iran ? 'Iran server' : foreign ? 'Foreign server' : 'This server'));
    set('heroLocalIp', d.local_pub || '—');
    let remName, remIp;
    if (unset) { remName = 'Not linked yet'; remIp = '—'; }
    else if (multi && nSrv > 1) { remName = nSrv + ' ' + tr('', foreign ? 'Iran servers' : 'foreign servers'); remIp = upPeers + ' / ' + nSrv + ' ' + tr('', 'up'); }
    else if (multi) { remName = peers[0].name || (foreign ? 'Iran server' : 'Foreign server'); remIp = peers[0].remote_pub || '—'; }
    else {
      remName = d.main_name || (bagherUp && !(d.gre || {}).exists && bObj.name) || (iran ? 'Foreign server' : foreign ? 'Iran server' : 'Other server');
      remIp = d.remote_pub || g.peer || (bagherUp ? bObj.remote_host : '') || '—';
    }
    set('heroRemoteName', tr('', remName));
    set('heroRemoteIp', remIp);
    const chips = [];
    const engName = engine && engine !== 'Bagher' ? engine : 'FRP';
    if (multi) {
      const greUp = peers.filter(p => p.gre_up).length + (hasMain && g.exists ? 1 : 0), frpUp = peers.filter(p => p.frp_up).length + (hasMain && f.up ? 1 : 0);
      chips.push(chip('GRE ' + greUp + '/' + nSrv, greUp ? 'ok' : 'err'), chip(engName + ' ' + frpUp + '/' + nSrv, frpUp ? 'ok' : 'err'));
    } else if (!unset) {
      // Backhaul and Bagher run without GRE: a missing GRE there is not a fault.
      if (g.exists || (!/backhaul/.test(role) && !(bagherUp && !f.up))) chips.push(chip('GRE', g.exists ? 'ok' : 'err'));
      if (f.up || f.svc || !bagherUp) chips.push(chip(engName, f.up ? 'ok' : 'err'));
    }
    if (bagherUp) chips.push(chip('Bagher', bObj.connected ? 'ok' : 'warn'));
    if (xrLinks.length) {
      const xrUp = xrLinks.filter(x => x.link === 'up' || x.link === 'listening').length;
      chips.push(chip('Xray ' + xrUp + '/' + xrLinks.length, xrUp === xrLinks.length ? 'ok' : xrUp ? 'warn' : 'err'));
    }
    setHTML('kpiLinks', chips.join(''));
    const nPorts = portTotal(tunnelPortEntries({ engine: d.active_engine, svc: f.svc, proxies: f.proxies, proxy_ports: f.proxy_ports })) || portTotal(bObj.ports);
    const carrier = d.active_carrier && d.active_carrier !== 'direct' ? String(d.active_carrier).toUpperCase() : '';
    set('kpiLinksSub', unset ? tr('', 'Not configured')
      : [carrier ? tr('', 'via') + ' ' + carrier : '', nPorts ? nPorts + ' ' + tr('', nPorts === 1 ? 'port' : 'ports') : ''].filter(Boolean).join(' · '));
    // Once a tunnel exists the wire becomes a map of every link this server holds.
    const heroLinkEl = $('heroLink');
    if (heroLinkEl) {
      const links = unset ? [] : dashLinks(d, bObj, iran, foreign);
      heroLinkEl.classList.toggle('topo', links.length > 0);
      let host = heroLinkEl.querySelector('.hero-topo-host');
      if (!host) { host = document.createElement('div'); host.className = 'hero-topo-host'; heroLinkEl.appendChild(host); }
      // this server's address, then any other one a tunnel leaves from (a
      // peer set to another IP of a server with several)
      const hubIps = [...new Set([d.local_pub, ...(d.peers || []).map(p => p.local_pub)].filter(Boolean))];
      host.innerHTML = links.length ? heroTopo(links, tr('', iran ? 'Iran server' : foreign ? 'Foreign server' : 'This server'), hubIps.join(' · ') || '—') : '';
      host.querySelectorAll('[data-goto-link]').forEach(b => {
        b.onclick = () => {
          const k = b.dataset.gotoLink;
          if (/^xray\d+$/.test(k)) gotoXrayLink(k.slice(4)); else if (k) gotoPeerCard(k); else goTab('tunnel');
        };
      });
    }
    // With several servers the big number is the average of their pings (the
    // best one hid a slow server); each server counts once.
    let ms = null, pingN = 0;
    const lat1 = o => (o.ping_ok && o.ping_ms) ? parseFloat(o.ping_ms) : (o.health_state === 'healthy' && o.latency_ms >= 0 ? o.latency_ms : null);
    const avgOf = vals => { const v = vals.filter(x => x != null && isFinite(x)); pingN = v.length; return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
    if (multi) {
      const vals = peers.map(lat1);
      if (hasMain) vals.push((d.ping_ok && d.ping) ? parseFloat(d.ping) : (d.health_state === 'healthy' && d.latency_ms >= 0 ? d.latency_ms : null));
      ms = avgOf(vals);
    } else {
      ms = d.ping_ok && d.ping ? parseFloat(d.ping) : (d.health_state === 'healthy' && d.latency_ms >= 0 ? d.latency_ms : null);
      if (ms == null && bagherUp && bObj.latency_ms > 0) ms = bObj.latency_ms;
    }
    const hasMs = ms != null && isFinite(ms);
    const avgMode = multi && nSrv > 1;
    { const lb = $('kpiPingLbl'); if (lb) {
      if (avgMode) { lb.removeAttribute('data-i18n'); lb.textContent = tr('', 'Average latency'); }
      else { lb.setAttribute('data-i18n', 'kpi_latency'); lb.textContent = tr('kpi_latency', 'Latency'); } } }
    set('kpiPing', hasMs ? Math.round(ms) + ' ms' : '—');
    const avgNote = avgMode && hasMs ? `<span class="qs-hint u-ml-8 u-o-70">${esc(tr('', 'average of') + ' ' + pingN + (pingN < nSrv ? ' / ' + nSrv : '') + ' ' + tr('', 'servers'))}</span>` : '';
    setHTML('kpiPingSub', hasMs ? latBadge(ms) + (d.icmp_filtered ? icmpChip() : avgNote) : esc(tr('', unset ? 'No tunnel yet' : 'No answer')));

    // Live traffic
    const t = d.traffic || {};
    let rtUp = null, rtDown = null;
    if (t.speed_up != null && t.speed_down != null) {
      rtUp = t.speed_up; rtDown = t.speed_down;
    } else if (d.history && d.history.length >= 2) {
      const b = d.history[d.history.length - 1], a = d.history[d.history.length - 2];
      const dt = (b.t - a.t) || 1;
      if (b.up != null && a.up != null && b.up >= a.up) rtUp = (b.up - a.up) / dt;
      if (b.down != null && a.down != null && b.down >= a.down) rtDown = (b.down - a.down) / dt;
    }
    setTraffic(t, rtDown, rtUp);

    // Connections: now, and the peak over the chart range
    let peak = null;
    (d.history || []).forEach(p => { if (p && p.conns != null && (peak == null || p.conns > peak)) peak = p.conns; });
    const hasConns = d.conns != null;
    set('kpiConns', hasConns ? String(d.conns) : '—');
    set('kpiConnsSub', peak != null ? tr('', 'Peak') + ' ' + peak + ' · ' + dashRange.toUpperCase() : tr('', 'Established TCP and UDP'));
    { const ic = $('icoConns'); if (ic) ic.dataset.lvl = d.conns > 0 ? 'ok' : 'dim'; }
    set('actNow', hasConns ? d.conns + ' ' + tr('', 'now') : '—');
    { const ab = $('actLiveBadge'); if (ab) { ab.hidden = !hasConns; ab.classList.add('is-ok'); } }

    drawChart(d.history, !on);
    drawActivityChart(d.history, !on);
    try {
      if (d.traffic && (d.traffic.total > 0 || (d.history && d.history.length > 0))) {
        localStorage.setItem('hashem_traffic_cache', JSON.stringify({
          traffic: d.traffic,
          history: d.history,
          saved_at: Date.now()
        }));
      }
    } catch (e) {}
    const cd = $('chartDown'), cc = $('chartCard');
    if (cd) cd.classList.toggle('hidden', on || unset);
    if (cc) cc.classList.toggle('is-down', !on);
    const badge = $('chartLiveBadge');
    if (badge) {
      badge.hidden = unset;
      const paused = !on || document.hidden;
      badge.classList.toggle('is-paused', paused);
      const txt = badge.querySelector('.live-txt');
      if (txt) txt.textContent = tr('', paused ? 'Paused' : 'Live');
    }

    const b = d.bagher || {};
    const bagherActive = !!(b.is_active || b.enabled);
    const dashBagherCard = $('dashBagherCard');
    if (dashBagherCard) {
      if (bagherActive) {
        dashBagherCard.classList.remove('hidden');
        const roleStr = b.role === 'foreign' ? 'Foreign Server' : 'Iran Server';
        set('dashBagherRoleSub', 'Stealth Hybrid Tunnel · Role: ' + roleStr);
        set('dashBagherPing', (typeof b.latency_ms === 'number' && b.latency_ms > 0) ? (b.latency_ms.toFixed(1) + ' ms') : '—');
        const tp = b.throughput || {};
        const rx = tp.rx_bytes_sec || b.rx_bytes_sec || 0;
        const tx = tp.tx_bytes_sec || b.tx_bytes_sec || 0;
        set('dashBagherRate', '↓ ' + fmtRate(rx) + ' · ↑ ' + fmtRate(tx));
        set('dashBagherForeign', b.remote_host || '—');
        const portsStr = compactPorts(b.ports).join(', ') || '—';
        set('dashBagherPorts', portsStr);
        const bBadge = $('dashBagherStatusBadge');
        if (bBadge) {
          if (b.connected) {
            bBadge.className = 'badge ok';
            set('dashBagherStatusText', 'Connected');
          } else {
            bBadge.className = 'badge warn';
            set('dashBagherStatusText', 'Waiting for Peer');
          }
        }
      } else {
        dashBagherCard.classList.add('hidden');
      }
    }
    // Chart hover tooltip (read-only; data source untouched).
    const cv = $('trafficChart');
    if (cv && !cv.dataset.tipBound) {
      cv.dataset.tipBound = '1';
      const wrap = cv.parentElement;
      if (wrap && getComputedStyle(wrap).position === 'static') wrap.classList.add('ent-chart-wrap');
      const tip = document.createElement('div');
      tip.className = 'ent-chart-tip'; tip.style.display = 'none';
      (wrap || cv.parentElement).appendChild(tip);
      cv.addEventListener('mousemove', e => {
        const s = cv._series;
        if (!s || !s.length) { tip.style.display = 'none'; return; }
        const r = cv.getBoundingClientRect();
        const mx = e.clientX - r.left;
        const my = e.clientY - r.top;
        const padL = cv._padL || 46;
        const iw = cv._iw || Math.max(1, r.width - padL - 10);
        const fx = (mx - padL) / (cv._iw || iw);
        if (fx < -0.05 || fx > 1.05) { tip.style.display = 'none'; return; }
        const t0 = cv._t0, t1 = cv._t1;
        let p = null;
        if (t0 != null && t1 != null) {
          const mt = t0 + fx * (t1 - t0);
          let minDt = Infinity;
          for (let i = 0; i < s.length; i++) {
            const item = s[i];
            if (!item || item.t == null) continue;
            const dt = Math.abs(item.t - mt);
            if (dt < minDt) { minDt = dt; p = item; }
          }
        } else {
          const idx = Math.max(0, Math.min(s.length - 1, Math.round(fx * (s.length - 1))));
          p = s[idx];
        }
        if (!p || p.t == null) { tip.style.display = 'none'; return; }
        if (cv._hoverT !== p.t) {
          cv._hoverT = p.t;
          if (!cv._animId && cv._redraw) cv._redraw();
        }
        const d = new Date(p.t * 1000);
        const z = tzParts(d);
        const hhmm = z.hh + ':' + z.mm;
        const when = (dashRange === '1h' || dashRange === '24h') ? hhmm : z.M + ' ' + z.D + ' ' + hhmm;
        tip.innerHTML = '<span class="tip-time">' + esc(when) + '</span><span class="tip-sep">·</span>' +
          '<span class="tip-down"><i class="sw-dl"></i>↓ ' + esc(fmtRate(p.down)) + '</span><span class="tip-sep">·</span>' +
          '<span class="tip-up"><i class="sw-ul"></i>↑ ' + esc(fmtRate(p.up)) + '</span>';
        tip.style.display = 'inline-flex';
        const tw = tip.offsetWidth || 180;
        const th = tip.offsetHeight || 30;
        let left = mx + 14;
        if (left + tw > r.width - 8) left = mx - tw - 14;
        left = Math.max(6, Math.min(left, r.width - tw - 6));
        let top = my - th - 12;
        if (top < 6) top = my + 18;
        tip.style.left = (cv.offsetLeft + left) + 'px';
        tip.style.top = (cv.offsetTop + top) + 'px';
      });
      cv.addEventListener('mouseleave', () => {
        tip.style.display = 'none';
        cv._hoverT = null;
        if (!cv._animId && cv._redraw) cv._redraw();
      });
    }
    const acv = $('activityChart');
    if (acv && !acv.dataset.tipBound) {
      acv.dataset.tipBound = '1';
      const wrap = acv.parentElement;
      if (wrap && getComputedStyle(wrap).position === 'static') wrap.classList.add('ent-chart-wrap');
      const tip = document.createElement('div');
      tip.className = 'ent-chart-tip'; tip.style.display = 'none';
      (wrap || acv.parentElement).appendChild(tip);
      acv.addEventListener('mousemove', e => {
        const pts = acv._pts;
        if (!pts || !pts.length) { tip.style.display = 'none'; return; }
        const r = acv.getBoundingClientRect();
        const mx = e.clientX - r.left;
        const my = e.clientY - r.top;
        const padL = acv._padL || 46;
        const iw = acv._iw || Math.max(1, r.width - padL - 10);
        const fx = (mx - padL) / iw;
        if (fx < -0.05 || fx > 1.05) { tip.style.display = 'none'; return; }
        const t0 = acv._t0, t1 = acv._t1;
        let p = null;
        if (t0 != null && t1 != null) {
          const mt = t0 + fx * (t1 - t0);
          let minDt = Infinity;
          for (let i = 0; i < pts.length; i++) {
            const item = pts[i];
            if (!item || item.t == null) continue;
            const dt = Math.abs(item.t - mt);
            if (dt < minDt) { minDt = dt; p = item; }
          }
        } else {
          const idx = Math.max(0, Math.min(pts.length - 1, Math.round(fx * (pts.length - 1))));
          p = pts[idx];
        }
        if (!p || p.t == null) { tip.style.display = 'none'; return; }
        const d = new Date(p.t * 1000);
        const z = tzParts(d);
        const hhmm = z.hh + ':' + z.mm;
        const when = (dashRange === '1h' || dashRange === '24h') ? hhmm : z.M + ' ' + z.D + ' ' + hhmm;
        tip.innerHTML = '<span class="tip-time">' + esc(when) + '</span><span class="tip-sep">·</span>' +
          '<span class="u-c-ok u-fw-600">● ' + esc(String(p.conns ?? 0)) + ' active connections</span>';
        tip.style.display = 'inline-flex';
        const tw = tip.offsetWidth || 160;
        const th = tip.offsetHeight || 30;
        let left = mx + 14;
        if (left + tw > r.width - 8) left = mx - tw - 14;
        left = Math.max(6, Math.min(left, r.width - tw - 6));
        let top = my - th - 12;
        if (top < 6) top = my + 18;
        tip.style.left = (acv.offsetLeft + left) + 'px';
        tip.style.top = (acv.offsetTop + top) + 'px';
      });
      acv.addEventListener('mouseleave', () => { tip.style.display = 'none'; });
    }
    if (cv && d.history) cv._hist = d.history;
    // System: ring gauges colored by load
    const s = d.system || {};
    const gauge = (gid, vid, pct) => {
      const ok = pct != null && isFinite(pct), el = $(gid);
      if (el) {
        el.style.setProperty('--p', ok ? Math.min(100, Math.max(0, pct)).toFixed(1) : 0);
        el.dataset.lvl = !ok ? 'dim' : pct >= 90 ? 'err' : pct >= 75 ? 'warn' : 'ok';
      }
      set(vid, ok ? Math.round(pct) + '%' : '—');
    };
    gauge('gCpu', 'kpiCpu', s.cpu_pct != null ? parseFloat(s.cpu_pct) : null);
    set('kpiCpuSub', [s.cores ? s.cores + ' ' + tr('', 'cores') : '', s.load ? tr('', 'load') + ' ' + String(s.load).split(' ')[0] : ''].filter(Boolean).join(' · ') || '—');
    const m = s.mem || {};
    gauge('gRam', 'kpiRam', m.pct != null ? parseFloat(m.pct) : null);
    set('kpiRamSub', m.used != null ? fmtBytes(m.used) + ' / ' + fmtBytes(m.total) : '—');
    gauge('gDisk', 'kpiDisk', s.disk_pct != null ? parseFloat(s.disk_pct) : null);
    set('kpiDiskSub', tr('', 'Root partition'));
    const u = d.uptime || {};
    set('kpiUp', u.system != null ? fmtSecs(u.system) : '—');
    set('kpiUpSub', tr('', 'Panel up') + ' ' + fmtSecs(u.panel));

    renderDashPeers(peers, iran && !unset ? dashMainRow(d) : null);

    // Details: what is configured, and nothing about parts that do not exist.
    // Each value says whose it is (this server / the other one), and the same
    // fact is shown once: the forwarded ports sit in the Server card only.
    const ICO_COPY = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg>';
    const ICO_TICK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7"/></svg>';
    const ICO_BOLT = '<svg viewBox="0 0 24 24"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>';
    const noVal = v => !v || v === NA;
    const dval = v => `<span class="det-v">${esc(v ?? NA)}</span>`;
    const dpill = v => noVal(v)
      ? `<span class="det-v det-na">—</span>`
      : `<span class="det-pill"><span class="det-v mono">${esc(v)}</span><button type="button" class="det-copy" data-copy="${esc(v)}" title="${esc(tr('', 'Copy'))}" aria-label="${esc(tr('', 'Copy'))}">${ICO_COPY}</button></span>`;
    const dbadge = (txt, cls) => `<span class="det-v"><span class="badge ${cls || ''}"><span class="dot"></span>${esc(txt)}</span></span>`;
    const dchips = list => `<span class="det-chips">${list.map(p => `<span class="det-chip">${esc(String(p))}</span>`).join('')}</span>`;
    const detCard = (icon, title, rows, state) =>
      `<div class="det-card"><div class="det-head"><span class="det-ico">${icon}</span><span class="det-title">${esc(title)}</span>${state ? `<span class="det-dot ${state}" aria-hidden="true"></span>` : ''}</div><div class="det-rows">${rows}</div></div>`;
    const detRow = (k, cell, hint) => `<div class="det-row"><span class="det-k">${esc(k)}${hint ? `<span class="det-hint">${esc(hint)}</span>` : ''}</span>${cell}</div>`;
    const detStack = (k, count, cell) => `<div class="det-row stack"><span class="det-k">${esc(k)}${count ? `<span class="det-count">${count}</span>` : ''}</span>${cell}</div>`;
    const roleCell = iran ? dbadge(tr('', 'Iran server'), 'ok') : foreign ? dbadge(tr('', 'Foreign server'), 'info') : dbadge(tr('', 'Not configured'), 'dim');
    const otherLabel = iran ? tr('', 'Foreign server') : tr('', 'Iran server');
    const otherIP = d.remote_pub || g.peer || '';
    const bindPort = (f.port && f.port !== NA) ? String(f.port) : '';
    const fwd = compactPorts(tunnelPortEntries({ engine: d.active_engine, svc: f.svc, proxies: f.proxies, proxy_ports: f.proxy_ports }));
    const innerPeer = c => { const m = /^(\d+\.\d+\.\d+)\.(\d+)(?:\/\d+)?$/.exec(c || ''); if (!m) return ''; const n = +m[2]; return m[1] + '.' + (n % 2 === 0 ? n - 1 : n + 1); };
    // This server's other public IPv4 addresses: any of them can be a
    // tunnel's Iran IP (Edit Tunnel). Its global IPv6 addresses are listed
    // apart: the 6to4 and 4in6 carriers use them, Edit Tunnel does not.
    const moreIPs = (d.public_ips || []).filter(ip => ip && ip !== d.local_pub);
    const ipv6 = (d.public_ipv6 || []).filter(Boolean);
    // with several tunnels, these cards describe one of them: say which
    { const sc = $('detScope');
      if (sc) {
        const own = d.base_peer ? peers.find(p => p.id === d.base_peer) : hasMain ? { name: d.main_name } : null;
        sc.hidden = unset || !own;
        sc.textContent = own ? firstName(own.name, otherIP) : '';
      } }
    const serverCard = detCard(ICO_SRV, tr('card_server_title', 'Server & Role'),
      detRow(tr('', 'Role'), roleCell)
      + detRow(tr('', 'This server'), dpill(d.local_pub), tr('', 'public IP'))
      + (moreIPs.length ? detStack(tr('', 'Other IPs'), moreIPs.length, dchips(moreIPs)) : '')
      + (ipv6.length ? detStack('IPv6', ipv6.length, dchips(ipv6)) : '')
      + (otherIP ? detRow(otherLabel, dpill(otherIP), tr('', 'public IP')) : '')
      + (!unset && fwd.length ? detStack(tr('lbl_forwarded_ports', 'Forwarded'), fwd.length, dchips(fwd)) : ''));
    let det, n = 1;
    if (unset) {
      det = serverCard + `<div class="det-empty">${esc(tr('', 'Tunnel, engine and carrier details appear here after Setup.'))}</div>`;
    } else {
      const parts = [serverCard];
      if (g.exists || g.local || g.peer || g.inner) {
        const ip2 = innerPeer(g.inner);
        parts.push(detCard(ICO_GRE, tr('card_gre_title', 'GRE Tunnel'),
          detRow(tr('', 'Interface'), dbadge(gre_name(g), g.exists ? 'ok' : 'err'))
          + detRow(tr('', 'This side'), dpill(g.local), tr('', 'tunnel endpoint'))
          + detRow(tr('', 'Other side'), dpill(g.peer), tr('', 'tunnel endpoint'))
          + detRow(tr('', 'This side'), dpill(g.inner), tr('', 'inner address'))
          + (ip2 ? detRow(tr('', 'Other side'), dpill(ip2), tr('', 'inner address')) : ''), g.exists ? 'ok' : 'err'));
      }
      if (f.svc || f.up || f.port) {
        const lat = (typeof d.latency_ms === 'number' && d.latency_ms > 0) ? d.latency_ms : 0;
        const latKind = { icmp: 'ping', tcp: 'TCP session', bagher: 'Bagher' }[d.latency_kind] || '';
        const mm = /(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) UTC/.exec(u.frp_since || '');
        const t0 = mm ? Date.parse(mm[1] + 'T' + mm[2] + 'Z') : NaN;
        const runFor = f.up && u.frp_since
          ? (isNaN(t0) ? detRow(tr('lbl_uptime_since', 'Since'), dval(u.frp_since))
            : detRow(tr('', 'Running for'), `<span class="det-v" title="${esc(u.frp_since)}">${esc(fmtSecs(Math.max(0, Math.floor((Date.now() - t0) / 1000))))}</span>`)) : '';
        parts.push(detCard(ICO_FRP, tr('card_frp_title', 'Tunnel Engine'),
          detRow(tr('x007', 'Engine'), dval(engine || f.svc || '—'))
          + detRow(tr('lbl_frp_status', 'Status'), f.up ? dbadge(tr('status_running', 'Running'), 'ok') : dbadge(tr('', 'Stopped'), 'err'))
          + detRow(foreign ? tr('', 'Iran server port') : tr('', 'Control port'), bindPort ? dpill(bindPort) : dval('—'), foreign ? tr('', 'it connects to') : tr('', 'it listens on'))
          + (lat ? detRow(tr('', 'Latency'), `<span class="det-v">${esc(lat.toFixed(lat < 10 ? 1 : 0))} ms${latKind ? `<span class="det-hint">${esc(tr('', latKind))}</span>` : ''}</span>`) : '')
          + runFor, f.up ? 'ok' : 'err'));
      }
      const failCell = d.auto_failover ? dbadge(tr('', 'On'), 'ok') : dbadge(tr('', 'Off'), 'dim');
      const diagCell = d.last_error
        ? `<span class="badge err" title="${esc(d.last_error.detail || '')}"><span class="dot"></span>${esc(d.last_error.code || 'ERR')} (${esc(String(d.last_error.time || '').slice(11, 19))})</span>`
        : dbadge(tr('x006', 'No recent errors'), on ? 'ok' : 'dim');
      parts.push(detCard(ICO_BOLT, tr('', 'Carrier'),
        detRow(tr('x009', 'Active Carrier'), dpill(String(d.active_carrier || 'direct')))
        + detRow(tr('', 'Autopilot'), failCell)
        + detRow(tr('x011', 'Diagnostics'), diagCell), d.last_error ? 'err' : ''));
      n = parts.length;
      det = parts.join('');
    }
    { const grid = $('dashDetails'); if (grid) grid.dataset.n = String(n); }
    setHTML('dashDetails', det);
    // one-click copy for IP/port pills
    document.querySelectorAll('#dashDetails [data-copy]').forEach(b => { if (!b.dataset.cpBound) { b.dataset.cpBound = '1';
      b.onclick = () => { const v = b.dataset.copy; (navigator.clipboard ? navigator.clipboard.writeText(v) : Promise.reject())
        .then(() => { b.innerHTML = ICO_TICK; b.classList.add('ok'); setTimeout(() => { b.innerHTML = ICO_COPY; b.classList.remove('ok'); }, 1200); })
        .catch(() => toastWarn('copy failed', v)); }; } });
    { const dp = $('detPulse'); if (dp) dp.classList.toggle('off', !on); }
    const ck = d.checked ? new Date(d.checked) : null;
    set('dashChecked', ck && !isNaN(ck) ? tr('', 'Checked') + ' ' + ck.toLocaleTimeString([], tzOpt({ hour: '2-digit', minute: '2-digit', second: '2-digit' })) : '—');
  } catch(e) { reportErr('dashboard', e); /* keep old values; N/A already default */ return false; }
  return true;
}
// gre_name: the GRE interface as shown in the Details card ("missing" when it does not exist).
function gre_name(g) { return (g.name || 'gre-tunnel') + (g.exists ? '' : ' · ' + tr('', 'missing')); }
function drawActivityChart(hist, isDown) {
  const cv = $('activityChart');
  if (!cv) return;
  const dpr = window.devicePixelRatio || 1;
  const W = cv.clientWidth || (cv.parentElement ? cv.parentElement.clientWidth : 600) || 600, H = 130;
  if (cv.width !== W * dpr || cv.height !== H * dpr) { cv.width = W * dpr; cv.height = H * dpr; }
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  
  const light = (document.body && document.body.dataset.t === 'light') ||
    (document.documentElement && document.documentElement.dataset.t === 'light');
  const C_GRID = light ? 'rgba(0,0,0,0.07)' : 'rgba(255,255,255,0.06)';
  const C_AXIS = light ? 'rgba(24,24,27,0.65)' : 'rgba(255,255,255,0.6)'; // >= 4.5:1 on the card
  const C_IDLE = light ? 'rgba(24,24,27,0.65)' : 'rgba(255,255,255,0.6)';
  
  const pts = (hist || []).filter(p => p && p.t != null && p.conns != null);
  cv._pts = pts;
  if (pts.length < 2) {
    ctx.fillStyle = C_IDLE; ctx.font = '12px -apple-system, system-ui, sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('Waiting for connection stream…', W/2, H/2);
    return;
  }
  
  const padL = 46, padR = 10, padT = 14, padB = 22;
  const iw = Math.max(10, W - padL - padR), ih = Math.max(10, H - padT - padB);
  cv._padL = padL; cv._iw = iw;
  
  let max = 5;
  pts.forEach(p => { if (p.conns > max) max = p.conns; });
  max = Math.ceil(max * 1.25);
  
  const t0 = pts[0].t, t1 = pts[pts.length - 1].t, dt = (t1 - t0) || 1;
  cv._t0 = t0; cv._t1 = t1;
  const X = t => padL + ((t - t0) / dt) * iw;
  const Y = v => padT + ih - (v / max) * ih;
  
  // Gridlines & Axis labels
  ctx.strokeStyle = C_GRID;
  ctx.lineWidth = 1;
  for (let g = 0; g <= 2; g++) {
    const y = Math.round(padT + ih * g / 2) + 0.5;
    const val = Math.round(max * (1 - g / 2));
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(W - padR, y); ctx.stroke();
    ctx.fillStyle = C_AXIS; ctx.font = '12px -apple-system, system-ui, sans-serif'; ctx.textAlign = 'right';
    ctx.fillText(String(val), padL - 8, y + 3);
  }
  
  // Time ticks on bottom
  const fmtTick = t => {
    const d = new Date(t * 1000);
    const z = tzParts(d);
    return (dashRange === '1h' || dashRange === '24h')
      ? z.hh + ':' + z.mm
      : z.M + ' ' + z.D;
  };
  const nTicks = Math.max(2, Math.min(5, Math.floor(iw / 80)));
  ctx.fillStyle = C_AXIS; ctx.font = '12px -apple-system, system-ui, sans-serif'; ctx.textAlign = 'center';
  for (let k = 0; k < nTicks; k++) {
    const tickTime = t0 + (dt * k) / (nTicks - 1);
    const x = X(tickTime);
    ctx.fillText(fmtTick(tickTime), Math.min(Math.max(x, padL + 20), W - padR - 20), H - 5);
  }

  // Draw smooth Catmull-Rom curve
  const seq = pts.map(p => ({ x: X(p.t), y: Y(p.conns), val: p.conns, t: p.t }));
  ctx.beginPath();
  if (seq.length === 1) {
    ctx.moveTo(seq[0].x, seq[0].y);
    ctx.lineTo(seq[0].x + 0.01, seq[0].y);
  } else if (seq.length > 1) {
    ctx.moveTo(seq[0].x, seq[0].y);
    for (let i = 0; i < seq.length - 1; i++) {
      const p0 = seq[Math.max(0, i - 1)], p1 = seq[i], p2 = seq[i + 1], p3 = seq[Math.min(seq.length - 1, i + 2)];
      const c1x = p1.x + (p2.x - p0.x) / 6, c1y = p1.y + (p2.y - p0.y) / 6;
      const c2x = p2.x - (p3.x - p1.x) / 6, c2y = p2.y - (p3.y - p1.y) / 6;
      ctx.bezierCurveTo(c1x, c1y, c2x, c2y, p2.x, p2.y);
    }
  }
  
  const cOk = tokenRGB('--ok');
  const grad = ctx.createLinearGradient(0, padT, 0, padT + ih);
  grad.addColorStop(0, rgba(cOk, light ? 0.22 : 0.28)); grad.addColorStop(1, rgba(cOk, 0));
  ctx.strokeStyle = rgba(cOk, 1);
  ctx.lineWidth = 2; ctx.lineJoin = 'round';
  ctx.stroke();
  
  ctx.lineTo(seq[seq.length-1].x, padT + ih);
  ctx.lineTo(seq[0].x, padT + ih);
  ctx.closePath();
  ctx.fillStyle = grad; ctx.fill();

  // End live point
  const last = seq[seq.length - 1];
  ctx.beginPath(); ctx.arc(last.x, last.y, 3.5, 0, Math.PI * 2);
  ctx.fillStyle = rgba(cOk, 1);
  ctx.fill();
  ctx.beginPath(); ctx.arc(last.x, last.y, 1.5, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff'; ctx.fill();
}

// ICMP is metadata (health.go): a link whose control session is live is healthy
// even when ICMP is filtered, so show its TCP latency plus a muted chip - never "no ping".
function icmpChip() { return '<span class="qs-hint u-ml-8 u-o-70">' + esc(tr('fleet_icmp_filtered', 'ICMP filtered')) + '</span>'; }
function linkPing(o) {
  if (o.ping_ok) return { ok: true, txt: o.ping_ms || 'ok', chip: '' };
  if (o.health_state === 'healthy') {
    const lat = (o.latency_ms != null && o.latency_ms >= 0) ? Math.round(o.latency_ms) + 'ms' : '';
    return { ok: true, txt: lat || tr('fleet_session_up', 'session up'), chip: o.icmp_filtered ? icmpChip() : '' };
  }
  return { ok: false, txt: '', chip: '' };
}
function pingText(o) { const p = linkPing(o); return p.ok ? p.txt : tr('status_down', 'down'); }
function reasonsTip(o) { return (o.health_state && o.health_state !== 'healthy' && (o.reasons || []).length) ? esc(o.reasons.join(' \u00b7 ')) : ''; }
function pingBadge(o) {
  const p = linkPing(o), tip = reasonsTip(o);
  return '<span class="badge ' + (p.ok ? 'ok' : 'err') + '"' + (tip ? ' title="' + tip + '"' : '') + '><span class="dot"></span>' + esc(p.ok ? p.txt : 'no answer') + '</span>' + p.chip;
}
function fleetMs(n) { return n.ping_ms >= 0 ? n.ping_ms : (n.latency_ms >= 0 ? n.latency_ms : -1); }
// dashMainRow is the tunnel made in Setup as a row of the
// dashboard's Tunnels list (the same object shape as a peer), or null when
// there is none. The list showed only the tunnels added after it, so a hub
// with three foreign servers listed two.
function dashMainRow(d) {
  const st = window._lastLocal || {}, g = d.gre || {}, f = d.frp || {};
  if (d.base_peer || !(g.exists || f.up || f.svc)) return null;
  const h = st.health_state ? st : d;
  const eng = String(d.active_engine || '').toLowerCase();
  return {
    id: 'main', name: firstName(d.main_name, d.remote_pub), remote_pub: d.remote_pub || g.peer || '',
    engine: /backhaul/.test(eng) || /^backhaul/.test(f.svc || '') ? (g.exists ? 'gre-backhaul' : 'backhaul') : 'frp',
    ports: compactPorts(tunnelPortEntries({ engine: d.active_engine, svc: f.svc, proxies: f.proxies, proxy_ports: f.proxy_ports })), gre_up: !!g.exists, frp_up: !!f.up, rx: st.rx, tx: st.tx,
    ping_ok: h.ping_ok, ping_ms: h.ping_ms, health_state: h.health_state, latency_ms: h.latency_ms,
    icmp_filtered: h.icmp_filtered, reasons: h.reasons,
  };
}

function renderDashPeers(peers, main) {
  const card = $('dashPeersCard'), list = $('dashPeersList');
  if (!card || !list) return;
  // a single tunnel needs no list: the hero map and the Details card already
  // say everything about it
  if (main && peers.length) peers = [main, ...peers];
  card.hidden = !peers.length;
  if (!peers.length) { list.innerHTML = ''; return; }
  const ttl = $('dashPeersTitle');
  if (ttl) ttl.textContent = tr('', 'Tunnels') + ' (' + peers.length + ')';
  const k = txt => '<small class="pt-k">' + esc(tr('', txt)) + '</small>';
  list.innerHTML = peers.map(p => {
    const up = !!(p.gre_up || p.frp_up);
    const pg = linkPing(p), tip = reasonsTip(p);
    const traffic = (p.rx != null || p.tx != null) ? fmtBytes((p.rx || 0) + (p.tx || 0)) : '—';
    return '<div class="pt-row" role="row" tabindex="0" data-goto-peer="' + p.id + '"' + (tip ? ' title="' + tip + '"' : '') + '>'
      + '<span class="pt-name" role="cell"><i class="pt-dot' + (up ? ' on' : '') + '"></i><b data-no-i18n>' + esc(p.name || ('peer-' + p.id)) + '</b></span>'
      + '<span role="cell">' + k(String(p.id).startsWith('hub-') || (p.g6 && p.g6_role !== 'iran') ? 'Iran server' : 'Foreign server') + '<span class="pt-mono">' + esc(p.remote_pub || '—') + '</span></span>'
      + '<span role="cell">' + k('Engine') + esc(engLabel(p.engine) || 'FRP') + '</span>'
      + '<span role="cell">' + k('Ports') + '<span class="pt-mono">' + esc(compactPorts(p.raw_ports || p.ports).join(', ') || '—') + '</span></span>'
      + '<span role="cell">' + k('Ping') + '<span class="badge ' + (pg.ok ? 'ok' : 'err') + '"><span class="dot"></span>' + esc(pg.ok ? pg.txt : tr('', 'No answer')) + '</span>' + pg.chip + '</span>'
      + '<span role="cell">' + k('Traffic') + '<span class="pt-mono">' + esc(traffic) + '</span></span>'
      + '</div>';
  }).join('');
  list.querySelectorAll('[data-goto-peer]').forEach(r => {
    r.onclick = () => gotoPeerCard(r.dataset.gotoPeer);
    r.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); r.click(); } };
  });
}
if ($('dashPeersOpen')) $('dashPeersOpen').onclick = () => goTab('tunnel');

