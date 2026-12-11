// ---- tunnels between servers (node_tunnel.go): made and removed from here ----
let _ntLinks = null, _ntLinkErrs = [], _ntOpen = {}, _ntJobsRunning = false;
const ntName = id => id === 0 ? tr('', 'This server (the central)') : ((nodeFind(id) || {}).name || ('#' + id));
function ntServerOpts(sel) {
  const ids = [0].concat(((_nodes && _nodes.nodes) || []).filter(n => n.online && !n.held).map(n => n.id));
  return ids.map(id => `<option value="${Number(id)}"${id === sel ? ' selected' : ''}>${esc(ntName(id))}</option>`).join('');
}
function ntJobRow(j) {
  const st = j.state === 'done' ? ['ok', tr('', 'Done')] : j.state === 'failed' ? ['err', tr('', 'Failed')] : ['info', tr('', 'Working…')];
  const open = j.id in _ntOpen ? _ntOpen[j.id] : j.state !== 'done';
  const what = j.kind === 'remove' ? tr('', 'Removing a tunnel') : j.kind === 'restart' ? tr('', 'Restarting a tunnel') : j.kind === 'update' ? tr('', 'Updating nodes') : tr('', 'Making a tunnel');
  return `<details class="lm-row"${open ? ' open' : ''} ontoggle="_ntOpen[${Number(j.id)}] = this.open"><summary class="lm-head"><div class="lm-name"><b>${esc(what)}</b>
    <small>${esc(ntName(j.server))} → ${esc(ntName(j.client))}</small></div><span class="badge ${st[0]}">${esc(st[1])}</span></summary>
    <pre class="cs-code">${esc(j.log || '')}</pre></details>`;
}
// ntOpen opens a tunnel's own page or dialog on its Iran server (server 0:
// this page itself).
function ntOpen(server, tab, act) {
  if (server) { openNodeHere(server, tab, act); return; }
  goTab(tab);
  const m = /^(swap|edit):(\d+)$/.exec(act || '');
  if (m && m[1] === 'swap') openSwap(+m[2]); else if (m) openEditPeer(+m[2]);
}
function ntLinkRow(l) {
  const st = l.working ? ['warn', tr('', 'Autopilot is working')] : l.state === 'healthy' ? ['ok', tr('', 'Healthy')] : l.state === 'degraded' ? ['warn', tr('', 'Degraded')]
    : l.state === 'down' ? ['err', tr('', 'Down')] : null;
  const s = Number(l.server), c = Number(l.client), p = Number(l.peer_id), h = Number(l.hub);
  const btn = (label, fn, cls) => `<button type="button" class="hashem-btn ${cls || 'hashem-btn-ghost'} u-btn-30" onclick="${fn}">${esc(label)}</button>`;
  return `<div class="lm-row${l.state === 'down' ? ' cut' : ''}"><div class="lm-head"><div class="lm-name"><b>${esc(ntName(l.server))} → ${esc(ntName(l.client))}</b>
    <small class="lm-num">${esc([l.server_ip + ' → ' + l.client_ip, l.carrier || l.engine || 'frp', l.name || ''].filter(Boolean).join(' · '))}${l.auto ? ' · ' + esc(tr('', 'Autopilot')) + ' ' + esc(l.auto === 'on' ? tr('', 'On') : tr('', 'Off')) : ''}</small></div>
    ${st ? `<span class="badge ${st[0]}">${esc(st[1])}</span>` : ''}</div>
    <div class="lm-acts">${btn(tr('', 'Swap carrier'), `ntOpen(${s}, 'tunnel', 'swap:${p}')`, 'hashem-btn-secondary')}${btn(tr('', 'Ports and settings'), `ntOpen(${s}, 'tunnel', 'edit:${p}')`)}${btn(tr('', 'Test'), `openNodeProbe(${s}, ${c}, 'bench', ${p})`)}${btn(tr('', 'Restart both ends'), `ntRestart(${s}, ${c}, ${p}, ${h})`)}${btn(tr('', 'Remove both ends'), `ntRemove(${s}, ${c}, ${p}, ${h})`, 'hashem-btn-ghost u-c-er')}</div></div>`;
}
function ntLeftRow(l) {
  return `<div class="lm-row cut"><div class="lm-head"><div class="lm-name"><b>${esc(tr('', 'Left over'))}: ${esc(ntName(l.server))}</b>
    <small>${esc(tr('', 'Its client end failed and it could not be removed'))} · ${esc(l.client_ip)}</small></div></div>
    <div class="xr-err">${esc(l.error || '')}</div>
    <div class="lm-acts"><button type="button" class="hashem-btn hashem-btn-secondary u-btn-30" onclick="ntRemoveLeft(${Number(l.id)})">${esc(tr('', 'Remove it now'))}</button>
    <button type="button" class="hashem-btn hashem-btn-ghost u-btn-30" onclick="ntForget(${Number(l.id)})">${esc(tr('', 'Removed by hand'))}</button></div></div>`;
}
function renderNodeTunnels(d) {
  const card = $('ntCard'), body = $('ntBody');
  if (!card || !body) return;
  card.hidden = d.role !== 'central';
  if (card.hidden) return;
  const jobs = (d.tunnel_jobs || []).filter(j => j.state === 'running' || Date.now() / 1000 - (j.ended || 0) < 1800);
  const running = jobs.some(j => j.state === 'running');
  if (_ntJobsRunning && !running) loadNodeTunnels(); // a job ended: the list changed
  _ntJobsRunning = running;
  const links = _ntLinks || [];
  let html = jobs.map(ntJobRow).join('') + (d.left || []).map(ntLeftRow).join('');
  if (_ntLinks === null) html += '<div class="ent-skel u-h-14"></div>';
  else if (!links.length) html += `<div class="qs-hint">${esc(tr('', 'No tunnel between these servers yet.'))}</div>`;
  html += links.map(ntLinkRow).join('');
  if (_ntLinkErrs.length) html += `<div class="qs-hint">${esc(tr('', 'Not read'))}: ${esc(_ntLinkErrs.join(' · '))}</div>`;
  body.innerHTML = `<div class="lm-list">${html}</div>`;
}
async function loadNodeTunnels() {
  if (!_nodes || _nodes.role !== 'central') return;
  try {
    const r = await api('/api/nodes?view=tunnels');
    _ntLinks = r.links || [];
    _ntLinkErrs = r.errors || [];
  } catch (e) { _ntLinks = _ntLinks || []; _ntLinkErrs = [e.message]; }
  renderNodeTunnels(_nodes);
  nodeMapRender();
}
// openNodeTunnel opens New tunnel; pick (a server's id, from its card on the
// map) fills that server in on its side, and the other end with a server of
// the other side.
// ntPairFor: the Iran and the foreign server a dialog starts with; pick
// (a server's id) goes on its own side, the other end on the other side.
function ntPairFor(pick) {
  const ids = [0].concat(((_nodes && _nodes.nodes) || []).filter(n => n.online && !n.held).map(n => Number(n.id)));
  const sides = {};
  nmServers().forEach(x => { sides[x.id] = x.side; });
  ((_nodes && _nodes.nodes) || []).forEach(n => { if (!sides[n.id]) sides[n.id] = (n.info || {}).side || ''; });
  let sv = null, cl = null;
  if (typeof pick === 'number' && ids.includes(pick)) { if (sides[pick] === 'foreign') cl = pick; else sv = pick; }
  if (sv === null) sv = ids.find(id => id !== cl && sides[id] === 'iran') ?? ids.find(id => id !== cl && sides[id] !== 'foreign') ?? ids.find(id => id !== cl) ?? 0;
  if (cl === null) cl = ids.find(id => id !== sv && sides[id] === 'foreign') ?? ids.find(id => id !== sv && sides[id] !== 'iran') ?? ids.find(id => id !== sv) ?? -1;
  return [sv, cl];
}
// The New tunnel dialog: two servers, then an engine, a transport and the
// ports, each picked from cards; the central checks the plan before it makes
// anything. Sent as '' (the engine's own default) when the default is picked.
const NT_ENG = [
  ['frp', 'FRP', 'FRP over a GRE link. The default: the most transports, and free.', false],
  ['backhaul', 'Backhaul', 'Backhaul on its own, with no GRE. For when GRE is blocked between the two.', true],
  ['gre-backhaul', 'Backhaul + GRE', 'Backhaul carried over a GRE link.', true]];
const NT_TR = {
  frp: [['tcp', 'TCP', 'Plain TCP. The safe default.'], ['kcp', 'KCP', 'Over UDP. Better on a link that drops packets.'],
    ['quic', 'QUIC', 'Over UDP, encrypted, quick to connect.'], ['websocket', 'WebSocket', 'Looks like an ordinary web connection.'],
    ['wss', 'WSS', 'WebSocket inside TLS. For strict networks.']],
  backhaul: [['tcp', 'TCP', 'One connection for each user.'], ['tcpmux', 'TCP Mux', 'Many users on one connection. The default.'],
    ['udp', 'UDP', 'For UDP traffic.'], ['ws', 'WS', 'WebSocket, without TLS.'], ['wss', 'WSS', 'WebSocket inside TLS.'],
    ['wsmux', 'WS Mux', 'WebSocket, many users on one connection.'], ['wssmux', 'WSS Mux', 'WSS, many users on one connection.']]
};
NT_TR['gre-backhaul'] = NT_TR.backhaul;
const ntDefTransport = e => e === 'frp' ? 'tcp' : 'tcpmux';
const NT_PORTS = [443, 2083, 8443, 2053, 80];
let _ntf = { engine: 'frp', transport: 'tcp', checked: false };
function ntDirty() {
  _ntf.checked = false; _ntf.stale = [];
  const y = $('custModalYes'); if (y) y.textContent = tr('', 'Check');
  const p = $('ntPlan'); if (p) p.innerHTML = '';
}
function ntRenderEngines() {
  $('ntEng').innerHTML = NT_ENG.map(([id, name, desc, pro]) => `<button type="button" class="nt-card" role="radio" aria-checked="${id === _ntf.engine}" onclick="ntPickEngine('${id}')">
    <span class="nt-card-h"><b>${esc(name)}</b>${pro ? `<span class="badge info">Pro</span>` : ''}</span><small>${esc(tr('', desc))}</small></button>`).join('');
}
function ntRenderTransports() {
  const list = NT_TR[_ntf.engine], def = ntDefTransport(_ntf.engine);
  $('ntTr').innerHTML = list.map(([id, name, desc]) => `<button type="button" class="nt-card nt-card-s" role="radio" aria-checked="${id === _ntf.transport}" onclick="ntPickTransport('${id}')">
    <span class="nt-card-h"><b data-no-i18n>${esc(name)}</b>${id === def ? `<span class="badge">${esc(tr('', 'Default'))}</span>` : ''}</span><small>${esc(tr('', desc))}</small></button>`).join('');
}
function ntPickEngine(id) {
  if (id === _ntf.engine) return;
  _ntf.engine = id;
  _ntf.transport = ntDefTransport(id);
  ntRenderEngines(); ntRenderTransports();
  $('ntUdpWrap').classList.toggle('hidden', id === 'frp');
  $('ntPortsHint').textContent = id === 'frp' ? tr('', 'Single port numbers, separated by commas.') : tr('', 'Port numbers, ranges (8000-8010) and mappings (8080=80), separated by commas.');
  ntDirty();
}
function ntPickTransport(id) { _ntf.transport = id; ntRenderTransports(); ntDirty(); }
function ntPortChip(p) {
  const f = $('ntP');
  const have = f.value.split(/[\s,]+/).filter(Boolean);
  f.value = (have.includes(String(p)) ? have.filter(x => x !== String(p)) : have.concat(String(p))).join(', ');
  ntDirty();
}
function ntSwapEnds() {
  const s = $('ntS'), c = $('ntC'), v = s.value;
  if (![...c.options].some(o => o.value === v) || ![...s.options].some(o => o.value === c.value)) return;
  s.value = c.value; c.value = v;
  ntDirty();
}
function ntPlanHTML(q, d) {
  const row = (k, v) => `<div class="nt-prow"><span>${esc(k)}</span><b class="lm-num">${esc(v)}</b></div>`;
  const probs = (d.problems || []);
  return `<div class="nt-plan${probs.length ? ' bad' : ' good'}"><div class="nt-plan-h">${esc(probs.length ? tr('', 'This tunnel cannot be made yet') : tr('', 'Ready to make'))}</div>
    ${probs.length ? `<ul class="nt-probs">${probs.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
    ${row(tr('', 'Iran server'), ntName(q.server) + ' · ' + (d.server_role === 'iran' ? tr('', 'its first tunnel') : tr('', 'one more tunnel')))}
    ${row(tr('', 'Foreign server'), ntName(q.client) + ' · ' + (d.client_mode === 'join-hub' ? tr('', 'joins as one more Iran hub (Cluster, Pro)') : tr('', 'its first tunnel')))}
    ${(d.stale || []).length ? row(tr('', 'Removed first'), ntName(q.client) + ' · ' + tr('', 'its old end of a tunnel to this Iran server, whose end there was removed')) : ''}
    ${row(tr('', 'Control port'), String(d.frp_port || '—'))}${d.local_gre ? row('GRE', d.local_gre + ' ↔ ' + d.peer_gre) : ''}</div>`;
}
function openNodeTunnel(pick) {
  const [sv, cl] = ntPairFor(pick);
  _ntf = { engine: 'frp', transport: 'tcp', checked: false };
  const portChips = NT_PORTS.map(p => `<button type="button" onclick="ntPortChip(${p})">${p}</button>`).join('');
  const html = `<div class="nt-form">
    <div class="nt-ends">
      <div class="xr-field"><label class="qs-label" for="ntS">${esc(tr('', 'Iran server (users connect to it)'))}</label><select class="hashem-input" id="ntS" onchange="ntDirty()">${ntServerOpts(sv)}</select></div>
      <button type="button" class="nt-sw" onclick="ntSwapEnds()" aria-label="${esc(tr('', 'Swap the two servers'))}" title="${esc(tr('', 'Swap the two servers'))}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4 3 8l4 4M3 8h14M17 12l4 4-4 4M21 16H7"/></svg></button>
      <div class="xr-field"><label class="qs-label" for="ntC">${esc(tr('', 'Foreign server'))}</label><select class="hashem-input" id="ntC" onchange="ntDirty()">${ntServerOpts(cl)}</select></div>
    </div>
    <section class="nt-sec"><h4 id="ntEngL">${esc(tr('', 'Engine'))}</h4><div class="nt-cards" id="ntEng" role="radiogroup" aria-labelledby="ntEngL"></div></section>
    <section class="nt-sec"><h4 id="ntTrL">${esc(tr('', 'Transport'))}</h4><div class="nt-cards" id="ntTr" role="radiogroup" aria-labelledby="ntTrL"></div></section>
    <section class="nt-sec"><h4>${esc(tr('', 'Ports users connect to'))}</h4>
      <input class="hashem-input lm-num" id="ntP" dir="ltr" maxlength="300" placeholder="443, 2083" aria-label="${esc(tr('', 'Ports users connect to'))}" oninput="ntDirty()">
      <div class="lm-chips nt-chips">${portChips}</div><div class="qs-hint" id="ntPortsHint">${esc(tr('', 'Single port numbers, separated by commas.'))}</div></section>
    <details class="nt-adv"><summary>${esc(tr('', 'More options'))}</summary>
      <div class="xr-fields"><div class="xr-field"><label class="qs-label" for="ntF">${esc(tr('', 'Control port'))}</label><input class="hashem-input lm-num" id="ntF" type="number" min="1" max="65535" placeholder="${esc(tr('', 'automatic'))}" oninput="ntDirty()"></div></div>
      <label class="qs-hint hidden" id="ntUdpWrap"><input type="checkbox" id="ntU" onchange="ntDirty()"> ${esc(tr('', 'Also forward UDP (Backhaul)'))}</label></details>
    <div class="qs-hint">${esc(tr('', 'The Iran server\'s end is made first, then the foreign server\'s with its bundle. If the second fails, the first is removed again. Tunnels already running are not touched.'))}</div>
    <div id="ntPlan" aria-live="polite"></div></div>`;
  const req = () => ({ server: parseInt($('ntS').value, 10), client: parseInt($('ntC').value, 10), engine: _ntf.engine,
    transport: _ntf.transport === ntDefTransport(_ntf.engine) ? '' : _ntf.transport, ports: $('ntP').value.trim(), frp_port: parseInt($('ntF').value, 10) || 0,
    accept_udp: _ntf.engine !== 'frp' && $('ntU').checked });
  custModal(tr('', 'New tunnel between servers'), html, tr('', 'Check'), async () => {
    const q = req();
    if (q.server === q.client || !(q.client >= 0)) throw new Error(tr('', 'Pick two different servers.'));
    if (!q.ports) throw new Error(tr('', 'Enter at least one port users connect to.'));
    if (!_ntf.checked) {
      const d = await api('/api/nodes', Object.assign({ action: 'tunnel-plan' }, q));
      $('ntPlan').innerHTML = ntPlanHTML(q, d);
      if (!(d.problems || []).length) {
        _ntf.checked = true;
        _ntf.stale = (d.stale || []).map(u => u.hub);
        $('custModalYes').textContent = _ntf.stale.length ? tr('', 'Remove the old end and make the tunnel') : tr('', 'Make the tunnel');
      }
      return false;
    }
    await api('/api/nodes', Object.assign({ action: 'tunnel-create', remove_stale: _ntf.stale || [] }, q));
    toastOk(tr('', 'Making the tunnel'), ntName(q.server) + ' → ' + ntName(q.client));
    loadNodes();
  });
  ntRenderEngines(); ntRenderTransports();
}
