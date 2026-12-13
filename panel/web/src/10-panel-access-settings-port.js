// ---- panel access settings (port / username / base path) ----
async function accessRefresh() {
  nxRefresh();
  try {
    const a = await api('/api/access');
    if ($('accUser') && !$('accUser').value) $('accUser').value = a.username || '';
    if ($('accPort') && !$('accPort').value) $('accPort').value = a.http_port || '';
    if ($('accBase') && !$('accBase').value) $('accBase').value = a.base_path || '';
    if ($('accCurrent')) $('accCurrent').innerHTML = 'Now: <b>' + esc(a.http_url || '') + '</b> · user <b>' + esc(a.username || '') + '</b>';
  } catch(e) { /* leave placeholder text */ }
}
const _accSave = $('accSave');
if (_accSave) _accSave.onclick = async () => {
  const cur = ($('accPass') ? $('accPass').value : '').trim();
  if (!cur) { toastWarn('current password required', 'Please enter your current password.'); return; }
  const body = { current_password: cur };
  const u = ($('accUser') ? $('accUser').value : '').trim();
  const pt = ($('accPort') ? $('accPort').value : '').trim();
  const bp = ($('accBase') ? $('accBase').value : '').trim();
  if (u) body.username = u;
  if (pt) body.port = parseInt(pt, 10);
  if (bp) body.base_path = bp;
  if (!body.username && !body.port && !body.base_path) { toastWarn('nothing to change', 'Edit the username, port, or path first.'); return; }
  let accMsg = 'Only the panel web service restarts — tunnels keep running. You will need to reopen the panel at the new address.';
  if (nxLinked && (body.port || body.base_path)) accMsg += ' ' + tr('nx_addr_warn', 'This panel is linked to NX: after a new port or path NX cannot reach it until you unlink it here and add it again in NX.');
  if (!await entConfirm('Save & Restart Panel?', accMsg, 'Save & Restart')) return;
  const b = $('accSave'); b.disabled = true; b.textContent = 'Saving…';
  try {
    const r = await api('/api/access', body);
    if ($('accPass')) $('accPass').value = '';
    toastOk('access saved — panel restarting', 'Reopen: ' + (r.http_url || ''));
    setTimeout(() => { window.location.href = r.http_url || '/'; }, 4000);
  } catch(e) { toastErr('save failed', e.message); }
  b.disabled = false; b.textContent = tr('acc_save', 'Save & Restart Panel');
};

// ---- NX Panel addon link (panel/nx.go) ----
let nxLinked = false;
async function nxRefresh() {
  const el = $('nxState'), btn = $('nxForget');
  if (!el) return;
  try {
    const r = await api('/api/nx');
    nxLinked = !!r.registered;
    if (r.registered) {
      el.innerHTML = tr('nx_linked', 'Linked to the NX panel at') + ' <b>' + esc(r.panel_url || '') + '</b>';
    } else {
      el.innerHTML = tr('nx_claim', 'Not linked. Claim code:') + ' <b class="u-select-all">' + esc(r.claim_code || '') + '</b>';
    }
    if (btn) btn.classList.toggle('hidden', !r.registered);
  } catch(e) { el.textContent = '—'; }
}
const _nxForget = $('nxForget');
if (_nxForget) _nxForget.onclick = async () => {
  if (!await entConfirm('Unlink from NX?', 'The NX panel loses this addon until it is added again with the new claim code.', 'Unlink')) return;
  try { await api('/api/nx/forget', {}); toastOk('unlinked from NX'); }
  catch(e) { toastErr('NX', e.message); }
  nxRefresh();
};

async function idleRefresh() { try { const r = await api('/api/session-settings'); $('idleMin').value = r.idle_minutes; } catch(e) {} }
$('idleSave').onclick = async () => {
  try { await api('/api/session-settings', {idle_minutes: parseInt($('idleMin').value || '0', 10)}); toastOk('idle timeout saved'); }
  catch(e) { toastErr('idle timeout', e.message); }
};
async function twofaRefresh() {
  try { const s = await api('/api/2fa'); twofa.enabled = !!s.enabled; if (s.enabled) $('twofaState').dataset.left = s.recovery_left; } catch(e) {}
  twofa.step = 'idle'; twofaRender();
}
$('twofaCancel').onclick = () => { twofa.step = 'idle'; twofaRender(); };
$('twofaBtn').onclick = async () => {
  try {
    if (twofa.step === 'idle' && !twofa.enabled) {
      const r = await api('/api/2fa/setup', {});
      $('twofaSecret').value = r.secret; $('twofaUri').value = r.uri; $('twofaConfirm').value = '';
      twofa.step = 'setup'; $('twofaCodes').classList.add('hidden');
    } else if (twofa.step === 'setup') {
      const r = await api('/api/2fa/enable', {code: $('twofaConfirm').value.trim()});
      twofa.enabled = true; twofa.step = 'idle';
      const c = $('twofaCodes'); c.textContent = 'Recovery codes — save them now, each works once:\n' + r.recovery_codes.join('\n'); c.classList.remove('hidden');
      toastOk('2FA enabled');
    } else if (twofa.step === 'idle' && twofa.enabled) {
      twofa.step = 'disable'; $('twofaPass').value = ''; $('twofaDisCode').value = '';
    } else if (twofa.step === 'disable') {
      await api('/api/2fa/disable', {password: $('twofaPass').value, code: $('twofaDisCode').value.trim()});
      twofa.enabled = false; twofa.step = 'idle'; $('twofaCodes').classList.add('hidden');
      toastOk('2FA disabled');
    }
  } catch(e) { toastErr('2FA', e.message); }
  twofaRender();
};
// terminal re-authentication: password (+2FA code) -> one-time 60 s ticket
function termGetTicket() {
  return new Promise((resolve, reject) => {
    const ov = $('termAuthModal');
    $('termAuthPass').value = ''; $('termAuthCode').value = '';
    api('/api/2fa').then(r => $('termAuthCodeBox').classList.toggle('hidden', !r.enabled)).catch(() => {});
    const release = trapModal(ov, () => cancel());
    ov.hidden = false; $('termAuthPass').focus();
    const close = () => { ov.hidden = true; release(); $('termAuthPass').value = ''; $('termAuthCode').value = ''; };
    const cancel = () => { close(); reject(new Error('cancelled')); };
    const go = async () => {
      try {
        const r = await api('/api/term/ticket', {password: $('termAuthPass').value, code: $('termAuthCode').value.trim()});
        close(); resolve(r.ticket);
      } catch(e) { close(); reject(e); }
    };
    $('termAuthYes').onclick = go; $('termAuthNo').onclick = cancel; $('termAuthX').onclick = cancel;
    $('termAuthPass').onkeydown = e => { if (e.key === 'Enter') go(); };
  });
}
async function termAllowRefresh() {
  try { const r = await api('/api/term/allowlist'); $('termAllow').value = (r.ips || []).join('\n'); $('termAllowMsg').textContent = 'Your current IP: ' + r.your_ip + (r.ips && r.ips.length ? '' : ' · no restriction active'); } catch(e) {}
}
$('termAllowSave').onclick = async () => {
  const ips = $('termAllow').value.split(/[\s,]+/).map(x => x.trim()).filter(Boolean);
  try { await api('/api/term/allowlist', {ips}); toastOk('terminal allowlist saved'); termAllowRefresh(); }
  catch(e) { toastErr('allowlist', e.message); }
};
async function termFlagRefresh() {
  try {
    const s = await api('/api/term/status');
    termState.enabled = !!s.enabled;
    const nav = $('termNav');
    if (nav) nav.classList.toggle('hidden', !s.enabled);
    if (typeof drawerSync === 'function') drawerSync();
    const dot = $('termFlagDot');
    if (dot) { dot.className = 'status-indicator set-pill ' + (s.enabled ? 'active' : ''); $('termFlagTxt').textContent = s.enabled ? 'enabled' : 'disabled'; }
    const tb = $('termToggleBtn'); if (tb) tb.textContent = s.enabled ? 'Disable terminal' : 'Enable terminal';
    const fm = $('termFlagMsg');
    if (fm) fm.textContent = s.enabled ? (s.busy ? 'Terminal tab is visible. A shell is currently active.' : 'Terminal tab is visible. No active shell.') : 'Terminal tab is hidden until enabled.';
    if (!s.enabled && !$('tab-terminal').hidden) goTab('dashboard');
  } catch(e) { /* status endpoint failure: leave tab hidden */ }
}
$('termToggleBtn').onclick = async () => {
  const want = !termState.enabled;
  if (want) {
    if (!await entConfirm('Enable Interactive Terminal?', 'Opens a root shell in the browser tab. Same login session, single shell, 10-minute idle kill, commands audit-logged.', 'Enable')) return;
  } else if (termState.ws) {
    if (!await entConfirm('Disable Terminal?', 'The active shell will be killed and the tab hidden. Other tabs keep working.', 'Disable')) return;
    termDisconnect();
  }
  try {
    const r = await api('/api/term/enable', {enabled: want});
    termState.enabled = !!r.enabled;
    toastOk(want ? 'terminal enabled' : 'terminal disabled');
    termFlagRefresh();
  } catch(e) { toastErr('terminal toggle failed', e.message); }
};
function termOnShow() {
  // lazy libs + fit when the tab first opens
  termLoadLibs().then(() => {
    termEnsure();
    setTimeout(() => { try { termState.fit && termState.fit.fit(); termSendResize(); } catch(_){ /* term.fit / ws send / close: harmless if terminal not ready */ } }, 60);
  }).catch(e => termOverlay(true, 'Terminal unavailable', e.message));
}
function termEnsure() {
  if (termState.term) return;
  const t = new window.Terminal({ fontSize: termState.fontSize, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', cursorBlink: true, scrollback: 5000, theme: { background: '#0a0e17', foreground: '#e4e4e7', cursor: '#38bdf8', selectionBackground: 'rgba(56,189,248,.3)' } });
  termState.search = new window.SearchAddon.SearchAddon();
  t.loadAddon(termState.search);
  termState.fit = new window.FitAddon.FitAddon();
  t.loadAddon(termState.fit);
  t.open($('termBox'));
  t.onData(d => termSend({v:1, t:'in', d}));
  t.onResize(sz => termSend({v:1, t:'resize', cols: sz.cols, rows: sz.rows}));
  termState.term = t;
  t.writeln('\x1b[1;36mHashem terminal\x1b[0m — press Connect for a root shell on this server.');
  t.writeln('Type \x1b[1mhashem\x1b[0m + Enter for the full tunnel menu (setup · peers · logs · update · HTTPS).');
  try { termState.fit.fit(); } catch(_){ /* term.fit / ws send / close: harmless if terminal not ready */ }
}
function termSend(m) { try { if (termState.ws && termState.ws.readyState === 1) termState.ws.send(JSON.stringify(m)); } catch(_){ /* term.fit / ws send / close: harmless if terminal not ready */ } }
function termSendResize() {
  const t = termState.term; if (!t) return;
  termSend({v:1, t:'resize', cols: t.cols, rows: t.rows});
}
function termB64(s) {
  // base64 -> Uint8Array so xterm.js decodes UTF-8 multi-byte characters cleanly
  try {
    const bin = atob(s);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    if (termState.term) termState.term.write(bytes);
  } catch(e) { if (termState.term) termState.term.write(s); }
}
async function termConnect() {
  if (termState.ws || termState.connecting) return;
  termState.connecting = true;
  try { await termLoadLibs(); } catch(e) { toastErr('terminal libs failed', e.message); termState.connecting = false; return; }
  termEnsure();
  let st = null;
  try { st = await api('/api/term/status'); } catch(e) { toastErr('terminal status failed', e.message); termState.connecting = false; return; }
  if (!st.enabled) { toastWarn('terminal disabled', 'Enable it from Settings first.'); termState.connecting = false; return; }
  let ticket;
  try { ticket = await termGetTicket(); }
  catch(e) { if (e && e.message !== 'cancelled') toastErr('terminal sign-in failed', e.message); termState.connecting = false; return; }
  const proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
  let ws;
  try { ws = new WebSocket(proto + location.host + at('/api/term/ws') + '?ticket=' + encodeURIComponent(ticket)); }
  catch(e) { toastErr('websocket failed', e.message); termState.connecting = false; return; }
  termState.ws = ws;
  termSetDot('warn', 'connecting…');
  termOverlay(false);
  ws.onopen = () => { termState.connecting = false; termSetDot('on', 'connected'); $('termMeta').textContent = 'Root shell on this server · single session · 10m idle kill · 30m cap · type hashem for the tunnel menu'; try { termState.fit.fit(); } catch(_){ /* term.fit / ws send / close: harmless if terminal not ready */ } termSendResize(); termState.hb = setInterval(() => termSend({v:1,t:'hb'}), 25000); termState.term && termState.term.focus(); };
  ws.onmessage = ev => {
    let m; try { m = JSON.parse(ev.data); } catch(_) { return; /* non-JSON frame: ignore */ }
    if (m.v !== 1) return;
    if (m.t === 'out' && m.d) termB64(m.d);
    else if (m.t === 'exit') { termState.term.writeln('\r\n\x1b[1;33m[shell exited]\x1b[0m'); termDisconnect('Shell exited.'); }
    else if (m.t === 'err') { toastErr(m.code ? '[' + m.code + ']' : 'terminal error', m.msg || ''); if (/E-TERM-0[689]|E-TERM-11/.test(m.code || '')) termDisconnect(m.msg || 'Session ended.'); }
  };
  const gone = () => { if (termState.ws === ws) termDisconnect('Connection lost. Press Connect to reopen.'); };
  ws.onclose = gone; ws.onerror = gone;
}
function termDisconnect(note) {
  termState.connecting = false;
  const ws = termState.ws; termState.ws = null;
  if (termState.hb) { clearInterval(termState.hb); termState.hb = null; }
  try { ws && ws.close(); } catch(_){ /* already closed */ }
  termSetDot('', 'disconnected');
  termOverlay(true, 'Disconnected', note || 'Press Connect to open a root shell on this server.');
}
$('termConnBtn').onclick = () => { termState.ws ? termDisconnect() : termConnect(); };
$('termOverlayBtn').onclick = () => termConnect();
// hashem quick buttons: type the command into the live shell + Enter.
// 'check'/'logs'/'update' are shortcuts for the matching hashem subcommands.
const termQuickMap = { check: 'hashem status', logs: 'hashem logs', update: 'hashem update' };
function termTypeCmd(cmd) {
  if (!termState.ws || !termState.term) { toastWarn('not connected', 'Press Connect first, then run hashem commands.'); return; }
  termSend({v:1, t:'in', d: cmd + '\r'});
  termState.term.focus();
}
$('termHashemBtn').onclick = () => termTypeCmd('hashem');
document.querySelectorAll('#tab-terminal .term-quick button').forEach(b => b.onclick = () => termTypeCmd(termQuickMap[b.dataset.q] || b.dataset.q));
$('termKillBtn').onclick = async () => {
  if (!termState.ws) { toastWarn('no active session', 'Nothing to kill — connect first.'); return; }
  if (!await entConfirm('Kill Terminal Session?', 'The root shell ends immediately. Unsaved command-line state is lost.', 'Kill')) return;
  try { await api('/api/term/kill', {}); toastOk('session killed'); } catch(e) { toastErr('kill failed', e.message); }
  termDisconnect();
};
$('termClearBtn').onclick = () => { termState.term && termState.term.clear(); termState.term && termState.term.focus(); };
$('termFullBtn').onclick = () => { const w = $('termWrap'); w.classList.toggle('full'); setTimeout(() => { try { termState.fit.fit(); termSendResize(); } catch(_){ /* term.fit / ws send / close: harmless if terminal not ready */ } }, 60); };
$('termFontUp').onclick = () => { termState.fontSize = Math.min(22, termState.fontSize + 1); if (termState.term) { termState.term.options.fontSize = termState.fontSize; try { termState.fit.fit(); termSendResize(); } catch(_){ /* term.fit / ws send / close: harmless if terminal not ready */ } } };
$('termFontDown').onclick = () => { termState.fontSize = Math.max(10, termState.fontSize - 1); if (termState.term) { termState.term.options.fontSize = termState.fontSize; try { termState.fit.fit(); termSendResize(); } catch(_){ /* term.fit / ws send / close: harmless if terminal not ready */ } } };
$('termCopyBtn').onclick = async () => {
  try {
    const sel = termState.term ? termState.term.getSelection() : '';
    if (!sel) { toastWarn('nothing selected', 'Drag to select text in the terminal first.'); return; }
    await navigator.clipboard.writeText(sel);
    toastOk('copied', sel.length + ' chars');
  } catch(e) { toastErr('copy failed', e.message); }
};
$('termSearchBtn').onclick = () => { $('termSearchBar').classList.toggle('hidden'); $('termSearchInput').focus(); };
$('termSearchClose').onclick = () => { $('termSearchBar').classList.add('hidden'); };
const termDoSearch = next => {
  const q = $('termSearchInput').value; if (!q || !termState.search) return;
  next ? termState.search.findNext(q) : termState.search.findPrevious(q);
};
$('termSearchNext').onclick = () => termDoSearch(true);
$('termSearchPrev').onclick = () => termDoSearch(false);
$('termSearchInput').addEventListener('keydown', e => { if (e.key === 'Enter') termDoSearch(!e.shiftKey); if (e.key === 'Escape') $('termSearchBar').classList.add('hidden'); });
document.querySelectorAll('#termKeys button').forEach(b => b.onclick = () => { termSend({v:1, t:'in', d: b.dataset.k}); termState.term && termState.term.focus(); });
window.addEventListener('resize', () => {
  if (!$('tab-terminal').hidden && termState.fit) { try { termState.fit.fit(); termSendResize(); } catch(_){ /* term.fit / ws send / close: harmless if terminal not ready */ } }
  const c = $('trafficChart'); if (c && c._hist && !$('tab-dashboard').hidden) { drawChart(c._hist, c._isDown); drawActivityChart(c._hist, c._isDown); }
});
// ---------- Performance (tab-perf) ----------
let perfState = { proxy_encryption: false, proxy_compression: false, auto_pool: true };
const PERF_LIMITS = { pool: [2, 1000], max: [10, 2000] };
const AP_DECISION = { hold: 'Holding', scale_up: 'Scaled up', scale_down: 'Scaled down', deferred: 'Waiting', applied: 'Applied', hub_raise_max: 'Max raised' };

function perfAgo(ts) {
  if (!ts) return '—';
  const d = Math.max(0, Math.floor(Date.now() / 1000) - ts);
  if (d < 90) return docTpl('{0} s ago', [d]);
  if (d < 5400) return docTpl('{0} min ago', [Math.round(d / 60)]);
  if (d < 172800) return docTpl('{0} h ago', [Math.round(d / 3600)]);
  return new Date(ts * 1000).toLocaleDateString(undefined, tzOpt({}));
}
function onOff(v) { return tr('', v ? 'On' : 'Off'); }
function perfSetText(id, v) { const el = $(id); if (el) el.textContent = v; }
// Numbers, ports and units keep left-to-right order inside Persian text.
function perfSetLtr(id, v) { const el = $(id); if (el) el.innerHTML = '<bdi dir="ltr">' + esc(v) + '</bdi>'; }

// Checkbox values as typed, and whether they differ from the saved ones.
function perfForm() {
  return {
    proxy_encryption: $('perfEncCheck').checked,
    proxy_compression: $('perfCompCheck').checked,
    tcp_mux: $('perfMuxCheck').checked,
    proxy_protocol: $('perfPPSelect').value,
    bandwidth_limit_mb: Math.max(0, Math.min(10000, parseInt($('perfBwInput').value, 10) || 0)),
    health_check: $('perfHcCheck').checked,
  };
}
function perfDirty() {
  const f = perfForm(), s = perfState;
  return f.proxy_encryption !== !!s.proxy_encryption || f.proxy_compression !== !!s.proxy_compression || f.tcp_mux !== !!s.tcp_mux
    || f.proxy_protocol !== (s.proxy_protocol || 'off') || f.bandwidth_limit_mb !== (s.bandwidth_limit_mb || 0) || f.health_check !== !!s.health_check;
}
function perfSyncDirty() {
  const dirty = perfDirty();
  $('perfDirty').hidden = !dirty;
}
['perfEncCheck', 'perfCompCheck', 'perfMuxCheck', 'perfPPSelect', 'perfHcCheck'].forEach(id => { const el = $(id); if (el) el.addEventListener('change', perfSyncDirty); });
if ($('perfBwInput')) $('perfBwInput').addEventListener('input', perfSyncDirty);

function fmtBufMB(b) { return b ? (b >= 1048576 ? (Math.round(b / 104857.6) / 10) + ' MB' : Math.round(b / 1024) + ' KB') : '—'; }

// Kernel network stack rows: [label, value, level, note]
function netStackRows(n) {
  const rows = [];
  const bbr = n.cc === 'bbr', fq = /^fq/.test(n.qdisc || '');
  rows.push([tr('', 'Congestion control'), (n.cc || '?') + ' · ' + (n.qdisc || '?'), bbr && fq ? 'ok' : 'warn',
    bbr ? (fq ? tr('', 'BBR with fq pacing') : tr('', 'BBR works best with the fq queue')) : tr('', 'BBR keeps speed up on lossy links')]);
  const buf = Math.min(n.rmem_max || 0, n.wmem_max || 0);
  rows.push([tr('', 'Socket buffers'), fmtBufMB(n.rmem_max) + ' / ' + fmtBufMB(n.wmem_max), buf >= 8388608 ? 'ok' : 'warn',
    buf >= 8388608 ? tr('', 'Receive / send maximum') : tr('', 'Too small for fast, long links')]);
  if (n.conntrack_max > 0) {
    const pct = Math.round(100 * (n.conntrack || 0) / n.conntrack_max);
    rows.push([tr('', 'Connection tracking'), (n.conntrack || 0).toLocaleString() + ' / ' + n.conntrack_max.toLocaleString(),
      pct >= 90 ? 'err' : pct >= 70 || n.conntrack_max < 65536 ? 'warn' : 'ok',
      pct >= 70 ? docTpl('{0}% full: new connections may be dropped', [pct]) : docTpl('{0}% in use', [pct])]);
  } else {
    rows.push([tr('', 'Connection tracking'), '—', '', tr('', 'Module not loaded')]);
  }
  if (n.gre_mtu > 0) {
    const held = n.path_mtu > 0 && n.gre_mtu <= n.path_mtu;
    rows.push([tr('', 'GRE MTU'), String(n.gre_mtu), n.gre_mtu <= 1420 ? 'ok' : 'warn',
      held ? docTpl('Held at {0}: larger packets did not cross the path', [n.path_mtu])
        : n.gre_mtu <= 1420 ? tr('', 'Leaves room for the outer headers') : tr('', 'Large packets may fragment')]);
  } else {
    rows.push([tr('', 'GRE MTU'), '—', '', tr('', 'No GRE interface')]);
  }
  rows.push([tr('', 'MSS clamp'), n.mss_rule ? (n.mss_rule === 'pmtu' ? 'PMTU' : n.mss_rule) : onOff(false), n.mss_rule ? 'ok' : 'warn',
    n.mss_rule ? tr('', 'TCP segments fit the tunnel') : tr('', 'Some sites may stall on large packets')]);
  rows.push([tr('', 'Kept after reboot'), tr('', n.persisted ? 'Yes' : 'No'), n.persisted ? 'ok' : 'warn',
    n.persisted ? tr('', 'Saved in sysctl.d') : tr('', 'Lost on the next reboot')]);
  return rows;
}

// A state icon per kernel row: a check, a mark for what to improve, a dash when unknown.
const NS_ICON = { ok: 'm5 12.5 4.5 4.5L19 7', warn: 'M12 6.5v7M12 17.5h.01', err: 'M12 6.5v7M12 17.5h.01', '': 'M7 12h10' };
// Hero tile accent: ok, warn, off, or '' for the accent color.
function perfTile(id, st) { const el = $(id); if (el) { if (st) el.dataset.st = st; else delete el.dataset.st; } }

function renderNetStack(n) {
  const list = $('netStackList'), badge = $('netStackBadge'), meter = $('perfNetMeter');
  if (!n || !n.known) {
    list.innerHTML = '<div class="ns-empty">' + esc(tr('', 'Kernel values cannot be read on this system.')) + '</div>';
    badge.className = 'badge'; badge.textContent = '—';
    perfSetText('perfNetVal', '—'); perfSetText('perfNetSub', '—');
    perfTile('perfTileNet', 'off');
    meter.hidden = true;
    return;
  }
  const rows = netStackRows(n);
  list.innerHTML = rows.map(([k, v, lvl, note]) =>
    `<div class="ns-row" data-lvl="${lvl}"><span class="ns-ic" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="${NS_ICON[lvl] || NS_ICON['']}"/></svg></span><span class="ns-k">${esc(k)}<span class="ns-sub">${esc(note)}</span></span><span class="ns-v" data-no-i18n><bdi dir="ltr">${esc(v)}</bdi></span></div>`).join('');
  const bad = rows.filter(r => r[2] === 'warn' || r[2] === 'err').length;
  const known = rows.filter(r => r[2]).length;
  badge.className = 'badge ' + (bad ? 'warn' : 'ok');
  badge.textContent = bad ? docTpl('{0} to improve', [bad]) : tr('', 'Optimized');
  perfSetText('perfNetVal', bad ? tr('', 'Not optimized') : tr('', 'Optimized'));
  perfSetLtr('perfNetSub', (n.cc || '?') + ' + ' + (n.qdisc || '?') + (n.gre_mtu ? ' · MTU ' + n.gre_mtu : ''));
  perfTile('perfTileNet', bad ? 'warn' : 'ok');
  meter.hidden = !known;
  meter.style.setProperty('--pct', (known ? Math.round(100 * (known - bad) / known) : 0) + '%');
  $('perfRestoreBtn').hidden = !n.backup;
}

async function loadPerf() {
  if (!isProLicensed('performance')) return;
  let s;
  try {
    s = await api('/api/perf');
  } catch (e) {
    toastErr(tr('', 'Could not load performance settings'), e.message);
    return;
  }
  perfState = s;
  const ap = s.auto_pool_state || {};
  const isFrp = s.engine === 'frp', isBh = s.engine === 'backhaul';

  // What this server runs decides which cards show.
  const note = $('perfEngineNote');
  note.hidden = !!s.engine;
  if (!s.engine) note.textContent = tr('', 'No tunnel is set up on this server yet. The settings for its engine show here once a tunnel exists; the network stack can be optimized now.');
  $('perfFrpCard').hidden = !isFrp;
  $('autoPoolCard').hidden = !isFrp;
  $('perfBhCard').hidden = !isBh;
  renderBhPool(s);

  // Sync status
  const ind = $('perfSyncInd');
  if (!isFrp) {
    ind.className = 'status-indicator upd-pill offline';
    perfSetText('perfSyncTxt', isBh ? 'Backhaul' : tr('', 'No tunnel'));
    ind.title = '';
  } else {
    ind.className = 'status-indicator upd-pill ' + (s.in_sync ? 'ok' : 'warn');
    perfSetText('perfSyncTxt', tr('', s.in_sync ? 'Applied' : 'Not applied yet'));
    ind.title = s.sync_details || '';
  }
  $('perfApplyTopBtn').hidden = !isFrp || s.in_sync;

  // Overview
  const speedFirst = !s.proxy_encryption && !s.proxy_compression && !s.tcp_mux;
  perfSetText('perfEngLabel', isBh ? tr('', 'Tunnel engine') : tr('', 'FRP transport'));
  perfSetText('perfPoolLabel', isBh ? tr('', 'Connection pool') : tr('perf_status_pool', 'Work-conn pool (frpc / frps)'));
  perfTile('perfTileEng', isBh ? '' : isFrp ? (speedFirst ? 'ok' : '') : 'off');
  perfTile('perfTilePool', isBh || isFrp ? '' : 'off');
  if (isBh) {
    perfSetText('perfCryptoVal', 'Backhaul');
    perfSetText('perfCryptoSub', tr('', s.backhaul_role === 'foreign' ? 'Foreign server (dials)' : 'Iran server (listens)'));
    perfSetLtr('perfPoolVal', String(s.backhaul_pool_live || s.backhaul_pool || 8));
    perfSetText('perfPoolSub', tr('', s.backhaul_role === 'foreign' ? 'Open to the Iran server' : 'Set on the foreign server'));
  } else {
    perfSetText('perfCryptoVal', isFrp ? tr('', speedFirst ? 'Speed-first' : 'Custom') : tr('', 'Not used'));
    perfSetText('perfCryptoSub', docTpl('Encryption {0} · Compression {1} · Multiplexing {2}', [onOff(s.proxy_encryption), onOff(s.proxy_compression), onOff(s.tcp_mux)])
      + (s.proxy_protocol && s.proxy_protocol !== 'off' ? ' · PROXY ' + s.proxy_protocol : ''));
    perfSetLtr('perfPoolVal', isFrp ? `${s.effective_pool_count} / ${s.effective_max_pool}` : '—');
    perfSetText('perfPoolSub', s.auto_pool ? tr('perf_mode_auto', 'Auto Pool') : tr('perf_mode_manual', 'Manual'));
  }
  renderNetStack(s.net);

  // FRP transport
  $('perfEncCheck').checked = !!s.proxy_encryption;
  $('perfCompCheck').checked = !!s.proxy_compression;
  $('perfPPSelect').value = s.proxy_protocol || 'off';
  $('perfBwInput').value = s.bandwidth_limit_mb || 0;
  $('perfHcCheck').checked = !!s.health_check;
  const ppl = $('perfPPLive');
  ppl.hidden = !s.proxy_protocol_live || s.proxy_protocol_live === (s.proxy_protocol || 'off');
  ppl.textContent = ppl.hidden ? '' : docTpl('In the running config: {0}', [s.proxy_protocol_live]);
  $('perfMuxCheck').checked = !!s.tcp_mux;
  const mux = $('perfMuxLive');
  const live = s.tcp_mux_live;
  const want = s.tcp_mux ? 'on' : 'off';
  if (!live) {
    mux.textContent = '';
    mux.hidden = true;
  } else {
    mux.hidden = false;
    let t = docTpl('In the running config: {0}', [live === 'mixed' ? tr('', 'mixed (servers disagree)') : onOff(live === 'on')]);
    if (s.tcp_mux_set && live !== want) t += ' · ' + tr('', 'differs from the setting above, press Apply & Restart Tunnels');
    else if (live === 'on') t += ' · ' + tr('', 'the slower path is active');
    mux.textContent = t;
    mux.classList.toggle('perf-err', live === 'mixed' || (s.tcp_mux_set && live !== want) || live === 'on');
  }
  const roleBadge = $('perfRoleBadge');
  roleBadge.textContent = tr('', s.role === 'iran' ? 'Iran server' : s.role === 'foreign' ? 'Foreign server' : 'No FRP tunnel');
  roleBadge.className = 'badge ' + (s.role === 'none' ? '' : 'info');
  // frps ignores proxy encryption and compression: they live in frpc's proxies.
  const onIran = s.role === 'iran';
  ['perfEncCheck', 'perfCompCheck', 'perfPPSelect', 'perfBwInput', 'perfHcCheck'].forEach(id => { $(id).disabled = onIran; });
  const rh = $('perfRoleHint');
  rh.hidden = !onIran;
  rh.textContent = onIran ? tr('', 'Encryption, compression, PROXY protocol, bandwidth limit and health check are set on each foreign server, in its frpc. Multiplexing must match on both sides.') : '';
  perfSyncDirty();

  // Auto Pool
  $('perfAutoPool').checked = !!s.auto_pool;
  perfSetText('perfApDecision', s.auto_pool ? (ap.last_decision ? tr('', AP_DECISION[ap.last_decision] || ap.last_decision) : tr('', 'Waiting')) : tr('', 'Off'));
  perfSetText('perfApReason', s.auto_pool ? (ap.last_reason || tr('', 'The first check runs within a minute')) : tr('perf_mode_manual', 'Manual'));
  perfSetText('perfApErrors', ap.last_tick ? String(ap.errors_last_tick || 0) : '—');
  perfSetText('perfApConns', ap.last_tick ? docTpl('{0} active connections', [ap.active_conns || 0]) : '—');
  perfSetText('perfApRestart', perfAgo(ap.last_restart));
  perfSetText('perfApQuiet', ap.last_tick ? docTpl('Checked {0}', [perfAgo(ap.last_tick)]) : '—');
  $('perfApFrpsNote').hidden = !(s.auto_pool && ap.frps_restart_needed);
  $('perfPoolCount').value = s.auto_pool ? s.effective_pool_count : (s.frp_pool_count || 20);
  $('perfMaxPool').value = s.auto_pool ? s.effective_max_pool : (s.frp_max_pool || 60);
  perfSetText('perfPoolHint', s.role === 'iran' ? tr('', 'Used by the foreign servers, not by this one.') : tr('perf_pool_sub', 'Pre-opened work connections on foreign spokes.'));
  perfSetText('perfMaxHint', s.role === 'foreign' ? tr('', 'Used by the Iran server, not by this one.') : tr('perf_max_sub', 'Server-side maximum work connection headroom (always at least 1.5 × poolCount).'));
  updateAutoPoolUI(!!s.auto_pool);
}

// Backhaul connection pool: set on the foreign server (it dials).
function renderBhPool(s) {
  const foreign = s.backhaul_role === 'foreign';
  const inp = $('perfBhPool');
  if (document.activeElement !== inp) inp.value = s.backhaul_pool || 8;
  inp.disabled = !foreign;
  $('perfBhSaveBtn').disabled = !foreign;
  const badge = $('perfBhBadge');
  badge.className = 'badge ' + (foreign ? 'info' : '');
  badge.textContent = tr('', foreign ? 'Foreign server' : 'Iran server');
  perfSetText('perfBhStatus', !foreign ? tr('', 'This server listens: set the pool on each foreign server.')
    : s.backhaul_pool_live ? docTpl('Running tunnel: {0}', [s.backhaul_pool_live]) : '');
  perfBhCheck();
}
function perfBhCheck() {
  const n = Number($('perfBhPool').value), ok = Number.isInteger(n) && n >= 1 && n <= 64;
  $('perfBhHint').classList.toggle('perf-err', !ok);
  if (perfState.backhaul_role === 'foreign') $('perfBhSaveBtn').disabled = !ok;
  return ok ? n : null;
}
$('perfBhPool').addEventListener('input', perfBhCheck);
$('perfBhSaveBtn').onclick = async () => {
  const n = perfBhCheck();
  if (n === null) return;
  if (perfState.backhaul_pool_live && n !== perfState.backhaul_pool_live &&
      !await entConfirm(tr('', 'Apply the Backhaul Pool?'), docTpl('backhaul-client restarts with a pool of {0}. Connections drop for a few seconds.', [n]), tr('', 'Save & Apply Pool'))) return;
  const b = $('perfBhSaveBtn');
  b.disabled = true;
  try {
    const r = await api('/api/perf', { action: 'backhaul-pool', backhaul_pool: n });
    toastOk(tr('', 'Backhaul pool saved'), tr('', r.restarted ? 'backhaul-client restarted with the new pool.' : 'The running tunnel already uses it.'));
  } catch (e) {
    toastErr(tr('', 'Could not set the Backhaul pool'), e.message);
  } finally {
    b.disabled = false;
    await loadPerf();
  }
};

function updateAutoPoolUI(isAuto) {
  const badge = $('perfAutoPoolBadge');
  badge.className = 'badge ' + (isAuto ? 'ok' : 'info');
  badge.textContent = isAuto ? tr('perf_mode_auto', 'Auto Pool') : tr('perf_mode_manual', 'Manual');
  $('perfPoolCount').readOnly = isAuto;
  $('perfMaxPool').readOnly = isAuto;
  $('perfSaveTuningBtn').hidden = isAuto;
  perfSetText('perfTuningStatus', isAuto ? tr('', 'Turn off Auto Pool to set these by hand.') : '');
  perfPoolCheck();
}

// Inline check of the manual pool values; returns [pool, maxPool] or null.
function perfPoolCheck() {
  const err = $('perfPoolErr');
  if ($('perfAutoPool').checked) { err.hidden = true; return null; }
  const pool = Number($('perfPoolCount').value), maxPool = Number($('perfMaxPool').value);
  let msg = '', bad = true;
  if (!Number.isInteger(pool) || pool < PERF_LIMITS.pool[0] || pool > PERF_LIMITS.pool[1]) msg = docTpl('Client Pool Count must be a whole number from {0} to {1}.', PERF_LIMITS.pool);
  else if (!Number.isInteger(maxPool) || maxPool < PERF_LIMITS.max[0] || maxPool > PERF_LIMITS.max[1]) msg = docTpl('Max Pool Count must be a whole number from {0} to {1}.', PERF_LIMITS.max);
  else {
    bad = false;
    const need = Math.ceil(pool * 1.5);
    if (maxPool < need) msg = docTpl('Max Pool Count will be raised to {0} (1.5 × Client Pool Count).', [need]);
  }
  err.hidden = !msg;
  err.textContent = msg;
  err.classList.toggle('perf-err', bad);
  $('perfSaveTuningBtn').disabled = bad;
  return bad ? null : [pool, maxPool];
}
['perfPoolCount', 'perfMaxPool'].forEach(id => $(id).addEventListener('input', perfPoolCheck));

$('perfAutoPool').onchange = async () => {
  const on = $('perfAutoPool').checked;
  updateAutoPoolUI(on);
  try {
    await api('/api/perf', { action: 'update', auto_pool: on });
    toastOk(tr('perf_ap_saved', 'Auto Pool updated'), on ? tr('perf_ap_on_msg', 'Pool is resized automatically every minute.') : tr('perf_ap_off_msg', 'Manual values apply after Save & Apply.'));
  } catch (e) {
    toastErr(tr('', 'Could not change Auto Pool'), e.message);
  }
  await loadPerf();
};

$('perfSaveTuningBtn').onclick = async () => {
  const v = perfPoolCheck();
  if (!v) return;
  const btn = $('perfSaveTuningBtn');
  btn.disabled = true;
  try {
    await api('/api/perf', { action: 'set-tuning', auto_pool: false, frp_pool_count: v[0], frp_max_pool: v[1] });
    toastOk(tr('', 'Capacity updated'), tr('', 'Pool sizes saved and the tunnel restarted with them.'));
    await loadPerf();
  } catch (e) {
    toastErr(tr('', 'Could not apply pool sizes'), e.message);
  } finally {
    btn.disabled = false;
  }
};

async function doPerfApply(btnEl) {
  const orig = btnEl.textContent;
  const buttons = [$('perfApplyBtn'), $('perfApplyTopBtn'), $('perfResetBtn')];
  buttons.forEach(b => { b.disabled = true; });
  btnEl.textContent = tr('', 'Applying…');
  const msgEl = $('perfApplyMsg');
  msgEl.textContent = tr('', 'Rewriting the FRP config and restarting the tunnel. Connections drop for a few seconds.');
  try {
    await api('/api/perf', Object.assign({ action: 'apply' }, perfForm()));
    toastOk(tr('', 'Settings applied'), tr('', 'The tunnel restarted with the new settings.'));
    msgEl.textContent = '';
  } catch (e) {
    toastErr(tr('', 'Could not apply settings'), e.message);
    msgEl.textContent = e.message;
  } finally {
    btnEl.textContent = orig;
    buttons.forEach(b => { b.disabled = false; });
    await loadPerf();
  }
}

$('perfApplyBtn').onclick = () => doPerfApply($('perfApplyBtn'));
$('perfApplyTopBtn').onclick = () => doPerfApply($('perfApplyTopBtn'));
$('perfResetBtn').onclick = async () => {
  const ok = await entConfirm(tr('', 'Reset to Defaults?'), tr('', 'Turns Auto Pool on and encryption, compression and multiplexing off, then restarts the tunnel. Connections drop for a few seconds.'), tr('', 'Reset to Defaults'));
  if (!ok) return;
  const b = $('perfResetBtn');
  b.disabled = true;
  try {
    await api('/api/perf', { action: 'reset' });
    toastOk(tr('', 'Settings reset'), tr('', 'The tunnel restarted with the default settings.'));
  } catch (e) {
    toastErr(tr('', 'Could not reset settings'), e.message);
  } finally {
    b.disabled = false;
    await loadPerf();
  }
};

// Optimize Network / Restore are shared by the Tunnel and Performance tabs.
async function runNetOptimize(b) {
  if (!await entConfirm(tr('', 'Optimize Network?'), tr('', 'Applies FQ + BBR, larger TCP buffers, GRE MTU 1380 and MSS clamp 1340. The current settings are saved first, so Restore can bring them back. The tunnel keeps running.'), tr('', 'Optimize'))) return;
  b.disabled = true;
  try {
    const r = await api('/api/action', {action: 'optimize'});
    showActOut(tr('', 'Optimize Network'), r.output || 'optimized');
    $('restoreBtn').classList.remove('hidden');
    toastOk(tr('', 'Network optimized'));
    refresh();
    if (!$('tab-perf').hidden) loadPerf();
  } catch(e) { toastErr(tr('', 'Could not optimize the network'), e.message); }
  b.disabled = false;
}
async function runNetRestore(b) {
  if (!await entConfirm(tr('', 'Restore Previous Settings?'), tr('', 'Puts back the network settings saved before Optimize Network ran.'), tr('', 'Restore'))) return;
  b.disabled = true;
  try {
    const r = await api('/api/action', {action: 'restore'});
    showActOut(tr('', 'Restore Previous Settings'), r.output || 'restored');
    toastOk(tr('', 'Settings restored'));
    refresh();
    if (!$('tab-perf').hidden) loadPerf();
  } catch(e) { toastErr(tr('', 'Could not restore the settings'), e.message); }
  b.disabled = false;
}
$('perfOptimizeBtn').onclick = () => runNetOptimize($('perfOptimizeBtn'));
$('perfRestoreBtn').onclick = () => runNetRestore($('perfRestoreBtn'));

// ---------- Carrier: direct GRE or GRE inside WSS ----------
let carrierState = { mode: 'direct', active: 'direct', wss_port: 8443 };

function carrierName(c) {
  c = c || '';
  if (c === '6to4' || c === '4in6') return c;
  return c.startsWith('wss') ? 'WSS :' + (c.split(':')[1] || '8443') : tr('', 'Direct GRE');
}
// gwKey: the wrap tile a carrier belongs to
const gwKey = c => (c || '').startsWith('wss') ? 'wss' : (c === '6to4' || c === '4in6') ? c : 'direct';

async function loadCarrier() {
  let s;
  try {
    s = await api('/api/carrier');
  } catch (e) {
    reportErr('carrier', e);
    perfSetText('carrierLinkVal', tr('', 'Error'));
    perfSetText('carrierLinkSub', e.message);
    return;
  }
  carrierState = s;
  const cur = s.active || s.active_carrier || 'direct';
  const key = gwKey(cur);

  const badge = $('carrierActiveBadge');
  badge.textContent = carrierName(cur);
  badge.className = 'badge ' + (key === 'direct' ? 'info' : 'ok');
  badge.dir = key === 'direct' ? '' : 'ltr';
  (key === 'direct' ? perfSetText : perfSetLtr)('carrierActiveVal', carrierName(cur));
  perfSetText('carrierActiveSub', tr('', {
    wss: 'GRE inside TLS WebSocket',
    '6to4': 'GRE over a private IPv6 inside IPv4 (protocol 41)',
    '4in6': 'GRE over the public IPv6 addresses',
    direct: 'Raw GRE, protocol 47',
  }[key]));

  const lv = $('carrierLinkVal');
  if (!s.gre_exists) {
    lv.textContent = tr('', 'No tunnel');
    perfSetText('carrierLinkSub', tr('', 'No GRE interface on this server'));
  } else if (s.ping_status === 'ok') {
    perfSetLtr('carrierLinkVal', s.ping_rtt || tr('', 'Up'));
    perfSetText('carrierLinkSub', tr('', 'The other server replies over GRE'));
  } else {
    lv.textContent = tr('', 'No reply');
    perfSetText('carrierLinkSub', tr('', 'The other server did not answer a ping over GRE'));
  }
  lv.classList.toggle('perf-err', !!s.gre_exists && s.ping_status !== 'ok');

  const w = s.wss || {};
  perfSetText('carrierWSSVal', !w.running ? tr('', 'Off') : w.connected ? tr('', 'Connected') : tr('', 'Listening'));
  perfSetText('carrierWSSTxt', w.running
    ? docTpl('Port {0} · {1} packets out, {2} in', [s.wss_port, (w.packets_sent || 0).toLocaleString(), (w.packets_recv || 0).toLocaleString()])
    : docTpl('Port {0}', [s.wss_port || 8443]));

  gwPick = key;
  gwRender();
  $('carrierApplyBtn').disabled = !s.gre_exists;
  const wpIn = $('carrierWSSPortInput');
  if (s.wss_port && document.activeElement !== wpIn) wpIn.value = s.wss_port;
  const sniIn = $('carrierWSSSNIInput');
  if (document.activeElement !== sniIn) sniIn.value = s.wss_sni || '';
  const remIn = $('carrierWSSRemoteInput');
  if (document.activeElement !== remIn) remIn.value = s.wss_remote || '';

  const tunCarrier = $('tunnelCarrierTxt');
  if (tunCarrier) tunCarrier.textContent = cur.toUpperCase();
}
// The two wrap tiles: the active one is marked, the picked one is selected.
let gwPick = 'direct';
function gwTarget() { return gwPick === 'wss' ? 'wss:' + (carrierState.wss_port || 8443) : gwPick; }
function gwRender() {
  const cur = carrierState.active || carrierState.active_carrier || 'direct';
  const curKey = gwKey(cur);
  if ($('gwV6')) $('gwV6').classList.toggle('hidden', gwPick !== '4in6');
  document.querySelectorAll('#gwOpts .gw-opt').forEach(b => {
    const k = b.dataset.gw;
    b.classList.toggle('cur', k === curKey);
    b.classList.toggle('sel', k === gwPick);
    b.setAttribute('aria-checked', String(k === gwPick));
    b.disabled = !carrierState.gre_exists;
  });
  // Without a GRE interface there is nothing to carry yet.
  $('carrierSaveModeBtn').disabled = !carrierState.gre_exists || gwTarget() === cur;
}
$('gwOpts').addEventListener('click', e => {
  const b = e.target.closest('.gw-opt');
  if (!b || b.disabled) return;
  gwPick = b.dataset.gw;
  gwRender();
});

const tunnelCarrierCycleBtn = $('tunnelCarrierCycleBtn');
if (tunnelCarrierCycleBtn) {
  tunnelCarrierCycleBtn.onclick = async () => {
    const cur = (carrierState.active || carrierState.active_carrier || 'direct');
    const next = cur.startsWith('wss') ? 'Direct GRE' : 'WSS (TLS)';
    if (!await entConfirm(tr('', 'Switch GRE wrap?'), docTpl('GRE packets will be carried over {0}. The tunnel reconnects, which takes a few seconds. The other server switches too when it is linked.', [next]), tr('', 'Switch Wrap'))) return;
    tunnelCarrierCycleBtn.disabled = true;
    try {
      const res = await api('/api/carrier', { action: 'cycle' });
      toastOk(tr('', 'GRE wrap switched'), tr('', 'Active:') + ' ' + (res.active || res.active_carrier || 'updated'));
      await loadCarrier();
    } catch (e) {
      toastErr('Switch failed', e.message);
    } finally {
      tunnelCarrierCycleBtn.disabled = false;
    }
  };
}

const carrierApplyBtn = $('carrierApplyBtn');
if (carrierApplyBtn) {
  carrierApplyBtn.onclick = async () => {
    carrierApplyBtn.disabled = true;
    try {
      await api('/api/carrier', { action: 'apply' });
      toastOk(tr('', 'GRE wrap re-applied'), carrierName(carrierState.active || carrierState.active_carrier));
      await loadCarrier();
    } catch (e) {
      toastErr(tr('', 'Could not re-apply the GRE wrap'), e.message);
    } finally {
      carrierApplyBtn.disabled = false;
    }
  };
}

const carrierSaveModeBtn = $('carrierSaveModeBtn');
carrierSaveModeBtn.onclick = async () => {
  const m = gwTarget();
  const r6 = m === '4in6' && $('carrierRemote6') ? $('carrierRemote6').value.trim() : '';
  if (r6 && !isIPv6(r6)) {
    toastErr(tr('', 'Invalid IPv6 address'), r6);
    $('carrierRemote6').focus();
    return;
  }
  if (!await entConfirm(tr('', 'Switch GRE wrap?'), docTpl('GRE packets will be carried over {0}. The tunnel reconnects, which takes a few seconds. The other server switches too when it is linked.', [carrierName(m)]), tr('', 'Switch Wrap'))) return;
  carrierSaveModeBtn.disabled = true;
  carrierSaveModeBtn.innerHTML = '<span class="ent-spinner"></span> ' + esc(tr('', 'Switching…'));
  try {
    const res = await api('/api/carrier', { action: 'switch', target: m, remote6: r6 || undefined });
    toastOk(tr('', 'GRE wrap switched'), res.detail || carrierName(res.active || res.active_carrier || m));
  } catch (e) {
    toastErr(tr('', 'Could not switch the GRE wrap'), e.message);
  }
  carrierSaveModeBtn.textContent = tr('', 'Switch Wrap');
  await loadCarrier();
};


const carrierSaveWSSBtn = $('carrierSaveWSSBtn');
carrierSaveWSSBtn.onclick = async () => {
  const p = Number($('carrierWSSPortInput').value);
  const sni = $('carrierWSSSNIInput').value.trim();
  const remote = $('carrierWSSRemoteInput').value.trim().replace(/^\[|\]$/g, '');
  if (!Number.isInteger(p) || p < 1 || p > 65535) {
    toastErr(tr('', 'Invalid port'), tr('', 'Enter a port from 1 to 65535.'));
    $('carrierWSSPortInput').focus();
    return;
  }
  if (remote && !isIP(remote) && !/^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/.test(remote)) {
    toastErr(tr('', 'Invalid address'), tr('', 'Enter an IPv4, an IPv6 or a host name.'));
    $('carrierWSSRemoteInput').focus();
    return;
  }
  carrierSaveWSSBtn.disabled = true;
  try {
    const body = { action: 'set_wss', wss_port: p, wss_sni: sni };
    if (remote) body.wss_remote = remote;
    await api('/api/carrier', body);
    toastOk(tr('', 'WSS settings saved'), docTpl('Port {0}', [p]) + (sni ? ' · SNI ' + sni : '') + (remote ? ' · ' + remote : ''));
  } catch (e) {
    toastErr(tr('', 'Could not save WSS settings'), e.message);
  } finally {
    carrierSaveWSSBtn.disabled = false;
  }
  await loadCarrier();
};

// ---------- Carriers: swap how one tunnel travels, on both servers ----------
// Every carrier a tunnel can run on. A family with gre rides inside the
// tunnel's GRE; pro: moving onto Backhaul needs the Pro license.
const SW_BH = [
  ['tcpmux', 'TCPMUX', 'Many streams over a few TCP connections. Recommended.', ['TCP', 'MUX']],
  ['wssmux', 'WSSMUX', 'TLS WebSocket with multiplexing. Looks like HTTPS.', ['TLS', 'MUX']],
  ['tcp', 'TCP', 'One connection per stream. Carries UDP too.', ['TCP']],
  ['ws', 'WS', 'WebSocket. Gets through HTTP-only paths.', ['WS']],
  ['wsmux', 'WSMUX', 'WebSocket with multiplexing.', ['WS', 'MUX']],
  ['wss', 'WSS', 'TLS WebSocket. Looks like HTTPS.', ['TLS']],
  ['udp', 'UDP', 'UDP transport. Carries UDP only.', ['UDP']],
];
const SW_FAMS = [
  { eng: 'frp', name: 'GRE + FRP', sub: 'FRP inside GRE', gre: true, opts: [
    ['tcp', 'TCP', 'Plain TCP. Simple and fast.', ['TCP']],
    ['kcp', 'KCP', 'Over UDP and resends lost packets. For lossy links.', ['UDP']],
    ['quic', 'QUIC', 'Over UDP with quick reconnects.', ['UDP']],
    ['websocket', 'WebSocket', 'Looks like web traffic to filters.', ['WS']],
  ] },
  { eng: 'gre-backhaul', name: 'Backhaul over GRE', sub: 'Backhaul inside GRE', gre: true, pro: true, opts: SW_BH },
  { eng: 'backhaul', name: 'Backhaul', sub: 'No GRE needed', pro: true, opts: SW_BH },
  { eng: 'g6fwd', name: 'IPv6 GRE Forward', sub: 'When IPv4 between the servers carries no data', pro: true, opts: [
    ['ip6gre', 'IPv6 GRE', "The tunnel's ports are forwarded in the kernel over GRE on IPv6. Its own carrier keeps running underneath, so going back only takes the link away.", ['IPv6', 'Kernel']],
  ] },
];
// "backhaul:tcpmux" -> "Backhaul · TCPMUX"
function carrierText(id) {
  const [eng, t] = String(id || '').split(':');
  const fam = SW_FAMS.find(f => f.eng === eng);
  if (!fam) return id || '—';
  const o = fam.opts.find(x => x[0] === t);
  return fam.name + ' · ' + (o ? o[1] : (t || '').toUpperCase());
}
// The carrier a status object runs on (a peer record or the base tunnel).
function tunnelCarrierId(o, main) {
  if (main) return o.carrier_id || '';
  const eng = o.engine || ((o.frps_svc || '').startsWith('backhaul') ? (o.no_gre ? 'backhaul' : 'gre-backhaul') : 'frp');
  return eng + ':' + (eng === 'frp' ? (o.frp_transport || 'tcp') : (o.transport || 'tcpmux'));
}
const swIsIran = L => /iran/i.test(L.role || '') || L.frp_svc === 'frps' || (L.frp_svc || '').startsWith('backhaul-server');

// Carriers card: one row per tunnel with its carrier and a Swap button.
function renderCarriers() {
  const card = $('carriersCard'), box = $('carriersList');
  if (!card || !box) return;
  const L = window._lastLocal || {};
  const peers = tunPeerCache || [];
  const hasMain = hasBaseTunnel(L);
  const iran = swIsIran(L) || peers.length > 0;
  const rows = [];
  if (hasMain && L.carrier_id) {
    rows.push({ id: 0, name: L.name || tr('', iran ? 'Tunnel' : 'Tunnel to Iran'), ip: L.remote_pub || '', state: vizState(L) || (L.frp_up ? 'ok' : 'down'), carrier: L.carrier_id });
  }
  peers.forEach(p => rows.push({ id: p.id, name: p.name || ('peer-' + p.id), ip: p.remote_pub || '', state: vizState(p) || ((p.frp_up || p.gre_up) ? 'ok' : 'down'), carrier: tunnelCarrierId(p) }));
  card.classList.toggle('hidden', !rows.length);
  if (!rows.length) return;
  const hint = $('carriersHint');
  if (hint) hint.textContent = iran
    ? tr('', 'How each tunnel travels. When a network starts blocking or slowing one, swap it: both servers switch, and if the new carrier does not connect they go back on their own.')
    : tr('', 'How this tunnel travels. Swap it here or on the Iran server: the Iran server switches both, and if the new carrier does not connect they go back on their own.');
  box.innerHTML = rows.map(r => {
    const [eng, t] = r.carrier.split(':');
    const fam = SW_FAMS.find(f => f.eng === eng) || {};
    const o = (fam.opts || []).find(x => x[0] === t) || [];
    const job = _swJobs[r.id];
    const busy = job && job.state === 'running';
    const tags = [fam.gre ? '<span class="cr-tag gre">GRE</span>' : '', ...(o[3] || []).map(x => `<span class="cr-tag">${esc(x)}</span>`)].join('');
    return `<div class="cr-row cr-${r.state}${busy ? ' cr-busy' : ''}">
      <span class="cr-dot" aria-hidden="true"></span>
      <div class="cr-id"><b>${esc(r.name)}</b><small>${esc(r.ip)}</small></div>
      <div class="cr-car"><span class="cr-eng" data-no-i18n>${esc(fam.name || eng)}</span><b data-no-i18n>${esc(o[1] || (t || '').toUpperCase())}</b><span class="cr-tags" data-no-i18n>${tags}</span></div>
      <button class="hashem-btn ${busy ? 'hashem-btn-ghost' : 'hashem-btn-secondary'} u-btn-30" onclick="openSwap(${r.id})">${busy ? '<span class="ent-spinner"></span> ' + esc(tr('', 'Swapping…')) : esc(tr('', 'Swap'))}</button>
    </div>`;
  }).join('');
}

