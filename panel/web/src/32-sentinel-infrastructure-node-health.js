// ==========================================
// Sentinel Infrastructure & Node Health Addon
// ==========================================
let _sentinelData = null;

// The browser already reached this server by window.location.hostname, which is
// more reliable than the IP the backend detects (often a private/NAT address).
// With the panel's certificate, Sentinel serves HTTPS and only the name on the
// certificate passes the browser's check, so that name is used.
function sentinelDisplayUrl(d) {
  if (!d || !d.port) return '';
  const host = (d.https && d.host) || window.location.hostname || '127.0.0.1';
  const h = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return `${d.https ? 'https' : 'http'}://${h}:${d.port}${d.path || '/'}`;
}

async function loadSentinelState() {
  try {
    const d = await api('/api/sentinel');
    _sentinelData = d;
    renderSentinel(d);
  } catch (err) {
    console.warn('Failed loading sentinel state:', err);
  }
}

function renderSentinel(d) {
  if (!d) return;

  // Sidebar Nav Badge
  const navBadge = $('sentinelNavBadge');
  if (navBadge) {
    if (d.running) {
      navBadge.classList.remove('hidden');
      navBadge.textContent = 'LIVE ↗';
    } else {
      navBadge.classList.add('hidden');
    }
  }

  // Header Badges in Settings
  const licBadge = $('sentinelLicBadge');
  if (licBadge) {
    if (d.has_license) {
      licBadge.textContent = 'PRO LICENSE ✓';
      licBadge.style.background = 'var(--ok-fill)';
      licBadge.style.color = '#fff';
    } else {
      licBadge.textContent = 'LICENSE REQUIRED';
      licBadge.style.background = 'var(--er-fill)';
      licBadge.style.color = '#fff';
    }
  }

  const regBadge = $('sentinelRegionBadge');
  if (regBadge) {
    regBadge.textContent = d.is_iran ? 'IRAN SERVER' : 'SERVER NODE';
    regBadge.style.background = 'var(--info-fill)';
    regBadge.style.color = '#fff';
  }

  const sec = $('sentinelBodySection');
  if (!sec) return;

  if (!d.has_license) {
    sec.innerHTML = `
      <div class="u-tint-er u-bd-er u-p-12 u-r-8 u-c-er u-fs-13">
        <b>License Gate:</b> Sentinel requires a license with the <code>sentinel</code> feature unlocked. Please activate a valid key above.
      </div>`;
    return;
  }

  if (!d.installed) {
    sec.innerHTML = `
      <div class="u-flex u-jc-sb u-ai-c u-wrap u-gap-12 u-bg-sunk u-p-16 u-r-8 u-bdd-ln">
        <div>
          <div class="u-fs-13 u-fw-600 u-c-tx">Sentinel is ready to install on this server.</div>
          <div class="u-fs-12 u-c-mu u-mt-2">A random secure port (30000–39999) will be assigned automatically.</div>
        </div>
        <button class="hashem-btn hashem-btn-primary" id="btnInstallSentinel">Install Sentinel Addon</button>
      </div>`;
    const btn = $('btnInstallSentinel');
    if (btn) btn.onclick = installSentinelClick;
  } else {
    const isRunning = d.running;
    sec.innerHTML = `
      <div class="u-flex u-col u-gap-12">
        <div class="u-flex u-jc-sb u-ai-c u-wrap u-gap-12 u-tint-info u-p-12 u-r-8 u-bd-info">
          <div>
            <div class="u-flex u-ai-c u-gap-8">
              <span class="badge" style="background:${isRunning ? 'var(--ok-fill)' : 'var(--er-fill)'}; color:#fff; font-size:12px; font-weight:700;">${isRunning ? 'ACTIVE / RUNNING' : 'STOPPED'}</span>
              <span class="u-fs-13 u-fw-600">Port: <code>${esc(d.port)}</code></span>
            </div>
            <div class="u-fs-12 u-c-mu u-mt-4">Endpoint: <code>${esc(d.path || '/')}</code></div>
          </div>
          <div class="u-flex u-gap-8">
            <button class="hashem-btn hashem-btn-primary" id="btnOpenSentinel">Open Sentinel (New Tab)</button>
            <button class="hashem-btn hashem-btn-secondary" id="btnRestartSentinel">Restart</button>
            <button class="hashem-btn hashem-btn-danger" id="btnUninstallSentinel">Uninstall</button>
          </div>
        </div>
        ${isRunning ? sentinelHealthHtml(d.health) : ''}
      </div>`;

    const openBtn = $('btnOpenSentinel');
    if (openBtn) openBtn.onclick = () => { const u = sentinelDisplayUrl(d); if (u) window.open(u, '_blank'); };
    const rstBtn = $('btnRestartSentinel');
    if (rstBtn) rstBtn.onclick = () => controlSentinelAction('restart');
    const unBtn = $('btnUninstallSentinel');
    if (unBtn) unBtn.onclick = () => controlSentinelAction('uninstall');
  }
}

// Sentinel's own summary (its status.json): config states and the worst configs, names only.
function sentinelHealthHtml(h) {
  if (!h) {
    return `<div class="u-fs-12 u-c-mu">${esc(faText('Config health shows here after Sentinel finishes its first round of checks.'))}</div>`;
  }
  const n = k => Number((h.counts && h.counts[k]) || 0) || 0;
  const ago = s => s < 90 ? faText('just now') : s < 5400 ? `${Math.round(s / 60)} ${faText('min ago')}` : `${Math.round(s / 3600)} ${faText('h ago')}`;
  const since = s => s < 3600 ? `${Math.max(1, Math.round(s / 60))}m` : s < 86400 ? `${Math.floor(s / 3600)}h ${Math.floor(s % 3600 / 60)}m` : `${Math.floor(s / 86400)}d`;
  const now = Math.floor(Date.now() / 1000);
  const problems = n('down') + n('iran_only') + n('fail');
  const stat = (label, val, cls) => `<div style="min-width:88px"><div class="u-fs-12 u-c-mu">${esc(faText(label))}</div><div class="u-fs-20 u-fw-700 ${val ? cls : 'u-c-tx'}">${Number(val) || 0}</div></div>`;
  const stateLabel = { down: 'Down', iran_only: 'Iran intranet only', fail: 'Failing checks' };
  const worst = (h.worst || []).map(w => `
      <div class="u-flex u-jc-sb u-ai-c u-wrap u-gap-12" style="padding:8px 0;border-top:1px solid var(--ln)">
        <div style="min-width:0">
          <div class="u-fs-13 u-fw-600 u-c-tx">${esc(w.name)}</div>
          <div class="u-fs-12 u-c-mu">${esc(w.last_error_plain || '')}</div>
        </div>
        <span class="badge ${w.state === 'down' ? 'err' : 'warn'} sm">${esc(faText(stateLabel[w.state] || w.state))}${w.down_since ? ` · ${since(now - w.down_since)}` : ''}</span>
      </div>`).join('');
  return `
      <div class="u-bg-sunk u-p-16 u-r-8 u-bdd-ln">
        <div class="u-flex u-jc-sb u-ai-c u-wrap u-gap-12">
          <div class="u-fs-13 u-fw-600 u-c-tx">${esc(faText('Config health'))}</div>
          ${h.stale
            ? `<span class="badge warn sm" title="${esc(faText('Sentinel has not finished a round of checks for a while. Restart it if this stays.'))}">${esc(faText('No recent checks'))}</span>`
            : `<span class="u-fs-12 u-c-mu">${esc(faText('Last checked'))} ${esc(ago(now - (h.last_check_at || h.generated_at)))}</span>`}
        </div>
        <div class="u-flex u-wrap u-gap-12" style="margin-top:12px">
          ${stat('Healthy', n('up'), 'u-c-ok')}
          ${stat('Slow', n('slow'), 'u-c-wr')}
          ${stat('With problems', problems, 'u-c-er')}
          ${stat('Paused', n('paused'), 'u-c-dim')}
          <div style="min-width:88px"><div class="u-fs-12 u-c-mu">${esc(faText('Average ping'))}</div><div class="u-fs-20 u-fw-700 u-c-tx">${h.avg_latency_ms != null ? Math.round(h.avg_latency_ms) + ' ms' : '—'}</div></div>
        </div>
        ${worst ? `<div style="margin-top:12px">${worst}</div>` : (h.total ? `<div class="u-fs-12 u-c-ok" style="margin-top:10px">${esc(faText('Every config works.'))}</div>` : '')}
        ${n('no_engine') ? `<div class="u-fs-12 u-c-wr" style="margin-top:10px">${n('no_engine')} ${esc(faText('configs need sing-box and are not checked. Install it in Sentinel under Settings → Engines.'))}</div>` : ''}
        ${!h.telegram_configured ? `<div class="u-fs-12 u-c-mu" style="margin-top:10px">${esc(faText('Telegram alerts are not set up in Sentinel yet.'))}</div>` : ''}
        ${Number(h.pending_alerts) ? `<div class="u-fs-12 u-c-wr" style="margin-top:6px">${Number(h.pending_alerts)} ${esc(faText('alerts waiting to be sent'))}</div>` : ''}
      </div>`;
}

async function installSentinelClick() {
  const btn = $('btnInstallSentinel');
  if (btn) { btn.disabled = true; btn.textContent = 'Installing… (configuring core & random port)'; }
  try {
    const r = await api('/api/sentinel', { action: 'install' });
    toastMsg('ok', r.message || 'Sentinel installed successfully!');
    loadSentinelState();
  } catch (err) {
    toastMsg('err', 'Failed to install Sentinel: ' + (err.message || err));
    if (btn) { btn.disabled = false; btn.textContent = 'Install Sentinel Addon'; }
  }
}

async function controlSentinelAction(action) {
  if (action === 'uninstall') {
    if (!await entConfirm('Uninstall Sentinel', 'Stop and remove the Sentinel service? Its data (configs, password) stays in /opt/sentinel and is reused if you install again.', 'Uninstall')) return;
  }
  try {
    const r = await api('/api/sentinel', { action });
    toastMsg('ok', r.message || `Sentinel ${action} executed`);
  } catch (err) {
    toastMsg('err', `Sentinel ${action} failed: ` + (err.message || err));
  }
  await loadSentinelState();
  renderSentinelModal();
}

// Sentinel Modal & Installation Flow
function openSentinelModal() {
  if (typeof drawerClose === 'function') drawerClose();
  const m = $('sentinelModal');
  if (!m) return;
  modalShow(m, closeSentinelModal);

  const mHashEl = $('sentinelModalMachineHash');
  if (mHashEl) {
    if (_licenseData && _licenseData.machine_hash) {
      mHashEl.value = _licenseData.machine_hash;
    } else {
      api('/api/license').then(d => {
        if (d && d.machine_hash) mHashEl.value = d.machine_hash;
      }).catch(() => {});
    }
  }

  renderSentinelModal();

  Promise.all([
    typeof loadLicense === 'function' ? loadLicense() : Promise.resolve(),
    typeof loadSentinelState === 'function' ? loadSentinelState() : Promise.resolve()
  ]).then(() => {
    renderSentinelModal();
  }).catch(() => {
    renderSentinelModal();
  });
}

function closeSentinelModal() {
  modalHide($('sentinelModal'));
}

window.openSentinelModal = openSentinelModal;
window.closeSentinelModal = closeSentinelModal;

function renderSentinelModal() {
  const m = $('sentinelModal');
  if (!m || m.hidden) return;
  const d = _sentinelData || {};

  const mHashEl = $('sentinelModalMachineHash');
  if (mHashEl && !mHashEl.value && _licenseData && _licenseData.machine_hash) {
    mHashEl.value = _licenseData.machine_hash;
  }

  const licSec = $('sentinelLicSection');
  const mgSec = $('sentinelManageSection');
  const uninstalledCard = $('sentinelUninstalledCard');
  const installedCard = $('sentinelInstalledCard');

  const hasLic = !!(d.has_license || (_licenseData && (_licenseData.features?.includes('sentinel') || _licenseData.features?.includes('*') || _licenseData.features?.includes('all'))));

  if (!hasLic) {
    if (licSec) licSec.classList.remove('hidden');
    if (mgSec) mgSec.classList.add('hidden');
  } else {
    if (licSec) licSec.classList.add('hidden');
    if (mgSec) mgSec.classList.remove('hidden');

    if (d.installed) {
      if (uninstalledCard) uninstalledCard.classList.add('hidden');
      if (installedCard) installedCard.classList.remove('hidden');
      const pEl = $('sentinelModalPort');
      if (pEl && d.port) pEl.textContent = d.port;
      const bEl = $('sentinelModalStatusBadge');
      if (bEl) {
        bEl.textContent = d.running ? 'ACTIVE / RUNNING' : 'STOPPED';
        bEl.style.background = d.running ? 'var(--ok-fill)' : 'var(--er-fill)';
      }

      const urlInp = $('sentinelModalUrl');
      if (urlInp) urlInp.value = sentinelDisplayUrl(d);

      const passInp = $('sentinelModalPass');
      if (passInp && d.password) {
        passInp.value = d.password;
        if ($('sentinelModalPassRow')) $('sentinelModalPassRow').classList.remove('hidden');
      } else if (passInp) {
        if ($('sentinelModalPassRow')) $('sentinelModalPassRow').classList.add('hidden');
      }
    } else {
      if (uninstalledCard) uninstalledCard.classList.remove('hidden');
      if (installedCard) installedCard.classList.add('hidden');
    }
  }
}

function copySentinelHashClick() {
  const el = $('sentinelModalMachineHash');
  copyTextSafe(el ? el.value : '', 'Copied', 'Server hash copied.');
}

function copySentinelUrlClick() {
  const el = $('sentinelModalUrl');
  copyTextSafe(el ? el.value : '', 'Copied', 'Sentinel dashboard URL copied.');
}

function copySentinelPassClick() {
  const el = $('sentinelModalPass');
  copyTextSafe(el ? el.value : '', 'Copied', 'Sentinel password copied.');
}

function openSentinelDashboardClick() {
  const urlInp = $('sentinelModalUrl');
  const targetUrl = (urlInp && urlInp.value) ? urlInp.value : sentinelDisplayUrl(_sentinelData);
  if (!targetUrl) {
    toastMsg('err', 'The Sentinel address is not ready yet. Try again in a few seconds.');
    return;
  }
  window.open(targetUrl, '_blank');
}

async function activateSentinelLicenseModalClick() {
  const keyEl = $('sentinelModalKeyInput');
  const key = keyEl ? keyEl.value.trim() : '';
  if (!key) {
    toastErr('Missing Key', 'Enter the license key.');
    return;
  }
  const btn = $('btnSentinelActivateModal');
  if (btn) { btn.disabled = true; btn.textContent = 'Activating…'; }
  try {
    const res = await api('/api/license', { key });
    try { localStorage.setItem('hashem_bagher_license', key); } catch (e) {}
    toastOk('License Activated', 'License activated: ' + (res.customer || 'Hashem Premium'));
    await loadLicense();
    await loadSentinelState();
    renderSentinelModal();
  } catch (err) {
    toastErr('Activation Failed', err.message || String(err));
    if (btn) { btn.disabled = false; btn.textContent = 'Activate License'; }
  }
}

async function installSentinelModalClick() {
  const btn = $('btnModalInstallSentinel');
  if (btn) { btn.disabled = true; btn.textContent = 'Installing Sentinel…'; }
  try {
    const r = await api('/api/sentinel', { action: 'install' });
    toastMsg('ok', r.message || 'Sentinel installed successfully!');
    await loadSentinelState();
    renderSentinelModal();
  } catch (err) {
    toastMsg('err', 'Sentinel install failed: ' + (err.message || err));
    if (btn) { btn.disabled = false; btn.textContent = 'Install Sentinel Automatically'; }
  }
}

window.copySentinelHashClick = copySentinelHashClick;
window.copySentinelUrlClick = copySentinelUrlClick;
window.copySentinelPassClick = copySentinelPassClick;
window.openSentinelDashboardClick = openSentinelDashboardClick;
window.activateSentinelLicenseModalClick = activateSentinelLicenseModalClick;
window.installSentinelModalClick = installSentinelModalClick;

// Bind directly without waiting for DOMContentLoaded (since app.js is at bottom of body)
const sNavBtn = $('sentinelNav');
if (sNavBtn) {
  sNavBtn.onclick = (e) => {
    e.preventDefault();
    openSentinelModal();
  };
}

const sModalEl = $('sentinelModal');
if (sModalEl) {
  sModalEl.onclick = (e) => {
    if (e.target === sModalEl) closeSentinelModal();
  };
}

