// ---- Language: English source text; Persian through one phrase map (i18n-fa.js) ----
// tr() translates keyed strings (and templates with {placeholders}, before values are
// filled in); the DOM pass below translates everything else that reaches the page:
// static markup, HTML built in JS, toasts and dialogs. Values are never translated.
function setLanguage(lang, boot) {
  const next = (lang === 'fa') ? 'fa' : 'en';
  if (!boot && next !== currentLang) {
    // Switching rebuilds every string the page has rendered; a reload does that cleanly.
    try { localStorage.setItem('hashem_lang', next); } catch(e) { /* storage blocked: language cannot persist */ }
    location.reload();
    return;
  }
  currentLang = next;
  document.documentElement.setAttribute('dir', currentLang === 'fa' ? 'rtl' : 'ltr');
  document.documentElement.setAttribute('lang', currentLang);
  document.body.classList.toggle('is-rtl', currentLang === 'fa');
  if (currentLang === 'fa') faStart(); // before anything that can throw during boot
  try { applyTranslations(currentLang); } catch (e) { /* boot: later sections not initialised yet; they render translated */ }
}

// English text of a key, translated for the current language; null when the key is unknown.
function tv(k) { return (I18N.en && I18N.en[k] != null) ? tr(k) : null; }

function applyTranslations(lang) {
  document.querySelectorAll('[data-i18n]').forEach(el => {
    const v = tv(el.dataset.i18n);
    if (!v) return;
    if (el.tagName === 'INPUT' && (el.type === 'button' || el.type === 'submit')) el.value = v;
    else el.textContent = v;
  });
  document.querySelectorAll('[data-i18n-aria]').forEach(el => {
    const v = tv(el.dataset.i18nAria);
    if (v) el.setAttribute('aria-label', v);
  });
  document.querySelectorAll('[data-i18n-ph]').forEach(el => {
    const v = tv(el.dataset.i18nPh);
    if (v) el.placeholder = v;
  });
  if (typeof rsSync === 'function') rsSync();
  if (typeof sbApply === 'function') sbApply();
  if (typeof densApply === 'function') densApply();
  if (typeof accRender === 'function') accRender();
  if (typeof fleetRender === 'function' && typeof _fleetLast !== 'undefined' && _fleetLast) fleetRender(_fleetLast);
  if (typeof drawerSync === 'function') drawerSync();
  try { if (typeof rscRender === 'function') rscRender(); } catch (e) { /* first call runs before the rescue state exists */ }
}

function tr(k, fb) {
  const en = (I18N.en && I18N.en[k]) ? I18N.en[k] : (fb || k);
  return currentLang === 'fa' ? faText(en) : en;
}

// Persian for an English string: exact phrase first, then known phrases inside it
// (text built as "Score: " + n keeps its numbers). Unknown text stays English.
let _faRe = null;
let _faObs = null;
function faText(s) {
  const map = window.FA_TEXT;
  if (!map || !s || typeof s !== 'string') return s;
  const t = s.trim();
  if (!t || !/[A-Za-z]/.test(t) || /[\u0600-\u06FF]/.test(t)) return s;
  const has = Object.prototype.hasOwnProperty;
  if (has.call(map, t)) return s.replace(t, () => map[t]);
  const n = t.replace(/\s+/g, ' '); // markup line breaks and indentation collapse to single spaces
  if (has.call(map, n)) return map[n];
  if (!_faRe) {
    const keys = Object.keys(map).filter(k => k.length >= 4 && /[A-Za-z]{2}/.test(k))
      .sort((a, b) => b.length - a.length)
      .map(k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    _faRe = new RegExp('(^|[^A-Za-z])(' + keys.join('|') + ')(?![A-Za-z])', 'g');
  }
  let hit = false;
  const out = n.replace(_faRe, (m, pre, k) => {
    if (!has.call(map, k)) return m;
    hit = true;
    return pre + map[k];
  });
  // No phrase found: leave the text exactly as it was (it may already be Persian).
  // A sentence still mostly English reads worse half-translated: keep it whole.
  return !hit || (out.match(/\b[a-z]{3,}\b/g) || []).length >= 3 ? s : out;
}

// Values and machine text stay as they are: IPs, ports, keys, logs, code, the terminal.
const FA_SKIP = 'script,style,code,pre,textarea,kbd,svg,.xterm,.mono,.u-mono,.rs-ev-msg,.rs-src,.log-line,[data-no-i18n]';
const FA_ATTRS = ['placeholder', 'title', 'aria-label'];
// Hints on value fields (placeholder, aria-label) are UI text even where the content is not.
const FA_SKIP_ATTR = '.xterm,[data-no-i18n]';
function faAttr(el, a) {
  const v = el.getAttribute(a);
  if (!v) return;
  const t = faText(v);
  if (t !== v) el.setAttribute(a, t);
}
function faTextNode(n) {
  const p = n.parentElement;
  if (!p || p.closest(FA_SKIP)) return;
  const t = faText(n.nodeValue);
  if (t !== n.nodeValue) n.nodeValue = t;
}
function faTree(root) {
  if (!root || (root.nodeType === 1 && root.closest(FA_SKIP_ATTR))) return;
  if (root.nodeType === 3) { faTextNode(root); return; }
  if (root.nodeType !== 1) return;
  [root, ...root.querySelectorAll('*')].forEach(el => {
    if (el.closest(FA_SKIP_ATTR)) return;
    FA_ATTRS.forEach(a => faAttr(el, a));
    if (el.tagName === 'INPUT' && (el.type === 'button' || el.type === 'submit') && el.value) el.value = faText(el.value);
  });
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) faTextNode(n);
}
function faStart() {
  const go = () => {
    document.documentElement.classList.remove('i18n-wait');
    if (!window.FA_TEXT) return;
    try { applyTranslations('fa'); } catch (e) { /* the DOM pass below still translates */ }
    faTree(document.body);
    document.title = faText(document.title);
    if (!_faObs) {
      _faObs = new MutationObserver(muts => muts.forEach(m => {
        if (m.type === 'childList') m.addedNodes.forEach(faTree);
        else if (m.type === 'characterData') faTextNode(m.target);
        else if (m.type === 'attributes') faAttr(m.target, m.attributeName);
      }));
      _faObs.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: FA_ATTRS });
    }
  };
  if (window.FA_TEXT) { go(); return; }
  const app = document.querySelector('script[src*="app.js"]');
  const q = app && app.src.includes('?') ? app.src.slice(app.src.indexOf('?')) : '';
  const s = document.createElement('script');
  s.src = 'i18n-fa.js' + q;
  s.onload = go; s.onerror = go;
  document.head.appendChild(s);
  setTimeout(() => document.documentElement.classList.remove('i18n-wait'), 3000); // never stay hidden
}

function toggleLang() {
  setLanguage(currentLang === 'fa' ? 'en' : 'fa');
}

if ($('langToggleBtn')) $('langToggleBtn').onclick = toggleLang;
if ($('langToggleBtnM')) $('langToggleBtnM').onclick = toggleLang;
// a node's view has no storage: the central's page passes its language
if (NV) setLanguage(new URLSearchParams(location.search).get('lang') === 'fa' ? 'fa' : 'en', true);
else try { setLanguage(localStorage.getItem('hashem_lang') || 'en', true); } catch(e) { /* storage blocked: stay on default language */ }

// Each value in its own <bdi> so "0.0 B/s" keeps its order inside a Persian line.
// Live traffic card: current rates are the numbers, the lifetime total is a footnote.
// Rates are null when unknown (cached page load), shown as a dash.
function setTraffic(t, rtDown, rtUp) {
  const set = (id, v) => { const el = $(id); if (el) el.textContent = v; };
  set('kpiDown', rtDown != null ? fmtRate(rtDown) : '—');
  set('kpiUpRate', rtUp != null ? fmtRate(rtUp) : '—');
  set('kpiTraffic', t && t.total != null ? fmtBytes(t.total) : '—');
  const sub = $('kpiTrafficSub');
  if (sub) sub.innerHTML = t && t.down != null ? '(↓ <bdi>' + esc(fmtBytes(t.down)) + '</bdi> · ↑ <bdi>' + esc(fmtBytes(t.up)) + '</bdi>)' : '';
  const ico = $('icoTraffic');
  if (ico) ico.dataset.lvl = (rtDown || 0) + (rtUp || 0) > 0 ? 'ok' : 'dim';
}
// Canvas cannot read CSS variables, so charts resolve the theme token to rgb.
const _tokCtx = document.createElement('canvas').getContext('2d');
function tokenRGB(name) {
  const v = getComputedStyle(document.body).getPropertyValue(name).trim();
  _tokCtx.fillStyle = 'gray';
  if (v) _tokCtx.fillStyle = v;
  const c = _tokCtx.fillStyle;
  if (c[0] === '#') return [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16));
  return (c.match(/[\d.]+/g) || [128, 128, 128]).slice(0, 3).map(Number);
}
const rgba = (c, a) => 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')';
function engLabel(e) {
  e = String(e || '').toLowerCase();
  return e === 'backhaul' ? 'Backhaul' : e === 'frp' ? 'FRP' : e === 'bagher' ? 'Bagher' : e === 'g6fwd' ? G6_LABEL : '';
}
// Dashboard state: unset (fresh install), ok, warn, err.
function dashState(d, unset, bagherUp) {
  if (unset) return 'unset';
  if (d.health === 'HEALTHY') return 'ok';
  if (d.health === 'DEGRADED') return 'warn';
  if (bagherUp) return 'ok';
  return d.health ? 'err' : (d.online ? 'ok' : 'err');
}
function latBadge(ms) {
  const [txt, cls] = ms < 150 ? ['Good', 'ok'] : ms < 300 ? ['Fair', ''] : ['High', 'warn'];
  return '<span class="badge ' + cls + '"><span class="dot"></span>' + esc(tr('', txt)) + '</span>';
}
function dot(ok) { return `<span class="dot ${ok ? 'up' : 'down'}"></span>`; }
// Shared detail-card icons + builder (Dashboard AND peer cards use these;
// keep global so renderPeers works even when refreshDash never ran).
// The tunnel made in Setup has no record of its own. It goes by its name, or
// by the other server's address: it is one tunnel among the others.
function firstName(name, ip) { return name || tr('', 'Tunnel') + (ip ? ' · ' + ip : ''); }
function linkIdLabel(id) { return tr('', 'tunnel') + ' ' + id; }
// hubLinks are the other Iran hubs a foreign server serves, in the shape of a peer.
function hubLinks(hubs) {
  return (hubs || []).map(h => Object.assign({}, h, { id: 'hub-' + h.id, name: h.name || 'hub-' + h.id, remote_pub: h.iran_pub,
    frps_svc: h.svc, no_gre: !h.gre_if || h.gre_if === 'none', ping_ok: false }));
}
// g6Links are the IPv6 GRE Forward links in the shape of a peer (id "g6-N",
// never a peer's number): the Dashboard, the status line and the badges count
// and draw them like every other tunnel. Their card is in the Tunnel tab.
const G6_LABEL = 'IPv6 GRE + FRP';
function g6Links(list) {
  return (list || []).map(g => ({ id: 'g6-' + g.id, g6: g.id, g6_role: g.role, name: g.name, remote_pub: g.remote6, engine: 'g6fwd',
    frp: !!g.frp, gre_up: !!g.gre_up, frp_up: !!g.frp_up, ping_ok: false, health_state: g.health_state, reasons: g.reasons || [],
    latency_ms: g.latency_ms, latency_kind: g.latency_kind, rx: g.rx, tx: g.tx, ports: (g.ports || []).map(p => p.port) }));
}
// g6Role: the side this server is on when IPv6 GRE links are its only tunnels.
function g6Role(list) { return (list || []).some(g => g.role === 'iran') ? 'iran' : (list || []).length ? 'foreign' : ''; }
function g6CardOf(id) { return String(id).startsWith('g6-') ? $('g6Link' + String(id).slice(3)) : null; }
const ICO_SRV = '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><circle cx="7" cy="7.5" r="1" fill="currentColor"/><circle cx="7" cy="16.5" r="1" fill="currentColor"/></svg>';
const ICO_GRE = '<svg viewBox="0 0 24 24"><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/></svg>';
const ICO_FRP = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></svg>';
function setBtnLoading(btn, isLoading, loadingText) {
  if (!btn) return;
  if (isLoading) {
    if (!btn.dataset.origHtml) btn.dataset.origHtml = btn.innerHTML;
    btn.disabled = true;
    btn.classList.add('is-loading');
    btn.innerHTML = '<span class="ent-spinner"></span> ' + esc(loadingText || 'Working…');
  } else {
    btn.disabled = false;
    btn.classList.remove('is-loading');
    if (btn.dataset.origHtml) {
      btn.innerHTML = btn.dataset.origHtml;
      delete btn.dataset.origHtml;
    }
  }
}
function peerAct(action, peerId) {
  return (async () => {
    const btn = document.querySelector(`[data-peer-act="${action}-${peerId}"]`);
    const actLabels = { 'restart-frps': 'Restarting…', 'restart-engine': 'Restarting…', 'restart-gre': 'Restarting…', ping: 'Pinging…' };
    const actNames = { 'restart-frps': 'Restart', 'restart-engine': 'Restart Service', 'restart-gre': 'Restart GRE', ping: 'Ping' };
    const name = tr('', actNames[action] || action);
    setBtnLoading(btn, true, tr('', actLabels[action] || 'Working…'));
    try {
      const r = await api('/api/action', {action, peer_id: peerId});
      showActOut(name, r.output || 'ok');
      toastOk(name, r.output ? String(r.output).slice(0, 120) : '');
      refresh();
    } catch(e) { toastErr(name + ' · ' + tr('', 'failed'), e.message); refresh(); }
    finally { setBtnLoading(btn, false); }
  })();
}
// Inline two-step remove: first click arms (5s + Undo), second click deletes.
// No modal — the confirm lives inside the card so it works from any tab.
const peerRemoveTimers = {};
function armRemovePeer(peerId, name) {
  const box = $('peer-confirm-' + peerId);
  if (!box) return;
  const btns = document.querySelectorAll(`[data-peer-remove="${peerId}"]`);
  btns.forEach(b => { b.classList.add('armed'); b.innerHTML = 'Confirm 5s <span class="peer-count" data-peer-n="' + peerId + '">5</span>'; });
  box.classList.remove('hidden');
  // 'main' is the first tunnel; peers are numbered
  const label = peerId === 'main' ? esc(name) : `${esc(name)} (#${peerId})`;
  box.innerHTML = `<div class="peer-confirm-in">${esc(tr('', 'Remove'))} <b>${label}</b>? ${esc(tr('', 'Its GRE interface and tunnel service go away; other tunnels keep running.'))} ${esc(tr('', 'The other server keeps its end.'))} <button class="hashem-btn hashem-btn-ghost u-btn-28" onclick="disarmRemovePeer(${jsArg(peerId)})">${esc(tr('', 'Undo'))}</button></div>`;
  clearTimeout(peerRemoveTimers[peerId]); clearInterval(peerRemoveTimers[peerId + '_n']);
  let n = 5;
  peerRemoveTimers[peerId + '_n'] = setInterval(() => {
    n--; const el = document.querySelector(`[data-peer-n="${peerId}"]`); if (el) el.textContent = n;
    if (n <= 0) clearInterval(peerRemoveTimers[peerId + '_n']);
  }, 1000);
  peerRemoveTimers[peerId] = setTimeout(() => disarmRemovePeer(peerId), 5000);
}
function disarmRemovePeer(peerId) {
  clearTimeout(peerRemoveTimers[peerId]); clearInterval(peerRemoveTimers[peerId + '_n']);
  const box = $('peer-confirm-' + peerId);
  if (box) { box.classList.add('hidden'); box.innerHTML = ''; }
  document.querySelectorAll(`[data-peer-remove="${peerId}"]`).forEach(b => { b.classList.remove('armed'); b.textContent = 'Remove'; b.disabled = false; });
}
async function removePeer(peerId, name) {
  disarmRemovePeer(peerId);
  const btns = document.querySelectorAll(`[data-peer-remove="${peerId}"]`);
  btns.forEach(b => { b.disabled = true; b.innerHTML = '<span class="ent-spinner"></span> Removing…'; });
  try {
    // without peer_id it is the tunnel made in Setup; the others stay
    await api('/api/action', peerId === 'main' ? {action: 'remove-tunnel'} : {action: 'remove-tunnel', peer_id: peerId});
    // only this server's end goes: the other server keeps its own (the
    // Nodes map removes both ends)
    toastOk(`tunnel '${name}' removed`, tr('', 'Only this server\'s end. Remove it on the other server too, or remove tunnels from the Nodes map, which removes both ends.'));
    refresh();
    loadSetupDefaults();
  } catch(e) { toastErr('remove failed', e.message); refresh(); }
}
async function showPeerToken(peerId, name) {
  try {
    const r = await api('/api/peers?id=' + peerId);
    const show = r.bundle || r.token || '';
    toastOk(`bundle for '${name}'`, show + ' (also in logs)');
    showActOut(tr('', 'Bundle'), `Bundle for '${name}': ${show}\nForeign side: paste it into the token field (fills everything). Legacy token: ${r.token || '—'}`);
  } catch(e) { toastErr('token lookup failed', e.message); }
}
