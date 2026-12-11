// ---- pools ----

function clRenderPools(pools, links) {
  const box = $('clPools');
  if (!pools.length) {
    box.innerHTML = `<div class="ent-empty">${esc(tr('', 'No pools yet. Add a foreign server in Setup, press New Pool on its port (for example 443), then add more foreign servers in Setup with the same port: they join the pool by themselves.'))}</div>`;
    return;
  }
  box.innerHTML = pools.map(p => clPoolCard(p, links)).join('');
}

function clPoolCard(p, links) {
  const st = CL_STATE[p.state] || CL_STATE.starting;
  const P = jsArg(p.port), R = jsArg(p.proto);
  const status = p.member_status || [];
  const color = link => Math.max(0, (p.members || []).findIndex(m => m.link === link)) % 6;
  const bar = (p.targets || []).map(t => {
    const s = status.find(x => x.link === t.link) || {};
    return `<span class="cl-c${color(t.link)}" style="width:${(t.share * 100).toFixed(1)}%" title="${esc((s.name || 'link ' + t.link) + ' ' + Math.round(t.share * 100) + '%')}"></span>`;
  }).join('');
  // Weight matters in balance, sticky and least connections, priority in failover; latency uses neither.
  const cfgCol = p.mode === 'failover' ? 'priority' : (p.mode === 'balance' || p.mode === 'sticky' || p.mode === 'least') ? 'weight' : '';
  const rows = (p.members || []).map(m => {
    const s = status.find(x => x.link === m.link) || {};
    let health;
    if (s.missing) health = clSt('off', 'Tunnel removed');
    else if (m.drain) health = clSt('warn', 'Draining');
    else if (!s.listening) health = clSt('off', 'Not serving this port');
    else if (s.check === 'fail') health = clSt('err', 'Service down');
    else if (s.up) health = clSt('on', 'Up');
    else health = clSt('err', 'Down');
    if (s.check === 'fail' && s.check_reason) health += `<div class="u-hint-12">${esc(tr('', s.check_reason))}</div>`;
    else if (s.check === 'ok') health += `<div class="u-hint-12">${esc(tr('', 'service check passes'))}</div>`;
    const L = m.link;
    let tags = s.stale ? ` <span class="badge warn">${esc(tr('', 'Peer id now another server'))}</span>` : '';
    if (m.backup) tags += ` <span class="badge dim">${esc(tr('', 'Standby'))}</span>`;
    if (s.full) tags += ` <span class="badge warn">${esc(tr('', 'Full'))}</span>`;
    const share = s.share ? Math.round(s.share * 100) + '%' : '—';
    const conns = (s.conns == null || s.conns < 0) ? '—' : String(s.conns) + (m.max_conn ? ' / ' + m.max_conn : '');
    return `<tr>
      <td><span class="cl-sw cl-c${color(L)}"></span><b>${esc(s.name || ('link ' + L))}</b>${tags}<div class="u-hint-12">${esc(linkIdLabel(L))}${m.port ? ' · ' + tr('', 'port') + ' ' + m.port : ''}</div></td>
      <td class="cl-wrap">${health}</td>
      <td class="num">${conns}</td>
      <td class="num">${clMs(s.latency_ms)}</td>
      <td class="num">${share}</td>
      ${cfgCol === 'weight' ? `<td><input class="hashem-input cl-num" type="number" min="1" max="100" value="${m.weight || 1}" aria-label="${esc(tr('', 'Weight'))}" onchange="clMemberSet(${P},${R},${L},'weight',this.value)"></td>` : ''}
      ${cfgCol === 'priority' ? `<td><input class="hashem-input cl-num" type="number" min="0" max="1000" value="${m.priority || 0}" aria-label="${esc(tr('', 'Priority'))}" onchange="clMemberSet(${P},${R},${L},'priority',this.value)"></td>` : ''}
      <td class="cl-acts">
        <button class="hashem-btn hashem-btn-secondary u-btn-xs" onclick="clMemberAct(${P},${R},${L},'${m.drain ? 'resume' : 'drain'}')">${esc(tr('', m.drain ? 'Resume' : 'Drain'))}</button>
        <button class="hashem-btn hashem-btn-ghost u-btn-xs" onclick="clMemberAct(${P},${R},${L},'remove')">${esc(tr('', 'Remove'))}</button>
      </td></tr>`;
  }).join('');
  const inPool = new Set((p.members || []).map(m => m.link));
  const addable = links.filter(l => !l.g6 && !inPool.has(l.id)); // an IPv6 GRE + FRP link has its own ports
  const addSel = addable.length ? `<select class="hashem-input cl-sel" aria-label="${esc(tr('', 'Add a foreign server'))}" onchange="clMemberAdd(${P},${R},this.value)">
      <option value="">${esc(tr('', 'Add a foreign server…'))}</option>
      ${addable.map(l => `<option value="${l.id}">${esc(l.name)} (${esc(l.remote || '')})</option>`).join('')}</select>` : '';
  const modeSel = `<select class="hashem-input cl-sel" aria-label="${esc(tr('', 'Mode'))}" onchange="clPoolPatch(${P},${R},{mode:this.value})">
      ${Object.keys(CL_MODE_NAME).map(k => `<option value="${k}" ${p.mode === k ? 'selected' : ''}>${esc(tr('', CL_MODE_NAME[k]))}</option>`).join('')}</select>`;
  return `<div class="cl-pool">
    <div class="cl-pool-h">
      <div class="u-flex u-ai-c u-gap-8 u-wrap">
        <b class="cl-port">${p.port}</b><span class="badge dim">${CL_PROTO[p.proto] || esc(p.proto)}</span>
        ${p.name ? `<span class="u-c-tx2">${esc(p.name)}</span>` : ''}
        <span class="badge ${st[0]}">${esc(tr('', st[1]))}</span>
      </div>
      <div class="u-flex u-gap-8 u-wrap u-ai-c">${modeSel}
        ${p.mode === 'failover' && p.no_failback ? `<button class="hashem-btn hashem-btn-secondary u-btn-xs" onclick="clPoolFailback(${P},${R})">${esc(tr('', 'Fail Back Now'))}</button>` : ''}
        <button class="hashem-btn hashem-btn-secondary u-btn-xs" onclick="clPoolOpen(${P},${R})">${esc(tr('', 'Edit'))}</button>
        <button class="hashem-btn hashem-btn-secondary u-btn-xs" onclick="clPoolPatch(${P},${R},{disabled:${!p.disabled}})">${esc(tr('', p.disabled ? 'Enable' : 'Disable'))}</button>
        <button class="hashem-btn hashem-btn-ghost u-btn-xs" onclick="clPoolDelete(${P},${R})">${esc(tr('', 'Delete'))}</button>
      </div>
    </div>
    <div class="ent-help u-m-0">${esc(tr('', CL_MODE[p.mode] || ''))}${p.check ? ' ' + esc(tr('', 'Service check every')) + ' ' + (p.check_every || 3) + ' s.' : ''}${p.mode === 'failover' && p.no_failback ? ' ' + esc(tr('', 'Failback is manual.')) : ''}</div>
    <div class="cl-bar" role="img" aria-label="${esc(tr('', 'Where new connections go'))}">${bar}</div>
    ${rows ? `<div class="ent-tbl-wrap"><table class="ent-tbl"><thead><tr><th>${esc(tr('', 'Foreign Server'))}</th><th>${esc(tr('', 'Health'))}</th><th class="num">${esc(tr('', 'Connections'))}</th><th class="num">${esc(tr('', 'Latency'))}</th><th class="num">${esc(tr('', 'Share'))}</th>${cfgCol ? `<th>${esc(tr('', cfgCol === 'weight' ? 'Weight' : 'Priority'))}</th>` : ''}<th></th></tr></thead><tbody>${rows}</tbody></table></div>`
      : `<div class="ent-empty">${esc(tr('', 'No foreign server in this pool yet.'))}</div>`}
    ${addSel}
  </div>`;
}

function clPoolFind(port, proto) {
  return ((_clusterData && _clusterData.pools) || []).find(p => p.port === Number(port) && p.proto === proto);
}

// clPoolPatch saves a pool with some fields changed (mode, disabled).
async function clPoolPatch(port, proto, changes) {
  const p = clPoolFind(port, proto);
  if (!p) return;
  const body = clPoolBody(p);
  Object.assign(body, { orig_port: p.port, orig_proto: p.proto }, changes);
  try {
    await api('/api/cluster/pool', body);
    toastOk(tr('', 'Pool saved'));
  } catch (e) { toastErr(tr('', 'Cannot save the pool'), e.message || String(e)); }
  loadClusterStatus();
}

// clPoolBody is a pool as the API takes it (the status adds state fields).
function clPoolBody(p) {
  return { port: p.port, proto: p.proto, name: p.name || '', mode: p.mode, disabled: !!p.disabled, members: p.members || [], excluded: p.excluded || [],
    check: p.check || '', check_every: p.check_every || 0, no_failback: !!p.no_failback, failback: p.failback || 0 };
}

async function clPoolFailback(port, proto) {
  try {
    await api('/api/cluster/pool/failback', { port: Number(port), proto });
    toastOk(tr('', 'Failing back'), tr('', 'New connections go to the first server again; open ones stay where they are.'));
  } catch (e) { toastErr(tr('', 'Cannot fail back'), e.message || String(e)); }
  loadClusterStatus();
}

async function clPoolDelete(port, proto) {
  if (!await entConfirm(tr('', 'Delete Pool'), tr('', 'Delete the pool on port') + ' ' + port + '? ' + tr('', 'Its tunnels go back to their own public ports; each relay restarts once.'), tr('', 'Delete Pool'))) return;
  try {
    await api('/api/cluster/pool/delete', { port: Number(port), proto });
    toastOk(tr('', 'Pool deleted'));
  } catch (e) { toastErr(tr('', 'Cannot delete the pool'), e.message || String(e)); }
  loadClusterStatus();
}

async function clMemberAdd(port, proto, link) {
  if (link === '') return;
  try {
    await api('/api/cluster/member', { port: Number(port), proto, link: Number(link), action: 'add' });
    toastOk(tr('', 'Foreign server added'), tr('', 'Its relay restarts once to move behind the pool.'));
  } catch (e) { toastErr(tr('', 'Cannot add the server'), e.message || String(e)); }
  loadClusterStatus();
}

async function clMemberSet(port, proto, link, field, value) {
  const n = Number(value);
  const body = { port: Number(port), proto, link: Number(link), action: 'set' };
  if (field === 'weight') body.weight = n; else body.priority = n;
  try { await api('/api/cluster/member', body); } catch (e) { toastErr(tr('', 'Cannot save'), e.message || String(e)); }
  loadClusterStatus();
}

async function clMemberAct(port, proto, link, action) {
  if (action === 'remove' && !await entConfirm(tr('', 'Remove From Pool'), tr('', 'Remove this foreign server from the pool? It is not added back by itself, even though its ports include the pool port.'), tr('', 'Remove'))) return;
  try {
    await api('/api/cluster/member', { port: Number(port), proto, link: Number(link), action });
    if (action === 'drain') toastOk(tr('', 'Draining'), tr('', 'No new connections; open ones finish. Resume it after the maintenance.'));
  } catch (e) { toastErr(tr('', 'Cannot change the member'), e.message || String(e)); }
  loadClusterStatus();
}

