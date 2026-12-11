// ---- Swap dialog ----
let _sw = null;          // {id, info, sel, follow, followErr, manual, job}
const _swJobs = {};      // tunnel id -> last job seen (drives the Carriers card)
let _swTimer = null;

async function openSwap(id) {
  _sw = { id, info: null, sel: '', follow: null, followErr: '', manual: false, job: null };
  $('swapTitle').textContent = tr('', 'Swap carrier');
  $('swapBody').innerHTML = `<div class="sw-load"><span class="ent-spinner"></span> ${esc(tr('', 'Loading…'))}</div>`;
  swFoot();
  modalShow($('swapModal'), closeSwap);
  let r;
  try {
    r = await api('/api/tunnel/swap?id=' + id);
  } catch (e) {
    $('swapBody').innerHTML = `<div class="sw-result err">${esc(e.message)}</div>`;
    return;
  }
  if (!_sw || _sw.id !== id) return;
  if (r.error) {
    $('swapBody').innerHTML = `<div class="sw-result warn">${esc(r.error)}</div>`;
    return;
  }
  _sw.info = r;
  $('swapTitle').textContent = tr('', 'Swap carrier') + ' — ' + r.tunnel.name;
  if (r.job && r.job.state === 'running') {
    _sw.job = r.job;
    renderSwapProgress();
    pollSwap(id);
    return;
  }
  renderSwapPick();
  api('/api/tunnel/swap?id=' + id + '&probe=1').then(p => {
    if (!_sw || _sw.id !== id || _sw.job) return;
    _sw.follow = !!p.follow;
    _sw.followErr = p.follow_error || '';
    renderSwapPick();
  }).catch(e => {
    if (!_sw || _sw.id !== id || _sw.job) return;
    _sw.follow = false;
    _sw.followErr = e.message;
    renderSwapPick();
  });
}
function closeSwap() {
  modalHide($('swapModal'));
  _sw = null;
}

// The two servers with the carrier between them: now -> next.
function swRoute(t, from, to, state) {
  // On the foreign server the Iran server's view comes back: t.remote_pub is this server.
  const viaIran = !!(_sw && _sw.info && _sw.info.via_iran), L = window._lastLocal || {};
  const next = to ? `<span class="sw-pill next" data-no-i18n>${esc(carrierText(to))}</span>` : `<span class="sw-pill next empty">${esc(tr('', 'Pick a carrier below'))}</span>`;
  return `<div class="sw-route ${state || ''}">
    <div class="sw-end"><span class="tv-ico">${ICO_SRV}</span><b>${esc(tr('', 'Iran server'))}</b><small>${esc(viaIran ? L.remote_pub || '' : L.local_pub || '')}</small></div>
    <div class="sw-mid">
      <div class="sw-pills">
        <span class="sw-pill cur" data-no-i18n>${esc(carrierText(from))}</span>
        <svg class="sw-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12h15M14 6l6 6-6 6"/></svg>
        ${next}
      </div>
      <div class="sw-wire" aria-hidden="true"><i></i></div>
    </div>
    <div class="sw-end"><span class="tv-ico far">${ICO_GLOBE}</span><b>${esc(viaIran ? tr('', 'This server') : t.main ? tr('', 'Foreign server') : t.name)}</b><small>${esc(t.remote_pub || '')}</small></div>
  </div>`;
}

function renderSwapPick() {
  const info = _sw.info, t = info.tunnel, cur = info.current;
  const fams = SW_FAMS.map(f => {
    let why = '';
    if (f.eng === 'g6fwd') {
      if (info.ipv6 && !info.ipv6.local) why = tr('', 'This server has no public IPv6');
    } else if (info.underlying) why = docTpl('The tunnel runs on IPv6 GRE Forward: go back to {0} first', [carrierText(info.underlying)]);
    else if (f.gre && !t.gre_ok) why = tr('', 'Needs GRE; this tunnel has none');
    else if (!(f.eng === 'frp' ? info.bins.frps : info.bins.backhaul)) why = tr('', info.via_iran ? 'Not installed on this server or on the Iran server' : 'Not installed on this server');
    const locked = f.pro && !(f.eng === 'g6fwd' ? info.g6_pro : info.backhaul_pro);
    const opts = f.opts.map(o => {
      const id = f.eng + ':' + o[0];
      const isCur = id === cur, isSel = id === _sw.sel;
      const back = !!info.underlying && id === info.underlying; // leaving the link
      const off = isCur || (!!why && !back) || locked;
      return `<button type="button" class="sw-opt${isCur ? ' cur' : ''}${isSel ? ' sel' : ''}" data-sw="${esc(id)}" aria-pressed="${isSel}"${off ? ' disabled' : ''}>
        <span class="sw-opt-h"><b data-no-i18n>${esc(o[1])}</b>${isCur ? `<span class="sw-badge">${esc(tr('', 'Current'))}</span>` : (locked ? '<span class="sw-badge pro">Pro</span>' : '')}</span>
        <span class="sw-opt-d">${esc(tr('', o[2]))}</span>
        <span class="sw-opt-tags" data-no-i18n>${o[3].map(x => `<i>${esc(x)}</i>`).join('')}</span>
      </button>`;
    }).join('');
    return `<section class="sw-fam${why ? ' off' : ''}">
      <div class="sw-fam-h"><b data-no-i18n>${esc(f.name)}</b><span>${esc(why || tr('', f.sub))}</span></div>
      <div class="sw-grid">${opts}</div>
    </section>`;
  }).join('');
  let follow;
  if (info.via_iran) {
    follow = _sw.follow === null ? `<div class="sw-follow wait"><span class="ent-spinner"></span> ${esc(tr('', 'Checking that the Iran server can switch this server…'))}</div>`
      : _sw.follow ? `<div class="sw-follow ok"><span class="sw-fdot"></span> ${esc(tr('', 'The Iran server runs the swap and switches both servers. If the new carrier does not connect within 45 s, both go back.'))}</div>`
      : `<div class="sw-follow warn"><span class="sw-fdot"></span><div>${esc(tr('', "The Iran server cannot reach this server's panel, so it cannot switch it. Swap the carrier on the Iran server."))}<small data-no-i18n>${esc(_sw.followErr)}</small></div></div>`;
  } else if (_sw.follow === null) follow = `<div class="sw-follow wait"><span class="ent-spinner"></span> ${esc(tr('', 'Checking that the foreign server can follow…'))}</div>`;
  else if (_sw.follow) follow = `<div class="sw-follow ok"><span class="sw-fdot"></span> ${esc(tr('', 'The foreign server follows on its own. If the new carrier does not connect within 45 s, both servers go back.'))}</div>`;
  else follow = `<div class="sw-follow warn"><span class="sw-fdot"></span><div>${esc(tr('', 'The foreign server\'s panel cannot be reached from here, so it cannot follow on its own.'))}
      <small data-no-i18n>${esc(_sw.followErr)}</small>
      <label class="sw-manual"><input type="checkbox" id="swapManual"${_sw.manual ? ' checked' : ''}> ${esc(tr('', 'Swap this server anyway; I will paste the new bundle into Setup on the foreign server'))}</label></div></div>`;
  $('swapBody').innerHTML = swRoute(t, cur, _sw.sel, 'pick') + follow + `<div class="sw-fams">${fams}</div>`;
  const m = $('swapManual');
  if (m) m.onchange = () => { _sw.manual = m.checked; swFoot(); };
  swFoot();
}

function swFoot() {
  const go = $('swapGo'), cancel = $('swapCancel');
  const picking = _sw && _sw.info && !_sw.job;
  go.classList.toggle('hidden', !picking);
  go.disabled = !(picking && _sw.sel && (_sw.follow === true || (_sw.follow === false && _sw.manual)));
  cancel.textContent = tr('', picking || !_sw || !_sw.job ? 'Cancel' : 'Close');
}

$('swapBody').addEventListener('click', e => {
  const b = e.target.closest('[data-sw]');
  if (!b || b.disabled || !_sw || _sw.job) return;
  _sw.sel = _sw.sel === b.dataset.sw ? '' : b.dataset.sw;
  renderSwapPick();
});
$('swapClose').onclick = closeSwap;
$('swapCancel').onclick = closeSwap;
$('swapGo').onclick = async () => {
  if (!_sw || !_sw.sel) return;
  const go = $('swapGo');
  go.disabled = true;
  try {
    const res = await api('/api/tunnel/swap', { id: _sw.id, carrier: _sw.sel, manual: !!_sw.manual });
    _sw.job = res.job;
    _swJobs[_sw.id] = res.job;
    renderSwapProgress();
    renderCarriers();
    pollSwap(_sw.id);
  } catch (e) {
    toastErr(tr('', 'Could not swap the carrier'), e.message);
    go.disabled = false;
  }
};

const SW_STEPS = {
  foreign: 'Tell the foreign server',
  local: 'Switch this server',
  verify: 'Wait for the tunnel to connect',
  revert: 'Put both servers back',
  // IPv6 GRE Forward
  check: 'Check both servers and the data paths',
  confirm: 'Confirm the foreign side',
  rollback: 'Take both sides down',
};
// Steps as the foreign server sees a swap the Iran server runs.
const SW_STEPS_FAR = {
  foreign: 'Switch this server',
  local: 'Switch the Iran server',
};
function renderSwapProgress() {
  const j = _sw.job, t = _sw.info.tunnel, steps0 = _sw.info.via_iran ? Object.assign({}, SW_STEPS, SW_STEPS_FAR) : SW_STEPS;
  const secs = j.took_ms ? (j.took_ms / 1000).toFixed(1) : '';
  const wire = j.state === 'running' ? 'run' : j.state === 'ok' ? 'ok' : j.state === 'manual' ? 'warn' : 'bad';
  const icon = s => s === 'ok' ? '<svg viewBox="0 0 16 16"><path d="M3.5 8.5l3 3 6-7"/></svg>'
    : s === 'fail' ? '<svg viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8"/></svg>'
    : s === 'run' ? '<span class="ent-spinner"></span>' : s === 'skip' ? '<svg viewBox="0 0 16 16"><path d="M4 8h8"/></svg>' : '';
  const steps = (j.steps || []).map(s => `<li class="sw-step ${esc(s.state)}"><span class="sw-step-ic">${icon(s.state)}</span>
      <div><b>${esc(tr('', steps0[s.key] || s.key))}</b>${s.detail ? `<small data-no-i18n>${esc(s.detail)}</small>` : ''}</div></li>`).join('');
  let res = '';
  if (j.state === 'ok') res = `<div class="sw-result ok">${esc(docTpl('The tunnel is connected on {0}. Took {1} s.', [carrierText(j.to), secs]))}</div>`;
  else if (j.state === 'reverted') res = `<div class="sw-result warn">${esc(docTpl('{0} did not connect, so both servers went back to {1}. The tunnel works as before.', [carrierText(j.to), carrierText(j.from)]))}<small data-no-i18n>${esc(j.error || '')}</small></div>`;
  else if (j.state === 'failed') res = `<div class="sw-result err">${esc(j.error || tr('', 'The swap failed.'))}</div>`;
  else if (j.state === 'manual') res = `<div class="sw-result warn">${esc(docTpl('This server now runs {0}. Paste this bundle into Setup on the foreign server to bring the tunnel back.', [carrierText(j.to)]))}
      ${j.bundle ? `<textarea class="hashem-input sw-bundle" readonly aria-label="${esc(tr('', 'Bundle'))}" data-no-i18n>${esc(j.bundle)}</textarea>
      <button type="button" class="hashem-btn hashem-btn-secondary u-btn-30" id="swapCopyBundle">${esc(tr('', 'Copy Bundle'))}</button>` : ''}</div>`;
  $('swapBody').innerHTML = swRoute(t, j.from, j.to, wire) + `<ol class="sw-steps">${steps}</ol>` + res;
  const cb = $('swapCopyBundle');
  if (cb) cb.onclick = () => (navigator.clipboard ? navigator.clipboard.writeText(j.bundle) : Promise.reject())
    .then(() => toastOk(tr('', 'Bundle copied'), ''))
    .catch(() => toastWarn(tr('', 'Copy failed'), j.bundle));
  swFoot();
}

function pollSwap(id) {
  clearInterval(_swTimer);
  _swTimer = setInterval(async () => {
    let r;
    try { r = await api('/api/tunnel/swap?id=' + id); } catch (_) { return; }
    const j = r && r.job;
    if (!j) return;
    _swJobs[id] = j;
    if (_sw && _sw.id === id && _sw.info) { _sw.job = j; renderSwapProgress(); }
    if (j.state === 'running') return;
    clearInterval(_swTimer);
    _swTimer = null;
    renderCarriers();
    const name = r.tunnel ? r.tunnel.name : '';
    if (j.state === 'ok') toastOk(tr('', 'Carrier swapped'), name + ' · ' + carrierText(j.to));
    else if (j.state === 'reverted') toastWarn(tr('', 'Swap undone'), docTpl('{0} did not connect, so both servers went back to {1}.', [carrierText(j.to), carrierText(j.from)]));
    else if (j.state === 'manual') toastWarn(tr('', 'Switched here only'), tr('', 'Paste the new bundle into Setup on the foreign server.'));
    else toastErr(tr('', 'Carrier swap failed'), j.error || '');
    refresh();
    loadTunnelHealth();
  }, 1000);
}

// ---------- IPv6 GRE Forward (Setup engine "IPv6 GRE"; links in the Tunnel tab) ----------
// A tunnel for two servers whose IPv4 path carries no data while IPv6 does:
// ip6gre between the public IPv6 addresses, the ports DNAT'd on the Iran side
// (g6fwd*.go). It is made like every other tunnel: Setup on the Iran server
// (engine IPv6 GRE), then the bundle in the foreign server's Setup, unless
// the foreign panel already answers over a tunnel. The links show and run in
// the Tunnel tab. Hashem Pro, on both servers; stop and remove are free.
let _g6 = null;            // last GET /api/g6fwd
let _g6Timer = null;       // job poll
let _g6SetupLink = 0;      // the link the Setup form just started
const _g6Live = {};        // link id -> live view

const G6_STEPS = {
  check: 'Check both servers and the data paths',
  foreign: 'Bring up the foreign side',
  local: 'Bring up this side',
  verify: 'Ping and data through the link',
  confirm: 'Confirm the foreign side',
  rollback: 'Take both sides down',
};

// loadG6 reads the links and draws them where they show: the Tunnel tab and
// the Setup form (its target list and the progress of the link it started).
async function loadG6() {
  try {
    _g6 = await api('/api/g6fwd');
  } catch (e) {
    if ($('tunG6Cards')) $('tunG6Cards').innerHTML = '';
    return;
  }
  renderG6();
  if ((_g6.links || []).some(l => l.job && l.job.state === 'running')) g6Poll();
}

function g6StateText(l) {
  return {
    up: tr('', 'Up'), pending: tr('', 'Starting…'), waiting: tr('', 'Waiting for the foreign server'),
    down: tr('', 'Stopped'), failed: tr('', 'Failed'), new: tr('', 'Not started'),
  }[l.state] || l.state;
}

function g6PortsText(ps) {
  return (ps || []).map(p => {
    let s = String(p.port) + (p.to ? '→' + p.to : '') + '/' + p.proto;
    if (p.nat_back) s += ' +NAT';
    return s;
  }).join(', ');
}

function g6TestsTable(ts) {
  if (!ts || !ts.length) return '';
  const fam = { ipv4: 'IPv4', ipv6: 'IPv6', tunnel: tr('', 'Through the link') };
  const rows = ts.map(t => `<tr><td>${esc(fam[t.family] || t.family)}</td><td>${esc(t.proto.toUpperCase())}</td><td data-no-i18n>${t.size} B</td>
    <td class="${t.ok ? 'g6-ok' : 'g6-bad'}">${t.ok ? esc(tr('', 'Passes')) + (t.ms ? ` <span data-no-i18n>${t.ms} ms</span>` : '') : esc(tr('', 'Fails')) + ` <small data-no-i18n>${esc(t.error || '')}</small>`}</td></tr>`).join('');
  return `<table class="sp-ttable g6-tests"><thead><tr><th>${esc(tr('', 'Path'))}</th><th>${esc(tr('', 'Protocol'))}</th><th>${esc(tr('', 'Size'))}</th><th>${esc(tr('', 'Result'))}</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function g6JobBlock(j) {
  if (!j) return '';
  const icon = s => s === 'ok' ? '<svg viewBox="0 0 16 16"><path d="M3.5 8.5l3 3 6-7"/></svg>'
    : s === 'fail' ? '<svg viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8"/></svg>'
    : s === 'run' ? '<span class="ent-spinner"></span>' : '';
  const steps = (j.steps || []).map(s => `<li class="sw-step ${esc(s.state)}"><span class="sw-step-ic">${icon(s.state)}</span>
      <div><b>${esc(tr('', G6_STEPS[s.key] || s.key))}</b>${s.detail ? `<small data-no-i18n>${esc(s.detail)}</small>` : ''}</div></li>`).join('');
  let res = '';
  if (j.state === 'ok') res = `<div class="sw-result ok">${esc(tr('', 'Done.'))}</div>`;
  else if (j.state === 'rolled_back') res = `<div class="sw-result warn">${esc(tr('', 'It did not work, so both servers were put back as they were.'))}<small data-no-i18n>${esc(j.error || '')}</small></div>`;
  else if (j.state === 'failed') res = `<div class="sw-result err" data-no-i18n>${esc(j.error || '')}</div>`;
  const warn = (j.warnings || []).length ? `<div class="sw-result warn"><b>${esc(tr('', 'On the foreign server'))}</b>${j.warnings.map(w => `<small data-no-i18n>${esc(w)}</small>`).join('')}</div>` : '';
  return `<ol class="sw-steps">${steps}</ol>${res}${warn}${g6TestsTable(j.tests)}`;
}

function g6HealthBlock(v) {
  if (!v) return '';
  const h = v.health || {}, p = v.peer_health;
  const dot = (on, label) => `<span class="sp-hdot ${on ? 'on' : 'off'}"></span>${esc(label)}`;
  const ctr = (h.counters || []).map(c => `<span class="g6-ctr" data-no-i18n>${esc(c.rule)}: ${c.packets} pkts / ${fmtBytes(c.bytes)}</span>`).join('');
  const errs = (h.rx_errors || 0) + (h.tx_errors || 0), drops = (h.rx_dropped || 0) + (h.tx_dropped || 0);
  let out = `<div class="sp-health">
      ${dot(h.unit, tr('', 'Service'))}
      ${dot(h.dev, tr('', 'Device'))}
      ${dot(h.ping_ok, h.ping_ok ? docTpl('Ping {0} ms', [Number(h.ping_ms).toFixed(1)]) : tr('', 'No ping'))}
      ${h.frp_up !== undefined ? dot(h.frp_up, tr('', 'FRP (TLS)')) : ''}
      <span class="sp-hs" data-no-i18n>RX ${fmtBytes(h.rx_bytes || 0)} · TX ${fmtBytes(h.tx_bytes || 0)}</span>
      <span class="sp-hs ${errs || drops ? 'g6-bad' : ''}">${esc(docTpl('Errors {0}, dropped {1}', [errs, drops]))}</span>
    </div>`;
  if (ctr) out += `<div class="g6-ctrs">${ctr}</div>`;
  if (h.local6_now) out += `<div class="sw-result warn">${esc(docTpl("This server's IPv6 is now {0}; the link follows it within two minutes.", [h.local6_now]))}</div>`;
  const warns = (h.warnings || []).concat((p && p.warnings) || []);
  if (warns.length) out += `<div class="sw-result warn"><b>${esc(tr('', 'Ports with no service behind them on the foreign server'))}</b>${warns.map(w => `<small data-no-i18n>${esc(w)}</small>`).join('')}</div>`;
  if (p) out += `<div class="sp-health"><b>${esc(tr('', 'Foreign side'))}</b>${dot(p.unit, tr('', 'Service'))}${p.frp_up !== undefined ? dot(p.frp_up, tr('', 'FRP (TLS)')) : ''}${dot(p.ping_ok, p.ping_ok ? docTpl('Ping {0} ms', [Number(p.ping_ms).toFixed(1)]) : tr('', 'No ping'))}</div>`;
  else if (v.peer_error) out += `<div class="sw-result warn">${esc(tr('', 'The foreign panel did not answer'))}<small data-no-i18n>${esc(v.peer_error)}</small></div>`;
  return out;
}

// g6LinkCard draws a link like every other tunnel's card (header, the link
// picture with its speed, the detail cards, the actions), with the link's own
// steps, checks and buttons under it. The live state comes from the status
// poll (tunG6Cache), the rest from /api/g6fwd.
function g6LinkCard(l) {
  const iran = l.role === 'iran';
  const running = l.job && l.job.state === 'running';
  const lv = (tunG6Cache || []).find(x => x.g6 === l.id) || null;
  const nm = l.name || ('IPv6 GRE #' + l.id);
  const v = !l.enabled ? 'down' : lv ? (vizState(lv) || (lv.gre_up ? 'ok' : 'down')) : (l.state === 'up' ? 'ok' : 'warn');
  const stCls = v === 'ok' ? 'ok' : v === 'warn' ? 'warn' : 'err';
  const stTxt = l.enabled && l.state === 'up' ? tr('', v === 'ok' ? 'active' : v === 'warn' ? 'degraded' : 'down') : g6StateText(l);
  const stBadge = (ok, label) => `<span class="badge ${ok ? 'ok' : 'err'}"><span class="dot"></span><bdi data-no-i18n>${esc(label)}</bdi></span>`;
  const row = (k, val, raw) => `<div class="det-row"><span class="det-k">${esc(tr('', k))}</span><span class="det-v mono" data-no-i18n>${raw ? val : esc(val || '—')}</span></div>`;
  const btn = (act, label, kind) => `<button type="button" class="hashem-btn hashem-btn-${kind || 'secondary'} u-btn-30" data-g6="${act}" data-id="${l.id}">${esc(tr('', label))}</button>`;
  const acts = [];
  if (!running) {
    acts.push(btn('live', 'Live status'));
    if (iran) {
      if (l.remote6) acts.push(btn('test', 'Test data paths'));
      if (!l.tunnel) acts.push(btn('edit', 'Edit Tunnel'));
      if (l.state === 'waiting' && l.bundle) acts.push(btn('bundle', 'Copy Bundle'));
      if (l.enabled) acts.push(btn('stop', 'Stop'));
      else if (l.remote6) acts.push(btn('start', 'Start', 'primary'));
    } else if (l.enabled) {
      acts.push(btn('stop', 'Stop'));
    }
    if (!l.tunnel) acts.push(btn('remove', 'Remove', 'danger'));
  }
  const waiting = iran && l.state === 'waiting' && !l.remote6
    ? `<div class="sw-result warn">${esc(tr('', 'Paste the bundle into the foreign server\'s Setup (Foreign). That server tells this one when it is up. If it cannot reach this panel, enter its IPv6 with Edit and press Start within 5 minutes of the paste.'))}</div>` : '';
  const live = _g6Live[l.id];
  const ports = iran ? (l.ports || []).map(p => String(p.port) + (p.to ? '→' + p.to : '')) : [];
  const udp = (l.ports || []).some(p => p.proto !== 'tcp');
  const ping = lv ? pingBadge(lv) : '—';
  const traffic = lv && lv.rx != null && lv.tx != null ? '↓ ' + fmtBytes(lv.rx) + ' · ↑ ' + fmtBytes(lv.tx) : 'N/A';
  const carries = l.tunnel ? `<span class="badge dim">${esc(docTpl('Carries tunnel {0}', [l.tunnel_name || String(l.tunnel - 1)]))}</span>` : '';
  return `<div class="tunnel-card peer-card u-peer-card-wide" id="g6Link${l.id}">
    <div class="tc-header u-flex-wrap-gap8">
      <div class="u-flex-center-gap10">
        <span class="status-indicator ${v === 'ok' ? 'active' : 'offline'}"><span class="dot"></span></span>
        <b class="u-fs-16-tx" data-no-i18n>${esc(nm)}</b>
        <span class="qs-hint mono">#g6-${l.id}</span>
        ${engineBadge(l.frp ? 'g6fwd' : 'IPv6 GRE')}
        ${l.frp ? '' : `<span class="badge warn">${esc(tr('', 'Not encrypted'))}</span>`}
        <span class="badge ${stCls}"><span class="dot"></span>${esc(stTxt)}</span>
        ${carries}
      </div>
    </div>
    ${tunViz({
      state: v,
      here: tr('', iran ? 'Iran server' : 'This server'), hereSub: l.local6 || '',
      there: iran ? nm : tr('', 'Iran server'), thereSub: l.remote6 || tr('', 'learned from the bundle import'),
      tags: [[l.frp ? 'FRP' : '', 'eng'], [l.frp ? 'TLS' : '', ''], ['GRE', 'gre'], ['IPv6', ''], [udp ? 'UDP' : '', 'udp']],
      gre: true, lat: lv && linkPing(lv).ok ? linkPing(lv).txt : null,
      rate: lv ? linkRate('p' + lv.id, lv.rx, lv.tx, _statusCountersAt) : null, ports,
    })}
    <div class="det-grid">
      <div class="det-card">
        <div class="det-card-head">${ICO_SRV} <span>${esc(tr('', iran ? 'Foreign Server' : 'Iran Server'))}</span></div>
        ${row(iran ? 'Foreign IP' : 'Iran IP', (l.remote6 || '—') + (l.remote4 ? ' · ' + l.remote4 : ''))}
        ${row('This server', l.local6)}
        ${iran ? row('Forwarded', g6PortsText(l.ports)) : ''}
      </div>
      <div class="det-card">
        <div class="det-card-head">${ICO_GRE} <span>${esc(tr('', 'GRE Tunnel'))}</span></div>
        <div class="det-row"><span class="det-k">${esc(tr('', 'Interface'))}</span><span class="det-v">${stBadge(lv ? lv.gre_up : l.state === 'up', 'h6f' + l.id)}</span></div>
        ${row('GRE Inner', (l.iran_in || '?') + ' ⇄ ' + (l.foreign_in || '?'))}
        ${row('Key · MTU', l.key + ' · ' + l.mtu)}
        <div class="det-row"><span class="det-k">${esc(tr('', 'Ping / Latency'))}</span><span class="det-v">${ping}</span></div>
      </div>
      <div class="det-card">
        <div class="det-card-head">${ICO_FRP} <span>${esc(tr('', l.frp ? 'FRP & Traffic' : 'Traffic'))}</span></div>
        ${l.frp ? `<div class="det-row"><span class="det-k">${esc(tr('', 'Service'))}</span><span class="det-v">${stBadge(lv ? lv.frp_up : false, (iran ? 'hashem-g6frps-' : 'hashem-g6frpc-') + l.id)}</span></div>
        ${row('Control Port', l.frp_port ? l.iran_in + ':' + l.frp_port : '')}` : ''}
        ${row('Traffic', traffic)}
      </div>
    </div>
    ${l.last_error ? `<div class="sw-result err" data-no-i18n>${esc(l.last_error)}</div>` : ''}
    ${waiting}
    ${!l.job ? '' : running || l.job.state !== 'ok' ? g6JobBlock(l.job)
      : `<details class="qs-adv" id="g6Job${l.id}"><summary>${esc(tr('', 'Last check: passed'))}</summary>${g6JobBlock(l.job)}</details>`}
    ${live ? g6HealthBlock(live) : ''}
    <div class="peer-acts u-peer-acts-bar">${acts.join('')}</div>
    <div id="g6Edit${l.id}"></div>
  </div>`;
}

// renderG6 draws the links in the Tunnel tab (an edit form that is open
// stays open) and the Setup form's parts that follow them.
function renderG6() {
  g6RenderCards();
  g6SetupSync();
}

function g6RenderCards() {
  const d = _g6 || {};
  const box = $('tunG6Cards');
  if (box) {
    // an open Edit form stays open, with what was typed into it
    const open = {}, typed = [];
    box.querySelectorAll('[id^="g6Edit"]').forEach(e => {
      if (!e.innerHTML) return;
      open[e.id] = e.innerHTML;
      e.querySelectorAll('input').forEach(i => typed.push([i.id, i.type === 'checkbox' ? i.checked : i.value]));
    });
    const shown = [...box.querySelectorAll('details[id^="g6Job"][open]')].map(e => e.id);
    const man = d.manual || {};
    const manual = man.found ? `<div class="sw-result warn"><b>${esc(tr('', 'A hand-made tunnel of this kind was found'))}</b>
        <small data-no-i18n>${esc([man.unit, man.script, man.dev && ('device ' + man.dev), man.key && ('key ' + man.key), man.table && ('table ' + man.table), (man.nets || []).join(' '), (man.ports || []).length && ('ports ' + man.ports.join(', '))].filter(Boolean).join(' · '))}</small>
        <small>${esc(tr('', 'The panel never changes or removes it. Its device, key, network, routing table and ports are kept out of every new link.'))}</small></div>` : '';
    const links = d.links || [];
    // the cards sit with the other tunnels' cards, in the same grid
    box.innerHTML = links.length || manual ? `${manual}<div class="det-grid">${links.map(g6LinkCard).join('')}</div>` : '';
    Object.keys(open).forEach(id => {
      const e = $(id);
      if (e) { e.innerHTML = open[id]; g6BindEdit(+id.slice(6)); }
    });
    typed.forEach(([id, v]) => { const i = $(id); if (i) { if (i.type === 'checkbox') i.checked = v; else i.value = v; } });
    shown.forEach(id => { if ($(id)) $(id).open = true; });
  }
}

// g6Action runs a button of a link card (Tunnel tab).
async function g6Action(act, id) {
  const l = ((_g6 && _g6.links) || []).find(x => x.id === id);
  if (!l) return;
  if (act === 'live') {
    try {
      const r = await api('/api/g6fwd?live=1&id=' + id);
      _g6Live[id] = (r.links || [])[0];
      renderG6();
    } catch (e) { toastErr(tr('', 'Could not read the link'), e.message); }
    return;
  }
  if (act === 'bundle') {
    copyTextSafe(l.bundle, tr('', 'Bundle copied'), tr('', 'Paste it on the foreign server.'));
    return;
  }
  // making, starting, editing and testing a link is Pro (stop and remove are not)
  if ((act === 'start' || act === 'test' || act === 'edit') && !isProLicensed('g6fwd')) { openBagherLicModal('g6fwd'); return; }
  if (act === 'edit') {
    const box = $('g6Edit' + id);
    if (box.innerHTML) { box.innerHTML = ''; return; }
    const r6 = !l.enabled ? `<div class="fg"><label class="qs-label" for="g6EdR6${id}">${esc(tr('', "The foreign server's IPv6"))}</label>
      <input class="hashem-input u-ltr u-mono" id="g6EdR6${id}" value="${esc(l.remote6 || '')}" placeholder="2001:db8::20" autocomplete="off"></div>` : '';
    const enc = !l.frp && !l.enabled && !l.tunnel ? `<div class="fg"><label class="u-check-row"><input type="checkbox" id="g6EdFrp${id}" checked><span>${esc(tr('', 'Turn on encryption (FRP with TLS inside the link)'))}</span></label></div>` : '';
    box.innerHTML = `<div class="qs-row u-mt-8">
      <div class="fg"><label class="qs-label" for="g6EdPorts${id}">${esc(tr('', 'Ports'))}</label>
        <input class="hashem-input u-ltr u-mono" id="g6EdPorts${id}" value="${esc(g6SpecOf(l.ports))}"></div>
      <div class="fg"><label class="qs-label" for="g6EdMTU${id}">MTU</label>
        <input class="hashem-input u-ltr u-mono" id="g6EdMTU${id}" value="${l.mtu}" inputmode="numeric"></div>
      ${r6}</div>${enc}
      <p class="qs-hint">${esc(tr('', 'Like 443/tcp, 1050/udp+nat, 8080=80/tcp (+nat: NAT back for UDP).'))}${!l.frp && l.enabled && !l.tunnel ? ' ' + esc(tr('', 'This link is not encrypted: stop it to turn encryption on.')) : ''}</p>
      <div class="sp-acts"><button type="button" class="hashem-btn hashem-btn-primary u-btn-30" id="g6EdSave${id}">${esc(tr('', l.enabled ? 'Save and apply on both servers' : 'Save'))}</button></div>`;
    g6BindEdit(id);
    return;
  }
  if (act === 'remove' || act === 'stop') {
    const q = act === 'remove'
      ? tr('', 'Remove this link on both servers? Its ports stop being forwarded at once.')
      : tr('', 'Stop this link on both servers? Its ports stop being forwarded at once.');
    if (!await entConfirm(tr('', act === 'remove' ? 'Remove link' : 'Stop link'), q, tr('', act === 'remove' ? 'Remove' : 'Stop'))) return;
  }
  try {
    await api('/api/g6fwd', { action: act, id });
    delete _g6Live[id];
    await loadG6();
    g6Poll();
  } catch (e) {
    if (e.code === 'E-LIC-01') openBagherLicModal('g6fwd');
    toastErr(tr('', 'Failed'), e.message);
  }
}

function g6BindEdit(id) {
  const save = $('g6EdSave' + id);
  if (!save) return;
  save.onclick = async () => {
    const req = { action: 'edit', id, ports: $('g6EdPorts' + id).value, mtu: parseInt($('g6EdMTU' + id).value, 10) || 0 };
    if ($('g6EdR6' + id)) req.remote6 = $('g6EdR6' + id).value.trim();
    if ($('g6EdFrp' + id)) req.frp = $('g6EdFrp' + id).checked;
    try {
      await api('/api/g6fwd', req);
      $('g6Edit' + id).innerHTML = '';
      await loadG6();
      g6Poll();
      toastOk(tr('', 'Saved'), '');
    } catch (e) { toastErr(tr('', 'Not saved'), e.message); }
  };
}

function g6SpecOf(ps) {
  return (ps || []).map(p => String(p.port) + (p.to ? '=' + p.to : '') + '/' + p.proto + (p.nat_back ? '+nat' : '')).join(', ');
}

// g6Poll follows running jobs while the Tunnel tab or Setup shows them.
function g6Poll() {
  clearInterval(_g6Timer);
  _g6Timer = setInterval(async () => {
    const shown = ['tab-tunnel', 'tab-setup'].some(id => $(id) && !$(id).hidden);
    if (!shown) { clearInterval(_g6Timer); _g6Timer = null; return; }
    try { _g6 = await api('/api/g6fwd'); } catch (_) { return; }
    renderG6();
    if (!(_g6.links || []).some(l => l.job && l.job.state === 'running')) {
      clearInterval(_g6Timer); _g6Timer = null;
      if (typeof refresh === 'function') refresh();
    }
  }, 1200);
}

