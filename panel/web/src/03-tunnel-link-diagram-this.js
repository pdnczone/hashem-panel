// ---- Tunnel link diagram: this server ⇄ pipe with moving packets ⇄ other server ----
// Live speed of one link from its byte counters between two server readings.
// at is when the server read them (counters_at, unix ms). The browser's own
// clock is not it: a poll returns the snapshot of up to 5 s before, so two
// polls 0.2 s apart could hold readings 5 s apart and showed 5x the speed.
const _linkSeen = {};
let _statusCountersAt = null; // counters_at of the last /api/status
function linkRate(key, rx, tx, at) {
  if (rx == null || tx == null) return null;
  const wall = Date.now() / 1000, t = at ? at / 1000 : wall, p = _linkSeen[key];
  if (p && (t <= p.t || (rx === p.rx && tx === p.tx))) {
    // the same reading again (or an older one): keep its speed; idle after 30 s
    return (wall - p.seen > 30) ? { dn: 0, up: 0 } : p.r;
  }
  _linkSeen[key] = { rx, tx, t, seen: wall, r: null };
  if (!p || t - p.t > 120 || rx < p.rx || tx < p.tx) return null;
  const dt = Math.max(1, t - p.t);
  return (_linkSeen[key].r = { dn: (rx - p.rx) / dt, up: (tx - p.tx) / dt });
}
// Packet speed on the pipe, in steps so a new poll rarely changes it (0 = idle).
function flowDur(bps) {
  if (bps == null) return 2.8;
  return bps < 1024 ? 0 : bps < 64e3 ? 2.6 : bps < 512e3 ? 1.9 : bps < 4e6 ? 1.3 : bps < 32e6 ? 0.9 : 0.6;
}
const ICO_GLOBE = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>';
// o: {state: 'ok'|'warn'|'down', here, hereSub, there, thereSub, tags: [[text, cls]],
//     gre, lat, rate: {dn, up} | null, ports: []}. dn = other server -> this one.
function tunViz(o) {
  const live = o.state !== 'down';
  // The phase comes from the clock, so a poll that redraws the card does not
  // restart the packets.
  const lane = (cls, bps) => {
    if (!live) return '';
    const d = flowDur(bps);
    if (!d) return `<i class="tv-lane ${cls} idle"></i>`;
    const ph = -((Date.now() / 1000) % d);
    return `<i class="tv-lane ${cls}" style="--d:${d}s;--p:${ph.toFixed(2)}s"><b></b><b></b><b></b><b></b></i>`;
  };
  const r = o.rate;
  const meta = [];
  if (o.lat) meta.push(`<span class="tv-lat">${esc(o.lat)}</span>`);
  if (live && r) meta.push(`<span class="tv-dn">↓ ${esc(fmtRate(r.dn))}</span><span class="tv-up">↑ ${esc(fmtRate(r.up))}</span>`);
  if (!live) meta.push(`<span class="tv-err">${esc(tr('', 'No connection'))}</span>`);
  const ports = (o.ports || []).map(String).filter(Boolean);
  const shown = ports.slice(0, 8);
  return `<div class="tv-wrap">
    <div class="tv ${live ? 'tv-on' : 'tv-off'}${o.state === 'warn' ? ' tv-warn' : ''}${o.gre ? ' tv-gre' : ''}">
      <div class="tv-node"><span class="tv-ico">${ICO_SRV}</span><b>${esc(o.here)}</b><small title="${esc(o.hereSub || '')}">${esc(o.hereSub || '')}</small></div>
      <div class="tv-link">
        <div class="tv-tag">${(o.tags || []).filter(t => t && t[0]).map(t => `<span class="${t[1] || ''}" data-no-i18n>${esc(t[0])}</span>`).join('')}</div>
        <div class="tv-pipe" role="img" aria-label="${esc(tr('', live ? 'Tunnel connected' : 'Tunnel down'))}">
          ${lane('tv-u', r && r.up)}${lane('tv-d', r && r.dn)}
          ${live ? '' : '<span class="tv-break" aria-hidden="true"><svg viewBox="0 0 12 12"><path d="M3 3l6 6M9 3l-6 6"/></svg></span>'}
        </div>
        <div class="tv-meta">${meta.join('')}</div>
      </div>
      <div class="tv-node"><span class="tv-ico far">${ICO_GLOBE}</span><b>${esc(o.there)}</b><small title="${esc(o.thereSub || '')}">${esc(o.thereSub || '')}</small></div>
    </div>
    ${shown.length ? `<div class="tv-ports"><span class="tv-ports-k">${esc(tr('', 'Forwarded'))}</span>${shown.map(p => `<span class="tv-port" data-no-i18n>${esc(p)}</span>`).join('')}${ports.length > shown.length ? `<span class="tv-port more">+${ports.length - shown.length}</span>` : ''}</div>` : ''}
  </div>`;
}
const vizState = o => o.health_state === 'down' ? 'down' : o.health_state === 'degraded' ? 'warn' : (o.health_state ? 'ok' : null);

// Shared by the first tunnel's card and the peer cards, so both read the same.
function engineBadge(eng) {
  const cls = eng === 'backhaul' ? 'u-pill-sky' : eng === 'gre-backhaul' ? 'u-pill-violet' : eng === 'bagher' ? 'info' : 'warn';
  return `<span class="badge ${cls}" data-no-i18n>${esc(LS_ENGINE[eng] || eng)}</span>`;
}
// GRE does not answer but the service runs and the link is not healthy.
// A healthy link with filtered ICMP shows the ICMP-filtered chip instead.
function frpOnly(usesGre, o) {
  return !!(usesGre && !o.ping_ok && o.frp_up && o.health_state !== 'healthy');
}
function frpOnlyBadge() {
  return '<span class="badge info"><span class="dot"></span>' + esc(tr('fleet_frp_only', 'FRP only')) + '</span>';
}
function renderPeers(peers) {
  const box = $('peerCards');
  if (!box) return;
  tunPeerCache = peers || null;
  try { renderTunChips(window._lastLocal || null); } catch(_){ /* chips are cosmetic; cards still render */ }
  const b = (_sshfwdData || (window._lastDash && window._lastDash.bagher) || window._lastBagher || {});
  // Running is the service; linked is the session to the other server. "enabled"
  // alone used to show a stopped Bagher as active.
  const bagherRun = !!b.is_active, bagherLinked = bagherRun && !!b.connected;
  const bagherUp = bagherLinked;
  const bagherHasCfg = !!(bagherRun || b.has_config || (b.remote_host && b.remote_host.length) || (Array.isArray(b.ports) && b.ports.length));
  const bagherState = bagherLinked ? ['ok', 'Connected'] : (bagherRun ? ['warn', 'Waiting for the other server'] : ['err', 'Stopped']);
  
  let bagherCardHtml = '';
  if (bagherHasCfg) {
    const fwdPorts = compactPorts(b.ports).join(', ') || '—';
    const roleLabel = b.role === 'foreign' ? 'Foreign Client' : 'Iran Hub';
    // foreign servers after the first, each with its own SSH carrier
    const links = b.role === 'foreign' ? [] : (Array.isArray(b.links) ? b.links : []);
    const linkRow = l => {
      const st = l.connected ? ['ok', 'Connected'] : (l.is_active ? ['warn', 'Waiting for the other server'] : ['err', 'Stopped']);
      return `<div class="det-row bagher-link">
        <span class="det-k">${l.name ? `<bdi data-no-i18n>${esc(l.name)}</bdi> · ` : ''}<bdi class="mono" data-no-i18n>${esc(l.remote_host || '—')}</bdi></span>
        <span class="det-v bagher-link-v">
          <span class="badge ${st[0]}"><span class="dot"></span>${esc(tr('', st[1]))}</span>
          <span class="mono" data-no-i18n>${esc(compactPorts(l.ports).join(', '))}${l.udp ? ' +UDP' : ''}</span>
          ${l.latency_ms > 0 ? `<span class="mono" data-no-i18n>${l.latency_ms.toFixed(1)} ms</span>` : ''}
          <button class="hashem-btn hashem-btn-ghost u-btn-30" onclick="renameLink('bagher-${+l.id}', ${jsArg(l.name || '')})">${esc(tr('', 'Rename'))}</button>
          <button class="hashem-btn hashem-btn-secondary u-btn-30" onclick="bagherLinkCopyBundle(${+l.id})">${esc(tr('', 'Copy Bundle'))}</button>
          <button class="hashem-btn hashem-btn-ghost u-btn-30" onclick="bagherLinkRemove(${+l.id})">${esc(tr('', 'Remove'))}</button>
        </span>
        ${l.last_error && !l.connected ? `<span class="det-v det-ports bagher-link-err" data-no-i18n>${esc(String(l.last_error).slice(0, 160))}</span>` : ''}
      </div>`;
    };
    const linksHtml = b.role === 'foreign' ? '' : `<div class="det-card bagher-links">
        <div class="det-card-head">${ICO_SRV} <span>${esc(tr('', 'More foreign servers'))}</span></div>
        ${links.length ? links.map(linkRow).join('') : `<p class="u-hint-11">${esc(tr('', 'One Iran server can carry several foreign servers over Bagher, each on its own ports.'))}</p>`}
        <div class="u-mt-8"><button class="hashem-btn hashem-btn-secondary u-btn-30" onclick="openBagherAddLink()">${esc(tr('', 'Add Foreign Server'))}</button></div>
      </div>`;
    bagherCardHtml = `<div class="tunnel-card peer-card u-peer-card-wide u-bd-ok u-bg-s1" id="peer-card-bagher">
      <div class="tc-header u-flex-wrap-gap8">
        <div class="u-flex-center-gap10">
          <span class="status-indicator ${bagherUp ? 'active' : 'offline'}"><span class="dot"></span></span>
          <b class="u-fs-16-tx">Bagher${b.name ? ' · <bdi data-no-i18n>' + esc(b.name) + '</bdi>' : ''}</b>
          <span class="badge info" data-no-i18n>SSH + FRP</span>
          <span class="badge dim">${esc(roleLabel)}</span>
          <span class="badge ${bagherState[0]}"><span class="dot"></span>${esc(tr('', bagherState[1]))}</span>
          <button type="button" class="hashem-btn hashem-btn-ghost u-btn-30" onclick="renameLink('bagher-1', ${jsArg(b.name || '')})">${esc(tr('', 'Rename'))}</button>
        </div>
      </div>
      ${tunViz({
        state: bagherLinked ? 'ok' : (bagherRun ? 'warn' : 'down'),
        here: tr('', 'This server'), hereSub: tr('', b.role === 'foreign' ? 'Foreign' : 'Iran'),
        there: b.name || tr('', b.role === 'foreign' ? 'Iran server' : 'Foreign server'), thereSub: b.remote_host || '',
        tags: [['Bagher', 'eng'], ['SSH', ''], [b.udp ? 'UDP' : '', 'udp']],
        lat: (typeof b.latency_ms === 'number' && b.latency_ms > 0) ? b.latency_ms.toFixed(0) + ' ms' : null,
        rate: null, ports: Array.isArray(b.ports) ? b.ports : [],
      })}
      <div class="det-grid">
        <div class="det-card">
          <div class="det-card-head">${ICO_SRV} <span>Bagher Node</span></div>
          <div class="det-row"><span class="det-k">Foreign Endpoint</span><span class="det-v mono">${esc(b.remote_host || '—')}</span></div>
          <div class="det-row"><span class="det-k">Role</span><span class="det-v mono">${esc(roleLabel)}</span></div>
          <div class="det-row"><span class="det-k">Forwarded</span><span class="det-v mono">${esc(fwdPorts)}</span></div>
        </div>
        <div class="det-card">
          <div class="det-card-head"><span>Link Status</span></div>
          <div class="det-row"><span class="det-k">Service</span><span class="det-v"><span class="badge ${bagherRun ? 'ok' : 'err'}"><span class="dot"></span>${esc(tr('', bagherRun ? 'Running' : 'Stopped'))}</span></span></div>
          <div class="det-row"><span class="det-k">Session</span><span class="det-v"><span class="badge ${bagherLinked ? 'ok' : (bagherRun ? 'warn' : 'dim')}"><span class="dot"></span>${esc(tr('', bagherLinked ? 'Connected' : 'Not connected'))}</span></span></div>
          <div class="det-row"><span class="det-k">Latency</span><span class="det-v mono">${(typeof b.latency_ms === 'number' && b.latency_ms > 0) ? (b.latency_ms.toFixed(1) + ' ms') : '—'}</span></div>
          ${b.last_error && !bagherLinked ? `<div class="det-row"><span class="det-k">Last error</span><span class="det-v det-ports" data-no-i18n>${esc(String(b.last_error).slice(0, 160))}</span></div>` : ''}
        </div>
        ${linksHtml}
      </div>
      <div class="tc-acts u-flex u-wrap u-gap-8 u-mt-4">
        ${b.role === 'foreign' ? '' : `<button class="hashem-btn hashem-btn-secondary" onclick="openBagherQuickEdit()">${esc(tr('', 'Quick Edit'))}</button>
        <button class="hashem-btn hashem-btn-secondary" onclick="bagherCopyBundleClick()">${esc(tr('', 'Copy Bundle'))}</button>`}
        ${bagherRun ? `<button class="hashem-btn hashem-btn-secondary" onclick="bagherStopTunnelClick()">${esc(tr('', 'Stop'))}</button>`
          : (b.role === 'foreign' ? '' : `<button class="hashem-btn hashem-btn-primary" onclick="bagherStartClick()">${esc(tr('', 'Start'))}</button>`)}
        ${b.dnat_conflict ? `<button class="hashem-btn hashem-btn-secondary" onclick="sshfwdClearDnatClick()">${esc(tr('', 'Clear DNAT Conflicts'))}</button>` : ''}
        <button class="hashem-btn hashem-btn-ghost" onclick="openBagherSetup()">${esc(tr('', 'Open in Setup'))}</button>
        <button class="hashem-btn hashem-btn-danger" onclick="cleanBagherTunnelClick()">${esc(tr('', 'Remove Bagher'))}</button>
      </div>
    </div>`;
  }

  const L = window._lastLocal || {};
  const hasMain = hasBaseTunnel(L);
  const isForeign = /foreign/i.test(L.role || '') || L.frp_svc === 'frpc' || L.frp_svc === 'backhaul-client';
  const lbl = $('peerCardsLabel');
  const hubCards = hubCardsHtml(tunHubCache || []);
  if (lbl) lbl.classList.toggle('hidden', !(peers && peers.length) && !bagherCardHtml && !hubCards);
  renderCarriers();
  if (!peers || !peers.length) {
    if (bagherCardHtml || hubCards) {
      box.innerHTML = bagherCardHtml + hubCards;
    } else if (!hasMain && !(tunG6Cache || []).length && !((typeof _g6 !== 'undefined' && _g6 && _g6.links) || []).length) {
      // Nothing on this server yet: one clear next step instead of empty cards.
      // (IPv6 GRE links have their own cards below: renderG6)
      box.innerHTML = '<div class="u-col-full">' + stateEmpty({ title: tr('', 'No tunnel on this server yet'), msg: tr('', 'Set one up from the Setup tab. It takes about a minute on each server.'), actionKey: 'setup', actionLabel: tr('onb_go', 'Open Setup'), icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M13 2L3 14h7l-1 8 10-12h-7l1-8z"/></svg>' }) + '</div>';
    } else {
      // A foreign server has exactly one tunnel; only the Iran hub adds more.
      box.innerHTML = isForeign ? '' : '<p class="tun-empty-hint">' + esc(tr('', 'More foreign servers can be added from Setup → Add another foreign server.')) + '</p>';
    }
    return;
  }
  // unit / interface names (gre-t2, backhaul-server-2) are names, never translated
  const stBadge = (ok, label) => `<span class="badge ${ok ? 'ok' : 'err'}"><span class="dot"></span><bdi data-no-i18n>${esc(label)}</bdi></span>`;
  box.innerHTML = bagherCardHtml + peers.map(p => {
    const up = !!(p.gre_up || p.frp_up);
    const nm = p.name || ('peer-' + p.id);
    const traffic = (p.rx != null && p.tx != null)
      ? ('↓ ' + fmtBytes(p.rx) + ' · ↑ ' + fmtBytes(p.tx))
      : 'N/A';
    const isBh = p.engine === 'backhaul' || (p.frps_svc && p.frps_svc.includes('backhaul') && p.no_gre);
    const isGreBh = p.engine === 'gre-backhaul' || (p.frps_svc && p.frps_svc.includes('backhaul') && !p.no_gre);
    const engBadge = engineBadge(isBh ? 'backhaul' : isGreBh ? 'gre-backhaul' : 'frp');
    const transBadge = p.transport ? `<span class="badge dim">${esc(p.transport)}</span>` : '';
    const fwdPorts = compactPorts(p.raw_ports || p.ports).join(', ') || '—';
    const greIfLabel = isBh ? 'N/A (Standalone)' : (p.gre_if || 'gre-t' + p.id);
    const svcTitle = (isBh || isGreBh) ? 'Backhaul & Traffic' : 'FRP & Traffic';
    return `<div class="tunnel-card peer-card u-peer-card-wide" id="peer-card-${p.id}">
      <div class="tc-header u-flex-wrap-gap8">
        <div class="u-flex-center-gap10">
          <span class="status-indicator ${up ? 'active' : 'offline'}"><span class="dot"></span></span>
          <b class="u-fs-16-tx">${esc(nm)}</b>
          <span class="qs-hint mono">#${p.id}</span>
          ${engBadge}
          ${transBadge}
          ${(() => { // the header follows the link's health: a running service without its session is not "active"
            const v = vizState(p) || (up ? 'ok' : 'down');
            return `<span class="badge ${v === 'ok' ? 'ok' : v === 'warn' ? 'warn' : 'err'}"><span class="dot"></span>${esc(tr('', v === 'ok' ? 'active' : v === 'warn' ? 'degraded' : 'down'))}</span>`;
          })()}
          ${frpOnly(!isBh, p) ? frpOnlyBadge() : ''}
          <button type="button" class="hashem-btn hashem-btn-ghost u-btn-30" onclick="editPeerPortsClick(${p.id})">${esc(tr('', 'Rename'))}</button>
        </div>
      </div>
      ${tunViz({
        state: vizState(p) || (up ? 'ok' : 'down'),
        here: tr('', 'Iran server'), hereSub: p.local_pub || '',
        there: nm, thereSub: p.remote_pub || '',
        tags: [[isBh || isGreBh ? 'Backhaul' : 'FRP', 'eng'], [p.transport || '', ''], [isBh ? '' : 'GRE', 'gre']],
        gre: !isBh, lat: linkPing(p).ok ? linkPing(p).txt : null, rate: linkRate('p' + p.id, p.rx, p.tx, _statusCountersAt),
        ports: compactPorts(p.raw_ports || p.ports),
      })}
      <div class="det-grid">
        <div class="det-card">
          <div class="det-card-head">${ICO_SRV} <span>Foreign Server</span></div>
          <div class="det-row"><span class="det-k">Foreign IP</span><span class="det-v mono">${esc(p.remote_pub || '—')}<button type="button" class="det-copy" data-copy="${esc(p.remote_pub || '')}" title="Copy" aria-label="Copy">⧉</button></span></div>
          <div class="det-row"><span class="det-k">Iran IP</span><span class="det-v mono">${esc(p.local_pub || '—')}<button type="button" class="det-copy" data-copy="${esc(p.local_pub || '')}" title="Copy" aria-label="Copy">⧉</button></span></div>
          <div class="det-row"><span class="det-k">Forwarded</span><span class="det-v" title="${esc(fwdPorts)}">${portCount(fwdPorts)}<button type="button" class="det-copy u-ml-5" onclick="editPeerPortsClick(${p.id})" title="Edit Ports" aria-label="Edit ports"><svg class="i" aria-hidden="true"><use href="#i-edit"/></svg></button></span></div>
        </div>
        ${isBh ? '' : `<div class="det-card">
          <div class="det-card-head">${ICO_GRE} <span>GRE Tunnel</span></div>
          <div class="det-row"><span class="det-k">Interface</span><span class="det-v">${stBadge(p.gre_up, greIfLabel)}</span></div>
          <div class="det-row"><span class="det-k">GRE Inner</span><span class="det-v mono">${esc(p.local_gre || '?') + ' ⇄ ' + esc(p.peer_gre || '?')}</span></div>
          <div class="det-row"><span class="det-k">Ping / Latency</span><span class="det-v">${pingBadge(p)}</span></div>
        </div>`}
        <div class="det-card">
          <div class="det-card-head">${(isBh || isGreBh) ? '<svg class="i" aria-hidden="true"><use href="#i-bolt"/></svg>' : ICO_FRP} <span>${svcTitle}</span></div>
          <div class="det-row"><span class="det-k">Service</span><span class="det-v">${stBadge(p.frp_up, p.frps_svc || 'service')}</span></div>
          <div class="det-row"><span class="det-k">Control Port</span><span class="det-v mono">${esc(String(p.frp_port || '—'))}<button type="button" class="det-copy" data-copy="${esc(String(p.frp_port || ''))}" title="Copy" aria-label="Copy">⧉</button></span></div>
          <div class="det-row"><span class="det-k">Traffic</span><span class="det-v mono">${esc(traffic)}</span></div>
          ${isBh ? `<div class="det-row"><span class="det-k">Ping / Latency</span><span class="det-v">${pingBadge(p)}</span></div>` : ''}
        </div>
      </div>
      <div class="peer-acts u-peer-acts-bar">
        ${isBh ? '' : `<button class="hashem-btn hashem-btn-secondary u-btn-30" data-peer-act="ping-${p.id}" onclick="peerAct('ping', ${p.id})">${esc(tr('', 'Ping'))}</button>`}
        <button class="hashem-btn hashem-btn-secondary u-btn-30" onclick="openSwap(${p.id})">${esc(tr('', 'Swap carrier'))}</button>
        <button class="hashem-btn hashem-btn-secondary u-btn-30" onclick="editPeerPortsClick(${p.id})">${esc(tr('', 'Edit Tunnel'))}</button>
        <button class="hashem-btn hashem-btn-secondary u-btn-30" onclick="showPeerToken(${p.id}, ${jsArg(nm)})">${esc(tr('', 'Copy Bundle'))}</button>
        ${isBh ? '' : `<button class="hashem-btn hashem-btn-secondary u-btn-30" data-peer-act="restart-gre-${p.id}" onclick="peerAct('restart-gre', ${p.id})">${esc(tr('', 'Restart GRE'))}</button>`}
        <button class="hashem-btn hashem-btn-secondary u-btn-30" data-peer-act="restart-engine-${p.id}" onclick="peerAct('restart-engine', ${p.id})">${esc(tr('', 'Restart Service'))}</button>
        <button class="hashem-btn hashem-btn-danger peer-remove-btn u-btn-30" data-peer-remove="${p.id}" onclick="peerRemoveClick(${p.id}, ${jsArg(nm)})">${esc(tr('', 'Remove'))}</button>
      </div>
      <div id="peer-confirm-${p.id}" class="peer-confirm warnbox hidden"></div>
    </div>`;
  }).join('');
  box.querySelectorAll('[data-copy]').forEach(b => {
    b.onclick = () => {
      const v = b.dataset.copy;
      (navigator.clipboard ? navigator.clipboard.writeText(v) : Promise.reject())
        .then(() => { b.textContent = '✓'; b.classList.add('ok'); setTimeout(() => { b.textContent = '⧉'; b.classList.remove('ok'); }, 1200); })
        .catch(() => toastWarn('copy failed', v));
    };
  });
}
// A foreign server's other Iran hubs, one card each, as the tunnel to its
// first hub has.
function hubCardsHtml(hubs) {
  const row = (k, v) => `<div class="det-row"><span class="det-k">${esc(tr('', k))}</span><span class="det-v mono">${esc(v || '—')}</span></div>`;
  return hubs.map(h => {
    const v = vizState(h) || (h.frp_up ? 'ok' : 'down'), bh = /backhaul/.test(h.engine || '');
    const p = linkPing(h), ports = compactPorts(h.ports);
    return `<div class="tunnel-card peer-card u-peer-card-wide" id="peer-card-${esc(h.id)}">
      <div class="tc-header u-flex-wrap-gap8">
        <div class="u-flex-center-gap10">
          <span class="status-indicator ${h.frp_up ? 'active' : 'offline'}"><span class="dot"></span></span>
          <b class="u-fs-16-tx" data-no-i18n>${esc(h.name)} · ${esc(h.remote_pub || '')}</b>
          ${h.no_gre && !bh ? '<span class="badge dim" data-no-i18n>FRP</span>' : engineBadge(h.engine || 'frp')}
          <span class="badge ${v === 'ok' ? 'ok' : v === 'warn' ? 'warn' : 'err'}"><span class="dot"></span>${esc(tr('', v === 'ok' ? 'active' : v === 'warn' ? 'degraded' : 'down'))}</span>
        </div>
      </div>
      ${tunViz({ state: v, here: tr('', 'This server'), hereSub: tr('', 'Foreign'), there: h.name, thereSub: h.remote_pub || '',
        tags: [[bh ? 'Backhaul' : 'FRP', 'eng'], [h.no_gre ? '' : 'GRE', 'gre']], gre: !h.no_gre, lat: p.ok ? p.txt : null,
        rate: linkRate('p' + h.id, h.rx, h.tx, _statusCountersAt), ports })}
      <div class="det-grid">
        <div class="det-card">
          <div class="det-card-head">${ICO_SRV} <span>${esc(tr('', 'Iran Server'))}</span></div>
          ${row('Iran IP', h.remote_pub)}${row('Control Port', h.port ? String(h.port) : '')}${row('Forwarded', ports.join(', '))}
        </div>
        <div class="det-card">
          <div class="det-card-head">${bh ? '<svg class="i" aria-hidden="true"><use href="#i-bolt"/></svg>' : ICO_FRP} <span>${esc(tr('', bh ? 'Backhaul & Traffic' : 'FRP & Traffic'))}</span></div>
          ${row('Service', h.frps_svc)}${h.no_gre ? '' : row('Interface', h.gre_if)}${row('Traffic', h.rx != null ? '↓ ' + fmtBytes(h.rx) + ' · ↑ ' + fmtBytes(h.tx) : 'N/A')}
        </div>
      </div>
      <div class="peer-acts u-peer-acts-bar">
        <button class="hashem-btn hashem-btn-danger u-btn-30" onclick="clLeaveHub(${parseInt(String(h.id).slice(4), 10)},${jsArg(h.name)})">${esc(tr('', 'Remove'))}</button>
      </div>
    </div>`;
  }).join('');
}
// Two-step remove (inline confirm, no modal): 1st click arms 5s + Undo,
// 2nd click while armed deletes. Same from Tunnel tab or Dashboard summary.
function peerRemoveClick(peerId, name) {
  const armed = document.querySelector(`[data-peer-remove="${peerId}"].armed`);
  if (armed) removePeer(peerId, name);
  else armRemovePeer(peerId, name);
}
// Signature: the topbar names the link itself: this server ⇄ the other side · engine ·
// latency, with one live dot. Values sit in <bdi> so they keep their order in Persian.
const LS_ENGINE = { frp: 'GRE + FRP', backhaul: 'Backhaul (no GRE)', 'gre-backhaul': 'Backhaul (with GRE)', bagher: 'Bagher', g6fwd: 'IPv6 GRE + FRP' };
// The topbar names this server (hostname and public IP): with several
// servers open it tells them apart. A click copies the IP.
function tbHostSet(sv) {
  const b = $('tbHost');
  if (!b) return;
  const ip = (sv && sv.public_ip) || '', host = (sv && sv.hostname) || '';
  b.hidden = !ip && !host;
  $('tbHostTxt').textContent = [host, ip].filter(Boolean).join(' · ');
  b.dataset.ip = ip;
  b.disabled = !ip;
}
(function initTbHost() {
  const b = $('tbHost');
  if (b) b.onclick = () => copyTextSafe(b.dataset.ip, tr('', 'Copied'), b.dataset.ip);
})();
function linkStrip(s) {
  const el = $('roleLine');
  if (!el || !s) return;
  const L = s.local || {}, peers = s.peers || [];
  if (window._hashemEmpty === true) {
    el.innerHTML = '<span class="ls-dot" aria-hidden="true"></span>' + esc(tr('x_notcfg', 'Not configured'));
    el.title = '';
    return;
  }
  const hubs = hubLinks(s.hubs).concat(g6Links(s.g6));
  const iran = /iran/i.test(L.role || g6Role(s.g6)) || L.frp_svc === 'frps' || peers.length > 0;
  const here = iran ? tr('x002', 'Iran') : tr('x003', 'Foreign');
  // the tunnel made in Setup is a server too: it sits beside the peers, not among them
  const others = peers.concat(hubs);
  const nSrv = others.length + (others.length && hasBaseTunnel(L) ? 1 : 0);
  const there = nSrv > 1 ? nSrv + ' ' + tr('ls_servers', 'servers')
    : (hubs[0] && (hubs[0].name || hubs[0].remote_pub)) || (peers[0] && (peers[0].name || peers[0].remote_pub)) || L.remote_pub || L.gre_peer || (iran ? tr('x003', 'Foreign') : tr('x002', 'Iran'));
  // With several foreign servers the engine and latency would be the first
  // tunnel's alone: the Dashboard shows each server's, so leave them out here.
  const eng = nSrv > 1 ? '' : (LS_ENGINE[L.engine || L.tunnel_engine] || '');
  const up = !!(L.frp_up || (L.gre && L.gre.exists) || others.some(p => p.frp_up || p.gre_up));
  // a live session is healthy even unpinged: the server pings only links
  // without one (snapshot.go), so ping_ok alone would show a working tunnel weak
  const good = o => o.ping_ok || o.health_state === 'healthy';
  const pinged = good(L) || others.some(good);
  const lat = L.ping_ok && parseFloat(L.ping_ms) > 0 ? parseFloat(L.ping_ms)
    : (L.health_state === 'healthy' && L.latency_ms > 0 ? L.latency_ms : 0);
  const ms = lat && nSrv <= 1 ? Math.round(lat) + ' ms' : '';
  const state = up ? (pinged ? 'ok' : 'warn') : 'err';
  const globe = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>';
  const bolt = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 2 4 14h7l-1 8 9-12h-7z"/></svg>';
  const slow = lat > 150;
  const stateTxt = up ? tr('ls_up', 'Tunnel up') : tr('ls_down', 'Tunnel down');
  // this server, the wire (its state), the other side; then the engine and latency
  el.innerHTML = '<span class="ls-link"><span class="ls-end here"><span class="ls-dot ' + state + '" aria-hidden="true"></span><bdi>' + esc(here) + '</bdi></span>' +
    '<span class="ls-wire ' + state + '" role="img" aria-label="' + esc(stateTxt) + '"></span>' +
    '<span class="ls-end there' + (/^[0-9a-f.:]+$/i.test(there) ? ' ip' : '') + '">' + globe + '<bdi>' + esc(there) + '</bdi></span></span>' +
    (eng ? '<span class="ls-chip eng"><bdi>' + esc(eng) + '</bdi></span>' : '') +
    (ms ? '<span class="ls-chip ms' + (slow ? ' slow' : '') + '">' + bolt + '<bdi>' + esc(ms) + '</bdi></span>' : '');
  el.title = stateTxt;
}
// The tunnel made in Setup exists and has no card of its own among the peers
// (base_peer: it is recorded as that peer).
function hasBaseTunnel(st) {
  if (!st || st.base_peer) return false;
  return !!((st.gre && st.gre.exists) || (st.proxies || []).length || st.frp_up || st.frp_svc);
}
// Engine of the base tunnel: recorded, else derived from the running unit.
function tunEngine(st) {
  if (!st) return '';
  const svc = st.frp_svc || '';
  if (st.engine || st.tunnel_engine) return st.engine || st.tunnel_engine;
  if (svc.startsWith('backhaul')) return st.gre && st.gre.exists ? 'gre-backhaul' : 'backhaul';
  return (svc || (st.gre && st.gre.exists)) ? 'frp' : '';
}
// The other end of a /30 GRE pair ("10.10.10.2/30" -> "10.10.10.1"), as
// grePeerInner in tunnel.go.
function greMate(cidr) {
  const p = String(cidr || '').split('/')[0].split('.');
  if (p.length !== 4) return '';
  const last = parseInt(p[3], 10);
  if (isNaN(last)) return '';
  p[3] = String(last % 2 === 0 ? last - 1 : last + 1);
  return p.join('.');
}
function renderTunnel(st) {
  const gre = st.gre || {};
  const hasMain = hasBaseTunnel(st);
  const others = (tunPeerCache || []).length + (tunHubCache || []).length + (tunG6Cache || []).length;
  const anyTunnel = hasMain || others > 0;
  const up = !!(gre.exists || st.frp_up);
  const eng = tunEngine(st);
  const usesGre = eng === 'frp' || eng === 'gre-backhaul' || !!gre.exists;
  const isIran = /iran/i.test(st.role || '') || st.frp_svc === 'frps' || (st.frp_svc || '').startsWith('backhaul-server');
  const bhSvc = (st.frp_svc || '').startsWith('backhaul');
  const d = $('tunnelDot');
  if (d) {
    const on = up || [...(tunPeerCache || []), ...(tunHubCache || []), ...(tunG6Cache || [])].some(p => p.gre_up || p.frp_up);
    d.className = 'status-indicator ' + (!anyTunnel ? '' : (on ? 'active' : 'offline'));
    $('tunnelDotTxt').textContent = !anyTunnel ? tr('', 'Not set up') : tr('', on ? 'Up' : 'Down');
  }
  const svcBadge = st.frp_up
    ? `<span class="badge ok"><span class="dot"></span><bdi data-no-i18n>${esc(st.frp_svc || 'frp')}</bdi></span>`
    : `<span class="badge err"><span class="dot"></span><bdi data-no-i18n>${esc(st.frp_svc || 'service')}</bdi> · ${esc(tr('', 'stopped'))}</span>`;
  const ports = compactPorts(tunnelPortEntries(st)).join(', ') || '—';
  // the user's name for the other server when there is one
  const title = (st.name || tr('', 'Tunnel')) + (st.remote_pub ? ' · ' + st.remote_pub : '');
  let mainRate = linkRate('main', st.rx, st.tx, _statusCountersAt);
  const dashT = window._lastDash && window._lastDash.traffic;
  if (!mainRate && st.rx == null && !(tunPeerCache || []).length && dashT && dashT.speed_down != null) mainRate = { dn: dashT.speed_down, up: dashT.speed_up };
  const mainPing = linkPing(st);
  const mainViz = !hasMain ? '' : tunViz({
    state: vizState(st) || (up ? 'ok' : 'down'),
    here: tr('', 'This server'), hereSub: tr('', isIran ? 'Iran' : 'Foreign') + (st.local_pub ? ' · ' + st.local_pub : ''),
    there: st.name || tr('', isIran ? 'Foreign server' : 'Iran server'), thereSub: st.remote_pub || gre.peer_ip || st.gre_peer || '',
    tags: [[bhSvc ? 'Backhaul' : 'FRP', 'eng'], [eng !== 'frp' ? st.transport : '', ''], [usesGre ? 'GRE' : '', 'gre']],
    gre: usesGre, lat: mainPing.ok ? mainPing.txt : null, rate: mainRate,
    ports: compactPorts(tunnelPortEntries(st)),
  });
  // Rows shared with the peer cards: both public IPs (copyable), both GRE
  // inner ends, the control port (copyable) and the traffic totals.
  const copyBtn = v => `<button type="button" class="det-copy" data-copy="${esc(String(v))}" title="Copy" aria-label="Copy">⧉</button>`;
  const herePub = st.local_pub || gre.local || '';
  const otherPub = st.remote_pub || gre.peer_ip || st.gre_peer || '';
  const ipRow = (k, v) => `<div class="det-row"><span class="det-k">${esc(tr('', k))}</span><span class="det-v mono">${esc(v || '—')}${v ? copyBtn(v) : ''}</span></div>`;
  const innerHere = String(gre.inner || '').split('/')[0];
  const innerPair = innerHere ? innerHere + ' ⇄ ' + (greMate(gre.inner) || '?') : '—';
  const ctlPort = st.frp_port || st.bind_port || 0;
  const mainTraffic = (st.rx != null && st.tx != null) ? ('↓ ' + fmtBytes(st.rx) + ' · ↑ ' + fmtBytes(st.tx)) : 'N/A';
  // Main tunnel card: the same detail rows as a peer card. GRE rows only where
  // the engine uses GRE (a standalone Backhaul server has no gre-tunnel).
  const mainCard = !hasMain ? '' : `
    <div class="tunnel-card peer-card main-card u-peer-card-wide" id="peer-card-main">
      <div class="tc-header u-flex-wrap-gap8">
        <div class="u-flex-center-gap10">
          <span class="status-indicator ${up ? 'active' : 'offline'}"><span class="dot"></span></span>
          <b class="u-fs-16-tx" data-no-i18n>${esc(title)}</b>
          ${eng ? engineBadge(eng) : ''}
          ${st.transport ? '<span class="badge dim" data-no-i18n>' + esc(st.transport) + '</span>' : ''}
          ${(() => { // same as a peer card: the header follows the link's health
            const v = vizState(st) || (up ? 'ok' : 'down');
            return `<span class="badge ${v === 'ok' ? 'ok' : v === 'warn' ? 'warn' : 'err'}"><span class="dot"></span>${esc(tr('', v === 'ok' ? 'active' : v === 'warn' ? 'degraded' : 'down'))}</span>`;
          })()}
          ${frpOnly(usesGre, st) ? frpOnlyBadge() : ''}
          <button type="button" class="hashem-btn hashem-btn-ghost u-btn-30" onclick="renameLink('main', ${jsArg(st.name || '')})">${esc(tr('', 'Rename'))}</button>
        </div>
      </div>
      ${mainViz}
      <div class="det-grid">
        <div class="det-card">
          <div class="det-card-head">${ICO_SRV} <span>${esc(tr('', isIran ? 'Foreign Server' : 'Iran Server'))}</span></div>
          ${ipRow('Foreign IP', isIran ? otherPub : herePub)}
          ${ipRow('Iran IP', isIran ? herePub : otherPub)}
          <div class="det-row"><span class="det-k">${esc(tr('', 'Forwarded'))}</span><span class="det-v" title="${esc(ports)}">${portCount(ports)}<button type="button" class="det-copy u-ml-5" onclick="editMainPortsClick()" title="Edit Ports" aria-label="Edit ports"><svg class="i" aria-hidden="true"><use href="#i-edit"/></svg></button></span></div>
        </div>
        ${usesGre ? `<div class="det-card">
          <div class="det-card-head">${ICO_GRE} <span>${esc(tr('', 'GRE Tunnel'))}</span></div>
          <div class="det-row"><span class="det-k">${esc(tr('', 'Interface'))}</span><span class="det-v"><span class="badge ${gre.exists ? 'ok' : 'err'}"><span class="dot"></span><bdi data-no-i18n>${esc(gre.name || 'gre-tunnel')}</bdi>${gre.exists ? '' : ' · ' + esc(tr('', 'missing'))}</span></span></div>
          <div class="det-row"><span class="det-k">${esc(tr('', 'GRE Inner'))}</span><span class="det-v mono">${esc(innerPair)}</span></div>
          <div class="det-row"><span class="det-k">${esc(tr('', 'Ping / Latency'))}</span><span class="det-v">${pingBadge(st)}</span></div>
        </div>` : ''}
        <div class="det-card">
          <div class="det-card-head">${bhSvc ? '<svg class="i" aria-hidden="true"><use href="#i-bolt"/></svg>' : ICO_FRP} <span>${esc(tr('', bhSvc ? 'Backhaul & Traffic' : 'FRP & Traffic'))}</span></div>
          <div class="det-row"><span class="det-k">${esc(tr('', 'Service'))}</span><span class="det-v">${svcBadge}</span></div>
          <div class="det-row"><span class="det-k">${esc(tr('', 'Control Port'))}</span><span class="det-v mono">${esc(String(ctlPort || '—'))}${ctlPort ? copyBtn(ctlPort) : ''}</span></div>
          <div class="det-row"><span class="det-k">${esc(tr('', 'Traffic'))}</span><span class="det-v mono">${esc(mainTraffic)}</span></div>
          ${usesGre ? '' : `<div class="det-row"><span class="det-k">${esc(tr('', 'Ping / Latency'))}</span><span class="det-v">${pingBadge(st)}</span></div>`}
        </div>
      </div>
      <div class="peer-acts u-peer-acts-bar">
        ${usesGre ? `<button class="hashem-btn hashem-btn-secondary u-btn-30" data-peer-act="ping-0" onclick="peerAct('ping', 0)">${esc(tr('', 'Ping'))}</button>` : ''}
        ${st.carrier_id ? `<button class="hashem-btn hashem-btn-secondary u-btn-30" onclick="openSwap(0)">${esc(tr('', 'Swap carrier'))}</button>` : ''}
        <button class="hashem-btn hashem-btn-secondary u-btn-30" onclick="editMainPortsClick()">${esc(tr('', 'Edit Tunnel'))}</button>
        ${isIran ? `<button class="hashem-btn hashem-btn-secondary u-btn-30" onclick="copyMainIranBundle()">${esc(tr('', 'Copy Bundle'))}</button>` : ''}
        ${usesGre ? `<button class="hashem-btn hashem-btn-secondary u-btn-30" data-peer-act="restart-gre-0" onclick="peerAct('restart-gre', 0)">${esc(tr('', 'Restart GRE'))}</button>` : ''}
        ${st.frp_svc ? `<button class="hashem-btn hashem-btn-secondary u-btn-30" data-peer-act="restart-engine-0" onclick="peerAct('restart-engine', 0)">${esc(tr('', 'Restart Service'))}</button>` : ''}
        <button class="hashem-btn hashem-btn-danger peer-remove-btn u-btn-30" data-peer-remove="main" onclick="peerRemoveClick('main', ${jsArg(title)})">${esc(tr('', 'Remove'))}</button>
      </div>
      <div id="peer-confirm-main" class="peer-confirm warnbox hidden"></div>
    </div>`;
  $('tunnel').innerHTML = mainCard;
  $('tunnel').querySelectorAll('[data-copy]').forEach(b => {
    b.onclick = () => {
      const v = b.dataset.copy;
      (navigator.clipboard ? navigator.clipboard.writeText(v) : Promise.reject())
        .then(() => { b.textContent = '✓'; b.classList.add('ok'); setTimeout(() => { b.textContent = '⧉'; b.classList.remove('ok'); }, 1200); })
        .catch(() => toastWarn('copy failed', v));
    };
  });
  window._lastLocal = st;

  // Server-wide actions only once a tunnel exists; Carrier only where GRE runs.
  const acts = $('tunnelActs');
  if (acts) acts.classList.toggle('hidden', !anyTunnel);
  // With several tunnels each is removed from its own card.
  if ($('removeTunnelBtn')) $('removeTunnelBtn').classList.toggle('hidden', !hasMain || others > 0);
  const hint = $('tuneHint');
  if (hint) hint.classList.toggle('hidden', !anyTunnel);
  const cyc = $('tunnelCarrierCycleBtn');
  if (cyc) cyc.classList.toggle('hidden', !usesGre);
  const rb = $('restoreBtn');
  if (rb) rb.classList.toggle('hidden', !st.tune_backup);

  renderTunChips(st);
  renderCarriers();
}
// shared cache: refresh() fills it from /api/status before renderTunChips runs
let tunPeerCache = null;
let tunHubCache = null; // a foreign server's other Iran hubs, same poll
let tunG6Cache = null; // IPv6 GRE Forward links as tunnels (their cards: renderG6)
// Port lists. A tunnel's ports come as numbers (FRP forwards each port on
// its own) or as the entries of a Backhaul config ("1051-1060",
// "2083=8443", "1.2.3.4:443"). compactPorts shows them short: numbers that
// follow each other become a range, entries stay as written. portTotal
// counts the ports, every port of a range (so "1051-1060" is 10, not 1).
function portEntries(list) {
  return [].concat(list || []).flatMap(x => String(x).split(/[\s,]+/)).filter(x => x && x !== '—');
}
function compactPorts(list) {
  const nums = [], other = [];
  portEntries(list).forEach(x => { if (/^\d+$/.test(x)) nums.push(Number(x)); else if (!other.includes(x)) other.push(x); });
  const u = [...new Set(nums)].sort((a, b) => a - b), out = [];
  for (let i = 0; i < u.length;) {
    let j = i;
    while (j + 1 < u.length && u[j + 1] === u[j] + 1) j++;
    out.push(j > i ? u[i] + '-' + u[j] : String(u[i]));
    i = j + 1;
  }
  return out.concat(other);
}
function portTotal(list) {
  const seen = new Set();
  portEntries(list).forEach(x => {
    let left = x.split('=')[0];
    const c = left.lastIndexOf(':');
    if (c >= 0) left = left.slice(c + 1);
    const m = /^(\d+)(?:-(\d+))?$/.exec(left.trim());
    if (!m) return;
    const lo = +m[1], hi = m[2] ? +m[2] : lo;
    for (let n = lo; n <= hi && n <= 65535; n++) seen.add(n);
  });
  return seen.size;
}
// tunnelPortEntries: the first tunnel's ports as written. Backhaul keeps
// them in its own words (a range stays a range); FRP's proxies are names, so
// its numbers are used.
function tunnelPortEntries(o) {
  const bh = /backhaul/.test(String(o.engine || '')) || /backhaul/.test(String(o.frp_svc || o.svc || ''));
  return bh && (o.proxies || []).length ? o.proxies : (o.proxy_ports || []);
}
// "1020, 1030, 10000-10050" -> "53 ports": the full list overflowed the card;
// the port chips above the details show them.
function portCount(list) {
  const n = portTotal(list);
  return n ? `<span class="det-count">${n} ${esc(tr('', n === 1 ? 'port' : 'ports'))}</span>` : '—';
}
// One-line health chips per tunnel (compact status at a glance):
// legacy/base tunnel first, then every peer. Each chip shows live/dot,
// name, ping and traffic; clicking jumps to the peer row in the table.
// Compact by design: the Tunnel tab stays scannable with 5 peers.
// The chip states follow the link's health: a tunnel whose GRE ping goes
// unanswered but whose session is up (FRP only) is connected, not down.
function chipState(o) {
  const v = vizState(o) || ((o.frp_up || o.gre_up || (o.gre && o.gre.exists)) ? 'ok' : 'down');
  const p = linkPing(o);
  return { v, txt: p.ok ? p.txt : tr('', v === 'ok' ? 'connected' : v === 'warn' ? 'degraded' : 'down') };
}
function renderTunChips(st) {
  const box = $('tunChips');
  if (!box) return;
  const chips = [];
  if (hasBaseTunnel(st)) {
    // like the peers: its name and traffic (the service and port are on its card)
    const traffic = (st.rx != null && st.tx != null) ? ('↓ ' + fmtBytes(st.rx) + ' · ↑ ' + fmtBytes(st.tx)) : null;
    chips.push({
      key: 'main',
      name: firstName(st.name, st.remote_pub),
      up: chipState(st).v !== 'down',
      ping: chipState(st).txt,
      sub: traffic || ((st.frp_svc || 'frp') + ' :' + (st.frp_port || st.bind_port || '?')),
    });
  }
  [...(tunPeerCache || []), ...(tunHubCache || []), ...(tunG6Cache || [])].forEach((p, i) => {
    const cs = chipState(p);
    const traffic = (p.rx != null && p.tx != null)
      ? ('↓ ' + fmtBytes(p.rx) + ' · ↑ ' + fmtBytes(p.tx)) : null;
    chips.push({
      key: String(p.id ?? i),
      name: p.name || ('peer-' + (p.id ?? (i + 1))),
      up: cs.v !== 'down',
      ping: cs.txt,
      sub: traffic || (compactPorts(p.raw_ports || p.ports).join(', ') || '—'),
    });
  });
  // One tunnel: its card already says all of this.
  if (chips.length < 2) { box.innerHTML = ''; return; }
  box.innerHTML = chips.map(c =>
    `<button class="tun-chip" data-chip="${esc(c.key)}"><span class="ent-st ${c.up ? 'on' : 'off'}"><i></i></span><span>${esc(c.name)}</span><span class="qs-hint">${esc(c.ping)} · ${esc(c.sub)}</span></button>`
  ).join('');
  box.querySelectorAll('[data-chip]').forEach(b => b.onclick = () => {
    const target = g6CardOf(b.dataset.chip) || $('peer-card-' + b.dataset.chip) || $('peerCards');
    if (target && target.scrollIntoView) target.scrollIntoView({behavior: 'smooth', block: 'start'});
  });
}
async function refresh() {
  let ok = true;
  try {
    const s = await api('/api/status');
    _statusCountersAt = s.counters_at || null;
    // peers first: renderTunChips (called inside renderTunnel) reads the cache
    tunPeerCache = s.peers || null;
    tunHubCache = hubLinks(s.hubs);
    tunG6Cache = g6Links(s.g6);
    // the IPv6 GRE + FRP cards show the same live state and speed
    // (cards only, while the Tunnel tab shows them and no Edit form is open)
    try {
      const box = $('tunG6Cards'), tab = $('tab-tunnel');
      if (_g6 && box && tab && !tab.hidden && ![...box.querySelectorAll('[id^="g6Edit"]')].some(e => e.innerHTML)) g6RenderCards();
    } catch (_) { /* not loaded yet */ }
    renderTunnel(s.local);
    renderPeers(s.peers);
    updatePeerHints(s);
    if (typeof supObserve === 'function') supObserve(s);
    if (typeof uiObserve === 'function') uiObserve(s);
    linkStrip(s);
    tbHostSet(s.server);
    if (s.local) {
      const isForeign = /foreign/i.test(s.local.role || '') || (s.local.frp_svc === 'frpc');
      const ap = $('setupAddPeerStep');
      if (ap) ap.hidden = isForeign;
    }
  } catch(e) {
    reportErr('status', e);
    { const g0 = $('dashGrid'); if (g0) g0.classList.remove('dash-loading'); }
    const pc = $('peerCards');
    if (pc && !pc.children.length) pc.innerHTML = stateError(e.message, 'status');
    ok = false;
  }
  refreshDash();
  loadCarrier().catch(e => reportErr('carrier', e));
  return ok;
}
// The first GRE pair whose /30 overlaps nothing in used (addresses count as
// their /30, networks as written), as greFreePair in gre_pair.go.
function greFreePair(used) {
  const num = a => a.split('.').reduce((n, x) => n * 256 + (Number(x) || 0), 0);
  const range = u => {
    const [a, b] = String(u).split('/');
    const bits = b == null || Number(b) > 30 ? 30 : Number(b), size = 2 ** (32 - bits), at = Math.floor(num(a) / size) * size;
    return [at, at + size - 1];
  };
  const taken = used.map(range);
  for (let k = 0; k <= 209; k++) {
    const net = k === 0 ? '10.10.10.' : k <= 89 ? '10.1' + k + '.0.' : k <= 149 ? '172.30.' + (k - 89) + '.' : '192.168.' + (k + 41) + '.';
    const [lo, hi] = range(net + '2');
    if (!taken.some(t => t[0] <= hi && lo <= t[1])) return [net + '2', net + '1'];
  }
  return ['', ''];
}
// peer add-form: prefill Iran IP + suggest next control port / GRE pair
let setupDefaults = null;
async function updatePeerHints(s) {
  try {
    const d = setupDefaults || {};
    if (!$('pLocalPub').value) $('pLocalPub').value = d.local_public || '';
    const n = (s && s.peer_count) || 0;
    const hint = $('peerCountHint');
    if (hint) hint.textContent = docTpl('{0} / {1} tunnels', [n, (s && s.peer_max) || 10]);
    // Suggest a control port and GRE pair no tunnel here uses yet.
    const peers = (s && s.peers) || [], L = (s && s.local) || {};
    const usedPorts = new Set([L.frp_port, L.bind_port, ...peers.map(p => p.frp_port)].filter(Boolean).map(Number));
    const usedGre = [L.gre && L.gre.inner, ...peers.map(p => p.local_gre), ...peers.map(p => p.peer_gre), ...(d.gre_used || [])].filter(Boolean);
    let port = 7001;
    while (usedPorts.has(port)) port++;
    const pair = greFreePair(usedGre);
    if (!$('pFrpPort').value) $('pFrpPort').value = port;
    if (!$('pLocalGre').value && !$('pPeerGre').value) { $('pLocalGre').value = pair[0]; $('pPeerGre').value = pair[1]; }
  } catch(e) { reportErr('peers', e); }
}
$('addPeerBtn').onclick = async () => {
  const b = $('addPeerBtn');
  b.disabled = true;
  const oldTxt = b.textContent;
  b.innerHTML = '<span class="ent-spinner"></span> Adding…';
  $('peerToken').classList.add('hidden');
  $('peerWarn').classList.add('hidden');
  try {
    const pEng = $('pEngine') ? $('pEngine').value : 'frp';
    const pTrans = $('pTransport') ? $('pTransport').value : 'tcp';
    const body = {
      role: 'add-peer',
      engine: pEng,
      transport: pTrans,
      frp_transport: pEng === 'frp' ? pTrans : '',
      name: $('pName').value.trim(),
      local_public: $('pLocalPub').value.trim(),
      remote_public: $('pRemotePub').value.trim(),
      local_gre: $('pLocalGre') ? $('pLocalGre').value.trim() : '',
      peer_gre: $('pPeerGre') ? $('pPeerGre').value.trim() : '',
      frp_port: parseInt($('pFrpPort').value, 10),
      ports: $('pPorts').value,
      accept_udp: !!($('pAcceptUdp') && $('pAcceptUdp').checked && !$('wrapPeerUdp').classList.contains('hidden')),
      pool_on_clash: !!($('pPoolOnClash') && $('pPoolOnClash').checked),
      autogen: true,
    };
    let r;
    try {
      r = await api('/api/setup', body);
    } catch(e) {
      // 409 = port already served by another tunnel — show it inline,
      // same for a stale hashem.sh on this host (E-INSTALL-02 "Unknown command"):
      // tell the user to update instead of a bare failure.
      if (/already served|already used|peer table full/i.test(e.message)) {
        const w = $('peerWarn');
        w.innerHTML = '' + esc(e.message);
        w.classList.remove('hidden');
        toastWarn('pick a different port', e.code ? '[' + e.code + ']' : '');
        b.disabled = false;
        b.textContent = oldTxt;
        return;
      }
      if (/Unknown command|old version/i.test(e.message)) {
        const w = $('peerWarn');
        w.innerHTML = esc(e.message) + '<br>' + esc(tr('', 'Install the latest version in the Update tab, then add the server again.'));
        w.classList.remove('hidden');
        toastWarn('panel files outdated', e.code ? '[' + e.code + ']' : '');
        b.disabled = false;
        b.textContent = oldTxt;
        return;
      }
      throw e;
    }
    const out = $('peerOut');
    out.classList.remove('hidden');
    out.textContent = (r.steps || []).join('\n');
    if (r.bundle || r.token) renderBundleBox($('peerToken'), r.bundle || r.token);
    toastOk(tr('', 'Tunnel added'), $('pName').value.trim() || tr('', 'new server'));
    if (r.pools_made && r.pools_made.length) toastOk(tr('', 'Pool made'), tr('', 'Failover pool on port') + ' ' + r.pools_made.join(', '));
    ['pName', 'pRemotePub', 'pPorts', 'pFrpPort', 'pLocalGre', 'pPeerGre'].forEach(id => { $(id).value = ''; });
    refresh();
  } catch(e) { toastErr(tr('', 'Could not add the tunnel'), e.message); }
  b.disabled = false;
  b.textContent = oldTxt;
};
