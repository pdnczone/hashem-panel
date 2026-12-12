// ---- the wizard (Iran server) ----

function xrPresetOf(name) {
  const defs = (_xray && _xray.preset_defs) || {};
  return JSON.parse(JSON.stringify(defs[name] || defs.reality || { transport: 'raw', security: 'reality', vision: true }));
}

function xrWizOpen() {
  _xrCheck = null;
  _xrWiz = { step: 1, mode: 'direct', preset: 'reality', profile: xrPresetOf('reality'), remote: '', ports: '', udp: false,
    tunnel_port: 443, name: '', public_ip: (_xray && _xray.public_ip) || '', expert: '' };
  xrWizRender();
}

function xrWizEdit(id) {
  const l = ((_xray && _xray.links) || []).find(x => x.id === id);
  if (!l) return;
  _xrCheck = null;
  _xrWiz = { step: 2, id, mode: l.mode, preset: (l.profile && l.profile.preset) || '', profile: JSON.parse(JSON.stringify(l.profile || {})),
    remote: l.remote || '', ports: (l.ports || []).join(', '), udp: !!l.udp, tunnel_port: l.tunnel_port, name: l.name || '',
    public_ip: (_xray && _xray.public_ip) || '', listen: l.listen || '', expert: l.expert ? JSON.stringify(l.expert, null, 2) : '' };
  xrWizRender();
  const w = $('xrayWizard');
  if (w && w.scrollIntoView) w.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function xrWizClose() { _xrWiz = null; $('xrayWizard').innerHTML = ''; loadXray(true); }

function xrWizRender() {
  const w = _xrWiz;
  const titles = ['Direction', 'Settings', 'Review', 'Connect'];
  const nav = `<ol class="xr-wiz-nav">${titles.map((t, i) => `<li class="${i + 1 === w.step ? 'on' : i + 1 < w.step ? 'done' : ''}">${esc(tr('', t))}</li>`).join('')}</ol>`;
  const body = [null, xrWizStep1, xrWizStep2, xrWizStep3, xrWizStep4][w.step]();
  $('xrayWizard').innerHTML = `<div class="xr-wiz">
    <div class="xr-wiz-h"><b>${esc(tr('', w.id ? 'Edit link' : 'New Xray tunnel'))}</b>
      <button type="button" class="hashem-btn hashem-btn-ghost u-btn-30" onclick="xrWizClose()">${esc(tr('', w.step === 4 ? 'Done' : 'Cancel'))}</button></div>
    ${nav}${body}</div>`;
  if (w.step === 2) xrWizCheckSoon();
}

function xrWizGo(step) {
  if (_xrWiz.step === 2) {
    xrWizRead();
    if (step > 2) {
      const msg = xrWizProblem();
      if (msg) { toastErr(tr('', 'Check the settings'), msg); return; }
    }
  }
  _xrWiz.step = step;
  xrWizRender();
}

// Step 1: who dials whom.
function xrWizStep1() {
  const w = _xrWiz;
  const card = (mode, title, why, tag) => `<button type="button" class="xr-choice${w.mode === mode ? ' on' : ''}" onclick="xrWizMode('${mode}')" aria-pressed="${w.mode === mode}">
      ${tag ? `<span class="xr-tagline">${esc(tr('', tag))}</span>` : ''}
      <b>${esc(tr('', title))}</b>
      <span class="xr-mini${mode === 'reverse' ? ' rev' : ''}"><span class="tv-ico">${ICO_SRV}</span>${esc(tr('', 'Iran'))}${xrArrow('xr-arrow')}${esc(tr('', 'Foreign'))}<span class="tv-ico far">${ICO_GLOBE}</span></span>
      <small>${esc(tr('', why))}</small>
    </button>`;
  return `<div class="xr-choices">
      ${card('direct', 'Direct', 'The Iran server connects to the foreign server. The usual choice.', 'Recommended')}
      ${card('reverse', 'Reverse', 'The foreign server connects to the Iran server. Use it when the Iran server cannot reach the foreign one, or its connections out get cut.', '')}
    </div>
    <div class="xr-wiz-foot"><span></span><button type="button" class="hashem-btn hashem-btn-primary" onclick="xrWizGo(2)">${esc(tr('', 'Next'))}</button></div>`;
}

function xrWizMode(mode) {
  _xrWiz.mode = mode;
  // XHTTP suits a link the foreign server keeps open to Iran
  if (!_xrWiz.id && mode === 'reverse' && _xrWiz.preset === 'reality') xrWizPresetSet('xhttp');
  if (!_xrWiz.id && mode === 'direct' && _xrWiz.preset === 'xhttp') xrWizPresetSet('reality');
  xrWizRender();
}

function xrWizPresetSet(name) {
  // a disguise site carries over between Reality presets only (not a CDN domain)
  const old = _xrWiz.profile || {};
  _xrWiz.preset = name;
  _xrWiz.profile = xrPresetOf(name);
  if (_xrWiz.profile.security === 'reality' && old.security === 'reality') _xrWiz.profile.sni = old.sni || '';
  if (_xrWiz.profile.cdn && !XR_CDN_PORTS.includes(_xrWiz.tunnel_port)) _xrWiz.tunnel_port = 443;
}

// xrWizRefresh redraws the settings after a choice that changes which fields apply.
function xrWizRefresh() {
  xrWizRead();
  _xrWiz.advOpen = true;
  if (_xrWiz.profile.cdn && !XR_CDN_PORTS.includes(_xrWiz.tunnel_port)) _xrWiz.tunnel_port = 443;
  xrWizRender();
}

function xrWizPreset(name) { xrWizRead(); xrWizPresetSet(name); xrWizRender(); }

// Step 2: the profile, the servers and the ports.
function xrWizStep2() {
  const w = _xrWiz, p = w.profile || {};
  const rev = w.mode === 'reverse';
  const meter = (label, n) => `<span>${esc(tr('', label))}</span><span>${[1, 2, 3, 4, 5].map(i => `<i class="${i <= n ? 'on' : ''}"></i>`).join('')}</span>`;
  const presets = Object.keys(XR_PRESETS).map(k => {
    const x = XR_PRESETS[k];
    const rec = (k === 'reality' && !rev) || (k === 'xhttp' && rev);
    return `<button type="button" class="xr-choice${w.preset === k ? ' on' : ''}" onclick="xrWizPreset('${k}')" aria-pressed="${w.preset === k}">
      ${rec ? `<span class="xr-tagline">${esc(tr('', 'Recommended'))}</span>` : ''}
      <b data-no-i18n>${esc(x.name)}</b><code data-no-i18n>${esc(x.wire)}</code>
      <span class="xr-meter">${meter('Speed', x.meter[0])}${meter('Stealth', x.meter[1])}${meter('Stability', x.meter[2])}</span>
      <small>${esc(tr('', x.hint))}</small></button>`;
  }).join('');
  const f = (id, label, val, ph, hint, extra) => `<div class="xr-field"><label class="qs-label" for="${id}">${esc(tr('', label))}</label>
      <input class="hashem-input u-ltr u-mono" id="${id}" value="${esc(val == null ? '' : String(val))}" placeholder="${esc(ph || '')}" autocomplete="off" ${extra || ''}>
      ${hint ? `<div class="qs-hint" id="${id}Hint">${hint}</div>` : `<div class="qs-hint" id="${id}Hint"></div>`}</div>`;
  const reality = p.security === 'reality', cdn = !!p.cdn;
  const sniList = ((_xray && _xray.sni) || {})[rev ? 'reverse' : 'direct'] || [];
  // where the domain's DNS record points: the server the CDN connects to
  const origin = rev ? (w.public_ip || tr('', "this server's IP")) : (w.remote || tr('', "the foreign server's IP"));
  const cdnHTML = !cdn ? '' : `<div class="xr-fields">
      ${f('xrSni', 'Domain on Cloudflare', p.sni, 'tun.example.com', esc(tr('', 'A domain or subdomain whose DNS is on Cloudflare.')))}
      ${f('xrAddr', 'Clean Cloudflare IP (optional)', p.address, '104.16.0.1', esc(tr('', 'The address the dialing server connects to. Empty: the domain itself.')))}
    </div>
    <div class="xr-note info">${ICO_INFO}<div class="xr-note-body"><b>${esc(tr('', 'On Cloudflare'))}</b>
      <ol class="xr-list">
        <li>${esc(tr('', 'DNS: an A record for the domain to'))} <bdi class="u-mono" data-no-i18n>${esc(origin)}</bdi>, ${esc(tr('', 'with the proxy on (orange cloud).'))}</li>
        <li>${esc(tr('', 'SSL/TLS mode: Full (not Full strict). The link uses a certificate the panel makes for the domain.'))}</li>
        <li>${esc(tr('', 'Network: turn on WebSockets or gRPC if you pick those transports in the advanced settings.'))}</li>
      </ol></div></div>`;
  return `<div class="xr-presets">${presets}</div>
    <div class="xr-fields">
      ${f('xrRemote', rev ? 'Foreign server IP (optional)' : 'Foreign server IP or domain', w.remote, '198.51.100.10', esc(tr('', rev
        ? 'Only to show and count its traffic: in reverse mode the foreign server connects here.'
        : cdn ? "It goes in the domain's DNS record; the Iran server connects through Cloudflare." : 'The Iran server connects to it.')))}
      ${rev ? f('xrPubIP', "This server's public IP", w.public_ip, '203.0.113.5', esc(tr('', 'The foreign server connects to this address.'))) : ''}
      ${f('xrPorts', 'Ports to forward', w.ports, '2053, 8080', esc(tr('', 'Users connect to these ports here; each reaches the same port on the foreign server (your 3x-ui inbounds).')), 'inputmode="numeric"')}
      ${cdn ? `<div class="xr-field"><label class="qs-label" for="xrTunnel">${esc(tr('', rev ? 'Tunnel port on this server' : 'Tunnel port on the foreign server'))}</label>
        <select class="hashem-input u-ltr" id="xrTunnel">${XR_CDN_PORTS.map(x => `<option value="${x}"${x === w.tunnel_port ? ' selected' : ''}>${x}</option>`).join('')}</select>
        <div class="qs-hint" id="xrTunnelHint">${esc(tr('', 'Cloudflare passes HTTPS only on these ports.'))}</div></div>`
        : f('xrTunnel', rev ? 'Tunnel port on this server' : 'Tunnel port on the foreign server', w.tunnel_port, '443', esc(tr('', '443 looks most like normal HTTPS.')), 'inputmode="numeric"')}
      ${f('xrName', 'Name (optional)', w.name, 'Frankfurt', '')}
      <div class="xr-field"><span class="qs-label">${esc(tr('', 'UDP'))}</span>
        <label class="xr-check"><input type="checkbox" id="xrUdp" ${w.udp ? 'checked' : ''}> ${esc(tr('', 'Forward UDP too (games, calls, QUIC)'))}</label></div>
    </div>
    ${reality ? `<div class="xr-field">
      <label class="qs-label" for="xrSni">${esc(tr('', 'Disguise site (SNI)'))}</label>
      <div class="xr-bar"><input class="hashem-input u-ltr u-mono xr-grow" id="xrSni" value="${esc(p.sni || '')}" placeholder="${esc(sniList[0] || '')}" autocomplete="off">
        <button type="button" class="hashem-btn hashem-btn-secondary u-btn-30" onclick="xrSniTest()">${esc(tr('', 'Find a working site'))}</button></div>
      <div class="qs-hint">${esc(tr('', rev ? 'Reality borrows this site\'s TLS handshake on the Iran server, so it must open from Iran (TLS 1.3 with h2). The test runs from this server.' : 'Reality borrows this site\'s TLS handshake: a censor sees a visit to it. It must work from Iran (TLS 1.3 with h2); the test runs from this server.'))}</div>
      <div class="xr-sni" id="xrSniOut"></div></div>` : ''}
    ${cdnHTML}
    ${xrAdvHTML(w)}
    <div class="xr-wiz-foot">
      ${w.id ? '<span></span>' : `<button type="button" class="hashem-btn hashem-btn-ghost" onclick="xrWizGo(1)">${esc(tr('', 'Back'))}</button>`}
      <button type="button" class="hashem-btn hashem-btn-primary" onclick="xrWizGo(3)">${esc(tr('', 'Next'))}</button></div>`;
}

// xrAdvHTML: every setting of the profile, closed by default.
function xrAdvHTML(w) {
  const p = w.profile || {}, o = (_xray && _xray.options) || {};
  const sel = (id, label, list, val, none, extra) => `<div class="xr-field"><label class="qs-label" for="${id}">${esc(tr('', label))}</label>
      <select class="hashem-input" id="${id}" ${extra || ""}>${none ? `<option value="">${esc(tr('', none))}</option>` : ''}${(list || []).map(v => `<option value="${esc(v)}"${String(v) === String(val) ? ' selected' : ''}>${esc(v)}</option>`).join('')}</select></div>`;
  const inp = (id, label, val, ph, hint) => `<div class="xr-field"><label class="qs-label" for="${id}">${esc(tr('', label))}</label>
      <input class="hashem-input u-ltr u-mono" id="${id}" value="${esc(val == null || val === 0 ? '' : String(val))}" placeholder="${esc(ph || '')}" autocomplete="off">${hint ? `<div class="qs-hint">${esc(tr('', hint))}</div>` : ''}</div>`;
  const chk = (id, label, on) => `<label class="xr-check"><input type="checkbox" id="${id}" ${on ? 'checked' : ''}> ${esc(tr('', label))}</label>`;
  const fr = p.fragment || {}, k = p.kcp || {}, nz = p.noise || {};
  const t = p.transport;
  return `<details class="xr-adv"${w.advOpen ? ' open' : ''} ontoggle="if(_xrWiz)_xrWiz.advOpen=this.open">
    <summary>${esc(tr('', 'Advanced settings'))}</summary>
    <div class="xr-adv-body">
      <h5>${esc(tr('', 'Transport'))}</h5>
      <div class="xr-fields">
        ${sel('xaTransport', 'Transport', o.transports, t, '', 'onchange="xrWizRefresh()"')}
        ${sel('xaSecurity', 'Security', o.securities, p.security, '', 'onchange="xrWizRefresh()"')}
        ${t === 'xhttp' || t === 'ws' || t === 'httpupgrade' || t === 'grpc' ? inp('xaPath', t === 'grpc' ? 'gRPC service name' : 'Path', p.path, t === 'grpc' ? 'random if empty' : '/random if empty') : ''}
        ${t === 'xhttp' ? sel('xaMode', 'XHTTP mode', o.xhttp_modes, p.xhttp_mode || 'auto') : ''}
        ${t !== 'kcp' && t !== 'raw' ? inp('xaHost', 'HTTP Host', p.host, '') : ''}
        <div class="xr-field"><span class="qs-label">Vision</span>${chk('xaVision', 'Vision flow (raw + Reality/TLS)', p.vision)}</div>
      </div>
      ${p.security === 'reality' ? `<h5>Reality</h5><div class="xr-fields">
        ${sel('xaFp', 'Fingerprint', o.fingerprints, p.fingerprint || 'chrome')}
        ${inp('xaTarget', 'Target (host:port)', p.target, (p.sni || 'site') + ':443', 'Where Reality takes the handshake from; the SNI on port 443 when empty.')}
        ${inp('xaSpider', 'SpiderX', p.spider_x, '/')}
        ${sel('xaXver', 'PROXY protocol to the target', ['0', '1', '2'], String(p.xver || 0))}
      </div>` : ''}
      ${p.security === 'tls' ? `<h5>TLS</h5><div class="xr-fields">
        ${p.cdn ? '' : inp('xaSniTLS', 'TLS server name', p.sni, 'tun.example.com', 'The panel makes a certificate for this name and the dialing end trusts only that one.')}
        <div class="xr-field"><span class="qs-label">CDN</span><label class="xr-check"><input type="checkbox" id="xaCDN" ${p.cdn ? 'checked' : ''} onchange="xrWizRefresh()"> ${esc(tr('', 'Through a CDN (Cloudflare)'))}</label></div>
        ${inp('xaCert', 'Your own certificate file (optional)', p.cert_file, '/etc/ssl/tun.crt', 'On the server end. Empty: the panel\'s own certificate.')}
        ${inp('xaKey', 'Your own key file (optional)', p.key_file, '/etc/ssl/tun.key')}
      </div>` : ''}
      ${t === 'kcp' ? `<h5>mKCP</h5><div class="xr-fields">
        ${inp('xaKMTU', 'MTU', k.mtu, '1350')}${inp('xaKTTI', 'TTI (ms)', k.tti, '20')}${inp('xaKUp', 'Upload capacity (MB/s)', k.up, '20')}${inp('xaKDown', 'Download capacity (MB/s)', k.down, '100')}
        <div class="xr-field"><span class="qs-label">${esc(tr('', 'Congestion control'))}</span>${chk('xaKCong', 'On', k.congestion)}</div></div>
      <h5>${esc(tr('', 'Noise (anti-DPI, on the dialing end)'))}</h5>
      <div class="xr-fields">
        ${sel('xaNzType', 'Noise packets', ['rand', 'str', 'hex', 'base64'], nz.type || '', 'Off', 'onchange="xrWizRefresh()"')}
        ${nz.type === 'rand' ? inp('xaNzLen', 'Length (bytes)', nz.length, '10-60') : nz.type ? inp('xaNzPkt', 'Packet', nz.packet, nz.type === 'hex' ? 'deadbeef' : nz.type === 'base64' ? 'aGVsbG8=' : 'hello') : ''}
        ${nz.type ? inp('xaNzDelay', 'Delay (ms)', nz.delay, '10-20') + inp('xaNzCount', 'How many', nz.count, '1', 'Sent before the first real packet to each address; the other end drops them.') : ''}
      </div>` : ''}
      <h5>${esc(tr('', 'Connection'))}</h5>
      <div class="xr-fields">
        ${inp('xaMux', 'Mux concurrency (0 = off)', p.mux, '0', 'Not with Vision or in reverse mode.')}
        ${inp('xaPre', 'Pre-connect (connections kept ready)', p.preconnect, '4', 'Direct mode over raw, WS or HTTPUpgrade: the dialing end keeps connections open ahead of time, so a new user connection skips the handshake (lower ping). -1 = off. Needs this version on both servers.')}
        ${inp('xaRev', 'Reverse connections', p.rev_conns, '4', 'Reverse mode: how many connections the foreign server keeps open to Iran (1-16). Users are spread over them, so one download does not slow the others.')}
        ${sel('xaCong', 'TCP congestion', o.congestions, p.congestion, 'System default')}
        ${inp('xaMark', 'Socket mark', p.mark, '0')}
        <div class="xr-field"><span class="qs-label">${esc(tr('', 'Sockets'))}</span>${chk('xaTFO', 'TCP Fast Open', p.tfo)}${chk('xaMPTCP', 'Multipath TCP', p.mptcp)}</div>
        ${inp('xaListen', 'Listen address for the users\' ports', w.listen, '0.0.0.0')}
      </div>
      ${t !== 'kcp' ? `<h5>${esc(tr('', 'Fragment (anti-DPI, on the dialing end)'))}</h5>
      <div class="xr-fields">
        ${inp('xaFrPk', 'Packets', fr.packets, 'tlshello', 'tlshello or a range like 1-3; empty = off')}
        ${inp('xaFrLen', 'Length', fr.length, '100-200')}
        ${inp('xaFrDelay', 'Delay (ms)', fr.delay, '10-20')}
      </div>` : ''}
      <div class="xr-field"><label class="qs-label" for="xaExpert">${esc(tr('', 'Expert JSON (merged over the generated config)'))}</label>
        <textarea class="hashem-input xr-json" id="xaExpert" spellcheck="false" placeholder='{"outbounds": [{"tag": "tunnel", "streamSettings": {"sockopt": {"tcpKeepAliveIdle": 30}}}]}' data-no-i18n>${esc(w.expert || '')}</textarea>
        <div class="qs-hint">${esc(tr('', 'Objects merge key by key; inbounds and outbounds merge by tag. Xray checks the result before it is used. This server only.'))}</div></div>
    </div></details>`;
}

// xrWizRead copies the step 2 inputs into the wizard.
function xrWizRead() {
  const w = _xrWiz;
  if (!w || w.step !== 2 || !$('xrPorts')) return;
  const v = id => { const el = $(id); return el ? el.value.trim() : undefined; };
  const n = id => { const s = v(id); if (s === undefined) return undefined; const x = parseInt(s, 10); return isNaN(x) ? 0 : x; };
  const c = id => { const el = $(id); return el ? el.checked : undefined; };
  w.remote = v('xrRemote') || '';
  if ($('xrPubIP')) w.public_ip = v('xrPubIP');
  w.ports = v('xrPorts') || '';
  w.tunnel_port = n('xrTunnel') || 0;
  w.name = v('xrName') || '';
  w.udp = !!c('xrUdp');
  const p = w.profile = w.profile || {};
  if ($('xrSni')) p.sni = v('xrSni');
  if (!$('xaTransport')) return;
  const before = p.transport + '/' + p.security;
  p.transport = v('xaTransport'); p.security = v('xaSecurity');
  if ($('xaPath')) p.path = v('xaPath');
  if ($('xaMode')) p.xhttp_mode = v('xaMode');
  if ($('xaHost')) p.host = v('xaHost');
  p.vision = !!c('xaVision');
  if ($('xaFp')) { p.fingerprint = v('xaFp'); p.target = v('xaTarget'); p.spider_x = v('xaSpider'); p.xver = n('xaXver'); }
  if ($('xaSniTLS')) p.sni = v('xaSniTLS');
  if ($('xaCert')) { p.cert_file = v('xaCert'); p.key_file = v('xaKey'); p.cdn = !!c('xaCDN'); }
  if ($('xrAddr')) p.address = v('xrAddr');
  if (p.security !== 'tls') p.cdn = false;
  if (p.transport !== 'kcp') p.noise = null; // noise rides on UDP only
  if ($('xaKMTU')) p.kcp = Object.assign(p.kcp || {}, { mtu: n('xaKMTU'), tti: n('xaKTTI'), up: n('xaKUp'), down: n('xaKDown'), congestion: !!c('xaKCong') });
  if ($('xaNzType')) {
    const t = v('xaNzType');
    p.noise = !t ? null : { type: t, length: v('xaNzLen') || (t === 'rand' ? '10-60' : ''), packet: v('xaNzPkt') || '',
      delay: v('xaNzDelay') || '', count: n('xaNzCount') || 1 };
  }
  p.mux = n('xaMux'); if ($('xaPre')) p.preconnect = n('xaPre'); if ($('xaRev')) p.rev_conns = n('xaRev'); p.congestion = v('xaCong'); p.mark = n('xaMark'); p.tfo = !!c('xaTFO'); p.mptcp = !!c('xaMPTCP');
  if ($('xaListen')) w.listen = v('xaListen');
  if ($('xaFrPk')) {
    const pk = v('xaFrPk');
    p.fragment = pk ? { packets: pk, length: v('xaFrLen') || '100-200', delay: v('xaFrDelay') } : null;
  }
  w.expert = $('xaExpert') ? $('xaExpert').value : w.expert;
  // a new transport or security: the old path and Vision may not fit it
  if (before !== p.transport + '/' + p.security) {
    if (p.transport !== 'raw' || p.security === 'none') p.vision = false;
    if (p.transport === 'kcp') { p.security = 'none'; p.kcp = p.kcp || { mtu: 1350, tti: 20, up: 20, down: 100, congestion: true }; }
    w.preset = '';
  }
}

function xrWizPorts() {
  return String(_xrWiz.ports || '').split(/[\s,]+/).filter(Boolean).map(x => parseInt(x, 10));
}

// xrWizProblem: what must be fixed before the review (the server checks again).
function xrWizProblem() {
  const w = _xrWiz;
  const ports = xrWizPorts();
  if (!ports.length || ports.some(p => !(p > 0 && p < 65536))) return tr('', 'Enter the ports to forward, like 2053, 8080.');
  if (!(w.tunnel_port > 0 && w.tunnel_port < 65536)) return tr('', 'Enter a tunnel port.');
  if (w.mode === 'direct' && !w.remote) return tr('', "Enter the foreign server's IP.");
  const pr = w.profile || {};
  if (pr.cdn && !pr.sni) return tr('', 'Enter the domain on Cloudflare.');
  if (pr.cdn && !XR_CDN_PORTS.includes(w.tunnel_port)) return tr('', 'Cloudflare passes HTTPS only on these ports.') + ' ' + XR_CDN_PORTS.join(', ');
  if (pr.security === 'tls' && !pr.sni) return tr('', 'Enter the TLS server name.');
  if (w.mode === 'reverse' && !w.public_ip) return tr('', "Enter this server's public IP: the foreign server connects to it.");
  if (w.expert && w.expert.trim()) { try { const j = JSON.parse(w.expert); if (!j || typeof j !== 'object' || Array.isArray(j)) throw 0; } catch (_) { return tr('', 'The expert JSON is not a JSON object.'); } }
  if (_xrCheck && _xrCheck.conflicts && _xrCheck.conflicts.length) return _xrCheck.conflicts.map(c => `${c.proto.toUpperCase()} ${c.port}: ${c.owner}`).join(' · ');
  return '';
}

function xrWizReq(action) {
  const w = _xrWiz;
  let expert;
  if (w.expert && w.expert.trim()) { try { expert = JSON.parse(w.expert); } catch (_) { expert = undefined; } } else if (w.id) expert = {};
  const p = Object.assign({}, w.profile);
  if (w.preset) p.preset = w.preset;
  return { action, id: w.id || 0, mode: w.mode, remote: w.remote, ports: xrWizPorts(), udp: w.udp, tunnel_port: w.tunnel_port,
    name: w.name, listen: w.listen || '', public_ip: w.mode === 'reverse' ? w.public_ip : (w.public_ip || ''), profile: p, expert };
}

// The live check: which ports are taken and by whom, and a free tunnel port.
function xrWizCheckSoon() {
  clearTimeout(_xrCheckT);
  const fire = () => { clearTimeout(_xrCheckT); _xrCheckT = setTimeout(xrWizCheck, 500); };
  ['xrPorts', 'xrTunnel', 'xrUdp'].forEach(id => { const el = $(id); if (el) { el.oninput = fire; el.onchange = fire; } });
  fire();
}

async function xrWizCheck() {
  if (!_xrWiz || _xrWiz.step !== 2) return;
  xrWizRead();
  if (!xrWizPorts().length) return;
  try { _xrCheck = await api('/api/xray', xrWizReq('check')); } catch (_) { return; }
  if (!_xrWiz || _xrWiz.step !== 2) return;
  const cs = _xrCheck.conflicts || [];
  const tp = _xrWiz.tunnel_port;
  const onTunnel = cs.filter(c => c.port === tp), onPorts = cs.filter(c => c.port !== tp);
  const hp = $('xrPortsHint'), ht = $('xrTunnelHint');
  if (hp) hp.innerHTML = onPorts.length
    ? `<span class="xr-bad" data-no-i18n>${esc(onPorts.map(c => `${c.proto.toUpperCase()} ${c.port}: ${tr('', 'used by')} ${c.owner}`).join(' · '))}</span>`
    : `<span class="xr-ok">${esc(tr('', 'Free on this server'))}</span>`;
  const sug = _xrCheck.suggest_tunnel_port;
  if (ht && _xrWiz.mode === 'reverse') ht.innerHTML = onTunnel.length
    ? `<span class="xr-bad" data-no-i18n>${esc(tr('', 'used by') + ' ' + onTunnel[0].owner)}</span>${sug ? ` <button type="button" class="hashem-btn hashem-btn-secondary u-btn-30" onclick="xrUsePort(${sug})">${esc(tr('', 'Use'))} ${sug}</button>` : ''}`
    : `<span class="xr-ok">${esc(tr('', 'Free on this server'))}</span>`;
}

function xrUsePort(p) { const el = $('xrTunnel'); if (el) { el.value = p; xrWizCheckSoon(); } }

async function xrSniTest() {
  xrWizRead();
  const out = $('xrSniOut');
  const rev = _xrWiz.mode === 'reverse';
  const list = ((_xray && _xray.sni) || {})[rev ? 'reverse' : 'direct'] || [];
  const mine = (_xrWiz.profile || {}).sni;
  const sni = [...new Set([mine, ...list].filter(Boolean))];
  if (out) out.innerHTML = `<span class="qs-hint">${esc(tr('', 'Testing from this server…'))}</span>`;
  try {
    const r = await api('/api/xray', { action: 'snitest', sni });
    if (!out) return;
    out.innerHTML = (r.results || []).map(x => `<button type="button" class="${x.ok ? 'ok' : 'bad'}${x.sni === mine ? ' on' : ''}" ${x.ok ? `onclick="xrSniPick(${jsArg(x.sni)})"` : 'disabled'} title="${esc(x.ok ? Math.round(x.ms) + ' ms' : (x.error || ''))}">${esc(x.sni)}${x.ok ? ' · ' + Math.round(x.ms) + ' ms' : ''}</button>`).join('');
    const best = (r.results || []).find(x => x.ok);
    if (best && !mine) xrSniPick(best.sni);
  } catch (e) { if (out) out.innerHTML = `<span class="xr-bad">${esc(e.message)}</span>`; }
}

function xrSniPick(s) {
  const el = $('xrSni');
  if (el) el.value = s;
  _xrWiz.profile.sni = s;
  document.querySelectorAll('#xrSniOut button').forEach(b => b.classList.toggle('on', b.textContent.split(' · ')[0] === s));
}

// Step 3: what will be made, drawn as it will run.
function xrWizStep3() {
  const w = _xrWiz, p = Object.assign({}, w.profile);
  const rev = w.mode === 'reverse';
  // an empty SNI gets the first default on the server
  if (p.security === 'reality' && !p.sni) p.sni = (((_xray && _xray.sni) || {})[rev ? 'reverse' : 'direct'] || [''])[0];
  const row = (k, v) => `<dt>${esc(tr('', k))}</dt><dd data-no-i18n>${esc(v)}</dd>`;
  const scene = xrScene({ state: 'ok', mode: w.mode, here: 'iran', up: null, dn: null, tags: xrTags(p), cdn: !!p.cdn,
    iranSub: rev ? (w.public_ip + ' :' + w.tunnel_port) : '', forSub: rev ? (w.remote || '') : (w.remote + ' :' + w.tunnel_port),
    meta: [`<span>${esc(tr('', 'preview'))}</span>`] });
  return `${scene}
    <dl class="xr-review">
      ${row('Direction', tr('', rev ? 'Reverse: the foreign server dials Iran' : 'Direct: Iran dials the foreign server'))}
      ${row('Wire', xrTags(p)[0][0])}
      ${p.cdn ? row('Domain', p.sni) + row('Connects to', p.address || p.sni) : ''}
      ${p.security === 'reality' ? row('Disguise', p.sni) : ''}
      ${row('Ports', xrWizPorts().join(', ') + (w.udp ? ' + UDP' : ''))}
      ${row('Tunnel port', String(w.tunnel_port) + (rev ? ' ' + tr('', '(on this server)') : ' ' + tr('', '(on the foreign server)')))}
    </dl>
    <div class="xr-note info">${ICO_INFO}<div class="xr-note-body"><span>${esc(tr('', w.id
      ? 'Saving restarts the link here. If the foreign server needs the change too, a new bundle is shown to paste there.'
      : 'The link starts here first; then copy its bundle to the foreign server, which completes it.'))}</span></div></div>
    <div class="xr-wiz-foot">
      <button type="button" class="hashem-btn hashem-btn-ghost" onclick="xrWizGo(2)">${esc(tr('', 'Back'))}</button>
      <button type="button" class="hashem-btn hashem-btn-primary" id="xrCreateBtn" onclick="xrWizSubmit()">${esc(tr('', w.id ? 'Save and restart' : 'Create the tunnel'))}</button></div>`;
}

// Step 4: the bring-up, then the bundle for the foreign server.
function xrWizStep4() {
  const r = _xrWiz.result || {};
  return `<div id="xrWizRun">${xrRunHTML(r.steps ? r : {})}</div><div id="xrWizTail">${r.done ? xrWizTail() : ''}</div>`;
}

function xrWizTail() {
  const w = _xrWiz, r = w.result || {};
  if (r.bundle && (w.isNew || r.bundle_changed)) {
    return `${w.isNew ? '' : `<div class="xr-note warn">${ICO_INFO}<div class="xr-note-body"><b>${esc(tr('', 'The foreign server needs this change:'))}</b><span>${esc(tr('', 'paste the new bundle in its Xray tab.'))}</span></div></div>`}${xrBundleHTML(r.bundle, 'xrWizBundle')}`;
  }
  if (r.status === 'ok') return `<div class="qs-hint">${esc(tr('', 'Nothing changed for the foreign server: no new bundle is needed.'))}</div>`;
  return '';
}

async function xrWizSubmit() {
  const w = _xrWiz;
  const req = xrWizReq(w.id ? 'update' : 'create');
  w.isNew = !w.id;
  w.step = 4;
  w.result = {};
  xrWizRender();
  let r;
  try {
    r = await api('/api/xray', req);
  } catch (e) {
    // refused before anything ran (a taken port, a bad field): back to the settings
    w.step = 2;
    xrWizRender();
    toastErr(tr('', 'Not created'), e.message);
    return;
  }
  w.result = Object.assign({}, r, { done: false });
  if (!w.id && r.link) w.id = r.link.id;
  await xrRunPlay('xrWizRun', r);
  w.result.done = true;
  if ($('xrWizTail')) $('xrWizTail').innerHTML = xrWizTail();
  if (r.status === 'error') toastErr(tr('', 'The link did not come up'), r.error || '');
  else toastOk(tr('', req.action === 'create' ? 'Tunnel created' : 'Link saved'), '');
  loadXray(true);
}

