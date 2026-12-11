// ---- inspector ----

// clInspect rebuilds the inspector when the selection changed, else only its
// live part (state, health, counters).
function clInspect(d) {
  const box = $('clIns');
  if (!box) return;
  const spoke = (d.links || []).length === 0 && (d.joined_hubs || []).length > 0;
  let key = _clSel || (spoke ? 'me' : 'hub');
  // a selection that no longer exists falls back to the hub
  const { k, a, b } = clSelParse(key);
  if ((k === 'pool' || k === 'member') && !clPoolByKey(a)) key = 'hub';
  if (k === 'member' && clPoolByKey(a) && !(clPoolByKey(a).members || []).some(m => String(m.link) === b)) key = 'pool:' + a;
  if (k === 'link' && !(d.links || []).some(l => String(l.id) === a)) key = 'hub';
  if (k === 'peer' && !(d.hubs || []).some(h => h.id === a)) key = 'hub';
  if (k === 'joined' && !(d.joined_hubs || []).some(h => String(h.id) === a)) key = 'me';
  if (spoke && !['me', 'joined', 'joinnew'].includes(clSelParse(key).k)) key = 'me';
  if (!spoke && ['me', 'joined', 'joinnew'].includes(clSelParse(key).k)) key = 'hub';
  _clSel = key;
  if (_clInsKey !== key) {
    _clInsKey = key;
    box.innerHTML = clInsForm(key, d);
  }
  const live = $('clInsLive');
  if (live) live.innerHTML = clInsLive(key, d);
  const w = $('clInsDnsW');
  if (w) dnsWRender(w, d.dns || {});
}

// clInsRefresh rebuilds the inspector's forms on the next render (after a save).
function clInsRefresh() { _clInsKey = null; loadClusterStatus(); }

const clKV = rows => `<dl>${rows.filter(r => r && r[1] !== undefined && r[1] !== null && r[1] !== '').map(r => `<dt>${esc(tr('', r[0]))}</dt><dd>${r[2] ? r[1] : esc(r[1])}</dd>`).join('')}</dl>`;
const clIn = (id, label, val, attrs) => `<div class="fg"><label for="${id}">${esc(tr('', label))}</label><input class="hashem-input" id="${id}" value="${esc(val ?? '')}" ${attrs || ''}></div>`;

function clInsLive(key, d) {
  const { k, a, b } = clSelParse(key);
  if (k === 'pool') {
    const p = clPoolByKey(a), st = CL_STATE[p.state] || CL_STATE.starting, status = p.member_status || [];
    const rows = (p.members || []).map(m => {
      const s = status.find(x => x.link === m.link) || {};
      const h = s.missing ? clSt('off', 'Tunnel removed') : m.drain ? clSt('warn', 'Draining') : !s.listening ? clSt('off', 'Not serving this port')
        : s.check === 'fail' ? clSt('err', 'Service down') : s.up ? clSt('on', 'Up') : clSt('err', 'Down');
      const tags = (m.backup ? ` <span class="badge dim">${esc(tr('', 'Standby'))}</span>` : '') + (s.full ? ` <span class="badge warn">${esc(tr('', 'Full'))}</span>` : '');
      return `<button type="button" class="cl-row-btn" onclick="clSelect(${jsArg('member:' + a + ':' + m.link)})">
        <span><b>${esc(s.name || 'link ' + m.link)}</b>${tags}<br>${h}</span>
        <span class="u-mono u-ta-r">${s.share ? Math.round(s.share * 100) + '%' : '—'}<br><span class="u-hint-12">${s.conns != null && s.conns >= 0 ? s.conns + ' ' + esc(tr('', 'conn')) : ''}</span></span></button>`;
    }).join('') || `<div class="ent-empty">${esc(tr('', 'No foreign server in this pool yet.'))}</div>`;
    return `<div class="u-flex u-gap-8 u-ai-c u-wrap"><span class="badge ${st[0]}">${esc(tr('', st[1]))}</span><span class="u-hint-12">${esc(tr('', 'Click a server to change its settings in this pool.'))}</span></div>
      <div class="cl-ins-list">${rows}</div>`;
  }
  if (k === 'member') {
    const p = clPoolByKey(a), m = (p.members || []).find(x => String(x.link) === b), s = (p.member_status || []).find(x => String(x.link) === b) || {};
    const h = s.missing ? clSt('off', 'Tunnel removed') : m.drain ? clSt('warn', 'Draining') : !s.listening ? clSt('off', 'Not serving this port')
      : s.check === 'fail' ? clSt('err', 'Service down') : s.up ? clSt('on', 'Up') : clSt('err', 'Down');
    const l = (d.links || []).find(x => String(x.id) === b) || {};
    return clKV([['Health', h, true], ['Why', s.check === 'fail' ? tr('', s.check_reason || '') : (!s.up && l.reason ? tr('', l.reason) : '')],
      ['Service check', s.check ? tr('', s.check === 'ok' ? 'passes' : s.check === 'pending' ? 'starting' : 'fails') : ''],
      ['Share', s.share ? Math.round(s.share * 100) + '%' : '0%'], ['Connections', s.conns != null && s.conns >= 0 ? s.conns + (m.max_conn ? ' / ' + m.max_conn : '') : '—'],
      ['Latency', clMs(s.latency_ms)]]);
  }
  if (k === 'link') {
    const l = (d.links || []).find(x => String(x.id) === a);
    return clKV([['Health', (l.up ? clSt('on', 'Up') : clSt('err', 'Down')), true], ['Why', l.reason ? tr('', l.reason) : ''], ['Error', l.bind_error || ''],
      ['Latency', clMs(l.latency_ms)], ['Ping', clMs(l.icmp_ms)], ['Control session', tr('', l.session ? 'connected' : 'none')], ['Up since', l.since || ''],
      ['Foreign IP', l.remote || '—'], ['Engine', l.engine + ' · ' + l.svc], ['Ports', (l.ports || []).join(', ') || '—'],
      ['Private address', l.bound ? l.addr + ' (' + tr('', 'in a pool') + ')' : tr('', 'not used: listens on the public ports')]]);
  }
  if (k === 'hub') {
    const pools = d.pools || [], links = d.links || [];
    return clKV([['Hub id', d.node_id], ['Pools', pools.filter(p => p.state === 'ok').length + ' / ' + pools.length + ' ' + tr('', 'healthy')],
      ['Foreign servers up', links.filter(l => l.up).length + ' / ' + links.length], ['Rules applied', d.applied_at || '—'],
      ['Ping', tr('', d.icmp ? 'works' : 'not available (only the sessions are checked)')], ['Error', d.apply_error || '']]);
  }
  if (k === 'peer') {
    const h = (d.hubs || []).find(x => x.id === a);
    const st = !h.up ? clSt('err', 'Unreachable') : h.healthy ? clSt('on', 'Up') : clSt('warn', 'Up, no working tunnel');
    const pools = Object.keys(h.pools || {}).sort().map(x => { const v = h.pools[x], s = CL_STATE[v.state] || CL_STATE.starting; return `<span class="badge ${s[0]}">${esc(x)}</span>`; }).join(' ') || '—';
    return clKV([['Status', st, true], ['Error', h.error || ''], ['Public IP', h.public_ip || '—'], ['Latency', clMs(h.up ? h.latency_ms : -1)],
      ['Last seen', h.last_seen || '—'], ['Version', (esc(h.version || '') + ' ' + clHubVerBadge(h)).trim(), true], ['Hub id', h.id], ['Pools There', pools, true]]);
  }
  if (k === 'dns') return ''; // the widget draws it (dnsWRender)
  if (k === 'users') {
    let n = 0, known = false;
    (d.pools || []).forEach(p => (p.member_status || []).forEach(s => { if (s.conns >= 0) { n += s.conns; known = true; } }));
    return clKV([['Open connections', known ? String(n) : '—'], ['Connect to', (d.public_ip || '—') + ((d.dns || {}).enabled ? ' · ' + d.dns.name : '')]]);
  }
  if (k === 'me') return clKV([['Iran hubs', String((d.joined_hubs || []).length)]]);
  if (k === 'joined') {
    const h = (d.joined_hubs || []).find(x => String(x.id) === a);
    const st = !h.active ? clSt('err', 'Stopped') : h.session ? clSt('on', 'Connected') : clSt('warn', 'Running, not connected');
    return clKV([['Status', st, true], ['Iran Server', h.iran_pub || '—'], ['Unit', h.svc || ''], ['GRE', h.gre_if && h.gre_if !== 'none' ? h.gre_if : tr('', 'none: dials the public IP')]]);
  }
  return '';
}

function clInsHead(title, sub) {
  return `<div class="cl-ins-h"><div><b>${esc(title)}</b>${sub ? `<div class="u-hint-12">${esc(sub)}</div>` : ''}</div></div><div id="clInsLive"></div>`;
}

function clInsForm(key, d) {
  const { k, a, b } = clSelParse(key);
  if (k === 'pool') {
    const p = clPoolByKey(a), P = jsArg(p.port), R = jsArg(p.proto);
    _clInsMode = p.mode;
    const inPool = new Set((p.members || []).map(m => m.link));
    const addable = (d.links || []).filter(l => !l.g6 && !inPool.has(l.id));
    return clInsHead(tr('', 'Pool') + ' ' + p.port, (CL_PROTO[p.proto] || p.proto) + (p.name ? ' · ' + p.name : '')) + `
      <div class="cl-ins-sec">
        <span class="ent-label">${esc(tr('', 'Mode'))}</span>
        <div class="cl-modes" role="group" aria-label="${esc(tr('', 'Mode'))}">${Object.keys(CL_MODE_NAME).map(m =>
          `<button type="button" class="cl-mode${p.mode === m ? ' on' : ''}" data-mode="${m}" aria-pressed="${p.mode === m}" onclick="clInsModePick('${m}')">${esc(tr('', CL_MODE_NAME[m]))}</button>`).join('')}</div>
        <div class="ent-help u-m-0" id="clIModeHelp">${esc(tr('', CL_MODE[p.mode] || ''))}</div>
        <div class="ent-grid-2">
          ${clIn('clIPort', 'Public port', p.port, 'type="number" min="1" max="65535"')}
          <div class="fg"><label for="clIProto">${esc(tr('', 'Protocol'))}</label><select class="hashem-input" id="clIProto">
            ${['both', 'tcp', 'udp'].map(x => `<option value="${x}" ${p.proto === x ? 'selected' : ''}>${esc(tr('', x === 'both' ? 'TCP and UDP' : x.toUpperCase()))}</option>`).join('')}</select></div>
        </div>
        ${clIn('clIName', 'Name (optional)', p.name || '', 'maxlength="40"')}
        <label class="u-check-row"><input type="checkbox" id="clICheck" ${p.check ? 'checked' : ''}> ${esc(tr('', 'Service check: connect through the tunnel to the service'))}</label>
        ${clIn('clICheckEvery', 'Check every (seconds)', p.check_every || 3, 'type="number" min="1" max="60"')}
        <label class="u-check-row ${p.mode === 'failover' ? '' : 'hidden'}" id="clIFailbackRow"><input type="checkbox" id="clINoFailback" ${p.no_failback ? 'checked' : ''}> ${esc(tr('', 'Manual failback: stay on the backup until Fail Back Now'))}</label>
        <div class="u-flex u-gap-8 u-wrap"><button type="button" class="hashem-btn hashem-btn-primary" onclick="clInsPoolSave(${P},${R})">${esc(tr('', 'Save Pool'))}</button></div>
      </div>
      <div class="cl-ins-sec">
        ${addable.length ? `<select class="hashem-input" aria-label="${esc(tr('', 'Add a foreign server'))}" onchange="clMemberAdd(${P},${R},this.value).then(clInsRefresh)">
          <option value="">${esc(tr('', 'Add a foreign server…'))}</option>${addable.map(l => `<option value="${l.id}">${esc(l.name)} (${esc(l.remote || '')})</option>`).join('')}</select>` : ''}
        <div class="u-flex u-gap-8 u-wrap">
          ${p.mode === 'failover' && p.no_failback ? `<button type="button" class="hashem-btn hashem-btn-secondary" onclick="clPoolFailback(${P},${R})">${esc(tr('', 'Fail Back Now'))}</button>` : ''}
          <button type="button" class="hashem-btn hashem-btn-secondary" onclick="clPoolPatch(${P},${R},{disabled:${!p.disabled}}).then(clInsRefresh)">${esc(tr('', p.disabled ? 'Enable' : 'Disable'))}</button>
          <button type="button" class="hashem-btn hashem-btn-ghost" onclick="clPoolDelete(${P},${R})">${esc(tr('', 'Delete Pool'))}</button>
        </div>
      </div>`;
  }
  if (k === 'member') {
    const p = clPoolByKey(a), m = (p.members || []).find(x => String(x.link) === b);
    const s = (p.member_status || []).find(x => String(x.link) === b) || {};
    const P = jsArg(p.port), R = jsArg(p.proto), L = Number(b);
    return clInsHead((s.name || 'link ' + b) + ' → ' + p.port, tr('', 'Settings of this server in pool') + ' ' + p.port + ' (' + tr('', CL_MODE_NAME[p.mode] || p.mode) + ')') + `
      <div class="cl-ins-sec">
        <div class="fg"><label for="clIWeight">${esc(tr('', 'Weight'))} <b id="clIWeightV">${m.weight || 1}</b></label>
          <input class="cl-range" id="clIWeight" type="range" min="1" max="100" value="${m.weight || 1}" oninput="$('clIWeightV').textContent=this.value"></div>
        <div class="ent-grid-2">
          ${clIn('clIPrio', 'Priority', m.priority || 0, 'type="number" min="0" max="1000"')}
          ${clIn('clIMPort', 'Port', m.port || '', `type="number" min="1" max="65535" placeholder="${p.port}"`)}
        </div>
        ${clIn('clIMax', 'Max connections', m.max_conn || '', `type="number" min="0" max="1000000" placeholder="${esc(tr('', 'no limit'))}"`)}
        <label class="u-check-row"><input type="checkbox" id="clIBackup" ${m.backup ? 'checked' : ''}> ${esc(tr('', 'Standby: traffic only when no other server can take it'))}</label>
        <label class="u-check-row"><input type="checkbox" id="clIDrain" ${m.drain ? 'checked' : ''}> ${esc(tr('', 'Drain: no new connections, open ones finish'))}</label>
        <div class="ent-help u-m-0">${esc(tr('', 'Weight counts in balance, sticky and least connections; priority in failover (lower first).'))}</div>
        <div class="u-flex u-gap-8 u-wrap">
          <button type="button" class="hashem-btn hashem-btn-primary" onclick="clInsMemberSave(${P},${R},${L})">${esc(tr('', 'Save'))}</button>
          <button type="button" class="hashem-btn hashem-btn-secondary" onclick="clSelect(${jsArg('pool:' + a)})">${esc(tr('', 'Back to Pool'))}</button>
          <button type="button" class="hashem-btn hashem-btn-ghost" onclick="clMemberAct(${P},${R},${L},'remove').then(clInsRefresh)">${esc(tr('', 'Remove From Pool'))}</button>
        </div>
      </div>`;
  }
  if (k === 'link' && String(a).startsWith('g6-')) {
    const l = (d.links || []).find(x => String(x.id) === a);
    return clInsHead(l.name, l.engine) + `
      <div class="cl-ins-sec">
        <div class="ent-help u-m-0">${esc(tr('', 'An IPv6 GRE + FRP link: its ports are its own, so it does not join a pool. It is managed in the Tunnel tab.'))}</div>
        <div><button type="button" class="hashem-btn hashem-btn-secondary" onclick="goTab('tunnel')">${esc(tr('', 'Open Tunnel Tab'))}</button></div>
      </div>`;
  }
  if (k === 'link') {
    const l = (d.links || []).find(x => String(x.id) === a);
    const pools = (d.pools || []).filter(p => (p.members || []).some(m => m.link === l.id));
    const others = (d.pools || []).filter(p => !(p.members || []).some(m => m.link === l.id));
    return clInsHead(l.name, linkIdLabel(l.id) + ' · ' + l.engine) + `
      <div class="cl-ins-sec">
        <span class="ent-label">${esc(tr('', 'Pools'))}</span>
        ${pools.map(p => { const s = (p.member_status || []).find(x => x.link === l.id) || {};
          return `<button type="button" class="cl-row-btn" onclick="clSelect(${jsArg('member:' + clPoolKey(p) + ':' + l.id)})"><span><b>${p.port}</b> ${esc(CL_PROTO[p.proto] || p.proto)} · ${esc(tr('', CL_MODE_NAME[p.mode] || p.mode))}</span><span class="u-mono">${s.share ? Math.round(s.share * 100) + '%' : '—'}</span></button>`; }).join('')
          || `<div class="ent-empty">${esc(tr('', 'Not in any pool: it listens on its own public ports.'))}</div>`}
        ${others.length ? `<select class="hashem-input" aria-label="${esc(tr('', 'Add to a pool'))}" onchange="clInsAddToPool(${l.id},this.value)">
          <option value="">${esc(tr('', 'Add to a pool…'))}</option>${others.map(p => `<option value="${esc(clPoolKey(p))}">${p.port} ${esc(CL_PROTO[p.proto] || p.proto)}${p.name ? ' · ' + esc(p.name) : ''}</option>`).join('')}</select>` : ''}
        <div class="ent-help u-m-0">${esc(tr('', 'The tunnel itself (ports, transport, token) is edited in the Tunnel tab.'))}</div>
        <div class="u-flex u-gap-8 u-wrap"><button type="button" class="hashem-btn hashem-btn-secondary" onclick="goTab('tunnel')">${esc(tr('', 'Open Tunnel Tab'))}</button>
          <button type="button" class="hashem-btn hashem-btn-ghost" onclick="clRemoteUpdate(${jsArg('tunnel:' + l.id)})">${esc(tr('', 'Update This Foreign Server'))}</button></div>
      </div>`;
  }
  if (k === 'hub') {
    const h = d.health || {};
    return clInsHead(tr('', 'This Iran hub'), d.name || d.node_id) + `
      <div class="cl-ins-sec">
        <div class="ent-grid-2">
          ${clIn('clIHubName', 'Hub name', d.name || '', 'maxlength="40"')}
          ${clIn('clIHubIP', 'Public IP', d.public_ip || '', `placeholder="${esc(tr('', 'detected'))}" inputmode="decimal"`)}
        </div>
        <span class="ent-label">${esc(tr('', 'Health Check'))}</span>
        <div class="ent-grid-2">
          ${clIn('clIHcInt', 'Check every (ms)', h.interval_ms || 1000, 'type="number" min="500" max="10000" step="100"')}
          ${clIn('clIHcFall', 'Out after failed checks', h.fall || 3, 'type="number" min="1" max="30"')}
          ${clIn('clIHcRise', 'Back after good checks', h.rise || 3, 'type="number" min="1" max="60"')}
        </div>
        <label class="u-check-row"><input type="checkbox" id="clIHubFwd" ${d.hub_forward ? 'checked' : ''}> ${esc(tr('', 'Forward a pool to another hub when no foreign server here can serve it'))}</label>
        <div><button type="button" class="hashem-btn hashem-btn-primary" onclick="clInsHubSave()">${esc(tr('', 'Save'))}</button></div>
      </div>
      <div class="cl-ins-sec">
        <div class="u-flex u-gap-8 u-wrap">
          <button type="button" class="hashem-btn hashem-btn-primary" onclick="clPoolOpen()">${esc(tr('', 'New Pool'))}</button>
          <button type="button" class="hashem-btn hashem-btn-secondary" onclick="clJoinCodeOpen()">${esc(tr('', 'Show Join Code'))}</button>
          <button type="button" class="hashem-btn hashem-btn-secondary" onclick="clHubAddOpen()">${esc(tr('', 'Link a Hub'))}</button>
          <button type="button" class="hashem-btn hashem-btn-ghost" onclick="clInsRules()">${esc(tr('', 'Show Kernel Rules'))}</button>
          <button type="button" class="hashem-btn hashem-btn-ghost" onclick="clLeave()">${esc(tr('', 'Leave Cluster'))}</button>
        </div>
        <pre class="ent-code hidden cl-ins-pre" id="clIRules"></pre>
      </div>`;
  }
  if (k === 'peer') {
    const h = (d.hubs || []).find(x => x.id === a);
    return clInsHead(h.name || h.id, tr('', 'Linked Iran hub')) + `
      <div class="cl-ins-sec">
        <div class="ent-help u-m-0">${esc(tr('', 'When every foreign server of a pool is down here, its port is forwarded to a hub where the same pool works.'))}</div>
        <div class="ent-help u-m-0">${esc(tr('', 'Make both hubs serve the same foreign servers: what one has and the other lacks is made on the other, and the foreign servers join by themselves. Press it on either hub.'))}</div>
        <div class="u-flex u-gap-8 u-wrap">
          <button type="button" class="hashem-btn hashem-btn-secondary" onclick="clHubSyncNow(${jsArg(h.id)})">${esc(tr('', 'Sync Tunnels With This Hub'))}</button>
          <button type="button" class="hashem-btn hashem-btn-ghost" onclick="clHubRemove(${jsArg(h.id)},${jsArg(h.name || h.id)}).then(clInsRefresh)">${esc(tr('', 'Unlink'))}</button>
        </div>
      </div>`;
  }
  if (k === 'dns') {
    return clInsHead(tr('', 'DNS Failover'), tr('', 'One domain for all Iran servers: when one stops, its users go to the others by themselves.'))
      + `<div class="cl-ins-sec"><div class="dnsw" id="clInsDnsW"></div></div>`;
  }
  if (k === 'users') {
    return clInsHead(tr('', 'Users'), tr('', 'Who connects to this hub')) + `
      <div class="cl-ins-sec"><div class="ent-help u-m-0">${esc(tr('', 'Users connect to this hub\'s public IP, or to the DNS name when DNS failover is on. Each pool sends their new connections to a working foreign server.'))}</div>
      <div class="u-flex u-gap-8 u-wrap"><button type="button" class="hashem-btn hashem-btn-secondary" onclick="clSelect('dns')">${esc(tr('', 'DNS Failover'))}</button></div></div>`;
  }
  if (k === 'me') {
    return clInsHead(tr('', 'This foreign server'), tr('', 'Serves several Iran hubs: when one Iran server dies, users who connect through the others keep working.')) +
      `<div class="cl-ins-sec"><div><button type="button" class="hashem-btn hashem-btn-primary" onclick="clSelect('joinnew')">${esc(tr('', 'Join Another Iran Hub'))}</button></div></div>`;
  }
  if (k === 'joined') {
    const h = (d.joined_hubs || []).find(x => String(x.id) === a);
    return clInsHead(h.first ? tr('', 'First hub') : h.name, h.iran_pub || '') + `<div class="cl-ins-sec">` +
      (h.first ? `<div class="ent-help u-m-0">${esc(tr('', 'The first hub is set up in Setup.'))}</div>`
        : h.g6 ? `<div class="ent-help u-m-0">${esc(tr('', 'An IPv6 GRE + FRP link: it is managed in the Tunnel tab.'))}</div><div><button type="button" class="hashem-btn hashem-btn-secondary" onclick="goTab('tunnel')">${esc(tr('', 'Open Tunnel Tab'))}</button></div>`
        : `<div><button type="button" class="hashem-btn hashem-btn-ghost" onclick="clLeaveHub(${h.id},${jsArg(h.name)}).then(clInsRefresh)">${esc(tr('', 'Leave'))}</button></div>`) + `</div>`;
  }
  if (k === 'joinnew') {
    return clInsHead(tr('', 'Join Another Iran Hub'), '') + `
      <div class="cl-ins-sec">
        <ol class="cl-steps"><li>${esc(tr('', 'On the other Iran server: Setup, add a foreign server with this server\'s IP and the same ports.'))}</li><li>${esc(tr('', 'Copy the bundle it prints and paste it here.'))}</li></ol>
        <div class="fg"><label for="clIJoinBundle">${esc(tr('', 'Bundle (hsh1_, bh1_ or gh1_)'))}</label><textarea class="hashem-input u-mono u-resize-none" id="clIJoinBundle" rows="3" placeholder="hsh1_…"></textarea></div>
        ${clIn('clIJoinName', 'Name (optional)', '', 'maxlength="32" placeholder="tehran-2"')}
        <div><button type="button" class="hashem-btn hashem-btn-primary" id="clIJoinBtn" onclick="clJoinHub('clIJoin')">${esc(tr('', 'Join Hub'))}</button></div>
        <pre class="ent-code hidden cl-ins-pre" id="clIJoinOut"></pre>
      </div>`;
  }
  return '';
}

// clInsAddToPool adds the foreign server to the pool picked ("443/tcp").
async function clInsAddToPool(link, pk) {
  if (!pk) return;
  const [port, proto] = pk.split('/');
  await clMemberAdd(port, proto, link);
  clInsRefresh();
}

function clInsModePick(m) {
  _clInsMode = m;
  document.querySelectorAll('#clIns .cl-mode').forEach(b => { const on = b.dataset.mode === m; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
  $('clIModeHelp').textContent = tr('', CL_MODE[m] || '');
  $('clIFailbackRow').classList.toggle('hidden', m !== 'failover');
}

async function clInsPoolSave(port, proto) {
  const np = Number($('clIPort').value);
  if (!(np >= 1 && np <= 65535)) { toastErr(tr('', 'Enter a port from 1 to 65535')); return; }
  const changes = { port: np, proto: $('clIProto').value, name: $('clIName').value.trim(), mode: _clInsMode,
    check: $('clICheck').checked ? 'tcp' : '', check_every: Number($('clICheckEvery').value) || 0, no_failback: $('clINoFailback').checked };
  await clPoolPatch(port, proto, changes);
  _clSel = 'pool:' + np + '/' + changes.proto;
  clInsRefresh();
}

async function clInsMemberSave(port, proto, link) {
  const p = clPoolFind(port, proto);
  if (!p) return;
  const members = (p.members || []).map(m => m.link !== link ? m : Object.assign({}, m, {
    weight: Number($('clIWeight').value) || 1, priority: Number($('clIPrio').value) || 0, port: Number($('clIMPort').value) || 0,
    max_conn: Number($('clIMax').value) || 0, backup: $('clIBackup').checked, drain: $('clIDrain').checked,
  }));
  await clPoolPatch(port, proto, { members });
  clInsRefresh();
}

async function clInsHubSave() {
  const body = { name: $('clIHubName').value.trim(), public_ip: $('clIHubIP').value.trim(), hub_forward: $('clIHubFwd').checked,
    health: { interval_ms: Number($('clIHcInt').value), fall: Number($('clIHcFall').value), rise: Number($('clIHcRise').value) } };
  try {
    await api('/api/cluster/settings', body);
    toastOk(tr('', 'Saved'));
    _clHcFilled = false;
  } catch (e) { toastErr(tr('', 'Cannot save'), e.message || String(e)); }
  clInsRefresh();
}

async function clInsRules() {
  const box = $('clIRules');
  try {
    const r = await fetch(at('/api/cluster/rules'));
    box.textContent = (await r.text()) || tr('', 'No rules: no pool and no forwarding.');
  } catch (e) { box.textContent = String(e); }
  box.classList.remove('hidden');
}

// ---- events ----

function clRenderEvents(evs) {
  $('clEvents').innerHTML = evs.length ? evs.map(e => `<li class="cl-ev ${esc(e.level)}"><i></i><time class="u-mono">${esc(e.at)}</time><span>${esc(e.text)}</span></li>`).join('')
    : `<li class="ent-empty">${esc(tr('', 'No events yet. Failovers, servers going down and up, and changes show up here.'))}</li>`;
}

window.loadClusterStatus = loadClusterStatus;

