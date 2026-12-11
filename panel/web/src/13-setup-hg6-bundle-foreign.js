// ---- Setup: the hg6_ bundle on the foreign server ----
const isG6Bundle = s => /^hg6_/.test(s || '');

async function g6ForeignImport(bundle) {
  if (!isProLicensed('g6fwd')) { openBagherLicModal('g6fwd'); return; }
  const w = $('joinWarn'), out = $('joinOut');
  w.classList.add('hidden');
  try {
    const r = await api('/api/g6fwd', { action: 'import', bundle });
    out.classList.remove('hidden');
    out.textContent = [tr('', 'This side is up. The Iran server checks the link and confirms it; a side that is not confirmed within 5 minutes goes down again.')]
      .concat(r.warnings || []).join('\n');
    toastOk(tr('', 'This side is up'), tr('', 'Waiting for the Iran server to confirm it.'));
    $('jToken').value = '';
    joinBundleSync();
    loadG6();
    refresh();
  } catch (e) {
    w.textContent = e.message;
    w.classList.remove('hidden');
    if (e.code === 'E-LIC-01') openBagherLicModal('g6fwd');
    toastErr(tr('', 'The bundle was not imported'), e.message);
  }
}

// Old links to the IPv6 GRE Forward tab land in Setup with the engine picked.
function openG6Setup() {
  goTab('setup');
  setRole('iran');
  setIranEngine('g6fwd');
}

$('tunG6Cards') && $('tunG6Cards').addEventListener('click', e => {
  const b = e.target.closest('[data-g6]');
  if (b) g6Action(b.dataset.g6, +b.dataset.id);
});

// ---------- Spoof Tunnel (tab-spoof) ----------
// An IP-spoofing UDP pipe (ParsaKSH/spoof-tunnel) wrapped with WireGuard. The
// Iran server is "local", the foreign server "remote". Everything is rendered
// into #spoofBody from the /api/spoof state.
let _spoof = null;
let _spoofTesterTimer = null;
const SPOOF_TRANSPORTS = ['tcp', 'udp', 'icmp', 'icmpv6'];

async function loadSpoof() {
  const body = $('spoofBody');
  if (!body) return;
  try {
    _spoof = await api('/api/spoof');
  } catch (e) {
    body.innerHTML = stateError(e.message, null, true);
    return;
  }
  renderSpoof();
  loadSpoofTester();
}

function spoofBadge(d, h) {
  const b = $('spoofBadge');
  if (!b) return;
  let cls = 'dim', txt = tr('spoof_idle', 'Not configured');
  if (d.enabled && h && h.core_active && h.wg_active) { cls = 'ok'; txt = tr('', 'Tunnel up'); }
  else if (d.last_error) { cls = 'err'; txt = tr('', 'Failed'); }
  else if (d.enabled) { cls = 'warn'; txt = tr('', 'Starting…'); }
  else if (d.has_keys || (d.spoof_ips && d.spoof_ips.length)) { cls = 'info'; txt = tr('', 'Configured'); }
  b.className = 'badge ' + cls;
  b.textContent = txt;
}

function spoofOpt(cur) {
  return SPOOF_TRANSPORTS.map(t => `<option value="${t}"${t === cur ? ' selected' : ''}>${t.toUpperCase()}</option>`).join('');
}

function renderSpoof() {
  const d = _spoof, h = d.health || {};
  spoofBadge(d, h);
  const body = $('spoofBody');
  if (!d.installed) {
    body.innerHTML = `<div class="sw-result warn">${esc(tr('', 'The spoof core is not installed on this server yet. Install it from the terminal:'))}
      <textarea class="hashem-input sw-bundle" readonly data-no-i18n>hashem spoof install</textarea></div>`;
  }
  const isLocal = d.role === 'local';
  const roleSeg = `<div class="qs-seg u-mb-12" role="group">
      <button type="button" id="spRoleLocal" class="${isLocal ? 'active' : ''}" aria-pressed="${isLocal}">${esc(tr('', 'This is the Iran server'))}</button>
      <button type="button" id="spRoleRemote" class="${!isLocal ? 'active' : ''}" aria-pressed="${!isLocal}">${esc(tr('', 'This is the foreign server'))}</button>
    </div>`;

  // Runtime health strip.
  const dot = (on, label) => `<span class="sp-hdot ${on ? 'on' : 'off'}"></span>${esc(label)}`;
  const health = d.installed ? `<div class="sp-health">
      ${dot(h.core_active, tr('', 'Pipe'))}
      ${dot(h.wg_active, tr('', 'WireGuard'))}
      ${dot(h.peer_ping, tr('', 'Peer reachable'))}
      ${h.handshake ? `<span class="sp-hs" data-no-i18n>${esc(tr('', 'Last handshake'))}: ${esc(h.handshake)}</span>` : ''}
    </div>` : '';

  const lastErr = d.last_error
    ? `<div class="sw-result err" data-no-i18n>${esc(String(d.last_error).slice(0, 300))}</div>` : '';

  // Setup form. The foreign server fills most fields by importing the bundle.
  const ips = (d.spoof_ips || []).join('\n');
  const form = `<div class="sp-grid">
      ${isLocal ? `<label class="qs-label" data-i18n-skip>${esc(tr('', "This server's public IPv4"))}</label>
      <input class="hashem-input u-ltr u-mono" id="spLocalIP" value="${esc(d.local_public || '')}" placeholder="${esc(tr('', 'Found by itself'))}" autocomplete="off">` : ''}
      <label class="qs-label" data-i18n-skip>${esc(tr('', "The other server's public IP"))}</label>
      <input class="hashem-input u-ltr u-mono" id="spPeerIP" value="${esc(d.peer_public_ip || '')}" placeholder="198.51.100.10" autocomplete="off">
      <div class="sp-row3">
        <div><label class="qs-label">${esc(tr('', 'Public port'))}</label><input class="hashem-input u-ltr u-mono" id="spListen" value="${esc(String(d.listen_port || 8090))}" inputmode="numeric"></div>
        <div><label class="qs-label">${esc(tr('', 'Recv port'))}</label><input class="hashem-input u-ltr u-mono" id="spRecv" value="${esc(String(d.recv_port || 5001))}" inputmode="numeric"></div>
        <div><label class="qs-label">${esc(tr('', 'Spoof port'))}</label><input class="hashem-input u-ltr u-mono" id="spSpoofPort" value="${esc(String(d.spoof_port || 443))}" inputmode="numeric"></div>
      </div>
      <div class="sp-row2">
        <div><label class="qs-label">${esc(tr('', 'Send transport'))}</label><select class="hashem-input" id="spSend">${spoofOpt(d.send_transport)}</select></div>
        <div><label class="qs-label">${esc(tr('', 'Recv transport'))}</label><select class="hashem-input" id="spRecvT">${spoofOpt(d.recv_transport)}</select></div>
      </div>
      <p class="qs-hint${/^icmp/.test(d.recv_transport || '') ? '' : ' hidden'}" id="spIcmpHint">${esc(tr('', 'Receiving over ICMP turns off ping replies on this whole server while the tunnel runs (the spoof core needs the echo packets). Checks that ping this server will see it as down.'))}</p>
      <label class="qs-label">${esc(tr('', 'Spoof source IPs (one per line, from the tester)'))}</label>
      <textarea class="hashem-input u-ltr u-mono sp-ips" id="spIPs" rows="3" placeholder="203.0.113.7">${esc(ips)}</textarea>
      ${isLocal ? `<label class="qs-label" for="spFwd">${esc(tr('', 'Forwarded ports'))}</label>
      <input class="hashem-input u-ltr u-mono" id="spFwd" value="${esc((d.forward_ports || []).join(', '))}" placeholder="443, 8080-8090" autocomplete="off">
      <p class="qs-hint">${esc(tr('', 'Users connect to these ports on this server; their TCP and UDP traffic goes through the tunnel to the same port on the foreign server. The service there must listen on that port. Without ports the tunnel is up but carries nothing.'))} <span class="u-mono" data-no-i18n>→ ${esc(d.wg_peer_ip || '10.20.0.2')}</span></p>` : ''}
      <div class="sp-acts">
        <button type="button" class="hashem-btn hashem-btn-secondary u-btn-30" id="spSaveBtn">${esc(tr('', 'Save'))}</button>
        ${d.enabled
          ? `<button type="button" class="hashem-btn hashem-btn-ghost u-btn-30" id="spDownBtn">${esc(tr('', 'Stop tunnel'))}</button>`
          : ''}
        <button type="button" class="hashem-btn hashem-btn-primary u-btn-30" id="spUpBtn">${esc(d.enabled ? tr('', 'Apply & restart') : tr('', 'Bring tunnel up'))}</button>
      </div>
    </div>`;

  // WireGuard / bundle block, role-dependent.
  let keyBlock;
  if (isLocal) {
    keyBlock = `<div class="sp-sub"><b>${esc(tr('', 'Link to the foreign server'))}</b>
      <p class="qs-hint">${esc(tr('', 'Generate a bundle here and paste it into the Spoof tab on the foreign server. It carries the WireGuard keys for both sides.'))}</p>
      <button type="button" class="hashem-btn hashem-btn-secondary u-btn-30" id="spBundleBtn">${esc(tr('', 'Generate foreign bundle'))}</button>
      <div id="spBundleOut"></div></div>`;
  } else {
    keyBlock = `<div class="sp-sub"><b>${esc(tr('', 'Import the bundle from the Iran server'))}</b>
      <p class="qs-hint">${esc(tr('', 'Paste the bundle generated in the Spoof tab on the Iran server. It fills the peer IP, ports, transports and WireGuard keys.'))}</p>
      <textarea class="hashem-input u-ltr u-mono sp-ips" id="spBundleIn" rows="2" placeholder="spf1_…"></textarea>
      <button type="button" class="hashem-btn hashem-btn-secondary u-btn-30" id="spImportBtn">${esc(tr('', 'Import bundle'))}</button></div>`;
  }

  body.innerHTML = (d.installed ? '' : body.innerHTML) + roleSeg + health + lastErr + form + keyBlock + spoofTesterHTML();
  spoofWire();
  renderSpoofTester();
}

function spoofWire() {
  const d = _spoof;
  const setRole = role => spoofPost({ action: 'save', role });
  if ($('spRoleLocal')) $('spRoleLocal').onclick = () => { if (d.role !== 'local') setRole('local'); };
  if ($('spRoleRemote')) $('spRoleRemote').onclick = () => { if (d.role !== 'remote') setRole('remote'); };
  if ($('spSaveBtn')) $('spSaveBtn').onclick = () => spoofPost(spoofFormReq('save'));
  if ($('spUpBtn')) $('spUpBtn').onclick = () => spoofPost(spoofFormReq('up'), true);
  if ($('spDownBtn')) $('spDownBtn').onclick = () => spoofPost({ action: 'down' });
  if ($('spBundleBtn')) $('spBundleBtn').onclick = spoofGenBundle;
  if ($('spImportBtn')) $('spImportBtn').onclick = spoofImport;
  if ($('spRecvT')) $('spRecvT').onchange = e => { const hint = $('spIcmpHint'); if (hint) hint.classList.toggle('hidden', !/^icmp/.test(e.target.value)); };
  spoofTesterWire();
}

// spoofFormReq reads the form into a request of the given action.
function spoofFormReq(action) {
  const num = id => { const v = parseInt(($(id) || {}).value, 10); return isNaN(v) ? 0 : v; };
  const ips = (($('spIPs') || {}).value || '').split('\n').map(s => s.trim()).filter(Boolean);
  return {
    action,
    peer_public_ip: ($('spPeerIP') || {}).value || '',
    local_public_ip: (($('spLocalIP') || {}).value || '').trim(),
    listen_port: num('spListen'), recv_port: num('spRecv'), spoof_port: num('spSpoofPort'),
    send_transport: ($('spSend') || {}).value, recv_transport: ($('spRecvT') || {}).value,
    spoof_ips: ips,
    // Only the Iran side has the field; leaving it out keeps the saved list.
    ...($('spFwd') ? { forward_ports: $('spFwd').value.trim() } : {}),
  };
}

async function spoofPost(req, isUp) {
  const btns = ['spSaveBtn', 'spUpBtn', 'spDownBtn'].map($).filter(Boolean);
  btns.forEach(b => b.disabled = true);
  try {
    const r = await api('/api/spoof', req);
    _spoof = r.spoof || _spoof;
    if (r.detail) toastOk(tr('', 'Spoof Tunnel'), r.detail);
    else if (req.action === 'save') toastOk(tr('', 'Saved'), '');
    await loadSpoof();
  } catch (e) {
    toastErr(tr('', 'Spoof Tunnel'), e.message);
    btns.forEach(b => b.disabled = false);
  }
}

async function spoofGenBundle() {
  const btn = $('spBundleBtn');
  btn.disabled = true;
  try {
    const r = await api('/api/spoof', spoofFormReq('bundle'));
    _spoof = r.spoof || _spoof;
    $('spBundleOut').innerHTML = `<textarea class="hashem-input sw-bundle" readonly data-no-i18n>${esc(r.bundle)}</textarea>
      <button type="button" class="hashem-btn hashem-btn-secondary u-btn-30" id="spCopyBundle">${esc(tr('', 'Copy Bundle'))}</button>`;
    $('spCopyBundle').onclick = () => (navigator.clipboard ? navigator.clipboard.writeText(r.bundle) : Promise.reject())
      .then(() => toastOk(tr('', 'Bundle copied'), '')).catch(() => toastWarn(tr('', 'Copy failed'), r.bundle));
  } catch (e) {
    toastErr(tr('', 'Could not generate the bundle'), e.message);
  } finally {
    btn.disabled = false;
  }
}

async function spoofImport() {
  const bundle = ($('spBundleIn') || {}).value || '';
  if (!bundle.trim()) { toastWarn(tr('', 'Paste a bundle first'), ''); return; }
  const btn = $('spImportBtn');
  btn.disabled = true;
  try {
    const r = await api('/api/spoof', { action: 'import', bundle });
    if (r.warning) toastWarn(tr('', 'Bundle imported'), r.warning);
    else if (r.detail) toastOk(tr('', 'Bundle imported'), r.detail);
    else toastOk(tr('', 'Bundle imported'), tr('', 'Now run the tester and bring the tunnel up.'));
    await loadSpoof();
  } catch (e) {
    toastErr(tr('', 'Could not import the bundle'), e.message);
    btn.disabled = false;
  }
}

