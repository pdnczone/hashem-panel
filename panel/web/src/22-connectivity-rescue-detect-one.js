// ============================================================
// Connectivity Rescue: detect a one-way block and reverse the dial direction.
// Nothing is changed until the user clicks; the banner only reports.
// ============================================================
let _rsc = null, _rscFull = false, _rscMode = '';
function rscSet(id, v) { const e = $(id); if (e) e.textContent = v; }
async function loadRescue() {
  try { _rsc = await api('/api/rescue' + (_rscFull ? '?full=1' : '')); rscRender(); return true; }
  catch (e) { reportErr('rescue', e); return false; }
}
function rscBadge(kind, key) {
  const b = $('rscBadge'); b.className = 'badge ' + kind;
  rscSet('rscBadgeTxt', tr(key, key));
}
function rscBtn(id, key, cls, fn) {
  const b = document.createElement('button'); b.type = 'button'; b.id = id; b.className = 'hashem-btn ' + cls;
  b.textContent = tr(key, key); b.onclick = fn; return b;
}
function rscRender() {
  const s = _rsc || {}, card = $('rescueCard'), ban = $('rscBanner');
  const active = !!s.role, show = true; // always visible: Iran hub must reach Join with code
  card.hidden = !show;
  // Banner: only on the tunnel-less detection state, and only outside the card's own tab flow.
  ban.hidden = !(s.suspected && !active);
  if (!show) return;
  const acts = $('rscActs'); acts.textContent = '';
  const det = $('rscDet'); det.textContent = '';
  $('rscForm').hidden = _rscMode !== 'enable'; $('rscJoin').hidden = _rscMode !== 'join';
  const ic = $('rscIc'); ic.className = 'rsc-ic' + (active ? (s.block_lifted ? ' warn' : ' ok') : (s.suspected ? ' warn' : ''));
  let msg = '';
  if (!s.frp_ok) msg = tr('rsc_nocfg', '');
  if (active) {
    const onBadge = s.auto_triggered ? 'rsc_b_on_auto' : 'rsc_b_on';
    if (s.role === 'origin') {
      rscBadge(s.connected ? 'ok' : 'warn', s.connected ? onBadge : 'rsc_b_wait');
      msg = msg || fleetFmt(s.auto_triggered ? 'rsc_origin_auto' : 'rsc_origin', { n: (s.ports || []).length, ip: s.remote_ip });
    } else {
      rscBadge(s.connected ? 'ok' : 'warn', s.connected ? onBadge : 'rsc_b_wait');
      msg = msg || fleetFmt(s.auto_triggered ? 'rsc_entry_auto' : 'rsc_entry', { n: (s.ports || []).length, ip: s.remote_ip });
    }
    if (s.block_lifted) { rscBadge('warn', 'rsc_b_lift'); msg += ' ' + tr('rsc_lift', ''); }
    const rows = [[tr('rsc_conn', ''), s.connected ? tr('rsc_conn_ok', '') : tr('rsc_conn_no', '')],
      ['TCP/UDP', (s.ports || []).join(', ')]];
    if (s.direct && s.direct.length) rows.push([tr('rsc_direct', ''), s.direct.join(', ')]);
    if (s.role === 'entry' && s.relay && s.relay.length) rows.push([tr('rsc_relay', ''), s.relay.join(', ')]);
    if (s.skipped && s.skipped.length) rows.push([tr('rsc_skipped', '').replace('{p}', '').replace(/[:：]\s*$/, ''), s.skipped.join(', ')]);
    if (s.services) rows.push([tr('rsc_svc', ''), Object.entries(s.services).map(([k, v]) => k + (v ? ' ✓' : ' ✗')).join('  ')]);
    rows.forEach(([k, v]) => { const d = document.createElement('div'); d.className = 'rsc-row'; const a = document.createElement('span'); a.textContent = k; const b = document.createElement('b'); b.textContent = v; d.append(a, b); det.appendChild(d); });
    if (s.role === 'origin' && s.offer_pending) { const h = document.createElement('div'); h.className = 'qs-hint'; h.textContent = tr('rsc_auto', ''); det.appendChild(h); }
    if (s.role === 'origin') acts.appendChild(rscBtn('rscGetCode', 'rsc_getcode', 'hashem-btn-secondary', rscShowCode));
    acts.appendChild(rscBtn('rscDisable', 'rsc_disable', 'hashem-btn-danger', rscDisable));
  } else if (_rscMode === 'enable') {
    rscBadge('', 'rsc_b_off'); msg = msg || tr('rsc_idle_warn', '');
    acts.appendChild(rscBtn('rscEnableGo', 'rsc_enable', 'hashem-btn-primary', rscEnable));
    acts.appendChild(rscBtn('rscCancel', 'rsc_cancel', 'hashem-btn-secondary', () => { _rscMode = ''; rscRender(); }));
  } else if (_rscMode === 'join') {
    rscBadge('', 'rsc_b_off'); msg = msg || tr('rsc_auto', '');
    acts.appendChild(rscBtn('rscJoinGo', 'rsc_apply', 'hashem-btn-primary', rscJoin));
    acts.appendChild(rscBtn('rscCancel', 'rsc_cancel', 'hashem-btn-secondary', () => { _rscMode = ''; rscRender(); }));
  } else {
    rscBadge(s.suspected ? 'warn' : '', s.suspected ? 'rsc_b_susp' : 'rsc_b_off');
    msg = msg || tr(s.suspected ? 'rsc_idle_warn' : 'rsc_idle_ok', '');
    acts.appendChild(rscBtn('rscOpenEnable', 'rsc_enable', 'hashem-btn-primary', rscOpenEnable));
    acts.appendChild(rscBtn('rscOpenJoin', 'rsc_join', 'hashem-btn-secondary', () => { _rscMode = 'join'; rscRender(); $('rscCode').focus(); }));
    acts.appendChild(rscBtn('rscProbe', 'rsc_check', 'hashem-btn-ghost', rscProbe));
    acts.appendChild(rscBtn('rscAuto', s.auto_mode ? 'rsc_auto_is_on' : 'rsc_auto_is_off', 'hashem-btn-ghost', rscToggleAuto));
  }
  rscSet('rscMsg', msg);
}
async function rscOpenEnable() {
  _rscFull = true; await loadRescue(); const s = _rsc || {};
  _rscMode = 'enable';
  if (!$('rscRemote').value && s.suggest_remote) $('rscRemote').value = s.suggest_remote;
  if (!$('rscPorts').value && (s.suggest_ports || []).length) $('rscPorts').value = s.suggest_ports.join(', ');
  rscRender(); $('rscRemote').focus();
}
async function rscToggleAuto() {
  const on = !(_rsc && _rsc.auto_mode);
  if (on && !await entConfirm(tr('rsc_title', ''), tr('rsc_auto_on_q', ''), tr('rsc_enable', ''))) return;
  try { await api('/api/rescue', { action: 'auto', enabled: on }); await loadRescue(); }
  catch (e) { toastErr(e.message || String(e)); }
}
async function rscProbe() {
  const b = $('rscProbe'); if (b) b.disabled = true;
  try {
    const r = await api('/api/rescue', { action: 'probe' });
    const v = r.result && r.result.verdict;
    const k = { ok: 'rsc_probe_ok', one_way_block: 'rsc_probe_block', host_unreachable: 'rsc_probe_down', service_down: 'rsc_probe_svc' }[v] || 'rsc_probe_down';
    (v === 'ok' ? toastOk : toastWarn)(tr(k, k));
    await loadRescue();
  } catch (e) { toastErr(e.message || String(e)); reportErr('rescue', e); }
  finally { if ($('rscProbe')) $('rscProbe').disabled = false; }
}
async function rscEnable() {
  if (!await entConfirm(tr('rsc_confirm_t', ''), tr('rsc_confirm_b', ''), tr('rsc_enable', ''))) return;
  const b = $('rscEnableGo'); if (b) b.disabled = true;
  try {
    await api('/api/rescue', { action: 'enable', remote_ip: $('rscRemote').value.trim(), ports: $('rscPorts').value.trim() });
    _rscMode = ''; toastOk(tr('rsc_done', '')); await loadRescue(); rscShowCode();
  } catch (e) { toastErr(e.message || String(e)); }
  finally { if ($('rscEnableGo')) $('rscEnableGo').disabled = false; }
}
async function rscJoin() {
  const b = $('rscJoinGo'); if (b) b.disabled = true;
  try {
    await api('/api/rescue', { action: 'join', code: $('rscCode').value.trim() });
    $('rscCode').value = ''; _rscMode = ''; toastOk(tr('rsc_done', '')); await loadRescue();
  } catch (e) { toastErr(e.message || String(e)); }
  finally { if ($('rscJoinGo')) $('rscJoinGo').disabled = false; }
}
async function rscDisable() {
  if (!await entConfirm(tr('rsc_dis_t', ''), tr('rsc_dis_b', ''), tr('rsc_disable', ''))) return;
  try { await api('/api/rescue', { action: 'disable' }); _rscMode = ''; toastOk(tr('rsc_removed', '')); await loadRescue(); }
  catch (e) { toastErr(e.message || String(e)); }
}
async function rscShowCode() {
  try {
    const r = await api('/api/rescue', { action: 'code' });
    const box = $('rscDet'); let row = $('rscCodeRow');
    if (!row) { row = document.createElement('div'); row.id = 'rscCodeRow'; row.className = 'rsc-code'; box.appendChild(row); }
    row.textContent = '';
    const inp = document.createElement('input'); inp.className = 'hashem-input mono'; inp.readOnly = true; inp.value = r.code; inp.setAttribute('aria-label', tr('rsc_code', ''));
    inp.onfocus = () => inp.select();
    const cp = document.createElement('button'); cp.type = 'button'; cp.className = 'hashem-btn hashem-btn-secondary'; cp.textContent = tr('rsc_copy', '');
    cp.onclick = () => { navigator.clipboard.writeText(r.code).then(() => toastOk(tr('rsc_copied', '')), () => { inp.select(); }); };
    row.append(inp, cp);
  } catch (e) { toastErr(e.message || String(e)); }
}
$('rscBanGo').onclick = () => { goTab('tunnel'); setTimeout(() => { $('rescueCard').scrollIntoView({ behavior: 'smooth', block: 'start' }); rscOpenEnable(); }, 80); };
makePoller(async () => { if ($('app').classList.contains('hidden')) return true; return await loadRescue(); }, 20000);
// First paint must not wait a whole poll interval: fetch once as soon as the app is visible.
(function rscFirst(n) { if (!$('app').classList.contains('hidden')) { loadRescue(); return; } if (n < 40) setTimeout(() => rscFirst(n + 1), 500); })(0);

// ============================================================
// Stage 3: command palette, collapsible sidebar + alert badges,
// table tools (filter / sort / density), onboarding.
// ============================================================
// ---- nav badges (sidebar + drawer share them) ----
function navBadge(tab, n, kind, titleKey) {
  document.querySelectorAll('[data-tab="' + tab + '"] .nav-badge').forEach(b => {
    b.classList.toggle('hidden', !n);
    b.textContent = n > 9 ? '9+' : String(n || '');
    b.className = 'nav-badge u-ml-auto ' + (kind || 'warn') + (n ? '' : ' hidden');
    const t = n ? fleetFmt(titleKey, { n }) : '';
    b.title = t; b.setAttribute('aria-label', t);
  });
}
function uiObserve(s) {
  const peers = ((s && s.peers) || []).concat(hubLinks(s && s.hubs), g6Links(s && s.g6)), L = (s && s.local) || {};
  let bad = peers.filter(p => p.health_state ? p.health_state !== 'healthy' : !(p.gre_up && p.frp_up && p.ping_ok)).length;
  const anyDown = peers.some(p => !p.gre_up && !p.frp_up);
  if (!peers.length && L.gre && L.gre.exists && !L.frp_up) bad = 1;
  navBadge('tunnel', bad, (anyDown || (!peers.length && bad)) ? 'err' : 'warn', 'badge_tunnel');
  // onboarding: only when nothing is configured at all
  // `role` is always populated (it has a default), so it cannot signal "configured".
  const bObj = (_sshfwdData || (window._lastDash && window._lastDash.bagher) || window._lastBagher || {});
  const bagherConfigured = !!(bObj.is_active || bObj.enabled || bObj.connected || bObj.has_config || (bObj.remote_host && bObj.remote_host.length) || (Array.isArray(bObj.ports) && bObj.ports.length));
  const empty = !peers.length && !(L.gre && L.gre.exists) && !L.frp_up && !bagherConfigured;
  let dismissed = false; try { dismissed = localStorage.getItem('hashem_onb_done') === '1'; } catch (e) { /* storage blocked */ }
  window._hashemEmpty = empty; // refreshDash shows a neutral "not set up" state instead of errors
  const c = $('onbCard'); if (c) c.hidden = !empty || dismissed;
}
{ const _rd = renderDoctor; renderDoctor = function (rep) { _rd(rep); try { navBadge('doctor', !rep || rep.configured === false ? 0 : ((rep.findings || []).filter(f => f.severity !== 'minor').length), rep && rep.rating === 'critical' ? 'err' : 'warn', 'badge_doctor'); } catch (e) { /* cosmetic */ } }; }
$('onbGo').onclick = () => goTab('setup');
function onbHide() { try { localStorage.setItem('hashem_onb_done', '1'); } catch (e) { /* session only */ } $('onbCard').hidden = true; }
$('onbLater').onclick = onbHide; $('onbX').onclick = onbHide;

// ---- sidebar collapse ----
function sbIsCollapsed() { return document.documentElement.dataset.sb === '1'; }
function sbApply() {
  const c = sbIsCollapsed(), b = $('sbToggle');
  if (b) { b.setAttribute('aria-pressed', c ? 'true' : 'false'); const t = tr(c ? 'sb_expand' : 'sb_collapse', c ? 'Expand sidebar' : 'Collapse sidebar'); b.setAttribute('aria-label', t); b.title = t; }
  // icon-only rows still need an accessible name + tooltip
  document.querySelectorAll('#sideNav [data-tab]').forEach(n => {
    const lab = n.querySelector('[data-i18n]'); const t = lab ? lab.textContent.trim() : '';
    if (c && t) { n.title = t; n.setAttribute('aria-label', t); } else { n.removeAttribute('title'); n.removeAttribute('aria-label'); }
  });
}
function sbSet(c) {
  if (c) document.documentElement.dataset.sb = '1'; else delete document.documentElement.dataset.sb;
  try { localStorage.setItem('hashem_sb', c ? '1' : '0'); } catch (e) { /* session only */ }
  sbApply();
}
$('sbToggle').onclick = () => sbSet(!sbIsCollapsed());
sbApply();

// ---- table density ----
function densApply() {
  const c = document.documentElement.dataset.dens === 'compact';
  document.querySelectorAll('#densSeg [data-dens]').forEach(b => b.setAttribute('aria-pressed', (b.dataset.dens === 'compact') === c ? 'true' : 'false'));
}
function densSet(v) {
  if (v === 'compact') document.documentElement.dataset.dens = 'compact'; else delete document.documentElement.dataset.dens;
  try { localStorage.setItem('hashem_dens', v); } catch (e) { /* session only */ }
  densApply();
}
$('densSeg').addEventListener('click', e => { const b = e.target.closest('[data-dens]'); if (b) densSet(b.dataset.dens); });
densApply();

// ---- table tools: filter + sortable headers (errors table) ----
function tblRefilter() {
  const wrap = $('errList'), inp = $('errFilter'); if (!wrap || !inp) return;
  const q = inp.value.trim().toLowerCase(), rows = wrap.querySelectorAll('tbody tr');
  let shown = 0;
  rows.forEach(r => { const ok = !q || r.textContent.toLowerCase().includes(q); r.hidden = !ok; if (ok) shown++; });
  const c = $('errFilterCount'); if (c) c.textContent = rows.length && q ? fleetFmt('tbl_shown', { n: shown, t: rows.length }) : '';
}
$('errFilter').addEventListener('input', tblRefilter);
function tblSort(th) {
  const table = th.closest('table'), idx = +th.dataset.sort, body = table.tBodies[0];
  const dir = th.getAttribute('aria-sort') === 'ascending' ? 'descending' : 'ascending';
  table.querySelectorAll('th[data-sort]').forEach(h => h.setAttribute('aria-sort', 'none'));
  th.setAttribute('aria-sort', dir);
  const rows = Array.from(body.rows);
  rows.sort((a, b) => { const x = a.cells[idx].textContent.trim(), y = b.cells[idx].textContent.trim(); return (dir === 'ascending' ? 1 : -1) * x.localeCompare(y, undefined, { numeric: true }); });
  rows.forEach(r => body.appendChild(r));
}
document.addEventListener('click', e => { const th = e.target.closest && e.target.closest('th[data-sort]'); if (th) tblSort(th); });
document.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('th[data-sort]')) { e.preventDefault(); tblSort(e.target); } });

