// ---- the node picker (header): which server the pages show ----
// A node is shown in #nodeView, a sandboxed frame over this page, with a
// token from /api/nodes that reaches only that node's relay.
let _nodePickList = [];
function nodePickRender() {
  for (const id of ['nodePick', 'nodeViewPick']) {
    const sel = $(id);
    if (!sel) continue;
    const show = _nodePickList.length > 0 && !NV;
    sel.classList.toggle('hidden', !show);
    const wrap = sel.closest('.tb-pick'); // the header's picker sits in a wrapper with its icon
    if (wrap) wrap.hidden = !show;
    if (!show) continue;
    const opts = [`<option value="">${esc(tr('', 'This server'))}</option>`].concat(_nodePickList.map(n =>
      `<option value="${Number(n.id)}"${n.online && !n.held ? '' : ' disabled'}>${esc(n.name)}${!n.online ? ' — ' + esc(tr('', 'Offline')) : n.held ? ' — ' + esc(tr('', 'not approved')) : ''}</option>`));
    sel.innerHTML = opts.join('');
    sel.value = NODE ? String(NODE) : '';
  }
  const n = _nodePickList.find(x => x.id === NODE);
  const name = $('nodeViewName');
  if (name && n) name.textContent = n.name + ((n.info && n.info.public_ip) ? ' · ' + n.info.public_ip : '');
  const off = $('nodeViewOff');
  if (off) off.hidden = !n || !!n.online;
}
async function nodePickLoad() {
  if (NV) return;
  let d;
  try {
    const r = await fetch(BASE + '/api/nodes', { cache: 'no-store', headers: Date.now() - userActiveAt < 30000 ? { 'X-User-Active': '1' } : {} });
    if (r.status === 401) { if (NODE) { _nodeViewTok = null; nodeViewHide(); showLogin(); } return; } // logged out: the login page (the node reopens after it)
    if (!r.ok) return; // keep what is shown: a failed read is not "no nodes"
    d = await r.json();
  } catch (_) { return; }
  _nodePickList = (d && d.role === 'central' && d.nodes) || [];
  if (NODE && !_nodePickList.some(n => n.id === NODE)) nodePickSet(null); // removed
  else if (NODE && !$('nodeFrame')) nodeViewOpen();
  nodePickRender();
}
function nodePickSet(id) {
  if (NV) return;
  NODE = id || null;
  try { if (NODE) sessionStorage.setItem('hashemNode', String(NODE)); else sessionStorage.removeItem('hashemNode'); } catch (_) { /* private mode */ }
  nodeViewOpen();
  nodePickRender();
}
let _nodeViewTok = null; // {id, token}
async function nodeViewOpen() {
  const ov = $('nodeView'), box = $('nodeViewBox');
  if (!ov || !box) return;
  const old = $('nodeFrame');
  if (old) old.remove();
  if (!NODE) { nodeViewHide(); return; }
  ov.hidden = false;
  document.documentElement.classList.add('nv-open');
  const id = NODE;
  if (!_nodeViewTok || _nodeViewTok.id !== id) {
    try {
      const d = await api('/api/nodes', { action: 'view', id });
      _nodeViewTok = { id, token: d.token };
    } catch (e) { _nodeViewTab = _nodeViewDo = ''; toastErr(tr('', 'Failed'), e.message); nodePickSet(null); return; }
  }
  if (NODE !== id || $('nodeFrame')) return; // changed meanwhile
  const f = document.createElement('iframe');
  f.id = 'nodeFrame';
  f.className = 'node-frame';
  f.setAttribute('sandbox', 'allow-scripts allow-forms allow-downloads allow-modals allow-popups');
  f.setAttribute('referrerpolicy', 'no-referrer');
  f.title = tr('', 'Node');
  const q = new URLSearchParams({ nv: String(id), lang: currentLang || 'en', t: document.documentElement.dataset.t || 'dark' });
  if (document.documentElement.dataset.acc) q.set('acc', document.documentElement.dataset.acc);
  if (_nodeViewTab) { q.set('tab', _nodeViewTab); _nodeViewTab = ''; }
  if (_nodeViewDo) { q.set('do', _nodeViewDo); _nodeViewDo = ''; }
  f.src = BASE + '/?' + q.toString();
  box.appendChild(f);
}
window.addEventListener('message', e => {
  if (NV) return;
  const f = $('nodeFrame');
  if (!f || e.source !== f.contentWindow || !_nodeViewTok || _nodeViewTok.id !== NODE) return;
  const d = e.data || {};
  // the frame has an opaque origin: '*' is the only target, and the token
  // goes only to the frame this page made
  if (d.hnv === 'ready') f.contentWindow.postMessage({ hnv: 'token', token: _nodeViewTok.token }, '*');
  // only a real click or key press counts: it also activates this page (user
  // activation reaches the frame's ancestors), which no script can fake
  const ua = navigator.userActivation;
  if (d.hnv === 'active' && document.hasFocus() && (!ua || ua.isActive)) { userActiveAt = Date.now(); nodePickLoad(); }
  if (d.hnv === 'ended' && !f._ended) { f._ended = true; nodeViewEnded(); } // once per frame: its calls may all get it
});
// nodeViewHide takes the view off the page; NODE stays chosen.
function nodeViewHide() {
  const f = $('nodeFrame'), ov = $('nodeView');
  if (f) f.remove();
  if (ov) ov.hidden = true;
  document.documentElement.classList.remove('nv-open');
}
// nodeViewEnded: the frame's token was refused (the central restarted, or
// its login ended). This page's own login decides: gone, the login page;
// still there, a reload (fresh CSRF token and view token, the same node);
// again within a minute, the view is closed, so a node cannot keep the tab
// reloading.
async function nodeViewEnded() {
  let r = null;
  try { r = await fetch(BASE + '/api/nodes', { cache: 'no-store' }); } catch (_) { /* restarting */ }
  if (r && r.status === 401) { _nodeViewTok = null; nodeViewHide(); showLogin(); return; } // the node reopens after the login
  let last = 0;
  try { last = parseInt(sessionStorage.getItem('hashemNodeEnded') || '0', 10) || 0; } catch (_) { /* private mode */ }
  if (Date.now() - last < 60000) {
    toastErr(tr('', 'Failed'), tr('', 'The node view was closed: open the node again.'));
    nodePickSet(null);
    return;
  }
  try { sessionStorage.setItem('hashemNodeEnded', String(Date.now())); } catch (_) { /* private mode: no cap across the reload */ }
  setTimeout(() => location.reload(), r ? 0 : 3000); // not answering: give a restart a moment
}
let _nodeViewTab = '', _nodeViewDo = '';
// openNodeHere shows a node's pages: on tab, and with act ("swap:3",
// "edit:3") on that tunnel's dialog.
function openNodeHere(id, tab, act) { _nodeViewTab = tab || ''; _nodeViewDo = act || ''; nodePickSet(id); }
(function initNodePick() {
  if (NV) {
    // what this page cannot do for a node: the central's login, access,
    // HTTPS, 2FA, terminal and node list, and this browser's own settings
    ['nodesNav', 'termNav', 'logoutBtn', 'logoutBtnM', 'langToggleBtn', 'langToggleBtnM', 'themeBtn', 'themeBtnM',
      'metricsCard', 'accessCard', 'idleCard', 'twofaCard', 'appearanceCard', 'nodePick', 'tgbCard'].forEach(id => { const el = $(id); if (el) el.classList.add('nv-off'); });
    ['curPass', 'termFlagDot', 'tlsDot'].forEach(id => { const el = $(id); const c = el && el.closest('.tunnel-card'); if (c) c.classList.add('nv-off'); });
    const note = $('settingsNodeNote');
    if (note) note.hidden = false;
    return;
  }
  for (const id of ['nodePick', 'nodeViewPick']) {
    const sel = $(id);
    if (sel) sel.onchange = () => nodePickSet(parseInt(sel.value, 10) || null);
  }
  const back = $('nodeViewBack');
  if (back) back.onclick = () => nodePickSet(null);
  nodePickLoad();
  setInterval(() => { if (!document.hidden) nodePickLoad(); }, 30000);
})();
