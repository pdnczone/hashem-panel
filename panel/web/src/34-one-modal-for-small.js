// ---- one modal for the small forms (renew, plan, foreign server, kit) ----
function custModal(title, html, yes, onYes) {
  const ov = $('custModal');
  $('custModalTitle').textContent = title;
  $('custModalBody').innerHTML = html + '<div class="xr-err hidden" id="custModalErr" role="alert"></div>';
  const y = $('custModalYes');
  y.textContent = yes || tr('', 'Save');
  y.classList.toggle('hidden', !onYes);
  $('custModalNo').textContent = onYes ? tr('', 'Cancel') : tr('', 'Close');
  const close = () => modalHide(ov);
  y.onclick = async () => {
    const e = $('custModalErr');
    e.classList.add('hidden');
    y.disabled = true;
    try { if (await onYes() !== false) close(); } catch (er) { e.textContent = er.message; e.classList.remove('hidden'); } finally { y.disabled = false; }
  };
  $('custModalNo').onclick = close;
  $('custModalX').onclick = close;
  modalShow(ov, close);
  const f = ov.querySelector('input, textarea, select');
  if (f) f.focus();
}
const custNum = id => { const v = parseFloat(($(id) || {}).value); return isFinite(v) && v > 0 ? v : 0; };
function custChips(forId, vals) {
  return `<div class="lm-chips" data-for="${forId}">${vals.map(([v, l]) => `<button type="button" onclick="$('${forId}').value='${v}'">${esc(l)}</button>`).join('')}</div>`;
}
// custTplPicker: a select that fills the plan fields of prefix p from a
// saved plan (none when there are no templates).
function custTplPicker(p, daysOnly) {
  const t = (_cust && _cust.templates) || [];
  if (!t.length) return '';
  return `<div class="xr-field"><label class="qs-label" for="${p}Tpl">${esc(tr('', 'Plan template'))}</label>
    <select class="hashem-input" id="${p}Tpl" onchange="custTplApply('${p}', this.value, ${daysOnly ? 'true' : 'false'})"><option value="">—</option>
    ${t.map(x => `<option value="${x.id}">${esc(x.name)} · ${esc(custPlanShort(x))}</option>`).join('')}</select></div>`;
}
function custPlanShort(x) {
  return (x.days > 0 ? x.days + ' ' + tr('', 'days') : tr('', 'No end')) + ' · ' + (x.quota_gb > 0 ? x.quota_gb + ' GB' : tr('', 'Unlimited')) +
    ' · ' + (x.rate_mbit > 0 ? x.rate_mbit + ' Mbit/s' : tr('', 'Unlimited'));
}
function custTplApply(p, id, daysOnly) {
  const x = ((_cust && _cust.templates) || []).find(t => String(t.id) === String(id));
  if (!x) return;
  if ($(p + 'Days')) $(p + 'Days').value = x.days;
  if (daysOnly) return;
  if ($(p + 'Quota')) $(p + 'Quota').value = x.quota_gb > 0 ? x.quota_gb : '';
  if ($(p + 'Rate')) $(p + 'Rate').value = x.rate_mbit > 0 ? x.rate_mbit : '';
}
const custPlanFields = (c, p) => `${custTplPicker(p, false)}<div class="xr-fields">
    <div class="xr-field"><label class="qs-label" for="${p}Days">${esc(tr('', 'Days'))}</label>
      <input class="hashem-input" id="${p}Days" type="number" min="0" max="3660" step="1" inputmode="numeric" value="${c.days ?? 30}">
      ${custChips(p + 'Days', [['30', '30'], ['60', '60'], ['90', '90'], ['0', tr('', 'No end')]])}</div>
    <div class="xr-field"><label class="qs-label" for="${p}Quota">${esc(tr('', 'Volume (GB)'))}</label>
      <input class="hashem-input" id="${p}Quota" type="number" min="0" step="any" inputmode="decimal" placeholder="${esc(tr('', 'Unlimited'))}" value="${c.quota_gb > 0 ? c.quota_gb : ''}">
      ${custChips(p + 'Quota', [['50', '50'], ['100', '100'], ['200', '200'], ['', tr('', 'Unlimited')]])}</div>
    <div class="xr-field"><label class="qs-label" for="${p}Rate">${esc(tr('', 'Speed (Mbit/s)'))}</label>
      <input class="hashem-input" id="${p}Rate" type="number" min="0" step="any" inputmode="decimal" placeholder="${esc(tr('', 'Unlimited'))}" value="${c.rate_mbit > 0 ? c.rate_mbit : ''}">
      ${custChips(p + 'Rate', [['20', '20'], ['50', '50'], ['100', '100'], ['', tr('', 'Unlimited')]])}</div>
  </div>
  <div class="qs-hint">${esc(tr('', 'One plan for all of the customer\'s foreign servers: the volume is their sum, the speed is shared. Only users\' traffic is counted.'))}</div>`;

function openCustEdit(id) {
  if (!isProLicensed('customers')) { openBagherLicModal('customers'); return; }
  const c = custFind(id);
  if (!c) return;
  const html = `<div class="xr-fields">
      <div class="xr-field"><label class="qs-label" for="cfName">${esc(tr('', 'Name'))}</label><input class="hashem-input" id="cfName" maxlength="60" value="${esc(c.name)}"></div>
      <div class="xr-field"><label class="qs-label" for="cfAddr">${esc(tr('', 'Address in the kit'))}</label><input class="hashem-input lm-num" id="cfAddr" maxlength="253" placeholder="${esc((_cust && _cust.address) || '')}" value="${esc(c.address || '')}"></div>
    </div>
    <div class="xr-field"><label class="qs-label" for="cfNote">${esc(tr('', 'Note'))}</label><input class="hashem-input" id="cfNote" maxlength="500" value="${esc(c.note || '')}"></div>
    <div class="xr-fields">
      <div class="xr-field"><label class="qs-label" for="cfQuota">${esc(tr('', 'Volume (GB)'))}</label><input class="hashem-input" id="cfQuota" type="number" min="0" step="any" placeholder="${esc(tr('', 'Unlimited'))}" value="${c.quota_gb > 0 ? c.quota_gb : ''}"></div>
      <div class="xr-field"><label class="qs-label" for="cfRate">${esc(tr('', 'Speed (Mbit/s)'))}</label><input class="hashem-input" id="cfRate" type="number" min="0" step="any" placeholder="${esc(tr('', 'Unlimited'))}" value="${c.rate_mbit > 0 ? c.rate_mbit : ''}"></div>
    </div>
    <div class="qs-hint">${esc(tr('', 'The end date changes with Renew. A bigger volume reconnects a customer cut for volume. A new address needs new kits on the foreign servers.'))}</div>`;
  custModal(tr('', 'Edit plan') + ' — ' + c.name, html, tr('', 'Save'), async () => {
    renderCustomers(await api('/api/customers', { action: 'update', id, name: $('cfName').value, note: $('cfNote').value,
      address: $('cfAddr').value.trim(), quota_gb: custNum('cfQuota'), rate_mbit: custNum('cfRate') }));
    toastOk(tr('', 'Plan saved'), c.name);
  });
}
function openCustRenew(id) {
  if (!isProLicensed('customers')) { openBagherLicModal('customers'); return; }
  const c = custFind(id);
  if (!c) return;
  const from = c.expires_at > Date.now() / 1000 ? tr('', 'The new days are added after the current end date.') : tr('', 'The plan starts again from today.');
  const html = `${custTplPicker('cf', true)}<div class="xr-field"><label class="qs-label" for="cfDays">${esc(tr('', 'Days'))}</label>
      <input class="hashem-input" id="cfDays" type="number" min="1" max="3660" step="1" inputmode="numeric" value="${c.days || 30}">
      ${custChips('cfDays', [['30', '30'], ['60', '60'], ['90', '90'], ['365', '365']])}</div>
    <label class="xr-check"><input type="checkbox" id="cfReset" checked> ${esc(tr('', 'Start a new period: used volume back to 0'))}</label>
    <div class="qs-hint">${esc(from)}</div>`;
  custModal(tr('', 'Renew') + ' — ' + c.name, html, tr('', 'Renew'), async () => {
    const days = parseInt($('cfDays').value, 10);
    if (!(days >= 1 && days <= 3660)) throw new Error(tr('', 'Days: 1 to 3660'));
    renderCustomers(await api('/api/customers', { action: 'renew', id, days, reset_usage: $('cfReset').checked }));
    toastOk(tr('', 'Renewed'), c.name);
  });
}
// the customer's history (newest first) and the periods that ended
const CUST_HIST_KIND = { created: 'Created', plan: 'Plan', renew: 'Renewed', cut: 'Cut', resume: 'Resumed', reset: 'Usage reset', reminder: 'Reminder', link: 'Foreign server' };
async function openCustHistory(id) {
  const c = custFind(id);
  if (!c) return;
  let d;
  try { d = await api('/api/customers/history?id=' + id); } catch (e) { toastErr(e.message); return; }
  const h = (d.history || []).slice().reverse();
  const rows = h.length ? h.map(e => `<tr><td class="lm-num">${esc(custDate(e.at))}</td><td>${esc(tr('', CUST_HIST_KIND[e.kind] || e.kind))}</td><td>${esc(e.text)}</td></tr>`).join('')
    : `<tr><td colspan="3">${esc(tr('', 'Nothing yet'))}</td></tr>`;
  const per = (d.periods || []).slice().reverse();
  const ptab = per.length ? `<h4 class="u-mt-16">${esc(tr('', 'Ended periods'))}</h4><div class="table-scroll"><table class="data-table"><thead><tr><th>${esc(tr('', 'From'))}</th><th>${esc(tr('', 'To'))}</th><th>${esc(tr('', 'Used'))}</th></tr></thead><tbody>` +
    per.map(x => `<tr><td class="lm-num">${esc(custDate(x.start))}</td><td class="lm-num">${esc(custDate(x.end))}</td><td class="lm-num">${esc(fmtGB(x.used) + (x.quota_gb > 0 ? ' / ' + fmtGB(x.quota_gb * 1e9) : ''))}</td></tr>`).join('') + '</tbody></table></div>' : '';
  custModal(tr('', 'History') + ' — ' + c.name, `<div class="table-scroll"><table class="data-table"><thead><tr><th>${esc(tr('', 'When'))}</th><th>${esc(tr('', 'What'))}</th><th>${esc(tr('', 'Details'))}</th></tr></thead><tbody>${rows}</tbody></table></div>${ptab}
    <div class="qs-hint">${esc(tr('', 'The last 100 events and 24 periods are kept.'))}</div>`, '', null);
}
// saved plans: the list (remove) and a form for a new one
function openCustTemplates(keepName) {
  if (!isProLicensed('customers')) { openBagherLicModal('customers'); return; }
  const t = (_cust && _cust.templates) || [];
  const list = t.length ? '<div class="lm-list">' + t.map(x => `<div class="cs-tpl"><b>${esc(x.name)}</b> <span class="lm-num">${esc(custPlanShort(x))}</span>
      <button type="button" class="hashem-btn hashem-btn-ghost u-btn-30 u-c-er" onclick="custTplRemove(${x.id})">${esc(tr('', 'Remove'))}</button></div>`).join('') + '</div>'
    : `<div class="qs-hint">${esc(tr('', 'No templates yet: save the plans you sell often.'))}</div>`;
  const html = list + `<h4 class="u-mt-16">${esc(tr('', 'New template'))}</h4>
    <div class="xr-field"><label class="qs-label" for="ctName">${esc(tr('', 'Name'))}</label><input class="hashem-input" id="ctName" maxlength="40" placeholder="${esc(tr('', 'e.g. Gold, 30 days'))}" value="${esc(keepName || '')}"></div>
    <div class="xr-fields">
      <div class="xr-field"><label class="qs-label" for="ctDays">${esc(tr('', 'Days'))}</label>
        <input class="hashem-input" id="ctDays" type="number" min="1" max="3660" step="1" inputmode="numeric" value="30">
        ${custChips('ctDays', [['30', '30'], ['60', '60'], ['90', '90'], ['365', '365']])}</div>
      <div class="xr-field"><label class="qs-label" for="ctQuota">${esc(tr('', 'Volume (GB)'))}</label>
        <input class="hashem-input" id="ctQuota" type="number" min="0" step="any" inputmode="decimal" placeholder="${esc(tr('', 'Unlimited'))}">
        ${custChips('ctQuota', [['50', '50'], ['100', '100'], ['200', '200'], ['', tr('', 'Unlimited')]])}</div>
      <div class="xr-field"><label class="qs-label" for="ctRate">${esc(tr('', 'Speed (Mbit/s)'))}</label>
        <input class="hashem-input" id="ctRate" type="number" min="0" step="any" inputmode="decimal" placeholder="${esc(tr('', 'Unlimited'))}">
        ${custChips('ctRate', [['20', '20'], ['50', '50'], ['100', '100'], ['', tr('', 'Unlimited')]])}</div>
    </div>`;
  custModal(tr('', 'Plan templates'), html, tr('', 'Save template'), async () => {
    const days = parseInt($('ctDays').value, 10);
    if (!(days >= 1 && days <= 3660)) throw new Error(tr('', 'Days: 1 to 3660'));
    renderCustomers(await api('/api/customers', { action: 'template-save', name: $('ctName').value.trim(), days, quota_gb: custNum('ctQuota'), rate_mbit: custNum('ctRate') }));
    toastOk(tr('', 'Template saved'), $('ctName').value.trim());
    setTimeout(openCustTemplates, 50);
  });
}
async function custTplRemove(id) {
  try {
    const keep = $('ctName') ? $('ctName').value : '';
    renderCustomers(await api('/api/customers', { action: 'template-remove', template_id: id }));
    openCustTemplates(keep);
  } catch (e) { toastErr(e.message); }
}
// renew several customers at once (all or none)
function openCustBulkRenew() {
  if (!isProLicensed('customers')) { openBagherLicModal('customers'); return; }
  const list = (_cust && _cust.customers) || [];
  if (!list.length) return;
  const rows = list.map(c => `<label class="xr-check"><input type="checkbox" class="cb-bulk" value="${c.id}"${c.cut === 'expired' || (c.days_left != null && c.days_left <= 7) ? ' checked' : ''}>
      ${esc(c.name)} <small class="lm-num">${esc(c.days_left == null ? tr('', 'No end date') : tr('', 'Days left') + ': ' + c.days_left)}${c.cut ? ' · ' + esc(tr('', 'cut')) : ''}</small></label>`).join('');
  const html = `<div class="qs-hint">${esc(tr('', 'Customers ending within 7 days or ended are ticked. A customer with no end date gets one when renewed.'))}</div><div class="cs-bulk">${rows}</div>
    ${custTplPicker('cb', true)}<div class="xr-field"><label class="qs-label" for="cbDays">${esc(tr('', 'Days'))}</label>
      <input class="hashem-input" id="cbDays" type="number" min="1" max="3660" step="1" inputmode="numeric" value="30">
      ${custChips('cbDays', [['30', '30'], ['60', '60'], ['90', '90'], ['365', '365']])}</div>
    <label class="xr-check"><input type="checkbox" id="cbReset" checked> ${esc(tr('', 'Start a new period: used volume back to 0'))}</label>`;
  custModal(tr('', 'Renew several'), html, tr('', 'Renew'), async () => {
    const ids = [...document.querySelectorAll('.cb-bulk:checked')].map(x => parseInt(x.value, 10));
    if (!ids.length) throw new Error(tr('', 'Choose at least one customer'));
    const days = parseInt($('cbDays').value, 10);
    if (!(days >= 1 && days <= 3660)) throw new Error(tr('', 'Days: 1 to 3660'));
    renderCustomers(await api('/api/customers', { action: 'bulk-renew', ids, days, reset_usage: $('cbReset').checked }));
    toastOk(tr('', 'Renewed'), tr('', '{n} customers').replace('{n}', ids.length));
  });
}
function custExport() { download('/api/customers/export.csv'); }

// a foreign server: lid 0 adds one
function openCustLink(id, lid) {
  if (!isProLicensed('customers')) { openBagherLicModal('customers'); return; }
  const c = custFind(id);
  if (!c) return;
  const l = (c.links || []).find(x => x.id === lid) || { name: '', ports: [], udp: false, engine: 'frp', transport: 'tcp', ctrl_port: 0 };
  const hint = l.engine === 'bagher'
    ? tr('', 'New ports or a new control port need the kit again on the foreign server; a new address needs a new reply code.')
    : l.engine === 'xray' || l.engine === 'xray-direct'
    ? tr('', 'Any change to an Xray link (ports, SNI, transport, control port) needs the new kit on the foreign server.')
    : tr('', 'A new control port, engine or transport needs the kit again on the foreign server; new ports only need it if the server serves them.');
  const html = custLinkFields('cl', l) + (lid ? `<div class="qs-hint">${esc(hint)}</div>` : '');
  custModal((lid ? tr('', 'Edit foreign server') : tr('', 'Add foreign server')) + ' — ' + c.name, html, lid ? tr('', 'Save') : tr('', 'Add'), async () => {
    const body = { action: lid ? 'link-update' : 'link-add', id, link_id: lid, link: custLinkRead('cl') };
    const d = await api('/api/customers', body);
    renderCustomers(d);
    toastOk(lid ? tr('', 'Foreign server saved') : tr('', 'Foreign server added'), c.name);
    if (!lid) {
      const nc = (d.customers || []).find(x => x.id === id);
      const nl = nc && nc.links[nc.links.length - 1];
      if (nl) setTimeout(() => openCustKit(id, nl.id), 50);
    }
  });
}
function custTrOptions(engine, cur) {
  const list = (CUST_ENGINES[engine] || CUST_ENGINES.frp).tr;
  return list.map(t => `<option value="${t}"${cur === t ? ' selected' : ''}>${esc(custTrLabel(engine, t))}</option>`).join('');
}
// custEngineSync: the transports of the chosen engine, the SNI for Xray's
// Reality presets, and UDP where the transport cannot carry it.
function custEngineSync(p, engineChanged) {
  const eng = $(p + 'Eng').value, trSel = $(p + 'Tr');
  if (engineChanged) trSel.innerHTML = custTrOptions(eng, '');
  const t = trSel.value;
  $(p + 'SniBox').classList.toggle('hidden', !((eng === 'xray' || eng === 'xray-direct') && t !== 'kcp'));
  const greOK = custGreOK(eng), gre = $(p + 'Gre');
  $(p + 'GreBox').classList.toggle('hidden', !greOK);
  if (!greOK) gre.checked = false;
  $(p + 'RemoteBox').classList.toggle('hidden', !((CUST_ENGINES[eng] || {}).dials || gre.checked));
  $(p + 'RemoteHint').textContent = gre.checked ? tr('', 'The other end of the GRE tunnel: its public IPv4 address (or a domain that points to it).') : tr('', 'This server connects to it: its IPv4 address or a domain.');
  $(p + 'CtrlLbl').textContent = eng === 'xray-direct' ? tr('', 'Port on the foreign server') : tr('', 'Control port');
  const udp = $(p + 'Udp'), noUdp = eng === 'backhaul' && t !== 'tcp';
  udp.disabled = noUdp;
  if (noUdp) udp.checked = false;
  $(p + 'UdpHint').classList.toggle('hidden', !noUdp);
}
function custLinkFields(p, l) {
  const eng = l.engine || 'frp';
  const esel = Object.keys(CUST_ENGINES).map(e => `<option value="${e}"${eng === e ? ' selected' : ''}>${esc(tr('', CUST_ENGINES[e].label))}</option>`).join('');
  const noUdp = eng === 'backhaul' && l.transport !== 'tcp';
  return `<div class="xr-fields">
      <div class="xr-field"><label class="qs-label" for="${p}Name">${esc(tr('', 'Foreign server name'))}</label><input class="hashem-input" id="${p}Name" maxlength="40" placeholder="${esc(tr('', 'e.g. Frankfurt'))}" value="${esc(l.name || '')}"></div>
      <div class="xr-field"><label class="qs-label" for="${p}Ports">${esc(tr('', 'Users\' ports'))}</label><input class="hashem-input lm-num" id="${p}Ports" placeholder="443, 2083" value="${esc(Array.isArray(l.ports) ? l.ports.join(', ') : (l.ports || ''))}"></div>
    </div>
    <div class="xr-fields">
      <div class="xr-field"><label class="qs-label" for="${p}Eng">${esc(tr('', 'Engine'))}</label><select class="hashem-input" id="${p}Eng" onchange="custEngineSync('${p}', true)">${esel}</select></div>
      <div class="xr-field"><label class="qs-label" for="${p}Tr">${esc(tr('', 'Transport'))}</label><select class="hashem-input" id="${p}Tr" onchange="custEngineSync('${p}', false)">${custTrOptions(eng, l.transport)}</select></div>
    </div>
    <div class="xr-fields">
      <div class="xr-field"><label class="qs-label" for="${p}Ctrl" id="${p}CtrlLbl">${esc(eng === 'xray-direct' ? tr('', 'Port on the foreign server') : tr('', 'Control port'))}</label><input class="hashem-input lm-num" id="${p}Ctrl" type="number" min="1" max="65535" placeholder="${esc(tr('', 'Automatic'))}" value="${l.ctrl_port || ''}"></div>
      <div class="xr-field${(eng === 'xray' || eng === 'xray-direct') && l.transport !== 'kcp' ? '' : ' hidden'}" id="${p}SniBox"><label class="qs-label" for="${p}Sni">${esc(tr('', 'Reality SNI'))}</label><input class="hashem-input" id="${p}Sni" maxlength="253" placeholder="${esc(tr('', 'Automatic'))}" value="${esc(l.sni || '')}"></div>
    </div>
    <div class="${custGreOK(eng) ? '' : 'hidden'}" id="${p}GreBox">
      <label class="xr-check"><input type="checkbox" id="${p}Gre"${l.gre ? ' checked' : ''} onchange="custEngineSync('${p}', false)"> ${esc(tr('', 'Inside a GRE tunnel'))}</label>
      <div class="qs-hint">${esc(tr('', 'The foreign server reaches the control port through GRE; over GRE this server takes nothing else.'))}</div>
    </div>
    <div class="xr-fields${(CUST_ENGINES[eng] || {}).dials || l.gre ? '' : ' hidden'}" id="${p}RemoteBox">
      <div class="xr-field"><label class="qs-label" for="${p}Remote">${esc(tr('', 'Foreign server address'))}</label><input class="hashem-input lm-num" id="${p}Remote" maxlength="253" placeholder="203.0.113.5" value="${esc(l.remote || '')}">
      <div class="qs-hint" id="${p}RemoteHint">${esc(l.gre ? tr('', 'The other end of the GRE tunnel: its public IPv4 address (or a domain that points to it).') : tr('', 'This server connects to it: its IPv4 address or a domain.'))}</div></div>
    </div>
    <label class="xr-check"><input type="checkbox" id="${p}Udp"${l.udp && !noUdp ? ' checked' : ''}${noUdp ? ' disabled' : ''}> ${esc(tr('', 'UDP too (games, calls, QUIC)'))}</label>
    <div class="qs-hint${noUdp ? '' : ' hidden'}" id="${p}UdpHint">${esc(tr('', 'Backhaul carries UDP on the TCP transport only.'))}</div>`;
}
const custLinkRead = p => ({ name: $(p + 'Name').value, ports: $(p + 'Ports').value, engine: $(p + 'Eng').value, transport: $(p + 'Tr').value,
  sni: $(p + 'Sni').value.trim(), remote: $(p + 'Remote').value.trim(), ctrl_port: parseInt($(p + 'Ctrl').value, 10) || 0, udp: $(p + 'Udp').checked,
  gre: custGreOK($(p + 'Eng').value) && $(p + 'Gre').checked });

async function custLinkRemove(id, lid) {
  const c = custFind(id);
  if (!c) return;
  const l = (c.links || []).find(x => x.id === lid) || {};
  if (!await entConfirm(tr('', 'Remove this foreign server?'), tr('', 'Its tunnel stops now and its ports are freed. The customer\'s other foreign servers keep working.'), tr('', 'Remove'))) return;
  try {
    renderCustomers(await api('/api/customers', { action: 'link-remove', id, link_id: lid }));
    toastOk(tr('', 'Foreign server removed'), l.name || c.name);
  } catch (e) { toastErr(tr('', 'Failed'), e.message); }
}
async function custAction(action, id) {
  const c = custFind(id);
  if (!c) return;
  if (action !== 'cut' && action !== 'remove' && !isProLicensed('customers')) { openBagherLicModal('customers'); return; }
  const ask = {
    cut: [tr('', 'Pause this customer?'), tr('', 'Their tunnels stop and their users are cut off until you resume.'), tr('', 'Pause')],
    reset: [tr('', 'Reset the used volume?'), tr('', 'The customer\'s used volume goes back to 0. A customer cut for volume comes back now.'), tr('', 'Reset usage')],
    remove: [tr('', 'Remove this customer?'), tr('', 'Their tunnels stop for good and their ports are freed. This cannot be undone.'), tr('', 'Remove')],
  }[action];
  if (ask && !await entConfirm(...ask)) return;
  try {
    renderCustomers(await api('/api/customers', { action, id }));
    toastOk({ cut: tr('', 'Paused'), resume: tr('', 'Resumed'), reset: tr('', 'Usage reset'), remove: tr('', 'Customer removed') }[action], c.name);
  } catch (e) { toastErr(tr('', 'Failed'), e.message); }
}

// a Bagher link: the customer's reply code (their sshd's port and host keys)
function openCustReply(id, lid) {
  if (!isProLicensed('customers')) { openBagherLicModal('customers'); return; }
  const c = custFind(id);
  const l = ((c && c.links) || []).find(x => x.id === lid) || {};
  const html = `<p class="qs-hint">${esc(tr('', 'After the kit, the customer\'s installer prints a reply code (hsr1.…). Paste it here: this server then logs in to their server, trusting only the host keys in the code.'))}</p>
    <textarea class="hashem-input lm-num" id="custReplyCode" rows="5" placeholder="hsr1.…" spellcheck="false"></textarea>`;
  custModal(tr('', 'Reply code') + ' — ' + ((c && c.name) || '') + (l.name ? ' · ' + l.name : ''), html, tr('', 'Save'), async () => {
    const d = await api('/api/customers', { action: 'link-reply', id, link_id: lid, reply: $('custReplyCode').value.trim() });
    renderCustomers(d);
    toastOk(tr('', 'Reply code saved'), (c && c.name) || '');
  });
}

// ---- the kit: what the customer runs on a foreign server ----
function custKitEngine(k) {
  return { backhaul: 'Backhaul v0.7.2', xray: 'Xray-core v26.3.27', 'xray-direct': 'Xray-core v26.3.27' }[k.engine] || 'FRP v' + k.frp;
}
function custKitManualHint(k) {
  if (k.engine === 'backhaul') return tr('', 'For a foreign server that already runs Backhaul v0.7.2: run backhaul -c with this file.');
  if (k.engine === 'xray' || k.engine === 'xray-direct') return tr('', 'For a foreign server that already runs Xray-core v26.3.27: run xray run -c with this file.');
  if (k.engine === 'bagher') return tr('', 'The steps in the file, then frpc v{v}. Without the installer, send the seller the reply code\'s parts by hand.').replace('{v}', k.frp);
  return tr('', 'For a foreign server that already runs frpc v{v}: run frpc -c with this file.').replace('{v}', k.frp);
}
async function openCustKit(id, lid) {
  const c = custFind(id);
  let k;
  try { k = await api('/api/customers/kit?id=' + id + '&link=' + lid); } catch (e) { toastErr(tr('', 'Failed'), e.message); return; }
  const l = ((c && c.links) || []).find(x => x.id === lid) || {};
  const block = (bid, title, text, hint) => `<div class="cs-srv"><div class="cs-srv-h"><b>${esc(title)}</b>
      <button type="button" class="hashem-btn hashem-btn-secondary u-btn-30" onclick="copyTextSafe($('${bid}').textContent, ${jsArg(tr('', 'Copied'))}, ${jsArg(title)})">${esc(tr('', 'Copy'))}</button></div>
      <pre class="cs-code" id="${bid}">${esc(text)}</pre>${hint ? `<div class="qs-hint">${esc(hint)}</div>` : ''}</div>`;
  const html = `<p class="qs-hint">${esc(tr('', 'Send this to the customer. On the foreign server, as root, they run the command below; their service must listen on the same ports there. Users then connect to this server.'))}</p>
    <div class="cs-facts"><span>${esc(tr('', 'Server'))} <b class="lm-num">${esc(k.address)}</b></span><span>${esc(tr('', 'Control port'))} <b class="lm-num">${esc(String(k.ctrl_port))} · ${esc(custEngLabel(k))}</b></span><span>${esc(tr('', 'Users\' ports'))} <b class="lm-num">${esc((k.ports || []).join(', '))}</b></span></div>
    ${block('ckOne', tr('', 'One command (recommended)'), k.oneliner, tr('', 'It installs {e} from its official release (checksum verified) and keeps the tunnel running. Running it again updates the tunnel.').replace('{e}', custKitEngine(k)))}
    ${block('ckToml', tr('', 'Manual setup: {f}').replace('{f}', k.manual_name || 'frpc.toml'), k.manual, custKitManualHint(k))}
    ${c ? block('ckStatus', tr('', 'Status page for the customer'), custStatusURL(c), tr('', 'Days left, volume used and server state, in Persian and English. Anyone with the link can see it.')) : ''}`;
  custModal(tr('', 'Kit') + ' — ' + ((c && c.name) || '') + (l.name ? ' · ' + l.name : ''), html, '', null);
}

