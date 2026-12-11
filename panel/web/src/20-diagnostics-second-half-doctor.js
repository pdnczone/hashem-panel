// ---- Diagnostics, second half (doctor_more.go): reach, clocks, route, stability, ports, history ----
let docExtra = null, docPortResults = {}, docJobTimer = null, docStabSecs = 60;
const REACH_STATE = { open: ['Answers', 'ok'], refused: ['Refused', 'info'], timeout: ['No answer', 'err'], reset: ['Connection reset', 'err'], unreachable: ['Unreachable', 'err'], error: ['Error', 'err'] };
const REACH_LABEL = { tunnel: 'Tunnel port', panel: 'Panel port', https: 'HTTPS', ssh: 'SSH' };
const REACH_VERDICT = {
  open: ['The other server answers on TCP', 'ok', 'Open'],
  port_blocked: ['The port that should answer is filtered while other ports answer', 'err', 'Port filtered'],
  port_closed: ['The server answers, but nothing listens on that port', 'warn', 'Port closed'],
  tcp_blocked: ['Ping passes but no TCP port answers: TCP to this IP is filtered', 'err', 'TCP filtered'],
  down: ['Neither ping nor TCP gets an answer', 'err', 'No answer'],
  tls_cut: ['TCP connects, but the TLS handshake is cut', 'err', 'TLS cut'],
};
// Latin digits, as the rest of Diagnostics shows its measurements
const docNum = (v, d) => new Intl.NumberFormat('en', { maximumFractionDigits: d == null ? 1 : d }).format(v);
const docBadgeHTML = (text, cls) => '<span class="badge ' + cls + '">' + esc(tr('', text)) + '</span>';

function renderReach(rep, unset) {
  const r = (rep && rep.reach) || {}, probes = r.probes || [];
  const val = $('docReachVal'), box = $('docReachBox');
  if (!val || !box) return;
  if (unset || !r.tested || !probes.length) {
    val.className = 'doc-reach-verdict';
    val.textContent = tr('', 'Not measured');
    docSet('docReachSub', tr('', unset ? 'Measured once a tunnel is set up' : 'No other server is known to this server'));
    docBadge($('docReachBadge'), 'Not tested', 'dim');
    box.innerHTML = '';
    return;
  }
  const v = REACH_VERDICT[r.verdict];
  // the main tunnel works anyway: worth knowing, not a fault
  const cls = v && v[1] !== 'ok' && r.tunnel_ok ? 'warn' : (v ? v[1] : '');
  val.className = 'doc-reach-verdict ' + cls;
  val.textContent = v ? tr('', v[0]) : tr('', 'Measured; no port here is known to answer, so nothing is judged');
  docSet('docReachSub', docTpl('TCP from this server to {0}', [probes[0].host]) +
    (v && v[1] !== 'ok' && r.tunnel_ok ? '. ' + tr('', 'The tunnel works, so this does not affect it.') : ''));
  if (v) docBadge($('docReachBadge'), v[2], cls); else docBadge($('docReachBadge'), 'Info', 'dim');
  box.innerHTML = probes.map(p => {
    const st = REACH_STATE[p.state] || REACH_STATE.error;
    const ms = p.ms > 0 ? ' <span class="mono">' + esc(docNum(p.ms)) + ' ms</span>' : '';
    const tls = p.tls ? ' ' + docBadgeHTML(p.tls === 'ok' ? 'TLS passes' : p.tls === 'cut' ? 'TLS cut' : 'Not TLS', p.tls === 'cut' ? 'err' : 'dim') : '';
    return '<div class="trow"><span class="k">' + esc(tr('', REACH_LABEL[p.label] || p.label)) + ' <bdi class="mono">' + esc(p.port) + '</bdi>' +
      (p.anchor ? ' <span class="qs-hint">· ' + esc(tr('', 'should answer')) + '</span>' : '') + '</span><span class="v">' +
      docBadgeHTML(st[0], st[1]) + ms + tls + '</span></div>';
  }).join('');
}

function renderClock(rep, unset) {
  const c = (rep && rep.clock) || {};
  const val = $('docClockVal');
  if (!val) return;
  const off = c.peer_known ? Math.abs(c.peer_skew_ms) - c.peer_err_ms : 0;
  if (unset || !c.peer_known) {
    val.textContent = tr('', 'Not measured');
    val.classList.add('is-muted');
    docSet('docClockSub', tr('', unset ? 'Measured once a tunnel is set up' : 'Needs the panel link to the other server'));
  } else {
    val.classList.remove('is-muted');
    const sec = c.peer_skew_ms / 1000;
    val.textContent = Math.abs(c.peer_skew_ms) < 1000 ? tr('', 'In sync') : (sec > 0 ? '+' : '−') + docNum(Math.abs(sec)) + ' s';
    docSet('docClockSub', Math.abs(c.peer_skew_ms) < 1000 ? tr('', 'Both clocks show the same second') :
      docTpl(sec > 0 ? 'The other server is {0} seconds ahead' : 'The other server is {0} seconds behind', [docNum(Math.abs(sec))]));
  }
  const ntp = $('docNtpVal');
  if (ntp) ntp.innerHTML = c.ntp === 'yes' ? docBadgeHTML('On', 'ok') : c.ntp === 'no' ? docBadgeHTML('Off', 'warn') : docBadgeHTML('Unknown', 'dim');
  docSet('docClockErrVal', c.peer_known ? '± ' + docNum(c.peer_err_ms, 0) + ' ms' : '—');
  const b = $('docClockBadge');
  if (unset) docBadge(b, 'Not tested', 'dim');
  else if (c.peer_known && off > 60000) docBadge(b, 'Far apart', 'err');
  else if (c.peer_known && off > 5000) docBadge(b, 'Drifting', 'warn');
  else if (c.ntp === 'no') docBadge(b, 'Not synced', 'warn');
  else if (c.peer_known) docBadge(b, 'In sync', 'ok');
  else docBadge(b, 'Not tested', 'dim');
}

async function loadDoctorExtra() {
  if (!isProLicensed('diagnostics')) return;
  try {
    docExtra = await api('/api/doctor/extra');
    renderDoctorExtra();
  } catch (e) { reportErr('doctor-extra', e); }
}

function renderDoctorExtra() {
  const x = docExtra;
  if (!x) return;
  const fill = (id, list) => {
    const sel = $(id);
    if (!sel) return;
    const keep = sel.value;
    sel.innerHTML = list.map(t => '<option value="' + esc(t.id) + '">' + esc(tr('', t.label)) + ' — ' + esc(t.host) + '</option>').join('') ||
      '<option value="">' + esc(tr('', 'No other server yet')) + '</option>';
    if (list.some(t => t.id === keep)) sel.value = keep;
  };
  fill('docTraceTarget', (x.targets || []).filter(t => !t.inner));
  fill('docStabTarget', x.targets || []);
  docTraceModeSync();
  renderTraceJob(x.trace);
  renderStabJob(x.stability);
  renderDocPorts();
  renderDocHist(x.history || {});
  const running = (x.trace && x.trace.running) || (x.stability && x.stability.running);
  clearTimeout(docJobTimer);
  if (running) docJobTimer = setTimeout(docJobPoll, 1500);
}

async function docJobPoll() {
  const tab = $('tab-doctor');
  if (document.hidden || !tab || tab.hidden) { docJobTimer = setTimeout(docJobPoll, 3000); return; }
  await loadDoctorExtra();
}

function docTraceModeSync() {
  const sel = $('docTraceTarget'), mode = $('docTraceMode');
  if (!sel || !mode || !docExtra) return;
  const t = (docExtra.targets || []).find(t => t.id === sel.value);
  const tcp = mode.querySelector('option[value="tcp"]');
  if (tcp) tcp.disabled = !(t && t.port);
  if (mode.value === 'tcp' && !(t && t.port)) mode.value = 'icmp';
  const btn = $('docTraceBtn'), lbl = btn && btn.querySelector('span');
  if (lbl && !(docExtra.trace && docExtra.trace.running)) lbl.textContent = tr('', docExtra.trace_tool ? 'Trace Route' : 'Install mtr and Trace');
  if (btn) btn.disabled = !t || !!(docExtra.trace && docExtra.trace.running);
}

function docProgressHTML(job, text) {
  const pct = Math.round((job.progress || 0) * 100);
  return '<div class="qs-hint">' + text + '</div><div class="doc-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + pct + '"><i data-p="' + pct + '"></i></div>';
}
// width from data-p: no inline style attributes (budget), set as a custom property
function docProgressPaint(box) { if (box) box.querySelectorAll('.doc-progress i').forEach(i => i.style.setProperty('--p', i.dataset.p + '%')); }

function renderTraceJob(job) {
  const box = $('docTraceBox');
  if (!box) return;
  docSet('docTraceMeta', job && job.finished ? docTpl('Traced {0}', [docAgo(job.finished)]) : tr('', 'Where on the way packets are lost'));
  if (!job) {
    box.innerHTML = docExtra && !docExtra.trace_tool ? '<div class="qs-hint">' + esc(tr('', 'mtr is not installed on this server. The button installs it (apt), then traces.')) + '</div>' : '';
    return;
  }
  if (job.running) {
    box.innerHTML = docProgressHTML(job, docTplHTML('Tracing the route to {0}: 10 probes to every hop…', [job.target]));
    docProgressPaint(box);
    return;
  }
  if (job.error && !job.result) {
    box.innerHTML = '<div class="doc-verdict err">' + docBadgeHTML('Failed', 'err') + '<span data-no-i18n>' + esc(job.error) + '</span></div>';
    return;
  }
  const r = job.result || {}, hops = r.hops || [];
  let v;
  if (r.verdict === 'clean') v = ['ok', 'No loss', tr('', 'No loss to the destination. Loss at a middle hop that does not last to the end is a router that answers slowly, not lost traffic.')];
  else if (r.verdict === 'loss') {
    const hop = hops.find(h => h.n === r.loss_from) || {};
    let where = '';
    if (r.border_hop) where = ' ' + tr('', r.loss_from < r.border_hop ? 'That is before the long link (the jump in latency): the loss is near this server, in its datacenter or provider.' : 'That is at or after the long link (the jump in latency): the loss is on the long-distance path or near the other server.');
    v = ['err', 'Loss', docTpl('Loss starts at hop {0} ({1}) and lasts to the destination.', [String(r.loss_from), hop.host || '?']) + where];
  } else {
    v = ['warn', 'No reply', docTpl('The destination does not answer. The last answer came from hop {0}.', [String(Math.max(1, (r.loss_from || 1) - 1))]) +
      (r.mode === 'icmp' ? ' ' + tr('', 'Many servers drop ping: try TCP.') : '')];
  }
  const rows = hops.map(h => {
    const silent = !h.host, lossy = r.verdict === 'loss' && h.n >= r.loss_from && h.loss > 0;
    const lc = h.loss >= 20 ? 'bad' : h.loss > 0 ? 'some' : '';
    return '<tr class="' + (silent ? 'silent' : lossy ? 'lossy' : '') + '"><td>' + h.n + '</td><td class="addr">' +
      (silent ? '<span class="doc-noans">' + esc(tr('', 'no answer')) + '</span>' : esc(h.host)) + (h.n === r.border_hop ? ' <span class="badge info tag">' + esc(tr('', 'long link')) + '</span>' : '') +
      '</td><td><span class="doc-loss ' + lc + '"><b>' + (silent ? '—' : esc(docNum(h.loss)) + '%') + '</b></span></td><td>' +
      (silent ? '—' : esc(docNum(h.avg)) + ' ms') + '</td><td>' + (silent ? '—' : esc(docNum(h.worst)) + ' ms') + '</td></tr>';
  }).join('');
  box.innerHTML = '<div class="doc-verdict ' + v[0] + '">' + docBadgeHTML(v[1], v[0]) + '<span>' + esc(v[2]) + '</span></div>' +
    '<div class="doc-hops-wrap"><table class="doc-hops"><thead><tr><th>#</th><th>' + esc(tr('', 'Address')) + '</th><th>' + esc(tr('', 'Loss')) +
    '</th><th>' + esc(tr('', 'Average')) + '</th><th>' + esc(tr('', 'Worst')) + '</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
    '<div class="qs-hint" data-no-i18n>' + esc((r.tool || '') + ' · ' + (r.mode === 'tcp' ? 'TCP ' + r.port : 'ICMP') + (r.installed ? ' · ' + tr('', 'mtr was installed for this run') : '')) + '</div>';
}

async function docTraceRun() {
  if (!isProLicensed('diagnostics')) { openBagherLicModal('diagnostics'); return; }
  const target = ($('docTraceTarget') || {}).value, mode = ($('docTraceMode') || {}).value || 'icmp';
  try {
    await api('/api/doctor', { action: 'trace', target, mode, install: !(docExtra && docExtra.trace_tool) });
    await loadDoctorExtra();
  } catch (e) { toastErr(tr('', 'Route trace failed'), e.message); }
}

function docStabChart(r) {
  const s = r.samples || [];
  if (!s.length) return '';
  const ok = s.filter(v => v >= 0);
  const top = Math.max(10, Math.min(r.max || 10, Math.max((r.p95 || 0) * 1.6, (r.p50 || 0) + 40)));
  const W = Math.max(s.length, 2), H = 100;
  let d = '', pen = false, lost = '';
  s.forEach((v, i) => {
    if (v < 0) { pen = false; lost += '<rect class="lost" x="' + i + '" y="0" width="1" height="' + H + '"></rect>'; return; }
    const y = (H - Math.min(v, top) / top * (H - 6) - 3).toFixed(1);
    d += (pen ? 'L' : 'M') + (i + 0.5) + ' ' + y + ' ';
    pen = true;
  });
  const total = Math.round(s.length * (r.interval || 1));
  return '<svg class="doc-chart" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" role="img" aria-label="' +
    esc(docTpl('Latency over {0} seconds; red marks lost packets', [String(total)])) + '">' +
    '<line class="grid" x1="0" x2="' + W + '" y1="' + (H / 2) + '" y2="' + (H / 2) + '"></line>' + lost +
    (ok.length ? '<path class="ln" d="' + d + '"></path>' : '') + '</svg>' +
    '<div class="doc-chart-axis"><span>0 s</span><span>' + esc(docTpl('top of the chart: {0} ms', [docNum(top, 0)])) + '</span><span>' + total + ' s</span></div>';
}

function renderStabJob(job) {
  const box = $('docStabBox'), btn = $('docStabBtn');
  if (!box) return;
  const lbl = btn && btn.querySelector('span');
  if (lbl) lbl.textContent = tr('', job && job.running ? 'Stop Test' : 'Start Test');
  if (btn) btn.classList.toggle('hashem-btn-primary', !(job && job.running));
  if (btn) btn.classList.toggle('hashem-btn-secondary', !!(job && job.running));
  if (!job) { box.innerHTML = ''; return; }
  if (job.error && !job.result) {
    box.innerHTML = '<div class="doc-verdict err">' + docBadgeHTML('Failed', 'err') + '<span data-no-i18n>' + esc(job.error) + '</span></div>';
    return;
  }
  const r = job.result || {};
  let head = '';
  if (job.running) head = docProgressHTML(job, docTplHTML(r.mode === 'tcp' ? 'Connecting to {0} every second (it does not answer ping)…' : 'Pinging {0} twice a second…', [job.target]));
  else if (r.verdict) {
    const V = {
      stable: ['ok', 'Stable', tr('', 'No drops and no unusual spikes.')],
      spiky: ['warn', 'Spikes', docTpl('Latency jumps now and then ({0} spikes). Calls and games will stutter.', [String(r.spikes)])],
      lossy: ['warn', 'Some loss', docTpl('{0}% of packets were lost, without long drops.', [docNum(r.loss_pct)])],
      drops: ['err', 'Drops', docTpl('The link drops: {0} times, the longest for {1} seconds.', [String(r.drops), docNum(r.longest_gap)])],
    }[r.verdict];
    if (V) head = '<div class="doc-verdict ' + V[0] + '">' + docBadgeHTML(V[1], V[0]) + '<span>' + esc(V[2]) + '</span></div>';
  }
  const stat = (k, v, cls) => '<div class="doc-stat ' + (cls || '') + '"><span>' + esc(tr('', k)) + '</span><b>' + esc(v) + '</b></div>';
  const stats = r.sent ? '<div class="doc-stats">' +
    stat('Loss', docNum(r.loss_pct) + '%', r.loss_pct >= 5 ? 'bad' : r.loss_pct >= 1 ? 'warn' : '') +
    stat('Average', docNum(r.avg) + ' ms') + stat('95% under', docNum(r.p95) + ' ms') + stat('Jitter', docNum(r.jitter) + ' ms', r.jitter > 25 ? 'warn' : '') +
    stat('Longest drop', docNum(r.longest_gap) + ' s', r.longest_gap >= 3 ? 'bad' : r.longest_gap > 0 ? 'warn' : '') +
    stat('Spikes', docNum(r.spikes, 0), r.spikes > r.sent * 0.05 ? 'warn' : '') + '</div>' : '';
  box.innerHTML = head + stats + docStabChart(r) +
    (!job.running && r.sent ? '<div class="qs-hint" data-no-i18n>' + esc((r.mode === 'tcp' ? 'TCP ' + r.port : 'ICMP') + ' · ' + r.target + ' · ' + docAgo(job.finished)) + '</div>' : '');
  docProgressPaint(box);
}

async function docStabClick() {
  if (!isProLicensed('diagnostics')) { openBagherLicModal('diagnostics'); return; }
  const running = docExtra && docExtra.stability && docExtra.stability.running;
  try {
    if (running) await api('/api/doctor', { action: 'stability-stop' });
    else await api('/api/doctor', { action: 'stability', target: ($('docStabTarget') || {}).value, seconds: docStabSecs });
    await loadDoctorExtra();
  } catch (e) { toastErr(tr('', 'Stability test failed'), e.message); }
}

const DOC_PORT_DETAIL = ['server sent a banner', 'payload answered', 'payload accepted, connection held open', 'payload accepted, remote closed afterwards'];
function renderDocPorts() {
  const card = $('docPortsCard'), box = $('docPortsBox');
  if (!card || !box) return;
  const list = (docExtra && docExtra.ports) || [];
  card.classList.toggle('hidden', !list.length);
  const groups = [];
  list.forEach(p => {
    let g = groups.find(x => x.name === p.group && x.kind === p.kind);
    if (!g) groups.push(g = { name: p.group, kind: p.kind, engine: p.engine, ports: [] });
    g.ports.push(p);
  });
  const eng = e => DOC_ENGINE[e] || LS_ENGINE[e] || (e === "xray" ? "Xray" : e || "");
  box.innerHTML = groups.map(g => '<div class="doc-pgroup"><div class="doc-pgroup-head"><span data-no-i18n>' + esc(g.kind === 'tunnel' && g.name === 'Tunnel' ? tr('', 'Tunnel') : g.name) + '</span><small>' +
    esc(tr('', g.kind === 'customer' ? 'Customer' : 'Tunnel')) + (g.engine ? ' · ' + esc(eng(g.engine)) : '') + '</small></div>' +
    g.ports.map(p => {
      const r = docPortResults[p.key];
      const badge = !r ? docBadgeHTML('Not tested', 'dim') : r.testing ? docBadgeHTML('Testing…', 'info') : r.state === 'ok' ? docBadgeHTML('Works', 'ok') : docBadgeHTML('Fails', 'err');
      const det = r && r.detail ? (DOC_PORT_DETAIL.includes(r.detail) ? esc(tr('', r.detail)) : '<span data-no-i18n>' + esc(r.detail) + '</span>') :
        (p.udp ? esc(tr('', 'UDP is forwarded too; only TCP is tested')) : '');
      return '<div class="doc-prow"><span class="pn">' + esc(p.port) + '</span>' + badge + '<span class="pd">' + det + '</span>' +
        '<span class="pm">' + (r && r.state === 'ok' && r.ms ? esc(docNum(r.ms)) + ' ms ' : '') +
        '<button type="button" class="hashem-btn hashem-btn-ghost u-btn-30" onclick="docTestPorts([' + jsArg(p.key) + '])">' + esc(tr('', 'Test')) + '</button></span></div>';
    }).join('') + '</div>').join('');
}

async function docTestPorts(keys) {
  if (!isProLicensed('diagnostics')) { openBagherLicModal('diagnostics'); return; }
  const list = (docExtra && docExtra.ports) || [];
  const want = keys && keys.length ? keys : list.map(p => p.key);
  want.forEach(k => { docPortResults[k] = { testing: true }; });
  renderDocPorts();
  const btn = $('docPortsBtn');
  if (btn && !keys) btn.disabled = true;
  try {
    const r = await api('/api/doctor', { action: 'ports', keys: keys || [] });
    (r.ports || []).forEach(p => { docPortResults[p.key] = p; });
    const bad = (r.ports || []).filter(p => p.state !== 'ok').length;
    if (!keys) {
      if (bad) toastErr(tr('', 'Some ports do not answer'), docTpl('{0} of {1} ports fail', [String(bad), String((r.ports || []).length)]));
      else toastOk(tr('', 'Every port answers'), docTpl('{0} ports tested', [String((r.ports || []).length)]));
    }
  } catch (e) {
    toastErr(tr('', 'Port test failed'), e.message);
  } finally {
    want.forEach(k => { if (docPortResults[k] && docPortResults[k].testing) delete docPortResults[k]; });
    if (btn) btn.disabled = false;
    renderDocPorts();
  }
}

function renderDocHist(h) {
  const box = $('docHistBox');
  if (!box) return;
  const es = h.entries || [], sch = h.schedule || {};
  const sel = $('docSchedSel'), al = $('docSchedAlert');
  if (sel && document.activeElement !== sel) sel.value = String(sch.every_hours || 0);
  if (al) { al.checked = !!sch.alert; al.disabled = !sch.every_hours; }
  const a = (docExtra && docExtra.alerts) || {};
  docSet('docSchedHint', tr('', 'Scheduled runs skip iPerf3. Alerts go to the Telegram bot and webhook set in Settings, Alerts.') +
    (sch.alert && !a.enabled ? ' ' + tr('', 'Alerts are off in Settings, so nothing is sent until you turn them on there.') :
     sch.alert && !a.degraded ? ' ' + tr('', 'Only changes to and from Critical are sent; for the rest, turn on "Also alert on degraded ⇄ healthy" in Settings.') : ''));
  docSet('docHistMeta', es.length ? docTpl(es.length === 1 ? '1 run' : '{0} runs', [String(es.length)]) + ' · ' + tr('', 'last') + ' ' + docAgo(new Date(es[es.length - 1].t * 1000).toISOString()) : '');
  if (!es.length) {
    box.innerHTML = '<div class="qs-hint">' + esc(tr('', 'No runs yet. Every run of Diagnostics is kept here (the last 60).')) + '</div>';
    return;
  }
  const n = es.length, W = Math.max(n, 24) * 6;
  const dt = t => new Date(t * 1000).toLocaleString(currentLang === 'fa' ? 'fa-IR' : undefined, tzOpt({ month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }));
  const bars = es.map((e, i) => {
    const hgt = Math.max(3, e.score), x = W - (n - i) * 6;
    return '<rect class="r-' + esc(e.rating) + '" x="' + (x + 1) + '" y="' + (100 - hgt) + '" width="4" height="' + hgt + '" rx="1"><title>' +
      esc(dt(e.t) + ' — ' + e.score + '/100') + '</title></rect>';
  }).join('');
  const rows = es.slice(-8).reverse().map(e => {
    const top = e.top_tpl ? docTplHTML(e.top_tpl, e.top_args) : esc(tr('', 'No problems found'));
    const m = [];
    if (e.rtt >= 0) m.push(docNum(e.rtt) + ' ms');
    if (e.loss >= 0) m.push(docNum(e.loss, 0) + '%');
    if (e.mbps) m.push(docNum(e.mbps) + ' Mbps');
    if (e.auto) m.push(tr('', 'scheduled'));
    return '<div class="doc-hrow"><span>' + esc(dt(e.t)) + '</span><span class="hs ' + esc(e.rating) + '">' + e.score + '</span><span class="ht" data-no-i18n>' + top +
      '</span><span class="hm" data-no-i18n>' + esc(m.join(' · ')) + '</span></div>';
  }).join('');
  box.innerHTML = '<svg class="doc-hist-chart" viewBox="0 0 ' + W + ' 100" preserveAspectRatio="none" role="img" aria-label="' +
    esc(tr('', 'Health score of each run, oldest to newest')) + '">' + bars + '</svg><div class="doc-hist-list">' + rows + '</div>';
}

async function docSchedSave() {
  if (!isProLicensed('diagnostics')) { openBagherLicModal('diagnostics'); return; }
  const every = parseInt(($('docSchedSel') || {}).value, 10) || 0;
  const alert = !!($('docSchedAlert') || {}).checked;
  try {
    const r = await api('/api/doctor', { action: 'schedule', every_hours: every, alert: every > 0 && alert });
    if (docExtra) docExtra.history = Object.assign({}, docExtra.history, { schedule: r.schedule });
    renderDocHist((docExtra && docExtra.history) || { schedule: r.schedule });
    toastOk(tr('', 'Schedule saved'), every ? $('docSchedSel').selectedOptions[0].textContent : tr('', 'Off'));
  } catch (e) { toastErr(tr('', 'Failed'), e.message); loadDoctorExtra(); }
}

(function initDoctorExtra() {
  const on = (id, ev, fn) => { const el = $(id); if (el) el.addEventListener(ev, fn); };
  on('docTraceBtn', 'click', docTraceRun);
  on('docTraceTarget', 'change', docTraceModeSync);
  on('docStabBtn', 'click', docStabClick);
  on('docPortsBtn', 'click', () => docTestPorts(null));
  on('docSchedSel', 'change', docSchedSave);
  on('docSchedAlert', 'change', docSchedSave);
  const seg = $('docStabLen');
  if (seg) seg.querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
    docStabSecs = +b.dataset.s;
    seg.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
  }));
})();

async function runDoctor() {
  if (doctorRunning) return;
  if (!isProLicensed('diagnostics')) { openBagherLicModal('diagnostics'); return; }
  doctorRunning = true;
  const btn = $('docRunBtn');
  const label = btn && btn.querySelector('span');
  const t0 = Date.now();
  const tick = () => { if (label) label.textContent = tr('x017', 'Diagnosing…') + ' ' + Math.round((Date.now() - t0) / 1000) + 's'; };
  let timer = null;
  if (btn) { btn.disabled = true; btn.classList.add('doc-pulse'); tick(); timer = setInterval(tick, 1000); }
  try {
    renderDoctor(await api('/api/doctor', { action: 'run' }));
    loadDoctorExtra(); // the run joined the history
    toastOk(tr('x018', "Diagnostics complete"), `${tr('x019', "Health score")}: ${doctorData && doctorData.rating !== 'unset' ? doctorData.score + '/100' : '—'}`);
  } catch(e) {
    toastErr(tr('x020', "Diagnostics failed"), e.message);
  } finally {
    doctorRunning = false;
    clearInterval(timer);
    if (btn) { btn.disabled = false; btn.classList.remove('doc-pulse'); }
    if (label) label.textContent = tr('doc_run_btn', "Run Diagnostics");
  }
}

async function fixDoctor() {
  const confirmTitle = tr('x022', "Apply Automated Optimizations?");
  const confirmDesc = tr('x023', "Quick Repair enables TCP BBR, adds the MSS clamp if missing, turns on IPv4 forwarding, raises socket limits, restarts a stopped tunnel service and brings a missing GRE interface back. Tunnel settings are not changed.");
  const confirmBtn = tr('x024', "Quick Repair");

  if (!await entConfirm(confirmTitle, confirmDesc, confirmBtn)) return;
  const btn = $('docFixBtn');
  let boxBtn = $('docBoxFixBtn');
  if (btn) {
    btn.disabled = true;
    const sp = btn.querySelector('span');
    if (sp) sp.textContent = tr('x025', "Applying fixes…");
  }
  if (boxBtn) {
    boxBtn.disabled = true;
    const sp = boxBtn.querySelector('span');
    if (sp) sp.textContent = tr('x026', "Applying…");
  }
  try {
    const res = await api('/api/doctor', { action: 'fix' });
    const appliedList = (res && res.fix && res.fix.applied) || (res && res.applied) || [];
    toastOk(tr('x027', "Optimizations applied"),
      appliedList.length > 0 ? appliedList.join(' · ') : (tr('x028', "System stack optimized")));
    if (res && res.report) renderDoctor(res.report);
    else await loadDoctor(true);
    boxBtn = null; // re-rendered
  } catch(e) {
    toastErr(tr('x029', "Fix failed"), e.message);
  } finally {
    if (btn) {
      btn.disabled = false;
      const sp = btn.querySelector('span');
      if (sp) sp.textContent = tr('doc_fix_btn', "Quick Repair");
    }
    if (boxBtn) {
      boxBtn.disabled = false;
      const sp = boxBtn.querySelector('span');
      if (sp) sp.textContent = tr('doc_fix_btn', "Quick Repair");
    }
  }
}

async function toggleIperf() {
  const isRunning = doctorData && doctorData.speed_result && doctorData.speed_result.server_active;
  const action = isRunning ? 'iperf-stop' : 'iperf-start';
  const btn = $('docIperfBtn');
  const txt = $('docIperfTxt');
  if (btn) btn.disabled = true;
  if (txt) txt.textContent = tr('', isRunning ? 'Stopping…' : 'Starting…');
  try {
    const res = await api('/api/doctor', { action });
    toastOk(isRunning ? 'iPerf3 Stopped' : 'iPerf3 Started', (res && res.message) || (isRunning ? 'Server listener stopped' : 'Listening on port 5201'));
    if (doctorData && doctorData.speed_result) { doctorData.speed_result.server_active = !isRunning; renderDoctor(doctorData); }
  } catch(e) {
    toastErr('iPerf3 action failed', e.message);
  } finally {
    if (btn) btn.disabled = false;
    if (txt && doctorData && doctorData.speed_result) {
      txt.textContent = tr('', doctorData.speed_result.server_active ? 'Stop iPerf3 Server' : 'Start iPerf3 Server');
    }
  }
}

if ($('docRunBtn')) $('docRunBtn').onclick = runDoctor;
if ($('docFixBtn')) $('docFixBtn').onclick = fixDoctor;
if ($('docIperfBtn')) $('docIperfBtn').onclick = toggleIperf;
if ($('docCopyBtn')) $('docCopyBtn').onclick = () => { if (doctorData) copyTextSafe(doctorReportText(doctorData), tr('', 'Report copied'), tr('', 'Paste it in a support chat')); };

// boot: if already logged in, status works; else show login
(async () => {
  if (NV) { // a node's view: the central's own login, HTTPS, 2FA and terminal are not this page's
    try {
      await api('/api/status'); showApp(); const ready = refresh(); loadSetupDefaults(); loadVersion(); alertsRefresh(); tgbRefresh(); histRefresh(); advisorRefresh();
      // opened from the central on a page (its customers, a tunnel's own pages) or on one tunnel's dialog
      const qs = new URLSearchParams(location.search), tb = qs.get('tab');
      if (['customers', 'tunnel', 'autopilot', 'benchmark'].includes(tb)) goTab(tb);
      const m = /^(swap|edit):(\d{1,6})$/.exec(qs.get('do') || '');
      if (m) {
        try { await ready; } catch (_) { /* the dialog says what it cannot read */ }
        if (m[1] === 'swap') openSwap(+m[2]); else openEditPeer(+m[2]);
      }
    }
    catch(e) { showApp(); toastErr(tr('', 'Failed'), e.message); }
    return;
  }
  try { await api('/api/status'); showApp(); refresh(); loadSetupDefaults(); loadVersion(); termFlagRefresh(); tlsRefresh(); twofaRefresh(); idleRefresh(); termAllowRefresh(); alertsRefresh(); tgbRefresh(); metricsRefresh(); histRefresh(); advisorRefresh(); migrateBannerLoad(); }
  catch(e) { if (e.code === 'E-LIC-07') showApp(); else showLogin(); } // locked: logged in, only the license screen answers
})();
// light pollers: skip when the tab is in the background (background tabs
// throttle timers anyway and would wake queuing overlapping refreshes);
// clear the chart cache on hide so a long-hidden tab does not burst on return.
// Pollers (makePoller): skip while hidden, exponential backoff up to 60s on failure, immediate run on return.
makePoller(async () => { if ($('app').classList.contains('hidden')) return true; return await refresh(); }, 15000);
armLogFollow();
makePoller(async () => { if ($('app').classList.contains('hidden') || $('tab-dashboard').hidden) return true; return await refreshDash(); }, 5000);
document.addEventListener('visibilitychange', () => {
  const badge = $('chartLiveBadge');
  const cv = $('trafficChart');
  if (badge) {
    const paused = document.hidden || (cv && !!cv._isDown);
    badge.classList.toggle('is-paused', paused);
    const txt = badge.querySelector('.live-txt');
    if (txt) txt.textContent = tr('', paused ? 'Paused' : 'Live');
  }
  if (document.hidden) {
    if (cv) {
      cv._hist = null;
      if (cv._animId) { cancelAnimationFrame(cv._animId); cv._animId = null; }
    }
  }
  // resume: makePoller() re-runs refresh/refreshDash/rs-logs immediately on visibility
});

// Live Activity Stream: journal lines -> {time, source, level, message},
// newest first. Redraws only when the lines change and holds still while the
// pointer is over the list, so reading or selecting text is not interrupted.
const RS_SRC = [
  [/^frps/, 'FRPS', 'src-frps'], [/^frpc/, 'FRPC', 'src-frpc'],
  [/^backhaul/, 'BH', 'src-bh'], [/^gre-tunnel|^ip$/, 'GRE', 'src-gre'],
  [/^hashem-watchdog|watchdog/, 'WD', 'src-wd'], [/^gre-panel|^hashem/, 'PANEL', ''],
];
function rsParse(line) {
  // journalctl short format: "Oct 18 03:54:17 host unit[pid]: message"
  const m = line.match(/^[A-Z][a-z]{2}\s+\d{1,2}\s+(\d{2}:\d{2}:\d{2})\s+\S+\s+([^\s:[]+)(?:\[\d+\])?:\s?(.*)$/);
  let time = '', unit = '', msg = line;
  if (m) { time = m[1]; unit = m[2]; msg = m[3]; }
  else { const t = line.match(/\b(\d{2}:\d{2}:\d{2})\b/); if (t) time = t[1]; }
  // systemd's own lines ("Started frps.service") belong to the unit they name.
  if (unit === 'systemd') { const u = msg.match(/\b(frps|frpc|backhaul[\w-]*|gre-tunnel|gre-panel|hashem-watchdog)\b/); unit = u ? u[1] : 'systemd'; }
  let level = '';
  const lv = msg.match(/^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)? \[([A-Z])\]/);
  if (lv) level = lv[1] === 'E' ? 'err' : lv[1] === 'W' ? 'warn' : '';
  else if (/\blevel=(error|fatal)|\[(ERROR|FATAL|CMD-ERROR)\]|\bpanic:|\b(failed|failure)\b/i.test(msg)) level = 'err';
  else if (/\blevel=warn|\[(WARN|WARNING)\]|\bwarning\b/i.test(msg)) level = 'warn';
  // Drop the program's own timestamp, level and source-file prefix.
  const kv = msg.match(/\bmsg="((?:[^"\\]|\\.)*)"/); // logrus: time=... level=... msg="..."
  if (kv) msg = kv[1].replace(/\\"/g, '"');
  msg = msg.replace(/^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?\s*/, '')
    .replace(/^\[[A-Z]\]\s*/, '').replace(/^(?:\[[\w./:-]+\]\s*)+/, '').trim();
  let src = unit ? unit.toUpperCase().slice(0, 8) : 'LOG', cls = '';
  for (const [re, label, c] of RS_SRC) if (re.test(unit)) { src = label; cls = c; break; }
  return { time, src, cls, level, msg: msg || line };
}
const rsState = { sig: '', hover: false, filter: 'all', events: [] };
try { if (localStorage.getItem('hashem_rs_filter') === 'issues') rsState.filter = 'issues'; } catch (e) { /* storage blocked */ }
function rsLive() {
  const el = $('rsLive'); if (!el) return;
  const paused = rsState.hover || document.hidden;
  el.classList.toggle('is-paused', paused);
  el.querySelector('.rs-live-txt').textContent = paused ? tr('rs_paused', 'Paused') : tr('rs_live', 'Live');
}
function rsDraw() {
  const rs = $('rsLogs'); if (!rs) return;
  const evs = rsState.events;
  const issues = evs.filter(e => e.level).length;
  const cnt = $('rsIssueCount');
  if (cnt) { cnt.textContent = String(issues); cnt.classList.toggle('hidden', !issues); }
  document.querySelectorAll('[data-rs-filter]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.rsFilter === rsState.filter)));
  const shown = rsState.filter === 'issues' ? evs.filter(e => e.level) : evs;
  if (!shown.length) {
    rs.innerHTML = rsState.filter === 'issues'
      ? stateEmpty({ title: tr('rs_no_issues', 'No issues'), msg: tr('rs_no_issues_sub', 'No errors or warnings in the latest events.'), compact: true })
      : stateEmpty({ title: tr('rs_empty_title', 'No log lines yet'), msg: tr('rs_waiting_sys', 'Waiting for system logs...'), compact: true });
    return;
  }
  rs.innerHTML = shown.map(e =>
    '<div class="rs-ev' + (e.level ? ' lvl-' + e.level : '') + '">'
    + '<div class="rs-ev-meta"><span class="rs-src ' + e.cls + '">' + esc(e.src) + '</span>'
    + (e.time ? '<time class="rs-ev-time">' + esc(e.time) + '</time>' : '') + '</div>'
    + '<div class="rs-ev-msg" dir="ltr" title="' + esc(e.msg) + '">' + esc(e.msg) + '</div></div>').join('');
}
async function refreshRightSidebarLogs() {
  rsLive();
  if (document.hidden || window.innerWidth < 1200 || rsIsHidden() || rsState.hover) return true;
  const rs = $('rsLogs');
  try {
    const s = await api('/api/logs?svc=stream&n=40');
    if (!rs) return true;
    const lines = (s.lines || (s.logs ? s.logs.trim().split('\n') : [])).filter(l => l && !/^-- /.test(l));
    const up = $('rsUpdated');
    if (up) { const z = tzParts(new Date()); up.textContent = tr('rs_updated', 'Updated') + ' ' + z.hh + ':' + z.mm + ':' + z.ss; }
    const sig = lines.join('\n');
    if (sig === rsState.sig && rs.querySelector('.rs-ev, .ent-empty')) return true;
    rsState.sig = sig;
    rsState.events = lines.map(rsParse).reverse();
    rsDraw();
    return true;
  } catch(e) {
    reportErr('rslogs', e);
    if (rs && !rs.querySelector('.rs-ev')) rs.innerHTML = stateError(e.message, 'rslogs', true);
    return false;
  }
}
if ($('rsLogs')) {
  $('rsLogs').addEventListener('mouseenter', () => { rsState.hover = true; rsLive(); });
  $('rsLogs').addEventListener('mouseleave', () => { rsState.hover = false; rsLive(); refreshRightSidebarLogs(); });
}
document.querySelectorAll('[data-rs-filter]').forEach(b => b.onclick = () => {
  rsState.filter = b.dataset.rsFilter;
  try { localStorage.setItem('hashem_rs_filter', rsState.filter); } catch (e) { /* storage blocked */ }
  rsDraw();
});
if ($('rsOpenLogs')) $('rsOpenLogs').onclick = () => goTab('logs');
makePoller(refreshRightSidebarLogs, 3000);
setTimeout(refreshRightSidebarLogs, 300);

// ============================================================
// Live Activity Stream: closable, restorable from Logs
// ============================================================
function rsIsHidden() { return document.documentElement.dataset.rs === '0'; }
function rsSync() {
  const hid = rsIsHidden();
  const b = $('rsToggleBtn');
  if (b) { b.textContent = tr(hid ? 'rs_btn_show' : 'rs_btn_hide', hid ? 'Show' : 'Hide'); b.setAttribute('aria-pressed', hid ? 'false' : 'true'); }
}
function rsSet(hidden, silent) {
  document.documentElement.dataset.rs = hidden ? '0' : '1';
  try { localStorage.setItem('hashem_rs_hidden', hidden ? '1' : '0'); } catch (e) { /* storage blocked: choice lasts this session */ }
  rsSync();
  if (hidden && !silent) toastOk(tr('rs_hidden_toast', 'Live Activity Stream hidden'), tr('rs_hidden_sub', 'Bring it back from Logs \u2192 Live Activity Stream'));
  if (!hidden) refreshRightSidebarLogs();
}
$('rsClose').onclick = () => rsSet(true);
$('rsToggleBtn').onclick = () => rsSet(!rsIsHidden(), true);
rsSync();

// ============================================================
// Accent presets (contrast-checked; see enterprise.css)
// ============================================================
const ACCENTS = [
  ['blue', 'hsl(217 91% 60%)'], ['indigo', 'hsl(243 75% 62%)'], ['violet', 'hsl(265 83% 60%)'], ['rose', 'hsl(341 75% 50%)'],
  ['emerald', 'hsl(160 84% 36%)'], ['teal', 'hsl(178 80% 34%)'], ['orange', 'hsl(22 90% 46%)'],
];
function accCurrent() { return document.documentElement.dataset.acc || 'blue'; }
function accSet(name) {
  if (name === 'blue') delete document.documentElement.dataset.acc; else document.documentElement.dataset.acc = name;
  try { if (name === 'blue') localStorage.removeItem('hashem_accent'); else localStorage.setItem('hashem_accent', name); } catch (e) { /* storage blocked: choice lasts this session */ }
  accRender();
  try { if (typeof refreshDash === 'function') refreshDash(); } catch (e) { /* dashboard repaints on its next poll */ }
}
function accRender() {
  const g = $('accGrid'); if (!g) return;
  const cur = accCurrent();
  g.innerHTML = ACCENTS.map(([n, c]) => {
    const label = tr('acc_' + n, n);
    return '<button type="button" role="radio" class="acc-sw" data-acc="' + n + '" aria-checked="' + (n === cur) + '" aria-label="' + esc(label) + '" title="' + esc(label) + '" style="--sw:' + c + '"><span class="acc-dot"></span><span class="acc-name">' + esc(label) + '</span></button>';
  }).join('');
}
$('accGrid').addEventListener('click', e => { const b = e.target.closest('.acc-sw'); if (b) accSet(b.dataset.acc); });
$('accGrid').addEventListener('keydown', e => {
  if (!/^Arrow(Left|Right|Up|Down)$/.test(e.key)) return;
  const names = ACCENTS.map(a => a[0]); const rtl = document.documentElement.dir === 'rtl';
  const fwd = (e.key === 'ArrowRight') !== rtl && e.key !== 'ArrowLeft' || e.key === 'ArrowDown';
  const i = names.indexOf(accCurrent()); const n = (i + (fwd ? 1 : -1) + names.length) % names.length;
  e.preventDefault(); accSet(names[n]);
  const nb = $('accGrid').querySelector('[data-acc="' + names[n] + '"]'); if (nb) nb.focus();
});
accRender();

// ============================================================
// Hashem Pro (Buy License) nudge: rare, calm, and coordinated by the server.
// Never shown once a Pro license is active.
// First visit after install (server says fresh): shown SUP_FIRST_DELAY_MS
// into the session. After that only once the tunnel has been healthy for
// SUP_DELAY_MS while the user is actively on a visible panel tab. The
// server's claim() hands the popup to exactly one tab/device per window
// (7 days; 30 after "don't remind", 90 after Buy License) so it cannot spam.
// ============================================================
const SUP_DELAY_MS = 30000, SUP_FIRST_DELAY_MS = 8000;
const SUP = { since: 0, shown: false, busy: false, fresh: null, openAt: 0 };
function supHealthy(s) {
  const L = (s && s.local) || {}; const g = L.gre || {};
  const localOk = !!L.frp_up && (g.exists ? !!(L.ping_ok || L.health_state === 'healthy') : /foreign/i.test(L.role || ''));
  const peerOk = ((s && s.peers) || []).some(p => p.frp_up && (p.ping_ok || p.health_state === 'healthy'));
  return localOk || peerOk;
}
function supObserve(s) {
  if (supHealthy(s)) { if (!SUP.since) SUP.since = Date.now(); } else SUP.since = 0;
}
function supBlocked() {
  if (document.hidden || $('app').classList.contains('hidden')) return true;
  if (document.querySelector('.ent-modal-ov:not([hidden])')) return true;
  if ($('drawer') && $('drawer').classList.contains('open')) return true;
  if ($('tab-terminal') && !$('tab-terminal').hidden) return true;      // never interrupt a shell
  if (_licenseData === null || isProLicensed('performance')) return true; // licensed (or not known yet): nothing to sell
  const a = document.activeElement;
  if (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) return true;    // never interrupt typing
  return false;
}
async function supTick() {
  if (document.hidden) return; // C2.7: support popup never polls a hidden tab
  if ($('app').classList.contains('hidden')) { SUP.openAt = 0; return; } // counts from login
  if (!SUP.openAt) SUP.openAt = Date.now();
  if (SUP.shown || SUP.busy) return;
  if (SUP.fresh === null) { // once per page: has this install ever shown it?
    SUP.busy = true;
    try { const r = await api('/api/support'); SUP.fresh = !!(r && r.fresh); }
    catch (e) { /* retry next tick */ }
    finally { SUP.busy = false; }
    return;
  }
  const due = SUP.fresh ? Date.now() - SUP.openAt >= SUP_FIRST_DELAY_MS
    : SUP.since && Date.now() - SUP.since >= SUP_DELAY_MS;
  if (!due || supBlocked()) return;
  SUP.busy = true;
  try {
    const r = await api('/api/support', { action: 'claim' });
    if (r && r.show) supShow(SUP.fresh);
  } catch (e) { /* offline or logged out: stay quiet, retry later */ }
  finally { SUP.busy = false; }
}
function supShow(fresh) {
  const c = $('supCard'); SUP.shown = true;
  $('supTitle').textContent = fresh ? tr('sup_title_new', 'Thanks for installing Hashem') : tr('sup_title', 'Get more from your tunnel');
  c.hidden = false; document.body.classList.add('sup-open'); c.classList.remove('out'); void c.offsetWidth; c.classList.add('in');
  document.body.style.setProperty('--sup-h', c.offsetHeight + 'px');
  if (window.ResizeObserver && !c._ro) { c._ro = new ResizeObserver(() => document.body.style.setProperty('--sup-h', c.offsetHeight + 'px')); c._ro.observe(c); }
}
function supHide(action) {
  const c = $('supCard'); if (c.hidden) return;
  c.classList.remove('in'); c.classList.add('out');
  setTimeout(() => { c.hidden = true; c.classList.remove('out'); document.body.classList.remove('sup-open'); }, 220);
  if (action) api('/api/support', { action }).catch(e => reportErr('support', e));
}
$('supX').onclick = () => supHide('close');
$('supLater').onclick = () => supHide('close');
$('supSnooze').onclick = () => supHide('snooze');
$('supGo').addEventListener('click', () => { supHide('buy'); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('supCard').hidden && !document.querySelector('.ent-modal-ov:not([hidden])')) supHide('close'); });
setInterval(supTick, 5000);

