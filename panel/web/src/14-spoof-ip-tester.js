// ---- Spoof IP tester ----
function spoofTesterHTML() {
  return `<div class="sp-sub sp-tester"><b>${esc(tr('', 'Spoof IP tester'))}</b>
    <p class="qs-hint">${esc(tr('', 'Finds which source IPs the firewall lets through. Run the receiver on one server and the sender on the other, then swap. The IPs that pass on the receiver are the ones the sender can forge: they go into the sender server\'s spoof list.'))}</p>
    <div class="sp-row2">
      <div><label class="qs-label">${esc(tr('', 'Mode'))}</label><select class="hashem-input" id="stMode"><option value="receiver">${esc(tr('', 'Receiver'))}</option><option value="sender">${esc(tr('', 'Sender'))}</option></select></div>
      <div><label class="qs-label">${esc(tr('', 'Protocol'))}</label><select class="hashem-input" id="stProto"><option value="icmp">ICMP</option><option value="tcp">TCP</option></select></div>
    </div>
    <div class="sp-row3">
      <div><label class="qs-label">${esc(tr('', 'Timeout (s)'))}</label><input class="hashem-input u-ltr u-mono" id="stTimeout" value="30" inputmode="numeric"></div>
      <div><label class="qs-label">${esc(tr('', 'Packets/IP'))}</label><input class="hashem-input u-ltr u-mono" id="stCount" value="10" inputmode="numeric"></div>
      <div><label class="qs-label">${esc(tr('', 'Max loss %'))}</label><input class="hashem-input u-ltr u-mono" id="stLoss" value="20" inputmode="numeric"></div>
    </div>
    <div id="stSenderRow" class="hidden sp-row2">
      <div><label class="qs-label">${esc(tr('', 'Destination IP (the receiver server)'))}</label><input class="hashem-input u-ltr u-mono" id="stDst" placeholder="198.51.100.10"></div>
      <div><label class="qs-label">${esc(tr('', 'Destination port (TCP)'))}</label><input class="hashem-input u-ltr u-mono" id="stDstPort" value="${esc(String(spoofTesterDstPort()))}" inputmode="numeric"></div>
    </div>
    <label class="qs-label">${esc(tr('', 'Source IPs / ranges / CIDRs (one per line)'))}</label>
    <textarea class="hashem-input u-ltr u-mono sp-ips" id="stSources" rows="3" placeholder="203.0.113.0/24"></textarea>
    <div class="sp-acts">
      <button type="button" class="hashem-btn hashem-btn-primary u-btn-30" id="stStart">${esc(tr('', 'Start test'))}</button>
      <button type="button" class="hashem-btn hashem-btn-ghost u-btn-30 hidden" id="stStop">${esc(tr('', 'Stop'))}</button>
    </div>
    <div id="stResult"></div></div>`;
}

// spoofTesterDstPort is the port this server's tunnel packets go to on the
// other server: the Iran side sends to the public port, the foreign side to
// the recv port. TCP tests use it so they cross the same firewall rule.
function spoofTesterDstPort() {
  const d = _spoof || {};
  return (d.role === 'local' ? d.listen_port : d.recv_port) || 80;
}

function spoofTesterWire() {
  const mode = $('stMode');
  if (mode) mode.onchange = () => { const s = $('stSenderRow'); if (s) s.classList.toggle('hidden', mode.value !== 'sender'); };
  if ($('stStart')) $('stStart').onclick = spoofTesterStart;
  if ($('stStop')) $('stStop').onclick = () => api('/api/spoof/tester', { action: 'stop' }).then(loadSpoofTester).catch(() => {});
}

async function spoofTesterStart() {
  const num = (id, dflt) => { const v = parseInt(($(id) || {}).value, 10); return isNaN(v) ? dflt : v; };
  const sources = (($('stSources') || {}).value || '').split('\n').map(s => s.trim()).filter(Boolean);
  const req = {
    action: 'start', mode: ($('stMode') || {}).value, protocol: ($('stProto') || {}).value,
    sources, dst_ip: ($('stDst') || {}).value || '', dst_port: num('stDstPort', 0),
    timeout: num('stTimeout', 30), packet_count: num('stCount', 10), max_loss: num('stLoss', 20),
  };
  try {
    await api('/api/spoof/tester', req);
    loadSpoofTester();
  } catch (e) {
    toastErr(tr('', 'Could not start the tester'), e.message);
  }
}

async function loadSpoofTester() {
  clearInterval(_spoofTesterTimer);
  let t;
  try { t = await api('/api/spoof/tester'); } catch (_) { return; }
  _spoof && (_spoof._tester = t);
  renderSpoofTester(t);
  clearInterval(_spoofTesterTimer);
  if (t.status === 'running') {
    _spoofTesterTimer = setInterval(async () => {
      let s;
      try { s = await api('/api/spoof/tester'); } catch (_) { return; }
      _spoof && (_spoof._tester = s);
      renderSpoofTester(s);
      if (s.status !== 'running') clearInterval(_spoofTesterTimer);
    }, 1500);
  }
}

function renderSpoofTester(t) {
  t = t || (_spoof && _spoof._tester) || (_spoof && _spoof.tester);
  const box = $('stResult');
  if (!box || !t) return;
  const start = $('stStart'), stop = $('stStop');
  if (start) start.disabled = t.status === 'running';
  if (stop) stop.classList.toggle('hidden', t.status !== 'running');
  if (t.status === 'running') {
    box.innerHTML = `<div class="sp-trun"><span class="ent-spinner"></span> ${esc(tr('', 'Testing…'))} <b data-no-i18n>${t.progress || 0}%</b></div>`;
    return;
  }
  if (t.status === 'error') { box.innerHTML = `<div class="sw-result err">${esc(t.error || tr('', 'The test failed.'))}</div>`; return; }
  if (t.status === 'stopped') { box.innerHTML = `<div class="sw-result warn">${esc(tr('', 'Test stopped. The tester reports its results only when the timeout ends.'))}</div>`; return; }
  if (t.status === 'done' && t.mode === 'sender') { box.innerHTML = `<div class="sw-result ok">${esc(tr('', 'Packets sent. The results are on the receiver server.'))}</div>`; return; }
  const passed = t.passed || [];
  if (t.status === 'done' && !passed.length) { box.innerHTML = `<div class="sw-result warn">${esc(tr('', 'No IPs passed. Try more sources or a higher loss threshold.'))}</div>`; return; }
  if (!passed.length) { box.innerHTML = ''; return; }
  const rows = passed.map(p => `<tr><td class="u-mono" data-no-i18n>${esc(p.ip)}</td><td class="u-mono" data-no-i18n>${p.received}/${p.sent}</td><td class="u-mono" data-no-i18n>${p.loss_pct.toFixed(1)}%</td></tr>`).join('');
  box.innerHTML = `<div class="sw-result ok">${esc(docTpl('{0} usable spoof IPs found.', [String(passed.length)]))}</div>
    <table class="sp-ttable"><thead><tr><th>${esc(tr('', 'IP'))}</th><th>${esc(tr('', 'Received'))}</th><th>${esc(tr('', 'Loss'))}</th></tr></thead><tbody>${rows}</tbody></table>
    <p class="qs-hint">${esc(tr('', 'These are the IPs the sender server can forge. Paste them into the spoof source IPs on the sender server, not on this one.'))}</p>
    <textarea class="hashem-input u-ltr u-mono sp-ips" rows="3" readonly data-no-i18n>${esc(passed.map(p => p.ip).join('\n'))}</textarea>
    <button type="button" class="hashem-btn hashem-btn-secondary u-btn-30" id="stUse">${esc(tr('', 'Copy for the sender server'))}</button>`;
  if ($('stUse')) $('stUse').onclick = () => {
    const list = passed.map(p => p.ip).join('\n');
    (navigator.clipboard ? navigator.clipboard.writeText(list) : Promise.reject())
      .then(() => toastOk(tr('', 'Spoof IPs copied'), tr('', 'Paste them into the Spoof tab on the sender server.')))
      .catch(() => toastWarn(tr('', 'Copy failed'), tr('', 'Select the list above and copy it by hand.')));
  };
}

// ---------- Xray Tunnel (tab-xray) ----------
// A port forward over Xray-core: direct (Iran dials the foreign server) or
// reverse (the foreign server dials Iran). The Iran server makes a link with
// the wizard and hands the foreign server a bundle (xr1_...). The links list
// refreshes every few seconds; the wizard is drawn only on its own actions,
// so a refresh never loses what was typed.
let _xray = null;
let _xrTimer = null;
let _xrWiz = null;     // the open wizard: {step, id, mode, preset, profile, ...}
let _xrCheckT = null;  // debounce of the wizard's port check
let _xrCheck = null;   // its last answer
// the HTTPS ports Cloudflare proxies (the server checks the same list)
const XR_CDN_PORTS = [443, 2053, 2083, 2087, 2096, 8443];
const ICO_CLOUD = '<svg viewBox="0 0 24 24"><path d="M7 18h10.5a4 4 0 0 0 .4-7.98A6 6 0 0 0 6.2 9.4 4.3 4.3 0 0 0 7 18z"/></svg>';
const XR_STEPS = [['core', 'Xray-core'], ['ports', 'Ports are free'], ['config', 'Xray accepts the config'], ['service', 'Service running'], ['link', 'Link works']];
// meter: speed, stealth, stability (out of 5)
const XR_PRESETS = {
  reality: { name: 'Reality', wire: 'VLESS · RAW · Reality · Vision', meter: [5, 4, 4], hint: 'The fastest. On the wire it looks like a visit to a normal HTTPS site.' },
  xhttp: { name: 'XHTTP', wire: 'VLESS · XHTTP · Reality', meter: [4, 5, 4], hint: 'Ordinary HTTP requests instead of one long stream: for when plain Reality gets cut.' },
  grpc: { name: 'gRPC', wire: 'VLESS · gRPC · Reality', meter: [4, 4, 3], hint: 'Many streams over one connection, like an app talking to its API.' },
  kcp: { name: 'mKCP', wire: 'VLESS · mKCP · UDP', meter: [3, 2, 3], hint: 'Over UDP, encrypted by mKCP: for when TCP is throttled.' },
  cdn: { name: 'CDN', wire: 'VLESS · XHTTP · TLS · Cloudflare', meter: [3, 5, 5], hint: 'Through Cloudflare: a censor sees only a Cloudflare site, and a blocked server IP stays reachable. Needs a domain on Cloudflare.' },
};
const ICO_USERS = '<svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3.2"/><path d="M3 20a6 6 0 0 1 12 0"/><circle cx="17" cy="9" r="2.4"/><path d="M15.5 14.2A5 5 0 0 1 21 19"/></svg>';
const ICO_APP = '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 9h8M8 13h8M8 17h5"/></svg>';
const ICO_INFO = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/></svg>';
const xrArrow = cls => `<svg class="${cls}" viewBox="0 0 56 10" aria-hidden="true"><path class="xr-dash" d="M2 5h46"/><path d="M44 1l6 4-6 4"/></svg>`;

async function loadXray(quiet) {
  if (!$('xrayLinks')) return;
  try {
    _xray = await api('/api/xray');
  } catch (e) {
    if (!quiet) $('xrayLinks').innerHTML = stateError(e.message, null, true);
    return;
  }
  renderXray();
  xrArm();
}

// xrShown: the Xray tab is open, or the Tunnel tab with Xray links on it.
function xrShown() {
  const x = $('tab-xray'), t = $('tab-tunnel');
  return (x && !x.hidden) || (t && !t.hidden && !!(_xray && (_xray.links || []).length));
}

// xrArm refreshes every 4 s (2 s while the core installs) while the links are on screen.
function xrArm() {
  clearTimeout(_xrTimer);
  if (!xrShown()) return;
  _xrTimer = setTimeout(() => {
    if (xrShown() && !document.hidden) loadXray(true); else xrArm();
  },_xray && _xray.install && _xray.install.running ? 2000 : 4000);
}

function renderXray() {
  const d = _xray;
  const links = d.links || [];
  // the foreign end of a direct link only listens: "ready" is its good state
  const up = links.filter(l => !l.disabled && l.health && (l.health.link === 'up' || l.health.link === 'listening')).length;
  const b = $('xrayBadge');
  if (b) {
    let cls = 'dim', txt = tr('xray_idle', 'No tunnel yet');
    if (links.length && up === links.length) { cls = 'ok'; txt = links.length === 1 ? tr('', 'Tunnel up') : up + ' ' + tr('', 'links up'); }
    else if (links.length) { cls = 'warn'; txt = up + '/' + links.length + ' ' + tr('', 'links up'); }
    b.className = 'badge ' + cls;
    b.textContent = txt;
  }
  $('xrayTop').innerHTML = xrTopHTML(d);
  // A link's open bundle or bring-up steps survive the refresh.
  const keep = {};
  document.querySelectorAll('#xrayLinks [id^="xrOut"]').forEach(o => { if (o.innerHTML) keep[o.id] = [o.innerHTML, o.dataset.bundle]; });
  $('xrayLinks').innerHTML = links.length ? `<div class="xr-stack">${links.map(l => xrLinkCard(l)).join('')}</div>` : '';
  Object.keys(keep).forEach(id => {
    const o = $(id);
    if (!o) return;
    o.innerHTML = keep[id][0];
    if (keep[id][1]) o.dataset.bundle = keep[id][1];
  });
  if ($('tunXrayCards')) $('tunXrayCards').innerHTML = links.map(l => xrLinkCard(l, true)).join('');
  if (!_xrWiz) $('xrayWizard').innerHTML = xrStartHTML(links.length > 0);
}

// xrTopHTML: the core (install or its progress) and the Xray panels next door.
function xrTopHTML(d) {
  const parts = [];
  const ins = d.install || {};
  if (!d.installed) {
    const log = ins.log ? `<pre class="xr-log" data-no-i18n>${esc(ins.log.split('\n').slice(-12).join('\n'))}</pre>` : '';
    parts.push(`<div class="xr-note ${ins.done && !ins.ok ? 'warn' : 'info'}">${ICO_INFO}<div class="xr-note-body">
      <b>${esc(tr('', ins.running ? 'Installing Xray-core…' : 'Xray-core is not installed on this server yet'))}</b>
      <span>${esc(tr('', 'The tunnel uses its own copy of Xray-core (the official release, checked by its checksum) in its own folder. An Xray panel on this server keeps its own.'))}</span>
      ${ins.done && !ins.ok ? `<span class="xr-bad">${esc(tr('', 'The install failed. The log is below; the server may not reach GitHub or its mirrors.'))}</span>` : ''}
      ${log}
      <div class="xr-bar"><button type="button" class="hashem-btn hashem-btn-primary u-btn-30" onclick="xrInstall()" ${ins.running ? 'disabled' : ''}>${esc(tr('', ins.running ? 'Installing…' : 'Install Xray-core'))}</button></div>
    </div></div>`);
  }
  const panels = d.panels || [];
  if (panels.length) {
    parts.push(`<div class="xr-note info">${ICO_INFO}<div class="xr-note-body">
      <b>${esc(tr('', 'Found on this server:'))} <span data-no-i18n>${esc(panels.map(p => p.name).join(', '))}</span></b>
      <span>${esc(tr('', 'No conflict: the tunnel runs its own Xray-core under its own services (hashem-xray-N) and never touches their files, services or ports. A port they use is refused with its owner named, and a free one is suggested.'))}</span>
    </div></div>`);
  }
  return parts.length ? `<div class="xr-stack">${parts.join('')}</div>` : '';
}

function xrStartHTML(hasLinks) {
  return `<div class="xr-bar">
    <button type="button" class="hashem-btn hashem-btn-primary" onclick="xrWizOpen()">${esc(tr('', hasLinks ? 'Add a tunnel' : 'Create a tunnel (on the Iran server)'))}</button>
    <button type="button" class="hashem-btn hashem-btn-secondary" onclick="xrImportOpen()">${esc(tr('', 'Paste a bundle (on the foreign server)'))}</button>
  </div>`;
}

