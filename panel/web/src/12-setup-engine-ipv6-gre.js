// ---- Setup: engine "IPv6 GRE" (Iran side) ----

// g6SetupSync fills the Setup form from the last read: the foreign servers
// this panel already reaches (no bundle needed then), this server's IPv6,
// the default MTU and the progress of the link the form started.
function g6SetupSync() {
  const d = _g6 || {};
  const sel = $('g6Target');
  if (sel) {
    const cur = sel.value;
    const ts = d.targets || [];
    sel.innerHTML = `<option value="bundle">${esc(tr('', 'A new server: paste the bundle there'))}</option>` +
      ts.map(t => `<option value="${t.tunnel}" data-r6="${esc(t.remote6 || '')}">${esc(docTpl('{0} ({1}), over its tunnel', [t.name || tr('', 'tunnel'), t.remote4]))}</option>`).join('');
    if ([...sel.options].some(o => o.value === cur)) sel.value = cur;
    if ($('g6TargetWrap')) $('g6TargetWrap').classList.toggle('hidden', !ts.length);
    g6TargetSync();
  }
  const fill = (id, v) => { const el = $(id); if (el && !el.value && v) el.value = v; };
  fill('g6Local6', d.local6 || (setupDefaults && setupDefaults.local_public6));
  if ($('g6MTU') && d.mtu) $('g6MTU').placeholder = String(d.mtu.default || 1380);
  const out = $('g6SetupJob');
  if (out && _g6SetupLink) {
    const l = (d.links || []).find(x => x.id === _g6SetupLink);
    out.innerHTML = l && l.job ? g6JobBlock(l.job) : '';
    out.classList.toggle('hidden', !(l && l.job));
  }
}

function g6TargetSync() {
  const sel = $('g6Target');
  if (!sel) return;
  const o = sel.selectedOptions[0];
  const bundle = sel.value === 'bundle';
  if ($('g6Remote6') && o && !bundle && o.dataset.r6 && !$('g6Remote6').value) $('g6Remote6').value = o.dataset.r6;
  if ($('g6Remote6')) $('g6Remote6').placeholder = bundle
    ? tr('', 'filled in from the bundle')
    : tr('', 'asked from the foreign panel');
  if ($('sRole').value !== 'foreign' && $('sEngine').value === 'g6fwd') renderSetupLock();
}
if ($('g6Target')) $('g6Target').addEventListener('change', g6TargetSync);
if ($('g6LicOpenBtn')) $('g6LicOpenBtn').onclick = () => openBagherLicModal('g6fwd');

// g6SetupSpec turns Setup's ports ("443, 2083=8443, 10000-10010") into the
// link's: TCP, or TCP and UDP with NAT back; an entry that already names its
// protocol ("1050/udp+nat") is kept as written.
function g6SetupSpec(raw, udp) {
  return raw.split(/[\s,;]+/).filter(Boolean).map(p => /\//.test(p) ? p : p + (udp ? '/both+nat' : '/tcp')).join(', ');
}

async function g6SetupApply() {
  if (!isProLicensed('g6fwd')) { openBagherLicModal('g6fwd'); return; }
  const raw = $('g6Ports').value.trim();
  const w = $('setupWarn');
  w.classList.add('hidden');
  if (!raw) {
    w.textContent = tr('', 'Enter the ports to forward.');
    w.classList.remove('hidden');
    $('g6Ports').focus();
    return;
  }
  const req = {
    action: 'create',
    name: $('g6Name').value.trim(),
    local6: $('g6Local6').value.trim(),
    remote6: $('g6Remote6').value.trim(),
    ports: g6SetupSpec(raw, $('g6Udp').checked),
    mtu: parseInt($('g6MTU').value, 10) || 0,
  };
  const t = $('g6Target') ? $('g6Target').value : 'bundle';
  if (t && t !== 'bundle') req.target = parseInt(t, 10);
  const btn = $('setupBtn');
  const oldTxt = btn.textContent;
  btn.disabled = true;
  btn.innerHTML = '<span class="ent-spinner"></span> ' + esc(tr('', 'Checking…'));
  $('setupBundle').classList.add('hidden');
  $('setupOut').classList.add('hidden');
  try {
    const r = await api('/api/g6fwd', req);
    _g6SetupLink = (r.link && r.link.id) || 0;
    if (r.bundle) {
      renderBundleBox($('setupBundle'), r.bundle);
      toastOk(tr('', 'The link is ready on this side'), tr('', 'Copy the bundle to the foreign server.'));
    } else {
      toastOk(tr('', 'Checking both servers'), tr('', 'The link comes up on both servers once the checks pass.'));
    }
    $('g6Ports').value = '';
    $('g6Name').value = '';
    await loadG6();
    g6Poll();
  } catch (e) {
    w.textContent = e.message;
    w.classList.remove('hidden');
    if (e.code === 'E-LIC-01') openBagherLicModal('g6fwd');
    toastErr(tr('', 'The link was not made'), e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = oldTxt;
    renderSetupLock();
  }
}

