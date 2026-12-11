const BASE = document.documentElement.dataset.base || '';
// NODE: on a central, the node the page shows (null = this server). It is
// shown in a sandboxed frame (#nodeView): the same page with ?nv=<id>, on an
// origin of its own, so nothing a node answers can act as the central.
let NODE = null;
try { NODE = parseInt(sessionStorage.getItem('hashemNode') || '', 10) || null; } catch (_) { NODE = null; }
// NV: this page is that frame. Its API calls go to the central's relay for
// the node, /api/nv/<token>/..., with a token the central's page hands it.
const NV = (() => { try { return parseInt(new URLSearchParams(location.search).get('nv') || '', 10) || null; } catch (_) { return null; } })();
const NV_ORIGIN = (() => { try { return new URL(location.href).origin; } catch (_) { return ''; } })();
let NV_TOKEN = '';
const NV_READY = NV ? new Promise(done => {
  window.addEventListener('message', e => {
    if (e.source !== window.parent || e.origin !== NV_ORIGIN) return;
    const d = e.data || {};
    if (d.hnv === 'token' && typeof d.token === 'string' && /^[0-9a-f]{64}$/.test(d.token)) { NV_TOKEN = d.token; done(); }
  });
  try { window.parent.postMessage({ hnv: 'ready' }, NV_ORIGIN); } catch (_) { /* not framed */ }
}) : null;
const at = p => (NV && p.startsWith('/api/')) ? BASE + '/api/nv/' + NV_TOKEN + p.slice(4) : BASE + p;
if (NV) document.documentElement.classList.add('nv');
// the user working in a node's view keeps the central's login from going idle
if (NV) {
  let sent = 0;
  // click, not pointerdown: a tap activates only when it ends
  ['click', 'keydown'].forEach(ev => window.addEventListener(ev, () => {
    if (Date.now() - sent < 20000) return;
    const ua = navigator.userActivation;
    if (ua && !ua.isActive) return; // the central's page would not count it: try the next one
    sent = Date.now();
    try { window.parent.postMessage({ hnv: 'active' }, NV_ORIGIN); } catch (_) { /* not framed */ }
  }, { passive: true, capture: true }));
}
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const escapeHtml = esc;
// IP literals, the same rules as the panel's ipFamily: no brackets, zone or prefix.
const isIPv4 = ip => /^(\d{1,3}\.){3}\d{1,3}$/.test(ip) && ip.split('.').every(o => +o <= 255);
const isIPv6 = ip => {
  if (!/^[0-9a-f:]+$/i.test(ip) || !ip.includes(':') || /:::/.test(ip) || (ip.match(/::/g) || []).length > 1) return false;
  if (/^:[^:]/.test(ip) || /[^:]:$/.test(ip)) return false;
  const groups = ip.split(':').filter(g => g !== '');
  return groups.every(g => g.length <= 4) && (ip.includes('::') ? groups.length <= 7 : groups.length === 8);
};
const isIP = ip => isIPv4(ip) || isIPv6(ip);
// jsArg renders a value as a JS string literal for inline handlers
// (onclick="fn(${jsArg(x)})"). esc() alone is not enough there: the browser
// decodes &#39; back to ' before running the handler, so a quote in the value
// broke out of the string literal.
const jsArg = v => esc(JSON.stringify(String(v ?? '')));

function toast(msg) { toastMsg('info', String(msg)); }
function toastOk(title, sub) { toastMsg('ok', title, sub); }
function toastErr(title, sub) { toastMsg('err', title, sub); }
function toastWarn(title, sub) { toastMsg('warn', title, sub); }
// Typed enterprise toast. First line = title, rest (e.g. E-CODE hint) = sub.
function toastMsg(kind, title, sub) {
  let box = $('entToasts');
  if (!box) { // fallback to legacy toast if container missing
    const t = $('toast'); if (t) { t.textContent = title; t.classList.remove('hidden'); setTimeout(() => t.classList.add('hidden'), 2500); }
    return;
  }
  if (sub === undefined && /\n/.test(title)) {
    const i = title.indexOf('\n');
    sub = title.slice(i + 1).replace(/^↪\s*/, '');
    title = title.slice(0, i);
  }
  const el = document.createElement('div');
  el.className = 'ent-toast ' + kind;
  el.setAttribute('role', kind === 'err' ? 'alert' : 'status');
  const b = document.createElement('b'); b.textContent = title;
  const wrap = document.createElement('div'); wrap.appendChild(b);
  if (sub) { const s = document.createElement('small'); s.textContent = sub; wrap.appendChild(s); }
  const dot = document.createElement('i');
  el.appendChild(dot); el.appendChild(wrap);
  box.appendChild(el);
  while (box.children.length > 4) box.firstChild.remove();
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .3s'; setTimeout(() => el.remove(), 320); }, kind === 'err' ? 5000 : 2800);
}
// ---- Error surfacing: console.warn + deduplicated, rate-limited toast (language-aware) ----
const _errSeen = new Map();
let _errLastToast = 0;
var _licenseData = null;
var _sshfwdData = null;
var _clusterData = null;
function reportErr(ctx, err) {
  const msg = (err && err.message) ? err.message : String(err == null ? '' : err);
  console.warn('[hashem] ' + ctx + ' failed:', err);
  if (/session|expired|unauthorized/i.test(msg)) return; // login screen already handles this
  const now = Date.now();
  const key = ctx + '|' + msg;
  if (now - (_errSeen.get(key) || 0) < 30000) return;   // same error: at most once / 30s
  if (now - _errLastToast < 4000) return;                // any error toast: at most once / 4s
  _errSeen.set(key, now); _errLastToast = now;
  if (_errSeen.size > 50) _errSeen.delete(_errSeen.keys().next().value);
  toastErr(tr('err_' + ctx, tr('err_generic', 'Request failed') + ': ' + ctx), msg.split('\n')[0].slice(0, 160));
}
// ---- Poller: pauses while the tab is hidden, exponential backoff (cap 60s) after failures ----
// fn() resolves truthy/undefined = success, false (or throws) = failure.
function makePoller(fn, baseMs) {
  let fails = 0, timer = null, running = false;
  const delay = () => Math.min(60000, baseMs * Math.pow(2, fails));
  const schedule = () => { clearTimeout(timer); timer = setTimeout(tick, delay()); };
  async function tick() {
    timer = null;
    if (document.hidden) return;                // paused; visibilitychange resumes it
    if (running) { schedule(); return; }
    running = true;
    try { const ok = await fn(); fails = (ok === false) ? Math.min(fails + 1, 10) : 0; }
    catch (e) { fails = Math.min(fails + 1, 10); console.warn('[hashem] poll error', e); }
    finally { running = false; }
    schedule();
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { clearTimeout(timer); fails = 0; tick(); } });
  schedule();
}
// ---- Shared empty / error / loading state blocks (enterprise.css .ent-empty / .ent-skel) ----
const ST_ICO_EMPTY = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.5 5.1L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.5-6.9A2 2 0 0 0 16.8 4H7.2a2 2 0 0 0-1.7 1.1z"/></svg>';
const ST_ICO_ERR = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/></svg>';
// o: {title, msg, icon(svg html), actionKey, actionLabel, compact}
function stateEmpty(o) {
  return '<div class="ent-empty' + (o.compact ? ' ent-empty-sm' : '') + '" role="status"><span class="ent-empty-ic" aria-hidden="true">' + (o.icon || ST_ICO_EMPTY) + '</span>'
    + '<b>' + esc(o.title) + '</b>' + (o.msg ? '<span>' + esc(o.msg) + '</span>' : '')
    + (o.actionKey ? '<button type="button" class="hashem-btn hashem-btn-secondary u-btn-xs" data-state-action="' + esc(o.actionKey) + '">' + esc(o.actionLabel || tr('state_retry', 'Retry')) + '</button>' : '')
    + '</div>';
}
function stateError(msg, actionKey, compact) {
  return '<div class="ent-empty ent-error' + (compact ? ' ent-empty-sm' : '') + '" role="alert"><span class="ent-empty-ic" aria-hidden="true">' + ST_ICO_ERR + '</span>'
    + '<b>' + esc(tr('state_error_title', 'Could not load data')) + '</b>'
    + (msg ? '<span class="ent-err-text">' + esc(String(msg).split('\n')[0].slice(0, 200)) + '</span>' : '')
    + (actionKey ? '<button type="button" class="hashem-btn hashem-btn-secondary u-btn-xs" data-state-action="' + esc(actionKey) + '">' + esc(tr('state_retry', 'Retry')) + '</button>' : '')
    + '</div>';
}
// Retry / action buttons re-run the loader that rendered them.
const STATE_ACTIONS = {
  benchmark: () => loadBenchmark(), runbench: () => runBenchmarkClick(), logs: () => loadLogs(),
  errors: () => loadErrors(), status: () => refresh(), rslogs: () => refreshRightSidebarLogs(),
  setup: () => goTab('setup'),
};
// Command output of a tunnel action, in a closable panel under the actions.
function showActOut(title, text) {
  const w = $('actOutWrap'), o = $('actOut');
  if (!w || !o) return;
  o.textContent = text || 'ok';
  const t = $('actOutTitle');
  if (t) t.textContent = title || tr('', 'Output');
  w.classList.remove('hidden');
}
document.addEventListener('click', e => {
  const b = e.target.closest && e.target.closest('[data-state-action]');
  if (!b) return;
  const fn = STATE_ACTIONS[b.dataset.stateAction];
  if (fn) { try { fn(); } catch (err) { reportErr('retry', err); } }
});
