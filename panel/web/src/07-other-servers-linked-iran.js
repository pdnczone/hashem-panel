// ---- the other servers: linked Iran hubs and this server's foreign servers (update_remote.go) ----

let _updOthersTimer = null, _updOthersRan = false;
const UPD_KIND = { hub: 'Iran hub', foreign: 'Foreign server' };
const UPD_STEP = { waiting: ['info', 'Waiting'], updating: ['warn', 'Updating'], done: ['ok', 'Done'], failed: ['err', 'Failed'] };
async function loadOtherServers(fresh) {
  const card = $('updOthersCard');
  if (!card) return;
  let d;
  try { d = await api('/api/update/remote' + (fresh ? '?refresh=1' : '')); } catch (e) { $('updOthersMsg').textContent = e.message; return; }
  const srv = d.servers || [], job = d.job || {}, steps = job.steps || [];
  if (!_nodes && typeof loadNodes === 'function') { try { await loadNodes(); } catch (_) { /* not a central */ } }
  const central = !!(_nodes && _nodes.role === 'central');
  card.hidden = !srv.length && !central;
  $('updOthersNodes').classList.toggle('hidden', !central);
  const stepOf = k => steps.find(x => x.key === k);
  $('updOthers').innerHTML = srv.map(s => {
    const st = stepOf(s.key), sv = st && UPD_STEP[st.state];
    const ver = !s.reachable ? `<span class="badge err">${esc(tr('', 'Not reachable'))}</span>`
      : `<bdi class="lm-num" dir="ltr">${esc(s.version || '—')}</bdi> ` + (s.differs ? `<span class="badge warn">${esc(tr('', 'Different'))}</span>` : `<span class="badge ok">${esc(tr('', 'Same'))}</span>`);
    const btn = s.reachable && s.differs && !job.running
      ? `<button type="button" class="hashem-btn hashem-btn-secondary u-btn-30" onclick="updOthersRun([${jsArg(s.key)}])">${esc(tr('', 'Update'))}</button>` : '';
    return `<div class="lm-row"><div class="lm-head"><div class="lm-name"><b>${esc(s.name)}</b>
      <small class="lm-num">${esc([tr('', UPD_KIND[s.kind] || s.kind), s.addr || ''].filter(Boolean).join(' · '))}</small></div>
      <span>${ver}</span></div>
      ${s.error ? `<div class="qs-hint">${esc(s.error)}</div>` : ''}
      ${sv ? `<div class="qs-hint"><span class="badge ${sv[0]}">${esc(tr('', sv[1]))}</span> ${esc(st.detail || '')}</div>` : ''}
      ${btn ? `<div class="lm-acts">${btn}</div>` : ''}</div>`;
  }).join('') || `<div class="qs-hint">${esc(tr('', 'This server has no linked Iran hub and no foreign server to update. Nodes are updated with Update Nodes.'))}</div>`;
  const differ = srv.filter(s => s.reachable && s.differs);
  $('updOthersAll').hidden = !differ.length || !!job.running;
  $('updOthersAll').textContent = tr('', 'Update All') + (differ.length ? ' (' + differ.length + ')' : '');
  $('updOthersMsg').textContent = job.running ? tr('', 'Updating the other servers one at a time…') : '';
  clearTimeout(_updOthersTimer);
  if (job.running) { _updOthersRan = true; _updOthersTimer = setTimeout(() => { if (!$('tab-update').hidden || _updOthersRan) loadOtherServers(false); }, 4000); }
  else if (_updOthersRan) {
    _updOthersRan = false;
    const bad = steps.filter(x => x.state === 'failed').length, ok = steps.filter(x => x.state === 'done').length;
    if (bad) toastWarn(tr('', 'Some servers were not updated'), ok + ' ' + tr('', 'done') + ', ' + bad + ' ' + tr('', 'failed'));
    else toastOk(tr('', 'The other servers are updated'), ok + ' ' + tr('', 'done'));
    if (typeof loadClusterStatus === 'function' && !$('tab-cluster').hidden) loadClusterStatus();
  }
}
async function updOthersRun(keys) {
  const n = keys ? keys.length : (($('updOthersAll').textContent.match(/\d+/) || [])[0] || '');
  if (!await entConfirm(tr('', 'Update the other servers'),
    docTpl('Update {0} server(s) to {1}? They are updated one at a time; only their panels restart, tunnels keep running.', [n, updState.current || tr('', 'this server\'s version')]),
    tr('', 'Update'))) return;
  try {
    await api('/api/update/remote', keys ? { keys } : { all: true });
    _updOthersRan = true;
    toastOk(tr('', 'Updating the other servers'), tr('', 'Progress shows on the Update tab.'));
  } catch (e) { toastErr(tr('', 'Cannot update the other servers'), e.message || String(e)); }
  loadOtherServers(false);
}
function clRemoteUpdate(key) { updOthersRun([key]); }
(() => { // app.js runs at the end of the body: the card is there
  const r = $('updOthersRefresh'), a = $('updOthersAll'), n = $('updOthersNodes');
  if (r) r.addEventListener('click', () => loadOtherServers(true));
  if (a) a.addEventListener('click', () => updOthersRun(null));
  if (n) n.addEventListener('click', () => { if (typeof nodeFleetUpdateOpen === 'function') nodeFleetUpdateOpen(); });
})();

async function loadPeerVersion() {
  let p;
  try { p = await api('/api/update/peer'); } catch (_) { return; }
  const row = $('updPeerRow');
  if (!row || !p.configured) return;
  let v, st = 'warn';
  const ver = () => '<bdi class="v" dir="ltr">' + esc(p.version) + '</bdi>';
  if (!p.reachable) { v = '<span class="v dim">' + esc(tr('', 'Not reachable')) + '</span>'; st = ''; }
  else if (!p.version) v = '<span class="badge warn">' + esc(tr('', 'Older version: update it too')) + '</span>';
  else if (p.same) { v = ver() + '<span class="badge ok">' + esc(tr('', 'Same')) + '</span>'; st = 'ok'; }
  else v = ver() + '<span class="badge warn">' + esc(tr('', 'Different: update both servers')) + '</span>';
  row.className = 'upd-stat' + (st ? ' ' + st : '');
  row.innerHTML = updTileHTML('server', tr('', 'Other server'), v);
  row.hidden = false;
}

async function loadRollback() {
  const sel = $('rbTag'), b = $('rbBtn');
  try {
    const r = await api('/api/releases');
    const cur = updState.current;
    const rels = r.releases || [];
    sel.innerHTML = rels.map(x => '<option value="' + esc(x.tag) + '">' + esc(x.tag) +
      (x.date ? ' · ' + esc(new Date(x.date).toLocaleDateString(undefined, tzOpt({}))) : '') +
      (x.tag === cur ? ' · ' + esc(tr('', 'installed')) : '') + '</option>').join('') ||
      '<option value="">' + esc(tr('', 'No releases')) + '</option>';
    const syncBtn = () => { b.disabled = !sel.value || sel.value === updState.current || updState.busy; };
    sel.onchange = syncBtn;
    syncBtn();
  } catch (e) { sel.innerHTML = '<option value="">' + esc(e.message) + '</option>'; b.disabled = true; }
}

function updStep(name, state) {
  const li = $('updSteps').querySelector('[data-step="' + name + '"]');
  if (li) li.dataset.state = state;
}

// Install `tag` (or the newest of the channel) and follow the restart until
// the panel answers with a different version.
async function runUpdate(tag) {
  let before = '';
  try { before = (await (await fetch(at('/api/health'), {cache: 'no-store'})).json()).version || ''; } catch (_) { /* unknown */ }
  updState.busy = true;
  ['updateBtn', 'updCheckBtn', 'rbBtn', 'updChannel'].forEach(id => { $(id).disabled = true; });
  const steps = $('updSteps');
  steps.hidden = false;
  steps.querySelectorAll('li').forEach(li => { delete li.dataset.state; });
  updStep('dl', 'active');
  const msg = $('updateMsg');
  msg.textContent = tr('', 'Downloading and checking the new version. This can take a minute on slow links.');
  let r;
  try {
    r = await api('/api/update', tag ? {tag} : {});
  } catch (e) {
    updStep('dl', 'fail');
    msg.textContent = e.message;
    toastErr(tr('', 'Update failed'), e.message);
    updState.busy = false;
    ['updCheckBtn', 'updChannel'].forEach(id => { $(id).disabled = false; });
    loadVersion();
    return;
  }
  if (/already latest/.test(r.detail || '')) {
    steps.hidden = true;
    updState.busy = false;
    msg.textContent = tr('', 'Already on the newest version.');
    loadVersion();
    return;
  }
  updStep('dl', 'done');
  updStep('restart', 'active');
  msg.textContent = r.guarded
    ? tr('', 'Restarting the panel. If the new version does not start within a minute, the previous one is put back automatically.')
    : tr('', 'Restarting the panel.');
  const t0 = Date.now();
  let warned = false;
  const tick = async () => {
    let h = null;
    try { h = await (await fetch(at('/api/health'), {cache: 'no-store'})).json(); } catch (_) { /* restarting */ }
    if (h && h.status === 'ok' && h.version && h.version !== before) {
      updStep('restart', 'done');
      updStep('back', 'active');
      msg.textContent = docTpl('Running {0}. Reloading…', [r.to || h.version]);
      setTimeout(() => location.reload(), 1200);
      return;
    }
    const secs = (Date.now() - t0) / 1000;
    if (secs > 75 && !warned) {
      warned = true;
      msg.textContent = r.guarded
        ? tr('', 'The new version has not answered yet. If it does not start, the previous version comes back by itself; this page follows.')
        : tr('', 'The panel has not come back yet. If this lasts, run "systemctl status gre-panel" on the server.');
    }
    if (secs > 150) {
      updStep('restart', 'fail');
      updState.busy = false;
      ['updCheckBtn', 'updChannel'].forEach(id => { $(id).disabled = false; });
      loadVersion();
      return;
    }
    setTimeout(tick, 2000);
  };
  setTimeout(tick, 2500);
}

$('updateBtn').onclick = async () => {
  if (!await entConfirm(docTpl('Update to {0}?', [updState.latest]),
    tr('', 'Only the panel restarts, for a few seconds; tunnels keep running. If the new version does not start, the previous one is put back automatically. Update the other server too, so both run the same version.'),
    tr('', 'Update'))) return;
  runUpdate('');
};
$('updCheckBtn').onclick = () => loadVersion(true);
$('rbBtn').onclick = async () => {
  const tag = $('rbTag').value; if (!tag) return;
  if (!await entConfirm(docTpl('Install {0}?', [tag]),
    docTpl('Installs {0} in place of {1}, even when it is older. Only the panel restarts; tunnels keep running. Install the same version on the other server too.', [tag, updState.current]),
    tr('', 'Install'))) return;
  runUpdate(tag);
};
$('updChannel').onchange = async e => {
  const ch = e.target.value;
  if (ch !== 'dev' && ch !== 'stable') return;
  try {
    await api('/api/update/channel', {channel: ch});
    toastOk(tr('upd_channel', 'Update channel'), ch === 'dev' ? tr('upd_channel_dev', 'Dev') : tr('upd_channel_stable', 'Stable'));
  } catch (e) { toastErr(tr('', 'Could not change the channel'), e.message); }
  loadVersion(true);
};
// ---------- interactive terminal (Phase 3: xterm.js + WS + PTY) ----------
const termState = { ready: false, enabled: false, ws: null, term: null, fit: null, search: null, hb: null, fontSize: 14, libs: false, connecting: false };
function termLibURLs() { return [at('/xterm.js'), at('/xterm-fit.js'), at('/xterm-search.js')]; }
function termLoadLibs() {
  if (termState.libs) return Promise.resolve();
  if (window.Terminal && window.FitAddon && window.SearchAddon) { termState.libs = true; return Promise.resolve(); }
  return new Promise((resolve, reject) => {
    const urls = termLibURLs();
    let i = 0;
    const next = () => {
      if (i >= urls.length) { termState.libs = !!(window.Terminal); termState.libs ? resolve() : reject(new Error('terminal libs failed to load')); return; }
      const s = document.createElement('script');
      s.src = urls[i++]; s.async = false;
      s.onload = next; s.onerror = () => reject(new Error('cannot load terminal library'));
      document.head.appendChild(s);
    };
    next();
  });
}
function termSetDot(state, label) {
  const d = $('termDot');
  if (d) { d.className = 'status-indicator ' + (state === 'on' ? 'active' : state === 'warn' ? 'offline' : ''); $('termDotTxt').textContent = label; }
  const live = $('termLiveDot'); if (live) live.classList.toggle('hidden', state !== 'on');
  const btn = $('termConnBtn'); if (btn) btn.textContent = state === 'on' ? 'Disconnect' : 'Connect';
}
function termOverlay(show, title, sub) {
  const ov = $('termOverlay'); if (!ov) return;
  ov.classList.toggle('hidden', !show);
  if (title) $('termOverlayTitle').textContent = title;
  if (sub) $('termOverlaySub').textContent = sub;
}

// ---- optional TOTP 2FA (Settings) ----
const twofa = {enabled: false, step: 'idle'};
function twofaRender() {
  $('twofaState').textContent = twofa.enabled
    ? 'Enabled. Sign-in needs your password and an authenticator code (or a one-time recovery code).'
    : 'Disabled. Enable it to require an authenticator code at sign-in.';
  $('twofaSetupBox').classList.toggle('hidden', twofa.step !== 'setup');
  $('twofaDisableBox').classList.toggle('hidden', twofa.step !== 'disable');
  $('twofaCancel').classList.toggle('hidden', twofa.step === 'idle');
  $('twofaBtn').textContent = twofa.step === 'setup' ? 'Confirm & enable' : twofa.step === 'disable' ? 'Disable 2FA' : (twofa.enabled ? 'Disable 2FA…' : 'Enable 2FA');
}
async function advisorRefresh() {
  try {
    const r = await api('/api/carrier/advice');
    const a = (r.advice || [])[0] || {};
    $('advMsg').textContent = (a.level === 'warn' ? '' : a.level === 'ok' ? '✓ ' : 'ℹ ') + (a.message || '') + (a.suggest ? '  → consider: ' + a.suggest : '');
    $('advStats').textContent = (r.stats || []).map(x => x.carrier + ': ' + x.up_pct + '% up (' + x.samples + ' samples)').join(' · ');
    const [p, n] = await Promise.all([api('/api/suggest?kind=port&n=4'), api('/api/suggest?kind=sni&n=3')]);
    $('advSuggest').textContent = 'free ports: ' + ((p.ports || []).join(', ') || 'none') + ' · SNI: ' + ((n.sni || []).join(', ') || 'none');
  } catch(e) {}
}
$('advRefresh').onclick = advisorRefresh;
// Settings: the chips above the groups scroll to one of them.
(function initSetNav() {
  const nav = $('setNav');
  if (!nav) return;
  nav.onclick = e => {
    const b = e.target.closest('button[data-set]');
    const g = b && $(b.dataset.set);
    if (!g) return;
    const still = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    g.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'start' });
  };
})();
