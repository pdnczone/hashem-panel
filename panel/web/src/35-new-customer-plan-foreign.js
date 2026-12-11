// ---- new customer: plan, foreign servers, review ----
function openCustWizard() {
  if (!isProLicensed('customers')) { openBagherLicModal('customers'); return; }
  _custWiz = { step: 1, name: '', note: '', address: '', days: 30, quota_gb: 0, rate_mbit: 0, links: [{ name: '', ports: [], udp: false, engine: 'frp', transport: 'tcp', ctrl_port: 0 }] };
  custWizRender();
  const w = $('custWizard');
  if (w && w.scrollIntoView) w.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function custWizClose() { _custWiz = null; $('custWizard').innerHTML = ''; loadCustomers(); }
function custWizRender() {
  const w = _custWiz;
  const titles = ['Customer and plan', 'Foreign servers', 'Review'];
  const nav = `<ol class="xr-wiz-nav">${titles.map((t, i) => `<li class="${i + 1 === w.step ? 'on' : i + 1 < w.step ? 'done' : ''}">${esc(tr('', t))}</li>`).join('')}</ol>`;
  const body = [null, custWizStep1, custWizStep2, custWizStep3][w.step]();
  $('custWizard').innerHTML = `<div class="xr-wiz">
    <div class="xr-wiz-h"><b>${esc(tr('', 'New customer'))}</b>
      <button type="button" class="hashem-btn hashem-btn-ghost u-btn-30" onclick="custWizClose()">${esc(tr('', 'Cancel'))}</button></div>
    ${nav}${body}<div class="xr-err hidden" id="custWizErr" role="alert"></div></div>`;
  const f = $('custWizard').querySelector('input');
  if (f && w.step < 3) f.focus();
}
function custWizStep1() {
  const w = _custWiz;
  return `<div class="xr-fields">
      <div class="xr-field"><label class="qs-label" for="cwName">${esc(tr('', 'Customer name'))}</label><input class="hashem-input" id="cwName" maxlength="60" placeholder="${esc(tr('', 'e.g. Ali (shop)'))}" value="${esc(w.name)}"></div>
      <div class="xr-field"><label class="qs-label" for="cwNote">${esc(tr('', 'Note (only you see it)'))}</label><input class="hashem-input" id="cwNote" maxlength="500" placeholder="${esc(tr('', 'e.g. paid by card, Telegram @ali'))}" value="${esc(w.note)}"></div>
    </div>
    ${custPlanFields(w, 'cw')}
    <details class="xr-adv"><summary>${esc(tr('', 'Address in the kit'))}</summary><div class="xr-field cs-adv">
      <input class="hashem-input lm-num" id="cwAddr" maxlength="253" placeholder="${esc((_cust && _cust.address) || '')}" value="${esc(w.address)}">
      <div class="qs-hint">${esc(tr('', 'What the foreign servers dial: this server\'s public IP by default, or a domain that points to it.'))}</div></div></details>
    <div class="xr-wiz-foot"><span></span><button type="button" class="hashem-btn hashem-btn-primary" onclick="custWizGo(2)">${esc(tr('', 'Next'))}</button></div>`;
}
function custWizStep2() {
  const w = _custWiz;
  const rows = w.links.map((l, i) => `<div class="cs-srv"><div class="cs-srv-h"><b>${esc(tr('', 'Foreign server') + ' ' + (i + 1))}</b>
      ${w.links.length > 1 ? `<button type="button" class="hashem-btn hashem-btn-ghost u-btn-30" onclick="custWizDrop(${i})">${esc(tr('', 'Remove'))}</button>` : ''}</div>
      ${custLinkFields('cw' + i, l)}</div>`).join('');
  return `<p class="qs-hint">${esc(tr('', 'One entry per foreign server the customer owns. Users connect to these ports on this server; the customer\'s service listens on the same ports on the foreign server. Each port can be sold once on this server.'))}</p>
    <div class="cs-srvs">${rows}</div>
    <div><button type="button" class="hashem-btn hashem-btn-secondary u-btn-30" onclick="custWizAdd()">${esc(tr('', 'Add another foreign server'))}</button></div>
    <div class="xr-wiz-foot"><button type="button" class="hashem-btn hashem-btn-ghost" onclick="custWizGo(1)">${esc(tr('', 'Back'))}</button><button type="button" class="hashem-btn hashem-btn-primary" onclick="custWizGo(3)">${esc(tr('', 'Next'))}</button></div>`;
}
function custWizStep3() {
  const w = _custWiz;
  const plan = [
    [tr('', 'Days'), w.days > 0 ? String(w.days) : tr('', 'No end')],
    [tr('', 'Volume'), w.quota_gb > 0 ? w.quota_gb + ' GB' : tr('', 'Unlimited')],
    [tr('', 'Speed'), w.rate_mbit > 0 ? w.rate_mbit + ' Mbit/s' : tr('', 'Unlimited')],
  ];
  const srv = w.links.map((l, i) => `<li><b>${esc(l.name || tr('', 'Foreign server') + ' ' + (i + 1))}</b> <span class="lm-num">${esc(String(l.ports))}</span> · ${esc(custEngLabel(l))}${l.udp ? ' · TCP+UDP' : ''}</li>`).join('');
  return `<div class="cs-review"><div class="cs-facts">${plan.map(([k, v]) => `<span>${esc(k)} <b class="lm-num">${esc(v)}</b></span>`).join('')}</div>
      <b>${esc(w.name)}</b>${w.note ? `<span class="qs-hint">${esc(w.note)}</span>` : ''}
      <ul class="xr-list">${srv}</ul>
      <p class="qs-hint">${esc(tr('', 'On Create the tunnels start on this server right away and wait for the foreign servers. Next you get the kit to send the customer.'))}</p></div>
    <div class="xr-wiz-foot"><button type="button" class="hashem-btn hashem-btn-ghost" onclick="custWizGo(2)">${esc(tr('', 'Back'))}</button><button type="button" class="hashem-btn hashem-btn-primary" id="custWizCreate" onclick="custWizCreate()">${esc(tr('', 'Create'))}</button></div>`;
}
function custWizRead() {
  const w = _custWiz;
  if (w.step === 1) {
    w.name = $('cwName').value.trim(); w.note = $('cwNote').value.trim(); w.address = $('cwAddr').value.trim();
    const d = parseInt($('cwDays').value, 10);
    w.days = isFinite(d) ? d : 0;
    w.quota_gb = custNum('cwQuota'); w.rate_mbit = custNum('cwRate');
  }
  if (w.step === 2) w.links = w.links.map((_, i) => custLinkRead('cw' + i));
}
function custWizProblem() {
  const w = _custWiz;
  if (w.step === 1) {
    if (!w.name) return tr('', 'Enter the customer\'s name.');
    if (w.days < 0 || w.days > 3660) return tr('', 'Days: 1 to 3660');
  }
  if (w.step === 2) {
    const seen = {};
    for (const [i, l] of w.links.entries()) {
      const ps = String(l.ports).split(/[\s,]+/).filter(Boolean);
      if (!ps.length) return tr('', 'Enter the users\' ports of foreign server {n}.').replace('{n}', i + 1);
      for (const p of ps) {
        const n = +p;
        if (!(n >= 1 && n <= 65535 && String(n) === p)) return tr('', 'Not a port: {p}').replace('{p}', p);
        if (seen[n]) return tr('', 'Port {n} is listed twice: each port can be sold once on this server.').replace('{n}', n);
        seen[n] = 1;
      }
    }
  }
  return '';
}
function custWizGo(step) {
  custWizRead();
  if (step > _custWiz.step) {
    const msg = custWizProblem();
    if (msg) { const e = $('custWizErr'); e.textContent = msg; e.classList.remove('hidden'); return; }
  }
  _custWiz.step = step;
  custWizRender();
}
function custWizAdd() { custWizRead(); _custWiz.links.push({ name: '', ports: [], udp: false, engine: 'frp', transport: 'tcp', ctrl_port: 0 }); custWizRender(); }
function custWizDrop(i) { custWizRead(); _custWiz.links.splice(i, 1); custWizRender(); }
async function custWizCreate() {
  const w = _custWiz, btn = $('custWizCreate');
  btn.disabled = true;
  try {
    const d = await api('/api/customers', { action: 'create', name: w.name, note: w.note, address: w.address, days: w.days,
      quota_gb: w.quota_gb, rate_mbit: w.rate_mbit, links: w.links.map(l => ({ ...l, ports: String(l.ports) })) });
    _custWiz = null;
    $('custWizard').innerHTML = '';
    renderCustomers(d);
    toastOk(tr('', 'Customer created'), w.name);
    const c = (d.customers || []).find(x => x.id === d.created);
    if (c && c.links.length) openCustKit(c.id, c.links[0].id);
  } catch (e) {
    const er = $('custWizErr'); er.textContent = e.message; er.classList.remove('hidden');
    btn.disabled = false;
  }
}

