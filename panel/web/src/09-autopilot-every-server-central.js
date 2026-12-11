// ---- Autopilot on every server of a central (node_manage.go) ----
// Each Iran server runs its own Autopilot; this card shows them together.
let _apFleet = null, _apFleetBusy = false;
const apFleetOn = () => { try { return !NV && _nodePickList.length > 0; } catch (_) { return false; } }; // the list is declared further down
async function apFleetLoad() {
  const card = $('apFleetCard');
  if (!card) return;
  card.hidden = !apFleetOn();
  if (card.hidden || _apFleetBusy) return;
  try { _apFleet = await api('/api/nodes', { action: 'autopilot' }); } catch (e) { _apFleet = { servers: [], errors: [e.message] }; }
  apFleetRender();
}
function apFleetRender() {
  const body = $('apFleetBody'), f = _apFleet;
  if (!body || !f) return;
  const open = s => s.id ? `openNodeHere(${Number(s.id)}, 'autopilot')` : `$('apFlow').scrollIntoView({behavior: 'smooth'})`;
  const rows = (f.servers || []).map(s => {
    const st = !s.licensed ? ['warn', tr('', 'Needs a license')] : s.enabled ? ['ok', tr('', 'On')] : ['dim', tr('', 'Off')];
    const tuns = (s.tunnels || []).map(t => {
      const v = Object.assign({}, t, { name: (t.name || '') + (t.client >= 0 ? ' → ' + ntName(t.client) : '') });
      return apTunHTML(v, { enabled: s.enabled }).replace('class="ap-tun-on"', `class="ap-tun-on" data-s="${Number(s.id)}"`);
    }).join('') || `<div class="ap-empty">${esc(tr('', 'No tunnels yet.'))}</div>`;
    const ev = (s.events || []).slice(0, 3).map(e => `<div class="qs-hint lm-num">${esc((e.at || '').replace('T', ' ').slice(0, 16))} · ${esc(e.name || ('#' + e.tunnel))} · ${esc(tr('', e.kind))}${e.to ? ' ' + esc(e.from) + ' → ' + esc(e.to) : ''}</div>`).join('');
    return `<div class="lm-row"><div class="lm-head"><div class="lm-name"><b>${esc(ntName(s.id))}</b>
      <small>${esc(tr('', 'Switched in 24 hours'))}: ${Number(s.switched_day || 0)} · ${esc(tr('', 'Runs without a way through'))}: ${Number(s.failed_day || 0)}</small></div>
      <div class="u-flex-center-gap8"><span class="badge ${st[0]}">${esc(st[1])}</span>
      <label class="ap-switch sm" title="${esc(tr('', 'Turn Autopilot on'))}"><input type="checkbox" class="ap-fleet-on" value="${Number(s.id)}" ${s.enabled ? 'checked' : ''} aria-label="${esc(ntName(s.id))}"><i></i></label></div></div>
      <div class="ap-tuns">${tuns}</div>${ev}
      <div class="lm-acts"><button type="button" class="hashem-btn hashem-btn-ghost u-btn-30" onclick="${open(s)}">${esc(tr('', 'Rules and history'))}</button></div></div>`;
  }).join('');
  const errs = (f.errors || []).length ? `<div class="qs-hint">${esc(tr('', 'Not read'))}: ${esc(f.errors.join(' · '))}</div>` : '';
  body.innerHTML = `<div class="lm-list">${rows || `<div class="qs-hint">${esc(tr('', 'No Iran server with a tunnel yet.'))}</div>`}</div>` + errs;
}
async function apFleetSet(body) {
  _apFleetBusy = true;
  try {
    _apFleet = await api('/api/nodes', Object.assign({ action: 'autopilot-set' }, body));
    if (body.id === 0) autopilotRefresh(true); // this server's own card below
  } catch (e) { toastErr('Autopilot', e.message); }
  finally { _apFleetBusy = false; apFleetRender(); }
}
if ($('apFleetBody')) $('apFleetBody').onchange = ev => {
  const all = ev.target.closest('.ap-fleet-on'), one = ev.target.closest('.ap-tun-on');
  if (all) apFleetSet({ id: +all.value, on: all.checked });
  else if (one) apFleetSet({ id: +one.dataset.s, tunnel: +one.value, on: one.checked });
};
function apRulesBody() {
  const all = (_apData && _apData.carriers) || [];
  const cars = all.filter(c => _apCars.has(c));
  return {down_minutes: +$('apDown').value, cooldown_minutes: +$('apCool').value, max_per_day: +$('apPerDay').value,
    path_test: $('apPathTest').checked, notify: $('apNotify').checked, quiet_from: _apQ.from, quiet_to: _apQ.to,
    carriers: cars.length === all.length ? [] : cars};
}
async function apPost(body, okMsg) {
  _apBusy = true;
  try { _apData = await api('/api/autopilot', body); return true; }
  catch (e) { toastErr('Autopilot', e.message); return false; }
  finally { _apBusy = false; if (okMsg) { /* shown by the caller on success */ } }
}
$('apRefresh').onclick = () => autopilotRefresh(false);
$('apEnabled').onchange = async () => {
  const on = $('apEnabled').checked;
  if (on && !isProLicensed('autopilot')) { $('apEnabled').checked = false; openBagherLicModal('autopilot'); return; }
  if (await apPost({enabled: on})) toastOk(tr('', on ? 'Autopilot is on' : 'Autopilot is off'));
  apRender(false);
};
$('apSave').onclick = async () => {
  if (_apPick >= 0) { _apPick = -1; apRenderHours(); }
  if (!_apCars.size) { toastErr('Autopilot', tr('', 'Leave at least one carrier on.')); return; }
  if (await apPost(apRulesBody())) { toastOk(tr('', 'Autopilot rules saved')); apRender(true); }
};
['apDown', 'apCool', 'apPerDay'].forEach(id => { $(id).oninput = () => { apRenderOuts(); apSetDirty(true); }; });
['apPathTest', 'apNotify'].forEach(id => { $(id).onchange = () => apSetDirty(true); });
$('apHours').onclick = ev => {
  const b = ev.target.closest('.ap-hr'); if (!b) return;
  const h = +b.dataset.h;
  if (_apPick < 0) _apPick = h;
  else { _apQ = _apPick === h ? {from: 0, to: 0} : {from: _apPick, to: (h + 1) % 24}; _apPick = -1; apSetDirty(true); }
  apRenderHours();
};
$('apQuietClear').onclick = () => { _apQ = {from: 0, to: 0}; _apPick = -1; apRenderHours(); apSetDirty(true); };
$('apCars').onclick = ev => {
  const b = ev.target.closest('.ap-cchip'); if (!b) return;
  const c = b.dataset.c; if (_apCars.has(c)) _apCars.delete(c); else _apCars.add(c);
  apRenderCars(); apSetDirty(true);
};
$('apCarAll').onclick = () => { _apCars = new Set((_apData && _apData.carriers) || []); apRenderCars(); apSetDirty(true); };
$('apTunnels').onchange = async ev => {
  const cb = ev.target.closest('.ap-tun-on'); if (!cb || !_apData) return;
  const skip = new Set((_apData.config || {}).skip || []);
  const id = +cb.value; if (cb.checked) skip.delete(id); else skip.add(id);
  await apPost({skip: [...skip]});
  apRender(false);
};
async function metricsRefresh() {
  try { const r = await api('/api/metrics-token'); $('metricsState').firstChild && ($('metricsState').textContent = r.enabled ? 'Enabled. Scrape GET …/metrics with the bearer token (rotate to get a new one; the old one stops working).' : 'Disabled. Generate a token to enable GET …/metrics for your scraper (Authorization: Bearer <token>). The token is shown once.'); } catch(e) {}
}
$('metricsRotate').onclick = async () => {
  if (!await entConfirm('Rotate Metrics Token?', 'The previous token stops working immediately. The new one is shown once.', 'Rotate')) return;
  try { const r = await api('/api/metrics-token', {action: 'rotate'}); const p = $('metricsTok'); p.textContent = r.token; p.classList.remove('hidden'); metricsRefresh(); }
  catch(e) { toastErr('metrics token', e.message); }
};
$('metricsOff').onclick = async () => {
  try { await api('/api/metrics-token', {action: 'disable'}); $('metricsTok').classList.add('hidden'); toastOk('metrics endpoint disabled'); metricsRefresh(); }
  catch(e) { toastErr('metrics token', e.message); }
};
async function histRefresh() {
  try {
    const idx = await api('/api/history');
    const sel = $('histLink'), cur = sel.value;
    sel.innerHTML = (idx.links || []).map(n => '<option>' + esc(n) + '</option>').join('');
    if (cur && (idx.links || []).includes(cur)) sel.value = cur;
    await histDraw();
  } catch(e) {}
}
async function histDraw() {
  const name = $('histLink').value, svg = $('histSvg');
  if (!name) { svg.innerHTML = ''; $('histSum').textContent = 'No links yet.'; return; }
  try {
    const r = await api('/api/history?link=' + encodeURIComponent(name) + '&hours=' + $('histHours').value);
    const pts = r.points || [];
    if (pts.length < 2) { svg.innerHTML = ''; $('histSum').textContent = 'Collecting data… (' + pts.length + ' point' + (pts.length === 1 ? '' : 's') + ')'; return; }
    const t0 = pts[0].t, t1 = pts[pts.length - 1].t, span = Math.max(1, t1 - t0);
    const lat = pts.filter(p => p.ms >= 0), maxMs = Math.max(1, ...lat.map(p => p.ms));
    const X = p => ((p.t - t0) / span * 300).toFixed(1), Y = p => (58 - p.ms / maxMs * 54).toFixed(1);
    let path = '', pen = false;
    for (const p of pts) { if (p.ms < 0) { pen = false; continue; } path += (pen ? 'L' : 'M') + X(p) + ',' + Y(p); pen = true; }
    const down = pts.map(p => p.state === 0 ? '<rect x="' + X(p) + '" y="0" width="2" height="60" fill="rgba(239,68,68,.35)"/>' : '').join('');
    svg.innerHTML = down + '<path d="' + path + '" fill="none" stroke="currentColor" stroke-width="1.5" vector-effect="non-scaling-stroke"/>';
    const avg = lat.length ? (lat.reduce((a, p) => a + p.ms, 0) / lat.length).toFixed(1) : 'n/a';
    const upPct = (pts.filter(p => p.state > 0).length / pts.length * 100).toFixed(1);
    $('histSum').textContent = 'avg latency ' + avg + ' ms · max ' + (lat.length ? maxMs.toFixed(1) : 'n/a') + ' ms · up ' + upPct + '% · ' + pts.length + ' samples (red = down)';
  } catch(e) {}
}
$('histLink').onchange = histDraw; $('histHours').onchange = histDraw;
async function alertsRefresh() {
  try {
    const r = await api('/api/alerts');
    $('alEnabled').checked = !!r.enabled; $('alWebhook').value = r.webhook_url || '';
    $('alTelegram').checked = !!r.telegram; $('alDegraded').checked = !!r.notify_degraded; $('alGap').value = r.min_gap_sec || 120;
    $('alTgNote').textContent = r.telegram_configured ? '' : '(set up the Telegram bot first)';
  } catch(e) {}
}
$('alSave').onclick = async () => {
  try {
    await api('/api/alerts', {enabled: $('alEnabled').checked, webhook_url: $('alWebhook').value.trim(), telegram: $('alTelegram').checked,
      notify_degraded: $('alDegraded').checked, min_gap_sec: parseInt($('alGap').value || '120', 10)});
    toastOk('alert settings saved'); alertsRefresh();
  } catch(e) { toastErr('alerts', e.message); }
};
$('alTest').onclick = async () => {
  try { await api('/api/alerts', {action: 'test'}); toastOk('test alert sent'); }
  catch(e) { toastErr('test alert failed', e.message); }
};

// ---- Telegram bot (tgbot.go) ----
function tgbRender(r) {
  if (!r) return;
  const st = { off: tr('', 'Off'), locked: tr('', 'Needs Hashem Pro'), starting: tr('', 'Starting'), running: tr('', 'Running'), error: tr('', 'Error') }[r.state] || r.state;
  $('tgbState').textContent = st + (r.username ? ' · @' + r.username : '');
  $('tgbState').className = 'badge ' + (r.state === 'running' ? 'ok' : r.state === 'error' ? 'err' : 'dim');
  $('tgbEnabled').checked = !!r.enabled;
  $('tgbLang').value = r.lang || 'fa';
  $('tgbToken').placeholder = r.token_set ? r.token_masked : '123456:ABC-…';
  if (document.activeElement !== $('tgbChat')) $('tgbChat').value = r.chat_id || '';
  rtRender($('tgbRoute'), r.tunnels || [], { route: r.route, tunnel_id: r.tunnel_id, tunnel_port: r.tunnel_port }, true);
  $('tgbProbeRow').classList.toggle('hidden', rtValue($('tgbRoute')).route !== 'tunnel');
  $('tgbVia').textContent = r.via ? (r.via === 'direct' ? tr('', 'Connected directly') : tr('', 'Connected through') + ' ' + r.via_name) : '';
  $('tgbMsg').textContent = r.error ? tr('', 'Last error') + ': ' + r.error : (!r.token_set ? tr('', 'Paste the token @BotFather gave you, then pair your account.') : (r.alerts_to ? '' : tr('', 'Alerts go to no one yet: pair an account or set an alert chat.')));
  const users = r.users || [];
  $('tgbUsers').innerHTML = users.length ? '<div class="set-sub">' + users.map(u =>
    '<div class="qs-actions"><span>' + esc(u.name) + ' · ' + esc(String(u.id)) + ' · ' + esc(u.role === 'admin' ? tr('', 'Admin') : tr('', 'Viewer')) + '</span>' +
    '<button class="hashem-btn hashem-btn-secondary" data-tgb-role="' + esc(String(u.id)) + '" data-role="' + (u.role === 'admin' ? 'viewer' : 'admin') + '">' + esc(u.role === 'admin' ? tr('', 'Make Viewer') : tr('', 'Make Admin')) + '</button>' +
    '<button class="hashem-btn hashem-btn-secondary" data-tgb-mute="' + esc(String(u.id)) + '" data-act="' + (u.mute ? 'unmute' : 'mute') + '">' + esc(u.mute ? tr('', 'Send Alerts') : tr('', 'Mute Alerts')) + '</button>' +
    '<button class="hashem-btn hashem-btn-secondary" data-tgb-remove="' + esc(String(u.id)) + '">' + esc(tr('', 'Remove')) + '</button></div>').join('') + '</div>'
    : '<div class="ent-help">' + esc(tr('', 'No Telegram account is paired yet.')) + '</div>';
}
async function tgbRefresh() {
  try { tgbRender(await api('/api/telegram-bot')); } catch (e) {}
}
$('tgbSave').onclick = async () => {
  if ($('tgbEnabled').checked && !isProLicensed('telegram_bot')) { openBagherLicModal('telegram_bot'); return; }
  const body = { enabled: $('tgbEnabled').checked, lang: $('tgbLang').value };
  const tok = $('tgbToken').value.trim();
  if (tok) body.token = tok;
  body.chat_id = $('tgbChat').value.trim();
  const v = rtValue($('tgbRoute'));
  body.route = v.route;
  if (v.tunnel_id != null) body.tunnel_id = v.tunnel_id; else if (v.tunnel_port) body.tunnel_port = v.tunnel_port;
  // nothing but the switch or the language changed: those need no license
  if (!isProLicensed('telegram_bot')) { delete body.token; delete body.chat_id; delete body.route; delete body.tunnel_id; delete body.tunnel_port; }
  $('tgbRoute').dataset.touched = '';
  try { tgbRender(await api('/api/telegram-bot', body)); $('tgbToken').value = ''; toastOk(tr('', 'Telegram bot saved')); }
  catch (e) { toastErr(tr('', 'Telegram bot'), e.message); }
};
$('tgbRoute').addEventListener('change', () => {
  const v = rtValue($('tgbRoute'));
  $('tgbProbeRow').classList.toggle('hidden', v.route !== 'tunnel');
  $('tgbProbeOut').textContent = '';
  if (v.route === 'tunnel') $('tgbProbe').click();
});
$('tgbProbe').onclick = () => routeProbe(rtValue($('tgbRoute')), $('tgbProbeOut'), 'telegram');
$('tgbTest').onclick = async () => {
  try { const r = await api('/api/telegram-bot', { action: 'test' }); tgbRender(r); toastOk(tr('', 'The bot answers') + (r.test_bot ? ': @' + r.test_bot : ''), tr('', 'Test messages sent') + ': ' + (r.test_sent || 0)); }
  catch (e) { toastErr(tr('', 'Telegram bot'), e.message); }
};
$('tgbPair').onclick = async () => {
  if (!isProLicensed('telegram_bot')) { openBagherLicModal('telegram_bot'); return; }
  try {
    const r = await api('/api/telegram-bot', { action: 'pair', role: $('tgbRole').value });
    tgbRender(r);
    const how = r.link ? tr('', 'Open this link in Telegram') + ': ' + r.link : tr('', 'Send this to your bot in Telegram') + ': /start ' + r.code;
    $('tgbCode').textContent = tr('', 'Pairing code') + ': ' + r.code + ' · ' + how + ' · ' + tr('', 'It works once, for 10 minutes.');
  } catch (e) { toastErr(tr('', 'Telegram bot'), e.message); }
};
$('tgbUsers').onclick = async (ev) => {
  const rm = ev.target.closest('[data-tgb-remove]'), ro = ev.target.closest('[data-tgb-role]'), mu = ev.target.closest('[data-tgb-mute]');
  try {
    if (rm) {
      if (!await entConfirm(tr('', 'Remove this Telegram account?'), tr('', 'It can no longer use the bot.'), tr('', 'Remove'))) return;
      tgbRender(await api('/api/telegram-bot', { action: 'remove-user', id: Number(rm.dataset.tgbRemove) }));
    } else if (mu) {
      tgbRender(await api('/api/telegram-bot', { action: mu.dataset.act, id: Number(mu.dataset.tgbMute) }));
    } else if (ro) {
      tgbRender(await api('/api/telegram-bot', { action: 'set-role', id: Number(ro.dataset.tgbRole), role: ro.dataset.role }));
    }
  } catch (e) { toastErr(tr('', 'Telegram bot'), e.message); }
};

