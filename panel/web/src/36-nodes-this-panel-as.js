// ---- Nodes: this panel as the central of other servers (node*.go) ----
let _nodes = null, nodesTimer = null;
const _nodeJobOpen = {}; // SSH job logs the user opened or closed: kept across the 5 s refresh
const nodeAgo = sec => {
  if (!sec) return '—';
  const d = Math.max(0, Math.round(Date.now() / 1000 - sec));
  if (d < 60) return tr('', 'just now');
  if (d < 3600) return Math.round(d / 60) + ' ' + tr('', 'min ago');
  if (d < 86400) return Math.round(d / 3600) + ' ' + tr('', 'h ago');
  return Math.round(d / 86400) + ' ' + tr('', 'days ago');
};
const nodePct = v => (typeof v === 'number' && v >= 0) ? v.toFixed(0) + '%' : '—';
function nodeRow(n) {
  const i = n.info || {}, lic = i.license || {}, core = i.kind === 'core';
  const side = i.side === 'iran' ? tr('', 'Iran') : i.side === 'foreign' ? tr('', 'Foreign') : tr('', 'Not set up');
  const state = n.online ? ['ok', tr('', 'Online')] : ['err', tr('', 'Offline')];
  const licTxt = lic.active ? ('Pro' + (lic.expires ? ' · ' + tr('', 'until') + ' ' + custDate(lic.expires) : '')) : tr('', 'No license');
  const kv = (k, v) => `<div class="lm-box"><div class="lm-k"><span>${esc(k)}</span><b class="lm-num">${esc(v)}</b></div></div>`;
  return `<div class="lm-row${n.online ? '' : ' cut'}" id="node-${n.id}">
    <div class="lm-head"><div class="lm-name"><b>${esc(n.name)}</b><small class="lm-num">${esc([i.public_ip || n.addr || '', i.hostname || ''].filter(Boolean).join(' · '))}</small></div>
      <span class="u-flex-center-gap8"><span class="badge info" title="${esc(core ? tr('', 'Node core: no web panel on this server; this panel manages it') : tr('', 'This server has its own web panel too'))}">${esc(core ? tr('', 'Core only') : tr('', 'With panel'))}</span><span class="badge ${state[0]}">${esc(state[1])}</span></span></div>
    <div class="lm-grid">
      ${kv(tr('', 'Side'), side)}${kv(tr('', 'Tunnels'), String(i.tunnels ?? '—'))}${kv(tr('', 'Version'), i.version || n.link_version || '—')}
      ${kv('CPU · RAM · ' + tr('', 'Disk'), [nodePct(i.cpu_pct), nodePct(i.mem_pct), nodePct(i.disk_pct)].join(' · '))}
      ${kv(tr('', 'License'), licTxt)}${kv(n.online ? tr('', 'Connected') : tr('', 'Last seen'), nodeAgo(n.online ? n.since : n.last_seen))}
    </div>
    <div class="qs-hint lm-num">${esc(tr('', 'Key'))} ${esc(n.key_fp)}${i.machine_hash ? ' · ' + esc(tr('', 'Machine ID')) + ' ' + esc(i.machine_hash) : ''}</div>
    ${n.held ? `<div class="warnbox u-mt-8">${esc(tr('', 'Joined by the move to nodes. Check it is your server (its address and machine ID); this panel\'s license is copied to it only after you approve it.'))}</div>` : ''}
    <div class="lm-acts">
      ${n.held ? `<button type="button" class="hashem-btn hashem-btn-primary u-btn-30" onclick="nodeApprove(${Number(n.id)})">${esc(tr('', 'Approve'))}</button>` : ''}
      ${n.online && !n.held ? `<button type="button" class="hashem-btn hashem-btn-secondary u-btn-30" onclick="openNodeHere(${Number(n.id)})">${esc(tr('', 'Open'))}</button>` : ''}
      <button type="button" class="hashem-btn hashem-btn-ghost u-btn-30" onclick="openNodeRename(${n.id})">${esc(tr('', 'Rename'))}</button>
      ${n.online && !n.held ? `<button type="button" class="hashem-btn hashem-btn-ghost u-btn-30" onclick="nodeKind(${Number(n.id)}, ${core ? "'panel'" : "'core'"})">${esc(core ? tr('', 'Install its panel') : tr('', 'Make it a core'))}</button>` : ''}
      <button type="button" class="hashem-btn hashem-btn-ghost u-btn-30 u-c-er" onclick="nodeRemove(${n.id})">${esc(tr('', 'Remove'))}</button>
    </div></div>`;
}
function nodeJobRow(j) {
  const st = j.state === 'done' ? ['ok', tr('', 'Joined')] : j.state === 'failed' ? ['err', tr('', 'Failed')] : ['info', tr('', 'Working…')];
  const open = j.id in _nodeJobOpen ? _nodeJobOpen[j.id] : j.state === 'failed';
  return `<details class="lm-row" data-job="${j.id}"${open ? ' open' : ''} ontoggle="_nodeJobOpen[${j.id}] = this.open"><summary class="lm-head"><div class="lm-name"><b>${esc(j.name || j.host)}</b><small class="lm-num">SSH ${esc(j.host)}</small></div>
    <span class="badge ${st[0]}">${esc(st[1])}</span></summary><pre class="cs-code">${esc(j.log || '')}</pre></details>`;
}
// The Setup page's first suggestion: add the other server as a node, then
// make the tunnel between the two from here (node_tunnel.go).
function setupNodeRender(d) {
  const card = $('setupNodeCard'), body = $('setupNodeBody'), note = $('setupManualNote');
  if (!card || !body) return;
  card.hidden = NV || d.role === 'node';
  if (note) note.hidden = card.hidden;
  if (card.hidden) return;
  const nodes = d.nodes || [], on = nodes.filter(n => n.online && !n.held).length;
  const step = (n, title, sub, btns) => `<div class="qs-step"><span class="qs-num">${n}</span><div class="qs-body"><label class="qs-label">${esc(title)}</label>
    <div class="qs-hint">${esc(sub)}</div><div class="lm-acts u-mt-8">${btns}</div></div></div>`;
  body.innerHTML = step(1, tr('', 'Add your other server'), nodes.length ? tr('', 'Servers added') + ': ' + nodes.length + ' · ' + tr('', 'Online') + ': ' + on : tr('', 'Run one line on it, or let this panel log in with SSH and do it.'),
    `<button type="button" class="hashem-btn hashem-btn-primary u-btn-30" onclick="openNodeInvite()">${esc(tr('', 'Add a server'))}</button>
     <button type="button" class="hashem-btn hashem-btn-secondary u-btn-30" onclick="openNodeSSH()">${esc(tr('', 'Add with SSH'))}</button>`) +
    step(2, tr('', 'Make the tunnel between them'), on ? tr('', 'Pick the Iran server, the foreign server, the engine and the ports.') : tr('', 'Add a server first: it shows up here when it joins.'),
    `<button type="button" class="hashem-btn hashem-btn-primary u-btn-30" ${on ? '' : 'disabled'} onclick="openNodeTunnel()">${esc(tr('', 'New tunnel'))}</button>
     <button type="button" class="hashem-btn hashem-btn-ghost u-btn-30" onclick="goTab('nodes')">${esc(tr('', 'Open the Nodes page'))}</button>`);
}
function renderNodes(d) {
  _nodes = d;
  setupNodeRender(d);
  nodeMapRender();
  renderNodeTunnels(d);
  const acts = $('nodeActs'), body = $('nodeBody'), err = $('nodeErr');
  if (err) { err.textContent = d.error || ''; err.classList.toggle('hidden', !d.error); }
  if (!body) return;
  if (d.role === 'node') {
    const c = d.central || {};
    if (acts) acts.innerHTML = `<button type="button" class="hashem-btn hashem-btn-ghost u-btn-30 u-c-er" onclick="nodeLeave()">${esc(tr('', 'Leave the central'))}</button>`;
    const st = c.connected ? ['ok', tr('', 'Connected')] : ['err', tr('', 'Not connected')];
    body.innerHTML = `<div class="lm-row"><div class="lm-head"><div class="lm-name"><b>${esc(tr('', 'This server is a node'))}</b><small class="lm-num">${esc(c.url || '')}</small></div>
      <span class="badge ${st[0]}">${esc(st[1])}</span></div>
      <div class="qs-hint">${esc(tr('', 'Its central manages it; this panel still works for anything you want to do by hand here.'))}</div>
      <div class="qs-hint lm-num">${esc(tr('', 'Node'))} ${esc(String(c.id))} (${esc(c.name || '')}) · ${esc(tr('', 'Central key'))} ${esc(c.key_fp || '')}${c.connected ? ' · ' + esc(tr('', 'Connected')) + ' ' + esc(nodeAgo(c.since)) : ''}</div>
      ${c.refused ? `<div class="warnbox u-mt-8">${esc(tr('', 'The central does not know this node any more (it was removed, or its list was lost). Join again with a new code, or leave.'))}</div>` : ''}
      ${!c.connected && c.last_error ? `<div class="xr-err u-mt-8">${esc(c.last_error)}</div>` : ''}</div>`;
    return;
  }
  if (acts) acts.innerHTML = (d.role === 'central' && (d.invites || []).length ? `<button type="button" class="hashem-btn hashem-btn-ghost u-btn-30" onclick="nodeCancelInvites()">${esc(tr('', 'Cancel open codes'))} (${(d.invites || []).length})</button>` : '') +
    (d.role !== 'central' ? `<button type="button" class="hashem-btn hashem-btn-ghost u-btn-30" onclick="openNodeJoin()">${esc(tr('', 'Join a central'))}</button>` : '') +
    (d.role === 'central' && !(d.nodes || []).length ? `<button type="button" class="hashem-btn hashem-btn-ghost u-btn-30" onclick="nodeLeave()">${esc(tr('', 'Stop being a central'))}</button>` : '') +
    `<button type="button" class="hashem-btn hashem-btn-secondary u-btn-30" onclick="openNodeSSH()">${esc(tr('', 'Add with SSH'))}</button>
     <button type="button" class="hashem-btn hashem-btn-primary u-btn-30" onclick="openNodeInvite()">${esc(tr('', 'Add a server'))}</button>`;
  const nodes = d.nodes || [], jobs = (d.jobs || []).filter(j => j.state !== 'done' || Date.now() / 1000 - (j.ended || 0) < 600);
  const mig = migrateCard(d.migrate, false);
  if (!nodes.length && !jobs.length) {
    body.innerHTML = mig + `<div class="cs-empty"><b>${esc(tr('', 'No nodes yet'))}</b><p class="qs-hint">${esc(tr('', 'Add a server: run the line this panel gives on it, or let this panel log in with SSH and do it. Tunnels already running are not touched.'))}</p>
      <button type="button" class="hashem-btn hashem-btn-primary" onclick="openNodeInvite()">${esc(tr('', 'Add a server'))}</button></div>`;
    return;
  }
  const on = nodes.filter(n => n.online).length;
  body.innerHTML = mig + `<div class="cs-sum">${[[String(nodes.length), tr('', 'Nodes')], [String(on), tr('', 'Online')], [String(nodes.length - on), tr('', 'Offline')]]
    .map(([v, k]) => `<div><b class="lm-num">${esc(v)}</b><span>${esc(k)}</span></div>`).join('')}</div>
    <div class="lm-list">${jobs.map(nodeJobRow).join('')}${nodes.map(nodeRow).join('')}</div>`;
}
async function loadNodes() {
  try {
    const d = await api('/api/nodes');
    renderNodes(d);
    _nodePickList = (d.role === 'central' && d.nodes) || [];
    nodePickRender();
  } catch (e) { reportErr('nodes', e); }
}
(function initNodes() {
  let ticks = 0;
  if (!nodesTimer) nodesTimer = setInterval(() => {
    const t = $('tab-nodes');
    if (!(t && !t.hidden && !document.hidden && !($('custModal') && !$('custModal').hidden))) return;
    loadNodes();
    // every 30 s the servers' health and traffic and the tunnels' state again,
    // for the map, All servers and Tunnels between servers
    if (++ticks % 6 === 0 && _nodes && _nodes.role === 'central') { nodeFleetLoad(); loadNodeTunnels(); }
  }, 5000);
})();
const nodeFind = id => ((_nodes && _nodes.nodes) || []).find(n => n.id === id);
function nodeAddrField() {
  return `<div class="xr-field"><label class="qs-label" for="ndUrl">${esc(tr('', 'Address nodes dial'))}</label>
    <input class="hashem-input lm-num" id="ndUrl" dir="ltr" maxlength="200" placeholder="http://IP:PORT" value="${esc((_nodes && _nodes.default_url) || '')}">
    <div class="qs-hint">${esc(tr('', 'This panel\'s public IP and port. Use another address (a domain, or the GRE address) if nodes reach this server another way.'))}</div></div>`;
}
// a new server gets the node core; the web panel only when asked for
function nodePanelField() {
  return `<div class="xr-field"><label class="xr-check"><input type="checkbox" id="ndPanel"> ${esc(tr('', 'Install the web panel on it too'))}</label>
    <div class="qs-hint">${esc(tr('', 'Off: the server gets only the node core, with no web panel of its own, and this panel manages all of it. A server that already has the panel keeps it.'))}</div></div>`;
}
async function nodeKind(id, kind) {
  const n = nodeFind(id);
  if (!n) return;
  const core = kind === 'core';
  if (!await entConfirm(core ? tr('', 'Make this node a core?') : tr('', 'Install the web panel on this node?'),
    core ? tr('', 'Its own web panel is removed: no page, login or terminal on that server, and this panel manages all of it. Its tunnels are not touched. It restarts and is back in a few seconds.')
      : tr('', 'The server gets its own web panel next to the core. Its tunnels are not touched. Run hashem on it to see the address and set the password.'),
    core ? tr('', 'Make it a core') : tr('', 'Install its panel'))) return;
  try {
    const r = await api('/api/nodes', { action: 'kind', id, kind });
    toastOk(n.name, r.detail || '');
    setTimeout(loadNodes, 4000);
  } catch (e) { toastErr(tr('', 'Failed'), e.message); }
}
function openNodeInvite() {
  const html = `<div class="xr-field"><label class="qs-label" for="ndName">${esc(tr('', 'Name'))}</label><input class="hashem-input" id="ndName" maxlength="40" placeholder="${esc(tr('', 'e.g. Germany 1'))}"></div>${nodeAddrField()}${nodePanelField()}`;
  custModal(tr('', 'Add a server'), html, tr('', 'Make the line'), async () => {
    const r = await api('/api/nodes', { action: 'invite', name: $('ndName').value, url: $('ndUrl').value, panel: $('ndPanel').checked });
    const box = (id, label, v) => `<div class="cs-srv"><div class="cs-srv-h"><b>${esc(label)}</b>
      <button type="button" class="hashem-btn hashem-btn-secondary u-btn-30" onclick="copyTextSafe($('${id}').textContent, ${jsArg(tr('', 'Copied'))}, ${jsArg(label)})">${esc(tr('', 'Copy'))}</button></div>
      <pre class="cs-code" id="${id}">${esc(v)}</pre></div>`;
    custModal(tr('', 'Run this on the new server'), `<div class="qs-hint">${esc(tr('', 'Run one of these as root on the server. The code works once, for 30 minutes. The server shows up here when it joins.'))}</div>
      <div class="cs-srvs">${box('ndCmdI', tr('', 'Any server (installs or updates Hashem, then joins)'), r.install_command)}${box('ndCmd', tr('', 'A server that already has this Hashem version or newer'), r.command)}</div>`);
    loadNodes();
    return false;
  });
}
function openNodeSSH() {
  const html = `<div class="xr-fields">
      <div class="xr-field"><label class="qs-label" for="nsHost">${esc(tr('', 'Server IP'))}</label><input class="hashem-input lm-num" id="nsHost" dir="ltr" maxlength="253"></div>
      <div class="xr-field"><label class="qs-label" for="nsPort">${esc(tr('', 'SSH port'))}</label><input class="hashem-input lm-num" id="nsPort" type="number" min="1" max="65535" value="22"></div>
      <div class="xr-field"><label class="qs-label" for="nsUser">${esc(tr('', 'User'))}</label><input class="hashem-input lm-num" id="nsUser" dir="ltr" value="root" maxlength="32"></div>
    </div>
    <div class="xr-field"><label class="qs-label" for="nsPass">${esc(tr('', 'Password'))}</label><input class="hashem-input" id="nsPass" type="password" autocomplete="off" dir="ltr"></div>
    <div class="xr-field"><label class="qs-label" for="nsKey">${esc(tr('', 'Or a private key'))}</label><textarea class="hashem-input lm-num" id="nsKey" rows="3" dir="ltr" placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"></textarea></div>
    <div class="xr-field"><label class="qs-label" for="ndName">${esc(tr('', 'Name'))}</label><input class="hashem-input" id="ndName" maxlength="40"></div>
    ${nodeAddrField()}${nodePanelField()}
    <div class="qs-hint">${esc(tr('', 'This panel logs in once, installs or updates Hashem there and joins it. The password or key is not saved.'))}</div>`;
  const req = () => ({ action: 'ssh', host: $('nsHost').value, port: parseInt($('nsPort').value, 10) || 22, user: $('nsUser').value,
    password: $('nsPass').value, ssh_key: $('nsKey').value, name: $('ndName').value, url: $('ndUrl').value, panel: $('ndPanel').checked });
  custModal(tr('', 'Add with SSH'), html, tr('', 'Connect'), async () => {
    const body = req();
    if (!body.password && !body.ssh_key) throw new Error(tr('', 'Give the SSH password or a private key.'));
    // the first call only reads the host key: no password or key in it
    const r = await api('/api/nodes', Object.assign({}, body, { password: '', ssh_key: '' }));
    if (!r.host_key) return;
    // the server's host key, before any secret is sent: the user confirms it
    custModal(tr('', 'Is this the right server?'), `<div class="qs-hint">${esc(tr('', 'The server at {h} has this SSH host key. If you are not sure, compare it with: ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub on the server.').replace('{h}', body.host))}</div>
      <pre class="cs-code">${esc(r.host_key)}</pre>`, tr('', 'Yes, add it'), async () => {
      await api('/api/nodes', Object.assign(body, { host_key: r.host_key }));
      toastOk(tr('', 'Adding the server'), body.host);
      loadNodes();
    });
    return false;
  });
}
function openNodeJoin() {
  const html = `<div class="xr-field"><label class="qs-label" for="njCode">${esc(tr('', 'Join code'))}</label><input class="hashem-input lm-num" id="njCode" dir="ltr" placeholder="hn1.…"></div>
    <div class="xr-field"><label class="qs-label" for="ndName">${esc(tr('', 'Name'))}</label><input class="hashem-input" id="ndName" maxlength="40"></div>
    <div class="qs-hint">${esc(tr('', 'Make this server a node of another panel: on the central, Nodes → Add a server gives the code. Tunnels are not touched.'))}</div>`;
  custModal(tr('', 'Join a central'), html, tr('', 'Join'), async () => {
    renderNodes(await api('/api/nodes', { action: 'join', code: $('njCode').value.replace(/^.*\b(hn1\.[A-Za-z0-9_-]+).*$/s, '$1'), name: $('ndName').value }));
    toastOk(tr('', 'Joined'), '');
  });
}
function openNodeRename(id) {
  const n = nodeFind(id);
  if (!n) return;
  custModal(tr('', 'Rename'), `<div class="xr-field"><label class="qs-label" for="ndName">${esc(tr('', 'Name'))}</label><input class="hashem-input" id="ndName" maxlength="40" value="${esc(n.name)}"></div>`,
    tr('', 'Save'), async () => { renderNodes(await api('/api/nodes', { action: 'rename', id, name: $('ndName').value })); });
}
async function nodeRemove(id) {
  const n = nodeFind(id);
  if (!n) return;
  const body = (n.info || {}).kind === 'core'
    ? tr('', 'The central forgets it. It is a node core with no web panel: after this, only SSH reaches it (hashem panel install gives it a panel). Its tunnels keep running.')
    : tr('', 'The central forgets it and it becomes a standalone panel again. Its tunnels keep running.');
  if (!await entConfirm(tr('', 'Remove this node?'), body, tr('', 'Remove'))) return;
  try { renderNodes(await api('/api/nodes', { action: 'remove', id })); toastOk(tr('', 'Node removed'), n.name); } catch (e) { toastErr(tr('', 'Failed'), e.message); }
}
async function nodeLeave() {
  const node = _nodes && _nodes.role === 'node';
  if (!await entConfirm(node ? tr('', 'Leave the central?') : tr('', 'Stop being a central?'),
    node ? tr('', 'The central stops managing this server. Its tunnels keep running and this panel works as before.') : tr('', 'This panel becomes a standalone panel again.'), tr('', 'Leave'))) return;
  try { renderNodes(await api('/api/nodes', { action: 'leave' })); } catch (e) { toastErr(tr('', 'Failed'), e.message); }
}
async function nodeApprove(id) {
  try { renderNodes(await api('/api/nodes', { action: 'approve', id })); } catch (e) { toastErr(tr('', 'Failed'), e.message); }
}
async function nodeCancelInvites() {
  try { renderNodes(await api('/api/nodes', { action: 'cancel-invites' })); } catch (e) { toastErr(tr('', 'Failed'), e.message); }
}

// ---- moving an existing install to nodes (node_migrate.go) ----
function migrateCard(m, compact) {
  if (!m) return '';
  const peers = m.peers || [];
  const list = `<ul class="qs-hint">${peers.map(p => `<li><b>${esc(p.name)}</b> <span class="lm-num">${esc(p.ip || '')}</span> · ${p.joined
    ? esc(tr('', 'joined'))
    : p.ever ? esc(tr('', 'joined once and was removed: add it with Add a server'))
    : esc(m.open ? tr('', 'waiting: it joins by itself once it runs this version (hashem update on it; if it was updated more than 14 days ago, hashem node move on it)') : tr('', 'not joined'))}</li>`).join('')}</ul>`;
  const left = peers.filter(p => !p.ever).length;
  if (m.open) {
    return `<div class="lm-row"><div class="lm-head"><div class="lm-name"><b>${esc(tr('', 'Moving your foreign servers here'))}</b>
      <small>${esc(tr('', 'Each one joins by itself, proven by its tunnel token. Tunnels are not touched. The move closes by itself after 7 days or when all have joined.'))}</small></div>
      <button type="button" class="hashem-btn hashem-btn-ghost u-btn-30" onclick="migrateDo('migrate-stop')">${esc(tr('', 'Stop'))}</button></div>${list}</div>`;
  }
  if (!m.offer) {
    return compact || !left ? '' : `<div class="lm-row"><div class="lm-head"><div class="lm-name"><b>${esc(tr('', 'Move your foreign servers here'))}</b>
      <small>${esc(tr('', '{n} foreign servers have a tunnel with this panel and have not joined.').replace('{n}', left))}</small></div>
      <button type="button" class="hashem-btn hashem-btn-secondary u-btn-30" onclick="migrateDo('migrate-start')">${esc(tr('', 'Move them'))}</button></div></div>`;
  }
  return `<div class="tunnel-card u-mb-20" role="region"><div class="tc-header"><p class="tc-title">${esc(tr('', 'Manage all your servers from this panel?'))}</p></div>
    <div class="qs-hint">${esc(tr('', 'This panel becomes the central. Your foreign servers join it by themselves once they run this version; their tunnel token proves who they are. Running tunnels are not touched, and every server keeps its own panel.'))}</div>
    ${list}
    <div class="lm-acts"><button type="button" class="hashem-btn hashem-btn-primary u-btn-30" onclick="migrateDo('migrate-start')">${esc(tr('', 'Yes, move to nodes'))}</button>
    <button type="button" class="hashem-btn hashem-btn-ghost u-btn-30" onclick="migrateDo('migrate-later')">${esc(tr('', 'Not now'))}</button>
    <button type="button" class="hashem-btn hashem-btn-ghost u-btn-30" onclick="migrateDo('migrate-never')">${esc(tr('', 'Don\'t ask again'))}</button></div></div>`;
}
async function migrateDo(action) {
  try {
    const d = await api('/api/nodes', { action });
    renderNodes(d);
    migrateBanner(d);
    if (action === 'migrate-start') { toastOk(tr('', 'This panel is now the central'), tr('', 'Your foreign servers join as they update.')); goTab('nodes'); }
  } catch (e) { toastErr(tr('', 'Failed'), e.message); }
}
function migrateBanner(d) {
  const b = $('migrateBanner');
  if (!b) return;
  const m = d && d.migrate;
  b.hidden = !(m && m.offer);
  b.innerHTML = b.hidden ? '' : migrateCard(m, true);
}
async function migrateBannerLoad() {
  if (NV) return;
  try {
    const r = await fetch(BASE + '/api/nodes', { cache: 'no-store' });
    if (r.ok) migrateBanner(await r.json());
  } catch (_) { /* offline */ }
}

