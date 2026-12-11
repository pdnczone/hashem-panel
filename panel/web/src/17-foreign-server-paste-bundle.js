// ---- the foreign server: paste the bundle ----

function xrImportOpen() {
  _xrWiz = { step: 0, importing: true };
  $('xrayWizard').innerHTML = `<div class="xr-wiz">
    <div class="xr-wiz-h"><b>${esc(tr('', 'Paste the bundle from the Iran server'))}</b>
      <button type="button" class="hashem-btn hashem-btn-ghost u-btn-30" onclick="xrWizClose()">${esc(tr('', 'Close'))}</button></div>
    <div class="xr-field"><label class="qs-label" for="xrBundleIn">${esc(tr('', 'Bundle (xr1_…)'))}</label>
      <textarea class="hashem-input xr-bundle" id="xrBundleIn" placeholder="xr1_…" spellcheck="false" data-no-i18n></textarea>
      <div class="qs-hint">${esc(tr('', 'From the Iran server: Xray tab, the link\'s Bundle button. The same bundle again updates the link.'))}</div></div>
    <div class="xr-fields">
      <div class="xr-field"><label class="qs-label" for="xrImpName">${esc(tr('', 'Name (optional)'))}</label><input class="hashem-input" id="xrImpName" autocomplete="off"></div>
    </div>
    <div class="xr-bar"><button type="button" class="hashem-btn hashem-btn-primary" onclick="xrImport()">${esc(tr('', 'Import and start'))}</button></div>
    <div id="xrImpRun"></div></div>`;
}

async function xrImport() {
  const bundle = ($('xrBundleIn') || {}).value || '';
  const box = $('xrImpRun');
  if (!bundle.trim()) { toastErr(tr('', 'Paste the bundle first'), ''); return; }
  box.innerHTML = xrRunHTML({});
  try {
    const r = await api('/api/xray', { action: 'import', bundle, name: ($('xrImpName') || {}).value || '' });
    await xrRunPlay('xrImpRun', r);
    if (r.status === 'error') toastErr(tr('', 'The link did not come up'), r.error || '');
    else toastOk(tr('', r.updated ? 'Link updated' : 'Link added'), '');
  } catch (e) {
    box.innerHTML = `<div class="xr-err">${esc(e.message)}</div>`;
  }
  loadXray(true);
}

// ---------- Watchdog & Backup (tab-watchdog) ----------
let wdState = { enabled: false, tg_bot_token_masked: '', ports: [] };

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

async function loadWatchdog() {
  if (!isProLicensed('watchdog')) return;
  try {
    const s = await api('/api/watchdog');
    wdState = s;

    // Status hero card: one state (off / ok / bad) colours the shield, the
    // headline and the edge; the toggle and the numbers sit under it.
    const heroState = !s.enabled ? 'off' : (s.status === 'up' ? 'ok' : 'bad');
    const hero = $('wdHero');
    if (hero) hero.dataset.state = heroState;
    if ($('wdHeroState')) $('wdHeroState').textContent = tr('', { off: 'The Watchdog is off', ok: 'The tunnel is healthy', bad: 'The tunnel is down' }[heroState]);
    const ind = $('wdStatusInd');
    if (ind) {
      ind.className = 'status-indicator ' + (s.enabled ? 'active' : 'offline');
      $('wdStatusTxt').textContent = s.enabled ? 'Active' : 'Disabled';
    }
    const tog = $('wdToggleBtn');
    if (tog) {
      tog.textContent = s.enabled ? 'Disable' : 'Enable';
      tog.className = 'hashem-btn ' + (s.enabled ? 'hashem-btn-ghost' : 'hashem-btn-primary');
    }
    const hVal = $('wdHealthVal');
    if (hVal) {
      if (!s.enabled) {
        hVal.innerHTML = '<span class="u-c-dim"><span class="dot wd-dot-off"></span>Disabled</span>';
      } else if (s.status === 'up') {
        hVal.innerHTML = '<span class="u-c-ok"><span class="dot up"></span>Online</span>';
      } else {
        hVal.innerHTML = '<span class="u-c-er"><span class="dot down"></span>Offline</span>';
      }
    }
    const hDet = $('wdHealthDetail');
    if (hDet) hDet.textContent = s.check_result || s.status || tr('', 'Not checked yet');
    const fails = s.consec_fails || 0, limit = s.fail_threshold || 2;
    const fVal = $('wdFailsVal');
    if (fVal) fVal.textContent = fails + ' / ' + limit;
    const pips = $('wdPips');
    if (pips) pips.innerHTML = Array.from({ length: limit }, (_, i) => '<i class="' + (i < fails ? (fails >= limit ? 'full' : 'on') : '') + '"></i>').join('');
    const lVal = $('wdLastCheckVal');
    if (lVal) lVal.textContent = s.last_check || 'Never';

    if ($('wdAutoRestart')) {
      $('wdAutoRestart').checked = !!s.auto_restart;
      $('wdAutoRestart').onchange = async () => {
        try {
          await api('/api/watchdog', { action: 'set-autorestart', auto_restart: $('wdAutoRestart').checked });
          toastOk('Watchdog auto-restart ' + ($('wdAutoRestart').checked ? 'enabled' : 'disabled'));
        } catch(e) {
          toastErr('Failed to update auto-restart', e.message);
        }
      };
    }

    // Telegram card
    if ($('wdBotToken')) $('wdBotToken').value = s.tg_bot_token_masked || '';
    if ($('wdChatId')) $('wdChatId').value = s.tg_chat_id || '';
    $('wdTgForm').classList.toggle('hidden', !NV);
    $('wdTgOpen').classList.toggle('hidden', NV);
    rtRender($('wdRoutePick'), s.tunnels || [], { route: s.tg_route, tunnel_id: s.tg_tunnel_id, tunnel_port: s.tg_tunnel_port }, true);
    $('wdProbeRow').classList.toggle('hidden', NV || rtValue($('wdRoutePick')).route !== 'tunnel');
    const tgTun = s.tg_route === 'tunnel' && (s.tunnels || []).find(x => x.id === s.tg_tunnel_id);
    $('wdTgRouteBadge').textContent = s.tg_route === 'tunnel' ? tr('', 'Tunnel') + (tgTun ? ' · ' + tgTun.name : '') : tr('', s.tg_route === 'direct' ? 'Direct' : 'Automatic');
    $('wdTgRouteBadge').className = s.tg_route === 'tunnel' ? 'badge info' : 'badge';
    $('wdTgSum').textContent = !s.tg_bot_token_masked ? tr('', 'No bot yet: set its token and pair your account in Settings.')
      : s.tg_receivers ? docTpl('Alerts go to {0} chats through the bot {1}.', [s.tg_receivers, s.tg_bot ? '@' + s.tg_bot : s.tg_bot_token_masked.split(':')[0]])
      : tr('', 'Alerts go to no one yet: pair an account or set an alert chat.');

    // Tunnel Auto-Restart Scheduler card
    const rBadge = $('wdRestartBadge');
    const rSel = $('wdRestartHoursSelect');
    const rCustom = $('wdRestartCustomHours');
    const rSub = $('wdRestartStatusSub');
    const rHours = s.restart_every_hours || 0;
    if (rBadge) {
      if (rHours > 0) {
        rBadge.textContent = 'Every ' + rHours + 'h';
        rBadge.className = 'badge ok';
      } else {
        rBadge.textContent = 'Disabled';
        rBadge.className = 'badge';
      }
    }
    if (rSel) {
      const known = [0, 1, 3, 6, 12, 24];
      if (known.includes(rHours)) {
        rSel.value = String(rHours);
        if (rCustom) rCustom.classList.add('hidden');
      } else {
        rSel.value = 'custom';
        if (rCustom) {
          rCustom.value = rHours;
          rCustom.classList.remove('hidden');
        }
      }
    }
    if ($('wdRestartWarn')) $('wdRestartWarn').classList.toggle('hidden', !(rHours > 0));
    if (rSub) {
      rSub.textContent = 'Next restart: ' + (s.next_restart_human || 'Not scheduled') + (s.last_restart_date ? ' · Last run: ' + s.last_restart_date : '');
    }

    // Backup schedule
    $('wdSchedBadge').textContent = s.schedule_human || 'Off';
    $('wdSchedBadge').className = 'badge ' + (s.schedule_mode !== 'off' ? 'info' : '');
    if (s.schedule_mode === 'interval') {
      $('wdSchedInterval').checked = true;
      $('wdSchedHoursGroup').classList.remove('hidden');
      $('wdSchedDailyGroup').classList.add('hidden');
      $('wdSchedHours').value = s.backup_every_hours || 6;
    } else if (s.schedule_mode === 'daily') {
      $('wdSchedDaily').checked = true;
      $('wdSchedHoursGroup').classList.add('hidden');
      $('wdSchedDailyGroup').classList.remove('hidden');
      $('wdSchedDailyAt').value = s.backup_daily_at || '03:00';
    } else {
      $('wdSchedOff').checked = true;
      $('wdSchedHoursGroup').classList.add('hidden');
      $('wdSchedDailyGroup').classList.add('hidden');
    }

    // Backup list
    const bList = $('wdBackupList');
    if (bList) {
      if (!s.backups || s.backups.length === 0) {
        bList.innerHTML = '<div class="qs-hint">No backups stored on disk yet.</div>';
      } else {
        bList.innerHTML = '';
        s.backups.forEach(b => {
          const item = document.createElement('div');
          item.className = 'wd-backup-item';
          item.innerHTML = `
            <div class="wd-backup-meta">
              <span class="wd-backup-name">${esc(b.name)}</span>
              <span class="wd-backup-info">${formatBytes(b.size)} · ${esc(b.time)}</span>
            </div>
            <div class="wd-backup-acts">
              <button class="hashem-btn hashem-btn-secondary u-btn-xs" data-dl="${esc(b.name)}">Download</button>
              <button class="hashem-btn hashem-btn-danger u-btn-xs" data-rst="${esc(b.name)}">Restore</button>
            </div>
          `;
          bList.appendChild(item);
        });
        bList.querySelectorAll('[data-dl]').forEach(btn => {
          btn.onclick = () => {
            download('/api/watchdog/backup-download?f=' + encodeURIComponent(btn.dataset.dl));
          };
        });
        bList.querySelectorAll('[data-rst]').forEach(btn => {
          btn.onclick = () => restoreBackupFile(btn.dataset.rst);
        });
      }
    }

    // Event mini-log
    const eList = $('wdEventLog');
    if (eList) {
      if (!s.recent_events || s.recent_events.length === 0) {
        eList.innerHTML = '<div class="qs-hint">No watchdog events recorded yet.</div>';
      } else {
        eList.innerHTML = '';
        s.recent_events.forEach(ev => {
          const item = document.createElement('div');
          item.className = 'wd-event-item ' + (ev.code === 'E-WD-00' ? 'ok' : 'err');
          item.innerHTML = `
            <span class="wd-event-time">${esc(ev.time)}</span>
            <span class="wd-event-detail">${esc(ev.detail || ev.code)}</span>
          `;
          eList.appendChild(item);
        });
      }
    }
  } catch(e) {
    toastErr('watchdog error', e.message);
  }
}

// Watchdog UI listeners
$('wdToggleBtn').onclick = async () => {
  const act = wdState.enabled ? 'off' : 'on';
  try {
    await api('/api/watchdog', { action: act });
    toastOk(act === 'on' ? 'Watchdog enabled' : 'Watchdog disabled');
    loadWatchdog();
  } catch(e) {
    toastErr('toggle failed', e.message);
  }
};

$('wdTgOpen').onclick = () => { goTab('settings'); const c = $('tgbCard'); if (c) c.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
$('wdShowTokenBtn').onclick = () => {
  const inp = $('wdBotToken');
  inp.type = inp.type === 'password' ? 'text' : 'password';
};

// The route picker's choice in the Telegram card changed: check it at once.
$('wdRoutePick').addEventListener('change', () => {
  const v = rtValue($('wdRoutePick'));
  $('wdProbeRow').classList.toggle('hidden', v.route !== 'tunnel');
  $('wdProbeOut').textContent = '';
  if (v.route === 'tunnel') $('wdProbeBtn').click();
});

// wdSaveTelegram saves what the card shows; false when it cannot.
async function wdSaveTelegram() {
  const botToken = $('wdBotToken').value.trim();
  const chatId = $('wdChatId').value.trim();
  const v = rtValue($('wdRoutePick'));
  const body = { action: 'set-telegram', bot_token: botToken, chat_id: chatId, route: v.route };
  if (v.tunnel_id != null) body.tunnel_id = v.tunnel_id;
  else if (v.tunnel_port) body.tunnel_port = v.tunnel_port;
  try {
    await api('/api/watchdog', body);
    $('wdRoutePick').dataset.touched = '';
    return true;
  } catch (e) {
    toastErr('save failed', e.message);
    return false;
  }
}

$('wdSaveTgBtn').onclick = async () => {
  if (!await wdSaveTelegram()) return;
  toastOk('Telegram settings saved');
  $('wdTgMsg').textContent = 'Saved at ' + new Date().toLocaleTimeString([], tzOpt({}));
  loadWatchdog();
};

$('wdProbeBtn').onclick = () => routeProbe(rtValue($('wdRoutePick')), $('wdProbeOut'), 'telegram');

$('wdTestTgBtn').onclick = async () => {
  const btn = $('wdTestTgBtn');
  btn.disabled = true;
  btn.textContent = 'Testing…';
  // a node's card: the test uses the saved settings, so save what it shows first, or a
  // route or port chosen but not saved yet would be ignored
  if (NV && !await wdSaveTelegram()) { btn.disabled = false; btn.textContent = 'Test Alert'; return; }
  $('wdTgMsg').textContent = tr('', 'Sending a test alert…');
  try {
    const res = await api('/api/watchdog', { action: 'test' });
    toastOk('Telegram test OK', res.detail);
    $('wdTgMsg').textContent = '✓ ' + (res.detail || 'Test alert delivered');
  } catch(e) {
    toastErr('Telegram test failed', e.message);
    $('wdTgMsg').textContent = '✗ ' + e.message;
  }
  btn.disabled = false;
  btn.textContent = 'Test Alert';
};

$('wdSchedOff').onchange = () => {
  $('wdSchedHoursGroup').classList.add('hidden');
  $('wdSchedDailyGroup').classList.add('hidden');
};
$('wdSchedInterval').onchange = () => {
  $('wdSchedHoursGroup').classList.remove('hidden');
  $('wdSchedDailyGroup').classList.add('hidden');
};
$('wdSchedDaily').onchange = () => {
  $('wdSchedHoursGroup').classList.add('hidden');
  $('wdSchedDailyGroup').classList.remove('hidden');
};

$('wdSaveSchedBtn').onclick = async () => {
  let mode = 'off';
  let hours = 0;
  let atTime = '';
  if ($('wdSchedInterval').checked) {
    mode = 'interval';
    hours = parseInt($('wdSchedHours').value) || 6;
  } else if ($('wdSchedDaily').checked) {
    mode = 'daily';
    atTime = $('wdSchedDailyAt').value || '03:00';
  }
  try {
    await api('/api/watchdog', { action: 'set-schedule', mode: mode, hours: hours, at: atTime });
    toastOk('Schedule saved');
    loadWatchdog();
  } catch(e) {
    toastErr('save schedule failed', e.message);
  }
};

// Tunnel Auto-Restart Scheduler listeners
if ($('wdRestartHoursSelect')) {
  $('wdRestartHoursSelect').onchange = () => {
    if ($('wdRestartHoursSelect').value === 'custom') {
      $('wdRestartCustomHours').classList.remove('hidden');
      $('wdRestartCustomHours').focus();
    } else {
      $('wdRestartCustomHours').classList.add('hidden');
    }
  };
}

if ($('wdSaveRestartSchedBtn')) {
  $('wdSaveRestartSchedBtn').onclick = async () => {
    const selVal = $('wdRestartHoursSelect').value;
    let hours = 0;
    if (selVal === 'custom') {
      hours = parseInt($('wdRestartCustomHours').value) || 0;
      if (hours < 1) {
        toastWarn('Invalid hours', 'Please specify a positive integer for custom hours.');
        return;
      }
    } else {
      hours = parseInt(selVal) || 0;
    }
    setBtnLoading($('wdSaveRestartSchedBtn'), true, 'Saving…');
    try {
      const res = await api('/api/watchdog', { action: 'set-restart-schedule', restart_hours: hours });
      toastOk(res.detail || 'Schedule saved');
      loadWatchdog();
    } catch(e) {
      toastErr('Failed to save schedule', e.message);
    } finally {
      setBtnLoading($('wdSaveRestartSchedBtn'), false);
    }
  };
}

if ($('wdRestartTunnelNowBtn')) {
  $('wdRestartTunnelNowBtn').onclick = async () => {
    const ok = await entConfirm({
      title: 'Restart Tunnel Services?',
      body: 'This restarts the GRE interfaces, and on a foreign server its engine too. Connections passing through them drop for a few seconds. The web panel stays online.',
      yesText: 'Restart Tunnel',
      noText: 'Cancel'
    });
    if (!ok) return;
    setBtnLoading($('wdRestartTunnelNowBtn'), true, 'Restarting…');
    try {
      const res = await api('/api/watchdog', { action: 'restart-tunnel-now' });
      toastOk('Tunnel Restarted', res.detail || 'Services refreshed successfully');
      loadWatchdog();
    } catch(e) {
      toastErr('Restart failed', e.message);
    } finally {
      setBtnLoading($('wdRestartTunnelNowBtn'), false);
    }
  };
}

$('wdBackupNowBtn').onclick = async () => {
  const btn = $('wdBackupNowBtn');
  btn.disabled = true;
  btn.textContent = 'Backing up…';
  $('wdBackupNowMsg').textContent = 'Encrypting configuration files…';
  try {
    const res = await api('/api/watchdog', { action: 'backup-now' });
    toastOk('Backup created');
    $('wdBackupNowMsg').textContent = 'Done at ' + new Date().toLocaleTimeString([], tzOpt({}));
    loadWatchdog();
  } catch(e) {
    toastErr('backup failed', e.message);
    $('wdBackupNowMsg').textContent = 'Failed: ' + e.message;
  }
  btn.disabled = false;
  btn.textContent = 'Create Backup Now';
};

// Backup key export (needs the panel password again).
if ($('wdKeyBtn')) $('wdKeyBtn').onclick = async () => {
  const pw = $('wdKeyPass') ? $('wdKeyPass').value : '';
  if (!pw) { toastWarn('Password required', 'Enter the panel password to reveal the backup key.'); return; }
  try {
    const r = await api('/api/watchdog', { action: 'backup-key', password: pw });
    $('wdKeyPass').value = '';
    copyTextSafe(r.key, 'Backup key copied', 'Store it outside this server. Decrypt: ' + r.decrypt);
  } catch (e) { toastErr('Backup key', e.message || String(e)); }
};
async function restoreBackupFile(filename) {
  if (!await entConfirm('Restore Backup ' + filename + '?', 'This will decrypt the backup using your panel password, overwrite existing FRP configs and systemd units, and restart services.', 'Restore')) return;
  try {
    const res = await api('/api/watchdog', { action: 'restore', file: filename });
    toastOk('Backup restored', 'Tunnel services restarted.');
    loadWatchdog();
  } catch(e) {
    toastErr('restore failed', e.message);
  }
}

// ---------- panel TLS (Settings: Let's Encrypt via certbot) ----------
async function tlsRefresh() {
  try {
    const s = await api('/api/tls');
    const dot = $('tlsDot');
    if (dot) {
      dot.className = 'status-indicator set-pill ' + (!s.enabled ? '' : (s.days_left != null && s.days_left < 15 ? 'offline' : 'active'));
      $('tlsDotTxt').textContent = s.enabled ? (s.days_left != null ? s.days_left + ' days left' : 'enabled') : 'no certificate';
    }
    const info = $('tlsInfo');
    if (info) {
      if (s.enabled) {
        const src = { letsencrypt: "Let's Encrypt", custom: 'your own certificate', ip: 'self-signed IP certificate' }[s.source] || (s.issuer || '');
        let txt = (s.source === 'ip' ? 'IP' : 'Domain') + ' <b>' + esc(s.domain || '—') + '</b> · ' + esc(src) + ' · expires <b>' + esc(s.expiry || '') + '</b>' + (s.days_left != null ? ' (' + esc(String(s.days_left)) + ' days)' : '') + '<br>HTTPS: <b>' + esc(s.https_url || '') + '</b><br>HTTP IP access: ' + esc(s.http_url || '');
        if (s.port_conflict) {
          txt += '<br><span class="u-c-er">Port conflict: ' + esc(s.port_conflict_detail || '') + '</span>';
        }
        info.innerHTML = txt;
      } else {
        info.innerHTML = 'No certificate installed yet. Enter the domain above: its A record must point to this server and port 80 must be reachable from the internet. certbot is installed automatically when missing.';
      }
    }
    const msg = $('tlsMsg');
    if (msg) msg.textContent = s.enabled ? ('HTTPS serves on port ' + (s.https_port || 7443) + ' alongside HTTP on ' + (s.http_port || 7777) + '.') : ('HTTPS appears on port ' + (s.https_port || 7443) + ' after the first certificate.');
    const remBtn = $('tlsRemoveBtn');
    if (remBtn) remBtn.style.display = s.enabled ? 'inline-block' : 'none';
    // Renew works the way the certificate was made; a custom one is renewed by its owner
    const renBtn = $('tlsRenewBtn');
    if (renBtn) renBtn.style.display = s.enabled && s.source !== 'custom' ? '' : 'none';
    if (s.enabled && s.expiring_soon) toastWarn('certificate expiring soon', (s.expiry || '') + ' — Renew now or wait for certbot auto-renew.');
    if (s.domain && s.source !== 'ip' && !$('tlsDomain').value) $('tlsDomain').value = s.domain;
  } catch(e) { /* leave placeholder text */ }
}

$('tlsIssueBtn').onclick = async () => {
  const domain = $('tlsDomain').value.trim();
  if (!domain) { toastWarn('domain required', 'Enter the panel domain first (e.g. panel.example.com).'); return; }

  const b = $('tlsIssueBtn');
  b.disabled = true; b.textContent = 'Checking…';
  let skipDNS = false;
  try {
    const chk = await api('/api/tls/check', { domain });
    if (chk.valid_domain === false) {
      toastErr('Invalid domain', 'Enter only the name, e.g. panel.example.com.');
      b.disabled = false; b.textContent = 'Get Certificate';
      return;
    }
    if (chk.port_conflict) {
      toastErr('Port conflict', chk.port_conflict_error || 'Port conflict with active tunnel detected.');
      b.disabled = false; b.textContent = 'Get Certificate';
      return;
    }
    if (chk.dns_ok === false) {
      b.disabled = false; b.textContent = 'Get Certificate';
      // a CDN or NAT can make the lookup differ while Let's Encrypt still reaches this server
      if (!await entConfirm('DNS Does Not Match', (chk.dns_error || 'The domain does not point to this server.') + ' Let\'s Encrypt will fail unless the domain reaches this server on port 80. Try anyway?', 'Try Anyway')) return;
      skipDNS = true;
    }
  } catch(e) { /* proceed if check endpoint unreachable */ }
  b.disabled = false; b.textContent = 'Get Certificate';

  if (!skipDNS && !await entConfirm('Get HTTPS Certificate?', 'Certbot will issue a Let\'s Encrypt certificate for ' + domain + '. HTTP and active tunnels continue running without interruption.', 'Get Certificate')) return;
  b.disabled = true; b.textContent = 'Issuing… (up to 2 min)';
  try {
    const r = await api('/api/tls', {domain, email: $('tlsEmail').value.trim(), skip_dns_check: skipDNS});
    toastOk('certificate installed', 'HTTPS: ' + (r.https_url || ''));
    tlsRefresh();
  } catch(e) { toastErr('certificate failed', e.message); }
  b.disabled = false; b.textContent = 'Get Certificate';
};

$('tlsRenewBtn').onclick = async () => {
  const b = $('tlsRenewBtn'); b.disabled = true; b.textContent = 'Renewing…';
  try {
    const r = await api('/api/tls/renew', {});
    if (r.renewed === false) toastOk('certificate is current', 'Not due for renewal yet (Let\'s Encrypt renews in the last 30 days). Expires: ' + (r.expiry || ''));
    else toastOk('certificate renewed', 'Expires: ' + (r.expiry || ''));
    tlsRefresh();
  } catch(e) { toastErr('renew failed', e.message); }
  b.disabled = false; b.textContent = 'Renew Now';
};

$('tlsRemoveBtn').onclick = async () => {
  if (!await entConfirm('Remove Domain?', 'This will disable HTTPS and return the panel to HTTP (IP:port) access. Active tunnels will NOT be affected.', 'Remove Domain')) return;
  const b = $('tlsRemoveBtn'); b.disabled = true; b.textContent = 'Removing…';
  try {
    const r = await api('/api/tls', { action: 'remove' });
    toastOk('Domain removed', r.message || 'Reverted to HTTP IP access.');
    $('tlsDomain').value = '';
    tlsRefresh();
  } catch(e) { toastErr('remove failed', e.message); }
  b.disabled = false; b.textContent = 'Remove Domain';
};

$('tlsProxyConfBtn').onclick = async () => {
  const domain = $('tlsDomain').value.trim() || 'panel.example.com';
  try {
    const p = await api('/api/tls/proxy-config?domain=' + encodeURIComponent(domain));
    const box = $('tlsProxyBox');
    if (box) {
      $('tlsNginxCode').textContent = p.nginx || '';
      $('tlsCaddyCode').textContent = p.caddy || '';
      box.style.display = 'block';
    }
  } catch(e) { toastErr('Proxy Config Failed', e.message); }
};


async function readFileAsText(f) { return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsText(f); }); }
const _tlsCustomBtn = $('tlsCustomBtn');
if (_tlsCustomBtn) _tlsCustomBtn.onclick = async () => {
  const certTxt = ($('tlsCustomCert') ? $('tlsCustomCert').value : '').trim();
  const keyTxt = ($('tlsCustomKey') ? $('tlsCustomKey').value : '').trim();
  const certF = ($('tlsCustomCertFile') && $('tlsCustomCertFile').files[0]) || null;
  const keyF = ($('tlsCustomKeyFile') && $('tlsCustomKeyFile').files[0]) || null;
  const certP = ($('tlsCustomCertPath') ? $('tlsCustomCertPath').value : '').trim();
  const keyP = ($('tlsCustomKeyPath') ? $('tlsCustomKeyPath').value : '').trim();
  const modes = [certTxt && keyTxt ? 1 : 0, certF && keyF ? 1 : 0, certP && keyP ? 1 : 0].reduce((a, b) => a + b, 0);
  if (modes !== 1) { toastWarn('one input method', 'Paste both PEM texts, or pick both files, or fill both server paths — exactly one way.'); return; }
  if (!await entConfirm('Install Custom Certificate?', 'The pair is validated before install. HTTPS reloads in-process; tunnels keep running.', 'Install')) return;
  const b = $('tlsCustomBtn'); b.disabled = true; b.textContent = 'Installing…';
  try {
    let r;
    if (certF && keyF) {
      const fd = new FormData();
      fd.append('cert', certF, certF.name || 'server.crt');
      fd.append('key', keyF, keyF.name || 'server.key');
      const resp = await fetch(at('/api/tls/custom'), {
        method: 'POST', body: fd,
        headers: {'X-CSRF-Token': getCSRFToken() || ''},
      });
      if (resp.status === 401) { showLogin(); throw new Error('session expired'); }
      r = await resp.json();
      if (!resp.ok) {
        const e = new Error(((r && r.error_code ? '[' + r.error_code + '] ' : '') + (r && (r.error || resp.statusText))) + ((r && r.hint) ? '\n\u21AA ' + r.hint : ''));
        e.code = r && r.error_code; throw e;
      }
      if (r && r.csrf_token) setCSRFToken(r.csrf_token);
    } else if (certP && keyP) {
      r = await api('/api/tls/custom', { cert_path: certP, key_path: keyP });
    } else {
      r = await api('/api/tls/custom', { cert: certTxt, key: keyTxt });
    }
    toastOk('custom certificate installed', 'HTTPS: ' + (r.https_url || '') + (r.expiry ? ' · expires ' + r.expiry : ''));
    tlsRefresh();
  } catch(e) { toastErr('install failed', e.message); }
  b.disabled = false; b.textContent = 'Install Custom Certificate';
};


const _tlsIPBtn = $('tlsIPBtn');
if (_tlsIPBtn) _tlsIPBtn.onclick = async () => {
  const ip = ($('tlsIP') ? $('tlsIP').value : '').trim();
  if (!ip) { toastWarn('IP required', 'Enter this server\'s IP address first.'); return; }
  if (!await entConfirm('Issue Self-signed IP Certificate?', 'HTTPS will serve on the IP with a certificate from the panel\'s own authority. Tunnels keep running.', 'Issue')) return;
  const b = $('tlsIPBtn'); b.disabled = true; b.textContent = 'Issuing…';
  try {
    const r = await api('/api/tls/ip', { ip });
    toastOk('IP certificate installed', 'HTTPS: ' + (r.https_url || '') + (r.expiry ? ' · expires ' + r.expiry : ''));
    tlsRefresh();
  } catch(e) { toastErr('issue failed', e.message); }
  b.disabled = false; b.textContent = 'Issue IP Certificate';
};
const _tlsIPRegenBtn = $('tlsIPRegenBtn');
if (_tlsIPRegenBtn) _tlsIPRegenBtn.onclick = async () => {
  if (!await entConfirm('Regenerate Server Certificate?', 'Only the server certificate rotates — the CA stays the same, so browsers keep trusting it.', 'Regenerate')) return;
  const b = $('tlsIPRegenBtn'); b.disabled = true; b.textContent = 'Regenerating…';
  try {
    const r = await api('/api/tls/ip', { regenerate: true });
    toastOk('certificate regenerated', 'HTTPS: ' + (r.https_url || ''));
    tlsRefresh();
  } catch(e) { toastErr('regenerate failed', e.message); }
  b.disabled = false; b.textContent = 'Regenerate';
};
const _tlsCABtn = $('tlsCABtn');
if (_tlsCABtn) _tlsCABtn.onclick = () => { window.open(at('/api/tls/ip/ca'), '_blank'); };

$('tlsProxyCloseBtn').onclick = () => {
  const box = $('tlsProxyBox');
  if (box) box.style.display = 'none';
};

// ---------- Diagnostics & Doctor (tab-doctor) ----------
let doctorData = null;
let doctorRunning = false;

async function loadDoctor(forceRun = false) {
  if (!isProLicensed('diagnostics')) return;
  try {
    let rep;
    if (forceRun) {
      rep = await api('/api/doctor', { action: 'run' });
    } else {
      rep = await api('/api/doctor');
    }
    renderDoctor(rep);
    loadDoctorExtra();
  } catch(e) {
    toastErr('Diagnostics failed', e.message);
  }
}

// A server template ("Tunnel service {0} is not running") in the panel language.
function docTpl(tpl, args) {
  let s = currentLang === 'fa' ? faText(tpl || '') : (tpl || '');
  (args || []).forEach((a, i) => { s = s.split('{' + i + '}').join(a); });
  return s;
}
// docTpl as HTML: each value is isolated (<bdi>) so IPs, names and numbers keep
// their order inside Persian sentences.
function docTplHTML(tpl, args) {
  const t = currentLang === 'fa' ? faText(tpl || '') : (tpl || '');
  return t.split(/(\{\d+\})/).map(part => {
    const m = /^\{(\d+)\}$/.exec(part);
    return m ? '<bdi>' + esc((args || [])[+m[1]] || '') + '</bdi>' : esc(part);
  }).join('');
}
function docAgo(ts) {
  const t = Date.parse(ts || '');
  if (!t) return '';
  const sec = Math.round((t - Date.now()) / 1000);
  const rtf = new Intl.RelativeTimeFormat(currentLang === 'fa' ? 'fa' : 'en', { numeric: 'auto' });
  if (Math.abs(sec) < 60) return rtf.format(sec, 'second');
  if (Math.abs(sec) < 3600) return rtf.format(Math.round(sec / 60), 'minute');
  if (Math.abs(sec) < 86400) return rtf.format(Math.round(sec / 3600), 'hour');
  return rtf.format(Math.round(sec / 86400), 'day');
}
function docBadge(el, text, cls) {
  if (!el) return;
  el.textContent = tr('', text);
  el.className = 'badge ' + cls;
}
function docSet(id, text) { const el = $(id); if (el) el.textContent = text; }
const DOC_SEV = { critical: ['Critical', 'err'], warning: ['Warning', 'warn'], minor: ['Minor', 'dim'] };
const DOC_RATING = { excellent: ['Excellent', 'ok'], good: ['Good', 'info'], warning: ['Needs attention', 'warn'], critical: ['Critical', 'err'], unset: ['Not set up', 'dim'] };
const DOC_ENGINE = { frp: 'FRP', gre: 'GRE', backhaul: 'Backhaul (no GRE)', 'gre-backhaul': 'Backhaul (with GRE)', 'gre-frp': 'GRE + FRP' };

function renderDoctor(rep) {
  if (!rep) return;
  doctorData = rep;
  // Fresh install: nothing to diagnose yet, so no score, no "issues", no auto-fix.
  // The report knows (a Bagher-only server has no dashboard tunnel); older servers fall back to the dashboard flag.
  const unset = rep.configured === undefined ? window._hashemEmpty === true : !rep.configured;
  const findings = rep.findings || [];
  const crit = findings.filter(f => f.severity === 'critical').length;

  // Hero
  docSet('docScoreVal', !unset && rep.score != null ? rep.score : '—');
  const circle = $('docScoreCircle');
  if (circle) circle.className = 'doc-score-circle ' + (unset ? '' : (rep.rating || ''));
  const rt = DOC_RATING[unset ? 'unset' : rep.rating] || ['Unknown', 'dim'];
  docBadge($('docRatingBadge'), rt[0], rt[1]);
  let summary;
  if (unset) summary = tr('doc_unset', 'No tunnel on this server yet. Diagnostics start once one is set up.');
  else if (!findings.length) summary = tr('', 'Everything checks out. The tunnel is healthy.');
  else if (crit) summary = docTpl(crit === 1 ? '1 critical problem: the tunnel is not working properly. Fix it first.' : '{0} critical problems: the tunnel is not working properly. Fix them first.', [String(crit)]);
  else summary = docTpl(findings.length === 1 ? 'The tunnel works. 1 thing can be improved.' : 'The tunnel works. {0} things can be improved.', [String(findings.length)]);
  docSet('docSummaryMsg', summary);
  const meta = $('docMetaSub');
  if (meta) {
    const parts = [];
    const item = (k, v) => parts.push('<span>' + esc(tr('', k)) + ' <b data-no-i18n>' + esc(v) + '</b></span>');
    if (!unset) {
      item('Engine', DOC_ENGINE[rep.engine] || rep.engine || '—');
      if (rep.role) item('Role', rep.role);
    }
    if (rep.timestamp) item('Checked', docAgo(rep.timestamp));
    if (rep.duration_ms) item('Took', new Intl.NumberFormat(currentLang === 'fa' ? 'fa' : 'en', { style: 'unit', unit: 'second', unitDisplay: 'long', maximumFractionDigits: 1 }).format(rep.duration_ms / 1000));
    meta.innerHTML = parts.join('');
  }
  const fixBtn = $('docFixBtn');
  if (fixBtn) fixBtn.classList.toggle('hidden', unset || !rep.fix_available);
  const copyBtn = $('docCopyBtn');
  if (copyBtn) copyBtn.classList.toggle('hidden', unset || !rep.timestamp);

  // Findings
  const box = $('docIssuesBox');
  docSet('docIssuesCount', unset || !findings.length ? '' : docTpl(findings.length === 1 ? '1 finding' : '{0} findings', [String(findings.length)]));
  if (box) {
    let html = '';
    if (unset) {
      html = '<div class="qs-hint">' + esc(tr('doc_unset', 'No tunnel on this server yet. Diagnostics start once one is set up.')) +
        '</div><button type="button" class="hashem-btn hashem-btn-primary u-mt-12 u-self-start" onclick="goTab(&quot;setup&quot;)">' + esc(tr('onb_go', 'Open Setup')) + '</button>';
    } else if (!findings.length) {
      html = '<div class="doc-ok-line"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M20 6L9 17l-5-5"/></svg><span>' +
        esc(tr('', 'No problems found')) + '</span></div>';
    } else {
      html = findings.map(f => {
        const sev = DOC_SEV[f.severity] || DOC_SEV.minor;
        return '<div class="doc-find"><span class="badge ' + sev[1] + '">' + esc(tr('', sev[0])) + '</span>' +
          '<div class="doc-find-title" data-no-i18n>' + docTplHTML(f.title_tpl || f.title, f.args) + '</div>' +
          (f.fix || f.fix_tpl ? '<div class="doc-find-fix" data-no-i18n>' + docTplHTML(f.fix_tpl || f.fix, f.args) + '</div>' : '') +
          (f.auto ? '<span class="doc-find-auto">✓ ' + esc(tr('', 'Quick Repair fixes this')) + '</span>' : '') + '</div>';
      }).join('');
      if (rep.fix_available) {
        html += '<div class="doc-box-foot"><span class="qs-hint">' + esc(tr('', 'Quick Repair applies the fixes marked above. It never changes tunnel settings.')) + '</span>' +
          '<button class="hashem-btn hashem-btn-primary u-btn-sm" id="docBoxFixBtn" onclick="fixDoctor()"><span>' + esc(tr('', 'Quick Repair')) + '</span></button></div>';
      }
    }
    const le = rep.last_error;
    if (!unset && le && le.code) {
      html += '<div class="doc-lasterr"><span>' + esc(tr('', 'Last tunnel error')) + '</span><code>' + esc(le.code) + '</code>' +
        '<span class="mono" data-no-i18n>' + esc(le.time || '') + '</span><span data-no-i18n>' + esc(le.detail || '') + '</span></div>';
    }
    const notes = rep.notes || [];
    if (!unset && notes.length) html += '<div class="doc-notes">' + notes.map(n => '<span>' + esc(tr('', n)) + '</span>').join('') + '</div>';
    box.innerHTML = html;
  }

  renderDocTunnels(unset ? [] : (rep.tunnels || []), unset ? null : rep.bagher);

  // Latency & jitter: inside the GRE tunnel; else the peer's public IP
  const ping = rep.ping_result || {}, ul = rep.underlay || {};
  const p = ping.tested ? ping : (ul.tested ? ul : null);
  const ms = v => (v || 0).toFixed(1) + ' ms';
  const avg = $('docAvgRttVal');
  if (avg) {
    avg.textContent = !p ? tr('', 'Not measured') : (p.success ? ms(p.avg_rtt) : tr('', 'No reply'));
    avg.classList.toggle('is-muted', !p || !p.success);
  }
  docSet('docPingSub', !p ? tr('', rep.gre_expected === false && !unset ? 'This server has no GRE tunnel to ping through' : 'Ping through the GRE tunnel')
    : (p === ping ? docTpl('Inside the tunnel, to {0}', [ping.target || '']) : docTpl('Outside the tunnel, to the peer public IP {0}', [ul.target || ''])));
  docSet('docLossVal', p ? (p.packet_loss || 0).toFixed(0) + '% (' + (p.received || 0) + '/' + (p.sent || 0) + ')' : '—');
  docSet('docJitterVal', p && p.success ? (p.jitter || 0).toFixed(2) + ' ms' : '—');
  docSet('docMinMaxVal', p && p.success ? (p.min_rtt || 0).toFixed(1) + ' / ' + (p.max_rtt || 0).toFixed(1) + ' ms' : '—');
  docSet('docUnderlayVal', !ul.tested ? '—' : (ul.success ? ms(ul.avg_rtt) + ' · ' + (ul.packet_loss || 0).toFixed(0) + '%' : tr('', 'No reply')));
  const pb = $('docPingBadge');
  if (!p) docBadge(pb, 'Not tested', 'dim');
  else if (!p.success) docBadge(pb, 'No reply', 'err');
  else if (p.packet_loss > 15) docBadge(pb, 'High loss', 'err');
  else if (p.packet_loss > 2 || p.jitter > 25) docBadge(pb, 'Unstable', 'warn');
  else if (p.avg_rtt > 250) docBadge(pb, 'High latency', 'warn');
  else docBadge(pb, 'Good', 'ok');

  // MTU
  const mtu = rep.mtu_result || {}, k = rep.kernel_audit || {};
  const mv = $('docMtuVal');
  if (mv) {
    mv.textContent = !mtu.tested ? tr('', 'Not measured') : (mtu.max_packet ? mtu.max_packet + ' B' : tr('', 'No reply'));
    mv.classList.toggle('is-muted', !mtu.tested || !mtu.max_packet);
  }
  docSet('docMtuSub', mtu.tested ? tr('', 'Largest packet that crosses the tunnel unfragmented') : tr('', rep.gre_expected === false && !unset ? 'Measured on GRE tunnels only' : 'Measured when the peer answers through the tunnel'));
  docSet('docMtuIfVal', mtu.interface ? mtu.interface + ' B' : '—');
  docSet('docMssRecVal', mtu.mss ? String(mtu.mss) : '—');
  const mssEl = $('docMssVal');
  if (mssEl) mssEl.innerHTML = k.mss_rule ? '<span class="badge ok">' + esc(k.mss_rule === 'pmtu' ? 'PMTU' : 'MSS ' + k.mss_rule) + '</span>'
    : '<span class="badge ' + (rep.gre_expected ? 'warn' : 'dim') + '">' + esc(tr('', rep.gre_expected ? 'Missing' : 'Not needed')) + '</span>';
  const mb = $('docMtuBadge');
  if (!mtu.tested) docBadge(mb, 'Not tested', 'dim');
  else if (!mtu.max_packet) docBadge(mb, 'Unknown', 'dim');
  else if (mtu.max_packet >= mtu.interface) docBadge(mb, 'Good', 'ok');
  else docBadge(mb, 'Too large', 'warn');

  // Throughput
  const speed = rep.speed_result || {};
  const sv = $('docSpeedVal');
  if (sv) {
    sv.textContent = speed.tested ? (speed.throughput_mbps || 0).toFixed(1) + ' Mbps' : tr('', 'Not measured');
    sv.classList.toggle('is-muted', !speed.tested);
  }
  docSet('docSpeedSub', speed.detail ? tr('', speed.detail) : tr('', 'iPerf3 through the GRE tunnel'));
  const iv = $('docIperfStatusVal');
  if (iv) iv.innerHTML = speed.server_active ? '<span class="badge ok">' + esc(tr('', 'Listening')) + ' :5201</span>' : '<span class="badge dim">' + esc(tr('', 'Stopped')) + '</span>';
  const sb = $('docSpeedBadge');
  if (!speed.tested) docBadge(sb, 'Not tested', 'dim');
  else if (speed.throughput_mbps > 50) docBadge(sb, 'Fast', 'ok');
  else if (speed.throughput_mbps > 15) docBadge(sb, 'Moderate', 'info');
  else docBadge(sb, 'Slow', 'warn');
  docSet('docIperfTxt', tr('', speed.server_active ? 'Stop iPerf3 Server' : 'Start iPerf3 Server'));
  const ib = $('docIperfBtn');
  if (ib) ib.classList.toggle('hidden', rep.gre_expected === false || unset);

  // Kernel
  docSet('docCongestionVal', k.congestion_alg ? k.congestion_alg.toUpperCase() : '—');
  const on = (ok, yes, no, noCls) => '<span class="badge ' + (ok ? 'ok' : (noCls || 'warn')) + '">' + esc(tr('', ok ? yes : no)) + '</span>';
  const bbr = $('docBbrVal'); if (bbr) bbr.innerHTML = on(k.bbr_enabled, 'On', 'Off');
  const fwd = $('docIpFwdVal');
  if (fwd) fwd.innerHTML = k.ip_forwarding ? on(true, 'On') : on(false, '', rep.gre_expected ? 'Off' : 'Off (not needed)', rep.gre_expected ? 'err' : 'dim');
  docSet('docSomaxVal', k.somaxconn ? String(k.somaxconn) : '—');
  docSet('docNofileVal', k.limit_nofile ? String(k.limit_nofile) : '—');
  const kernelIssues = findings.filter(f => f.area === 'kernel').length;
  docBadge($('docKernelBadge'), kernelIssues ? 'Needs tuning' : 'Tuned', kernelIssues ? 'warn' : 'ok');

  // Reverse-path card: per-peer two-direction diagnosis + fix buttons.
  renderRevPath(rep.revpath || []);
  renderReach(rep, unset);
  renderClock(rep, unset);
}

// Tunnels card: one row per tunnel (service, session, data) plus Bagher.
function renderDocTunnels(tunnels, bagher) {
  const card = $('docTunnelsCard'), box = $('docTunnelsBox');
  if (!card || !box) return;
  const layer = (name, v) => {
    const cls = v === 'ok' ? 'ok' : (v === 'fail' ? 'fail' : '');
    return '<span class="doc-layer ' + cls + '">' + esc(tr('', name)) + '</span>';
  };
  const verdict = v => v === 'PASS' ? '<span class="badge ok">' + esc(tr('', 'Working')) + '</span>'
    : (v === 'FAIL' ? '<span class="badge err">' + esc(tr('', 'Failing')) + '</span>' : '<span class="badge warn">' + esc(tr('', 'Unreachable')) + '</span>');
  let rows = tunnels.map(t => {
    const l = t.layers || {};
    const lat = t.latency_ms >= 0 ? '<span class="doc-tun-lat">' + t.latency_ms + ' ms</span>' : '';
    return '<div class="doc-tun"><div class="doc-tun-name"><span data-no-i18n>' + esc(t.name || ('tunnel-' + t.id)) + '</span> <span class="doc-tun-eng">' +
      esc(DOC_ENGINE[t.engine] || t.engine || '') + '</span></div>' + verdict(t.verdict) +
      '<div class="doc-layers">' + layer('Service', l.service) + layer('Session', l.session) + layer('Data', l.data) + lat + '</div>' +
      (t.verdict !== 'PASS' && t.reason ? '<div class="doc-tun-reason" data-no-i18n>' + esc(t.reason) + '</div>' : '') + '</div>';
  }).join('');
  if (bagher) {
    const ok = bagher.active && bagher.connected;
    rows += '<div class="doc-tun"><div class="doc-tun-name">Bagher <span class="doc-tun-eng">SSH + FRP</span></div>' +
      (ok ? '<span class="badge ok">' + esc(tr('', 'Working')) + '</span>' : '<span class="badge err">' + esc(tr('', 'Failing')) + '</span>') +
      '<div class="doc-layers">' + layer('Service', bagher.active ? 'ok' : 'fail') + layer('Session', bagher.active ? (bagher.connected ? 'ok' : 'fail') : '') +
      (bagher.latency_ms > 0 ? '<span class="doc-tun-lat">' + bagher.latency_ms.toFixed(1) + ' ms</span>' : '') + '</div></div>';
  }
  card.classList.toggle('hidden', !rows);
  box.innerHTML = rows;
}

// Plain-text report for support chats (always English: it is read by whoever helps).
function doctorReportText(rep) {
  const L = [];
  const p = rep.ping_result || {}, u = rep.underlay || {}, m = rep.mtu_result || {}, k = rep.kernel_audit || {}, s = rep.speed_result || {};
  L.push('Hashem Doctor — ' + (rep.timestamp || '') + ' — score ' + rep.score + '/100 (' + rep.rating + ')');
  L.push('Engine: ' + (rep.engine || '-') + ' · Role: ' + (rep.role || '-'));
  if (p.tested) L.push('Tunnel ping ' + p.target + ': ' + (p.success ? p.avg_rtt.toFixed(1) + ' ms, loss ' + p.packet_loss + '%, jitter ' + p.jitter.toFixed(1) + ' ms' : 'no reply'));
  if (u.tested) L.push('Public IP ping ' + u.target + ': ' + (u.success ? u.avg_rtt.toFixed(1) + ' ms, loss ' + u.packet_loss + '%' : 'no reply'));
  if (m.tested) L.push('MTU: interface ' + m.interface + ', largest packet ' + (m.max_packet || 'unknown'));
  if (s.tested) L.push('Throughput: ' + s.throughput_mbps + ' Mbps');
  L.push('Kernel: ' + (k.congestion_alg || '?') + ', MSS ' + (k.mss_rule || 'none') + ', forwarding ' + (k.ip_forwarding ? 'on' : 'off') + ', somaxconn ' + k.somaxconn + ', nofile ' + k.limit_nofile);
  (rep.tunnels || []).forEach(t => L.push('Tunnel ' + t.name + ' [' + t.engine + ']: ' + t.verdict + (t.reason ? ' — ' + t.reason : '')));
  if (rep.bagher) L.push('Bagher: ' + (rep.bagher.active ? 'running' : 'stopped') + ', ' + (rep.bagher.connected ? 'connected' : 'not connected'));
  const f = rep.findings || [];
  L.push(f.length ? 'Findings:' : 'Findings: none');
  f.forEach(x => L.push('- [' + x.severity + '] ' + x.title + (x.fix ? ' → ' + x.fix : '')));
  (rep.notes || []).forEach(n => L.push('Note: ' + n));
  const rc = rep.reach || {}, ck = rep.clock || {};
  if (rc.tested) L.push('Reach: ' + (rc.verdict || 'not judged') + ' — ' + (rc.probes || []).map(p => p.label + ' ' + p.host + ':' + p.port + ' ' + p.state + (p.tls ? ' tls ' + p.tls : '')).join(', '));
  if (ck.tested) L.push('Clock: NTP ' + (ck.ntp || 'unknown') + (ck.peer_known ? ', other server ' + (ck.peer_skew_ms / 1000).toFixed(1) + ' s ± ' + (ck.peer_err_ms / 1000).toFixed(1) + ' s' : ''));
  if (rep.last_error) L.push('Last tunnel error: ' + rep.last_error.code + ' ' + rep.last_error.time + ' ' + (rep.last_error.detail || ''));
  return L.join('\n');
}

// ---- Reverse path (Phase 4): diagnosis cards + dry-run / apply ----
function revVerdictBadge(v) {
  if (v === 'HEALTHY') return '<span class="badge ok"><span class="dot"></span>HEALTHY</span>';
  if (v === 'UNKNOWN') return '<span class="badge dim">UNKNOWN</span>';
  return '<span class="badge warn"><span class="dot"></span>' + esc(v) + '</span>';
}
function renderRevPath(entries) {
  const box = $('docRevPathBox');
  if (!box) return;
  const card = $('docRevPathCard');
  if (card) card.classList.toggle('hidden', !entries || !entries.length); // hubs with peers only
  if (!entries || !entries.length) { box.innerHTML = ''; return; }
  box.innerHTML = entries.map(e => {
    const d = e.diagnosis || {};
    const ev = (d.evidence || []).map(x => '<div class="qs-hint">· ' + esc(x) + '</div>').join('');
    const fix = d.suggested_fix ? '<div class="qs-hint">Fix: ' + esc(d.suggested_fix) + '</div>' : '';
    const btn = (d.verdict && d.verdict !== 'HEALTHY' && d.verdict !== 'UNKNOWN')
      ? '<div class="u-flex u-gap-8 u-mt-8 u-wrap">'
        + '<button class="hashem-btn hashem-btn-secondary u-btn-xs" onclick="revFix(' + e.peer_id + ',false)">Show plan</button>'
        + '<button class="hashem-btn hashem-btn-primary u-btn-xs" onclick="revFix(' + e.peer_id + ',true)">Apply fix</button>'
        + '</div><div class="qs-hint" id="revSteps' + e.peer_id + '"></div>'
      : '';
    return '<div class="det-card u-col-full"><div class="det-head"><span>' + esc(e.name || ('peer-' + e.peer_id)) + '</span>'
      + revVerdictBadge(d.verdict) + '</div>'
      + '<div class="qs-hint">confidence: ' + esc(d.confidence || '?') + ' · checked: ' + esc(e.checked || '?') + '</div>'
      + ev + fix + btn + '</div>';
  }).join('');
}
async function revFix(peerId, apply) {
  const out = $('revSteps' + peerId);
  if (out) out.textContent = apply ? 'Applying…' : 'Planning…';
  try {
    const r = await api('/api/revpath/fix', { peer_id: peerId, apply: !!apply });
    const steps = (r.steps || []).map(s => (s.ok ? '✓ ' : '✗ ') + s.action + ': ' + (s.detail || '')).join('\n');
    const head = r.dry_run ? 'Plan (nothing applied):\n' : ('Before: ' + ((r.before || {}).verdict || '?') + ' → After: ' + ((r.after || {}).verdict || '?') + '\n');
    if (out) out.innerHTML = '<pre class="qs-hint u-pre-wrap">' + esc(head + steps) + '</pre>';
    if (r.after) await loadDoctor(false);
  } catch (e) { if (out) out.textContent = e.message; reportErr('revpath', e); }
}

// ---- Tunnel Health: cached result on open, POST on demand ----
function renderTunnelHealth(res) {
  const box = $('thBox'), meta = $('thMeta');
  if (!box) return;
  const rows = (res && res.tunnels) || [];
  if (meta) meta.textContent = res && res.checked ? tr('', 'Checked') + ' ' + docAgo(res.checked) : tr('', 'Not tested yet');
  if (!rows.length) {
    if (res && res.checked) box.innerHTML = '<div class="qs-hint">' + esc(tr('', 'No tunnels found on this server.')) + '</div>';
    return;
  }
  const layer = (name, v) => '<span class="doc-layer ' + (v === 'ok' ? 'ok' : (v === 'fail' ? 'fail' : '')) + '">' + esc(tr('', name)) + '</span>';
  const verdict = v => v === 'PASS' ? '<span class="badge ok">' + esc(tr('', 'Working')) + '</span>'
    : (v === 'FAIL' ? '<span class="badge err">' + esc(tr('', 'Failing')) + '</span>' : '<span class="badge warn">' + esc(tr('', 'Unreachable')) + '</span>');
  box.innerHTML = rows.map(t => {
    const l = t.layers || {};
    const lat = t.latency_ms >= 0 ? '<span class="doc-tun-lat">' + t.latency_ms + ' ms' + (t.latency_kind ? ' · ' + esc(t.latency_kind) : '') + '</span>' : '';
    return '<div class="doc-tun"><div class="doc-tun-name"><span data-no-i18n>' + esc(t.name || ('tunnel-' + t.id)) + '</span> <span class="doc-tun-eng">' +
      esc(LS_ENGINE[t.engine] || t.engine || '') + '</span></div>' + verdict(t.verdict) +
      '<div class="doc-layers">' + layer('Service', l.service) + layer('Session', l.session) + layer('Data', l.data) + lat + '</div>' +
      (t.reason && t.verdict !== 'PASS' ? '<div class="doc-tun-reason" data-no-i18n>' + esc(t.reason) + '</div>' : '') + '</div>';
  }).join('');
}
async function loadTunnelHealth() {
  try { renderTunnelHealth(await api('/api/tunnel-health?cached=1')); }
  catch (e) { reportErr('tunnel-health', e); }
}
async function runTunnelHealthClick() {
  const btn = $('thRunBtn');
  if (btn) { btn.disabled = true; btn.textContent = tr('', 'Testing…'); }
  try { renderTunnelHealth(await api('/api/tunnel-health/run', {})); }
  catch (e) { toastErr(tr('', 'Tunnel health test failed'), e.message || e); reportErr('tunnel-health', e); }
  finally { if (btn) { btn.disabled = false; btn.textContent = tr('', 'Test All Tunnels'); } }
}
(function initTunnelHealthEvents() {
  const b = $('thRunBtn');
  if (b) b.addEventListener('click', runTunnelHealthClick);
})();


