// ============================================================
// Fleet: health hero + topology + per-server sparklines (Tunnel tab).
// Display only. Data: /api/fleet (server-persisted ping history).
// Hidden entirely when there are no peer tunnels (e.g. foreign server).
// ============================================================
const FLEET_COL = { healthy: 'var(--ok)', degraded: 'var(--wr)', down: 'var(--er)' };
function fleetFmt(k, vars) { let t = tr(k, k); for (const x in (vars || {})) t = t.replace('{' + x + '}', vars[x]); return t; }
function fleetSpark(h) {
  const W = 120, H = 36, P = 3, MAX = 60;
  if (!h || h.length < 2) return '<div class="fl-nodata">' + esc(tr('fleet_nodata', 'Collecting data…')) + '</div>';
  // downsample to <= MAX buckets (avg of answered pings; a bucket with any loss keeps a loss mark)
  const step = Math.max(1, Math.ceil(h.length / MAX)), pts = [];
  for (let i = 0; i < h.length; i += step) {
    const b = h.slice(i, i + step), ok = b.filter(x => x.ms >= 0);
    pts.push({ ms: ok.length ? ok.reduce((a, x) => a + x.ms, 0) / ok.length : -1, loss: ok.length < b.length });
  }
  const vals = pts.filter(p => p.ms >= 0).map(p => p.ms);
  const lo = vals.length ? Math.min(...vals) : 0, hi = vals.length ? Math.max(...vals) : 1, span = Math.max(hi - lo, 5);
  const x = i => P + (W - 2 * P) * (pts.length === 1 ? 1 : i / (pts.length - 1));
  const y = v => H - P - (H - 2 * P) * ((v - lo) / span);
  let d = '', pen = false, lossMarks = '';
  pts.forEach((p, i) => {
    if (p.ms < 0) { pen = false; lossMarks += '<line x1="' + x(i).toFixed(1) + '" x2="' + x(i).toFixed(1) + '" y1="' + (H - P - 4) + '" y2="' + (H - P) + '" class="fl-loss"/>'; return; }
    d += (pen ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(p.ms).toFixed(1); pen = true;
  });
  const area = d && vals.length > 1 ? '<path d="' + d + ' L' + x(pts.length - 1).toFixed(1) + ' ' + (H - P) + ' L' + x(0).toFixed(1) + ' ' + (H - P) + ' Z" class="fl-area"/>' : '';
  return '<svg class="fl-spark" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" aria-hidden="true">' + area + '<path d="' + d + '" class="fl-line" vector-effect="non-scaling-stroke"/>' + lossMarks + '</svg>';
}
// The fleet map is the dashboard's map (heroTopo): the same wires, packets and
// node cards, so the hub looks the same wherever it is drawn.
function fleetLinks(nodes) {
  const peers = tunPeerCache || [], L = window._lastLocal || {};
  return nodes.map(n => {
    const p = peers.find(x => x.id === n.id);
    const ms = fleetMs(n) >= 0 ? Math.round(fleetMs(n)) + ' ms' : '';
    return {
      key: p ? String(n.id) : 'main', name: n.name, ip: n.remote_pub || '',
      state: n.health === 'healthy' ? 'ok' : n.health === 'degraded' ? 'warn' : 'down',
      eng: /backhaul/.test(n.engine || '') ? 'Backhaul' : 'FRP', gre: n.engine !== 'backhaul',
      lat: ms, rate: p ? linkRate('p' + p.id, p.rx, p.tx, _statusCountersAt) : linkRate('main', L.rx, L.tx, _statusCountersAt),
    };
  });
}
function fleetRender(d) {
  const card = $('fleetCard'); if (!card) return;
  const nodes = (d && d.nodes) || [];
  card.hidden = !nodes.length;
  if (!nodes.length) return;
  const t = nodes.length, h = d.healthy || 0, bad = t - h;
  const state = h === t ? 'healthy' : (d.down === t ? 'down' : 'degraded');
  const ring = $('fleetRing');
  ring.style.setProperty('--p', Math.round(h * 100 / t));
  ring.style.setProperty('--c', FLEET_COL[state]);
  ring.setAttribute('aria-label', fleetFmt('fleet_ring_aria', { h, t }));
  $('fleetRingNum').textContent = h + '/' + t;
  const sum = $('fleetSum');
  sum.textContent = h === t ? tr('fleet_all_ok', 'All servers healthy') : (d.down === t ? tr('fleet_all_down', 'All servers are down') : fleetFmt('fleet_some', { n: bad, t }));
  sum.style.color = FLEET_COL[state];
  $('fleetMeta').textContent = fleetFmt('fleet_meta', { time: String(d.checked || '').slice(11, 19) + ' UTC', s: d.interval_s || 15 }) + (d.snapshot_age_ms >= 0 ? ' · ' + tr('fleet_updated', 'updated') + ' ' + Math.round(d.snapshot_age_ms / 1000) + 's ' + tr('fleet_ago', 'ago') : '');
  const topo = $('fleetTopo');
  topo.innerHTML = heroTopo(fleetLinks(nodes), tr('fleet_hub', 'Iran hub'), d.hub || '');
  topo.querySelectorAll('[data-goto-link]').forEach(b => b.onclick = () => gotoPeerCard(b.dataset.gotoLink || 'main'));
  $('fleetGrid').innerHTML = nodes.map(n => {
    const st = n.stats || {}, ms = fleetMs(n) >= 0 ? Math.round(fleetMs(n)) : null;
    const eng = n.engine === 'backhaul' ? 'Backhaul (no GRE)' : n.engine === 'gre-backhaul' ? 'Backhaul (with GRE)' : 'FRP';
    const cls = n.health === 'healthy' ? 'ok' : n.health === 'degraded' ? 'warn' : 'err';
    return '<article class="fl-card fl-' + n.health + '" aria-label="' + esc(n.name) + '"' + (reasonsTip(n) ? ' title="' + reasonsTip(n) + '"' : '') + '>'
      + '<header class="fl-head"><span class="fl-name" title="' + esc(n.name) + '">' + esc(n.name) + '</span><span class="badge ' + cls + '"><span class="dot"></span>' + esc(tr('fleet_' + n.health, n.health)) + '</span></header>'
      + '<div class="fl-ip mono">' + esc(n.remote_pub || '—') + ' · ' + esc(eng) + (n.transport ? ' · ' + esc(n.transport) : '') + (n.frp_only ? ' · ' + esc(tr('fleet_frp_only', 'FRP only')) : '') + (n.icmp_filtered ? ' · ' + esc(tr('fleet_icmp_filtered', 'ICMP filtered')) : '') + '</div>'
      + '<div class="fl-ms"><b>' + (ms != null ? ms : '—') + '</b><span>ms</span></div>'
      + fleetSpark(n.history)
      + '<footer class="fl-stats"><div><span>' + esc(tr('fleet_avg', 'Avg')) + '</span><b>' + (st.samples && st.avg_ms ? Math.round(st.avg_ms) + ' ms' : '—') + '</b></div>'
      + '<div><span>' + esc(tr('fleet_loss', 'Loss')) + '</span><b>' + (st.samples ? st.loss_pct + '%' : '—') + '</b></div>'
      + '<div><span>' + esc(tr('fleet_uptime', 'Uptime')) + '</span><b>' + (st.samples ? st.up_pct + '%' : '—') + '</b></div></footer></article>';
  }).join('');
}
let _fleetLast = null;
async function loadFleet() {
  try { _fleetLast = await api('/api/fleet'); fleetRender(_fleetLast); return true; }
  catch (e) { reportErr('fleet', e); return false; }
}
makePoller(async () => { if ($('app').classList.contains('hidden') || $('tab-tunnel').hidden) return true; return await loadFleet(); }, 10000);

// ============================================================
// Dial route (foreign side only): GRE inner IP vs Iran public IP vs auto.
// ============================================================
let _dial = null;
async function loadDial() {
  try { _dial = await api('/api/dial'); dialRender(); return true; }
  catch (e) { reportErr('dial', e); return false; }
}
function dialRender() {
  const d = _dial || {}, card = $('dialCard'); if (!card) return;
  card.hidden = !d.available; if (!d.available) return;
  const b = $('dialBadge'); b.className = 'badge ' + (d.active === 'public' ? 'info' : 'ok');
  $('dialBadgeTxt').textContent = (d.active === 'public' ? tr('dial_public', 'Public IP') : d.active === 'gre' ? 'GRE' : (d.addr || '?')) + ' · ' + (d.addr || '') + ':' + (d.port || '');
  const acts = $('dialActs'); acts.textContent = '';
  [['auto', 'dial_auto', 'Auto'], ['gre', 'dial_gre', 'GRE inner IP'], ['public', 'dial_public_btn', 'Iran public IP']].forEach(([m, k, def]) => {
    const btn = document.createElement('button'); btn.type = 'button';
    btn.className = 'hashem-btn ' + (d.mode === m ? 'hashem-btn-primary' : 'hashem-btn-secondary');
    btn.textContent = tr(k, def) + (d.mode === m ? ' ✓' : '');
    btn.onclick = async () => {
      btn.disabled = true;
      try { _dial = await api('/api/dial', { mode: m }); dialRender(); toastOk && toastOk('Dial', m); }
      catch (e) { reportErr('dial', e); btn.disabled = false; }
    };
    acts.appendChild(btn);
  });
}
makePoller(async () => { if ($('app').classList.contains('hidden') || $('tab-tunnel').hidden) return true; return await loadDial(); }, 15000);

