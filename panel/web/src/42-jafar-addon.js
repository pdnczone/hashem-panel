// ==========================================
// Jafar SNI Scanner Addon (no license gate)
// ==========================================
let _jafarData = null;

async function loadJafarState() {
  try {
    const d = await api('/api/jafar');
    _jafarData = d;
    renderJafar(d);
  } catch (err) {
    console.warn('Failed loading jafar state:', err);
  }
}

function jafarGradeBadge(grade) {
  const g = String(grade || '').toUpperCase();
  const cls = g === 'A' || g === 'B' ? 'ok' : g === 'C' ? 'warn' : 'err';
  return `<span class="badge ${cls} sm" style="font-family:var(--mono)">${esc(g || '—')}</span>`;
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
  if (!d || !d.installed || !d.health) {
    host.classList.add('hidden');
    host.innerHTML = '';
    return;
  }
  const h = d.health;
  const top = (h.top_snis && h.top_snis[0]) || null;
  const degraded = (h.xray_tunnels || []).filter(t => t.grade === 'C' || t.grade === 'F' || t.state === 'degraded' || t.state === 'failing');
  host.classList.remove('hidden');
  host.innerHTML = `
    <div class="u-flex u-jc-sb u-ai-c u-wrap u-gap-12">
      <div>
        <div class="u-fs-13 u-fw-700 u-c-tx">Jafar SNI Scanner</div>
        <div class="u-fs-12 u-c-mu">${esc(String(h.servers_ready || 0))}/${esc(String(h.servers_total || 0))} servers ready${h.stale ? ' · stale' : ''}</div>
      </div>
      <div class="u-flex u-ai-c u-gap-8">
        ${top ? `<code class="u-fs-12">${esc(top.domain)}</code> ${jafarGradeBadge(top.grade)}` : ''}
        <button class="hashem-btn hashem-btn-primary sm" onclick="openJafarSSO()">Open Jafar ↗</button>
      </div>
    </div>
    ${degraded.length ? `
      <div class="u-mt-8 u-pt-8" style="border-top:1px solid var(--ln)">
        ${degraded.map(t => `
          <div class="u-flex u-jc-sb u-ai-c u-gap-8 u-fs-12">
            <span>Tunnel <b>${esc(t.name)}</b> (<code>${esc(t.sni)}</code>) ${jafarGradeBadge(t.grade)}</span>
            ${top ? `<button class="hashem-btn hashem-btn-secondary sm" onclick="jafarConfirmApply(${Number(String(t.tunnel_id).split(':').pop() || 0)}, '${esc(top.domain)}')">Apply ${esc(top.domain)}</button>` : ''}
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
        <div class="u-flex u-jc-sb u-ai-c u-wrap u-gap-12">
          <div>
            <div class="u-fs-14 u-fw-700 u-c-tx">Install Jafar ${esc(d.pinned_version || '')}</div>
            <div class="u-fs-12 u-c-mu u-mt-4">${canOnline
              ? 'Downloads the arch-matched bundle from GitHub (with pdnczone.com/dl mirror fallback) and verifies its pinned SHA-256 before unpacking.'
              : 'No Jafar release pinned yet. Use offline bundle upload below or <code>hashem jafar install --file &lt;path&gt;</code>.'}</div>
          </div>
          <button class="hashem-btn hashem-btn-primary" id="btnInstallJafar" ${canOnline ? '' : 'disabled title="No Jafar release pinned yet"'} onclick="installJafarClick()">Install Jafar</button>
        </div>
        <div class="u-pt-8" style="border-top:1px solid var(--ln)">
          <label class="u-fs-12 u-c-mu u-block u-mb-4">Offline install (upload verified bundle .tar.gz):</label>
          <input type="file" id="jafarOfflineFile" accept=".tar.gz,.tgz" onchange="uploadJafarBundle(this)" class="u-fs-12">
        </div>
      </div>`;
    return;
  }

  const h = d.health;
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
      ${h ? `
        <div class="u-bg-sunk u-p-16 u-r-8 u-bdd-ln">
          <div class="u-flex u-jc-sb u-ai-c">
            <span class="u-fs-13 u-fw-600">Top SNIs (${esc(String(h.servers_ready))}/${esc(String(h.servers_total))} servers ready)</span>
            ${h.stale ? '<span class="badge warn sm">Stale</span>' : ''}
          </div>
          <div class="u-mt-8 u-flex u-col u-gap-8">
            ${(h.top_snis || []).map(s => `
              <div class="u-flex u-jc-sb u-ai-c u-fs-12">
                <code>${esc(s.domain)}</code>
                <span class="u-flex u-ai-c u-gap-8">${jafarGradeBadge(s.grade)} <span class="u-c-mu">${esc(String(s.latency_ms))} ms</span></span>
              </div>
            `).join('')}
          </div>
        </div>
      ` : `<div class="u-fs-12 u-c-mu">Top SNIs appear here after Jafar finishes its first scan.</div>`}
    </div>`;
}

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
  try {
    const fd = new FormData();
    fd.append('bundle', file);
    const csrf = document.cookie.match(/csrf=([^;]+)/);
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

// Confirmed Xray Reality SNI apply flow (foreign pre-check -> diff + customer count -> 45s rollback).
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
  setTimeout(loadJafarState, 400);
});
