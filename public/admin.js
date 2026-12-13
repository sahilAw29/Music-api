const ADMIN = document.body.dataset.admin;
const $ = s => document.querySelector(s), $$ = s => document.querySelectorAll(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const api = async (u, m = 'GET', b) => {
  try {
    const r = await fetch(ADMIN + '/api/' + u, { method: m, headers: { 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined });
    if (r.status === 401) { location.reload(); return { error: 'Session expired' }; }
    return await r.json().catch(() => ({ error: 'Server error (' + r.status + ')' }));
  } catch { return { error: 'Network error' }; }
};
const fmt = n => (n = n || 0) >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : n;
const fmtUp = s => { s = Math.max(0, s || 0); const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60); return (d ? d + 'd ' : '') + (h ? h + 'h ' : '') + m + 'm'; };
const debounce = (f, ms = 250) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => f(...a), ms); }; };
const day = d => { if (!d) return ''; const x = new Date(d); return isNaN(x) ? '' : x.toISOString().slice(0, 10); };
const randKey = () => 'nz_' + Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('');
const KEY_RE = /^[A-Za-z0-9_-]{6,64}$/;
let chart, S = {}, lastKeys = [], lastLogs = [];
const loadSettings = async () => { const s = await api('settings'); if (!s.error) S = s; return S; };

function downloadCsv(filename, rows) {
  const escCsv = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const csv = rows.map(r => r.map(escCsv).join(',')).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = filename; a.click(); URL.revokeObjectURL(a.href);
}

/* ── OVERVIEW ── */
async function overview() {
  const d = await api('stats'); if (d.error) return toast(d.error, 'er');
  const sys = d.sys || {};
  $('#sysbar').innerHTML = `<div class="row wrapr"><div class="grow"><h3>System health</h3><span class="mu small">DB: <b class="${sys.dbOk ? 'ok' : 'er'}">${sys.dbOk ? 'Connected' : 'Disconnected'}</b> · Uptime: <b>${fmtUp(sys.uptime)}</b> · Memory: <b>${sys.memMb || 0} MB</b> · Key cache: <b>${sys.keyCacheSize || 0}</b> · Media buffer: <b>${sys.mediaEntries || 0} (${sys.mediaMb || 0} MB)</b></span></div><button class="btn v s" id="ov-git" type="button">GitHub Update</button><button class="btn g s" id="ov-ref">Refresh</button><button class="btn g s" id="ov-cc">Clear cache</button></div>`;
  $('#ov-git').onclick = () => runGitUpdate($('#ov-git'));
  $('#ov-ref').onclick = () => overview();
  $('#ov-cc').onclick = async () => { await api('cache/clear', 'POST'); toast('Cache cleared'); overview(); };
  const w = d.sw;
  $('#sw').innerHTML = `<div class="row wrapr"><div class="grow"><h3>Quick switch</h3><span class="mu small">Source: <b>${w.useBackup ? 'Backup' : 'Primary'}</b> · API: <b class="${w.maintenance ? 'er' : 'ok'}">${w.maintenance ? 'OFF (maintenance)' : 'ON'}</b> · Free API: <b class="${w.freeOff ? 'er' : 'ok'}">${w.freeOff ? 'OFF' : 'ON'}</b></span></div><button class="btn g" data-sw="source">Switch to ${w.useBackup ? 'primary' : 'backup'} source</button><button class="btn ${w.freeOff ? 'ok' : 'r'}" data-sw="free">${w.freeOff ? 'Turn on free API' : 'Turn off free API'}</button><button class="btn ${w.maintenance ? 'ok' : 'r'}" data-sw="maintenance">${w.maintenance ? 'Turn API on' : 'Turn API off'}</button></div>`;
  const t = d.types || {};
  $('#cards').innerHTML = [['Total requests', fmt(d.total)], ['Success', fmt(d.ok), 'ok'], ['Errors', fmt(d.err), 'er'], ['Avg latency', d.avgMs + ' ms'], ['Users', d.users], ['Unique IPs (24h)', d.ips],
    ['Free keys', t.free || 0, 'ok', 'free'], ['Admin keys', t.admin || 0, 'v', 'admin'], ['Audio used', fmt(d.used.a)], ['Video used', fmt(d.used.v)], ['Search used', fmt(d.used.s)]]
    .map(c => `<div class="glass stat${c[3] ? ' link' : ''}"${c[3] ? ` data-goto="${c[3]}" tabindex="0"` : ''}><small>${c[0]}</small><div class="${c[2] || ''}">${c[1]}</div></div>`).join('');
  const data = { labels: d.hrs.map(h => h.label), datasets: [{ label: 'Success', data: d.hrs.map(h => h.ok), backgroundColor: 'rgba(61,220,151,.78)', borderRadius: 3 }, { label: 'Error', data: d.hrs.map(h => h.err), backgroundColor: 'rgba(255,90,95,.78)', borderRadius: 3 }] };
  if (window.Chart) {
    if (!chart) { Chart.defaults.color = '#9898a3'; Chart.defaults.font.family = 'Plus Jakarta Sans, system-ui'; chart = new Chart($('#ch'), { type: 'bar', data, options: { maintainAspectRatio: false, animation: false, scales: { x: { stacked: true, grid: { display: false } }, y: { stacked: true, beginAtZero: true, ticks: { precision: 0 }, grid: { color: 'rgba(255,255,255,.06)' } } }, plugins: { legend: { position: 'top', align: 'end' } } } }); }
    else { chart.data = data; chart.update('none'); }
  }
  const mx = d.eps[0]?.n || 1;
  $('#eps').innerHTML = d.eps.map(e => `<tr><td><code>/api/${esc(e._id)}</code></td><td>${e.n}</td><td class="er">${e.err}</td><td>${Math.round(e.ms)}ms</td><td style="width:90px"><div class="bar"><i style="width:${e.n / mx * 100}%"></i></div></td></tr>`).join('') || '<tr><td class="mu">No requests yet</td></tr>';
  $('#codes').innerHTML = d.codes.map(c => `<span class="pill ${c._id < 400 ? 'ok' : 'er'}">${c._id}: ${c.n}</span>`).join('');
  $('#recent').innerHTML = d.recent.map(r => `<tr><td class="mu">${new Date(r.t).toLocaleTimeString()}</td><td>${esc(r.email || '-')}</td><td><code>${esc(r.ep)}</code> ${esc(r.q)}</td><td class="${r.status < 400 ? 'ok' : 'er'}">${r.status}</td><td>${r.ms}ms</td></tr>`).join('') || '<tr><td class="mu">No requests yet</td></tr>';
  $('#topkeys').innerHTML = (d.topKeys || []).map(k => `<tr><td>${esc(k.name || 'API key')} <span class="pill ${k.active ? 'ok' : 'er'}">${esc(k.plan)}</span></td><td class="mu">${esc(k.email || '-')}</td><td>${fmt(k.used?.audio)}</td><td>${fmt(k.used?.video)}</td><td>${fmt(k.used?.search)}</td></tr>`).join('') || '<tr><td class="mu" colspan="5">No keys yet</td></tr>';
  $('#topqueries').innerHTML = (d.topQueries || []).map(q => `<tr><td>${esc(q._id?.q || '-')}</td><td><code>${esc(q._id?.ep || '')}</code></td><td><b>${q.n}</b></td><td class="mu">${Math.round(q.ms || 0)}ms</td></tr>`).join('') || '<tr><td class="mu" colspan="4">No queries yet</td></tr>';
}

/* ── USERS ── */
let U = [];
const drawUsers = () => {
  const q = ($('#uq').value || '').toLowerCase(), list = q ? U.filter(x => (x.name + ' ' + x.email + ' ' + (x.signupIp || '')).toLowerCase().includes(q)) : U;
  $('#users').innerHTML = list.map(x => `<tr data-uid="${x._id}" data-email="${esc(x.email)}"><td>${esc(x.name)}</td><td>${esc(x.email)}</td><td>${x.googleId ? 'Google' : (x.emailVerified ? 'Verified' : 'Password')}</td><td class="mu"><code>${esc(x.signupIp || '-')}</code></td><td>${x.keys}</td><td>${x.a}</td><td>${x.v}</td><td>${x.s}</td><td>${x.tb || 0}</td><td>${x.ig || 0}</td><td class="mu">${new Date(x.createdAt).toLocaleDateString()}</td>
<td class="nw"><button class="btn v s" data-u="give">Give key</button> <button class="btn g s" data-u="keys">Keys</button> <button class="btn g s" data-u="off">Disable keys</button> <button class="btn g s" data-u="on">Enable keys</button> <button class="btn g s" data-u="pw">Password</button> <button class="btn g s" data-u="reset">Reset use</button> <button class="btn r s" data-u="del">Delete</button></td></tr>`).join('') || '<tr><td class="mu" colspan="12">No users found</td></tr>';
};
async function users() { const u = await api('users'); if (u.error) return toast(u.error, 'er'); U = u; drawUsers(); }

/* ── KEYS ── */
let kf = 'all', nkMode = 'admin';
const PRESETS = {
  free:    { name: 'Free key',    plan: 'free', a: 500,   v: 25,   s: 500,   tb: 500,   ig: 500,   rpm: 30,  d: 30 },
  starter: { name: 'Starter 1K',  plan: 'paid', a: 1000,  v: 150,  s: 2000,  tb: 2000,  ig: 2000,  rpm: 60,  d: 30 },
  pro:     { name: 'Pro 10K',     plan: 'paid', a: 10000, v: 1500, s: 25000, tb: 25000, ig: 25000, rpm: 150, d: 30 },
  vip:     { name: 'VIP Unlimited', plan: 'paid', a: 0,   v: 0,    s: 0,     tb: 0,     ig: 0,     rpm: 300, d: '' }
};
const pct = (u, l) => !l || l <= 0 ? 0 : Math.min(100, (u || 0) / l * 100);
function kcard(x) {
  const exp = x.expiresAt && new Date(x.expiresAt) < new Date(), st = !x.active ? ['disabled', 'er'] : exp ? ['expired', 'warn'] : ['active', 'ok'];
  const L = (cls, l, n, u) => `<div class="f"><label>${l} limit</label><input class="${cls}" type="number" min="0" value="${n ?? 0}"><div class="bar${pct(u, n) > 85 ? ' hot' : ''}"><i style="width:${pct(u, n)}%"></i></div><small class="mu">${fmt(u)} / ${n > 0 ? fmt(n) : '∞'} used</small></div>`;
  return `<article class="glass card kcard" data-id="${x._id}" data-key="${esc(x.key)}">
<div class="row"><input class="nm" value="${esc(x.name || '')}" maxlength="40" aria-label="Key name"><label class="tg" title="Key on/off"><input class="act" type="checkbox" ${x.active ? 'checked' : ''}><i></i></label></div>
<div class="row tags"><span class="pill ${x.plan === 'free' ? 'ok' : 'v'}">${esc(x.plan)}</span><span class="pill">${x.createdBy === 'admin' ? 'made by admin' : 'made by user'}</span>${x.custom ? '<span class="pill warn">custom key</span>' : ''}<span class="pill ${st[1]}">${st[0]}</span></div>
<div class="mu small em">${esc(x.email || '-')}</div>
<div class="keybox"><code>${esc(x.key)}</code><button class="btn g s" data-k="copy">Copy</button></div>
<div class="row wrapr"><button class="btn g s" data-k="curl">Copy curl</button><button class="btn g s" data-k="clone">Clone</button><button class="btn g s" data-k="logs">Logs</button><button class="btn g s" data-k="custom">Set custom</button><button class="btn g s" data-k="regen">Randomize</button></div>
<div class="fgrid sm">${L('in-a', 'Audio', x.limits?.audio, x.used?.audio)}${L('in-v', 'Video', x.limits?.video, x.used?.video)}${L('in-s', 'Search', x.limits?.search, x.used?.search)}${L('in-tb', 'Terabox', x.limits?.terabox, x.used?.terabox)}${L('in-ig', 'Instagram', x.limits?.ig, x.used?.ig)}
<div class="f"><label>Requests / min</label><input class="in-rpm" type="number" min="1" value="${x.rpm || ''}"></div><div class="f"><label>Expires</label><input class="in-exp" type="date" value="${day(x.expiresAt)}"></div>
<div class="f"><label>Plan</label><select class="in-plan"><option ${x.plan === 'free' ? 'selected' : ''}>free</option><option ${x.plan !== 'free' ? 'selected' : ''}>paid</option></select></div>
<div class="f span2"><label>Note / Buyer</label><input class="in-note" type="text" placeholder="@telegram · notes" value="${esc(x.note || '')}"></div>
<div class="f"><label>Allowed endpoints</label><input class="in-eps" type="text" placeholder="all" value="${esc((x.allowedEps || []).join(','))}"></div>
<div class="f span2"><label>Allowed IPs (empty = any)</label><input class="in-ips" type="text" placeholder="e.g. 1.2.3.4" value="${esc((x.allowedIps || []).join(', '))}"></div></div>
<div class="row wrapr"><button class="btn s" data-k="save">Save</button><button class="btn g s" data-k="extend">+30 days</button><button class="btn g s" data-k="reset">Reset use</button><span class="grow"></span><button class="btn r s" data-k="del">Delete</button></div></article>`;
}
async function keys() {
  const r = await api(`keys?type=${kf}&q=${encodeURIComponent($('#kq').value || '')}`); if (r.error) return toast(r.error, 'er');
  lastKeys = r.list || [];
  const c = r.counts || {}; $('#kc-all').textContent = c.all || 0; $('#kc-free').textContent = c.free || 0; $('#kc-admin').textContent = c.admin || 0;
  $('#keys').innerHTML = lastKeys.map(kcard).join('') || `<div class="glass card empty"><p>No ${kf === 'all' ? '' : kf + ' '}keys yet.</p><button class="btn ${kf === 'free' ? 'ok' : 'v'}" data-new="${kf === 'free' ? 'free' : 'admin'}">Create ${kf === 'free' ? 'a free' : 'an admin'} key</button></div>`;
}
function setKf(v) { kf = v; $$('[data-kf]').forEach(b => b.classList.toggle('on', b.dataset.kf === v)); keys(); }
async function openNew(mode, email = '', clone = null) {
  if (!S.defaultRpm) await loadSettings();
  nkMode = mode; const f = mode === 'free';
  $('#nk-box').hidden = false; $('#nk-out').hidden = true; $('#nk-msg').textContent = '';
  $('#nk-mode').textContent = clone ? 'Clone key' : f ? 'New free key' : 'New admin key'; $('#nk-mode').className = 'pill ' + (f ? 'ok' : 'v');
  $('#nk-planw').hidden = f;
  $('#nk-name').value = clone ? (clone.name + ' copy') : (f ? 'Free key' : 'Admin key');
  $('#nk-email').value = clone ? (clone.email || '') : email;
  $('#nk-note').value = clone ? (clone.note || '') : '';
  $('#nk-custom').value = '';
  $('#nk-a').value = clone ? (clone.limits?.audio ?? 0) : (f ? S.freeAudio : 0);
  $('#nk-v').value = clone ? (clone.limits?.video ?? 0) : (f ? S.freeVideo : 0);
  $('#nk-s').value = clone ? (clone.limits?.search ?? 0) : (f ? S.freeSearch : 0);
  $('#nk-tb').value = clone ? (clone.limits?.terabox ?? 0) : (f ? (S.freeTerabox ?? 500) : 0);
  $('#nk-ig').value = clone ? (clone.limits?.ig ?? 0) : (f ? (S.freeIg ?? 500) : 0);
  $('#nk-rpm').value = clone ? (clone.rpm || S.defaultRpm || 30) : (S.defaultRpm || 30);
  $('#nk-d').value = f ? S.freeDays : '';
  $('#nk-plan').value = clone ? (clone.plan || 'paid') : 'paid';
  $('#nk-eps').value = clone ? (clone.allowedEps || []).join(',') : '';
  $('#nk-ips').value = clone ? (clone.allowedIps || []).join(', ') : '';
  $('#nk').className = 'btn ' + (f ? 'ok' : 'v');
  $('#nk-box').scrollIntoView({ behavior: 'smooth', block: 'nearest' }); $('#nk-name').focus();
}
async function createKey() {
  const g = i => $('#' + i).value.trim(), custom = g('nk-custom');
  if (custom && !KEY_RE.test(custom)) return $('#nk-msg').textContent = 'Custom key: 6–64 characters, letters, numbers, _ or -';
  $('#nk').disabled = true;
  const r = await api('keys', 'POST', { type: nkMode, name: g('nk-name'), email: g('nk-email'), note: g('nk-note'), custom, audio: g('nk-a'), video: g('nk-v'), search: g('nk-s'), terabox: g('nk-tb'), ig: g('nk-ig'), rpm: g('nk-rpm'), days: g('nk-d'), plan: $('#nk-plan').value, allowedEps: g('nk-eps'), allowedIps: g('nk-ips') });
  $('#nk').disabled = false;
  if (!r.key) return $('#nk-msg').textContent = r.error || 'Could not create the key';
  $('#nk-msg').textContent = ''; $('#nk-key').textContent = r.key; $('#nk-out').hidden = false; toast('Key created');
  setKf(nkMode === 'free' ? 'free' : 'admin');
}
const cardBody = (card, extra = {}) => { const g = c => card.querySelector('input.' + c + ',select.' + c); return { name: g('nm').value, note: g('in-note')?.value || '', allowedEps: g('in-eps')?.value || '', allowedIps: g('in-ips')?.value || '', audio: g('in-a').value, video: g('in-v').value, search: g('in-s').value, terabox: g('in-tb')?.value ?? 0, ig: g('in-ig')?.value ?? 0, rpm: g('in-rpm').value, expiresAt: g('in-exp').value, active: g('act').checked, plan: g('in-plan').value, ...extra }; };
async function keyAction(b) {
  const card = b.closest('[data-id]'), id = card.dataset.id, a = b.dataset.k;
  const done = (r, msg) => { if (r.error) return toast(r.error, 'er'); toast(msg); keys(); };
  if (a === 'copy') { await copyText(card.dataset.key); return toast('Key copied'); }
  if (a === 'curl') { await copyText(`curl "${location.origin}/api/search?q=aarzu" -H "x-api-key: ${card.dataset.key}"`); return toast('curl command copied'); }
  if (a === 'clone') { const orig = lastKeys.find(x => x._id === id); return openNew(orig?.plan === 'free' ? 'free' : 'admin', orig?.email || '', orig); }
  if (a === 'logs') { $('#lg-q').value = card.dataset.key.slice(0, 12); lgPage = 0; return tab('logs'); }
  if (a === 'save') return done(await api('keys/' + id, 'PATCH', cardBody(card)), 'Saved');
  if (a === 'reset') { if (confirm('Reset usage of this key to 0?')) done(await api('keys/' + id, 'PATCH', cardBody(card, { resetUsage: true })), 'Usage reset'); return; }
  if (a === 'extend') { const e = card.querySelector('.in-exp'), cur = e.value ? new Date(e.value) : null, base = cur && cur > new Date() ? cur : new Date(); base.setDate(base.getDate() + 30); e.value = day(base); return done(await api('keys/' + id, 'PATCH', cardBody(card)), 'Extended to ' + e.value); }
  if (a === 'custom') {
    const k = prompt('Custom API key (6–64 characters: letters, numbers, _ or -).\nThe old key stops working.', card.dataset.key); if (!k || k.trim() === card.dataset.key) return;
    if (!KEY_RE.test(k.trim())) return toast('Use 6–64 characters: letters, numbers, _ or -', 'er');
    return done(await api('keys/' + id + '/set', 'POST', { key: k.trim() }), 'Custom key set');
  }
  if (a === 'regen') { if (confirm('Generate a new random key? The old key stops working.')) done(await api('keys/' + id + '/regen', 'POST'), 'New key generated'); return; }
  if (a === 'del') { if (confirm('Delete this key? Apps using it stop working.')) done(await api('keys/' + id, 'DELETE'), 'Key deleted'); }
}

/* ── LIVE LOGS ── */
let lgPage = 0;
async function logs() {
  const qs = `page=${lgPage}&ep=${encodeURIComponent($('#lg-ep').value)}&st=${encodeURIComponent($('#lg-st').value)}&q=${encodeURIComponent($('#lg-q').value || '')}`;
  const r = await api('logs?' + qs); if (r.error) return toast(r.error, 'er');
  lastLogs = r.list || [];
  $('#logs-tb').innerHTML = lastLogs.map(x => `<tr><td class="mu nw">${new Date(x.t).toLocaleString()}</td><td>${esc(x.email || '-')}</td><td><code>${esc(x.key || '-')}</code></td><td><code>${esc(x.ep)}</code></td><td>${esc(x.q || '-')}</td><td class="${x.status < 400 ? 'ok' : 'er'}">${x.status}</td><td>${x.ms}ms</td><td class="mu">${esc(x.ip || '-')}</td><td>${x.ip ? `<button class="btn g s" data-blockip="${esc(x.ip)}">Block IP</button>` : ''}</td></tr>`).join('') || '<tr><td class="mu" colspan="9">No matching logs</td></tr>';
  $('#lg-p').textContent = `Page ${lgPage + 1} of ${Math.max(1, Math.ceil((r.total || 0) / 30))} · ${r.total || 0} logs`;
}

/* ── PLAYGROUND ── */
async function playground() {
  const r = await api('keys?type=all'); if (r.error) return;
  const list = r.list || [];
  $('#at-key').innerHTML = list.map(k => `<option value="${esc(k.key)}">${esc(k.name || k.key)} (${esc(k.email || k.plan)})</option>`).join('') || '<option value="">No keys available</option>';
}

/* ── SETTINGS ── */
const SF = ['upstream', 'upstream2', 'teraboxUpstream', 'igUpstream', 'defaultRpm', 'freeDays', 'freeAudio', 'freeVideo', 'freeSearch', 'freeTerabox', 'freeIg', 'banner', 'googleClientId'];
async function settings() {
  const s = await loadSettings();
  if (s.error) return toast(s.error, 'er');
  for (const k of SF) { const el = $('#st-' + k); if (el) el.value = s[k] ?? ''; }
  $('#st-blockedIps').value = (s.blockedIps || []).join(', ');
  $('#st-googleClientSecret').value = '';
  $('#st-googleClientSecret').placeholder = s.googleSecretConfigured ? 'Configured — leave blank to keep' : 'GOCSPX-...';
  $('#st-maintenance').checked = !!s.maintenance; for (const e of ['audio', 'video', 'search', 'flac', 'suggest', 'artist', 'trending', 'terabox', 'ig', 'spotify']) { const el = $('#st-on-' + e); if (el) el.checked = !(s.off || []).includes(e); }
}

/* ── DATABASE ── */
let dbPage = 0;
async function dbm() {
  const cols = await api('db'); if (cols.error) return toast(cols.error, 'er');
  const cur = $('#dbc').value || 'keys';
  $('#dbc').innerHTML = cols.map(c => `<option value="${c.name}" ${c.name === cur ? 'selected' : ''}>${c.name} (${c.n})</option>`).join('');
  const c = $('#dbc').value, r = await api(`db/${c}?page=${dbPage}&q=${encodeURIComponent($('#dbq').value || '')}`); if (r.error) return toast(r.error, 'er');
  $('#dbl').innerHTML = r.docs.map(d => `<div class="glass card" data-id="${esc(d._id)}"><textarea spellcheck="false">${esc(JSON.stringify(d, null, 2))}</textarea><div class="row"><button class="btn s" data-db="save">Save</button><button class="btn r s" data-db="del">Delete</button></div></div>`).join('') || '<div class="glass card mu">No documents</div>';
  $('#dbp').textContent = `Page ${dbPage + 1} of ${Math.max(1, Math.ceil(r.total / 20))} · ${r.total} docs`;
}

/* ── TABS ── */
const TABS = { overview, keys, users, logs, test: playground, settings, db: dbm };
function tab(n) {
  if (!TABS[n]) n = 'overview';
  $$('.tab').forEach(e => e.hidden = e.id !== 't-' + n); $$('[data-tab]').forEach(b => { const on = b.dataset.tab === n; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); });
  if (location.hash.slice(1) !== n) history.replaceState(null, '', '#' + n);
  TABS[n]();
}
$$('[data-tab]').forEach(b => b.onclick = () => tab(b.dataset.tab));
window.addEventListener('hashchange', () => tab(location.hash.slice(1)));

/* ── EVENTS ── */
document.addEventListener('click', async e => {
  const t = e.target;
  const k = t.closest('[data-k]'); if (k) return keyAction(k);
  const nw = t.closest('[data-new]'); if (nw) { if ($('#t-keys').hidden) tab('keys'); return openNew(nw.dataset.new); }
  const f = t.closest('[data-kf]'); if (f) return setKf(f.dataset.kf);
  const pr = t.closest('[data-preset]'); if (pr) {
    const p = PRESETS[pr.dataset.preset]; if (!p) return;
    $('#nk-name').value = p.name; $('#nk-plan').value = p.plan;
    $('#nk-a').value = p.a; $('#nk-v').value = p.v; $('#nk-s').value = p.s; $('#nk-tb').value = p.tb; $('#nk-ig').value = p.ig; $('#nk-rpm').value = p.rpm; $('#nk-d').value = p.d;
    return toast('Applied ' + p.name + ' preset');
  }
  const bip = t.closest('[data-blockip]'); if (bip) {
    const ip = bip.dataset.blockip;
    if (confirm('Block IP ' + ip + ' from calling the API?')) { const r = await api('ips/block', 'POST', { ip }); r.error ? toast(r.error, 'er') : toast('Blocked ' + ip); }
    return;
  }
  const blk = t.closest('[data-bulk]'); if (blk) {
    const act = blk.dataset.bulk;
    if (!confirm(`${act === 'reset' ? 'Reset usage to 0' : 'Extend expiry by +30 days'} for all keys in "${kf}" filter?`)) return;
    const r = await api('keys/bulk', 'POST', { type: kf, action: act });
    r.error ? toast(r.error, 'er') : (toast('Bulk update done'), keys());
    return;
  }
  const go = t.closest('[data-goto]'); if (go) { tab('keys'); return setKf(go.dataset.goto); }
  const s = t.closest('[data-sw]'); if (s) {
    const w = s.dataset.sw; if (w === 'free' && s.textContent.includes('off') && !confirm('Turn off free API? Every key users made after login stops working until you turn it back on. Admin and paid keys keep working.')) return;
    const r = await api('switch', 'POST', { what: w }); if (r.error) toast(r.error, 'er'); else toast(w === 'free' ? (r.freeOff ? 'Free API turned off' : 'Free API turned on') : 'Switched'); return overview(); }
  const u = t.closest('[data-u]');
  if (u) {
    const tr = u.closest('tr'), id = tr.dataset.uid, email = tr.dataset.email, a = u.dataset.u;
    if (a === 'give') { tab('keys'); return openNew('admin', email); }
    if (a === 'keys') { $('#kq').value = email; tab('keys'); return setKf('all'); }
    if (a === 'off' || a === 'on') { await api('users/' + id + '/toggle-keys', 'POST', { active: a === 'on' }); toast(a === 'on' ? 'User keys enabled' : 'User keys disabled'); return; }
    if (a === 'pw') { const p = prompt('New password for ' + email + ' (6+ characters)'); if (p) { const r = await api('users/' + id + '/password', 'POST', { password: p }); r.ok ? toast('Password changed') : toast(r.error, 'er'); } }
    if (a === 'reset' && confirm('Reset usage of all keys of ' + email + '?')) { await api('users/' + id + '/reset-usage', 'POST'); toast('Usage reset'); users(); }
    if (a === 'del' && confirm('Delete ' + email + ' and all their keys?')) { await api('users/' + id, 'DELETE'); toast('User deleted'); users(); }
    return;
  }
  const d = t.closest('[data-db]');
  if (d) {
    const box = d.closest('[data-id]'), c = $('#dbc').value;
    if (d.dataset.db === 'del') { if (!confirm('Delete this document?')) return; await api(`db/${c}/${encodeURIComponent(box.dataset.id)}`, 'DELETE'); toast('Deleted'); return dbm(); }
    let j; try { j = JSON.parse(box.querySelector('textarea').value); } catch { return toast('Invalid JSON', 'er'); }
    const r = await api(`db/${c}/${encodeURIComponent(box.dataset.id)}`, 'PUT', j); r.error ? toast(r.error, 'er') : toast('Saved');
  }
});
document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.dataset.goto) e.target.click(); });
document.addEventListener('change', async e => {
  if (!e.target.classList.contains('act')) return; const card = e.target.closest('[data-id]');
  const r = await api('keys/' + card.dataset.id, 'PATCH', cardBody(card)); r.error ? toast(r.error, 'er') : toast(e.target.checked ? 'Key turned on' : 'Key turned off'); keys();
});

$('#kq').oninput = debounce(keys); $('#uq').oninput = drawUsers;
$('#nk').onclick = createKey; $('#nk-x').onclick = () => $('#nk-box').hidden = true;
$('#nk-rand').onclick = () => { $('#nk-custom').value = randKey(); $('#nk-custom').focus(); };
$('#nk-cp').onclick = async () => { await copyText($('#nk-key').textContent); toast('Key copied'); };
$('#nk-box').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') createKey(); });
$('#k-csv').onclick = () => {
  if (!lastKeys.length) return toast('No keys to export', 'er');
  downloadCsv(`nazriya-keys-${kf}.csv`, [['Name', 'Email', 'Key', 'Plan', 'Active', 'AudioUsed', 'AudioLimit', 'VideoUsed', 'VideoLimit', 'SearchUsed', 'SearchLimit', 'RPM', 'ExpiresAt'], ...lastKeys.map(k => [k.name, k.email, k.key, k.plan, k.active, k.used?.audio || 0, k.limits?.audio ?? 0, k.used?.video || 0, k.limits?.video ?? 0, k.used?.search || 0, k.limits?.search ?? 0, k.rpm, k.expiresAt || ''])]);
  toast('Keys CSV exported');
};

$('#nu-open').onclick = () => { $('#nu-box').hidden = false; $('#nu-msg').textContent = ''; $('#nu-name').focus(); };
$('#nu-x').onclick = () => $('#nu-box').hidden = true;
$('#nu-go').onclick = async () => {
  $('#nu-go').disabled = true; $('#nu-msg').textContent = '';
  const r = await api('users', 'POST', { name: $('#nu-name').value, email: $('#nu-email').value, password: $('#nu-pw').value });
  $('#nu-go').disabled = false;
  if (r.error) return $('#nu-msg').textContent = r.error;
  $('#nu-box').hidden = true; $('#nu-name').value = ''; $('#nu-email').value = ''; $('#nu-pw').value = '';
  toast('User created'); users();
};

$('#lg-ep').onchange = () => { lgPage = 0; logs(); };
$('#lg-st').onchange = () => { lgPage = 0; logs(); };
$('#lg-q').oninput = debounce(() => { lgPage = 0; logs(); });
$('#lg-prev').onclick = () => { if (lgPage > 0) { lgPage--; logs(); } };
$('#lg-next').onclick = () => { lgPage++; logs(); };
$('#lg-csv').onclick = () => {
  if (!lastLogs.length) return toast('No logs to export', 'er');
  downloadCsv('nazriya-logs.csv', [['Time', 'Email', 'Key', 'Endpoint', 'Query', 'Status', 'LatencyMs', 'IP'], ...lastLogs.map(x => [x.t, x.email, x.key, x.ep, x.q, x.status, x.ms, x.ip])]);
  toast('Logs CSV exported');
};

$('#at-run').onclick = async () => {
  const key = ($('#at-custom').value || $('#at-key').value || '').trim(), ep = $('#at-ep').value, q = $('#at-q').value.trim();
  if (!key) return toast('Select or paste an API key', 'er');
  if (!q && ep !== 'trending') return $('#at-q').focus();
  const param = ep === 'artist' ? 'name' : ep === 'trending' ? 'n' : (ep === 'terabox' || ep === 'ig') ? 'url' : (ep === 'spotify' ? (/^https?:\/\//i.test(q) ? 'url' : 'q') : 'q');
  let qs = q ? `${param}=${encodeURIComponent(q)}` : ''; if (ep === 'suggest') qs += '&hl=en';
  const url = `/api/${ep}` + (qs ? '?' + qs : ''), t0 = performance.now();
  $('#at-run').disabled = true; $('#at-out').innerHTML = '<span class="mu">Loading stream / response…</span>'; $('#at-media').innerHTML = ''; $('#at-pre').hidden = true;
  if (ep === 'audio' || ep === 'video' || ep === 'flac' || ep === 'terabox' || ep === 'ig' || ep === 'spotify') {
    const src = url + (qs ? '&' : '?') + 'key=' + encodeURIComponent(key);
    const dl = `<a class="btn g s" href="${src}" download>Download ${ep === 'terabox' || ep === 'ig' ? 'file' : ep}</a>`;
    if (ep === 'ig') {
      try {
        const r = await fetch(url, { headers: { 'x-api-key': key } });
        const ct = r.headers.get('content-type') || '';
        const ms = Math.round(performance.now() - t0);
        if (r.ok && /^video\//i.test(ct)) {
          if (r.body?.cancel) r.body.cancel().catch(() => {});
          const m = document.createElement('video');
          m.controls = true; m.autoplay = true; m.preload = 'auto'; m.playsInline = true;
          m.style.width = '100%'; m.style.maxHeight = '380px'; m.src = src;
          $('#at-out').innerHTML = `<span class="pill ok">VIDEO READY</span> <span class="mu small">${ms} ms</span> ${dl}`;
          $('#at-media').appendChild(m); $('#at-run').disabled = false; return;
        }
        if (r.ok && /^image\//i.test(ct)) {
          if (r.body?.cancel) r.body.cancel().catch(() => {});
          const im = document.createElement('img');
          im.src = src; im.style.cssText = 'max-width:100%;max-height:380px;border-radius:4px';
          $('#at-out').innerHTML = `<span class="pill ok">PIC READY</span> <span class="mu small">${ms} ms</span> ${dl}`;
          $('#at-media').appendChild(im); $('#at-run').disabled = false; return;
        }
        const txt = await r.text(); let parsed = null, s = txt;
        try { parsed = JSON.parse(txt); s = JSON.stringify(parsed, null, 2); } catch {}
        if (r.ok && parsed?.media?.length) {
          const zipBtn = `<a class="btn g s" href="${url}&zip=1&key=${encodeURIComponent(key)}" download>Download All (.zip)</a>`;
          $('#at-out').innerHTML = `<span class="pill ok">${parsed.media.length} ITEMS READY</span> <span class="mu small">${ms} ms</span> ${zipBtn}`;
          const grid = document.createElement('div');
          grid.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px';
          parsed.media.forEach((it, idx) => {
            const box = document.createElement('div');
            box.style.cssText = 'border:1px solid var(--line);padding:8px;border-radius:4px;background:var(--bg2)';
            const mSrc = `${url}&stream=1&index=${idx}&key=${encodeURIComponent(key)}`;
            if (it.type === 'video') {
              const v = document.createElement('video');
              v.controls = true; v.playsInline = true; v.preload = 'metadata';
              v.style.cssText = 'width:100%;max-height:300px;border-radius:4px'; v.src = mSrc;
              box.appendChild(v);
            } else {
              const im = document.createElement('img');
              im.loading = 'lazy'; im.style.cssText = 'width:100%;max-height:300px;object-fit:contain;border-radius:4px'; im.src = mSrc;
              box.appendChild(im);
            }
            const a = document.createElement('a'); a.className = 'btn g s'; a.style.marginTop = '6px';
            a.href = mSrc; a.download = ''; a.textContent = `Download ${it.type === 'video' ? 'Video' : 'Pic'} #${idx + 1}`;
            box.appendChild(a); grid.appendChild(box);
          });
          $('#at-media').appendChild(grid);
          $('#at-pre').textContent = s.length > 10000 ? s.slice(0, 10000) + '\n…' : s; $('#at-pre').hidden = false;
          $('#at-run').disabled = false; return;
        }
        $('#at-out').innerHTML = `<span class="pill ${r.ok ? 'ok' : 'er'}">HTTP ${r.status}</span> <span class="mu small">${ms} ms</span>`;
        $('#at-pre').textContent = s.length > 10000 ? s.slice(0, 10000) + '\n…' : s; $('#at-pre').hidden = false;
      } catch { $('#at-out').innerHTML = '<span class="er">Stream failed</span>'; }
      $('#at-run').disabled = false; return;
    }
    const isVid = ep === 'video' || ep === 'terabox';
    const m = document.createElement(isVid ? 'video' : 'audio');
    m.controls = true; m.autoplay = true; m.preload = 'auto'; if (isVid) m.playsInline = true;
    m.style.width = '100%'; m.style.maxHeight = '380px'; m.src = src;
    m.onloadedmetadata = () => { $('#at-out').innerHTML = `<span class="pill ok">READY</span> <span class="mu small">${Math.round(performance.now() - t0)} ms</span> ${dl}`; $('#at-run').disabled = false; };
    m.onerror = async () => {
      $('#at-media').innerHTML = '';
      try {
        const r = await fetch(url, { headers: { 'x-api-key': key } });
        const ct = r.headers.get('content-type') || '';
        if (r.ok && /^image\//i.test(ct)) {
          if (r.body?.cancel) r.body.cancel().catch(() => {});
          const im = document.createElement('img'); im.src = src; im.style.cssText = 'max-width:100%;max-height:380px;border-radius:4px';
          $('#at-out').innerHTML = `<span class="pill ok">IMAGE READY</span> <span class="mu small">${Math.round(performance.now() - t0)} ms</span> ${dl}`; $('#at-media').appendChild(im); $('#at-run').disabled = false; return;
        }
        if (r.ok && !/json|text/i.test(ct)) {
          if (r.body?.cancel) r.body.cancel().catch(() => {});
          $('#at-out').innerHTML = `<span class="pill ok">FILE READY</span> <span class="mu small">${Math.round(performance.now() - t0)} ms</span> ${dl}`; $('#at-run').disabled = false; return;
        }
        const txt = await r.text();
        let s; try { s = JSON.stringify(JSON.parse(txt), null, 2); } catch { s = txt; }
        $('#at-out').innerHTML = `<span class="pill ${r.ok ? 'ok' : 'er'}">HTTP ${r.status}</span> ${r.ok ? dl : ''}`; $('#at-pre').textContent = s; $('#at-pre').hidden = false;
      } catch { $('#at-out').innerHTML = '<span class="er">Stream failed</span>'; }
      $('#at-run').disabled = false;
    };
    $('#at-media').appendChild(m);
    return;
  }
  try {
    const r = await fetch(url, { headers: { 'x-api-key': key } }), ms = Math.round(performance.now() - t0);
    const txt = await r.text(); let parsed = null, s = txt;
    try { parsed = JSON.parse(txt); s = JSON.stringify(parsed, null, 2); } catch {}
    $('#at-out').innerHTML = `<span class="pill ${r.ok ? 'ok' : 'er'}">HTTP ${r.status}</span> <span class="mu small">${ms} ms</span>`;
    if (parsed?.download_url) {
      const a = document.createElement('a'); a.className = 'btn s'; a.href = parsed.download_url; a.target = '_blank'; a.rel = 'noopener'; a.textContent = 'Open Download Link';
      $('#at-out').appendChild(a);
    }
    $('#at-pre').textContent = s.length > 10000 ? s.slice(0, 10000) + '\n…' : s; $('#at-pre').hidden = false;
  } catch { $('#at-out').innerHTML = '<span class="er">Network error</span>'; }
  $('#at-run').disabled = false;
};
$('#at-cc').onclick = async () => { await api('cache/clear', 'POST'); toast('Server cache cleared'); };
async function runGitUpdate(btn, out) {
  const orig = btn.textContent;
  btn.disabled = true; btn.textContent = 'Updating…';
  if (out) out.innerHTML = '<span class="mu small">Pulling latest changes from GitHub…</span>';
  const r = await api('github/update', 'POST');
  btn.disabled = false; btn.textContent = orig;
  if (r.error) {
    if (out) out.innerHTML = `<span class="pill er">${esc(r.error)}</span>`;
    return toast(r.error, 'er');
  }
  const msg = r.msg || (r.updated ? `Updated (${r.before} → ${r.after})` : `Already up to date (${r.after})`);
  if (out) out.innerHTML = `<span class="pill ok">${esc(msg)}</span>${r.commitMsg ? ` <span class="mu small">${esc(r.commitMsg)}</span>` : ''}`;
  toast(msg);
  if (r.updated && r.restarting) {
    const start = Date.now();
    const waitUp = async () => {
      try { const h = await fetch('/health', { cache: 'no-store' }); if (h.ok) return location.reload(); } catch {}
      if (Date.now() - start < 20000) setTimeout(waitUp, 700);
      else location.reload();
    };
    setTimeout(waitUp, 1100);
  } else if (r.updated) {
    setTimeout(() => location.reload(), 900);
  }
}
if ($('#st-git')) $('#st-git').onclick = () => runGitUpdate($('#st-git'), $('#st-health'));
$('#st-ping').onclick = async () => {
  $('#st-ping').disabled = true; $('#st-health').innerHTML = '<span class="mu small">Testing upstreams…</span>';
  const r = await api('upstream/test', 'POST'); $('#st-ping').disabled = false;
  if (r.error) return $('#st-health').innerHTML = `<span class="er small">${esc(r.error)}</span>`;
  const badge = (lbl, o) => `<span class="pill ${o.ok ? 'ok' : 'er'}">${lbl}: ${o.ok ? `HTTP ${o.status} (${o.ms}ms)` : esc(o.error || 'Down')}</span>`;
  $('#st-health').innerHTML = badge('Primary', r.primary) + ' ' + badge('Backup', r.backup) + ` <span class="mu small">Active: <b>${esc(r.active)}</b></span>`;
};
$('#sv').onclick = async () => {
  const g = i => $('#st-' + i).value;
  const r = await api('settings', 'POST', { upstream: g('upstream'), upstream2: g('upstream2'), teraboxUpstream: g('teraboxUpstream'), igUpstream: g('igUpstream'), defaultRpm: g('defaultRpm'), freeDays: g('freeDays'), freeAudio: g('freeAudio'), freeVideo: g('freeVideo'), freeSearch: g('freeSearch'), freeTerabox: g('freeTerabox'), freeIg: g('freeIg'), banner: g('banner'), googleClientId: g('googleClientId'), googleClientSecret: g('googleClientSecret'), blockedIps: $('#st-blockedIps').value, maintenance: $('#st-maintenance').checked, off: ['audio', 'video', 'search', 'flac', 'suggest', 'artist', 'trending', 'terabox', 'ig', 'spotify'].filter(x => $('#st-on-' + x) && !$('#st-on-' + x).checked) });
  if (r.error) return toast(r.error, 'er'); S = r.settings || S; await settings(); toast('Settings saved');
};
$('#cc').onclick = async () => { await api('cache/clear', 'POST'); toast('Media & key cache cleared'); };
$('#ra').onclick = async () => { if (confirm('Reset usage of ALL keys?')) { await api('reset-all-usage', 'POST'); toast('All usage reset'); } };
$('#cl').onclick = async () => { if (confirm('Delete ALL request logs?')) { await api('logs', 'DELETE'); toast('Logs cleared'); } };
$('#dbc').onchange = () => { dbPage = 0; dbm(); }; $('#dbq').oninput = debounce(() => { dbPage = 0; dbm(); });
$('#dbprev').onclick = () => { if (dbPage > 0) { dbPage--; dbm(); } }; $('#dbnext').onclick = () => { dbPage++; dbm(); };
$('#dbadd').onclick = async () => { let j; try { j = JSON.parse($('#dbnew').value); } catch { return toast('Invalid JSON', 'er'); } const r = await api(`db/${$('#dbc').value}`, 'POST', j); r.ok ? toast('Inserted') : toast(r.error, 'er'); dbm(); };

tab(location.hash.slice(1) || 'overview'); loadSettings();
setInterval(() => {
  if (document.hidden) return;
  if (!$('#t-overview').hidden) overview();
  if (!$('#t-logs').hidden && $('#lg-live').checked) logs();
}, 5000);
