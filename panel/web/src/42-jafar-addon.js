// ==========================================
// Jafar SNI Scanner Addon & Connected Apps (no license gate)
// ==========================================
let _jafarData = null;
let _connectedAppsData = null;
let _lastPairCode = null;

async function loadJafarState() {
  try {
    const d = await api('/api/jafar');
    _jafarData = d;
    renderJafar(d);
  } catch (err) {
    console.warn('Failed loading jafar state:', err);
  }
}

async function loadConnectedApps() {
  try {
    const d = await api('/api/apps');
    _connectedAppsData = d;
    renderConnectedApps();
  } catch (err) {
    console.warn('Failed loading connected apps:', err);
  }
}

function jafarGradeBadge(grade) {
  const g = String(grade || '').toUpperCase();
  const cls = g === 'A' || g === 'B' ? 'ok' : g === 'C' ? 'warn' : 'err';
  return `<span class="badge ${cls} sm" style="font-family:var(--font-mono)">${esc(g || '—')}</span>`;
}

function renderJafar(d) {
  if (!d) return;

  const navBadge = $('jafarNavBadge');
  if (navBadge) {
    if (d.running) {
      navBadge.classList.remove('hidden');
      navBadge.textContent = 'LIVE ↗';
    } else {
      navBadge.classList.add('hidden');
    }
  }

  renderJafarDashboardCard(d);
  renderJafarModal(d);
}

function renderJafarDashboardCard(d) {
  const host = $('jafarDashCard');
  if (!host) return;
  if (!d || !d.installed) {
    host.classList.add('hidden');
    host.innerHTML = '';
    return;
  }
  const h = d.health;
  const hasRealScan = !!(h && h.top_snis && h.top_snis.length > 0);
  host.classList.remove('hidden');

  if (!hasRealScan) {
    host.innerHTML = `
      <div class="u-flex u-jc-sb u-ai-c u-wrap u-gap-12">
        <div>
          <div class="u-fs-13 u-fw-700 u-c-tx">Jafar SNI Scanner</div>
          <div class="u-fs-12 u-c-mu">No scan yet · Open Jafar to run your first scan.</div>
        </div>
        <button class="hashem-btn hashem-btn-primary sm" onclick="openJafarSSO()">Open Jafar ↗</button>
      </div>`;
    return;
  }

  const top = h.top_snis[0];
  const degraded = (h.xray_tunnels || []).filter(t => t.grade === 'C' || t.grade === 'F' || t.state === 'degraded' || t.state === 'failing');
  host.innerHTML = `
    <div class="u-flex u-jc-sb u-ai-c u-wrap u-gap-12">
      <div>
        <div class="u-fs-13 u-fw-700 u-c-tx">Jafar SNI Scanner</div>
        <div class="u-fs-12 u-c-mu">${esc(String(h.servers_ready || 0))}/${esc(String(h.servers_total || 0))} servers ready${h.stale ? ' · stale' : ''}</div>
      </div>
      <div class="u-flex u-ai-c u-gap-8">
        <code class="u-fs-12">${esc(top.domain)}</code> ${jafarGradeBadge(top.grade)}
        <button class="hashem-btn hashem-btn-primary sm" onclick="openJafarSSO()">Open Jafar ↗</button>
      </div>
    </div>
    ${degraded.length ? `
      <div class="u-mt-8 u-pt-8" style="border-top:1px solid var(--ln)">
        ${degraded.map(t => `
          <div class="u-flex u-jc-sb u-ai-c u-gap-8 u-fs-12">
            <span>Tunnel <b>${esc(t.name)}</b> (<code>${esc(t.sni)}</code>) ${jafarGradeBadge(t.grade)}</span>
            <button class="hashem-btn hashem-btn-secondary sm" onclick="jafarConfirmApply(${Number(String(t.tunnel_id).split(':').pop() || 0)}, '${esc(top.domain)}')">Apply ${esc(top.domain)}</button>
          </div>
        `).join('')}
      </div>
    ` : ''}
  `;
}

function openJafarModal() {
  if (typeof drawerClose === 'function') drawerClose();
  const m = $('jafarModal');
  if (!m) return;
  modalShow(m, closeJafarModal);
  renderJafarModal(_jafarData);
  loadJafarState();
}

function closeJafarModal() {
  modalHide($('jafarModal'));
}

window.openJafarModal = openJafarModal;
window.closeJafarModal = closeJafarModal;

function renderJafarModal(d) {
  const body = $('jafarModalBody');
  if (!body) return;
  if (!d) {
    body.innerHTML = `<div class="u-fs-13 u-c-mu">Loading Jafar status…</div>`;
    return;
  }
  if (d.is_node) {
    body.innerHTML = `
      <div class="u-tint-info u-bd-info u-r-10 u-p-16">
        <div class="u-fs-14 u-fw-700 u-c-tx">Install Jafar on your central panel</div>
        <div class="u-fs-12 u-c-mu u-mt-4">This server is a node managed by a central Hashem panel. Install Jafar on the central panel so it sees your whole fleet automatically.</div>
        ${d.central_url ? `<div class="u-mt-12"><a class="hashem-btn hashem-btn-primary" href="${esc(d.central_url)}" target="_blank" rel="noopener">Open Central Panel ↗</a></div>` : ''}
      </div>`;
    return;
  }
  if (!d.installed) {
    const canOnline = !!d.release_published;
    body.innerHTML = `
      <div class="u-tint-info u-bd-info u-r-10 u-p-16 u-flex u-col u-gap-12">
        ${canOnline ? `
          <div class="u-flex u-jc-sb u-ai-c u-wrap u-gap-12">
            <div>
              <div class="u-fs-14 u-fw-700 u-c-tx">Install Jafar ${esc(d.pinned_version || '')}</div>
              <div class="u-fs-12 u-c-mu u-mt-4">Downloads the arch-matched bundle from GitHub (with pdnczone.com/dl mirror fallback) and verifies its pinned SHA-256 before unpacking.</div>
            </div>
            <button class="hashem-btn hashem-btn-primary" id="btnInstallJafar" onclick="installJafarClick()">Install Jafar</button>
          </div>
          <div class="u-pt-8 u-flex u-jc-sb u-ai-c u-wrap u-gap-8" style="border-top:1px solid var(--ln)">
            <div>
              <div class="u-fs-12 u-fw-600 u-c-tx">Offline bundle (.tar.gz)</div>
              <div class="u-fs-12 u-c-mu" id="jafarOfflineLabel">Verified against pinned SHA-256 before unpacking.</div>
            </div>
            <input type="file" id="jafarOfflineFile" accept=".tar.gz,.tgz" onchange="uploadJafarBundle(this)" class="hidden">
            <button type="button" class="hashem-btn hashem-btn-secondary sm" onclick="document.getElementById('jafarOfflineFile').click()">Upload bundle…</button>
          </div>
        ` : `
          <div class="u-flex u-jc-sb u-ai-c u-wrap u-gap-12">
            <div>
              <div class="u-fs-14 u-fw-700 u-c-tx">Install Jafar (offline bundle)</div>
              <div class="u-fs-12 u-c-mu u-mt-4" id="jafarOfflineLabel">Upload a signed <code>jafar-bundle-*.tar.gz</code> or run <code>hashem jafar install --file &lt;path&gt;</code>.</div>
            </div>
            <input type="file" id="jafarOfflineFile" accept=".tar.gz,.tgz" onchange="uploadJafarBundle(this)" class="hidden">
            <button type="button" class="hashem-btn hashem-btn-primary sm" onclick="document.getElementById('jafarOfflineFile').click()">Upload bundle…</button>
          </div>
        `}
      </div>`;
    return;
  }

  const h = d.health;
  const hasRealScan = !!(h && h.top_snis && h.top_snis.length > 0);
  body.innerHTML = `
    <div class="u-flex u-col u-gap-12">
      <div class="u-tint-info u-bd-info u-r-10 u-p-16 u-flex u-jc-sb u-ai-c u-wrap u-gap-12">
        <div>
          <div class="u-flex u-ai-c u-gap-8">
            <span class="badge ${d.running ? 'ok' : 'err'}">${d.running ? 'RUNNING' : 'STOPPED'}</span>
            <span class="u-fs-13 u-fw-600">Port: <code>${esc(d.port)}</code></span>
            <span class="u-fs-12 u-c-mu">v${esc(d.version)}</span>
          </div>
          <div class="u-fs-12 u-c-mu u-mt-4">Single sign-on via dedicated Ed25519 key (no extra password).</div>
        </div>
        <div class="u-flex u-wrap u-gap-8">
          <button class="hashem-btn hashem-btn-primary" onclick="openJafarSSO()">Open Jafar ↗</button>
          <button class="hashem-btn hashem-btn-secondary" onclick="controlJafarAction('${d.running ? 'stop' : 'start'}')">${d.running ? 'Stop' : 'Start'}</button>
          <button class="hashem-btn hashem-btn-secondary" onclick="controlJafarAction('restart')">Restart</button>
          <button class="hashem-btn hashem-btn-danger" onclick="uninstallJafarPrompt()">Uninstall</button>
        </div>
      </div>
      ${hasRealScan ? `
        <div class="u-bg-sunk u-p-16 u-r-8 u-bdd-ln">
          <div class="u-flex u-jc-sb u-ai-c">
            <span class="u-fs-13 u-fw-600">Top SNIs (${esc(String(h.servers_ready))}/${esc(String(h.servers_total))} servers ready)</span>
            ${h.stale ? '<span class="badge warn sm">Stale</span>' : ''}
          </div>
          <div class="u-mt-8 u-flex u-col u-gap-8">
            ${h.top_snis.map(s => `
              <div class="u-flex u-jc-sb u-ai-c u-fs-12">
                <code>${esc(s.domain)}</code>
                <span class="u-flex u-ai-c u-gap-8">${jafarGradeBadge(s.grade)} <span class="u-c-mu">${esc(String(s.latency_ms))} ms</span></span>
              </div>
            `).join('')}
          </div>
        </div>
      ` : `<div class="u-bg-sunk u-p-16 u-r-8 u-bdd-ln u-fs-12 u-c-mu">No scan yet · Open Jafar to run your first scan.</div>`}
    </div>`;
}

// Connected Apps card (Settings -> Connected apps)
function renderConnectedApps() {
  const el = $('connectedAppsCard');
  if (!el) return;
  const d = _connectedAppsData || { apps: [], cert_fp: '', tls_enabled: false, https_url: '' };
  const apps = d.apps || [];
  const tlsOn = !!d.tls_enabled;
  el.innerHTML = `
    <div class="u-flex u-jc-sb u-ai-c u-wrap u-gap-12 u-mb-12">
      <div>
        <div class="u-fs-14 u-fw-700 u-c-tx">Connected apps</div>
        <div class="u-fs-12 u-c-mu">Pair Jafar desktop with a 5-minute single-use code over pinned HTTPS. Every request is Ed25519-signed; no passwords leave the device.</div>
      </div>
      ${tlsOn
        ? `<button class="hashem-btn hashem-btn-primary sm" onclick="createAppPairCode()">Connect a new app</button>`
        : `<button class="hashem-btn hashem-btn-primary sm" id="btnEnableHttpsForApps" onclick="enableHttpsForApps()">Turn on HTTPS for apps</button>`}
    </div>
    ${!tlsOn ? `
      <div class="u-bg-sunk u-p-12 u-r-8 u-bdd-ln u-mb-12 u-fs-12 u-c-mu">
        HTTPS is currently off. Turn on HTTPS for apps to issue a local IP certificate on the TLS port so Jafar can pin your certificate fingerprint (your browser HTTP URL does not change).
      </div>
    ` : ''}
    ${_lastPairCode ? `
      <div class="u-tint-info u-bd-info u-r-8 u-p-12 u-mb-12">
        <div class="u-fs-12 u-fw-700 u-c-tx">One-time pairing code (valid 5 minutes)</div>
        <div class="u-flex u-ai-c u-gap-8 u-mt-4">
          <code class="u-fs-14 u-fw-700">${esc(_lastPairCode.code)}</code>
          <span class="badge ok sm">${esc(_lastPairCode.role)}</span>
        </div>
        ${(_lastPairCode.https_url || d.https_url) ? `<div class="u-fs-11 u-c-mu u-mt-6">HTTPS Panel URL: <code class="u-fs-11">${esc(_lastPairCode.https_url || d.https_url)}</code></div>` : ''}
        <div class="u-fs-11 u-c-mu u-mt-4">TLS certificate fingerprint (compare in Jafar): <code class="u-fs-11" style="word-break:break-all">${esc(_lastPairCode.cert_fp || d.cert_fp || '')}</code></div>
      </div>
    ` : ''}
    ${apps.length ? `
      <div class="u-flex u-col u-gap-8">
        ${apps.map(a => `
          <div class="u-flex u-jc-sb u-ai-c u-wrap u-gap-8 u-bg-sunk u-p-12 u-r-8 u-bdd-ln">
            <div>
              <div class="u-fs-13 u-fw-600 u-c-tx">${esc(a.name)} <span class="badge dim sm">${esc(a.role)}</span></div>
              <div class="u-fs-11 u-c-mu">${esc(a.os || 'desktop')} · ID <code>${esc(a.id)}</code></div>
            </div>
            <button class="hashem-btn hashem-btn-danger sm" onclick="revokeConnectedApp('${esc(a.id)}')">Revoke</button>
          </div>
        `).join('')}
      </div>
    ` : `<div class="u-fs-12 u-c-mu">No connected apps yet.</div>`}
  `;
}

async function enableHttpsForApps() {
  const btn = $('btnEnableHttpsForApps');
  if (btn) { btn.disabled = true; btn.textContent = 'Enabling HTTPS…'; }
  try {
    const r = await api('/api/apps/enable-https', {});
    toastMsg('ok', 'HTTPS enabled for apps: ' + (r.https_url || ''));
    await loadConnectedApps();
    await createAppPairCode();
  } catch (err) {
    toastMsg('err', 'Failed enabling HTTPS: ' + (err.message || err));
    if (btn) { btn.disabled = false; btn.textContent = 'Turn on HTTPS for apps'; }
  }
}
window.enableHttpsForApps = enableHttpsForApps;

async function createAppPairCode() {
  try {
    const r = await api('/api/apps/pair-code', { role: 'admin' });
    _lastPairCode = r;
    renderConnectedApps();
    toastMsg('ok', 'Pairing code created (valid 5 minutes)');
  } catch (err) {
    toastMsg('err', 'Failed creating pairing code: ' + (err.message || err));
  }
}
window.createAppPairCode = createAppPairCode;

async function revokeConnectedApp(id) {
  try {
    await api('/api/apps/revoke', { id });
    toastMsg('ok', 'App revoked immediately');
    loadConnectedApps();
  } catch (err) {
    toastMsg('err', 'Revoke failed: ' + (err.message || err));
  }
}
window.revokeConnectedApp = revokeConnectedApp;

async function openJafarSSO(tunnelId) {
  try {
    const theme = document.documentElement.classList.contains('light') ? 'light' : 'dark';
    const lang = document.documentElement.dir === 'rtl' ? 'fa' : 'en';
    const r = await api('/api/jafar/sso', {
      theme,
      lang,
      return_url: window.location.href,
      tunnel_id: tunnelId || '',
    });
    if (r && r.url) window.open(r.url, '_blank', 'noopener');
  } catch (err) {
    toastMsg('err', 'Failed opening Jafar SSO: ' + (err.message || err));
  }
}
window.openJafarSSO = openJafarSSO;

async function installJafarClick() {
  const btn = $('btnInstallJafar');
  if (btn) { btn.disabled = true; btn.textContent = 'Downloading & verifying SHA-256…'; }
  try {
    const r = await api('/api/jafar', { action: 'install' });
    toastMsg('ok', r.message || 'Jafar installed');
    loadJafarState();
  } catch (err) {
    toastMsg('err', 'Jafar install failed: ' + (err.message || err));
    if (btn) { btn.disabled = false; btn.textContent = 'Install Jafar'; }
  }
}
window.installJafarClick = installJafarClick;

async function uploadJafarBundle(input) {
  const file = input && input.files && input.files[0];
  if (!file) return;
  const lbl = $('jafarOfflineLabel');
  if (lbl) lbl.textContent = 'Uploading & verifying ' + file.name + '…';
  try {
    const fd = new FormData();
    fd.append('bundle', file);
    const csrf = document.cookie.match(/(?:^|;\s*)(?:hashem_)?csrf=([^;]+)/);
    const res = await fetch('/api/jafar/upload', {
      method: 'POST',
      headers: csrf ? { 'X-CSRF-Token': decodeURIComponent(csrf[1]) } : {},
      body: fd,
    });
    const r = await res.json();
    if (!res.ok) throw new Error(r.message || r.error || 'upload failed');
    toastMsg('ok', r.message || 'Jafar installed from offline bundle');
    loadJafarState();
  } catch (err) {
    toastMsg('err', 'Offline install failed: ' + (err.message || err));
    if (lbl) lbl.textContent = 'Upload failed: ' + (err.message || err);
  }
}
window.uploadJafarBundle = uploadJafarBundle;

async function controlJafarAction(action, purge) {
  try {
    const r = await api('/api/jafar', { action, purge: !!purge });
    toastMsg('ok', r.message || `Jafar ${action} done`);
    loadJafarState();
  } catch (err) {
    toastMsg('err', `Jafar ${action} failed: ` + (err.message || err));
  }
}
window.controlJafarAction = controlJafarAction;

async function uninstallJafarPrompt() {
  if (!await entConfirm('Uninstall Jafar', 'Stop and remove jafar.service? Your scan history stays in /var/opt/jafar and is reused if you reinstall.', 'Uninstall')) return;
  controlJafarAction('uninstall', false);
}
window.uninstallJafarPrompt = uninstallJafarPrompt;

async function jafarConfirmApply(linkId, newSni) {
  try {
    const dry = await api('/api/jafar/xray/apply', { link_id: linkId, new_sni: newSni, dry_run: true });
    if (dry.status === 'blocked') {
      toastMsg('err', dry.message || 'Foreign-side REALITY check failed');
      return;
    }
    const diff = dry.diff || {};
    const custNote = diff.affected_customers ? ` (${diff.affected_customers} sold customers use this tunnel)` : '';
    const msg = `Change ${diff.tunnel_name || 'tunnel'} SNI from ${diff.old_sni} to ${diff.new_sni}${custNote}? Updates both ends and rolls back automatically if unhealthy after 45s.`;
    if (!await entConfirm('Apply SNI via Jafar', msg, 'Apply SNI')) return;
    const res = await api('/api/jafar/xray/apply', { link_id: linkId, new_sni: newSni, dry_run: false });
    if (res.rolled_back) {
      toastMsg('err', res.reason || 'Tunnel did not come up; rolled back automatically.');
    } else {
      toastMsg('ok', `Applied ${newSni} to both ends (audit: via_jafar).`);
      loadJafarState();
    }
  } catch (err) {
    toastMsg('err', 'Apply SNI failed: ' + (err.message || err));
  }
}
window.jafarConfirmApply = jafarConfirmApply;

document.addEventListener('DOMContentLoaded', () => {
  setTimeout(() => {
    loadJafarState();
    loadConnectedApps();
  }, 400);
});
