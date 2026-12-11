// ---- command palette ----
const PAL = { open: false, items: [], shown: [], sel: 0, release: null };
const palMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
{ const k = $('palKbd'); if (k) k.textContent = palMac ? '\u2318 K' : 'Ctrl K'; }
function palItems() {
  const go = tr('pal_go', 'Go to'), act = tr('pal_act', 'Actions'), look = tr('pal_look', 'Appearance');
  const it = [];
  document.querySelectorAll('#sideNav [data-tab]').forEach(b => {
    if (b.classList.contains('hidden')) return;
    const lab = b.querySelector('[data-i18n]'); const t = lab ? lab.textContent.trim() : b.dataset.tab;
    it.push({ g: go, t, k: b.dataset.tab, ic: b.querySelector('svg') ? b.querySelector('svg').outerHTML : '', run: () => goTab(b.dataset.tab) });
  });
  it.push({ g: act, t: tr('pal_refresh', 'Refresh data'), k: 'refresh reload', run: () => $('refreshBtn').click() });
  it.push({ g: act, t: tr('pal_diag', 'Run diagnostics'), k: 'doctor health check diagnostics', run: () => { goTab('doctor'); loadDoctor(true); } });
  it.push({ g: act, t: tr('pal_stream', 'Show / hide Live Activity Stream'), k: 'stream logs live activity', run: () => rsSet(!rsIsHidden(), true) });
  it.push({ g: act, t: tr('pal_buy', 'Buy a Hashem Pro license'), k: 'buy license pro pdnczone', run: () => window.open('https://pdnczone.com', '_blank', 'noopener,noreferrer') });
  it.push({ g: act, t: tr('pal_logout', 'Log out'), k: 'logout sign out exit', run: () => $('logoutBtn').click() });
  it.push({ g: look, t: tr('pal_theme', 'Toggle dark / light theme'), k: 'theme dark light mode', run: () => $('themeBtn').click() });
  it.push({ g: look, t: tr('pal_lang', 'Switch language'), k: 'language persian farsi english', run: () => toggleLang() });
  it.push({ g: look, t: tr('pal_sidebar', 'Collapse / expand sidebar'), k: 'sidebar menu collapse', run: () => sbSet(!sbIsCollapsed()) });
  it.push({ g: look, t: tr('pal_density', 'Toggle table density'), k: 'density compact comfortable table', run: () => densSet(document.documentElement.dataset.dens === 'compact' ? 'comfortable' : 'compact') });
  ACCENTS.forEach(([n, c]) => it.push({ g: look, t: tr('pal_accent', 'Accent colour') + ': ' + tr('acc_' + n, n), k: 'accent color colour ' + n, sw: c, run: () => accSet(n) }));
  return it;
}
function palScore(item, toks) {
  const h = (item.t + ' ' + item.k + ' ' + item.g).toLowerCase(); let sc = 0;
  for (const t of toks) { const i = h.indexOf(t); if (i < 0) return -1; sc += i === 0 ? 0 : (h.charAt(i - 1) === ' ' ? 2 : 6) + i / 100; }
  return sc;
}
function palRender() {
  const q = $('palInput').value.trim().toLowerCase(), toks = q.split(/\s+/).filter(Boolean);
  let list = PAL.items.map((x, i) => ({ x, s: toks.length ? palScore(x, toks) : i })).filter(r => r.s >= 0);
  if (toks.length) list.sort((a, b) => a.s - b.s);
  PAL.shown = list.map(r => r.x); PAL.sel = Math.min(PAL.sel, Math.max(0, PAL.shown.length - 1));
  const box = $('palList');
  if (!PAL.shown.length) { box.innerHTML = '<div class="pal-none" role="status">' + esc(tr('pal_none', 'Nothing matches')) + '</div>'; $('palInput').removeAttribute('aria-activedescendant'); return; }
  let lastG = '', html = '';
  PAL.shown.forEach((x, i) => {
    if (x.g !== lastG && !toks.length) { html += '<div class="pal-g" role="presentation">' + esc(x.g) + '</div>'; lastG = x.g; }
    html += '<div class="pal-it' + (i === PAL.sel ? ' on' : '') + '" role="option" id="palo' + i + '" data-i="' + i + '" aria-selected="' + (i === PAL.sel) + '">'
      + (x.sw ? '<i class="pal-sw" style="background:' + x.sw + '"></i>' : '<span class="pal-ic" aria-hidden="true">' + (x.ic || '') + '</span>') + '<span class="pal-t">' + esc(x.t) + '</span>'
      + (toks.length ? '<span class="pal-gt">' + esc(x.g) + '</span>' : '') + '</div>';
  });
  box.innerHTML = html;
  $('palInput').setAttribute('aria-activedescendant', 'palo' + PAL.sel);
}
function palSel(n) {
  if (!PAL.shown.length) return;
  PAL.sel = (n + PAL.shown.length) % PAL.shown.length;
  document.querySelectorAll('#palList .pal-it').forEach(el => { const on = +el.dataset.i === PAL.sel; el.classList.toggle('on', on); el.setAttribute('aria-selected', on); if (on) el.scrollIntoView({ block: 'nearest' }); });
  $('palInput').setAttribute('aria-activedescendant', 'palo' + PAL.sel);
}
function palOpen() {
  if (PAL.open || $('app').classList.contains('hidden')) return;
  if (document.querySelector('.ent-modal-ov:not([hidden])')) return;
  PAL.open = true; PAL.items = palItems(); PAL.sel = 0;
  $('palInput').value = ''; $('pal').hidden = false;
  PAL.release = trapModal($('pal'), palClose);
  palRender(); $('palInput').focus();
}
function palClose() {
  if (!PAL.open) return; PAL.open = false; $('pal').hidden = true;
  if (PAL.release) { PAL.release(); PAL.release = null; }
}
function palRun(i) { const x = PAL.shown[i]; if (!x) return; palClose(); try { x.run(); } catch (e) { reportErr('palette', e); } }
$('palBtn').onclick = palOpen;
$('palClose').onclick = palClose;
$('palInput').addEventListener('input', () => { PAL.sel = 0; palRender(); });
$('palInput').addEventListener('keydown', e => {
  if (e.key === 'ArrowDown') { e.preventDefault(); palSel(PAL.sel + 1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); palSel(PAL.sel - 1); }
  else if (e.key === 'Enter') { e.preventDefault(); palRun(PAL.sel); }
});
$('palList').addEventListener('click', e => { const el = e.target.closest('.pal-it'); if (el) palRun(+el.dataset.i); });
$('palList').addEventListener('mousemove', e => { const el = e.target.closest('.pal-it'); if (el && +el.dataset.i !== PAL.sel) palSel(+el.dataset.i); });
$('pal').addEventListener('mousedown', e => { if (e.target === $('pal')) palClose(); });
document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') { e.preventDefault(); PAL.open ? palClose() : palOpen(); }
});

