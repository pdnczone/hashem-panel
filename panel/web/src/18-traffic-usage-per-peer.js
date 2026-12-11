// ---- Traffic usage: per-peer bytes kept on disk for 7 days ----
let usageTimer = null;
// Usage columns: one per day for the 7-day range, else the minute points
// folded into at most 36 columns. Each column stacks received over sent.
function usageCols(d, tot) {
  if ((d.range || '7d') === '7d') {
    return (tot.days || []).map(x => ({ rx: x.rx, tx: x.tx, label: x.day.slice(5), title: x.day }));
  }
  const pts = tot.points || [];
  if (!pts.length) return [];
  const n = Math.min(36, pts.length), per = Math.ceil(pts.length / n), out = [];
  for (let i = 0; i < pts.length; i += per) {
    const g = pts.slice(i, i + per);
    const t = new Date(g[0].t * 1000);
    const z = tzParts(t), hm = z.hh + ':' + z.mm;
    out.push({ rx: g.reduce((a, p) => a + p.rx, 0), tx: g.reduce((a, p) => a + p.tx, 0), label: hm, title: hm });
  }
  return out;
}
function usageChart(cols) {
  if (!cols.length) return '';
  const max = Math.max(1, ...cols.map(c => c.rx + c.tx));
  const every = Math.ceil(cols.length / 8); // at most ~8 labels
  return '<div class="ug-chart" role="img" aria-label="' + esc(tr('', 'Traffic over time')) + '">' +
    cols.map((c, i) => {
      const sum = c.rx + c.tx;
      const h = sum ? Math.max(3, Math.round((sum / max) * 100)) : 0;
      const r = sum ? Math.round((c.rx / sum) * 100) : 0;
      return '<div class="ug-col" title="' + esc(c.title + ' — ↓ ' + fmtBytes(c.rx) + ' · ↑ ' + fmtBytes(c.tx)) + '">' +
        '<div class="ug-stack" style="--h:' + h + '%;--r:' + r + '%"><i class="r"></i><i class="t"></i></div>' +
        '<span class="ug-x">' + (i % every === 0 ? esc(c.label) : '') + '</span></div>';
    }).join('') + '</div>';
}
function renderUsage(d) {
  const box = $('usageBody');
  if (!box) return;
  const links = (d && d.links) || [];
  if (!links.length || links.every(l => !l.rx && !l.tx && !(l.days || []).length)) {
    box.innerHTML = '<p class="qs-hint">' + esc(tr('usage_empty', 'No traffic recorded yet. It appears here after the first minute of traffic.')) + '</p>';
    return;
  }
  const tot = links[0], sum = tot.rx + tot.tx;
  const pct = v => sum ? Math.round((v / sum) * 100) + '%' : '—';
  const rows = links.slice(1);
  const top = Math.max(1, ...rows.map(l => l.rx + l.tx));
  const list = rows.map(l => {
    const s = l.rx + l.tx, host = l.key === 'host';
    const w = Math.round((s / top) * 100), r = s ? Math.round((l.rx / s) * 100) : 0;
    return '<div class="ug-row' + (host ? ' host' : '') + (s ? '' : ' zero') + '">' +
      '<div class="ug-name"><b>' + esc(host ? tr('', 'All tunnel interfaces') : (l.name || l.key)) + '</b><small>' +
      esc(host ? tr('', 'This server, every tunnel together') : (s ? pct(s) + ' ' + tr('', 'of the total') : tr('', 'No traffic counted'))) + '</small></div>' +
      '<div class="ug-bar" aria-hidden="true"><span style="--w:' + w + '%;--r:' + r + '%"><i class="r"></i><i class="t"></i></span></div>' +
      '<span class="ug-n ug-in">↓ ' + esc(fmtBytes(l.rx)) + '</span><span class="ug-n ug-out">↑ ' + esc(fmtBytes(l.tx)) + '</span>' +
      '<span class="ug-n sum">' + esc(fmtBytes(s)) + '</span></div>';
  }).join('');
  box.innerHTML =
    '<div class="ug-stats">' +
      '<div class="ug-stat"><span>' + esc(tr('usage_total', 'Hub total')) + '</span><b>' + esc(fmtBytes(sum)) + '</b></div>' +
      '<div class="ug-stat ug-in"><span>↓ ' + esc(tr('usage_in', 'Received')) + '</span><b>' + esc(fmtBytes(tot.rx)) + '</b><small>' + esc(pct(tot.rx)) + '</small></div>' +
      '<div class="ug-stat ug-out"><span>↑ ' + esc(tr('usage_out', 'Sent')) + '</span><b>' + esc(fmtBytes(tot.tx)) + '</b><small>' + esc(pct(tot.tx)) + '</small></div>' +
    '</div>' +
    usageChart(usageCols(d, tot)) +
    '<div class="ug-legend"><span class="r">' + esc(tr('usage_in', 'Received')) + '</span><span class="t">' + esc(tr('usage_out', 'Sent')) + '</span></div>' +
    '<div class="ug-list"><div class="ug-head"><span>' + esc(tr('usage_server', 'Server')) + '</span><span></span><span>↓ ' + esc(tr('usage_in', 'Received')) +
    '</span><span>↑ ' + esc(tr('usage_out', 'Sent')) + '</span><span>' + esc(tr('usage_sum', 'Total')) + '</span></div>' + list + '</div>';
}
async function loadUsage() {
  try {
    const r = ($('usageRange') || {}).value || '7d';
    renderUsage(await api('/api/traffic/usage?range=' + encodeURIComponent(r)));
  } catch (e) { reportErr('usage', e); }
}
(function initUsage() {
  const sel = $('usageRange');
  if (sel) sel.addEventListener('change', loadUsage);
  if (!usageTimer) usageTimer = setInterval(() => {
    const t = $('tab-tunnel');
    if (t && !t.hidden && !document.hidden) loadUsage();
  }, 60000);
})();

