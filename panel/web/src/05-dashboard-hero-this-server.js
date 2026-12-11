// ---- Dashboard hero: this server and every tunnel it holds, as one map ----
// Same language as the Tunnel tab's link diagram (tunViz): violet packets go
// out, blue packets come in, GRE is a violet tube, a link that is down is a
// red dashed wire.
const HT_ROW = 64, HT_MAX = 6;
function dashLinks(d, bObj, iran, foreign) {
  const L = [], st = window._lastLocal || {}, peers = d.peers || [], g = d.gre || {}, f = d.frp || {};
  const eng = String(d.active_engine || '').toLowerCase();
  const msOf = o => { const p = linkPing(o); return p.ok ? p.txt : ''; };
  if (!d.base_peer && (g.exists || f.up || f.svc)) {
    const up = !!(g.exists || f.up);
    // the dashboard's own counters (every 5 s, with the peers'): the 15 s
    // status poll left this speed behind Live traffic and stuck in between
    let rate = d.main_rx != null ? linkRate('main', d.main_rx, d.main_tx, d.counters_at)
      : linkRate('main', st.rx, st.tx, _statusCountersAt);
    const t = d.traffic || {};
    if (!rate && d.main_rx == null && st.rx == null && !peers.length && t.speed_down != null) rate = { dn: t.speed_down, up: t.speed_up };
    L.push({ key: 'main', name: peers.length ? firstName(d.main_name, '') : d.main_name || tr('', foreign ? 'Iran server' : 'Foreign server'),
      ip: d.remote_pub || g.peer || '', state: vizState(st) || (up ? 'ok' : 'down'),
      eng: /backhaul/.test(eng) || /^backhaul/.test(f.svc || '') ? 'Backhaul' : 'FRP', gre: !!g.exists,
      lat: msOf(st.health_state ? st : d), rate });
  }
  peers.forEach(p => {
    if (p.g6) {
      L.push({ key: String(p.id), name: p.name, ip: p.remote_pub || '', state: vizState(p) || ((p.gre_up || p.frp_up) ? 'ok' : 'down'),
        eng: p.frp ? G6_LABEL : 'IPv6 GRE', gre: true, lat: msOf(p), rate: linkRate('p' + p.id, p.rx, p.tx, d.counters_at) });
      return;
    }
    const bh = p.engine === 'backhaul' || p.engine === 'gre-backhaul' || /backhaul/.test(p.frps_svc || '');
    // a tunnel that leaves from another address of this server says which
    const via = p.local_pub && d.local_pub && p.local_pub !== d.local_pub ? p.local_pub : '';
    L.push({ key: String(p.id), name: p.name || ('peer-' + p.id), ip: p.remote_pub || '', via,
      state: vizState(p) || ((p.gre_up || p.frp_up) ? 'ok' : 'down'), eng: bh ? 'Backhaul' : 'FRP',
      gre: !(p.engine === 'backhaul' || p.no_gre), lat: msOf(p), rate: linkRate('p' + p.id, p.rx, p.tx, d.counters_at) });
  });
  if (bObj && (bObj.is_active || bObj.has_config || bObj.remote_host)) {
    // Bagher's speed from its port counters (bagher-1 the first link)
    const bc = d.bagher_counters || {};
    const bRate = (tag) => bc[tag] ? linkRate(tag, bc[tag][0], bc[tag][1], d.counters_at) : null;
    L.push({ key: 'bagher', name: bObj.name || 'Bagher', ip: bObj.remote_host || '',
      state: bObj.connected ? 'ok' : (bObj.is_active ? 'warn' : 'down'), eng: 'SSH', gre: false,
      lat: bObj.latency_ms > 0 ? Math.round(bObj.latency_ms) + 'ms' : '', rate: bRate('bagher-1') });
    // more foreign servers on the same Bagher hub
    (Array.isArray(bObj.links) ? bObj.links : []).forEach(l => L.push({ key: 'bagher' + l.id, name: l.name || 'Bagher ' + l.id,
      ip: l.remote_host || '', state: l.connected ? 'ok' : (l.is_active ? 'warn' : 'down'), eng: 'SSH', gre: false,
      lat: l.latency_ms > 0 ? Math.round(l.latency_ms) + 'ms' : '', rate: bRate('bagher-' + l.id) }));
  }
  // Xray tunnel links (their foreign end: "listening" waits for Iran)
  (d.xray || []).forEach(x => L.push({ key: 'xray' + x.id, name: x.name || ('Xray ' + x.id), ip: x.remote || '',
    state: x.link === 'up' ? 'ok' : (x.link === 'listening' || x.link === 'checking') ? 'warn' : 'down',
    eng: 'Xray · ' + xrWireName(x), gre: false, lat: x.ping_ms > 0 ? Math.round(x.ping_ms) + 'ms' : '',
    rate: linkRate('xray-' + x.id, x.rx, x.tx, d.counters_at) }));
  return L;
}
// xrWireName: a link's transport in a word (Reality, XHTTP, CDN, mKCP...).
function xrWireName(x) {
  if (x.cdn) return 'CDN';
  if (x.transport === 'raw' && x.security === 'reality') return 'Reality';
  return { xhttp: 'XHTTP', grpc: 'gRPC', ws: 'WS', httpupgrade: 'HTTPUpgrade', kcp: 'mKCP', raw: 'RAW' }[x.transport] || x.transport || '';
}
// gotoXrayLink opens the Xray tab at one link's card.
function gotoXrayLink(id) {
  goTab('xray');
  setTimeout(() => { const el = $('xrLink' + id); if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 400);
}
function heroTopo(links, hubName, hubIp) {
  const shown = links.slice(0, links.length > HT_MAX ? HT_MAX - 1 : HT_MAX);
  const more = links.length - shown.length;
  const rows = shown.length + (more ? 1 : 0), H = rows * HT_ROW, mid = H / 2;
  const now = Date.now() / 1000;
  const wire = (l, i) => {
    const y = i * HT_ROW + HT_ROW / 2;
    const d = `M0 ${mid} C130 ${mid} 170 ${y} 300 ${y}`;
    const pk = (cls, bps, dy) => {
      const dur = flowDur(bps);
      if (l.state === 'down' || !dur) return '';
      return `<path class="ht-pk ${cls}" d="${d}" transform="translate(0 ${dy})" style="animation-duration:${dur}s;animation-delay:${(-(now % dur)).toFixed(2)}s"/>`;
    };
    return `<g class="ht-w ht-${l.state}">${l.gre && l.state !== 'down' ? `<path class="ht-gre" d="${d}"/>` : ''}<path class="ht-base" d="${d}"/>`
      + pk('ht-up', l.rate && l.rate.up, -2.5) + pk('ht-dn', l.rate && l.rate.dn, 2.5) + '</g>';
  };
  const node = l => {
    const r = l.rate, meta = [];
    if (l.state === 'down') meta.push(`<span class="ht-err">${esc(tr('', 'No connection'))}</span>`);
    else {
      if (l.lat) meta.push(`<span class="ht-lat">${esc(l.lat)}</span>`);
      if (r) meta.push(`<span class="tv-dn">↓ ${esc(fmtRate(r.dn))}</span><span class="tv-up">↑ ${esc(fmtRate(r.up))}</span>`);
      if (l.via) meta.push(`<span class="ht-via" data-no-i18n>${esc(tr('', 'via') + ' ' + l.via)}</span>`);
    }
    return `<button type="button" class="ht-node ht-${l.state}" data-goto-link="${esc(l.key)}">
      <i class="ht-dot" aria-hidden="true"></i>
      <span class="ht-id"><b data-no-i18n>${esc(l.name)}</b><small data-no-i18n>${esc(l.ip)}</small></span>
      <span class="ht-tags"><span class="ht-eng" data-no-i18n>${esc(l.eng)}</span>${l.gre ? '<span class="ht-gre-tag">GRE</span>' : ''}</span>
      <span class="ht-meta">${meta.join('')}</span>
    </button>`;
  };
  return `<div class="hero-topo">
    <div class="hero-node ht-hub">
      <span class="hero-node-ic" aria-hidden="true">${ICO_SRV}</span>
      <span class="hero-node-name">${esc(hubName)}</span>
      ${String(hubIp).split(' · ').map(ip => `<span class="hero-node-ip" data-no-i18n>${esc(ip)}</span>`).join('')}
    </div>
    <svg class="ht-wires" viewBox="0 0 300 ${H}" preserveAspectRatio="none" height="${H}" aria-hidden="true">${shown.map(wire).join('')}${more ? wire({ state: 'more' }, shown.length) : ''}</svg>
    <div class="ht-nodes">${shown.map(node).join('')}${more ? `<button type="button" class="ht-node ht-more" data-goto-link="">+${more} ${esc(tr('', 'more'))}</button>` : ''}</div>
  </div>`;
}
// Scroll to a peer's full card (switches tab if needed).
function gotoPeerCard(peerId) {
  goTab('tunnel');
  requestAnimationFrame(() => {
    const el = g6CardOf(peerId) || $('peer-card-' + peerId);
    if (el && el.scrollIntoView) el.scrollIntoView({behavior: 'smooth', block: 'start'});
  });
}
