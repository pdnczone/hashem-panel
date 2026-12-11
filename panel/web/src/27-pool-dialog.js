// ---- pool dialog ----

function clPoolOpen(port, proto) {
  const d = _clusterData || {};
  const links = (d.links || []).filter(l => !l.g6);
  const p = port != null ? clPoolFind(port, proto) : null;
  _clPoolEdit = p ? { port: p.port, proto: p.proto } : null;
  $('clPoolTitle').textContent = tr('', p ? 'Edit Pool' : 'New Pool');
  $('clPoolPort').value = p ? p.port : '';
  $('clPoolPortHelp').classList.toggle('hidden', !!p);
  $('clPoolProto').value = p ? p.proto : 'both';
  $('clPoolName').value = p ? (p.name || '') : '';
  $('clPoolMode').value = p ? p.mode : 'failover';
  $('clPoolCheck').value = p ? (p.check || '') : '';
  $('clPoolCheckEvery').value = p && p.check_every ? p.check_every : 3;
  $('clPoolFailback').value = p && p.no_failback ? 'manual' : 'auto';
  const byLink = new Map((p ? p.members : []).map(m => [m.link, m]));
  $('clPoolMembers').innerHTML = links.length ? links.map((l, i) => clPoolMemberRow(l, byLink.get(l.id) || { link: l.id, weight: 1, priority: i }, byLink.has(l.id))).join('')
    : `<div class="ent-empty">${esc(tr('', 'No tunnels on this server yet: add the foreign servers in Setup first.'))}</div>`;
  clPoolModeHelp();
  modalShow($('clPoolModal'), clPoolClose);
  setTimeout(() => $('clPoolPort').focus(), 30);
}

function clPoolClose() { modalHide($('clPoolModal')); }

// One tunnel in the pool dialog: in or out, and its settings when in.
function clPoolMemberRow(l, m, on) {
  const num = (k, label, v, min, max, ph) => `<label class="cl-pm-f"><span>${esc(tr('', label))}</span><input class="hashem-input cl-num" type="number" min="${min}" max="${max}" data-k="${k}" value="${v === undefined || v === null ? '' : v}" placeholder="${esc(tr('', ph || ''))}"></label>`;
  return `<div class="cl-pm" data-link="${l.id}">
    <label class="u-check-row"><input type="checkbox" class="cl-pm-on" value="${l.id}" ${on ? 'checked' : ''} onchange="this.closest('.cl-pm').querySelector('.cl-pm-opts').hidden=!this.checked">
      <b>${esc(l.name)}</b> <span class="u-mono u-c-mu">${esc(l.remote || '')} · ${esc((l.ports || []).join(', ') || '—')}</span></label>
    <div class="cl-pm-opts" ${on ? '' : 'hidden'}>
      ${num('weight', 'Weight', m.weight || 1, 1, 100)}
      ${num('priority', 'Priority', m.priority || 0, 0, 1000)}
      ${num('port', 'Port', m.port || '', 1, 65535, 'same')}
      ${num('max_conn', 'Max connections', m.max_conn || '', 0, 1000000, 'no limit')}
      <label class="u-check-row cl-pm-f"><input type="checkbox" data-k="backup" ${m.backup ? 'checked' : ''}> ${esc(tr('', 'Standby'))}</label>
    </div></div>`;
}

// A new pool picks the tunnels that already serve its port.
function clPoolPortChanged() {
  if (_clPoolEdit) return;
  const port = clParsePorts($('clPoolPort').value)[0];
  const links = ((_clusterData && _clusterData.links) || []).filter(l => !l.g6);
  $('clPoolMembers').querySelectorAll('.cl-pm-on').forEach(cb => {
    const l = links.find(x => x.id === Number(cb.value));
    cb.checked = !!(l && (l.ports || []).includes(port));
    cb.closest('.cl-pm').querySelector('.cl-pm-opts').hidden = !cb.checked;
  });
}

function clPoolModeHelp() {
  const mode = $('clPoolMode').value;
  $('clPoolModeHelp').textContent = tr('', CL_MODE[mode] || '');
  $('clPoolFailbackRow').classList.toggle('hidden', mode !== 'failover');
  $('clPoolCheckEvery').disabled = !$('clPoolCheck').value;
}

// clParsePorts reads "443", "443, 8443" or "2000-2005" (at most 50 ports).
function clParsePorts(s) {
  const out = [];
  for (const f of String(s).split(',').map(x => x.trim()).filter(Boolean)) {
    const m = f.match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if (!m) return [];
    const a = Number(m[1]), b = m[2] ? Number(m[2]) : a;
    if (a < 1 || b > 65535 || b < a || b - a > 50) return [];
    for (let p = a; p <= b; p++) if (!out.includes(p)) out.push(p);
  }
  return out.length <= 50 ? out : [];
}

async function clPoolSave() {
  const ports = clParsePorts($('clPoolPort').value);
  if (!ports.length || (_clPoolEdit && ports.length > 1)) {
    toastErr(tr('', _clPoolEdit ? 'Enter a port from 1 to 65535' : 'Enter a port, a list (443, 8443) or a range (2000-2005), at most 50 ports'));
    return;
  }
  const links = ((_clusterData && _clusterData.links) || []).filter(l => !l.g6);
  const prev = _clPoolEdit ? clPoolFind(_clPoolEdit.port, _clPoolEdit.proto) : null;
  const members = [], checked = [];
  $('clPoolMembers').querySelectorAll('.cl-pm').forEach(row => {
    const id = Number(row.dataset.link);
    if (!row.querySelector('.cl-pm-on').checked) return;
    checked.push(id);
    const old = (prev && (prev.members || []).find(m => m.link === id)) || {};
    const v = k => row.querySelector(`[data-k="${k}"]`);
    members.push(Object.assign({}, old, {
      link: id, weight: Number(v('weight').value) || 1, priority: Number(v('priority').value) || 0,
      port: Number(v('port').value) || 0, max_conn: Number(v('max_conn').value) || 0, backup: v('backup').checked,
    }));
  });
  const base = { proto: $('clPoolProto').value, name: $('clPoolName').value.trim(), mode: $('clPoolMode').value, members,
    disabled: prev ? !!prev.disabled : false, check: $('clPoolCheck').value, check_every: Number($('clPoolCheckEvery').value) || 0,
    no_failback: $('clPoolFailback').value === 'manual', failback: prev ? (prev.failback || 0) : 0 };
  const btn = $('clPoolSave');
  btn.disabled = true;
  let saved = 0;
  try {
    for (const port of ports) {
      // Tunnels left out that serve the port would join by themselves: keep them out.
      const excluded = links.filter(l => !checked.includes(l.id) && ((l.ports || []).includes(port) || (prev && (prev.excluded || []).includes(l.id)))).map(l => l.id);
      const body = Object.assign({ port, excluded }, base);
      if (_clPoolEdit) { body.orig_port = _clPoolEdit.port; body.orig_proto = _clPoolEdit.proto; }
      await api('/api/cluster/pool', body);
      saved++;
    }
    toastOk(tr('', ports.length > 1 ? 'Pools saved' : 'Pool saved') + (ports.length > 1 ? ' (' + saved + ')' : ''), tr('', 'The relays of its tunnels restart once to move behind the pool.'));
    clPoolClose();
  } catch (e) { toastErr(tr('', 'Cannot save the pool') + (ports.length > 1 ? ' (' + ports[saved] + ')' : ''), e.message || String(e)); }
  finally { btn.disabled = false; }
  loadClusterStatus();
}

// ---- tunnels ----

function clRenderLinks(links) {
  $('clLinks').innerHTML = links.length ? links.map(l => {
    const health = (l.up ? clSt('on', 'Up') : clSt('err', 'Down')) +
      (l.reason ? `<div class="u-hint-12">${esc(tr('', l.reason))}</div>` : '') +
      (l.bind_error ? `<div class="u-hint-12 u-c-er">${esc(l.bind_error)}</div>` : '');
    const ports = l.bound
      ? `<span class="badge info" title="${esc(l.addr)}">${esc(tr('', 'In a pool'))}</span> <span class="u-mono">${esc((l.listen_tcp || []).join(', ') || '—')}</span>`
      : `<span class="u-mono">${esc((l.ports || []).join(', ') || '—')}</span>`;
    return `<tr><td><b>${esc(l.name)}</b><div class="u-hint-12">${esc(linkIdLabel(l.id))} · ${esc(l.engine)}</div></td>
      <td class="mono">${esc(l.remote || '—')}</td><td class="cl-wrap">${health}</td><td class="num">${clMs(l.latency_ms)}</td><td>${ports}</td></tr>`;
  }).join('') : `<tr><td colspan="5"><div class="ent-empty">${esc(tr('', 'No tunnels on this server yet. Pools are made of the tunnels to your foreign servers (Setup).'))}</div></td></tr>`;
}

// ---- Iran hubs ----

function clRenderHubs(hubs, d) {
  $('clHubForward').checked = !!d.hub_forward;
  const box = $('clHubs');
  if (!hubs.length) {
    box.innerHTML = `<div class="ent-empty">${esc(tr('', 'No other Iran hub is linked. Show Join Code here and paste it on the other Iran server.'))}</div>`;
    return;
  }
  const rows = hubs.map(h => {
    const status = !h.up ? clSt('err', 'Unreachable') + (h.error ? `<div class="u-hint-12">${esc(h.error)}</div>` : '')
      : h.healthy ? clSt('on', 'Up') : clSt('warn', 'Up, no working tunnel');
    const pools = Object.keys(h.pools || {}).sort().map(k => {
      const v = h.pools[k], s = CL_STATE[v.state] || CL_STATE.starting;
      return `<span class="badge ${s[0]}">${esc(k)}</span>`;
    }).join(' ') || '—';
    return `<tr><td><b>${esc(h.name || h.id)}</b><div class="u-hint-12 u-mono">${esc(h.id)}${h.version ? ' · ' + esc(h.version) : ''}</div>${clHubVerBadge(h)}</td>
      <td class="mono">${esc(h.public_ip || '—')}</td><td class="cl-wrap">${status}${h.last_seen ? `<div class="u-hint-12">${esc(tr('', 'last seen'))} ${esc(h.last_seen)}</div>` : ''}</td>
      <td class="num">${clMs(h.up ? h.latency_ms : -1)}</td><td>${pools}</td>
      <td><button class="hashem-btn hashem-btn-ghost u-btn-xs" onclick="clHubRemove(${jsArg(h.id)},${jsArg(h.name || h.id)})">${esc(tr('', 'Unlink'))}</button></td></tr>`;
  }).join('');
  box.innerHTML = `<div class="ent-tbl-wrap"><table class="ent-tbl"><thead><tr><th>${esc(tr('', 'Hub'))}</th><th>${esc(tr('', 'Public IP'))}</th><th>${esc(tr('', 'Status'))}</th><th class="num">${esc(tr('', 'Latency'))}</th><th>${esc(tr('', 'Pools There'))}</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

async function clJoinCodeOpen() {
  try {
    const r = await api('/api/cluster/join-code', {});
    _clJoinCode = r.code || '';
    $('clJoinCode').textContent = _clJoinCode;
    modalShow($('clJoinCodeModal'), clJoinCodeClose);
  } catch (e) { toastErr(tr('', 'Cannot make the join code'), e.message || String(e)); }
}
function clJoinCodeClose() { modalHide($('clJoinCodeModal')); }
function clJoinCodeCopy() { copyTextSafe(_clJoinCode, tr('', 'Join code copied'), tr('', 'Paste it on the other Iran server: Cluster, Link a Hub.')); }

function clHubAddOpen() {
  $('clHubCode').value = '';
  if ($('clHubSync')) $('clHubSync').checked = true;
  modalShow($('clHubAddModal'), clHubAddClose);
  setTimeout(() => $('clHubCode').focus(), 30);
}
function clHubAddClose() { modalHide($('clHubAddModal')); }

async function clHubAdd() {
  const code = $('clHubCode').value.trim();
  if (!code) return;
  const btn = $('clHubAddBtn');
  btn.disabled = true;
  try {
    const r = await api('/api/cluster/hubs/add', { code, sync_tunnels: !!($('clHubSync') && $('clHubSync').checked) });
    toastOk(tr('', 'Hub linked'), (r.hub && (r.hub.name || r.hub.public_ip)) || '');
    if (r.sync_error) toastWarn(tr('', 'Tunnels were not copied'), r.sync_error);
    clHubAddClose();
    if (r.sync === 'started') { _clSyncSawRunning = true; clSyncWatch(); }
  } catch (e) { toastErr(tr('', 'Cannot link the hub'), e.message || String(e)); }
  finally { btn.disabled = false; }
  loadClusterStatus();
}

