// ============================================================
// Edit Peer / Edit Tunnel Modal
// ============================================================
let _editPortsPeerId = null;
let _editPortsList   = [];
let _editPeerBundle  = '';
let _editPeerEngine  = 'frp';
let _editPeerLocal   = '';

function openEditPeer(peerId) {
  _editPortsPeerId = peerId;
  _editPeerBundle  = '';
  const modal = $('editPortsModal');
  if (!modal) return;

  let name = '', remoteIp = '', carrier = 'direct', ports = [], engine = 'frp', transport = 'tcpmux';
  const p = (peerId === 0) ? (window._lastLocal || {}) : ((tunPeerCache || []).find(x => x.id === peerId) || {});
  if (peerId === 0) {
    const st = p;
    name = st.name || ''; // the main tunnel's own name, empty until one is given
    remoteIp = (st.gre && (st.gre.peer_ip || st.gre_peer)) || '';
    carrier = (st.carrier && (st.carrier.active || st.carrier.mode)) || 'direct';
    engine = st.engine || (st.frp_svc && st.frp_svc.includes('backhaul') ? (st.no_gre ? 'backhaul' : 'gre-backhaul') : 'frp');
    transport = st.transport || 'tcpmux';
    // as written: a Backhaul range stays one entry (its first port alone
    // used to come back here, and saving cut the range to it)
    ports = compactPorts(tunnelPortEntries(st));
    if (!ports.length && st.proxies) {
      ports = st.proxies.map(x => {
        const m = String(x).match(/\d+/);
        return m ? parseInt(m[0], 10) : null;
      }).filter(Boolean);
    }
  } else {
    name = p.name || ('peer-' + peerId);
    remoteIp = p.remote_pub || '';
    carrier = p.carrier || 'direct';
    engine = p.engine || (p.frps_svc && p.frps_svc.includes('backhaul') ? (p.no_gre ? 'backhaul' : 'gre-backhaul') : 'frp');
    transport = p.transport || 'tcpmux';
    if (p.raw_ports) {
      // a list from the panel, a string from older hashem.sh
      ports = String(p.raw_ports).split(/[\s,]+/).filter(Boolean);
    } else {
      ports = compactPorts(p.ports);
    }
  }

  _editPortsList = [...ports];
  _editPeerEngine = engine;
  if ($('editPortsNew')) {
    $('editPortsNew').placeholder = editPortsBackhaul() ? 'e.g. 8080, 10000-10050, 2083=8443' : 'e.g. 443, 1051-1060';
  }

  $('editPortsTitle').textContent = 'Edit Tunnel \u2014 ' + firstName(name, p.remote_pub);
  $('editPortsSub').textContent   = tr('', 'Rename the tunnel or change its foreign IP and forwarded ports. To change how it travels, use Swap carrier.');
  
  if ($('editPeerName'))   $('editPeerName').value = name;
  if ($('editPeerRemote')) $('editPeerRemote').value = remoteIp;
  // the address a tunnel added after the first one uses on this server
  _editPeerLocal = peerId > 0 ? String(p.local_pub || '') : '';
  if ($('editPeerLocalWrap')) $('editPeerLocalWrap').hidden = !(peerId > 0);
  if ($('editPeerLocal')) $('editPeerLocal').value = _editPeerLocal;
  if ($('editPeerLocal')) $('editPeerLocal').placeholder = _editPeerLocal ? '' : tr('', "This server's main address (default)");
  if ($('editPeerProxyProtocol')) {
    $('editPeerProxyProtocol').checked = (p.proxy_protocol === 'v2');
  }
  // How the tunnel travels is changed with Swap carrier, which switches both
  // servers; this dialog only edits names, addresses and ports.
  const carNow = tunnelCarrierId(p, peerId === 0);
  if ($('editPeerCarrierNow')) $('editPeerCarrierNow').textContent = carNow ? carrierText(carNow) : '—';
  if ($('editPeerSwapBtn')) {
    const L = window._lastLocal || {};
    $('editPeerSwapBtn').classList.toggle('hidden', !carNow || !(swIsIran(L) || (tunPeerCache || []).length));
    $('editPeerSwapBtn').onclick = () => { closeEditPorts(); openSwap(peerId); };
  }
  if ($('editPortsNew'))  $('editPortsNew').value = '';
  if ($('editPortsWarn')) $('editPortsWarn').classList.add('hidden');

  renderEditPortsChips();
  modalShow(modal, closeEditPorts);
  if ($('editPeerName')) $('editPeerName').focus();
}

function openEditPorts(peerId, peerName, currentPorts) {
  openEditPeer(peerId);
}

function closeEditPorts() {
  modalHide($('editPortsModal'));
}

function renderEditPortsChips() {
  const box = $('editPortsChips');
  if (!box) return;
  if (!_editPortsList.length) {
    box.innerHTML = '<span class="u-c-dim u-fs-12">No ports \u2014 add one below.</span>';
    return;
  }
  box.innerHTML = _editPortsList.map(p =>
    `<span class="u-iflex u-ai-c u-gap-4 u-bg-s2 u-bd-ln u-r-8 u-p-4x12 u-fs-13 u-fw-600 u-tnum">` +
    esc(String(p)) +
    `<button type="button" onclick="removeEditPort(${jsArg(String(p))})" title="Remove port ${esc(String(p))}" ` +
 `class="u-bg-none u-bd-0 u-c-er u-cursor-pointer u-p-0x0x0x4 u-fs-14 u-lh-1 u-iflex">\u00d7</button></span>`
  ).join('');
}

function removeEditPort(port) {
  _editPortsList = _editPortsList.filter(p => String(p) !== String(port));
  renderEditPortsChips();
}

function editPortsBackhaul() {
  return _editPeerEngine === 'backhaul' || _editPeerEngine === 'gre-backhaul';
}

// editPortEntryErr checks one forwarded-port entry the way the server does.
// Backhaul takes 443, 10000-10050, 2083=8443 and 10000-10050=443, with an
// optional IPv4: before either side. FRP forwards a port to the same port on
// the other server, so it takes 443 and ranges like 1051-1060 (every port of
// the range is forwarded). '' when the entry is fine.
function editPortEntryErr(val, backhaul) {
  const v4 = '(?:(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)(?:\\.(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)){3}:)?';
  const m = backhaul
    ? val.match(new RegExp('^' + v4 + '(\\d{1,5})(?:-(\\d{1,5}))?(?:=' + v4 + '(\\d{1,5}))?$'))
    : val.match(/^(\d{1,5})(?:-(\d{1,5}))?$/);
  if (!m) {
    return backhaul
      ? 'Enter a port (8080), a range (10000-10050) or a mapping (2083=8443), with an optional IP: before either side.'
      : 'FRP forwards a port to the same port: enter 443 or a range like 1051-1060. Mappings and IP: need Backhaul.';
  }
  const ok = n => n === undefined || (Number(n) >= 1 && Number(n) <= 65535);
  if (!ok(m[1]) || !ok(m[2]) || !ok(m[3])) return 'Port must be between 1 and 65535.';
  if (m[2] !== undefined && Number(m[1]) >= Number(m[2])) return 'Invalid port range: start must be less than end (1-65535).';
  if (!backhaul && m[2] !== undefined && Number(m[2]) - Number(m[1]) + 1 > 1000) return 'FRP forwards at most 1000 ports: use a smaller range.';
  return '';
}

function addEditPort() {
  const inp    = $('editPortsNew');
  const warnEl = $('editPortsWarn');
  warnEl.classList.add('hidden');
  const warn = msg => {
    warnEl.textContent = msg;
    warnEl.classList.remove('hidden');
    inp.focus();
  };
  // one entry or several: "443, 1051-1060 2083"
  const entries = inp.value.trim().split(/[\s,]+/).filter(Boolean);
  if (!entries.length) {
    warn(editPortEntryErr('', editPortsBackhaul()));
    return;
  }
  for (const val of entries) {
    const err = editPortEntryErr(val, editPortsBackhaul());
    if (err) {
      warn('"' + val + '": ' + err);
      return;
    }
  }
  const fresh = entries.filter((v, i) => !_editPortsList.includes(v) && entries.indexOf(v) === i);
  if (!fresh.length) {
    warn('Port/range "' + entries[0] + '" is already in the list.');
    return;
  }
  _editPortsList.push(...fresh);
  inp.value = '';
  renderEditPortsChips();
  inp.focus();
}

async function saveEditPorts() {
  const warnEl = $('editPortsWarn');
  warnEl.classList.add('hidden');
  if (!_editPortsList.length) {
    warnEl.textContent = 'You must keep at least one port.';
    warnEl.classList.remove('hidden');
    return;
  }

  const nameVal      = $('editPeerName') ? $('editPeerName').value.trim() : '';
  const remoteVal    = $('editPeerRemote') ? $('editPeerRemote').value.trim() : '';
  const localVal     = $('editPeerLocal') && !$('editPeerLocalWrap').hidden ? $('editPeerLocal').value.trim() : '';
  const ppVal        = $('editPeerProxyProtocol') ? ($('editPeerProxyProtocol').checked ? 'v2' : 'off') : '';
  const encVal       = $('editPeerEncryption') && $('editPeerEncryption').checked;
  const compVal      = $('editPeerCompression') && $('editPeerCompression').checked;

  if (remoteVal) {
    if (!isIPv6(remoteVal) && (!isIPv4(remoteVal) || remoteVal.split('.').some(o => String(+o) !== o))) {
      warnEl.textContent = tr('', 'Enter a valid IP address for Remote Public IP.');
      warnEl.classList.remove('hidden');
      return;
    }
  }

  if (localVal && localVal !== _editPeerLocal && (!isIPv4(localVal) || localVal.split('.').some(o => String(+o) !== o))) {
    warnEl.textContent = tr('', 'Enter an IPv4 address of this server for Iran IP.');
    warnEl.classList.remove('hidden');
    return;
  }

  const btn  = $('editPortsSave');
  const orig = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<span class="ent-spinner"></span> Saving\u2026';
  try {
    const payload = {
      id: _editPortsPeerId,
      ports: _editPortsList.join(', ')
    };
    if (nameVal) payload.name = nameVal;
    if (remoteVal) payload.remote_pub = remoteVal;
    if (localVal && localVal !== _editPeerLocal) payload.local_pub = localVal;
    if (ppVal) payload.proxy_protocol = ppVal;
    if ($('editPeerEncryption')) payload.use_encryption = encVal;
    if ($('editPeerCompression')) payload.use_compression = compVal;

    const res = await api('/api/peers', payload, 'PATCH');
    if (res && res.bundle) {
      _editPeerBundle = res.bundle;
    }
    if (res && res.warning) {
      toastWarn('Saved with note', res.warning);
    } else {
      toastOk('Tunnel updated', 'Tunnel configuration saved \u2014 changes take effect immediately.');
    }
    closeEditPorts();
    refresh();
  } catch(e) {
    warnEl.textContent = e.message || 'Save failed.';
    warnEl.classList.remove('hidden');
  } finally {
    btn.disabled = false;
    btn.innerHTML = orig;
  }
}

async function copyEditPeerBundle() {
  if (_editPeerBundle) {
    (navigator.clipboard ? navigator.clipboard.writeText(_editPeerBundle) : Promise.reject())
      .then(() => toastOk('Bundle copied', 'Setup bundle copied to clipboard.'))
      .catch(() => toastWarn('Copy failed', _editPeerBundle));
    return;
  }
  if (_editPortsPeerId !== null && _editPortsPeerId > 0) {
    try {
      const r = await api('/api/peers?id=' + _editPortsPeerId);
      const b = r.bundle || r.token || '';
      if (b) {
        _editPeerBundle = b;
        (navigator.clipboard ? navigator.clipboard.writeText(b) : Promise.reject())
          .then(() => toastOk('Bundle copied', 'Setup bundle copied to clipboard.'))
          .catch(() => toastWarn('Copy bundle', b));
        return;
      }
    } catch(e) { reportErr('bundle', e); }
  }
  toast('Save changes first to generate an updated bundle.');
}

function editPeerPortsClick(peerId) {
  openEditPeer(peerId);
}

function editMainPortsClick() {
  openEditPeer(0);
}

// Wire up modal buttons
(function initEditPortsModal() {
  function on(id, ev, fn) { const el = $(id); if (el) el.addEventListener(ev, fn); }
  on('editPortsClose',         'click', closeEditPorts);
  on('editPortsCancel',        'click', closeEditPorts);
  on('editPortsSave',          'click', saveEditPorts);
  on('editPortsAddBtn',        'click', addEditPort);
  on('editPeerCopyBundleBtn',  'click', copyEditPeerBundle);
  on('editPortsNew', 'keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addEditPort(); } });
  const ov = $('editPortsModal');
  if (ov) ov.addEventListener('click', e => { if (e.target === ov) closeEditPorts(); });
})();

// ---------- Benchmark & Peer Link (tab-benchmark) ----------
let benchData = null;
let peerData = null;
let benchRunning = false;

async function loadBenchmark(forceRun = false) {
  if (!isProLicensed('benchmark')) return;
  let benchErr = null;
  const _tb = $('benchTableBody');
  if (_tb && !(benchData && benchData.metrics && benchData.metrics.length)) _tb.innerHTML = '<div class="bench-empty">' + skel(3) + '</div>';
  try {
    if (forceRun) {
      const targetHost = ($('benchTargetHost') ? $('benchTargetHost').value.trim() : '');
      const targetRole = ($('benchTargetRole') ? $('benchTargetRole').value : 'iran');
      const frpPort = parseInt($('benchFrpPort') ? $('benchFrpPort').value : 7000) || 7000;
      const wssPort = parseInt($('benchWssPort') ? $('benchWssPort').value : 8443) || 8443;
      const backhaulPort = parseInt($('benchBackhaulPort') ? $('benchBackhaulPort').value : 3080) || 3080;
      const bagherPort = parseInt($('benchBagherPort') ? $('benchBagherPort').value : 22) || 22;

      const payload = {
        target_host: targetHost,
        target_role: targetRole,
        frp_port: frpPort,
        wss_port: wssPort,
        backhaul_port: backhaulPort,
        bagher_port: bagherPort
      };
      benchData = await api('/api/benchmark/run', payload);
    } else {
      benchData = await api('/api/benchmark');
    }
  } catch (err) {
    benchErr = err;
    reportErr('benchmark', err);
  }

  try {
    peerData = await api('/api/peer/status');
  } catch (err) {
    reportErr('peerlink', err);
  }

  // Auto-detect target IP if empty and known from config or peer
  const hostInput = $('benchTargetHost');
  if (hostInput && !hostInput.value.trim()) {
    if (peerData && peerData.peer_url) {
      try {
        const u = new URL(peerData.peer_url.startsWith('http') ? peerData.peer_url : 'http://' + peerData.peer_url);
        if (u.hostname) {
          hostInput.value = u.hostname;
          if ($('benchAutoDetectBadge')) $('benchAutoDetectBadge').style.display = 'inline-block';
        }
      } catch (_) {}
    } else if (benchData && benchData.target_host) {
      hostInput.value = benchData.target_host;
      if ($('benchAutoDetectBadge')) $('benchAutoDetectBadge').style.display = 'inline-block';
    }
  }

  renderBenchmark(benchData, peerData);
  if (benchErr && !(benchData && benchData.metrics && benchData.metrics.length) && _tb) {
    _tb.innerHTML = '<div class="bench-empty">' + stateError(benchErr.message, 'benchmark', true) + '</div>';
  }
}

function renderBenchmark(bench, peer) {
  // Render Peer Link Status
  if (peer) {
    const isConn = peer.is_connected;
    const badge = $('peerLinkBadge');
    if (badge) {
      badge.className = 'badge ' + (isConn ? 'ok' : 'err');
      badge.textContent = isConn ? 'Connected' : (peer.peer_url ? 'Unreachable' : 'Not configured');
    }
    if ($('peerRoleVal')) $('peerRoleVal').textContent = (peer.role === 'master' ? 'Master (Iran)' : 'Worker (Foreign)');
    if ($('peerUrlVal')) $('peerUrlVal').textContent = peer.peer_url || '—';
    if ($('peerInternalVal')) $('peerInternalVal').textContent = peer.internal_ip || '—';
    if ($('peerLatencyVal')) $('peerLatencyVal').textContent = (peer.latency_ms > 0 ? peer.latency_ms.toFixed(1) + ' ms' : '—');
    if ($('peerLastSyncVal')) $('peerLastSyncVal').textContent = peer.last_sync || 'Never';
  }

  if (bench && bench.metrics && bench.metrics.length > 0) {
    const winner = bench.metrics.find(m => m.is_recommended) || bench.metrics[0];
    const active = bench.metrics.find(m => m.is_active) || { name: bench.active_carrier || 'Direct GRE', id: bench.active_carrier || 'direct' };
    const minRtt = bench.metrics.reduce((acc, m) => (m.avg_rtt_ms > 0 && (acc === 0 || m.avg_rtt_ms < acc)) ? m.avg_rtt_ms : acc, 0);

    const winnerName = winner ? (winner.name || winner.id).replace(/\s*\(.*?\)/, '') : '—';
    const activeName = active ? (active.name || active.id).replace(/\s*\(.*?\)/, '') : '—';

    // Winner Banner Showcase
    const winnerBanner = $('benchWinnerBanner');
    // A "winner" that never answered (score 0 / 100% loss) is not a recommendation.
    const usable = !!winner && winner.score > 0 && winner.packet_loss < 100;
    const runB = $('benchRunBtn');
    if (runB) { runB.classList.toggle('hashem-btn-primary', !usable); runB.classList.toggle('hashem-btn-secondary', usable); }
    if ($('benchRecBadge')) $('benchRecBadge').classList.toggle('hidden', !usable);
    if (winnerBanner) {
      winnerBanner.dataset.st = !usable ? 'off' : (winner.score >= 70 ? 'ok' : winner.score >= 40 ? 'warn' : 'err');
      winnerBanner.style.setProperty('--pc', !usable ? 'var(--mu)' : (winner.score >= 70 ? 'var(--ok)' : winner.score >= 40 ? 'var(--wr)' : 'var(--er)'));
    }
    if ($('benchWinnerRing')) $('benchWinnerRing').style.setProperty('--v', usable ? Math.max(0, Math.min(100, winner.score)) : 0);
    if ($('benchApplyWinnerBtn')) $('benchApplyWinnerBtn').classList.toggle('hidden', !usable);
    if (winner && !usable && winnerBanner) {
      winnerBanner.classList.remove('hidden');
      $('benchWinnerTitle').textContent = tr('bench_none_t', 'No Carrier Answered');
      $('benchWinnerScore').textContent = '—';
      $('benchWinnerBadge').className = 'badge dim'; $('benchWinnerBadge').textContent = tr('bench_none_b', 'No Result');
      $('benchWinnerDesc').textContent = tr('bench_none_d', 'Every probe was lost. Check the destination address and that the other server is online, then run the benchmark again.');
    } else if (winner && winnerBanner) {
      winnerBanner.classList.remove('hidden');
      if ($('benchWinnerTitle')) $('benchWinnerTitle').textContent = winner.name || winner.id;
      if ($('benchWinnerScore')) $('benchWinnerScore').textContent = String(winner.score);
      if ($('benchWinnerBadge')) {
        const wb = $('benchWinnerBadge');
        wb.className = 'badge ' + (winner.status === 'healthy' ? 'ok' : (winner.status === 'good' ? 'info' : 'warn'));
        wb.textContent = winner.status === 'healthy' ? 'Highest Stability' : (winner.status === 'good' ? 'Good Quality' : 'Conditional');
      }
      if ($('benchWinnerDesc')) {
        const rttTxt = winner.avg_rtt_ms > 0 ? `${winner.avg_rtt_ms} ms RTT` : 'Fast response';
        $('benchWinnerDesc').textContent = `Based on live test, this protocol with packet loss ${winner.packet_loss}% and ${rttTxt} offers the best throughput for bypassing filtering and network disruption.`;
      }
      const applyBtn = $('benchApplyWinnerBtn');
      if (applyBtn) {
        applyBtn.onclick = () => smartApplyOrSetupCarrier(winner.id, winner.name);
      }
    } else if (winnerBanner) {
      winnerBanner.classList.add('hidden');
    }

    if ($('benchStatWinner')) $('benchStatWinner').textContent = usable ? winnerName : '—';
    if ($('benchStatWinnerSub')) $('benchStatWinnerSub').textContent = usable ? `Score: ${winner.score}/100 · ${winner.avg_rtt_ms} ms` : tr('bench_none_b', 'No Result');
    if ($('benchStatActive')) $('benchStatActive').textContent = activeName;
    if ($('benchStatActiveSub')) $('benchStatActiveSub').textContent = 'Active Network Carrier';
    if ($('benchStatMinRtt')) $('benchStatMinRtt').textContent = minRtt > 0 ? `${minRtt.toFixed(1)} ms` : (winner && winner.avg_rtt_ms > 0 ? `${winner.avg_rtt_ms} ms` : '—');
    if ($('benchStatMinRttSub')) $('benchStatMinRttSub').textContent = 'Minimum Round Trip Time';
    if ($('benchStatLoss')) $('benchStatLoss').textContent = winner ? `${winner.packet_loss}%` : '0%';
    if ($('benchStatLossSub')) $('benchStatLossSub').textContent = (winner && winner.packet_loss === 0) ? 'No Packet Loss' : 'Best Carrier Packet Loss';
    const tileSt = (id, st) => { const t = $(id); if (t) { if (st) t.dataset.st = st; else delete t.dataset.st; } };
    tileSt('benchTileWinner', usable ? 'ok' : 'off');
    tileSt('benchTileRtt', minRtt > 0 ? '' : 'off');
    tileSt('benchTileLoss', !winner ? 'off' : winner.packet_loss === 0 ? 'ok' : winner.packet_loss <= 15 ? 'warn' : 'err');

    if ($('benchMetaSub')) {
      const tgt = bench.target_host ? `to ${bench.target_host}` : '';
      $('benchMetaSub').textContent = `Last benchmark: ${bench.timestamp || '—'} · Tested ${bench.metrics.length} carriers ${tgt}`;
    }
  }

  // Render Table
  const tbody = $('benchTableBody');
  if (!tbody) return;

  if (!bench || !bench.metrics || bench.metrics.length === 0) {
    tbody.innerHTML = `<div class="bench-empty">${stateEmpty({ title: 'No benchmark run yet', msg: 'Enter foreign server address and click Run Smart Benchmark.', actionKey: 'runbench', actionLabel: 'Run Smart Benchmark', compact: true })}</div>`;
    return;
  }

  let html = '';
  bench.metrics.forEach((m, idx) => {
    const isWinner = !!m.is_recommended;
    const isActive = !!m.is_active;

    let statusClass = 'dim';
    let statusLabel = m.status;
    if (m.status === 'healthy') {
      statusClass = 'ok';
      statusLabel = 'Excellent';
    } else if (m.status === 'good') {
      statusClass = 'info';
      statusLabel = 'Good';
    } else if (m.status === 'warning') {
      statusClass = 'warn';
      statusLabel = 'Lossy';
    } else if (m.status === 'critical' || m.status === 'down') {
      statusClass = 'err';
      statusLabel = 'Down';
    } else if (m.status === 'unmeasured') {
      statusClass = 'dim';
      statusLabel = 'Not measured';
    }

    const down = m.packet_loss >= 100 || (m.score <= 0 && !(m.avg_rtt_ms > 0));
    const lossClass = m.packet_loss <= 0 ? 'ok' : m.packet_loss <= 15 ? 'warn' : 'err';

    const rank = idx + 1;
    const cleanName = (m.name || m.id).replace(/\s*\(.*?\)/, '');
    const cleanSub = m.name && m.name.includes('(') ? m.name.match(/\((.*?)\)/)[1] : '';
    const portStr = m.port > 0 ? String(m.port) : 'Raw 47';

    // Protocol pill: one neutral style, the label carries the meaning (status colors stay for status).
    const tLower = (m.type || '').toLowerCase();
    const protoLabel = (tLower === 'gre' || tLower === 'direct') ? 'GRE DIRECT'
      : tLower === 'frp_tcp' ? 'FRP TCP' : tLower === 'frp_kcp' ? 'FRP KCP' : tLower === 'frp_quic' ? 'FRP QUIC'
      : (tLower === 'frp_ws' || tLower === 'websocket') ? 'WEBSOCKET' : (tLower === 'frp_wss' || tLower === 'wss') ? 'WSS'
      : tLower.includes('backhaul') ? 'BACKHAUL' : (tLower.includes('ssh') || tLower.includes('bagher')) ? 'BAGHER SSH'
      : (m.type || '').toUpperCase();

    const score = Math.max(0, Math.min(100, Number(m.score) || 0));
    const barColor = score >= 70 ? 'var(--ok)' : score >= 40 ? 'var(--wr)' : 'var(--er)';
    const num = (v, unit) => v > 0 ? `<span class="bench-m-v">${esc(String(v))}<small>${unit}</small></span>` : '<span class="bench-m-v dim">—</span>';

    html += `<div class="bench-row" role="row" data-st="${statusClass}"${isWinner ? ' data-win' : ''}${isActive ? ' data-active' : ''}>
      <span class="bench-rank${rank === 1 && !down ? ' top' : ''}" role="cell">${rank}</span>
      <div class="bench-name" role="cell">
        <div class="bench-name-t">
          <b>${esc(cleanName)}</b>
          ${isActive ? `<span class="badge ok">Active</span>` : ''}
          ${isWinner ? `<span class="badge info">Recommended</span>` : ''}
        </div>
        <div class="bench-name-s">
          ${protoLabel ? `<span class="bench-proto-pill" data-no-i18n>${esc(protoLabel)}</span>` : ''}
          ${cleanSub.includes(portStr.replace('Raw ', '')) ? '' : `<span class="bench-port">${esc(portStr)}</span>`}
          ${cleanSub ? `<span>${esc(cleanSub)}</span>` : ''}
        </div>
      </div>
      <div class="bench-m bench-rtt" role="cell"><span class="bench-m-k">Latency</span>${num(m.avg_rtt_ms, 'ms')}</div>
      <div class="bench-m bench-loss" role="cell"><span class="bench-m-k">Packet Loss</span><span class="bench-m-v ${lossClass}">${esc(String(m.packet_loss))}%</span></div>
      <div class="bench-m bench-jit" role="cell"><span class="bench-m-k">Jitter</span>${num(m.jitter_ms, 'ms')}</div>
      <div class="bench-score" role="cell" title="Quality Score">
        <span class="bench-bar"><i style="--w:${score}%;--bc:${barColor}"></i></span>
        <b>${score}</b>
      </div>
      <span class="badge ${statusClass} bench-st" role="cell">${esc(statusLabel)}</span>
      <div class="bench-act" role="cell">
        ${isActive ? `<button class="hashem-btn hashem-btn-ghost u-btn-xs u-btn-30" disabled>Current Carrier</button>` :
          `<button class="hashem-btn ${isWinner ? 'hashem-btn-primary' : 'hashem-btn-secondary'} u-btn-xs u-btn-30" onclick="smartApplyOrSetupCarrier(${jsArg(m.id)}, ${jsArg(m.name || m.id)})">${isWinner ? 'Top Pick' : 'Switch'}</button>`}
      </div>
    </div>`;
  });

  tbody.innerHTML = html;
}

async function runBenchmarkClick() {
  if (benchRunning) return;
  if (!isProLicensed('benchmark')) { openBagherLicModal('benchmark'); return; }
  const targetHost = ($('benchTargetHost') ? $('benchTargetHost').value.trim() : '');
  const isConn = peerData && peerData.is_connected;
  
  if (!targetHost && !isConn) {
    toastWarn('Enter Destination', 'Please enter foreign server IP or domain name before benchmarking.');
    if ($('benchTargetHost')) $('benchTargetHost').focus();
    return;
  }

  benchRunning = true;
  const btn = $('benchRunBtn');
  const txt = $('benchRunBtnTxt');
  if (btn) btn.disabled = true;
  if (txt) txt.textContent = 'Benchmarking carriers...';
  toast('Running Benchmark', 'Probing all Hashem carriers concurrently...');

  try {
    await loadBenchmark(true);
    toastOk('Benchmark Complete', `Best Carrier: ${benchData ? (benchData.best_carrier_name || benchData.best_carrier || '—') : '—'}`);
  } catch (err) {
    toastErr('Benchmark failed', err.message || err);
  } finally {
    benchRunning = false;
    if (btn) btn.disabled = false;
    if (txt) txt.textContent = 'Run Carrier Benchmark';
  }
}

async function smartApplyOrSetupCarrier(carrierId, carrierName) {
  const cleanName = carrierName || carrierId;
  const targetHost = ($('benchTargetHost') ? $('benchTargetHost').value.trim() : '');
  const isConn = peerData && peerData.is_connected;

  // Case 1: Servers are already paired & active -> instant carrier switch with confirmation modal
  if (isConn) {
    entConfirm({
      title: 'Switch to Best Carrier',
      msg: `Switch both Iran and Foreign servers to carrier "${esc(cleanName)}"?`,
      okText: 'Confirm Switch',
      cancelText: 'Cancel',
      danger: false
    }, async () => {
      toast('Applying Carrier', `${cleanName}...`);
      try {
        const res = await api('/api/benchmark/apply', { carrier: carrierId });
        toastOk('Carrier Applied', res.detail || `Active carrier switched to ${cleanName}.`);
        await loadBenchmark();
      } catch (err) {
        toastErr('Apply failed', err.message || err);
      }
    });
    return;
  }

  // Case 2: Pre-connection benchmark -> smart navigate to setup and pre-fill fields
  toastOk('Carrier Selected', `Opening setup for recommended carrier ${cleanName}...`);

  // If Bagher (SSH forward) selected
  if (carrierId.startsWith('bagher') || carrierId === 'sshfwd') {
    openBagherSetup(targetHost);
    toast(tr('', 'Bagher Setup'), tr('', 'Fill in the ports and apply.'));
    return;
  }

  // Quick Setup tab navigation
  if (typeof goTab === 'function') goTab('setup');

  // Pre-fill target host in setup
  if (targetHost && $('sRemotePub')) {
    $('sRemotePub').value = targetHost;
  }

  // Set appropriate engine & transport
  if (carrierId.startsWith('backhaul')) {
    _bhGre = false;
    setIranEngine('backhaul');
  } else if (carrierId === 'direct') {
    const greBtn = $('engGreFrp');
    if (greBtn) greBtn.click();
    const trans = $('sTransport');
    if (trans) trans.value = 'tcp';
  } else if (carrierId.startsWith('frp:')) {
    const greBtn = $('engGreFrp');
    if (greBtn) greBtn.click();
    const trans = $('sTransport');
    const sub = carrierId.replace('frp:', '');
    if (trans) {
      if (sub === 'kcp') trans.value = 'kcp';
      else if (sub === 'quic') trans.value = 'quic';
      else if (sub === 'ws' || sub === 'websocket') trans.value = 'websocket';
      else if (sub === 'wss') trans.value = 'wss';
      else trans.value = 'tcp';
    }
  } else if (carrierId.startsWith('wss')) {
    const greBtn = $('engGreFrp');
    if (greBtn) greBtn.click();
    const trans = $('sTransport');
    if (trans) trans.value = 'wss';
  }

  toast('Carrier Configured', `Config loaded for ${cleanName}. Apply when ready.`);
}

async function applyCarrierClick(carrierId) {
  smartApplyOrSetupCarrier(carrierId);
}

async function testPeerLinkClick() {
  toast('Testing Peer Link', 'Sending probe to peer panel...');
  try {
    const res = await api('/api/peer/config', { action: 'test' });
    if (res.reachable) {
      toastOk('Peer Connected', `RTT: ${res.latency_ms.toFixed(1)} ms`);
    } else {
      toastWarn('Peer Unreachable', 'Could not reach remote panel web endpoint.');
    }
    await loadBenchmark();
  } catch (err) {
    toastErr('Peer probe failed', err.message || err);
  }
}

function openPeerConfig() {
  const card = $('peerConfigCard');
  if (!card) return;
  card.classList.remove('hidden');
  if (peerData) {
    if ($('cfgPeerRole')) $('cfgPeerRole').value = peerData.role || 'master';
    if ($('cfgPeerUrl')) $('cfgPeerUrl').value = peerData.peer_url || '';
    if ($('cfgPeerInternal')) $('cfgPeerInternal').value = peerData.internal_ip || '';
  }
}

function closePeerConfig() {
  const card = $('peerConfigCard');
  if (card) card.classList.add('hidden');
}

async function savePeerConfigClick() {
  const role = $('cfgPeerRole') ? $('cfgPeerRole').value : 'master';
  const url = $('cfgPeerUrl') ? $('cfgPeerUrl').value.trim() : '';
  const internal = $('cfgPeerInternal') ? $('cfgPeerInternal').value.trim() : '';
  const secret = $('cfgPeerSecret') ? $('cfgPeerSecret').value.trim() : '';

  try {
    const payload = { role, peer_url: url, internal_ip: internal };
    if (secret) payload.peer_secret = secret;
    await api('/api/peer/config', payload);
    toastOk('Peer Config Saved', 'Remote panel link updated.');
    closePeerConfig();
    await loadBenchmark();
  } catch (err) {
    toastErr('Failed to save peer config', err.message || err);
  }
}

// Wire up events
(function initBenchmarkEvents() {
  function on(id, ev, fn) { const el = $(id); if (el) el.addEventListener(ev, fn); }
  on('benchRunBtn', 'click', runBenchmarkClick);
  on('peerTestBtn', 'click', testPeerLinkClick);
  on('peerConfigBtn', 'click', openPeerConfig);
  on('peerConfigCloseBtn', 'click', closePeerConfig);
  on('cfgPeerSaveBtn', 'click', savePeerConfigClick);

  // Role buttons
  const iranBtn = $('benchRoleIranBtn');
  const forBtn = $('benchRoleForeignBtn');
  const roleInput = $('benchTargetRole');
  const roleHint = $('benchRoleHint');
  const hostLabel = document.querySelector('label[for="benchTargetHost"] span');

  if (iranBtn && forBtn && roleInput) {
    iranBtn.addEventListener('click', () => {
      iranBtn.classList.add('active');
      iranBtn.setAttribute('aria-pressed', 'true');
      forBtn.classList.remove('active');
      forBtn.setAttribute('aria-pressed', 'false');
      roleInput.value = 'iran';
      if (roleHint) roleHint.textContent = 'On Iran server, enter foreign server address to probe all 7 protocols outwards.';
      if (hostLabel) hostLabel.textContent = 'Foreign Server Public IP or Domain (Destination)';
    });

    forBtn.addEventListener('click', () => {
      forBtn.classList.add('active');
      forBtn.setAttribute('aria-pressed', 'true');
      iranBtn.classList.remove('active');
      iranBtn.setAttribute('aria-pressed', 'false');
      roleInput.value = 'foreign';
      if (roleHint) roleHint.textContent = 'On foreign server, enter Iran server address to probe inbound connectivity.';
      if (hostLabel) hostLabel.textContent = 'Iran Server Public IP or Domain (Destination)';
    });
  }

  // Advanced options accordion
  const advToggle = $('benchAdvToggle');
  const advWrap = $('benchAdvWrap');
  if (advToggle && advWrap) {
    advToggle.addEventListener('click', () => {
      advWrap.classList.toggle('hidden');
      advToggle.setAttribute('aria-expanded', advWrap.classList.contains('hidden') ? 'false' : 'true');
    });
  }
})();

// ---------- Path test (tab-benchmark): which transports cross, before any tunnel ----------
let _pt = null, _ptRole = null, _ptTimer = null;
const PT_STATUS = { ok: ['ok', 'pt_ok', 'Works'], fail: ['err', 'pt_fail', 'Blocked'], waiting: ['dim', 'pt_wait', 'Waiting'], skip: ['warn', 'pt_skip', 'Not tested'] };

function ptSetRole(role) {
  _ptRole = /foreign/.test(role || '') ? 'foreign' : 'iran'; // role_hint is e.g. "foreign (client)"
  const iran = _ptRole === 'iran';
  [['ptRoleIran', iran], ['ptRoleForeign', !iran]].forEach(([id, on]) => {
    const b = $(id);
    if (b) { b.classList.toggle('active', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); }
  });
  $('ptIranForm').hidden = !iran;
  $('ptForeignForm').hidden = iran;
}

function ptWarn(msg) {
  const w = $('ptWarn');
  if (w) { w.textContent = msg || ''; w.classList.toggle('hidden', !msg); }
}

async function loadPathTest() {
  try { _pt = await api('/api/pathtest'); } catch (e) { reportErr('pathtest', e); return; }
  renderPathTest();
}

function ptSchedule() {
  clearTimeout(_ptTimer);
  if (_pt && _pt.active && !$('tab-benchmark').hidden) _ptTimer = setTimeout(loadPathTest, 2000);
}

function ptLeft(sec) {
  const m = Math.floor(sec / 60), s = sec % 60;
  return tr('pt_left', '{t} left').replace('{t}', m + ':' + String(s).padStart(2, '0'));
}

function ptRowName(c) {
  if (c.id === 'gre') return ['GRE', tr('pt_gre', 'protocol 47')];
  if (c.id === 'ssh') return [tr('pt_eng_bagher', 'Bagher'), 'SSH'];
  if (c.engine === 'Network') return [tr('pt_eng_net', 'Plain'), c.name];
  return [c.engine, c.name];
}

function renderPathTest() {
  const v = _pt || {};
  if (_ptRole === null) ptSetRole(v.role || v.role_hint);
  if (v.ip_hint && !$('ptForeign').value) $('ptForeign').value = v.ip_hint; // the running tunnel's foreign server
  const checks = v.checks || [];
  const remote = v.remote && v.remote.checks && v.remote.checks.length ? v.remote : null;
  const rows = remote ? remote.checks : checks;
  $('ptForm').hidden = !!v.active;
  $('ptRun').hidden = !rows.length;
  const st = v.active ? (v.phase === 'cores' ? ['info', 'pt_cores', 'Downloading cores'] : ['info', 'pt_running', 'Running'])
    : (rows.length ? ['dim', 'pt_done', 'Finished'] : ['dim', 'pt_idle', 'Not running']);
  const badge = $('ptBadge');
  badge.className = 'badge ' + st[0];
  badge.textContent = tr(st[1], st[2]);
  if (!rows.length) { ptSchedule(); return; }

  const showCode = !!(v.active && v.role === 'iran' && v.code);
  $('ptCodeWrap').hidden = !showCode;
  if (showCode && $('ptCodeOut').value !== v.code) $('ptCodeOut').value = v.code;

  const ok = rows.filter(c => c.status === 'ok');
  const settled = remote ? remote.settled : v.settled;
  let sum;
  if (v.role === 'foreign' && !remote) {
    const tcp = checks.find(c => c.id === 'tcp');
    sum = tcp && tcp.status === 'fail'
      ? tr('pt_sum_noreach', "Plain TCP to the Iran server does not get through, so its results cannot be shown here. Open the Iran server's Benchmark tab to see them.")
      : tr('pt_sum_connecting', 'Connecting to the Iran server...');
  } else if (v.role === 'iran' && !v.joined) {
    sum = tr('pt_sum_wait', 'Waiting for the foreign server. Paste the code on its Benchmark tab.');
  } else {
    sum = tr('pt_sum_works', '{n} of {m} work').replace('{n}', ok.length).replace('{m}', rows.length);
    const fast = ok.filter(c => c.mbps > 0).sort((a, b) => b.mbps - a.mbps)[0];
    if (fast) sum += ' · ' + tr('pt_sum_fast', 'Fastest: {x}').replace('{x}', ptRowName(fast).join(' ') + ' (' + fast.mbps + ' Mbit/s)');
    if (!settled) sum += ' · ' + tr('pt_sum_testing', 'still testing');
  }
  if (v.active && v.expires_in) sum += ' · ' + ptLeft(v.expires_in);
  $('ptSummary').textContent = sum;

  const order = { ok: 0, fail: 1, waiting: 2, skip: 3 };
  const sorted = settled ? rows.slice().sort((a, b) => (order[a.status] - order[b.status]) || ((b.mbps || 0) - (a.mbps || 0))) : rows;
  $('ptBody').innerHTML = sorted.map(c => {
    const s = PT_STATUS[c.status] || PT_STATUS.waiting;
    const [eng, name] = ptRowName(c);
    const port = c.proto === 'gre' ? '47' : (c.port ? c.port + '/' + c.proto : '—');
    return '<tr><td>' + esc(eng) + '</td><td class="mono">' + esc(name) + '</td>'
      + '<td><span class="badge ' + s[0] + '">' + esc(tr(s[1], s[2])) + '</span>'
      + (c.note ? '<div class="qs-hint u-mt-4" dir="ltr" data-no-i18n>' + esc(c.note) + '</div>' : '') + '</td>'
      + '<td class="mono u-ltr">' + (c.rtt_ms ? esc(c.rtt_ms + ' ms') : '—') + '</td>'
      + '<td class="mono u-ltr">' + (c.mbps ? esc(c.mbps + ' Mbit/s') : '—') + '</td>'
      + '<td class="mono u-ltr">' + esc(port) + '</td></tr>';
  }).join('');
  const notes = v.notes || [];
  $('ptNotes').hidden = !notes.length;
  $('ptNotes').innerHTML = notes.map(n => '<li>' + esc(n) + '</li>').join('');
  $('ptStopBtn').hidden = !v.active;
  ptSchedule();
}

async function ptPost(body, btnId) {
  const b = btnId && $(btnId);
  if (b) b.disabled = true;
  ptWarn('');
  try {
    _pt = await api('/api/pathtest', body);
    renderPathTest();
  } catch (e) {
    if (e.code === 'E-LIC-01') openBagherLicModal('pathtest');
    ptWarn(e.message || String(e));
  } finally {
    if (b) b.disabled = false;
  }
}

(function initPathTest() {
  function on(id, ev, fn) { const el = $(id); if (el) el.addEventListener(ev, fn); }
  on('ptRoleIran', 'click', () => ptSetRole('iran'));
  on('ptRoleForeign', 'click', () => ptSetRole('foreign'));
  on('ptStartBtn', 'click', () => !isProLicensed('pathtest') ? openBagherLicModal('pathtest') : ptPost({
    action: 'start', foreign_ip: $('ptForeign').value.trim(), iran_ip: $('ptIranIp').value.trim(),
    base_port: parseInt($('ptBase').value, 10) || 0, ssh_port: parseInt($('ptSsh').value, 10) || 22,
    minutes: parseInt($('ptMinutes').value, 10) || 10,
  }, 'ptStartBtn'));
  on('ptJoinBtn', 'click', () => {
    const code = $('ptCode').value.trim();
    if (!code) { ptWarn(tr('pt_need_code', 'Paste the test code from the Iran server first.')); return; }
    if (!isProLicensed('pathtest')) { openBagherLicModal('pathtest'); return; }
    ptPost({ action: 'join', code }, 'ptJoinBtn');
  });
  on('ptStopBtn', 'click', () => ptPost({ action: 'stop' }, 'ptStopBtn'));
  on('ptCopyBtn', 'click', () => copyTextSafe($('ptCodeOut').value, tr('pt_copied', 'Code copied'), ''));
})();

// Expose on window for inline handlers
window.loadBenchmark = loadBenchmark;
window.runBenchmarkClick = runBenchmarkClick;
window.applyCarrierClick = applyCarrierClick;
window.smartApplyOrSetupCarrier = smartApplyOrSetupCarrier;
window.testPeerLinkClick = testPeerLinkClick;
window.openPeerConfig = openPeerConfig;
window.closePeerConfig = closePeerConfig;
window.savePeerConfigClick = savePeerConfigClick;

// ---------- Bagher (SSH pool carrier): created in Setup, run from the Tunnel tab ----------
_sshfwdData = null;

function formatSpeedRate(bytesPerSec) {
  if (!bytesPerSec || bytesPerSec <= 0) return '0 B/s';
  const k = 1024;
  const sizes = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
  const i = Math.min(Math.floor(Math.log(bytesPerSec) / Math.log(k)), sizes.length - 1);
  return (bytesPerSec / Math.pow(k, i)).toFixed(1) + ' ' + sizes[i];
}

async function loadSSHFwd() {
  try {
    _sshfwdData = await api('/api/sshfwd');
    renderSSHFwd();
  } catch (err) {
    reportErr('sshfwd', err);
  }
}

function renderSSHFwd() {
  bagherSetupSync();
  if ($('sEngine') && $('sEngine').value === 'bagher') renderSetupLock();
  // the Tunnel tab's Bagher card reads _sshfwdData
  if (window._lastLocal) { try { renderPeers(tunPeerCache); } catch (_) { /* cosmetic */ } }
}

// Universal Clipboard Copy with legacy execCommand and prompt fallbacks
function copyTextSafe(text, title, msg) {
  if (!text) {
    toastErr('Copy Error', 'No text to copy.');
    return;
  }
  const fallback = () => {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      ta.style.top = '0';
      ta.setAttribute('readonly', '');
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      ta.setSelectionRange(0, 999999);
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      if (ok) {
        toastOk(title || 'Copied', msg || 'Copied to clipboard successfully.');
        return;
      }
    } catch (e) {
      console.warn('execCommand copy failed:', e);
    }
    window.prompt('Copy with Ctrl+C:', text);
  };

  if (navigator && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    navigator.clipboard.writeText(text).then(() => {
      toastOk(title || 'Copied', msg || 'Copied to clipboard successfully.');
    }).catch(err => {
      console.warn('clipboard.writeText failed, using fallback:', err);
      fallback();
    });
  } else {
    fallback();
  }
}

let _bagherModalDismissed = false;

function openBagherLicModal(feature) {
  _bagherModalDismissed = false;
  const t = PRO_TXT[feature] || PRO_TXT.bagher;
  if ($('proModalTitle')) $('proModalTitle').textContent = tr(t[0], t[1]);
  if ($('proModalBody')) $('proModalBody').textContent = tr(t[2], t[3]) + (feature && feature !== 'bagher' ? ' ' + tr('pro_any_key', 'Any Hashem Pro license includes it: no new key is needed.') : '');
  const m = $('bagherLicModal');
  modalShow(m, closeBagherLicModal);
  const hashEl = $('bagherLicMachineHash');
  if (hashEl) {
    if (_licenseData && _licenseData.machine_hash) {
      hashEl.value = _licenseData.machine_hash;
    } else if (_sshfwdData && _sshfwdData.machine_hash) {
      hashEl.value = _sshfwdData.machine_hash;
    } else {
      api('/api/license').then(d => {
        if (d && d.machine_hash) hashEl.value = d.machine_hash;
      }).catch(() => {});
    }
  }
  const keyEl = $('bagherLicKeyInput');
  if (keyEl && !keyEl.value) {
    try {
      const saved = localStorage.getItem('hashem_bagher_license');
      if (saved) keyEl.value = saved;
    } catch (e) {}
  }
}

function closeBagherLicModal() {
  _bagherModalDismissed = true;
  const m = $('bagherLicModal');
  modalHide(m);
}

function cancelBagherLicModal() {
  closeBagherLicModal();
}

function openBagherLicenseSettings() {
  closeBagherLicModal();
  goTab('settings');
  setTimeout(() => {
    const el = $('licKeyInput') || $('licenseCard');
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (el.focus) el.focus();
    }
  }, 100);
}

async function activateBagherLicenseClick() {
  const keyEl = $('bagherLicKeyInput');
  const key = keyEl ? keyEl.value.trim() : '';
  if (!key) {
    toastErr('Empty Key', 'Please enter a valid license key.');
    return;
  }
  try {
    const res = await api('/api/license', { key });
    try { localStorage.setItem('hashem_bagher_license', key); } catch (e) {}
    toastOk('License Activated', 'Hashem Pro features unlocked successfully!');
    if (keyEl) keyEl.value = '';
    closeBagherLicModal();
    await loadLicense();
    await loadSSHFwd();
  } catch (err) {
    toastErr('Activation Failed', err.message || String(err));
  }
}

function bagherLicCopyMachineClick() {
  const t = $('bagherLicMachineHash');
  if (t && t.value) {
    copyTextSafe(t.value, 'Copied', 'Server machine hash copied to clipboard.');
  }
}

// Start a stopped Iran-side Bagher with its saved settings.
async function bagherStartClick() {
  if (!isBagherLicensed()) { openBagherLicModal(); return; }
  try {
    toast(tr('', 'Starting Bagher'), '');
    const res = await api('/api/sshfwd', { action: 'enable', mode: 'bagher', role: 'iran' });
    toastOk(tr('', 'Bagher started'), (res && res.message) || '');
    await loadSSHFwd();
  } catch (err) {
    toastErr(tr('', 'Bagher did not start'), err.message || String(err));
  }
}

async function bagherIranApplyClick() {
  if (!isBagherLicensed()) {
    openBagherLicModal();
    toastErr(tr('', 'License Required'), tr('', 'Bagher needs a Hashem Pro license.'));
    return;
  }
  const val = id => ($(id) ? $(id).value.trim() : '');
  const remote_host = val('sshfwdRemoteHost');
  const ports = val('sshfwdPorts');
  const w = $('setupWarn');
  w.classList.add('hidden');
  if (!remote_host || !ports) {
    w.textContent = !remote_host ? tr('', 'Enter the foreign server public IP.') : tr('', 'Enter at least one port to forward, for example 443, 8443.');
    w.classList.remove('hidden');
    $(!remote_host ? 'sshfwdRemoteHost' : 'sshfwdPorts').focus();
    return;
  }
  const btn = $('setupBtn');
  const oldTxt = btn.textContent;
  btn.disabled = true;
  btn.innerHTML = '<span class="ent-spinner"></span> ' + esc(tr('', 'Applying…'));
  try {
    const res = await api('/api/sshfwd', {
      action: 'enable',
      mode: 'bagher',
      role: 'iran',
      remote_host,
      remote_user: val('sshfwdRemoteUser') || 'root',
      name: val('sshfwdName') || undefined, // empty keeps the saved name
      ssh_port: parseInt(val('sshfwdRemotePort'), 10) || 22,
      ports,
      pool_count: parseInt(val('sshfwdPoolCount'), 10) || 25,
      udp: !!($('sshfwdUdp') && $('sshfwdUdp').checked),
      frp_bind_port: parseInt(val('sshfwdFRPPort'), 10) || 55400
    });
    if (res && res.bundle) renderBundleBox($('setupBundle'), res.bundle);
    toastOk(tr('', 'Bagher is running'), tr('', 'Copy the bundle to the foreign server.'));
    await loadSSHFwd();
  } catch (err) {
    w.textContent = err.message || String(err);
    w.classList.remove('hidden');
    toastErr(tr('', 'Setup failed'), err.message || String(err));
  }
  btn.disabled = false;
  btn.textContent = oldTxt;
  renderSetupLock();
}

// Foreign side: the BAGHER: bundle pasted into Setup's bundle box.
async function bagherForeignConnectClick(bundle) {
  const d = _sshfwdData || {};
  let savedLic = '';
  try { savedLic = (localStorage.getItem('hashem_bagher_license') || '').trim(); } catch (e) {}
  let isLicensed = !!(d.licensed_bagher || d.licensed_frp_ssh || isBagherLicensed());
  if (!isLicensed && savedLic) {
    try {
      await api('/api/license', { key: savedLic });
      isLicensed = true;
    } catch (e) {}
  }
  if (!isLicensed) {
    openBagherLicModal();
    toastErr(tr('', 'License Required'), tr('', 'Bagher needs a Hashem Pro license.'));
    return;
  }
  const w = $('joinWarn'), out = $('joinOut');
  w.classList.add('hidden');
  try {
    const res = await api('/api/sshfwd', { action: 'apply_bundle', bundle, name: $('jName') ? $('jName').value.trim() : '' });
    out.classList.remove('hidden');
    out.textContent = (res && res.message) || tr('', 'Connected to the Iran server');
    toastOk(tr('', 'Connected to the Iran server'));
    await loadSSHFwd();
    refresh();
  } catch (err) {
    w.textContent = err.message || String(err);
    w.classList.remove('hidden');
  }
}

async function bagherStopTunnelClick() {
  try {
    toastOk('Stopping...', 'Stopping Bagher tunnel services...');
    await api('/api/sshfwd', { action: 'disable' });
    toastOk('Tunnel Stopped', 'Bagher tunnel service disabled successfully.');
    await loadSSHFwd();
  } catch (err) {
    toastErr('Failed to Stop Tunnel', err.message || err);
  }
}

async function cleanBagherTunnelClick() {
  const ok = await entConfirm('Purge Bagher Tunnel', 'Clean and purge Bagher Tunnel?\n\nThis will stop and remove all Bagher systemd services (frps, frpc, ssh-fwd), delete systemd service units, remove generated frp configs, clear firewall rules, and reset the tunnel to initial state. The SSH keypair is preserved.', 'Purge Services');
  if (!ok) return;
  try {
    toastOk('Cleaning Tunnel', 'Purging Bagher services and configuration...');
    const res = await api('/api/sshfwd', { action: 'clean' });
    if (res && res.status === 'ok') {
      toastOk('Tunnel Cleaned', 'Bagher tunnel has been completely reset.');
      if ($('sEngine') && $('sEngine').value === 'bagher') $('setupBundle').classList.add('hidden');
      await loadSSHFwd();
      if (typeof refreshDash === 'function') await refreshDash();
      if (typeof refreshTunnel === 'function') await refreshTunnel();
    } else {
      toastErr('Clean Failed', res ? res.message : 'Unknown error');
    }
  } catch (err) {
    toastErr('Clean Error', err.message || err);
  }
}

function sshfwdCopyForeignClick() {
  copyTextSafe(($('sshfwdForeignCmd') || {}).value, 'Command Copied', 'Run it on the foreign server.');
}
function sshfwdCopyAuthClick() {
  copyTextSafe(($('sshfwdAuthLine') || {}).value, 'Line Copied', 'Add it to authorized_keys on the foreign server.');
}

// Clears the Connectivity Rescue DNAT redirect that can steal Bagher's ports
// (backend: /api/sshfwd clear_dnat -> cleanDnatConflict).
async function sshfwdClearDnatClick() {
  if (!await entConfirm('Clear DNAT Conflicts?', 'Turns off the Connectivity Rescue port redirect (hashem-rescue-dnat) so Bagher can use its ports. Rescue stays off until you enable it again.', 'Clear DNAT Conflicts')) return;
  try {
    const res = await api('/api/sshfwd', { action: 'clear_dnat' });
    toastOk('DNAT Cleared', (res && res.message) || 'Rescue redirect removed.');
    await loadSSHFwd();
  } catch (err) {
    toastErr('Clear Failed', err.message || err);
  }
}

function bagherCopyBundleClick() {
  const val = ((_sshfwdData || {}).bundle || '').trim();
  if (!val) {
    toastErr(tr('', 'No bundle yet'), tr('', 'Start Bagher in Setup first.'));
    return;
  }
  copyTextSafe(val, tr('', 'Bundle copied'), tr('', 'Paste it on the foreign server.'));
}

(function initSSHFwdEvents() {
  function on(id, ev, fn) { const el = $(id); if (el) el.addEventListener(ev, fn); }
  on('sshfwdCopyAuthBtn', 'click', sshfwdCopyAuthClick);
  on('sshfwdCopyForeignBtn', 'click', sshfwdCopyForeignClick);

  // License Modal events
  on('bagherLicModalClose', 'click', closeBagherLicModal);
  on('bagherLicCancelBtn', 'click', cancelBagherLicModal);
  on('bagherLicSubmitBtn', 'click', activateBagherLicenseClick);
  on('bagherLicCopyMachineBtn', 'click', bagherLicCopyMachineClick);

  // Auto-select text on click
  ['sshfwdForeignCmd', 'sshfwdAuthLine', 'bagherLicMachineHash'].forEach(id => {
    const el = $(id);
    if (el) el.addEventListener('click', () => { el.select(); });
  });
})();

/* --- License & Premium Feature Management --- */
_licenseData = null;

async function loadLicense() {
  try {
    let d = await api('/api/license');
    if ((!d || !d.is_valid) && !NV) { // a node's view never sends this browser's saved key
      let saved = null;
      try { saved = localStorage.getItem('hashem_bagher_license'); } catch (e) {}
      if (saved && saved.trim()) {
        try {
          const autoRes = await api('/api/license', { key: saved.trim() });
          if (autoRes && autoRes.status === 'ok') {
            d = await api('/api/license');
          }
        } catch (e) {}
      }
    }
    _licenseData = d;
    renderLicense(d);
    licLockNotice(d && d.lock);
    proSync(); // PRO tags on the tabs follow the license
  } catch (err) {
    console.warn('Failed loading license:', err);
  }
}

// The license lock (panel/license_lock.go): once per page load and state, a
// popup says why; while locked only the license screen answers.
let _licLockShown = '';
function licLockNotice(lk) {
  if (!lk || !lk.reason) return;
  const k = lk.reason + (lk.locked ? ':locked' : ':grace');
  if (_licLockShown === k) return;
  _licLockShown = k;
  const get = ' ' + tr('', 'For a new license visit pdnczone.com.');
  let msg;
  if (lk.reason === 'revoked') {
    msg = tr('', 'Your license was deactivated by the author (for example because of misuse).') + get;
  } else if (lk.locked) {
    msg = (lk.reason === 'over_limit' ? tr('', 'Your license is in use on more servers than it allows.') : tr('', 'Your license has expired.')) +
      ' ' + tr('', 'Every tunnel is stopped and the panel is locked until a valid license is activated.') + get;
  } else {
    const days = Math.max(0, Math.ceil((lk.lock_at * 1000 - Date.now()) / 86400000));
    msg = (lk.reason === 'over_limit' ? tr('', 'Your license is in use on more servers than it allows.') : tr('', 'Your license has expired.')) +
      ' ' + tr('', 'Renew it within {n} days, or every tunnel stops and the panel locks.').replace('{n}', days) + get;
  }
  if (lk.locked && $('licKeyInput')) goTab('settings');
  custModal(tr('', lk.locked ? 'License locked' : 'License expiring'), '<p>' + esc(msg) + '</p>', null, null);
}

// Premium tier: the tag under the name and a gold ring on the logo, in the
// sidebar and the phone drawer.
function setBrandTier(on) {
  document.querySelectorAll('[data-brand-tier]').forEach(el => el.classList.toggle('hidden', !on));
  document.querySelectorAll('[data-brand]').forEach(b => b.classList.toggle('is-premium', on));
}

function renderLicense(d) {
  if (!d) return;
  if ($('licMachineHash')) $('licMachineHash').value = d.machine_hash || '';

  const badge = $('licBadge');
  const details = $('licActiveDetails');
  const deactBtn = $('licDeactivateBtn');

  if (d.is_valid) {
    setBrandTier(true);
    if (badge) {
      badge.textContent = 'PREMIUM (Active)';
      badge.className = 'badge ok';
    }
    if (details) details.classList.remove('hidden');
    if (deactBtn) deactBtn.classList.remove('hidden');

    if ($('licCustomerRow')) $('licCustomerRow').textContent = 'Customer: ' + (d.customer || '-');
    if ($('licExpiresRow')) {
      const expStr = d.expires_human || '-';
      const daysStr = d.days_remaining >= 0 ? ` (${d.days_remaining} days left)` : ' (Lifetime)';
      $('licExpiresRow').textContent = 'Expires: ' + expStr + daysStr;
    }
    if ($('licFeaturesRow')) {
      const feats = [...new Set([...(d.features || []), ...(d.pro_features || [])])];
      $('licFeaturesRow').textContent = 'Unlocked Features: ' + ((d.features && d.features.length) ? feats.join(', ') : 'All');
    }
  } else {
    setBrandTier(false);
    if (badge) {
      badge.textContent = 'FREE EDITION';
      badge.className = 'badge dim';
    }
    if (details) details.classList.add('hidden');
    if (deactBtn) deactBtn.classList.add('hidden');
  }
  bagherSetupSync();
}

async function activateLicenseClick() {
  const keyEl = $('licKeyInput');
  const key = keyEl ? keyEl.value.trim() : '';
  if (!key) {
    toastErr('Missing Key', 'Paste a valid license key string first.');
    return;
  }
  try {
    const res = await api('/api/license', { key });
    try { localStorage.setItem('hashem_bagher_license', key); } catch (e) {}
    toastOk('License Activated', 'Premium features unlocked for ' + (res.customer || 'this server') + '!');
    if (keyEl) keyEl.value = '';
    await loadLicense();
    if (typeof loadSSHFwd === 'function') await loadSSHFwd();
  } catch (err) {
    toastErr('Activation Failed', err.message || String(err));
  }
}

async function deactivateLicenseClick() {
  if (!await entConfirm('Deactivate License', 'Deactivate and remove current license? Premium features will lock.', 'Deactivate')) return;
  try {
    await api('/api/license', { key: '' });
    try { localStorage.removeItem('hashem_bagher_license'); } catch (e) {}
    toastOk('License Removed', 'Reverted to Free edition.');
    await loadLicense();
    if (typeof loadSSHFwd === 'function') await loadSSHFwd();
  } catch (err) {
    toastErr('Failed', String(err));
  }
}

function copyMachineHashClick() {
  const el = $('licMachineHash');
  if (el && el.value) {
    copyTextSafe(el.value, 'Copied', 'Hardware machine hash copied to clipboard.');
  }
}

function openBagherQuickEdit() {
  const d = _sshfwdData || {};
  if ($('bagherQuickRemoteHost')) $('bagherQuickRemoteHost').value = d.remote_host || ($('sshfwdRemoteHost') ? $('sshfwdRemoteHost').value : '');
  if ($('bagherQuickPorts')) {
    const p = Array.isArray(d.ports) ? d.ports.join(', ') : (d.ports || ($('sshfwdPorts') ? $('sshfwdPorts').value : ''));
    $('bagherQuickPorts').value = p;
  }
  if ($('bagherQuickPoolCount')) $('bagherQuickPoolCount').value = d.pool_count || 25;
  if ($('bagherQuickBindPort')) $('bagherQuickBindPort').value = d.frp_bind_port || 55400;
  if ($('bagherQuickUdp')) $('bagherQuickUdp').checked = !!d.udp;
  const warn = $('bagherQuickEditWarn');
  if (warn) { warn.textContent = ''; warn.classList.add('hidden'); }
  modalShow($('bagherQuickEditModal'), closeBagherQuickEdit);
}

function closeBagherQuickEdit() {
  modalHide($('bagherQuickEditModal'));
}

// More foreign servers on this Bagher hub: each gets its own SSH carrier and
// its own bundle; the ports of two foreign servers may not overlap.
function bagherAddLinkStep(done) {
  $('bagherAddLinkForm').hidden = done;
  $('bagherAddLinkDone').hidden = !done;
  $('bagherAddLinkSave').hidden = done;
  $('bagherAddLinkCopy').hidden = !done;
  $('bagherAddLinkCancel').textContent = tr('', done ? 'Done' : 'Cancel');
}
function openBagherAddLink() {
  ['bagherLinkName', 'bagherLinkHost', 'bagherLinkPorts', 'bagherLinkSSHPort', 'bagherLinkUser'].forEach(id => { $(id).value = ''; });
  $('bagherLinkUdp').checked = !!(_sshfwdData || {}).udp;
  $('bagherAddLinkWarn').classList.add('hidden');
  bagherAddLinkStep(false);
  modalShow($('bagherAddLinkModal'), closeBagherAddLink);
}
function closeBagherAddLink() {
  modalHide($('bagherAddLinkModal'));
}
async function saveBagherAddLink() {
  const warn = $('bagherAddLinkWarn');
  const say = m => { warn.textContent = m; warn.classList.remove('hidden'); };
  const remote_host = $('bagherLinkHost').value.trim(), ports = $('bagherLinkPorts').value.trim();
  if (!remote_host) return say(tr('', 'Enter the foreign server address.'));
  if (!ports) return say(tr('', 'Enter at least one port.'));
  warn.classList.add('hidden');
  const btn = $('bagherAddLinkSave');
  btn.disabled = true;
  try {
    const res = await api('/api/sshfwd', {
      action: 'add_link', remote_host, ports, udp: $('bagherLinkUdp').checked, name: $('bagherLinkName').value.trim(),
      ssh_port: parseInt($('bagherLinkSSHPort').value, 10) || 0, remote_user: $('bagherLinkUser').value.trim(),
    });
    if (res.status_data) { _sshfwdData = res.status_data; renderSSHFwd(); }
    $('bagherLinkBundle').value = res.bundle || '';
    bagherAddLinkStep(true);
    toastOk(tr('', 'Foreign server added'), tr('', 'Paste the bundle on that server.'));
  } catch (err) {
    say(err.message || String(err));
  } finally {
    btn.disabled = false;
  }
}
function copyBagherAddLinkBundle() {
  copyTextSafe($('bagherLinkBundle').value, tr('', 'Bundle copied'), tr('', 'Paste it on the foreign server.'));
}
function bagherLinkCopyBundle(id) {
  const l = (((_sshfwdData || {}).links) || []).find(x => x.id === id);
  if (!l || !l.bundle) { toastErr(tr('', 'No bundle yet'), tr('', 'Open the Tunnel tab again in a moment.')); loadSSHFwd(); return; }
  copyTextSafe(l.bundle, tr('', 'Bundle copied'), tr('', 'Paste it on the foreign server.'));
}
async function bagherLinkRemove(id) {
  const l = (((_sshfwdData || {}).links) || []).find(x => x.id === id) || {};
  const ok = await entConfirm(tr('', 'Remove foreign server'),
    tr('', 'Stop the Bagher link to {host} and remove it from this server? Its ports stop working here. On the foreign server, remove Bagher from its Tunnel tab.').replace('{host}', l.remote_host || ('#' + id)),
    tr('', 'Remove'));
  if (!ok) return;
  try {
    const res = await api('/api/sshfwd', { action: 'remove_link', id });
    if (res.status_data) { _sshfwdData = res.status_data; renderSSHFwd(); }
    toastOk(tr('', 'Foreign server removed'), l.remote_host || '');
  } catch (err) {
    toastErr(tr('', 'Remove failed'), err.message || String(err));
  }
}

async function saveBagherQuickEdit() {
  const remote_host = $('bagherQuickRemoteHost') ? $('bagherQuickRemoteHost').value.trim() : '';
  const ports = $('bagherQuickPorts') ? $('bagherQuickPorts').value.trim() : '';
  const pool_count = parseInt($('bagherQuickPoolCount') ? $('bagherQuickPoolCount').value : '', 10) || 25;
  const frp_bind_port = parseInt($('bagherQuickBindPort') ? $('bagherQuickBindPort').value : '', 10) || 55400;
  const udp = !!($('bagherQuickUdp') && $('bagherQuickUdp').checked);
  const warn = $('bagherQuickEditWarn');

  if (!remote_host) {
    if (warn) { warn.textContent = 'Please enter a valid Foreign Server IP / Host.'; warn.classList.remove('hidden'); }
    return;
  }
  if (!ports) {
    if (warn) { warn.textContent = 'Please specify at least one forwarded port.'; warn.classList.remove('hidden'); }
    return;
  }
  if (warn) warn.classList.add('hidden');

  try {
    toastOk('Updating...', 'Applying Bagher tunnel changes...');
    const res = await api('/api/sshfwd', {
      action: 'enable',
      mode: 'bagher',
      role: 'iran',
      remote_host, // SSH port and user stay as set up (this used to reset them to 22 / root)
      ports,
      pool_count,
      frp_bind_port,
      udp
    });
    toastOk('Bagher Updated', 'Tunnel settings updated and applied successfully!');
    closeBagherQuickEdit();
    if (typeof loadSSHFwd === 'function') await loadSSHFwd();
    if (typeof pollDashboard === 'function') await pollDashboard();
  } catch (err) {
    if (warn) { warn.textContent = err.message || String(err); warn.classList.remove('hidden'); }
    toastErr('Update Failed', err.message || String(err));
  }
}

window.openBagherLicModal = openBagherLicModal;
window.closeBagherLicModal = closeBagherLicModal;
window.cancelBagherLicModal = cancelBagherLicModal;
window.openBagherLicenseSettings = openBagherLicenseSettings;
window.activateBagherLicenseClick = activateBagherLicenseClick;
window.bagherLicCopyMachineClick = bagherLicCopyMachineClick;
window.bagherIranApplyClick = bagherIranApplyClick;
window.bagherStartClick = bagherStartClick;
window.openBagherSetup = openBagherSetup;
window.bagherStopTunnelClick = bagherStopTunnelClick;
window.bagherCopyBundleClick = bagherCopyBundleClick;
window.cleanBagherTunnelClick = cleanBagherTunnelClick;
window.openBagherQuickEdit = openBagherQuickEdit;
window.closeBagherQuickEdit = closeBagherQuickEdit;
window.saveBagherQuickEdit = saveBagherQuickEdit;
window.openBagherAddLink = openBagherAddLink;
window.closeBagherAddLink = closeBagherAddLink;
window.saveBagherAddLink = saveBagherAddLink;
window.copyBagherAddLinkBundle = copyBagherAddLinkBundle;
window.bagherLinkCopyBundle = bagherLinkCopyBundle;
window.bagherLinkRemove = bagherLinkRemove;
window.sshfwdClearDnatClick = sshfwdClearDnatClick;
window.sshfwdCopyForeignClick = sshfwdCopyForeignClick;
window.sshfwdCopyAuthClick = sshfwdCopyAuthClick;
window.activateLicenseClick = activateLicenseClick;
window.deactivateLicenseClick = deactivateLicenseClick;
window.copyMachineHashClick = copyMachineHashClick;

(function initLicenseEvents() {
  function on(id, ev, fn) { const el = $(id); if (el) el.addEventListener(ev, fn); }
  on('licActivateBtn', 'click', activateLicenseClick);
  on('licDeactivateBtn', 'click', deactivateLicenseClick);
  on('licCopyMachineBtn', 'click', copyMachineHashClick);

  const origTabSwitch = window.switchTab;
  if (typeof origTabSwitch === 'function') {
    window.switchTab = function(name) {
      origTabSwitch(name);
      if (name === 'settings') {
        loadLicense();
        loadSentinelState();
      }
    };
  }
  document.addEventListener('DOMContentLoaded', () => {
    loadLicense();
    loadSentinelState();
  });
  setTimeout(() => { loadLicense(); loadSentinelState(); }, 500);
})();

