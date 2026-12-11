// ---- Autopilot tab (autopilot.go): a down tunnel is moved to a carrier that gets through ----
let _apData = null, _apDirty = false, _apQ = {from: 0, to: 0}, _apPick = -1, _apCars = null, _apTimer = null, _apBusy = false;
const AP_GROUPS = [
  ['backhaul', 'Backhaul', 'Without GRE'],
  ['frp', 'GRE + FRP', 'Inside the GRE link'],
  ['gre-backhaul', 'GRE + Backhaul', 'Inside the GRE link'],
];
function apMin(n) { return n + ' ' + tr('', 'min'); }
function apSetDirty(d) { _apDirty = d; $('apDirty').classList.toggle('hidden', !d); }
function apQuietHas(h) {
  const q = _apQ; if (q.from === q.to) return false;
  return q.from < q.to ? (h >= q.from && h < q.to) : (h >= q.from || h < q.to);
}
function apPad(h) { return String(h).padStart(2, '0') + ':00'; }
// The hours are read in the panel's zone (display_tz.go), Tehran unless
// HASHEM_DISPLAY_TZ says otherwise; the label says which.
function apQuietLabel() {
  if (!DISPLAY_TZ) return tr('', 'Quiet hours (server time): no switching');
  if (DISPLAY_TZ === 'Asia/Tehran') return tr('', 'Quiet hours (Tehran time): no switching');
  return docTpl('Quiet hours ({0}): no switching', [DISPLAY_TZ]);
}
function apRenderHours() {
  { const l = $('apQuietLbl'); if (l) l.textContent = apQuietLabel(); }
  $('apHours').innerHTML = Array.from({length: 24}, (_, h) =>
    `<button type="button" class="ap-hr${apQuietHas(h) ? ' h-q' : ''}${_apPick === h ? ' h-pick' : ''}" data-h="${h}" aria-pressed="${apQuietHas(h)}" title="${apPad(h)}">${h}</button>`).join('');
  $('apQuietOut').textContent = _apPick >= 0 ? apPad(_apPick) + ' → …'
    : (_apQ.from === _apQ.to ? tr('', 'None') : apPad(_apQ.from) + ' → ' + apPad(_apQ.to));
}
function apRenderCars() {
  const all = (_apData && _apData.carriers) || [];
  $('apCars').innerHTML = AP_GROUPS.map(([eng, name, sub]) => {
    const list = all.filter(c => c.split(':')[0] === eng);
    if (!list.length) return '';
    return `<div class="ap-car-row"><span>${esc(tr('', name))}<small>${esc(tr('', sub))}</small></span><div class="ap-car-chips">` +
      list.map(c => `<button type="button" class="ap-cchip${_apCars.has(c) ? ' on' : ''}" data-c="${esc(c)}" aria-pressed="${_apCars.has(c)}">${esc(c.split(':')[1])}</button>`).join('') + '</div></div>';
  }).join('');
}
function apRenderRules() {
  const c = _apData.config || {};
  const set = (id, v) => { const el = $(id); if (v > +el.max) el.max = v; el.value = v; };
  set('apDown', c.down_minutes || 5); set('apCool', c.cooldown_minutes || 30); set('apPerDay', c.max_per_day || 6);
  $('apPathTest').checked = !!c.path_test; $('apNotify').checked = !!c.notify;
  _apQ = {from: c.quiet_from || 0, to: c.quiet_to || 0}; _apPick = -1;
  const all = _apData.carriers || [];
  _apCars = new Set((c.carriers || []).length ? c.carriers : all);
  apRenderOuts(); apRenderHours(); apRenderCars(); apSetDirty(false);
}
function apRenderOuts() {
  $('apDownOut').textContent = apMin($('apDown').value);
  $('apCoolOut').textContent = apMin($('apCool').value);
  $('apPerDayOut').textContent = $('apPerDay').value;
  $('apFlowDown').textContent = apMin($('apDown').value);
}
// apWait puts the server's reason for waiting into the page's language.
function apWait(w) {
  let m;
  if (!w || /^down for /.test(w)) return ''; // the bar shows it
  if ((m = /^next run in (\d+) minutes$/.exec(w))) return tr('', 'Next run in') + ' ' + m[1] + ' ' + tr('', 'min');
  if ((m = /^quiet hours \((.+)\)$/.exec(w))) return tr('', 'Quiet hours') + ' ' + m[1];
  if (/runs in the last 24 hours: the limit$/.test(w)) return tr('', 'The limit of runs in 24 hours is reached');
  return tr('', w);
}
function apTunHTML(t, cfg) {
  const need = (cfg.down_minutes || 5) * 60;
  let dot = 'mu', cls = '', sub = tr('', t.state || 'unknown'), bar = '';
  if (t.running) { dot = 'ac'; cls = 't-run'; sub = tr('', 'Autopilot is working') + (t.progress ? ': ' + tr('', t.progress) : ''); }
  else if (t.state === 'down') {
    dot = 'er'; cls = 't-down';
    sub = tr('', 'Down') + (t.down_sec ? ' ' + Math.floor(t.down_sec / 60) + ' ' + tr('', 'min') : '') + (apWait(t.waiting) ? ' · ' + apWait(t.waiting) : '');
    if (t.down_sec && t.down_sec < need && cfg.enabled) bar = `<div class="ap-bar"><i style="width:${Math.min(100, Math.round(t.down_sec / need * 100))}%"></i></div>`;
  } else if (t.state === 'healthy') { dot = 'ok'; sub = tr('', 'Healthy'); }
  else if (t.state === 'degraded') { dot = 'wr'; sub = tr('', 'Degraded'); }
  if (!t.can_swap) sub += ' · ' + tr('', 'no carrier to swap');
  else if (!t.seen_up && cfg.enabled) sub += ' · ' + tr('', 'not seen up yet');
  if (t.runs_day) sub += ' · ' + tr('', 'Runs in 24 hours') + ': ' + t.runs_day;
  const on = t.can_swap && !t.skipped;
  return `<div class="ap-tun ${cls}${on ? '' : ' t-left'}"><span class="ap-dot ${dot}"></span>` +
    `<div><div class="ap-tun-h"><b>${esc(t.name)}</b>${t.carrier ? `<span class="ap-chip">${esc(t.carrier)}</span>` : ''}</div>` +
    `<div class="ap-tun-sub">${esc(sub)}</div>${bar}</div>` +
    `<label class="ap-switch sm" title="${esc(tr('', 'Autopilot watches this tunnel'))}"><input type="checkbox" class="ap-tun-on" value="${t.id}" ${on ? 'checked' : ''} ${t.can_swap ? '' : 'disabled'} aria-label="${esc(t.name)}"><i></i></label></div>`;
}
function apRenderStatus() {
  const r = _apData, c = r.config || {};
  const tuns = r.tunnels || [];
  const live = !!(c.enabled && r.licensed && r.iran);
  $('apEnabled').checked = !!c.enabled;
  const pill = $('apPill');
  let cls = 'dim', txt = 'Off';
  if (c.enabled && !r.licensed) { cls = 'warn'; txt = 'Needs a license'; }
  else if (c.enabled && !r.iran) { cls = 'warn'; txt = 'Iran server only'; }
  else if (live) { cls = 'ok'; txt = 'On'; }
  const run = tuns.find(t => t.running);
  if (run) { cls = 'warn'; txt = 'Working'; }
  pill.className = 'badge ' + cls; $('apPillTxt').textContent = tr('', txt);
  // the flow: armed when on, lit step by step during a run
  const flow = $('apFlow');
  flow.classList.toggle('armed', live);
  const downNow = tuns.filter(t => t.state === 'down' && t.can_swap && !t.skipped).length;
  flow.querySelectorAll('.ap-step').forEach(li => {
    const i = +li.dataset.step;
    li.classList.remove('s-run', 's-done', 's-alert', 's-off');
    if (run) { if (i < run.step) li.classList.add('s-done'); else if (i === run.step) li.classList.add('s-run'); }
    else if (i === 0 && live && downNow) li.classList.add('s-alert');
    if (i === 2 && !c.path_test) li.classList.add('s-off');
    if (i === 4 && !c.notify) li.classList.add('s-off');
  });
  let note = '', warn = false;
  if (!r.iran) note = 'Autopilot runs on the Iran server: it switches the foreign server too. Turn it on there.';
  else if (!r.licensed) { note = 'Autopilot is a Hashem Pro feature. Without a license it does nothing.'; warn = true; }
  else if (c.enabled && c.path_test && !r.path_test_licensed) note = 'This license does not include the path test: the carriers are tried in order instead.';
  else if (c.enabled) note = 'With the tunnel down, the foreign server is told over the central\'s node channel (both servers under one central), or else on its panel\'s public address, which must answer.';
  const n = $('apNote'); n.textContent = tr('', note); n.classList.toggle('hidden', !note); n.classList.toggle('warn', warn);
  const watched = tuns.filter(t => t.can_swap && !t.skipped).length;
  const kpi = (l, v, k) => `<div class="cl-kpi ${k || ''}"><span>${esc(tr('', l))}</span><b>${esc(String(v))}</b></div>`;
  $('apKpis').innerHTML = kpi('Tunnels watched', watched + ' / ' + tuns.length) + kpi('Down now', downNow, downNow ? 'warn' : '') +
    kpi('Switched in 24 hours', r.switched_day || 0, r.switched_day ? 'ok' : '') + kpi('Runs without a way through', r.failed_day || 0, r.failed_day ? 'warn' : '');
  $('apNotifyNote').textContent = r.notify_ready ? tr('', 'To the webhook of External alerts and the Telegram bot.')
    : tr('', 'Nothing to send to yet: set a webhook in External alerts or pair an account with the Telegram bot (Settings).');
  $('apTunnels').innerHTML = tuns.map(t => apTunHTML(t, c)).join('') || `<div class="ap-empty">${esc(tr('', 'No tunnels yet.'))}</div>`;
  const ev = r.events || [];
  $('apEvents').innerHTML = ev.length ? ev.map(e => `<li class="ap-ev ev-${esc(e.kind)}"><span class="ap-ev-dot"></span><div>` +
    `<div class="ap-ev-h"><b>${esc(e.name || ('#' + e.tunnel))}</b><span class="badge ${{switched: 'ok', failed: 'err', recovered: 'u-pill-sky'}[e.kind] || 'dim'}">${esc(tr('', e.kind))}</span>` +
    (e.to ? `<span class="ap-chip">${esc(e.from)}</span><span class="ap-arrow">→</span><span class="ap-chip">${esc(e.to)}</span>` : (e.from ? `<span class="ap-chip">${esc(e.from)}</span>` : '')) +
    `<time>${esc((e.at || '').replace('T', ' ').slice(0, 16))}</time></div><div class="ap-ev-t">${esc(e.text || '')}</div></div></li>`).join('')
    : `<li class="ap-empty">${esc(tr('', 'Nothing yet: Autopilot has not had to act.'))}</li>`;
}
function apRender(rules) {
  if (!_apData) return;
  apRenderStatus();
  if (rules || !_apDirty) apRenderRules();
}
async function autopilotRefresh(rules) {
  if (!$('tab-autopilot')) return;
  apFleetLoad();
  try { _apData = await api('/api/autopilot'); apRender(!!rules); } catch (e) {}
  if (!_apTimer) {
    let n = 0;
    _apTimer = setInterval(() => {
      if ($('tab-autopilot').hidden || document.hidden || _apBusy) return;
      api('/api/autopilot').then(r => { _apData = r; apRender(false); }).catch(() => {});
      if (++n % 3 === 0) apFleetLoad(); // every server is asked: less often
    }, 5000);
  }
}
