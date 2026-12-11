// ---- a link: its live scene and actions ----

function xrLane(cls, bps, live) {
  if (!live) return '';
  const d = flowDur(bps);
  if (!d) return `<i class="tv-lane ${cls} idle"></i>`;
  const ph = -((Date.now() / 1000) % d);
  return `<i class="tv-lane ${cls}" style="--d:${d}s;--p:${ph.toFixed(2)}s"><b></b><b></b><b></b><b></b></i>`;
}

// xrWire is the short line between the users (or the service) and a server.
const xrWire = live => `<i class="xr-wire${live ? ' live' : ''}"></i>`;

// xrScene draws users -> Iran == tunnel == foreign -> service. o: {state:
// ok|warn|down|off, mode, here: iran|foreign, iranSub, forSub, up, dn (bytes/s
// Iran->foreign and back, null when unknown), tags, meta, ports}
function xrScene(o) {
  const live = o.state !== 'down' && o.state !== 'off';
  const busy = live && ((o.up || 0) >= 1024 || (o.dn || 0) >= 1024);
  const rev = o.mode === 'reverse';
  const here = esc(tr('', 'this server'));
  const node = (side, ico, far, sub) => `<div class="tv-node"><span class="tv-ico${far ? ' far' : ''}">${ico}</span>
      <b>${esc(tr('', side === 'iran' ? 'Iran' : 'Foreign'))}</b><small data-no-i18n>${esc(sub || '')}</small>${o.here === side ? `<em>${here}</em>` : ''}</div>`;
  return `<div class="tv xr-scene ${live ? 'tv-on' : 'tv-off'}${o.state === 'warn' ? ' tv-warn' : ''}${o.state === 'off' ? ' xr-paused' : ''}">
    <div class="xr-end"><span class="tv-ico">${ICO_USERS}</span>${esc(tr('', 'Users'))}</div>
    ${xrWire(busy)}
    ${node('iran', ICO_SRV, false, o.iranSub)}
    <div class="tv-link">
      <div class="xr-dial${rev ? ' rev' : ''}">${xrArrow('')}<span>${esc(tr('', rev ? 'the foreign server dials Iran' : 'Iran dials the foreign server'))}</span></div>
      <div class="tv-tag">${(o.tags || []).filter(t => t && t[0]).map(t => `<span class="${t[1] || ''}" ${t[2] ? '' : 'data-no-i18n'}>${esc(t[0])}</span>`).join('')}</div>
      <div class="xr-pipe"><div class="tv-pipe" role="img" aria-label="${esc(tr('', live ? 'Tunnel connected' : 'Tunnel down'))}">
        ${xrLane('tv-u', o.up, live)}${xrLane('tv-d', o.dn, live)}
        ${live ? '' : '<span class="tv-break" aria-hidden="true"><svg viewBox="0 0 12 12"><path d="M3 3l6 6M9 3l-6 6"/></svg></span>'}
      </div>${o.cdn ? `<span class="xr-cdn" role="img" aria-label="Cloudflare" title="Cloudflare">${ICO_CLOUD}</span>` : ''}</div>
      <div class="tv-meta">${(o.meta || []).join('')}</div>
    </div>
    ${node('foreign', ICO_GLOBE, true, o.forSub)}
    ${xrWire(busy)}
    <div class="xr-end"><span class="tv-ico">${ICO_APP}</span>${esc(tr('', 'Service'))}<small class="u-mono" data-no-i18n>127.0.0.1</small></div>
  </div>`;
}

// xrTags: what the link is, and what a censor sees on the wire.
function xrTags(p) {
  const tags = [];
  const wire = ['VLESS', { raw: 'RAW', xhttp: 'XHTTP', grpc: 'gRPC', ws: 'WS', httpupgrade: 'HTTPUpgrade', kcp: 'mKCP' }[p.transport] || p.transport];
  if (p.security === 'reality') wire.push('Reality'); else if (p.security === 'tls') wire.push('TLS');
  if (p.vision) wire.push('Vision');
  tags.push([wire.join(' · '), 'eng']);
  if (p.cdn && p.sni) tags.push([tr('', 'through Cloudflare as') + ' ' + p.sni, 'mask', true]);
  else if (p.security !== 'none' && p.sni) tags.push([tr('', 'looks like') + ' ' + p.sni, 'mask', true]);
  else if (p.transport === 'kcp') tags.push([tr('', 'encrypted UDP'), 'mask', true]);
  return tags;
}

function xrLinkCard(l, compact) {
  const h = l.health || {};
  const iran = l.side === 'iran';
  const link = l.disabled ? 'off' : (h.link || 'checking');
  const state = link === 'up' ? 'ok' : (link === 'listening' || link === 'checking') ? 'warn' : link === 'off' ? 'off' : 'down';
  const r = linkRate('xray-' + l.id, l.rx, l.tx, _xray.counters_at);
  // rx/tx are this server's: on Iran rx comes from the foreign server.
  const up = r ? (iran ? r.up : r.dn) : null, dn = r ? (iran ? r.dn : r.up) : null;
  const meta = [];
  if (h.ping_ms > 0) meta.push(`<span class="tv-lat" data-no-i18n>${esc(tr('', 'ping'))} ${h.ping_ms.toFixed(h.ping_ms < 10 ? 1 : 0)} ms</span>`);
  if (state !== 'down' && state !== 'off' && r) meta.push(`<span class="tv-dn">↓ ${esc(fmtRate(dn))}</span><span class="tv-up">↑ ${esc(fmtRate(up))}</span>`);
  if (state === 'down') meta.push(`<span class="tv-err">${esc(tr('', 'No connection'))}</span>`);
  if (link === 'listening') meta.push(`<span>${esc(tr('', 'the Iran server checks this link'))}${h.conns ? ' · ' + h.conns + ' ' + esc(tr('', 'connections')) : ''}</span>`);
  // the tunnel port sits on the server that listens: foreign (direct) or Iran (reverse)
  const rev = l.mode === 'reverse', tp = ' :' + l.tunnel_port;
  const iranAddr = iran ? (_xray.public_ip || '') : (l.remote || ''), forAddr = iran ? (l.remote || '') : '';
  const scene = xrScene({
    state, mode: l.mode, here: l.side, up, dn, meta, tags: xrTags(l.profile || {}), cdn: !!(l.profile || {}).cdn,
    iranSub: iranAddr + (rev ? tp : ''), forSub: forAddr + (rev ? '' : tp),
  });
  const badge = { ok: ['ok', 'Connected'], warn: ['warn', link === 'listening' ? 'Ready' : 'Checking…'], down: ['err', 'No connection'], off: ['dim', 'Stopped'] }[state];
  const ports = compactPorts(l.ports).map(p => `<span class="tv-port" data-no-i18n>${esc(p)}</span>`).join('');
  const err = (state === 'down' && h.error) ? `<div class="xr-err" data-no-i18n>${esc(tr('', h.error))}</div>` : '';
  const head = `<b data-no-i18n>${esc(l.name || (tr('', 'Link') + ' ' + l.id))}</b>
      <span class="badge ${badge[0]}"><span class="dot"></span>${esc(tr('', badge[1]))}</span>
      <small>Xray · ${esc(tr('', l.mode === 'reverse' ? 'Reverse' : 'Direct'))} · ${esc(tr('', iran ? 'Iran end' : 'foreign end'))}</small>
      <span class="xr-grow"></span>`;
  // the Tunnel tab's copy: the picture, and the way to the full card
  if (compact) {
    return `<div class="xr-link">
    <div class="xr-link-h">${head}
      <button type="button" class="hashem-btn hashem-btn-secondary u-btn-30" onclick="gotoXrayLink(${l.id})">${esc(tr('', 'Open in the Xray tab'))}</button></div>
    ${scene}${err}</div>`;
  }
  return `<div class="xr-link" id="xrLink${l.id}">
    <div class="xr-link-h">
      ${head}
      ${iran ? `<button type="button" class="hashem-btn hashem-btn-secondary u-btn-30" onclick="xrShowBundle(${l.id})">${esc(tr('', 'Bundle'))}</button>
        <button type="button" class="hashem-btn hashem-btn-secondary u-btn-30" onclick="xrWizEdit(${l.id})">${esc(tr('', 'Edit'))}</button>` : ''}
      ${l.disabled
        ? `<button type="button" class="hashem-btn hashem-btn-secondary u-btn-30" onclick="xrAct('start', ${l.id})">${esc(tr('', 'Start'))}</button>`
        : `<button type="button" class="hashem-btn hashem-btn-ghost u-btn-30" onclick="xrAct('apply', ${l.id})">${esc(tr('', 'Restart'))}</button>
           <button type="button" class="hashem-btn hashem-btn-ghost u-btn-30" onclick="xrAct('stop', ${l.id})">${esc(tr('', 'Stop'))}</button>`}
      <button type="button" class="hashem-btn hashem-btn-ghost u-btn-30" onclick="xrRemove(${l.id})">${esc(tr('', 'Remove'))}</button>
    </div>
    ${scene}
    <div class="tv-ports"><span class="tv-ports-k">${esc(tr('', 'Forwarded'))}</span>${ports}${l.udp ? '<span class="tv-port more">+UDP</span>' : ''}</div>
    ${err}
    ${iran ? '' : `<div class="qs-hint">${esc(tr('', 'Its settings come from the Iran server: change them there and paste the new bundle here.'))}</div>`}
    <div id="xrOut${l.id}"></div>
  </div>`;
}

async function xrInstall() {
  try {
    await api('/api/xray', { action: 'install' });
    toastOk(tr('', 'Installing Xray-core'), tr('', 'This takes a minute; the tab shows its progress.'));
  } catch (e) { toastErr(tr('', 'Install failed'), e.message); }
  loadXray(true);
}

async function xrAct(action, id) {
  // looked up each time: the 4 s refresh may have redrawn the card meanwhile
  const out = () => $('xrOut' + id);
  const put = html => { const o = out(); if (o) { o.innerHTML = html; delete o.dataset.bundle; } };
  put(action === 'stop' ? '' : xrRunHTML({}));
  try {
    const r = await api('/api/xray', { action, id });
    if (r.steps) await xrRunPlay('xrOut' + id, r);
    else put('');
    if (r.status === 'error') toastErr(tr('', 'The link did not come up'), r.error || '');
  } catch (e) {
    put(`<div class="xr-err">${esc(e.message)}</div>`);
  }
  xrayHealthSoon();
}

// xrayHealthSoon: refresh shortly (the server checks health in the background).
function xrayHealthSoon() { setTimeout(() => loadXray(true), 1200); }

async function xrRemove(id) {
  const l = ((_xray && _xray.links) || []).find(x => x.id === id) || {};
  if (!await entConfirm(tr('', 'Remove this Xray link?'), tr('', 'Its service and config are deleted on this server. Remove it on the other server too.'), tr('', 'Remove'))) return;
  try {
    await api('/api/xray', { action: 'remove', id });
    toastOk(tr('', 'Link removed'), l.name || '');
  } catch (e) { toastErr(tr('', 'Remove failed'), e.message); }
  loadXray(true);
}

async function xrShowBundle(id) {
  const out = $('xrOut' + id);
  if (!out) return;
  if (out.dataset.bundle) { out.innerHTML = ''; delete out.dataset.bundle; return; }
  try {
    const r = await api('/api/xray', { action: 'bundle', id });
    out.dataset.bundle = '1';
    out.innerHTML = xrBundleHTML(r.bundle, 'xrB' + id);
  } catch (e) { out.innerHTML = `<div class="xr-err">${esc(e.message)}</div>`; }
}

function xrBundleHTML(bundle, id) {
  return `<div class="xr-sub">
    <label class="qs-label" for="${id}">${esc(tr('', 'Bundle for the foreign server'))}</label>
    <textarea class="hashem-input xr-bundle" id="${id}" readonly data-no-i18n>${esc(bundle)}</textarea>
    <div class="xr-bar"><button type="button" class="hashem-btn hashem-btn-primary u-btn-30" onclick="xrCopy('${id}')">${esc(tr('', 'Copy bundle'))}</button>
      <span class="qs-hint">${esc(tr('', 'On the foreign server: Xray tab, Paste a bundle. It carries the link\'s keys, so keep it private.'))}</span></div>
  </div>`;
}

function xrCopy(id) { const t = $(id); if (t) copyTextSafe(t.value, tr('', 'Copied'), tr('', 'Paste it in the Xray tab on the foreign server.')); }

// ---- bringing a link up, step by step ----

// xrRunHTML: the steps. res {} = the server is working (first step
// spinning); shown = how many of res.steps to show (the next one spins).
function xrRunHTML(res, shown) {
  const steps = (res && res.steps) || [];
  const n = shown == null ? steps.length : shown;
  const spin = res && (shown != null ? shown < steps.length : !steps.length) ? n : -1;
  return `<ol class="xr-run">${XR_STEPS.map(([k, label], i) => {
    const s = i < n ? steps.find(x => x.key === k) : null;
    const cls = s ? (s.ok ? 'ok' : s.wait ? 'wait' : 'bad') : i === spin ? 'go' : '';
    const detail = s && s.detail ? `<small data-no-i18n>${esc(tr('', s.detail))}</small>` : '';
    return `<li class="${cls}"><i></i><span>${esc(tr('', label))}${detail}</span></li>`;
  }).join('')}</ol>`;
}

// xrRunPlay shows a result's steps one after another, as the server went,
// in the element with id boxId (found again each step: it may be redrawn).
async function xrRunPlay(boxId, res) {
  const n = (res.steps || []).length;
  for (let i = 0; i <= n; i++) {
    const box = $(boxId);
    if (!box) return;
    box.innerHTML = xrRunHTML(res, i);
    if (i < n) await new Promise(r => setTimeout(r, 260));
  }
}

