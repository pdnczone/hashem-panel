// ---- testing the way between two servers from here (node_probe.go) ----
// The path test needs no tunnel: the central starts it on the Iran server and
// joins the foreign server itself, with no code to copy. The benchmark
// measures the carriers of a tunnel between the two, on its Iran server.
let _np = null; // {server, client, mode, peer, run, view, rep, timer}
function npLink(s, c) { return (_ntLinks || []).find(l => Number(l.server) === s && Number(l.client) === c) || null; }
function openNodeProbe(a, b, mode, peer) {
  let sv = a, cl = b;
  if (typeof b !== 'number') [sv, cl] = ntPairFor(typeof a === 'number' ? a : undefined);
  if (_np && _np.timer) clearTimeout(_np.timer);
  _np = { server: sv, client: cl, mode: mode || (npLink(sv, cl) ? 'bench' : 'path'), peer: Number(peer) || 0, run: false, view: null, rep: null, timer: 0, fails: 0, err: '' };
  const seg = (m, label) => `<button type="button" class="np-seg-b" data-np-mode="${m}" aria-pressed="false" onclick="npMode('${m}')">${esc(label)}</button>`;
  const html = `<div class="xr-fields">
      <div class="xr-field"><label class="qs-label" for="npS">${esc(tr('', 'Iran server'))}</label><select class="hashem-input" id="npS" onchange="npPick()">${ntServerOpts(sv)}</select></div>
      <div class="xr-field"><label class="qs-label" for="npC">${esc(tr('', 'Foreign server'))}</label><select class="hashem-input" id="npC" onchange="npPick()">${ntServerOpts(cl)}</select></div>
    </div>
    <div class="np-seg" role="group" aria-label="${esc(tr('', 'Test'))}">${seg('path', tr('', 'Test the paths'))}${seg('bench', tr('', 'Benchmark the tunnel'))}</div>
    <div class="qs-hint" id="npHint"></div>
    <div id="npOut" class="np-out"></div>`;
  custModal(tr('', 'Test between servers'), html, tr('', 'Run the test'), npRun);
  $('custModalNo').textContent = tr('', 'Close'); // the dialog stays open on its results
  npMode(_np.mode);
  npPoll();
}
function npPick() {
  if (!_np) return;
  // the selects are locked while a test runs; a finished one stays on its servers until it expires
  if (_np.view && _np.view.active) api('/api/nodes', { action: 'pathtest-stop', server: _np.server, client: _np.client }).catch(() => {});
  _np.server = parseInt($('npS').value, 10); _np.client = parseInt($('npC').value, 10); _np.peer = 0;
  _np.view = null; _np.rep = null; _np.err = '';
  npMode(_np.mode);
}
function npMode(m) {
  if (!_np) return;
  _np.mode = m;
  document.querySelectorAll('.np-seg-b').forEach(b => { const on = b.dataset.npMode === m; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
  const link = npLink(_np.server, _np.client);
  const hint = m === 'path'
    ? tr('', 'Which transports get through between these two servers, measured with the real cores. No tunnel is needed and nothing stays installed; it takes about a minute.')
    : link ? tr('', 'Measures each carrier of the tunnel between these servers (latency, loss, jitter) on its Iran server and names the best one. Its users are not cut.')
      : tr('', 'There is no tunnel from this Iran server to this foreign server. Test the paths instead: it needs none.');
  $('npHint').textContent = hint;
  const y = $('custModalYes');
  if (y) { y.textContent = m === 'path' ? tr('', 'Test the paths') : tr('', 'Run the benchmark'); y.disabled = m === 'bench' && !link; }
  npRender();
}
async function npRun() {
  const n = _np;
  if (!n || n.run || (n.view && n.view.active)) return false; // one test at a time
  if (n.server === n.client || n.client < 0) throw new Error(tr('', 'Pick two different servers.'));
  n.run = true;
  n.err = ''; n.fails = 0;
  npRender();
  try {
    if (n.mode === 'path') {
      const sv = n.server, cl = n.client;
      const v = await api('/api/nodes', { action: 'pathtest-start', server: sv, client: cl });
      if (_np !== n) { // the dialog was closed while it started: stop it again
        api('/api/nodes', { action: 'pathtest-stop', server: sv, client: cl }).catch(() => {});
        return false;
      }
      n.view = v;
      n.run = false;
      npPoll();
    } else {
      const l = npLink(n.server, n.client);
      n.rep = await api('/api/nodes', { action: 'benchmark-run', server: n.server, client: n.client, peer_id: n.peer || (l ? Number(l.peer_id) : 0) });
      n.run = false;
    }
  } catch (e) { n.run = false; npRender(); throw e; }
  npRender();
  return false; // the dialog stays open on its results
}
async function npStop() {
  const n = _np;
  if (!n) return;
  try { await api('/api/nodes', { action: 'pathtest-stop', server: n.server, client: n.client }); } catch (_) { /* gone already */ }
  if (n.view) n.view.active = false;
  npRender();
}
// npPoll reads the Iran server's path test every 2 s while it runs and the
// dialog is open; closing the dialog stops a running test on both servers.
async function npPoll() {
  const n = _np;
  if (!n) return;
  clearTimeout(n.timer);
  const open = $('npOut') && !$('custModal').hidden;
  if (!open) {
    if (n.view && n.view.active) api('/api/nodes', { action: 'pathtest-stop', server: n.server, client: n.client }).catch(() => {});
    _np = null;
    return;
  }
  if (n.mode === 'path' && n.view && n.view.active && !document.hidden) {
    try { n.view = await api('/api/nodes?view=pathtest&server=' + n.server); n.fails = 0; } catch (e) {
      // the Iran server stopped answering: say so after a few tries, and stop asking
      if (++n.fails >= 3) { n.err = e.message; n.view.active = false; }
    }
    if (_np !== n) return;
    npRender();
  }
  n.timer = setTimeout(npPoll, n.view && n.view.active ? 2000 : 1000);
}
function npRender() {
  npRenderHTML();
  const out = $('npOut');
  if (out) out.querySelectorAll('.np-bar i[data-v]').forEach(i => i.style.setProperty('--np-v', i.dataset.v));
}
function npRenderHTML() {
  const out = $('npOut'), n = _np;
  if (!out || !n) return;
  const locked = n.run || !!(n.view && n.view.active);
  ['npS', 'npC'].forEach(id => { if ($(id)) $(id).disabled = locked; });
  document.querySelectorAll('.np-seg-b').forEach(b => { b.disabled = locked; });
  const y = $('custModalYes');
  if (y) y.disabled = locked || (n.mode === 'bench' && !npLink(n.server, n.client));
  const errBox = n.err ? `<div class="xr-err">${esc(n.err)}</div>` : '';
  const busy = label => `<div class="np-busy"><span class="ent-spinner" aria-hidden="true"></span>${esc(label)}</div>`;
  if (n.mode === 'path') {
    const v = n.view;
    if (n.run) { out.innerHTML = busy(tr('', 'Starting the test on both servers…')); return; }
    if (!v) { out.innerHTML = ''; return; }
    const remote = v.remote && v.remote.checks && v.remote.checks.length ? v.remote : null;
    const rows = (remote ? remote.checks : v.checks) || [];
    const settled = remote ? remote.settled : v.settled;
    const ok = rows.filter(c => c.status === 'ok');
    const max = Math.max(1, ...rows.map(c => Number(c.mbps) || 0));
    const order = { ok: 0, fail: 1, waiting: 2, skip: 3 };
    const sorted = settled ? rows.slice().sort((a, b) => (order[a.status] - order[b.status]) || ((b.mbps || 0) - (a.mbps || 0))) : rows;
    const fast = ok.filter(c => c.mbps > 0).sort((a, b) => b.mbps - a.mbps)[0];
    const state = v.active ? (v.phase === 'cores' ? tr('pt_cores', 'Downloading cores') : !v.joined ? tr('', 'Waiting for the foreign server…') : settled ? tr('pt_done', 'Finished') : tr('pt_running', 'Running'))
      : tr('pt_done', 'Finished');
    out.innerHTML = errBox + `<div class="np-sum">
        <div><b class="lm-num">${ok.length} / ${rows.length || '—'}</b><span>${esc(tr('', 'Transports that work'))}</span></div>
        <div><b data-no-i18n>${fast ? esc(ptRowName(fast).join(' ')) : '—'}</b><span>${esc(tr('', 'Fastest'))}${fast ? ' · <bdi>' + esc(fast.mbps + ' Mbit/s') + '</bdi>' : ''}</span></div>
        <div><b>${esc(state)}</b><span>${v.active && v.expires_in ? esc(ptLeft(v.expires_in)) : esc(tr('', 'State'))}</span></div>
      </div>
      <div class="np-rows">${sorted.map(c => {
        const st = PT_STATUS[c.status] || PT_STATUS.waiting, [eng, name] = ptRowName(c);
        const w = c.mbps ? Math.max(3, Math.round(c.mbps / max * 100)) : 0;
        return `<div class="np-row ${st[0]}"><span class="np-dot" aria-hidden="true"></span>
          <span class="np-name"><b data-no-i18n>${esc(eng)}</b><small data-no-i18n>${esc(name)}${c.port ? ' · ' + esc(c.port + '/' + c.proto) : ''}</small></span>
          <span class="np-bar" title="${esc(c.mbps ? c.mbps + ' Mbit/s' : '')}"><i data-v="${(w / 100).toFixed(2)}"></i></span>
          <span class="np-val lm-num">${c.mbps ? esc(c.mbps + ' Mbit/s') : esc(tr(st[1], st[2]))}</span>
          <span class="np-val np-v2 lm-num">${c.rtt_ms ? esc(c.rtt_ms + ' ms') : '—'}</span>
          ${c.note ? `<span class="np-note" dir="ltr" data-no-i18n>${esc(c.note)}</span>` : ''}</div>`;
      }).join('')}</div>
      ${(v.notes || []).length ? `<ul class="qs-hint">${v.notes.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
      ${v.active ? `<div class="lm-acts"><button type="button" class="hashem-btn hashem-btn-ghost u-btn-30" onclick="npStop()">${esc(tr('', 'Stop the test'))}</button></div>` : ''}`;
    return;
  }
  if (n.run) { out.innerHTML = busy(tr('', 'Measuring every carrier… this can take a few minutes.')); return; }
  const r = n.rep;
  if (!r) { out.innerHTML = ''; return; }
  const ms = (r.metrics || []).slice().sort((a, b) => (b.score || 0) - (a.score || 0));
  const best = ms.find(m => m.is_recommended) || ms[0];
  const usable = best && best.score > 0 && best.packet_loss < 100;
  const cls = m => m.status === 'healthy' || m.status === 'good' ? 'ok' : m.status === 'warning' ? 'warn' : m.status === 'down' || m.status === 'critical' ? 'err' : 'dim';
  out.innerHTML = `<div class="np-sum">
      <div><b data-no-i18n>${usable ? esc((best.name || best.id).replace(/\s*\(.*?\)/, '')) : '—'}</b><span>${esc(usable ? tr('', 'Best carrier') : tr('', 'No carrier answered'))}</span></div>
      <div><b class="lm-num">${usable ? esc(best.score + ' / 100') : '—'}</b><span>${esc(tr('', 'Score'))}</span></div>
      <div><b data-no-i18n>${esc(r.active_carrier || '—')}</b><span>${esc(tr('', 'In use now'))}</span></div>
    </div>
    <div class="np-rows">${ms.map(m => `<div class="np-row ${cls(m)}${m === best && usable ? ' best' : ''}"><span class="np-dot" aria-hidden="true"></span>
        <span class="np-name"><b data-no-i18n>${esc((m.name || m.id).replace(/\s*\(.*?\)/, ''))}</b><small data-no-i18n>${esc(m.id)}${m.is_active ? ' · ' + esc(tr('', 'in use')) : ''}</small></span>
        <span class="np-bar" title="${esc(String(m.score || 0))}"><i data-v="${(Math.min(100, m.score || 0) / 100).toFixed(2)}"></i></span>
        <span class="np-val lm-num">${m.avg_rtt_ms > 0 ? esc(m.avg_rtt_ms.toFixed(0) + ' ms') : '—'}</span>
        <span class="np-val np-v2 lm-num">${esc(tr('', 'loss'))} ${esc(String(m.packet_loss ?? '—'))}%</span>
        ${m.error_detail ? `<span class="np-note" dir="ltr" data-no-i18n>${esc(m.error_detail)}</span>` : ''}</div>`).join('')}</div>
    ${usable && !best.is_active ? `<div class="lm-acts"><button type="button" class="hashem-btn hashem-btn-secondary u-btn-30" onclick="custModalClose(); ntOpen(${Number(n.server)}, 'tunnel', 'swap:${Number(n.peer || (npLink(n.server, n.client) || {}).peer_id || 0)}')">${esc(tr('', 'Swap the carrier'))}</button></div>` : ''}`;
}

async function ntRemove(server, client, peer, hub) {
  if (!await entConfirm(tr('', 'Remove this tunnel?'), tr('', 'The foreign server\'s end is removed first, then the Iran server\'s. Users of this tunnel are cut.'), tr('', 'Remove'))) return;
  try { await api('/api/nodes', { action: 'tunnel-remove', server, client, peer_id: peer, hub }); loadNodes(); } catch (e) { toastErr(tr('', 'Failed'), e.message); }
}
async function ntRestart(server, client, peer, hub) {
  if (!await entConfirm(tr('', 'Restart this tunnel?'), tr('', 'Its engine is restarted on the Iran server, then on the foreign one. Users of this tunnel are cut for a few seconds.'), tr('', 'Restart'))) return;
  try { await api('/api/nodes', { action: 'tunnel-restart', server, client, peer_id: peer, hub }); loadNodes(); } catch (e) { toastErr(tr('', 'Failed'), e.message); }
}
async function ntRemoveLeft(id) {
  try { await api('/api/nodes', { action: 'tunnel-remove', left: id }); loadNodes(); } catch (e) { toastErr(tr('', 'Failed'), e.message); }
}
async function ntForget(id) {
  try { renderNodes(await api('/api/nodes', { action: 'tunnel-forget', left: id })); } catch (e) { toastErr(tr('', 'Failed'), e.message); }
}

