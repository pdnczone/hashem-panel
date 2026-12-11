// ==========================================
// Cluster: pools, Iran hubs, DNS failover, extra hubs of a foreign server
// ==========================================
_clusterData = null;
let _clTimer = null, _clPoolEdit = null, _clDnsFilled = false, _clHcFilled = false, _clJoinCode = '';

const CL_MODE = {
  failover: 'All traffic on the first healthy server (lowest priority number); the next one takes over within seconds.',
  balance: 'Each new connection goes to a healthy server, in proportion to its weight.',
  sticky: 'Each user (source IP) always goes to the same server, so their exit IP does not change. Users are spread by weight.',
  latency: 'All traffic on the healthy server with the lowest ping. It moves only when another one is clearly faster for 10 seconds.',
  least: 'New connections go to the servers with the fewest open connections (per unit of weight). Best for long connections such as VLESS and VMess.',
};
const CL_MODE_NAME = { failover: 'Failover', balance: 'Balance', sticky: 'Sticky per user', latency: 'Lowest latency', least: 'Least connections' };
const CL_STATE = {
  ok: ['ok', 'Healthy'], degraded: ['warn', 'Degraded'], 'fail-open': ['err', 'No Healthy Server'],
  forward: ['warn', 'Forwarded to Another Hub'], down: ['err', 'Down'], disabled: ['dim', 'Disabled'], starting: ['dim', 'Starting'],
};
const CL_PROTO = { both: 'TCP+UDP', tcp: 'TCP', udp: 'UDP' };

// Any Hashem Pro key, or a Cluster add-on key.
function clLicensed() {
  if (isBagherLicensed()) return true;
  const f = (_licenseData && _licenseData.is_valid && _licenseData.features) || [];
  return f.some(x => /^(cluster|\*|all)$/i.test(String(x)));
}

function clPoll() {
  clearTimeout(_clTimer);
  _clTimer = setTimeout(() => {
    const tab = $('tab-cluster');
    if (tab && !tab.hidden && !document.hidden) loadClusterStatus(); else clPoll();
  }, 3000);
}

// clMergeG6 puts the IPv6 GRE + FRP links among the tunnels the page draws:
// an Iran-side link is one more foreign server of this hub, a foreign-side
// one one more Iran server this server serves. Their id is "g6-N" (never a
// tunnel's number), and they never join a pool: their ports are their own.
function clMergeG6(d) {
  const up = g => g.health_state === 'healthy' || g.health_state === 'degraded';
  const ports = g => (g.ports || []).map(p => p.port);
  (d.g6 || []).forEach(g => {
    const id = 'g6-' + g.id, name = g.name || ('IPv6 GRE #' + g.id), eng = g.frp ? G6_LABEL : 'IPv6 GRE';
    if (g.role === 'iran') {
      (d.links = d.links || []).push({ id, g6: g.id, name, remote: g.remote6, engine: eng, svc: g.frp ? 'hashem-g6frps-' + g.id : g.dev,
        up: up(g), session: !!g.frp_up, latency_ms: g.latency_ms, ports: ports(g), listen_tcp: [], listen_udp: [], bound: false,
        reason: up(g) ? '' : (g.reasons || [])[0] || '' });
      (d.tunnels = d.tunnels || []).push({ id, name, remote: g.remote6, engine: eng, up: up(g), ms: up(g) && g.latency_ms > 0 ? g.latency_ms : 0, bps: g.bps || 0 });
    } else {
      (d.joined_hubs = d.joined_hubs || []).push({ id, g6: g.id, name, iran_pub: g.remote6, active: !!g.unit_up, session: up(g),
        svc: g.frp ? 'hashem-g6frpc-' + g.id : g.dev, gre_if: g.dev, engine: eng });
    }
  });
  return d;
}

async function loadClusterStatus(manual) {
  try {
    const d = clMergeG6(await api('/api/cluster/status'));
    _clusterData = d;
    renderClusterUI(d);
  } catch (e) {
    if (manual) toastErr(tr('cl_load_err', 'Cannot load the cluster'), e.message || String(e));
  }
  clPoll();
}

const clMs = v => (v == null || v < 0) ? '—' : Math.round(v) + ' ms';
const clSt = (kind, text) => `<span class="ent-st ${kind}"><i></i>${esc(tr('', text))}</span>`;
// A linked hub on another panel version: the cluster needs the same one everywhere.
const clHubVerBadge = h => !h.version_differs ? ''
  : `<span class="badge warn">${esc(tr('', h.version ? 'Different: update both servers' : 'Older version: update it too'))}</span>`
    + (h.up ? ` <button type="button" class="hashem-btn hashem-btn-ghost u-btn-xs" onclick="clRemoteUpdate(${jsArg('hub:' + h.id)})">${esc(tr('', 'Update It'))}</button>` : '');

function renderClusterUI(d) {
  const links = d.links || [], pools = d.pools || [], hubs = d.hubs || [], joined = d.joined_hubs || [];
  const spoke = links.length === 0 && joined.length > 0;
  $('clHubView').classList.toggle('hidden', spoke);
  $('clSpokeView').classList.toggle('hidden', !spoke);
  const rb = $('clRoleBadge');
  rb.className = 'badge info';
  rb.textContent = spoke ? tr('cl_role_spoke', 'Foreign server') : tr('cl_role_hub', 'Iran hub');
  const kpi = (label, value, kind) => `<div class="cl-kpi ${kind || ''}"><span>${esc(tr('', label))}</span><b>${esc(value)}</b></div>`;
  if (spoke) {
    const on = joined.filter(h => h.active && h.session).length;
    $('clKpis').innerHTML = kpi('Iran hubs served', on + ' / ' + joined.length, on === joined.length ? 'ok' : 'warn');
  } else {
    const okPools = pools.filter(p => p.state === 'ok').length;
    const up = links.filter(l => l.up).length;
    const hubsUp = hubs.filter(h => h.up).length;
    $('clKpis').innerHTML =
      kpi('Healthy pools', okPools + ' / ' + pools.length, pools.length && okPools < pools.length ? 'warn' : '') +
      kpi('Foreign servers up', up + ' / ' + links.length, up < links.length ? 'warn' : '') +
      kpi('Iran hubs reachable', hubsUp + ' / ' + hubs.length, hubsUp < hubs.length ? 'warn' : '') +
      kpi('DNS failover', d.dns && d.dns.enabled ? tr('', 'On') : tr('', 'Off'));
  }
  const errs = [];
  if (d.apply_error) errs.push(tr('', 'The kernel rules could not be applied:') + ' ' + d.apply_error);
  (d.warnings || []).forEach(w => errs.push(w));
  if (!d.licensed) errs.push(tr('', 'No Hashem Pro license: pools that run keep running, but nothing can be changed.'));
  $('clApplyErr').classList.toggle('hidden', !errs.length);
  $('clApplyErr').textContent = errs.join('\n');
  if (spoke) {
    clRenderJoined(joined);
  } else {
    clRenderPools(pools, links);
    clRenderLinks(links);
    clRenderHubs(hubs, d);
    clRenderDNS(d.dns || {});
    clRenderHealth(d);
  }
  const map = _clView === 'map';
  $('clMapBody').classList.toggle('hidden', !map);
  $('clViewMap').classList.toggle('on', map);
  $('clViewMap').setAttribute('aria-pressed', map);
  $('clViewList').classList.toggle('on', !map);
  $('clViewList').setAttribute('aria-pressed', !map);
  if (map) {
    $('clHubView').classList.add('hidden');
    $('clSpokeView').classList.add('hidden');
    clMapRender(d);
    clInspect(d);
  }
  clRenderEvents(d.events || []);
}

