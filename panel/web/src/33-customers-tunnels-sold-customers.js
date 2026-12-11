// ---- Customers: tunnels sold to customers (customers.go) ----
// Each customer has a plan (end date, volume, speed) and one or more foreign
// servers; each foreign server gets a kit the customer runs there. The cards
// redraw every 10 s while the tab is open.
let _cust = null, custTimer = null, _custWiz = null;
const custState = c => !c.cut ? ['ok', tr('', 'Active')]
  : c.cut === 'expired' ? ['err', tr('', 'Plan ended')]
  : c.cut === 'quota' ? ['err', tr('', 'Volume used up')]
  : ['warn', tr('', 'Paused')];
const custStatusURL = c => location.origin + '/_hs/' + c.token;
const custDate = sec => new Date(sec * 1000).toLocaleDateString(currentLang === 'fa' ? 'fa-IR' : undefined, tzOpt({ year: 'numeric', month: 'short', day: 'numeric' }));
// the engines a sold link can run and their transports (as customers.go)
const CUST_ENGINES = {
  frp: { label: 'FRP', tr: ['tcp', 'websocket', 'kcp', 'quic'] },
  backhaul: { label: 'Backhaul', tr: ['tcp', 'tcpmux', 'ws', 'wsmux', 'wss', 'wssmux'] },
  xray: { label: 'Xray reverse', tr: ['reality', 'xhttp', 'grpc', 'kcp'] },
  'xray-direct': { label: 'Xray direct', tr: ['reality', 'xhttp', 'grpc', 'kcp'], dials: true },
  bagher: { label: 'Bagher (SSH)', tr: ['ssh'], dials: true },
};
const CUST_TR_LABEL = { tcp: 'TCP', websocket: 'WebSocket', kcp: 'KCP', quic: 'QUIC', tcpmux: 'TCP mux', ws: 'WS', wsmux: 'WS mux',
  wss: 'WSS', wssmux: 'WSS mux', reality: 'Reality', xhttp: 'XHTTP + Reality', grpc: 'gRPC + Reality' };
function custTrLabel(engine, t) { return (engine === 'xray' || engine === 'xray-direct') && t === 'kcp' ? 'mKCP (UDP)' : t === 'ssh' ? 'SSH' : (CUST_TR_LABEL[t] || t); }
function custEngLabel(l) { const e = CUST_ENGINES[l.engine || 'frp']; return (e ? tr('', e.label) : l.engine) + ' · ' + custTrLabel(l.engine || 'frp', l.transport) + (l.gre ? ' · GRE' : ''); }
// GRE wraps the links the foreign server dials in (as customers.go)
const custGreOK = eng => eng === 'frp' || eng === 'backhaul';
function custLinkDot(l, c) {
  if (l.await_reply) return ['var(--wr)', tr('', 'Waiting for the customer\'s reply code')];
  if (c.cut || !l.active) return ['var(--mu)', tr('', 'Stopped')];
  // a UDP control channel (KCP, QUIC, mKCP) shows no session to watch
  if (l.udp_ctrl && !l.linked) return ['var(--ok)', tr('', 'Running')];
  return l.linked ? ['var(--ok)', tr('', 'Connected')] : ['var(--wr)', tr('', 'Waiting for the foreign server')];
}
// custMap: this server on the left, a wire per foreign server with its state.
function custMap(c) {
  const links = c.links || [];
  const rows = links.map(l => {
    const [col, why] = custLinkDot(l, c);
    return `<div class="cs-link">
      <span class="cs-wire" style="--c:${col}" title="${esc(why)}" aria-hidden="true"></span>
      <div class="cs-node"><span class="tv-ico far">${ICO_GLOBE}</span><b>${esc(l.name || tr('', 'Foreign server') + ' ' + l.id)}</b>
        <small class="lm-num">${esc((l.ports || []).join(', '))}${l.udp ? ' · TCP+UDP' : ''} · ${esc(custEngLabel(l))}</small>
        <span class="cs-state" style="--c:${col}">${esc(why)}</span></div>
      <div class="cs-link-acts">
        <button type="button" class="hashem-btn hashem-btn-secondary u-btn-30" onclick="openCustKit(${c.id}, ${l.id})">${esc(tr('', 'Kit'))}</button>
        ${l.engine === 'bagher' ? `<button type="button" class="hashem-btn ${l.await_reply ? 'hashem-btn-primary' : 'hashem-btn-ghost'} u-btn-30" onclick="openCustReply(${c.id}, ${l.id})">${esc(tr('', 'Reply code'))}</button>` : ''}
        <button type="button" class="hashem-btn hashem-btn-ghost u-btn-30" onclick="openCustLink(${c.id}, ${l.id})" aria-label="${esc(tr('', 'Edit'))}">${esc(tr('', 'Edit'))}</button>
        ${links.length > 1 ? `<button type="button" class="hashem-btn hashem-btn-ghost u-btn-30" onclick="custLinkRemove(${c.id}, ${l.id})">${esc(tr('', 'Remove'))}</button>` : ''}
      </div></div>`;
  }).join('');
  return `<div class="cs-map"><div class="cs-hub"><span class="tv-ico">${ICO_SRV}</span><span>${esc(tr('', 'This server'))}<small class="lm-num">${esc(c.address || (_cust && _cust.address) || '')}</small></span></div>
    <div class="cs-links">${rows}</div></div>`;
}
function custRow(c) {
  const [cls, label] = custState(c);
  const used = c.used_rx + c.used_tx, q = c.quota_gb > 0 ? c.quota_gb * 1e9 : 0;
  const pct = q ? Math.min(100, used / q * 100) : 0;
  const meter = (p, k) => `<div class="lm-meter ${k}" aria-hidden="true"><i style="--p:${p.toFixed(1)}%"></i></div>`;
  const dl = c.days_left;
  const dpct = dl == null ? 0 : c.days > 0 ? Math.max(0, Math.min(100, dl / c.days * 100)) : 100;
  const days = `<div class="lm-box"><div class="lm-k"><span>${esc(tr('', 'Days left'))}</span><b class="lm-num">${dl == null ? '∞' : esc(String(dl))}</b></div>` +
    meter(dpct, dl == null ? 'inf' : dl <= 3 ? 'err' : dl <= 7 ? 'warn' : '') +
    `<div class="lm-sub">${dl == null ? esc(tr('', 'No end date')) : esc(tr('', 'Until') + ' ' + custDate(c.expires_at))}</div></div>`;
  const rate = c.rate_mbit > 0 ? c.rate_mbit : 0;
  const live = Math.max(c.speed_rx, c.speed_tx) * 8 / 1e6, lp = rate ? Math.min(100, live / rate * 100) : 0;
  const speed = `<div class="lm-box"><div class="lm-k"><span>${esc(tr('', 'Speed'))}</span><b class="lm-num">${rate ? esc(rate + ' Mbit/s') : esc(tr('', 'Unlimited'))}</b></div>` +
    meter(lp, rate ? (lp >= 95 ? 'warn' : '') : 'inf') +
    `<div class="lm-sub"><span class="lm-num">↓ ${esc(fmtMbit(c.speed_tx))} · ↑ ${esc(fmtMbit(c.speed_rx))}</span></div></div>`;
  const vol = `<div class="lm-box"><div class="lm-k"><span>${esc(tr('', 'Volume'))}</span><b class="lm-num">${q ? esc(fmtGB(used) + ' / ' + fmtGB(q)) : esc(fmtGB(used))}</b></div>` +
    meter(pct, q ? (c.cut === 'quota' || pct >= 100 ? 'err' : pct >= 90 ? 'warn' : '') : 'inf') +
    `<div class="lm-sub">${esc((q ? '' : tr('', 'No volume limit') + ' · ') + tr('', 'counted since') + ' ' + limDate(c.period_start))}</div></div>`;
  const acts = [
    `<button type="button" class="hashem-btn hashem-btn-secondary u-btn-30" onclick="openCustRenew(${c.id})">${esc(tr('', 'Renew'))}</button>`,
    c.cut === 'manual' ? `<button type="button" class="hashem-btn hashem-btn-secondary u-btn-30" onclick="custAction('resume', ${c.id})">${esc(tr('', 'Resume'))}</button>`
      : !c.cut ? `<button type="button" class="hashem-btn hashem-btn-ghost u-btn-30" onclick="custAction('cut', ${c.id})">${esc(tr('', 'Pause'))}</button>` : '',
    used > 0 ? `<button type="button" class="hashem-btn hashem-btn-ghost u-btn-30" onclick="custAction('reset', ${c.id})">${esc(tr('', 'Reset usage'))}</button>` : '',
    `<button type="button" class="hashem-btn hashem-btn-ghost u-btn-30" onclick="copyTextSafe(${jsArg(custStatusURL(c))}, ${jsArg(tr('', 'Status page link copied'))}, ${jsArg(c.name)})">${esc(tr('', 'Status page'))}</button>`,
    `<button type="button" class="hashem-btn hashem-btn-ghost u-btn-30" onclick="openCustLink(${c.id}, 0)">${esc(tr('', 'Add foreign server'))}</button>`,
    `<button type="button" class="hashem-btn hashem-btn-ghost u-btn-30" onclick="openCustEdit(${c.id})">${esc(tr('', 'Edit plan'))}</button>`,
    `<button type="button" class="hashem-btn hashem-btn-ghost u-btn-30" onclick="openCustHistory(${c.id})">${esc(tr('', 'History'))}</button>`,
    `<button type="button" class="hashem-btn hashem-btn-ghost u-btn-30 u-c-er" onclick="custAction('remove', ${c.id})">${esc(tr('', 'Remove'))}</button>`,
  ].filter(Boolean);
  return `<div class="lm-row cs-row${c.cut ? ' cut' : cls === 'warn' || (q && pct >= 90) || (dl != null && dl <= 3) ? ' warn' : ''}" id="cust-${c.id}">
    <div class="lm-head"><div class="lm-name"><b>${esc(c.name)}</b>${c.note ? '<small>' + esc(c.note) + '</small>' : ''}</div>
      <span class="badge ${cls}">${esc(label)}</span></div>
    ${custMap(c)}
    <div class="lm-grid">${days}${speed}${vol}</div>
    <div class="lm-acts">${acts.join('')}</div></div>`;
}
function renderCustomers(d) {
  _cust = d;
  if ($('custPro')) $('custPro').classList.toggle('hidden', isProLicensed('customers'));
  const err = $('custErr');
  if (err) {
    // an engine some link runs that this server does not have
    const used = new Set((d.customers || []).flatMap(c => (c.links || []).map(l => l.engine || 'frp')));
    const missing = [...used].filter(e => d.engines && d.engines[e] === false).map(e => CUST_ENGINES[e] ? CUST_ENGINES[e].label : e);
    const msg = d.error ? tr('', 'Could not apply everything:') + ' ' + d.error
      : missing.length ? tr('', '{e} is not installed on this server: set up a tunnel of that engine once (Setup tab), then the customers\' tunnels on it start.').replace('{e}', missing.join(', ')) : '';
    err.textContent = msg; err.classList.toggle('hidden', !msg);
  }
  const list = d.customers || [];
  const active = list.filter(c => !c.cut).length, cut = list.length - active;
  const soon = list.filter(c => !c.cut && c.days_left != null && c.days_left <= 7).length;
  const billed = list.reduce((s, c) => s + c.used_rx + c.used_tx, 0);
  const sum = $('custSummary');
  if (sum) sum.innerHTML = list.length ? [
    [String(list.length), tr('', 'Customers')], [String(active), tr('', 'Active')], [String(cut), tr('', 'Cut or paused')],
    [String(soon), tr('', 'Ending within 7 days')], [fmtGB(billed), tr('', 'Used this period')],
  ].map(([v, k]) => `<div><b class="lm-num">${esc(v)}</b><span>${esc(k)}</span></div>`).join('') : '';
  const box = $('custList');
  if (!box) return;
  box.innerHTML = list.length ? '<div class="lm-list">' + list.map(custRow).join('') + '</div>'
    : `<div class="cs-empty"><b>${esc(tr('', 'No customers yet'))}</b><p class="qs-hint">${esc(tr('', 'Sell a tunnel: the customer brings one or more foreign servers, you set the plan, and they run one command on each server. Their users connect to this server.'))}</p>
      <button type="button" class="hashem-btn hashem-btn-primary" onclick="openCustWizard()">${esc(tr('', 'New customer'))}</button></div>`;
}
async function loadCustomers() {
  try { renderCustomers(await api('/api/customers')); } catch (e) { reportErr('customers', e); }
}
(function initCustomers() {
  if (!custTimer) custTimer = setInterval(() => {
    const t = $('tab-customers');
    if (t && !t.hidden && !document.hidden && !_custWiz) loadCustomers();
  }, 10000);
})();
const custFind = id => ((_cust && _cust.customers) || []).find(c => c.id === id);

