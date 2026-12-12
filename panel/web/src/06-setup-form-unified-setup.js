// ---- setup form (unified Setup tab: step 1 role, steps 2-3 per role, + add-peer card) ----
let setupExists = false;
let setupOthers = 0; // tunnels next to the one made in Setup
let setupUnlocked = false;
function setRole(role) {
  $('sRole').value = role;
  const iran = role === 'iran';
  $('roleIran').setAttribute('aria-pressed', iran);
  $('roleForeign').setAttribute('aria-pressed', !iran);
  $('iranWrap').hidden = !iran;
  $('foreignWrap').hidden = iran;
  // the add-peer card is an Iran-side action: hidden on foreign role
  // (refresh() re-applies this from live status as well).
  if ($('setupAddPeerStep')) $('setupAddPeerStep').hidden = !iran;
  if (iran) { if (!$('sLocalGre').value) $('sLocalGre').value = '10.10.10.2'; if (!$('sPeerGre').value) $('sPeerGre').value = '10.10.10.1'; }
  else { if (!$('fLocalGre').value) $('fLocalGre').value = '10.10.10.1'; if (!$('fPeerGre').value) $('fPeerGre').value = '10.10.10.2'; }
  renderSetupLock();
}
$('roleIran').onclick = () => setRole('iran');
$('roleForeign').onclick = () => setRole('foreign');
// Locked form: when a tunnel exists the Iran fields are disabled and the
// warnbox explains the two paths. Unlocking is the explicit replace consent
// (no modal confirm, no second Overwrite button doing the same thing).
function renderSetupLock() {
  const iran = $('sRole').value !== 'foreign';
  const bagher = $('sEngine') && $('sEngine').value === 'bagher';
  // an IPv6 GRE Forward link stands next to the tunnels: it never replaces one
  const g6 = $('sEngine') && $('sEngine').value === 'g6fwd';
  const onlyOthers = !setupExists && setupOthers > 0;
  const locked = iran && !bagher && !g6 && (onlyOthers || (setupExists && !setupUnlocked));
  const fs = $('iranFields');
  if (fs) fs.disabled = locked;
  const lw = $('setupLockWarn');
  if (lw) {
    if (locked) {
      lw.textContent = onlyOthers ? tr('', 'This server already has tunnels. To connect one more foreign server, use the button below.') : tr('', 'A tunnel already exists on this server, so the form is locked to stop it being replaced by accident. A new setup makes a new token and the foreign servers linked now disconnect. To connect one more foreign server, use Add Another Server instead.');
      lw.classList.remove('hidden');
    } else lw.classList.add('hidden');
  }
  const show = (id, on) => { const el = $(id); if (el) el.classList.toggle('hidden', !on); };
  if (!iran) { show('setupBtn', false); show('setupUnlockBtn', false); show('setupAddBtn', false); show('setupRelockBtn', false); return; }
  if (g6) {
    const bundle = !$('g6Target') || $('g6Target').value === 'bundle';
    $('setupBtn').textContent = bundle ? tr('', 'Check and Make the Bundle') : tr('', 'Check and Bring Up');
    show('setupBtn', true); show('setupUnlockBtn', false); show('setupAddBtn', false); show('setupRelockBtn', false);
    return;
  }
  if (bagher) {
    $('setupBtn').textContent = bagherActive() ? tr('', 'Update Bagher and Remake the Bundle') : tr('', 'Start Bagher and Make the Bundle');
    show('setupBtn', true); show('setupUnlockBtn', false); show('setupAddBtn', false); show('setupRelockBtn', false);
    return;
  }
  $('setupAddBtn').textContent = tr('', onlyOthers ? 'Add another foreign server' : 'Add Another Server Instead');
  if (onlyOthers) {
    show('setupBtn', false); show('setupUnlockBtn', false); show('setupAddBtn', true); show('setupRelockBtn', false);
  } else if (!setupExists) {
    $('setupBtn').textContent = tr('', 'Apply Setup');
    show('setupBtn', true); show('setupUnlockBtn', false); show('setupAddBtn', false); show('setupRelockBtn', false);
  } else if (locked) {
    show('setupBtn', false); show('setupUnlockBtn', true); show('setupAddBtn', true); show('setupRelockBtn', false);
  } else {
    $('setupBtn').textContent = tr('', 'Apply Setup (Replace)');
    show('setupBtn', true); show('setupUnlockBtn', false); show('setupAddBtn', false); show('setupRelockBtn', true);
  }
}
$('setupUnlockBtn').onclick = () => { setupUnlocked = true; renderSetupLock(); };
$('setupRelockBtn').onclick = () => { setupUnlocked = false; renderSetupLock(); };
$('setupAddBtn').onclick = () => {
  const step = $('setupAddPeerStep');
  step.hidden = false;
  step.scrollIntoView({behavior: 'smooth', block: 'start'});
  setTimeout(() => $('pName').focus({preventScroll: true}), 400);
};
function renderBundleBox(bb, bundleStr) {
  if (!bb || !bundleStr) return;
  bb.innerHTML = `
    <div class="u-flex u-ai-c u-jc-sb u-gap-8 u-mb-8">
      <span class="u-fw-600 u-c-tx">${esc(tr('', 'Setup bundle for the foreign server'))}</span>
      <button type="button" class="hashem-btn hashem-btn-primary u-btn-30" data-copy-bundle>${esc(tr('', 'Copy Bundle'))}</button>
    </div>
    <div class="u-mono u-fs-12 u-bg-inset u-p-12x12 u-r-8 u-break u-c-info u-select-all u-bd-info" data-no-i18n>${esc(bundleStr)}</div>
    <div class="u-fs-12 u-c-mu u-mt-8">${esc(tr('', 'On the foreign server, open Setup, choose Foreign and paste this into the bundle box. It fills in everything else.'))}</div>
  `;
  bb.classList.remove('hidden');
  const btn = bb.querySelector('[data-copy-bundle]');
  btn.onclick = () => {
    (navigator.clipboard ? navigator.clipboard.writeText(bundleStr) : Promise.reject())
      .then(() => {
        btn.textContent = tr('', 'Copied');
        setTimeout(() => { btn.textContent = tr('', 'Copy Bundle'); }, 2000);
        toastOk(tr('', 'Bundle copied'), tr('', 'Paste it on the foreign server.'));
      })
      .catch(() => { prompt(tr('', 'Copy setup bundle:'), bundleStr); });
  };
}
function renderIranBundleBox(bundleStr) {
  window._currentIranBundle = bundleStr;
  renderBundleBox($('setupBundle'), bundleStr);
}

async function copyMainIranBundle() {
  try {
    let b = window._currentIranBundle;
    if (!b) {
      const d = await api('/api/setup');
      if (d && d.bundle) {
        b = d.bundle;
        window._currentIranBundle = b;
      }
    }
    if (!b) {
      toastWarn('No bundle found', 'Setup an Iran tunnel first');
      return;
    }
    await (navigator.clipboard ? navigator.clipboard.writeText(b) : Promise.reject());
    toastOk('Bundle Copied!', 'Paste on Foreign server');
  } catch(e) {
    if (window._currentIranBundle) prompt('Copy setup bundle:', window._currentIranBundle);
    else toastWarn('Copy failed', e.message);
  }
}

async function loadSetupDefaults() {
  try {
    const d = await api('/api/setup');
    setupDefaults = d;
    setupExists = !!d.exists;
    setupOthers = d.others || 0;
    window._currentIranBundle = d.bundle || '';
    setupUnlocked = false;
    if (d.bundle) {
      // Keep bundle cached for on-demand actions; do not auto-display box on initial view
    }
    if (!$('sLocalPub').value) $('sLocalPub').value = d.local_public || '';
    if (!$('fLocalPub').value) $('fLocalPub').value = d.local_public || '';
    if (!$('pLocalPub').value) $('pLocalPub').value = d.local_public || '';
    $('sLocalGre').value = '10.10.10.2'; $('sPeerGre').value = '10.10.10.1';
    $('fLocalGre').value = '10.10.10.1'; $('fPeerGre').value = '10.10.10.2';
    if (d.iran_gre) { $('sLocalGre').value = d.iran_gre; $('fPeerGre').value = d.iran_gre; }
    if (d.foreign_gre) { $('sPeerGre').value = d.foreign_gre; $('fLocalGre').value = d.foreign_gre; }
    if (!$('sFrpPort').value) $('sFrpPort').value = d.frp_port || 7000;
    if (!$('fFrpPort').value) $('fFrpPort').value = d.frp_port || 7000;
    const isForeignHost = d.role_guess && /foreign|frpc/.test(d.role_guess);
    setRole(isForeignHost ? 'foreign' : 'iran');
  } catch(e) { reportErr('setup', e); }
}
// Iran-only apply: token is auto-generated server-side. When a tunnel exists
// the form must be unlocked first (the lock IS the replace consent).
async function doSetup() {
  if ($('sRole').value === 'foreign') return;
  if ($('sEngine') && $('sEngine').value === 'bagher') { await bagherIranApplyClick(); return; }
  if ($('sEngine') && $('sEngine').value === 'g6fwd') { await g6SetupApply(); return; }
  if ($('sEngine') && /backhaul/.test($('sEngine').value) && !isProLicensed('backhaul')) { openBagherLicModal('backhaul'); return; }
  if (setupExists && !setupUnlocked) { toastWarn(tr('', 'The form is locked'), tr('', 'Unlock it to replace the tunnel.')); return; }
  const btn = $('setupBtn');
  btn.disabled = true;
  const oldTxt = btn.textContent;
  btn.innerHTML = '<span class="ent-spinner"></span> ' + esc(tr('', 'Applying…'));
  $('setupToken').classList.add('hidden');
  $('setupWarn').classList.add('hidden');
  try {
    const selTrans = $('sTransport') ? $('sTransport').value : 'tcp';
    const body = {
      role: 'iran',
      engine: $('sEngine') ? $('sEngine').value : 'frp',
      transport: selTrans,
      frp_transport: ($('sEngine') && $('sEngine').value === 'frp') ? selTrans : '',
      local_public: $('sLocalPub').value.trim(),
      remote_public: $('sRemotePub').value.trim(),
      name: $('sMainName') ? $('sMainName').value.trim() : '',
      local_gre: $('sLocalGre') ? $('sLocalGre').value.trim() : '',
      peer_gre: $('sPeerGre') ? $('sPeerGre').value.trim() : '',
      frp_port: parseInt($('sFrpPort').value, 10),
      token: '',
      ports: ($('sIranPorts') && !$('wrapIranPorts').classList.contains('hidden')) ? $('sIranPorts').value.trim() : '',
      accept_udp: !!($('sAcceptUdp') && $('sAcceptUdp').checked && !$('sAcceptUdp').disabled && !$('wrapIranUdp').classList.contains('hidden')),
      force: setupExists,
    };
    let r;
    try {
      r = await api('/api/setup', body);
    } catch(e) {
      const w = $('setupWarn');
      w.textContent = e.message;
      w.classList.remove('hidden');
      toastErr(tr('', 'Setup failed'), e.message);
      if (e.steps && e.steps.length) { $('setupOut').classList.remove('hidden'); $('setupOut').textContent = e.steps.join('\n'); }
      btn.disabled = false;
      btn.textContent = oldTxt;
      return;
    }
    const out = $('setupOut');
    out.classList.remove('hidden');
    out.textContent = (r.steps || []).join('\n');
    $('setupToken').classList.add('hidden');
    $('setupBundle').classList.add('hidden');
    if (r.bundle) {
      window._currentIranBundle = r.bundle;
      renderIranBundleBox(r.bundle);
    }
    if (r.token) {
      const t = $('setupToken');
      t.innerHTML = esc(tr('', 'Token, only for panels older than the bundle format:')) + ' <b data-no-i18n>' + esc(r.token) + '</b>';
      t.classList.remove('hidden');
    }
    toastOk(tr('', 'Setup done'), tr('', 'Copy the bundle to the foreign server.'));
    setupExists = true;
    setupUnlocked = false;
    refresh();
  } catch(e) {
    toastErr(tr('', 'Setup failed'), e.message);
    if (e.steps && e.steps.length) {
      const out = $('setupOut');
      out.classList.remove('hidden');
      out.textContent = e.steps.join('\n');
    }
  }
  btn.disabled = false;
  btn.textContent = oldTxt;
  renderSetupLock();
}
$('setupBtn').onclick = () => doSetup();

function updateTransportSelect(selId, eng) {
  const el = $(selId);
  if (!el) return;
  // a new engine family starts from its own default transport
  const fam = eng === 'frp' ? 'frp' : 'backhaul';
  const had = [...el.options].some(o => o.value === 'tcpmux') ? 'backhaul' : 'frp';
  const cur = had === fam ? el.value : '';
  if (eng === 'frp') {
    el.innerHTML = `
      <option value="tcp">TCP (Default)</option>
      <option value="kcp">KCP ARQ UDP (Anti-Loss)</option>
      <option value="quic">QUIC UDP Stream (High-Speed)</option>
      <option value="websocket">WebSocket (HTTP Upgrade)</option>
      <option value="wss">WSS TLS (Obfuscated)</option>
    `;
    if (['tcp', 'kcp', 'quic', 'websocket', 'wss'].includes(cur)) el.value = cur;
    else el.value = 'tcp';
  } else {
    el.innerHTML = `
      <option value="tcpmux">TCPMUX (Multi-stream TCP - Recommended)</option>
      <option value="wssmux">WSSMUX (WebSocket + TLS Obfuscation)</option>
      <option value="tcp">TCP (Plain TCP, can also forward UDP)</option>
      <option value="ws">WS (Plain WebSocket)</option>
      <option value="wsmux">WSMUX (Multiplexed WebSocket)</option>
      <option value="wss">WSS (TLS WebSocket)</option>
      <option value="udp">UDP (forwards UDP only)</option>
    `;
    if (['tcpmux', 'wssmux', 'tcp', 'ws', 'wsmux', 'wss', 'udp'].includes(cur)) el.value = cur;
    else el.value = 'tcpmux';
  }
}

// Setup engines: GRE + FRP, Backhaul (GRE underneath is a yes/no, not an engine
// of its own) and Bagher. sEngine keeps the API value: frp | gre-backhaul |
// backhaul | bagher.
let _bhGre = true;
function setIranEngine(eng) {
  if (eng === 'gre-backhaul') { _bhGre = true; eng = 'backhaul'; }
  const isBh = eng === 'backhaul', isBagher = eng === 'bagher', isG6 = eng === 'g6fwd';
  const api_eng = isBh ? (_bhGre ? 'gre-backhaul' : 'backhaul') : eng;
  if ($('sEngine')) $('sEngine').value = api_eng;
  if ($('engGreFrp')) $('engGreFrp').setAttribute('aria-pressed', eng === 'frp');
  if ($('engBh')) $('engBh').setAttribute('aria-pressed', isBh);
  if ($('engBagher')) $('engBagher').setAttribute('aria-pressed', isBagher);
  if ($('engG6')) $('engG6').setAttribute('aria-pressed', isG6);
  if ($('bhGreOn')) $('bhGreOn').setAttribute('aria-pressed', _bhGre);
  if ($('bhGreOff')) $('bhGreOff').setAttribute('aria-pressed', !_bhGre);
  if ($('bhGreWrap')) $('bhGreWrap').classList.toggle('hidden', !isBh);
  if ($('bhGreHint')) $('bhGreHint').textContent = _bhGre
    ? tr('', 'The foreign server uses GRE when it works and the public IP while GRE is blocked, then goes back to GRE by itself.')
    : tr('', 'No GRE interface at all: for servers where GRE (protocol 47) is blocked for good.');
  const noGre = api_eng === 'backhaul';
  if ($('bhFamWrap')) $('bhFamWrap').classList.toggle('hidden', !noGre);
  if (!noGre && _bhFam === 6) { _bhFam = 4; syncBhFam(); }
  if ($('iranFields')) $('iranFields').hidden = isBagher || isG6;
  if ($('bagherFields')) $('bagherFields').hidden = !isBagher;
  if ($('g6Fields')) $('g6Fields').hidden = !isG6;
  if ($('wrapLocalGre')) $('wrapLocalGre').classList.toggle('hidden', noGre);
  if ($('wrapPeerGre')) $('wrapPeerGre').classList.toggle('hidden', noGre);
  if ($('wrapTransport')) $('wrapTransport').classList.remove('hidden');
  if (!isBagher && !isG6) updateTransportSelect('sTransport', eng);
  if ($('wrapIranPorts')) $('wrapIranPorts').classList.toggle('hidden', eng === 'frp');
  syncIranUdp();
  if ($('qsLinkTxt')) $('qsLinkTxt').textContent = eng === 'frp' ? 'GRE ⇄ FRP' : isBagher ? 'SSH ⇄ Bagher' : isG6 ? 'IPv6 GRE ⇄ FRP' : (_bhGre ? 'GRE ⇄ Backhaul' : 'Backhaul');
  if ($('engHint')) {
    if (eng === 'frp') {
      $('engHint').textContent = tr('', 'High-stability Linux GRE kernel tunnel paired with FRP reverse proxy.');
    } else if (isBh) {
      $('engHint').textContent = tr('', 'Multiplexed Backhaul tunnel: one engine, with or without GRE under it.');
    } else if (isG6) {
      $('engHint').textContent = tr('', 'When IPv4 between the servers carries no data but IPv6 works: GRE runs between the public IPv6 addresses, with FRP and TLS inside it, so what crosses the border is always encrypted. Needs a Hashem Pro license.');
    } else {
      $('engHint').textContent = tr('', 'Stealth tunnel over an SSH connection pool. Needs a Hashem Pro license.');
    }
  }
  if ($('iranBoxHint')) $('iranBoxHint').textContent = isBagher
    ? tr('', 'The bundle carries the SSH key, the ports and the pool. Paste it in the foreign server\'s Setup.')
    : isG6 ? tr('', 'Both servers are checked before anything changes. A foreign server this panel already reaches over a tunnel comes up at once; for a new one, copy the bundle to its Setup. If anything fails, both sides are taken down again. The tunnels already here keep running.')
    : tr('', 'Token is auto-generated. After setup, copy the bundle below to the Foreign side — one paste fills everything there.');
  if (isBagher) bagherSetupSync();
  else if ($('bagherManual')) $('bagherManual').classList.add('hidden');
  if (isG6) { g6SetupSync(); if (!_g6) loadG6(); }
  else {
    if ($('g6SetupJob')) $('g6SetupJob').classList.add('hidden');
    // a link's bundle belongs to the IPv6 GRE engine only
    if ($('setupBundle') && /hg6_/.test($('setupBundle').textContent)) $('setupBundle').classList.add('hidden');
  }
  proSync();
  renderSetupLock();
}
// UDP in Setup: FRP always forwards it; Backhaul forwards it when asked (tcp
// inside the tunnel, the other transports with a second Backhaul on the udp
// transport); the udp transport carries UDP only. Bagher has its own box.
function syncIranUdp() {
  const eng = $('sEngine') ? $('sEngine').value : 'frp';
  const tr_ = $('sTransport') ? $('sTransport').value : '';
  const cb = $('sAcceptUdp'), wrap = $('wrapIranUdp'), hint = $('iranUdpHint');
  if (!cb || !wrap) return;
  const frp = eng === 'frp';
  wrap.classList.toggle('hidden', eng === 'bagher' || eng === 'g6fwd' || (!frp && tr_ === 'udp'));
  if (frp && !cb.disabled) cb.dataset.user = cb.checked ? '1' : '';
  if (!frp && cb.disabled) cb.checked = cb.dataset.user === '1';
  cb.disabled = frp;
  if (frp) cb.checked = true;
  if (hint) hint.textContent = frp ? tr('', 'FRP always forwards TCP and UDP on these ports.')
    : tr_ === 'tcp' ? tr('', 'UDP rides inside the tunnel.')
    : tr('', 'A second Backhaul with the udp transport carries UDP, on its own port (the first free one after this port; open it for TCP and UDP).');
}
if ($('sTransport')) $('sTransport').addEventListener('change', syncIranUdp);
if ($('sshfwdUdp')) $('sshfwdUdp').addEventListener('change', e => { e.target.dataset.touched = '1'; });
if ($('engGreFrp')) $('engGreFrp').onclick = () => setIranEngine('frp');
if ($('engBh')) $('engBh').onclick = () => setIranEngine('backhaul');
if ($('engBagher')) $('engBagher').onclick = () => setIranEngine('bagher');
if ($('engG6')) $('engG6').onclick = () => setIranEngine('g6fwd');
// Backhaul without GRE connects the servers over IPv4 or IPv6 (GRE needs IPv4).
let _bhFam = 4;
function syncBhFam() {
  const six = _bhFam === 6, d = setupDefaults || {};
  if ($('bhFam4')) $('bhFam4').setAttribute('aria-pressed', !six);
  if ($('bhFam6')) $('bhFam6').setAttribute('aria-pressed', six);
  for (const id of ['sLocalPub', 'sRemotePub']) if ($(id)) $(id).setAttribute('inputmode', six ? 'text' : 'decimal');
  if ($('sRemotePub')) $('sRemotePub').placeholder = six ? 'e.g. 2001:db8::10' : 'e.g. 203.0.113.10';
  const cur = $('sLocalPub') ? $('sLocalPub').value.trim() : '';
  if ($('sLocalPub') && (!cur || (six ? isIPv4(cur) : isIPv6(cur)))) $('sLocalPub').value = (six ? d.local_public6 : d.local_public) || '';
  if ($('bhFamHint')) $('bhFamHint').textContent = !six ? ''
    : d.local_public6 ? tr('', 'The foreign server dials the IPv6 address of this server. Both servers need a public IPv6 address.')
    : tr('', 'No public IPv6 address was found on this server: enter it by hand, or connect over IPv4.');
}
if ($('bhFam4')) $('bhFam4').onclick = () => { _bhFam = 4; syncBhFam(); };
if ($('bhFam6')) $('bhFam6').onclick = () => { _bhFam = 6; syncBhFam(); };
if ($('bhGreOn')) $('bhGreOn').onclick = () => { _bhGre = true; setIranEngine('backhaul'); };
if ($('bhGreOff')) $('bhGreOff').onclick = () => { _bhGre = false; setIranEngine('backhaul'); };
if ($('bagherLicOpenBtn')) $('bagherLicOpenBtn').onclick = () => openBagherLicModal();
if ($('bhLicOpenBtn')) $('bhLicOpenBtn').onclick = () => openBagherLicModal('backhaul');

// Bagher in Setup: license note, saved values, headless-foreign commands.
function bagherSetupSync() {
  const d = _sshfwdData || {};
  const lic = isBagherLicensed();
  if ($('engBagherPro')) $('engBagherPro').classList.toggle('hidden', lic);
  if ($('bagherLicWarn')) $('bagherLicWarn').classList.toggle('hidden', lic);
  proSync();
  const fill = (id, v) => { const el = $(id); if (el && !el.value && v) el.value = v; };
  fill('sshfwdRemoteHost', d.remote_host);
  fill('sshfwdPorts', Array.isArray(d.ports) ? d.ports.join(', ') : '');
  fill('sshfwdRemotePort', d.remote_ssh_port > 0 ? d.remote_ssh_port : '');
  fill('sshfwdRemoteUser', d.remote_user);
  fill('sshfwdFRPPort', d.frp_bind_port > 0 ? d.frp_bind_port : '');
  fill('sshfwdPoolCount', d.pool_count > 0 ? d.pool_count : '');
  const u = $('sshfwdUdp');
  if (u && !u.dataset.touched) u.checked = !!d.udp;
  if ($('sshfwdForeignCmd')) $('sshfwdForeignCmd').value = d.foreign_setup_cmd || '';
  if ($('sshfwdAuthLine')) $('sshfwdAuthLine').value = d.auth_line || '';
  const iranBagher = $('sEngine') && $('sEngine').value === 'bagher' && $('sRole').value !== 'foreign';
  if ($('bagherManual')) $('bagherManual').classList.toggle('hidden', !(iranBagher && bagherActive() && (d.foreign_setup_cmd || d.auth_line)));
}
function bagherActive() {
  const d = _sshfwdData || {};
  return !!(d.is_active || d.enabled);
}
// Old links and the Benchmark tab land here: Setup with Bagher picked.
function openBagherSetup(host) {
  goTab('setup');
  setRole('iran');
  setIranEngine('bagher');
  if (host && $('sshfwdRemoteHost')) $('sshfwdRemoteHost').value = host;
}

if ($('pEngine')) {
  $('pEngine').addEventListener('change', () => {
    const v = $('pEngine').value;
    if (v === 'g6fwd') { g6FromAddCard(); return; }
    const isBh = v === 'backhaul';
    if ($('wrapPeerTransport')) $('wrapPeerTransport').classList.remove('hidden');
    updateTransportSelect('pTransport', v);
    if ($('wrapPeerLocalGre')) $('wrapPeerLocalGre').classList.toggle('hidden', isBh);
    if ($('wrapPeerPeerGre')) $('wrapPeerPeerGre').classList.toggle('hidden', isBh);
    syncPeerUdp();
  });
}

// g6FromAddCard: an IPv6 GRE + FRP link is made with Setup's own form (it
// stands next to the tunnels, never replaces one): open it there, with what
// was already typed in the card.
function g6FromAddCard() {
  $('pEngine').value = 'frp';
  $('pEngine').dispatchEvent(new Event('change'));
  setRole('iran');
  setIranEngine('g6fwd');
  if ($('pName').value.trim() && !$('g6Name').value) $('g6Name').value = $('pName').value.trim();
  if ($('pPorts').value.trim() && !$('g6Ports').value) $('g6Ports').value = $('pPorts').value.trim();
  const f = $('g6Fields');
  if (f && f.scrollIntoView) f.scrollIntoView({behavior: 'smooth', block: 'center'});
  setTimeout(() => $(($('g6Ports').value ? 'g6Name' : 'g6Ports')).focus({preventScroll: true}), 400);
}

// Add-peer UDP: Backhaul peers only (FRP always forwards it; udp carries UDP only).
function syncPeerUdp() {
  const v = $('pEngine') ? $('pEngine').value : 'frp';
  const t = $('pTransport') ? $('pTransport').value : '';
  if ($('wrapPeerUdp')) $('wrapPeerUdp').classList.toggle('hidden', v === 'frp' || t === 'udp');
}
if ($('pTransport')) $('pTransport').addEventListener('change', syncPeerUdp);

// Foreign join: bundle-first UX supporting hsh1_, bh1_, and gh1_ bundles.
function parseBundleClient(s) {
  s = (s || '').trim();
  const v4 = isIPv4;
  if (s.startsWith('bh1_')) {
    const parts = s.slice(4).split('_');
    if (parts.length < 4 || parts.length > 5) return {error: 'bh1 bundle must have 4 or 5 parts'};
    const [iranPub, portS, transport, token] = parts;
    if (!isIP(iranPub)) return {error: 'bad Iran public IP in bundle'};
    const port = parseInt(portS, 10);
    if (!/^\d+$/.test(portS) || port < 1 || port > 65535) return {error: 'bad port in bundle'};
    if (!token || token.length > 128) return {error: 'bad token in bundle'};
    const rawPorts = (parts[4] || '').trim();
    return {engine: 'backhaul', iranPub, port, transport: (transport || 'tcpmux').replace(/\+udp\d*$/, ''), udp: /\+udp\d*$/.test(transport), token, rawPorts, ports: rawPorts ? rawPorts.split(',') : []};
  }
  if (s.startsWith('gh1_')) {
    const parts = s.slice(4).split('_');
    if (parts.length < 6 || parts.length > 7) return {error: 'gh1 bundle must have 6 or 7 parts'};
    const [iranPub, portS, iranGre, foreignGre, transport, token] = parts;
    if (!v4(iranPub)) return {error: 'bad Iran public IP in bundle'};
    const port = parseInt(portS, 10);
    if (!/^\d+$/.test(portS) || port < 1 || port > 65535) return {error: 'bad port in bundle'};
    if (!v4(iranGre)) return {error: 'bad Iran GRE IP in bundle'};
    if (!v4(foreignGre)) return {error: 'bad foreign GRE IP in bundle'};
    if (!token || token.length > 128) return {error: 'bad token in bundle'};
    const rawPorts = (parts[6] || '').trim();
    return {engine: 'gre-backhaul', iranPub, port, iranGre, foreignGre, transport: (transport || 'tcpmux').replace(/\+udp\d*$/, ''), udp: /\+udp\d*$/.test(transport), token, rawPorts, ports: rawPorts ? rawPorts.split(',') : []};
  }
  if (s.startsWith('hsh1_')) {
    const parts = s.slice(5).split('_');
    if (parts.length < 5 || parts.length > 8) return {error: 'bundle must have 5 to 8 underscore parts'};
    const [iranPub, portS, iranGre, foreignGre, token] = parts;
    if (!v4(iranPub)) return {error: 'bad Iran public IP in bundle'};
    const port = parseInt(portS, 10);
    if (!/^\d+$/.test(portS) || port < 1 || port > 65535) return {error: 'bad control port in bundle'};
    if (!v4(iranGre)) return {error: 'bad Iran GRE IP in bundle'};
    if (!v4(foreignGre)) return {error: 'bad foreign GRE IP in bundle'};
    if (!token || token.length > 128) return {error: 'bad token in bundle'};
    let ports = [];
    let fouPorts = [];
    let transport = 'tcp';
    for (let i = 5; i < parts.length; i++) {
      const p = parts[i];
      if (!p) continue;
      if (p.startsWith('tr-')) {
        transport = p.slice(3);
      } else if (p.startsWith('fou')) {
        const fps = p.slice(3).split('-').map(x => parseInt(x.trim(), 10)).filter(x => x >= 1 && x <= 65535);
        if (fps.length) fouPorts = fps;
      } else {
        const parsed = p.split(/[-,]/).map(x => parseInt(x.trim(), 10)).filter(x => x >= 1 && x <= 65535);
        if (parsed.length) ports = parsed;
      }
    }
    return {engine: 'frp', iranPub, port, iranGre, foreignGre, token, ports, fouPorts, transport};
  }
  return null;
}

// Pasting a bundle auto-fills ports + advanced fields. The bundle decides the
// engine and the FRP transport (the server applies them over the form), so the
// form shows them and hides options the engine does not use.
const JOIN_ENGINE = LS_ENGINE;
const isBagherBundle = s => /^BAGHER:/i.test(s || '');
function joinBundleSync() {
  const w = $('joinWarn'), info = $('joinBundleInfo'), sel = $('jFRPTransport');
  const raw = $('jToken').value.trim();
  const isBundle = raw.startsWith('hsh1_') || raw.startsWith('bh1_') || raw.startsWith('gh1_');
  w.classList.add('hidden');
  info.hidden = true;
  sel.disabled = false;
  $('joinFrpOpts').hidden = false;
  $('jPortsWrap').hidden = false;
  $('joinDialWrap').classList.add('hidden');
  if (isG6Bundle(raw)) {
    // the IPv6 GRE Forward bundle carries the link: nothing to fill in
    $('joinFrpOpts').hidden = true;
    $('jPortsWrap').hidden = true;
    info.textContent = tr('', 'IPv6 GRE Forward bundle: it carries the link and its ports. Connect brings this side up next to the tunnels already here (nothing is replaced) and tells the Iran server, which checks the link and confirms it.') +
      (isProLicensed('g6fwd') ? '' : ' ' + tr('', 'This server needs a Hashem Pro license for IPv6 GRE Forward.'));
    info.hidden = false;
    return;
  }
  if (isBagherBundle(raw)) {
    // the Bagher bundle carries the ports, keys and pool: nothing to fill in
    $('joinFrpOpts').hidden = true;
    $('jPortsWrap').hidden = true;
    info.textContent = tr('', 'Bagher bundle: it carries the ports and keys. Connect starts the foreign side of the tunnel.') +
      (isBagherLicensed() ? '' : ' ' + tr('', 'This server needs a Hashem Pro license for Bagher.'));
    info.hidden = false;
    return;
  }
  if (!isBundle) return;
  const b = parseBundleClient(raw);
  if (!b || b.error) {
    w.textContent = tr('', b ? b.error : 'bad bundle') + '. ' + tr('', 'Check the paste, or use a legacy token and the manual fields.');
    w.classList.remove('hidden');
    return;
  }
  const forceSet = (id, v) => { const el = $(id); if (el) el.value = v; };
  forceSet('jPorts', b.rawPorts || (b.ports.length ? b.ports.join(', ') : ''));
  forceSet('fRemotePub', b.iranPub);
  forceSet('fFrpPort', String(b.port));
  if (b.engine !== 'backhaul') { forceSet('fLocalGre', b.foreignGre); forceSet('fPeerGre', b.iranGre); }
  if (b.engine === 'frp') {
    if ([...sel.options].some(o => o.value === b.transport)) sel.value = b.transport;
    sel.disabled = true;
  }
  $('joinFrpOpts').hidden = b.engine !== 'frp';
  $('joinDialWrap').classList.toggle('hidden', b.engine === 'backhaul');
  let msg = docTpl('{0} bundle: Iran server {1}, port {2}, transport {3}.', [JOIN_ENGINE[b.engine] || b.engine, b.iranPub, b.port, b.transport]);
  if (b.udp) msg += ' ' + tr('', 'UDP is forwarded too.');
  if (!b.ports.length) msg += ' ' + tr('', 'It has no ports: enter the reverse ports above.');
  info.textContent = msg;
  info.hidden = false;
}
$('jToken').addEventListener('input', joinBundleSync);

$('joinBtn').onclick = async () => {
  const b = $('joinBtn');
  b.disabled = true;
  const oldTxt = b.textContent;
  $('joinWarn').classList.add('hidden');
  if (isG6Bundle($('jToken').value.trim())) {
    b.innerHTML = '<span class="ent-spinner"></span> ' + esc(tr('', 'Connecting…'));
    await g6ForeignImport($('jToken').value.trim());
    b.disabled = false;
    b.textContent = oldTxt;
    return;
  }
  if (isBagherBundle($('jToken').value.trim())) {
    b.innerHTML = '<span class="ent-spinner"></span> ' + esc(tr('', 'Connecting…'));
    await bagherForeignConnectClick($('jToken').value.trim());
    b.disabled = false;
    b.textContent = oldTxt;
    return;
  }
  if (/^(bh1_|gh1_)/.test($('jToken').value.trim()) && !isProLicensed('backhaul')) {
    openBagherLicModal('backhaul');
    b.disabled = false;
    return;
  }
  // A join replaces whatever tunnel this server has: ask first.
  if (setupExists && !await entConfirm(tr('', 'Replace This Tunnel?'), tr('', 'This server already has a tunnel. Connecting replaces it, and anything it carries now stops.'), tr('', 'Replace and Connect'))) {
    b.disabled = false;
    return;
  }
  b.innerHTML = '<span class="ent-spinner"></span> ' + esc(tr('', 'Connecting…'));
  try {
    const st = await api('/api/status').then(s => s.local || {}).catch(() => ({}));
    const d = await api('/api/setup').catch(() => ({}));
    const rawToken = $('jToken').value.trim();
    let token = rawToken, bundle = null;
    const isBundle = rawToken.startsWith('hsh1_') || rawToken.startsWith('bh1_') || rawToken.startsWith('gh1_');
    if (isBundle) {
      bundle = parseBundleClient(rawToken);
      if (!bundle || bundle.error) {
        const w = $('joinWarn');
        w.textContent = tr('', bundle ? bundle.error : 'bad bundle') + '. ' + tr('', 'Check the paste, or use a legacy token and the manual fields.');
        w.classList.remove('hidden');
        b.disabled = false; b.textContent = oldTxt; return;
      }
      token = bundle.token;
      if (!$('jPorts').value.trim() && bundle.ports.length) {
        $('jPorts').value = bundle.rawPorts || bundle.ports.join(', ');
      }
    }
    const ports = $('jPorts').value.trim() || compactPorts(tunnelPortEntries(st)).join(', ');
    if (!token) {
      const w = $('joinWarn');
      w.textContent = tr('', 'Paste the bundle from the Iran server first: its Setup tab after Apply Setup, or Copy Bundle on its Tunnel tab.');
      w.classList.remove('hidden');
      b.disabled = false; b.textContent = oldTxt; return;
    }
    const m = (st.gre || {});
    const adv = id => { const el = $(id); return el ? el.value.trim() : ''; };
    const ppVal = $('jProxyProtocol') && $('jProxyProtocol').checked ? 'v2' : 'off';
    const frpTransVal = $('jFRPTransport') ? $('jFRPTransport').value : 'tcp';
    const encVal = $('jEncryption') && $('jEncryption').checked;
    const compVal = $('jCompression') && $('jCompression').checked;
    const body = bundle ? {
      role: 'foreign',
      engine: bundle.engine || 'frp',
      transport: bundle.transport || 'tcpmux',
      frp_transport: frpTransVal,
      use_encryption: encVal,
      use_compression: compVal,
      proxy_protocol: ppVal,
      local_public: adv('fLocalPub') || m.local || d.local_public || '',
      remote_public: bundle.iranPub || m.peer_ip || '',
      local_gre: bundle.foreignGre || (m.inner || '').split('/')[0] || '',
      peer_gre: bundle.iranGre || '',
      frp_port: bundle.port,
      token: rawToken,
      dial: bundle.engine === 'backhaul' ? '' : ($('jDial') ? $('jDial').value : 'auto'),
      accept_udp: !!bundle.udp,
      name: $('jName') ? $('jName').value.trim() : '',
      ports, force: true,
    } : {
      role: 'foreign',
      frp_transport: frpTransVal,
      use_encryption: encVal,
      use_compression: compVal,
      proxy_protocol: ppVal,
      local_public: m.local || adv('fLocalPub') || d.local_public || '',
      remote_public: m.peer_ip || adv('fRemotePub') || $('sRemotePub').value.trim(),
      local_gre: (m.inner || '').split('/')[0] || adv('fLocalGre') || $('sLocalGre').value.trim(),
      peer_gre: peerInnerHint(st) || adv('fPeerGre') || $('sPeerGre').value.trim(),
      frp_port: st.frp_port || parseInt(adv('fFrpPort') || $('sFrpPort').value, 10) || 7000,
      name: $('jName') ? $('jName').value.trim() : '',
      token, ports, force: true,
    };
    if (!body.ports) {
      const w = $('joinWarn');
      const bundleNoPorts = bundle && bundle.ports.length === 0;
      w.textContent = bundleNoPorts
        ? tr('', 'This bundle has no ports. Enter the reverse ports (for example 443, 2083) above.')
        : tr('', 'Enter the reverse ports, for example 443, 2083.');
      w.classList.remove('hidden');
      b.disabled = false; b.textContent = oldTxt; return;
    }
    const r = await api('/api/setup', body);
    const out = $('joinOut');
    out.classList.remove('hidden');
    out.textContent = (r.steps || []).join('\n');
    toastOk(tr('', 'Connected to the Iran server'));
    refresh(); loadSetupDefaults();
  } catch(e) {
    const w = $('joinWarn');
    w.textContent = e.message;
    w.classList.remove('hidden');
    if (e.steps && e.steps.length) {
      const out = $('joinOut');
      out.classList.remove('hidden');
      out.textContent = e.steps.join('\n');
    }
  }
  b.disabled = false;
  b.textContent = oldTxt;
};
// best-effort Iran-side inner IP hint: known default, else peer GRE +/-1 guess
function peerInnerHint(st) {
  if (st && st.gre_peer) return st.gre_peer;
  return '';
}

function doLogin() {
  return (async () => {
    try {
      await api('/api/login', {username: $('u').value, password: $('p').value, code: $('totpCode').value.trim()});
      $('p').value = ''; $('totpCode').value = ''; $('codeField').classList.add('hidden'); $('loginErr').textContent = '';
      showApp(); refresh(); loadSetupDefaults(); loadVersion(); accessRefresh(); termFlagRefresh(); tlsRefresh(); twofaRefresh(); idleRefresh(); termAllowRefresh(); alertsRefresh(); tgbRefresh(); metricsRefresh(); histRefresh(); advisorRefresh();
      nodePickLoad(); // a node chosen before the login reopens
      migrateBannerLoad();
    } catch(e) {
      if (e.code === 'E-AUTH-09') { $('codeField').classList.remove('hidden'); $('totpCode').focus(); }
      $('loginErr').textContent = e.message;
    }
  })();
}
$('loginForm').addEventListener('submit', e => { e.preventDefault(); doLogin(); });
$('u').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); $('p').focus(); } });
$('toggle').addEventListener('click', () => {
  const i = $('p'), t = $('toggle'), e = $('eye');
  const show = i.type === 'password';
  i.type = show ? 'text' : 'password';
  t.setAttribute('aria-pressed', show); t.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
  e.innerHTML = show
    ? '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/><path d="M3 3l18 18"/>'
    : '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>';
  i.focus();
});
// kinetic grid background (same as Hashem login)
(function(){
  const CELL_SIZE = 55, INFLUENCE_RADIUS = 260, MAX_WARP = 24;
  const INFLUENCE_RADIUS_SQ = INFLUENCE_RADIUS * INFLUENCE_RADIUS;
  const DOT_SPACING = 28, LERP_SPEED = 0.08;
  const LINE_BASE = { r: 255, g: 255, b: 255, a: 0.08 }; // set per theme in renderStaticBg
  const still = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  let bgTheme = '', drawnTheme = '';
  const NODE_BASE_RADIUS = 1.8, NODE_ACTIVE_RADIUS = 3.2;
  const lerpN = (a,b,t) => a + (b - a) * t;
  const lerpColor = (base,active,t) => {
    const r = Math.round(lerpN(base.r,active.r,t)), g = Math.round(lerpN(base.g,active.g,t)),
          b = Math.round(lerpN(base.b,active.b,t)), a = lerpN(base.a,active.a,t);
    return 'rgba('+r+','+g+','+b+','+a.toFixed(3)+')';
  };
  const canvas = document.getElementById('kineticGrid');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  let W = 0, H = 0, mouse = {x:-9999,y:-9999}, targetMouse = {x:-9999,y:-9999}, ripples = [];
  const theme = { bg:'#09090b', lineActive:{r:56,g:189,b:248,a:0.9},
    nodeActive:{r:56,g:189,b:248,a:1.0}, glow:'56,189,248', ripple:'56,189,248' };

  // Offscreen canvas cache for static background dot grid
  const bgCanvas = document.createElement('canvas');
  const bgCtx = bgCanvas.getContext('2d');
  function renderStaticBg() {
    // Follow the panel theme: the login page was dark even in the light theme.
    const light = document.body.dataset.t === 'light';
    bgTheme = document.body.dataset.t || '';
    drawnTheme = ''; // resize or theme change: draw the still frame again
    Object.assign(LINE_BASE, light ? { r: 0, g: 0, b: 0, a: 0.07 } : { r: 255, g: 255, b: 255, a: 0.08 });
    bgCanvas.width = W;
    bgCanvas.height = H;
    bgCtx.fillStyle = getComputedStyle(document.body).getPropertyValue('--bg').trim() || theme.bg;
    bgCtx.fillRect(0, 0, W, H);
    bgCtx.fillStyle = light ? 'rgba(0,0,0,0.06)' : 'rgba(255,255,255,0.05)';
    for (let x = DOT_SPACING/2; x < W; x += DOT_SPACING) {
      for (let y = DOT_SPACING/2; y < H; y += DOT_SPACING) {
        bgCtx.beginPath();
        bgCtx.arc(x, y, 0.7, 0, Math.PI * 2);
        bgCtx.fill();
      }
    }
  }

  // Pre-allocated reusable grid point and proximity buffers
  let cols = 0, rows = 0, cellW = 0, cellH = 0;
  let pts = [], prox = [];
  function allocateBuffers() {
    cols = Math.max(2, Math.ceil(W / CELL_SIZE)) + 1;
    rows = Math.max(2, Math.ceil(H / CELL_SIZE)) + 1;
    cellW = W / (cols - 1);
    cellH = H / (rows - 1);
    pts = new Array(rows);
    prox = new Array(rows);
    for (let r = 0; r < rows; r++) {
      pts[r] = new Array(cols);
      prox[r] = new Float32Array(cols);
      for (let c = 0; c < cols; c++) {
        pts[r][c] = { x: 0, y: 0 };
      }
    }
  }

  function setSize(){
    W = innerWidth; H = innerHeight;
    canvas.width = W; canvas.height = H;
    renderStaticBg();
    allocateBuffers();
    if (mouse.x === -9999) { mouse = {x:W/2,y:H/2}; targetMouse = {x:W/2,y:H/2}; }
  }
  function loginVisible() { return !document.hidden && $('login') && !$('login').classList.contains('hidden'); }
  addEventListener('resize', setSize); setSize();
  addEventListener('mousemove', e => { if (loginVisible()) { targetMouse.x = e.clientX; targetMouse.y = e.clientY; } });
  addEventListener('click', e => { if (!still && loginVisible()) ripples.push({x:e.clientX,y:e.clientY,radius:0,opacity:1,born:performance.now()}); });

  function updateWarpedPoint(gx, gy, col, row, targetPt, rowIdx, colIdx){
    const edgeMargin = 1.5;
    const colPin = Math.min(col/edgeMargin,(cols-1-col)/edgeMargin,1);
    const rowPin = Math.min(row/edgeMargin,(rows-1-row)/edgeMargin,1);
    const pinFactor = colPin*colPin*rowPin*rowPin;

    const dx = gx - mouse.x, dy = gy - mouse.y;
    const distSq = dx * dx + dy * dy;
    let proximity = 0, mx = 0, my = 0;

    if (distSq < INFLUENCE_RADIUS_SQ && distSq > 0 && pinFactor > 0){
      const dist = Math.sqrt(distSq);
      const t = dist / INFLUENCE_RADIUS;
      proximity = (1 - t) * pinFactor;
      const eased = t < 0.01 ? 0 : (1 - t) * (1 - t) * Math.min(1, dist / 60);
      const warpAmt = eased * MAX_WARP * pinFactor;
      const invDist = 1 / dist;
      mx = -dx * invDist * warpAmt;
      my = -dy * invDist * warpAmt;
    }

    let rx = 0, ry = 0;
    const waveWidth = 55;
    for (let i = 0; i < ripples.length; i++){
      const r = ripples[i];
      const rdx = gx - r.x, rdy = gy - r.y;
      const rdistSq = rdx * rdx + rdy * rdy;
      const minR = Math.max(0, r.radius - waveWidth);
      const maxR = r.radius + waveWidth;
      if (rdistSq >= minR * minR && rdistSq <= maxR * maxR) {
        const rdist = Math.sqrt(rdistSq);
        const diff = rdist - r.radius;
        if (Math.abs(diff) < waveWidth){
          const strength = (1 - Math.abs(diff) / waveWidth) * r.opacity * 18 * pinFactor;
          const invRDist = rdist > 0 ? 1 / rdist : 0;
          const sign = diff < 0 ? 1 : -1;
          rx += rdx * invRDist * strength * sign;
          ry += rdy * invRDist * strength * sign;
        }
      }
    }

    targetPt.x = gx + mx + rx;
    targetPt.y = gy + my + ry;
    prox[rowIdx][colIdx] = proximity;
  }

  function draw(now){
    ctx.drawImage(bgCanvas, 0, 0);

    for (let i = ripples.length-1; i >= 0; i--){
      const r = ripples[i], age = (now-r.born)/1000;
      r.radius = Math.max(0,age*400); r.opacity = Math.max(0,1-age*1.2);
      if (r.opacity <= 0) {
        ripples[i] = ripples[ripples.length - 1];
        ripples.pop();
      }
    }

    for (let row = 0; row < rows; row++){
      for (let col = 0; col < cols; col++){
        updateWarpedPoint(col*cellW, row*cellH, col, row, pts[row][col], row, col);
      }
    }

    const drawSeg = (p1,p2,pr1,pr2) => {
      const avg = (pr1+pr2)/2, t = avg*avg*(3-2*avg);
      ctx.beginPath(); ctx.moveTo(p1.x,p1.y); ctx.lineTo(p2.x,p2.y);
      ctx.strokeStyle = lerpColor(LINE_BASE,theme.lineActive,t);
      ctx.lineWidth = lerpN(0.8,1.5,t); ctx.stroke();
    };
    ctx.lineCap = 'butt';
    for (let row = 0; row < rows; row++)
      for (let col = 0; col < cols-1; col++) drawSeg(pts[row][col],pts[row][col+1],prox[row][col],prox[row][col+1]);
    for (let col = 0; col < cols; col++)
      for (let row = 0; row < rows-1; row++) drawSeg(pts[row][col],pts[row+1][col],prox[row][col],prox[row+1][col]);
    for (let row = 0; row < rows; row++)
      for (let col = 0; col < cols; col++){
        const p = pts[row][col], pr = prox[row][col], t = pr*pr*(3-2*pr);
        const r = lerpN(NODE_BASE_RADIUS,NODE_ACTIVE_RADIUS,t);
        if (t > 0.3){
          const glowR = r+lerpN(0,6,(t-0.3)/0.7);
          const grd = ctx.createRadialGradient(p.x,p.y,r*0.5,p.x,p.y,glowR);
          grd.addColorStop(0,'rgba('+theme.glow+','+(t*0.3).toFixed(3)+')');
          grd.addColorStop(1,'rgba('+theme.glow+',0)');
          ctx.beginPath(); ctx.arc(p.x,p.y,glowR,0,Math.PI*2);
          ctx.fillStyle = grd; ctx.fill();
        }
        ctx.beginPath(); ctx.arc(p.x,p.y,r,0,Math.PI*2);
        ctx.fillStyle = lerpColor({r:255,g:255,b:255,a:0.2},theme.nodeActive,t); ctx.fill();
      }
    for (let i = 0; i < ripples.length; i++){
      const r = ripples[i];
      ctx.beginPath(); ctx.arc(r.x,r.y,Math.max(0,r.radius),0,Math.PI*2);
      ctx.strokeStyle = 'rgba('+theme.ripple+','+(r.opacity*0.28).toFixed(3)+')';
      ctx.lineWidth = 1.5; ctx.stroke();
    }
  }

  let rafId = 0;
  function animate(now){
    rafId = 0;
    if (!loginVisible()) {
      ripples.length = 0;
      return;
    }
    if (bgTheme !== (document.body.dataset.t || '')) renderStaticBg();
    // Reduced motion: one still frame per theme, no warp toward the pointer.
    if (still && drawnTheme === bgTheme) return;
    if (!still) {
      mouse.x = lerpN(mouse.x,targetMouse.x,LERP_SPEED);
      mouse.y = lerpN(mouse.y,targetMouse.y,LERP_SPEED);
    }
    draw(now);
    drawnTheme = bgTheme;
    if (!still) rafId = requestAnimationFrame(animate);
  }
  function kick() {
    if (!rafId && loginVisible()) rafId = requestAnimationFrame(animate);
  }
  window._loginBgKick = kick;
  document.addEventListener('visibilitychange', kick);
  const loginEl = $('login');
  if (loginEl && typeof MutationObserver === 'function') {
    new MutationObserver(kick).observe(loginEl, { attributes: true, attributeFilter: ['class'] });
  }
  kick();
})();
$('logoutBtn').onclick = async () => { try { await api('/api/logout', {}); } catch(e){ /* logout best-effort: always fall through to login screen */ } showLogin(); };
$('refreshBtn').onclick = async () => {
  const b = $('refreshBtn');
  b.classList.add('spin');
  try { await refresh(); } finally { b.classList.remove('spin'); }
};
$('removeTunnelBtn').onclick = async () => {
  if (!await entConfirm(tr('', 'Remove Tunnel?'),
    tr('', 'The tunnel on this server is deleted: its GRE interface, tunnel service and their configs. The other server keeps its side until you remove it there. The panel stays.'), tr('', 'Remove Tunnel'))) return;
  const b = $('removeTunnelBtn');
  b.disabled = true;
  try {
    const r = await api('/api/action', {action: 'remove-tunnel'});
    showActOut(tr('', 'Remove Tunnel'), r.output || 'tunnel removed');
    toastOk(tr('', 'Tunnel removed'));
    refresh();
    loadSetupDefaults();
  } catch(e) { toastErr('tunnel remove failed', e.message); }
  b.disabled = false;
};
$('optimizeBtn').onclick = () => runNetOptimize($('optimizeBtn'));
$('restoreBtn').onclick = () => runNetRestore($('restoreBtn'));
if ($('actOutClose')) $('actOutClose').onclick = () => $('actOutWrap').classList.add('hidden');
let logSvc = 'frps', logTimer = null, logRaw = '', logFindings = [];
function logLevelMatch(line, lvl) {
  if (!lvl) return true;
  const l = line.toLowerCase();
  if (lvl === 'error') return /error|fail|refus|denied|panic|fatal/.test(l);
  if (lvl === 'warn') return /warn|error|fail|refus|denied|retry|timeout/.test(l);
  if (lvl === 'login') return /login|auth|sess|password|unauthor/.test(l);
  return true;
}
function paintLogs() {
  const q = ($('logSearch').value || '').toLowerCase();
  const lvl = $('logLevel').value;
  const lines = logRaw.split('\n').filter(ln => (!q || ln.toLowerCase().includes(q)) && logLevelMatch(ln, lvl));
  if (lines.length) $('logs').textContent = lines.join('\n');
  else $('logs').innerHTML = stateEmpty({ title: tr('empty_logs_title', 'No log lines'), msg: tr('empty_logs_msg', 'Nothing to show for this service yet.'), actionKey: 'logs', compact: true });
  $('logMeta').textContent = logRaw ? `${logRaw.split('\n').length} lines from ${logSvc} · showing ${lines.length}` : '—';
  const box = $('logFindings');
  if (!logFindings.length) { box.innerHTML = '<div class="qs-hint">\u2713 no known error signatures in these lines.</div>'; }
  else box.innerHTML = logFindings.map(f =>
    `<div class="u-bd-er u-tint-er u-r-10 u-p-12x12">` +
    `<div class="u-flex u-gap-8 u-ai-c u-wrap"><span class="badge err"><span class="dot u-bg-er"></span>${esc(f.code)}${f.count > 1 ? ' ×' + f.count : ''}</span>` +
    `<b>${esc(f.msg)}</b></div>` +
    (f.hint ? `<div class="qs-hint u-mt-4">\u21AA ${esc(f.hint)}</div>` : '') +
    (f.line ? `<div class="qs-hint u-mt-4 u-mono">“${esc(f.line)}”</div>` : '') +
    `</div>`).join('');
}
async function loadErrors() {
  try {
    const j = await api('/api/errors?n=50');
    const evs = j.events || [];
    const ec = $('errCount'); if (ec) ec.textContent = evs.length ? evs.length + ' recorded' : '';
    $('errList').innerHTML = evs.length ? '<div class="ent-tbl-wrap" tabindex="0"><table class="ent-tbl ent-stack"><thead><tr><th data-sort="0" tabindex="0" aria-sort="none">Code</th><th data-sort="1" tabindex="0" aria-sort="none">Time · Endpoint</th><th data-sort="2" tabindex="0" aria-sort="none">Detail</th></tr></thead><tbody>'
      + evs.slice().reverse().map(e =>
      `<tr><td data-label="Code"><span class="badge err"><span class="dot"></span>${esc(e.code)}</span></td>` +
      `<td data-label="Time" class="mono u-ws-normal">${esc(e.time || '')}<br>${esc(e.endpoint || '')}</td>` +
      `<td data-label="Detail" class="u-ws-normal">${esc(e.detail || '')}</td></tr>`).join('') + '</tbody></table></div>'
      : stateEmpty({ title: tr('empty_errors_title', 'No panel errors'), msg: tr('empty_errors_msg', 'Clean run — every failure will appear here with its code.'), compact: true });
    if (typeof tblRefilter === 'function') tblRefilter();
  } catch(e) { reportErr('errors', e); $('errList').innerHTML = stateError(e.message, 'errors', true); }
}
async function loadLogs() {
  const pre = $('logs');
  if (!logRaw) pre.innerHTML = skel(4);
  try {
    if (NV && !NV_TOKEN) await NV_READY;
    const r = await fetch(at('/api/logs?svc=' + encodeURIComponent(logSvc) + '&n=' + $('logLines').value));
    if (r.status === 401) { if (!NV) showLogin(); throw new Error('session expired'); }
    if (!r.ok) throw new Error((await r.text()) || r.statusText);
    const j = await r.json();
    logRaw = j.logs || '';
    logFindings = j.findings || [];
    paintLogs();
  } catch(e) {
    reportErr('logs', e);
    if (!logRaw) { pre.innerHTML = stateError(e.message, 'logs', true); }
  }
}
function setLogSvc(svc) {
  logSvc = svc;
  document.querySelectorAll('#logSvcSeg [data-log]').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.log === svc)));
  loadLogs();
}
function armLogFollow() {
  if (logTimer) clearInterval(logTimer);
  logTimer = setInterval(() => {
    if (document.hidden) return;
    if (!$('app').classList.contains('hidden') && !$('tab-logs').hidden && $('logFollow').checked) { loadLogs(); loadErrors(); }
  }, 5000);
}
document.querySelectorAll('#logSvcSeg [data-log]').forEach(b => b.onclick = () => setLogSvc(b.dataset.log));
$('errRefresh').onclick = loadErrors;
$('logSearch').oninput = paintLogs;
$('logLevel').onchange = paintLogs;
$('logLines').onchange = loadLogs;
// peer tunnel log buttons appear once peers exist
async function refreshLogPeers() {
  try {
    const s = await api('/api/status');
    const seg = $('logSvcSeg');
    seg.querySelectorAll('[data-peerlog]').forEach(b => b.remove());
    (s.peers || []).forEach(p => {
      const b = document.createElement('button');
      b.dataset.log = p.frps_svc; b.setAttribute('data-peerlog', p.id);
      b.setAttribute('aria-pressed', logSvc === p.frps_svc);
      b.textContent = p.name || ('peer-' + p.id);
      b.onclick = () => setLogSvc(p.frps_svc);
      seg.appendChild(b);
    });
    const h = $('logPeerHint');
    if (h) h.textContent = (s.peers || []).length ? (s.peers.length + ' peer tunnel(s) — pick one to see its frps log.') : '';
    if (!h.textContent) h.classList.add('hidden'); else h.classList.remove('hidden');
  } catch(e) { reportErr('peers', e); }
}
function checkPassStrength(pw) {
  if (!pw) return { score: 0, text: '', color: 'var(--mu)' };
  let score = 0;
  if (pw.length >= 12) score++;
  if (/[A-Z]/.test(pw)) score++;
  if (/[a-z]/.test(pw)) score++;
  if (/[0-9]/.test(pw)) score++;
  if (/[^A-Za-z0-9]/.test(pw)) score++;
  if (score <= 2) return { score, text: 'Strength: Weak (needs upper, lower, number, symbol & 12+ chars)', color: 'var(--er)' };
  if (score <= 4) return { score, text: 'Strength: Medium (add missing character types)', color: 'var(--wr)' };
  return { score, text: 'Strength: Strong (NIST 800-63B compliant)', color: 'var(--ok)' };
}
const npEl = $('newPass');
if (npEl) {
  npEl.addEventListener('input', () => {
    const sm = $('passStrengthMeter');
    if (!sm) return;
    const res = checkPassStrength(npEl.value);
    sm.textContent = res.text;
    sm.style.color = res.color;
  });
}
$('savePass').onclick = async () => {
  const cur = ($('curPass') ? $('curPass').value : '').trim();
  const v = ($('newPass') ? $('newPass').value : '').trim();
  if (!cur) { toastWarn('current password required', 'Please enter your current password.'); return; }
  if (!v || v.length < 12) { toastWarn('password too short', 'Minimum 12 characters required (NIST 800-63B).'); return; }
  const st = checkPassStrength(v);
  if (st.score < 5) {
    toastWarn('weak password', 'Must include uppercase, lowercase, numbers, and special symbols.');
    return;
  }
  const b = $('savePass'); b.disabled = true;
  try {
    const res = await api('/api/password', {current_password: cur, new_password: v});
    if ($('curPass')) $('curPass').value = '';
    if ($('newPass')) $('newPass').value = '';
    const sm = $('passStrengthMeter'); if (sm) sm.textContent = '';
    if (res && res.csrf_token) setCSRFToken(res.csrf_token);
    toastOk('password changed');
  }
  catch(e) { toastErr('password change failed', e.message); }
  b.disabled = false;
};
// ---------- Update tab ----------
let updState = { current: '', latest: '', avail: false, busy: false };

// Release notes are Markdown; render the few parts they use, escaped first.
function mdLite(src) {
  const inline = t => esc(t)
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
  let html = '', list = false;
  for (const raw of String(src || '').replace(/\r/g, '').split('\n')) {
    const line = raw.trimEnd();
    const li = /^\s*[-*]\s+(.*)$/.exec(line);
    if (li) { if (!list) { html += '<ul>'; list = true; } html += '<li>' + inline(li[1]) + '</li>'; continue; }
    if (list) { html += '</ul>'; list = false; }
    const h = /^#{1,6}\s+(.*)$/.exec(line);
    if (h) html += '<h4>' + inline(h[1]) + '</h4>';
    else if (line.trim()) html += '<p>' + inline(line) + '</p>';
  }
  return html + (list ? '</ul>' : '');
}

function updAgo(ts) {
  if (!ts) return '—';
  const d = Math.max(0, Math.floor(Date.now() / 1000) - ts);
  if (d < 60) return tr('', 'just now');
  if (d < 3600) return docTpl('{0} min ago', [Math.round(d / 60)]);
  return docTpl('{0} h ago', [Math.round(d / 3600)]);
}
// The facts under the installed version are tiles: an icon and a label over
// the value, and a state (ok/warn) when the value is a verdict.
const UPD_IC = {
  tag: '<path d="M3 12V4h8l9 9-8 8z"/><circle cx="7.5" cy="7.5" r="1.3"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  server: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/>',
};
function updTileHTML(icon, k, vHTML) {
  return '<span class="k"><svg viewBox="0 0 24 24" aria-hidden="true">' + UPD_IC[icon] + '</svg>' + esc(k) + '</span>' + vHTML;
}
function updRow(icon, k, vHTML) { return '<div class="upd-stat">' + updTileHTML(icon, k, vHTML) + '</div>'; }
function updDot(cls, txt) { $('updDot').className = 'status-indicator upd-pill ' + cls; $('updDotTxt').textContent = txt; }
function updChannelSet(ch) { document.querySelectorAll('#updChannel input[name="updCh"]').forEach(r => { r.checked = r.value === ch; }); }

async function loadVersion(force) {
  const chk = $('updCheckBtn');
  if (force) { chk.disabled = true; chk.textContent = tr('', 'Checking…'); }
  try {
    const v = await api('/api/version' + (force ? '?refresh=1' : ''));
    updState.current = v.current || ''; updState.latest = v.latest || ''; updState.avail = !!v.update_available;
    $('verCurrent').textContent = v.current || '—';
    const isDev = v.channel === 'dev';
    updChannelSet(isDev ? 'dev' : 'stable');
    $('updDevBadge').classList.toggle('hidden', !isDev);
    $('updChannelWarn').classList.toggle('hidden', !isDev);
    const badge = $('updBadge'); if (badge) badge.classList.toggle('hidden', !v.update_available);
    if (typeof drawerSync === 'function') drawerSync();

    const failed = !v.latest || v.latest === 'unknown';
    $('updTo').hidden = !v.update_available;
    $('verLatest').textContent = v.latest || '—';
    $('updHero').dataset.st = failed ? 'fail' : v.update_available ? 'new' : 'ok';
    if (failed) updDot('warn', tr('', 'Check failed'));
    else updDot(v.update_available ? 'warn' : 'ok', tr('', v.update_available ? 'Update available' : 'Up to date'));

    let rows = updRow('tag', tr('', 'Latest release'), failed
      ? '<span class="v dim">' + esc(tr('', 'Unknown: GitHub could not be reached')) + '</span>'
      : '<bdi class="v" dir="ltr">' + esc(v.latest) + '</bdi>');
    rows += updRow('clock', tr('', 'Last checked'), '<span class="v">' + esc(updAgo(v.checked_at)) + '</span>');
    rows += '<div class="upd-stat" id="updPeerRow" hidden></div>';
    $('verRowsUpd').innerHTML = rows;

    const rb = $('updRollback');
    rb.hidden = !v.rolled_back;
    if (v.rolled_back) rb.textContent = docTpl('Version {0} did not start, so the panel went back to {1} by itself. See the Logs tab before trying again.', [v.rolled_back, v.current]);

    const btn = $('updateBtn');
    btn.hidden = !v.update_available || updState.busy;
    btn.disabled = updState.busy;
    btn.textContent = docTpl('Update to {0}', [v.latest]);
    if (!updState.busy) {
      $('updateMsg').textContent = failed
        ? tr('', 'Could not reach GitHub to check for a new version. Check that this server can reach github.com, then press Check Now.')
        : v.update_available ? tr('', 'A new version is ready. Updating restarts only the panel; tunnels keep running.') : '';
    }

    const changes = v.changes || [];
    $('updNotesCard').hidden = !changes.length;
    $('updNotes').innerHTML = changes.map(c =>
      `<section class="upd-rel"><div class="upd-rel-head"><b data-no-i18n>${esc(c.tag)}</b><span class="qs-hint">${esc(c.date ? new Date(c.date).toLocaleDateString(undefined, tzOpt({})) : '')}</span></div><div class="upd-md" data-no-i18n>${mdLite(String(c.notes || '').replace(/^\s*#{1,6}[^\n]*\n?/, m => m.includes(c.tag) ? '' : m)) || '<p>' + esc(tr('', 'No notes for this release.')) + '</p>'}</div></section>`).join('');
  } catch (e) {
    updDot('warn', tr('', 'Check failed'));
    if (!updState.busy) $('updateMsg').textContent = e.message;
  } finally {
    chk.disabled = updState.busy;
    chk.textContent = tr('', 'Check Now');
  }
  if (!$('tab-update').hidden) { loadRollback(); loadPeerVersion(); loadOtherServers(false); }
}

// ---- Settings → Danger Zone: remove every tunnel (danger.go) ----

(() => {
  const btn = $('dangerResetBtn'), phrase = $('dangerPhrase'), pass = $('dangerPass'), msg = $('dangerMsg');
  if (!btn) return;
  const PHRASE = 'DELETE ALL TUNNELS';
  const sync = () => { btn.disabled = phrase.value.trim() !== PHRASE || !pass.value; };
  phrase.addEventListener('input', sync);
  pass.addEventListener('input', sync);
  btn.addEventListener('click', async () => {
    if (!await entConfirm(tr('', 'Remove Every Tunnel'),
      tr('', 'Last check: every tunnel on this server is removed now and every user is cut off. This cannot be undone. Go on?'),
      tr('', 'Remove Every Tunnel'))) return;
    btn.disabled = true;
    msg.textContent = tr('', 'Removing every tunnel… this can take a few minutes. Do not close this page.');
    try {
      const r = await api('/api/danger/reset-tunnels', { password: pass.value, confirm: phrase.value.trim(), backup: $('dangerBackup').checked });
      const rows = (r.steps || []).map(s => (s.ok ? '\u2713 ' : '\u2717 ') + tr('', s.part) + (s.detail ? ': ' + s.detail : ''));
      msg.innerHTML = rows.map(x => '<div>' + esc(x) + '</div>').join('') + (r.error ? '<div class="xr-err">' + esc(r.error) + '</div>' : '');
      if (r.error) toastErr(tr('', 'Nothing was removed'), r.error);
      else if (r.failed) toastWarn(tr('', 'Some tunnels were not removed'), tr('', 'See the list under the button.'));
      else toastOk(tr('', 'Every tunnel was removed'), tr('', 'The panel keeps running.'));
      if (!r.error) { phrase.value = ''; pass.value = ''; }
      if (typeof refresh === 'function') refresh();
    } catch (e) {
      msg.textContent = e.message || String(e);
      toastErr(tr('', 'Cannot remove the tunnels'), e.message || String(e));
    }
    sync();
  });
})();

