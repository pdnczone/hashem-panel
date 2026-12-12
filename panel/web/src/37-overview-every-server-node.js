// ---- the overview of every server (node_fleet.go) ----
let _nodeFleet = null;
async function nodeFleetLoad() {
  const card = $('nodeFleetCard');
  if (!card || !_nodes || _nodes.role !== 'central') { if (card) card.hidden = true; return; }
  card.hidden = false;
  // a GET: refreshed every 30 s, and reads write no audit line
  try { _nodeFleet = await api('/api/nodes?view=fleet'); } catch (e) {
    // keep what was read last: the map keeps its places, the error is shown
    _nodeFleet = Object.assign({ servers: [], totals: {} }, _nodeFleet || {}, { errors: [e.message] });
  }
  nodeFleetRender();
  nodeMapRender();
}
function nodeFleetRender() {
  const body = $('nodeFleetBody'), f = _nodeFleet;
  if (!body || !f) return;
  const t = f.totals || {};
  const pct = v => (typeof v === 'number' && v >= 0) ? v.toFixed(0) + '%' : '—';
  const sum = `<div class="cs-sum">${[
    [String(f.online || 0) + ' / ' + String((f.servers || []).length), tr('', 'Servers online')],
    [fmtRate(Number(t.speed) || 0), tr('', 'Throughput (both ways)')],
    [fmtBytes(Number(t.total) || 0), tr('', 'Total transferred')],
  ].map(([v, k]) => `<div><b class="lm-num">${esc(v)}</b><span>${esc(k)}</span></div>`).join('')}</div>`;
  const rows = (f.servers || []).map(s => {
    const st = !s.online ? ['err', tr('', 'Offline')] : s.held ? ['warn', tr('', 'not approved')] : s.error ? ['err', tr('', 'Not read')]
      : !s.role ? ['info', tr('', 'Not set up')] : s.health === 'healthy' ? ['ok', tr('', 'Healthy')] : s.health === 'degraded' ? ['warn', tr('', 'Degraded')] : s.health === 'down' ? ['err', tr('', 'Down')] : ['info', s.role ? String(s.health || '—') : tr('', 'Not set up')];
    const tr0 = s.traffic || {};
    return `<div class="lm-row${s.online ? '' : ' cut'}"><div class="lm-head"><div class="lm-name"><b>${esc(s.id === 0 ? ntName(0) : s.name)}</b>
      <small class="lm-num">${esc([s.public || '', s.role || '', s.version ? displayVer(s.version) : ''].filter(Boolean).join(' · '))}</small></div>
      <span class="badge ${st[0]}">${esc(st[1])}</span></div>
      ${s.error ? `<div class="xr-err">${esc(s.error)}</div>` : ''}
      <div class="qs-hint lm-num">${esc(tr('', 'Tunnels'))} ${Number(s.tunnels || 0)} · ↓ ${esc(fmtRate(Number(tr0.speed_down) || 0))} ↑ ${esc(fmtRate(Number(tr0.speed_up) || 0))}
        · CPU ${esc(pct(s.cpu_pct))} · RAM ${esc(pct(s.mem_pct))} · ${esc(tr('', 'Disk'))} ${esc(pct(s.disk_pct))}${s.license_ok ? '' : ' · ' + esc(tr('', 'No license'))}${s.online && !s.counted && s.traffic ? ' · ' + esc(s.partial ? tr('', 'counted at its Iran server; its other tunnels are not in the totals') : tr('', 'its traffic is counted at its Iran server')) : ''}</div>
      ${s.id && s.online && !s.held ? `<div class="lm-acts"><button type="button" class="hashem-btn hashem-btn-ghost u-btn-30" onclick="openNodeHere(${Number(s.id)})">${esc(tr('', 'Open'))}</button></div>` : ''}
    </div>`;
  }).join('');
  const errs = (f.errors || []).length ? `<div class="qs-hint">${esc(tr('', 'Not read'))}: ${esc(f.errors.join(' · '))}</div>` : '';
  body.innerHTML = sum + `<div class="lm-list">${rows}</div>` + errs;
}
function nodeFleetUpdateOpen() {
  const nodes = ((_nodes && _nodes.nodes) || []).filter(n => n.online && !n.held);
  if (!nodes.length) { toastErr(tr('', 'Failed'), tr('', 'No node is online.')); return; }
  const html = `<div class="qs-hint">${esc(tr('', 'The chosen nodes are updated one at a time, each waited for until it is back on its new version. The first failure stops the rest. Update this server (the central) on its own Update page.'))}</div>
    <div class="lm-list">${nodes.map(n => `<label class="lm-row"><input type="checkbox" class="fu-pick" value="${Number(n.id)}" checked> <b>${esc(n.name)}</b>
      <small class="lm-num">${esc(displayVer((n.info && n.info.version) || n.link_version || ''))}</small></label>`).join('')}</div>`;
  custModal(tr('', 'Update nodes'), html, tr('', 'Update'), async () => {
    const ids = [...document.querySelectorAll('.fu-pick')].filter(x => x.checked).map(x => Number(x.value));
    if (!ids.length) throw new Error(tr('', 'Pick at least one node.'));
    await api('/api/nodes', { action: 'fleet-update', ids });
    toastOk(tr('', 'Updating the nodes'), tr('', 'Follow it under Tunnels between servers.'));
    loadNodes();
  });
}
async function nodeFleetBackupsOpen() {
  let d;
  try { d = await api('/api/nodes', { action: 'fleet-backups' }); } catch (e) { toastErr(tr('', 'Failed'), e.message); return; }
  const nodes = ((_nodes && _nodes.nodes) || []).filter(n => n.online && !n.held);
  const name = id => (nodeFind(id) || {}).name || ('#' + id);
  const list = (d.backups || []).map(b => `<div class="lm-row"><div class="lm-head"><div class="lm-name"><b>${esc(name(b.node))}</b>
      <small class="lm-num">${esc(b.name)} · ${esc(fmtBytes(b.size))} · ${esc(nodeAgo(b.time))}</small></div>
      <button type="button" class="hashem-btn hashem-btn-ghost u-btn-30" onclick="download(${jsArg('/api/nodes/backup?node=' + Number(b.node) + '&f=' + encodeURIComponent(b.name))})">${esc(tr('', 'Download'))}</button></div></div>`).join('');
  const now = nodes.map(n => `<button type="button" class="hashem-btn hashem-btn-secondary u-btn-30" onclick="nodeFleetBackupNow(${Number(n.id)})">${esc(n.name)}</button>`).join(' ');
  custModal(tr('', 'Node backups'), `<div class="qs-hint">${esc(tr('', 'This panel keeps a copy of each node\'s newest backup (made and encrypted by that node\'s Watchdog, with its own key) for {n} days. It checks every 6 hours.').replace('{n}', d.keep_days || 14))}</div>
    <div class="lm-list">${list || `<div class="qs-hint">${esc(tr('', 'No backups yet.'))}</div>`}</div>
    ${now ? `<div class="qs-hint u-mt-8">${esc(tr('', 'Copy the newest backup now'))}:</div><div class="lm-acts">${now}</div>` : ''}`);
}
async function nodeFleetBackupNow(id) {
  try {
    const r = await api('/api/nodes', { action: 'fleet-backup-now', id });
    toastOk(r.name ? tr('', 'Backup copied') : tr('', 'Nothing new'), r.name || tr('', 'The newest backup is kept already, or the node makes none (its Watchdog, Pro).'));
    nodeFleetBackupsOpen();
  } catch (e) { toastErr(tr('', 'Failed'), e.message); }
}
async function nodeFleetCustomersOpen() {
  let d;
  try { d = await api('/api/nodes', { action: 'fleet-customers' }); } catch (e) { toastErr(tr('', 'Failed'), e.message); return; }
  const name = id => id === 0 ? tr('', 'This server (the central)') : ((nodeFind(id) || {}).name || ('#' + id));
  const rows = (d.customers || []).map(c => {
    const st = c.cut ? ['err', c.cut === 'expired' ? tr('', 'Expired') : c.cut === 'quota' ? tr('', 'Volume used up') : tr('', 'Cut')] : ['ok', tr('', 'Running')];
    return `<div class="lm-row"><div class="lm-head"><div class="lm-name"><b>${esc(c.name)}</b>
      <small class="lm-num">${esc(name(c.server))} · ${esc(fmtBytes((c.used_rx || 0) + (c.used_tx || 0)))}${c.quota_gb ? ' / ' + esc(String(c.quota_gb)) + ' GB' : ''}${c.expires_at ? ' · ' + esc(tr('', 'until')) + ' ' + esc(custDate(c.expires_at)) : ''}</small></div>
      <span class="badge ${st[0]}">${esc(st[1])}</span></div>
      <div class="lm-acts"><button type="button" class="hashem-btn hashem-btn-ghost u-btn-30" onclick="${c.server ? `custModalClose(); openNodeHere(${Number(c.server)}, 'customers')` : `custModalClose(); goTab('customers')`}">${esc(tr('', 'Open'))}</button></div></div>`;
  }).join('');
  custModal(tr('', 'Customers of every server'), `<div class="lm-list">${rows || `<div class="qs-hint">${esc(tr('', 'No customers on these servers.'))}</div>`}</div>
    ${(d.errors || []).length ? `<div class="qs-hint">${esc(tr('', 'Not read'))}: ${esc(d.errors.join(' · '))}</div>` : ''}`);
}
function custModalClose() { const ov = $('custModal'); if (ov) modalHide(ov); }
const displayVer = v => String(v || '').replace(/^v?/, 'v');

