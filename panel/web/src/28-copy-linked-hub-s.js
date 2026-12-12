// ---- copy a linked hub's tunnels here (cluster_sync.go) ----

let _clSyncTimer = null;
function clSyncWatch() {
  clearInterval(_clSyncTimer);
  clSyncPoll();
  _clSyncTimer = setInterval(clSyncPoll, 3000);
}
let _clSyncSawRunning = false;
async function clSyncPoll() {
  let s;
  try { s = await api('/api/cluster/hubs/sync'); } catch (e) { return; }
  clSyncRender(s);
  if (s.running) {
    _clSyncSawRunning = true;
    if (!_clSyncTimer) _clSyncTimer = setInterval(clSyncPoll, 3000);
    return;
  }
  clearInterval(_clSyncTimer);
  _clSyncTimer = null;
  if (s.ended) loadClusterStatus();
  if (_clSyncSawRunning) { // it ran while this page watched: say how it ended, whatever view is open
    _clSyncSawRunning = false;
    const all = (s.steps || []).concat(s.other || []);
    const done = all.filter(x => x.state === 'done').length, bad = all.filter(x => x.state === 'failed').length;
    if (s.error) toastErr(tr('', 'Could not sync the tunnels'), s.error);
    else if (bad || s.other_error) toastWarn(tr('', 'Tunnels synced with errors'), done + ' ' + tr('', 'made') + ', ' + bad + ' ' + tr('', 'failed') + (s.other_error ? ' \u2014 ' + s.other_error : ''));
    else if (!done) toastOk(tr('', 'Nothing to copy'), tr('', s.info || 'Both hubs already serve the same foreign servers.'));
    else toastOk(tr('', 'Tunnels synced with') + ' ' + (s.hub_name || ''), done + ' ' + tr('', 'made'));
  }
}
function clSyncRows(steps) {
  const mark = { done: '\u2713', skipped: '\u2013', failed: '\u2717' };
  return (steps || []).map(x => `<div>${mark[x.state] || ''} <b>${esc(x.name)}</b> (${esc(x.remote)}): ${esc(x.detail || x.state)}</div>`).join('');
}
function clSyncRender(s) {
  const box = $('clSyncBox');
  if (!box) return;
  if (!s || (!s.running && !s.started)) { box.hidden = true; return; }
  const hub = s.hub_name || '';
  let head;
  if (s.running) head = tr('', 'Syncing the tunnels with') + ' ' + hub + '\u2026';
  else if (s.error) head = tr('', 'Could not sync the tunnels') + ': ' + s.error;
  else if (s.info) head = tr('', s.info);
  else head = tr('', 'Tunnels synced with') + ' ' + hub + ((s.pools && s.pools.length) ? ' (' + tr('', 'pools on ports') + ' ' + s.pools.join(', ') + ')' : '');
  let html = `<b>${esc(head)}</b>`;
  const here = clSyncRows(s.steps), there = clSyncRows(s.other);
  if (s.both) {
    if (here) html += `<div class="u-mt-8"><b>${esc(tr('', 'Made on this hub'))}</b></div>${here}`;
    if (there || s.other_error || s.running) html += `<div class="u-mt-8"><b>${esc(tr('', 'Made on') + ' ' + hub)}</b></div>${there}`;
    if (s.other_error) html += `<div>\u2717 ${esc(s.other_error)}</div>`;
  } else html += here;
  box.innerHTML = html;
  box.hidden = false;
}
async function clHubSyncNow(id) {
  try {
    await api('/api/cluster/hubs/sync', { id });
    _clSyncSawRunning = true;
    toastOk(tr('', 'Syncing the tunnels'), tr('', 'Progress shows at the top of the Cluster tab.'));
    clSyncWatch();
  } catch (e) { toastErr(tr('', 'Cannot sync the tunnels'), e.message || String(e)); }
}

async function clHubRemove(id, name) {
  if (!await entConfirm(tr('', 'Unlink Hub'), tr('', 'Stop backing up with') + ' ' + name + '? ' + tr('', 'It is asked to forget this hub too.'), tr('', 'Unlink'))) return;
  try { await api('/api/cluster/hubs/delete', { id }); toastOk(tr('', 'Hub unlinked')); }
  catch (e) { toastErr(tr('', 'Cannot unlink the hub'), e.message || String(e)); }
  loadClusterStatus();
}

// clLeave takes this hub out of its cluster: the other hubs forget it, DNS
// failover moves to another hub, the pools and DNS settings go here.
async function clLeave() {
  if (!await entConfirm(tr('', 'Leave Cluster'), tr('', 'Every linked hub is told and forgets this one. When this hub controls DNS failover, another hub takes control. The pools, DNS failover and the hub links are removed here; the tunnels stay.'), tr('', 'Leave'))) return;
  try { await api('/api/cluster/leave', {}); toastOk(tr('', 'This hub left the cluster')); }
  catch (e) { toastErr(tr('', 'Cannot leave the cluster'), e.message || String(e)); }
  loadClusterStatus();
}

// ---- settings ----

function clRenderHealth(d) {
  if (_clHcFilled || !d.health) return;
  _clHcFilled = true;
  $('clHcInterval').value = d.health.interval_ms;
  $('clHcFall').value = d.health.fall;
  $('clHcRise').value = d.health.rise;
}

async function clSettingsSave(health) {
  const body = {};
  if (health) body.health = { interval_ms: Number($('clHcInterval').value), fall: Number($('clHcFall').value), rise: Number($('clHcRise').value) };
  else body.hub_forward = $('clHubForward').checked;
  try {
    await api('/api/cluster/settings', body);
    toastOk(tr('', 'Saved'));
    _clHcFilled = false;
  } catch (e) { toastErr(tr('', 'Cannot save'), e.message || String(e)); }
  loadClusterStatus();
}

async function clFetchRulesInto(box) {
  if (!box) return;
  try {
    if (NV && !NV_TOKEN) await NV_READY;
    const r = await fetch(at('/api/cluster/rules'));
    if (r.status === 401) { if (!NV) showLogin(); throw new Error('session expired'); }
    if (!r.ok) throw new Error((await r.text()) || r.statusText);
    box.textContent = (await r.text()) || tr('', 'No rules: no pool and no forwarding.');
  } catch (e) { box.textContent = e.message || String(e); }
  box.classList.remove('hidden');
}

function clRulesShow() {
  return clFetchRulesInto($('clRules'));
}

// ---- the route picker: Direct, or one of this server's tunnels ----
// Telegram alerts and the DNS failover use it when this server cannot reach
// Telegram or Cloudflare directly. The choice is a tunnel, never a port: the
// panel sends the call out from that tunnel's foreign server.
const RT_STATE = { healthy: ['ok', 'Healthy'], degraded: ['warn', 'Degraded'], down: ['err', 'Down'] };

// rtRender draws the choices into box; auto adds Automatic (Telegram: direct,
// then this server's tunnels). cfg is the saved route
// ({route, tunnel_id, tunnel_port}); a choice the user made but has not saved
// is kept when the card is redrawn.
function rtRender(box, tunnels, cfg, auto) {
  const name = box.id;
  // auto: true for Telegram, 'cf' for Cloudflare (its direct choice is stored
  // as direct_only: older versions saved "direct" when nothing was chosen)
  const cf = auto === 'cf', direct = cf ? 'direct_only' : 'direct';
  let sel = auto && cfg.route !== direct ? 'auto' : direct;
  if (cfg.route === 'tunnel') sel = cfg.tunnel_id != null ? 't:' + cfg.tunnel_id : (cfg.tunnel_port ? 'p:' + cfg.tunnel_port : sel);
  if (box.dataset.touched === '1') { const cur = box.querySelector('input:checked'); if (cur) sel = cur.value; }
  const rows = auto ? [{ v: 'auto', name: tr('', 'Automatic'), sub: tr('', cf ? 'Directly, and through a tunnel when Cloudflare is blocked here' : 'Directly, and through a tunnel when Telegram is blocked here'), state: '' }] : [];
  rows.push({ v: direct, name: tr('', auto ? 'Direct only' : 'Direct'), sub: tr('', 'Straight out from this server'), state: '' });
  tunnels.forEach(t => rows.push({ v: 't:' + t.id, name: t.name, sub: t.remote || '', state: t.state }));
  if (cfg.route === 'tunnel' && cfg.tunnel_id == null && cfg.tunnel_port) rows.push({ v: 'p:' + cfg.tunnel_port, name: tr('', 'Port') + ' ' + cfg.tunnel_port, sub: tr('', 'A SOCKS5 port saved by an older version'), state: '' });
  if (sel.startsWith('t:') && !tunnels.some(t => 't:' + t.id === sel)) rows.push({ v: sel, name: tr('', 'Tunnel') + ' ' + sel.slice(2), sub: tr('', 'No longer on this server'), state: 'down' });
  box.innerHTML = rows.map(r => {
    const st = RT_STATE[r.state];
    return `<label class="rt-opt"><input type="radio" name="${esc(name)}" value="${esc(r.v)}"${r.v === sel ? ' checked' : ''}>`
      + `<span class="rt-main"><span class="rt-name">${esc(r.name)}</span>${r.sub ? `<span class="rt-sub${/[\u0600-\u06FF]/.test(r.sub) ? '' : ' u-mono'}">${esc(r.sub)}</span>` : ''}</span>`
      + (st ? `<span class="badge ${st[0]}">${esc(tr('', st[1]))}</span>` : '') + '</label>';
  }).join('') + (tunnels.length ? '' : `<div class="rt-empty">${esc(tr('', 'This server has no tunnels to choose from.'))}</div>`);
  box.querySelectorAll('input').forEach(i => i.addEventListener('change', () => { box.dataset.touched = '1'; }));
}

// rtValue is what the picker shows now: {route:'direct'}, {route:'auto'} or
// {route:'tunnel', tunnel_id} (or {route:'tunnel', tunnel_port} for a saved old port).
function rtValue(box) {
  const c = box.querySelector('input:checked');
  const v = c ? c.value : 'direct';
  if (v.startsWith('t:')) return { route: 'tunnel', tunnel_id: Number(v.slice(2)) };
  if (v.startsWith('p:')) return { route: 'tunnel', tunnel_port: Number(v.slice(2)) };
  return { route: v };
}

// routeProbe makes a real connection to Telegram or Cloudflare out of the chosen
// tunnel and shows whether it worked, which address of the foreign panel
// carried it, or what is wrong. what is "telegram" or "cloudflare".
async function routeProbe(v, el, what) {
  if (v.route !== 'tunnel') { el.textContent = ''; return true; }
  el.textContent = tr('', 'Checking…');
  try {
    const r = await api('/api/proxy/probe', v.tunnel_id != null ? { tunnel: v.tunnel_id, for: what } : { port: v.tunnel_port, for: what });
    el.innerHTML = r.ok
      ? `<span class="badge ok">${esc(tr('', 'Connected'))}</span> <span class="u-mono">${esc(r.via || '')}</span>`
      : `<span class="badge err">${esc(tr('', 'Not working'))}</span> ${esc(r.why)}`;
    return !!r.ok;
  } catch (e) { el.textContent = e.message || String(e); return false; }
}
